// Bluetooth bridge: talks to the Basilisk V3 Pro over Razer's vendor GATT service (Chrome can't reach it).
// Protocol (verified on this mouse, see probe/PHASE3.md; reference: OpenSnek, Apache-2.0):
//   request  → write to …1524: [req id, payload len, 00, 00, key0, key1, key2, key3], then the payload in 20-byte chunks
//   reply    ← notify on …1525: [req id, data len, 00 00 00 00 00, status] (02 = OK), then data chunks
// Safety: only keys on the allowlist below are sent. Reads are a fixed set of GET keys; writes are added one at a time,
// only after their exact bytes were approved and verified on the device.

import CoreBluetooth
import Foundation

let BLE_SERVICE = CBUUID(string: "52401523-F97C-7F90-0E7F-6C6F4E36DB1C")
let BLE_WRITE = CBUUID(string: "52401524-F97C-7F90-0E7F-6C6F4E36DB1C")
let BLE_NOTIFY = CBUUID(string: "52401525-F97C-7F90-0E7F-6C6F4E36DB1C")

/// Is this request allowed? Returns nil if yes, else the reason. `key` is 4 bytes.
func bleRefusal(key: [UInt8], payload: [UInt8]) -> String? {
  guard key.count == 4 else { return "key must be 4 bytes" }
  if key == [0x01, 0x02, 0x00, 0x00] { return "mode write is never sent" }
  let isRead = key[1] & 0x80 != 0
  if isRead {
    // GET families used by the app: device info (01), profiles (03), power (05), buttons (08), DPI (0B), lighting (10).
    guard [0x01, 0x03, 0x05, 0x08, 0x0B, 0x10].contains(key[0]) else { return "read family not allowed" }
    guard payload.isEmpty else { return "reads take no payload" }
    return nil
  }
  // Verified writes: [key prefix, exact payload length].
  let writes: [([UInt8], Int)] = (1...5).map { p in
    ([0x0B, 0x04, UInt8(p), 0x00], 38) // DPI stage table, stored profile p (verified on 1 and 2, 2026-12-05)
  }
  for (k, len) in writes where k == key {
    return payload.count == len ? nil : "payload must be \(len) bytes for this key"
  }
  // Sleep timer, u16 LE seconds 60..900 (verified 2026-12-05: 300 → 360 → 300).
  if key == [0x05, 0x04, 0x00, 0x00] {
    guard payload.count == 2 else { return "sleep payload must be 2 bytes" }
    let s = Int(payload[0]) | Int(payload[1]) << 8
    return (60...900).contains(s) ? nil : "sleep must be 60–900 s"
  }
  // Brightness, profile 1, one zone: wheel 01, logo 04, underglow 0A (verified 2026-12-05 on the wheel: 00 → 40 → 00).
  if key[0] == 0x10, key[1] == 0x05, key[2] == 0x01, [0x01, 0x04, 0x0A].contains(key[3]) {
    return payload.count == 1 ? nil : "brightness payload must be 1 byte"
  }
  // Lighting effect, saved profile 1–5, one zone (verified 2026-12-05: profile 1 static red and spectrum, survives a power
  // cycle; profile 2 static red → spectrum while profile 1 active, stored without touching profile 1).
  // Only the two verified shapes: static `01 00 00 01 r g b 00 00 00`, spectrum `03 00 00 00 00 00 00 00 00 00`.
  if key[0] == 0x10, key[1] == 0x03, (1...5).contains(key[2]), [0x01, 0x04, 0x0A].contains(key[3]) {
    guard payload.count == 10 else { return "effect payload must be 10 bytes" }
    let isStatic = payload[0...3] == [0x01, 0x00, 0x00, 0x01] && payload[7...9].allSatisfy { $0 == 0 }
    let isSpectrum = payload[0] == 0x03 && payload[1...].allSatisfy { $0 == 0 }
    return isStatic || isSpectrum ? nil : "only static colour or spectrum is allowed"
  }
  // Switch the active profile: 1 byte, stored profile 1–5 (verified 2026-12-05: 1 → 2 → 1; an unassigned id is
  // rejected by the mouse with status 03).
  if key == [0x03, 0x02, 0x00, 0x00] {
    guard payload.count == 1 else { return "profile switch payload must be 1 byte" }
    return (1...5).contains(payload[0]) ? nil : "profile must be 1–5"
  }
  // Button mapping, profile 1: payload [01, slot, layer, cat, len, d0..d4], layer 00 normal / 01 Hypershift
  // (verified 2026-12-05 on tilt-right, both layers: each write changed only its own layer).
  if key[0] == 0x08, key[1] == 0x04, key[2] == 0x01, [0x01, 0x02, 0x03, 0x04, 0x05, 0x09, 0x0A, 0x0E, 0x0F, 0x34, 0x35, 0x60, 0x6A].contains(key[3]) {
    guard payload.count == 10 else { return "button payload must be 10 bytes" }
    guard payload[0] == 0x01, payload[1] == key[3], payload[2] <= 0x01 else { return "button payload must be [01, slot, 00|01, …]" }
    return payload[4] <= 5 ? nil : "button function length must be 0–5"
  }
  return "write key not allowed yet"
}

enum BleError: Error, CustomStringConvertible {
  case refused(String), unavailable(String), timeout, busy
  var description: String {
    switch self {
    case .refused(let s): return "refused: \(s)"
    case .unavailable(let s): return s
    case .timeout: return "no reply from the mouse"
    case .busy: return "another request is in progress"
    }
  }
}

struct BleReply { let status: UInt8; let data: [UInt8] }

final class BleBridge: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  private var central: CBCentralManager!
  private var mouse: CBPeripheral?
  private var writeChar: CBCharacteristic?
  private var ready = false
  private var waitingForReady: [(Error?) -> Void] = []

  // One request in flight at a time; others wait in this queue.
  private var queue: [(key: [UInt8], payload: [UInt8], done: (Result<BleReply, BleError>) -> Void)] = []
  private var inFlight: (req: UInt8, done: (Result<BleReply, BleError>) -> Void)?
  private var replyStatus: UInt8?
  private var replyLen = 0
  private var replyData: [UInt8] = []
  private var nextReq: UInt8 = 0x40
  private var timer: DispatchWorkItem?

  override init() {
    super.init()
    central = CBCentralManager(delegate: self, queue: .main) // created lazily by the first API call (asks for permission)
  }

  var stateName: String {
    switch central.state {
    case .poweredOn: return "on"
    case .poweredOff: return "off"
    case .unauthorized: return "not allowed"
    case .unsupported: return "unsupported"
    default: return "starting"
    }
  }

  /// For per-app switching: attaches if needed; true when Bluetooth is on and the mouse is connected to this Mac.
  var canReach: Bool { attachIfNeeded(); return central.state == .poweredOn && mouse != nil }

  func status() -> [String: Any] {
    attachIfNeeded()
    return ["bluetooth": stateName, "connected": ready, "name": mouse?.name ?? NSNull()]
  }

  func exchange(key: [UInt8], payload: [UInt8], done: @escaping (Result<BleReply, BleError>) -> Void) {
    if let why = bleRefusal(key: key, payload: payload) { return done(.failure(.refused(why))) }
    if queue.count > 8 { return done(.failure(.busy)) }
    queue.append((key, payload, done))
    pump()
  }

  // MARK: connection

  private func attachIfNeeded() {
    guard central.state == .poweredOn, mouse == nil else { return }
    let list = central.retrieveConnectedPeripherals(withServices: [BLE_SERVICE])
    guard let m = list.first(where: { ($0.name ?? "").uppercased().hasPrefix("BSK") }) else { return }
    mouse = m
    m.delegate = self
    central.connect(m) // attaches to the existing link; doesn't re-pair
  }

  private func reset(_ reason: String) {
    ready = false; writeChar = nil; mouse = nil
    failInFlight(.unavailable(reason))
    let q = queue; queue = []
    q.forEach { $0.done(.failure(.unavailable(reason))) }
  }

  func centralManagerDidUpdateState(_ c: CBCentralManager) {
    if c.state == .poweredOn { attachIfNeeded(); pump() } else { reset("Bluetooth is \(stateName)") }
  }
  func centralManager(_ c: CBCentralManager, didConnect p: CBPeripheral) { p.discoverServices([BLE_SERVICE]) }
  func centralManager(_ c: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) { reset("couldn't attach to the mouse") }
  func centralManager(_ c: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) { reset("mouse disconnected") }

  func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
    guard let s = p.services?.first(where: { $0.uuid == BLE_SERVICE }) else { return reset("settings service not found") }
    p.discoverCharacteristics([BLE_WRITE, BLE_NOTIFY], for: s)
  }
  func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor s: CBService, error: Error?) {
    writeChar = s.characteristics?.first { $0.uuid == BLE_WRITE }
    guard let n = s.characteristics?.first(where: { $0.uuid == BLE_NOTIFY }), writeChar != nil else { return reset("settings channel not found") }
    p.setNotifyValue(true, for: n)
  }
  func peripheral(_ p: CBPeripheral, didUpdateNotificationStateFor ch: CBCharacteristic, error: Error?) {
    if error != nil { return reset("couldn't listen for replies") }
    ready = true
    pump()
  }

  // MARK: requests

  private func pump() {
    guard inFlight == nil, !queue.isEmpty else { return }
    guard ready, let m = mouse, let w = writeChar else {
      attachIfNeeded()
      if central.state == .poweredOn && mouse == nil {
        let q = queue; queue = []
        q.forEach { $0.done(.failure(.unavailable("mouse not connected over Bluetooth"))) }
      }
      return // otherwise pump() runs again once the link is ready
    }
    let job = queue.removeFirst()
    let req = nextReq
    nextReq = nextReq == 0xFE ? 0x40 : nextReq + 1 // skip 00/01 (01 is used by an unsolicited message)
    inFlight = (req, job.done)
    replyStatus = nil; replyLen = 0; replyData = []
    var packets = [Data([req, UInt8(job.payload.count), 0, 0] + job.key)]
    stride(from: 0, to: job.payload.count, by: 20).forEach { i in
      packets.append(Data(job.payload[i..<min(i + 20, job.payload.count)]))
    }
    packets.forEach { m.writeValue($0, for: w, type: .withResponse) }
    let t = DispatchWorkItem { [weak self] in self?.failInFlight(.timeout) }
    timer = t
    DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: t)
  }

  private func finish(_ r: Result<BleReply, BleError>) {
    timer?.cancel(); timer = nil
    let done = inFlight?.done
    inFlight = nil
    done?(r)
    pump()
  }
  private func failInFlight(_ e: BleError) { if inFlight != nil { finish(.failure(e)) } }

  func peripheral(_ p: CBPeripheral, didUpdateValueFor ch: CBCharacteristic, error: Error?) {
    guard let v = ch.value.map(Array.init), let job = inFlight else { return }
    if replyStatus == nil {
      guard v.count == 8, v[0] == job.req else { return } // not our header (e.g. the stray 01 … 03)
      replyStatus = v[7]; replyLen = Int(v[1])
      if v[7] != 0x02 || replyLen == 0 { finish(.success(BleReply(status: v[7], data: []))) }
      return
    }
    replyData += v.prefix(replyLen - replyData.count)
    if replyData.count >= replyLen { finish(.success(BleReply(status: replyStatus!, data: replyData))) }
  }
}
