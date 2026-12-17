// Bluetooth LIGHTING writes to stored profile 2 (target 02), scroll wheel (LED 01). Only the bytes approved in chat.
// Profile 1 stays active, so nothing on the mouse lights up (profile 1's brightness stays 0).
//   gate reads: active 01; p2 wheel brightness 00 + spectrum; p1 wheel brightness 00; p1 + live wheel effect recorded
//   → p2 brightness 40 (10 05 02 01 + 40) → read p2 (expect 40), p1 (expect 00)
//   → p2 static red  (10 03 02 01 + 01 00 00 01 ff 00 00 00 00 00) → read p2 (expect red), p1 + live (expect = recorded at start)
//   → restore p2 spectrum (10 03 02 01 + 03 00…) and brightness 00 (10 05 02 01 + 00), each read back
// Reads that get no reply are retried (the mouse can go quiet after a saved write); writes are never repeated.
// If anything fails after the first write was sent, the restore still runs.
// Usage: Terminal panel, Mouse Control app closed:  swift probe/ble-profile2-lighting.swift
import CoreBluetooth
import Foundation

let SERVICE = CBUUID(string: "52401523-F97C-7F90-0E7F-6C6F4E36DB1C")
let WRITE = CBUUID(string: "52401524-F97C-7F90-0E7F-6C6F4E36DB1C")
let NOTIFY = CBUUID(string: "52401525-F97C-7F90-0E7F-6C6F4E36DB1C")

func h(_ s: String) -> Data { Data(s.split(separator: " ").map { UInt8($0, radix: 16)! }) }
func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined(separator: " ") }

let ACTIVE = h("03 82 00 00")
let P2_BRIGHT_GET = h("10 85 02 01"), P2_BRIGHT_SET = h("10 05 02 01")
let P2_EFFECT_GET = h("10 83 02 01"), P2_EFFECT_SET = h("10 03 02 01")
let P1_BRIGHT_GET = h("10 85 01 01"), P1_EFFECT_GET = h("10 83 01 01"), LIVE_EFFECT_GET = h("10 83 00 01")
let SPECTRUM = h("03 00 00 00 00 00 00 00 00 00")
let RED = h("01 00 00 01 ff 00 00 00 00 00")

enum Step {
  case read(String, Data, expect: Data)
  case record(String, Data, slot: String)   // any value; kept for a later `same` check
  case same(String, Data, slot: String)     // must equal what `record` saw
  case write(String, Data, Data)
}
var recorded: [String: Data] = [:]
let MAIN: [Step] = [
  .read("active profile (expect 01)", ACTIVE, expect: h("01")),
  .read("p2 wheel brightness (expect 00)", P2_BRIGHT_GET, expect: h("00")),
  .read("p2 wheel effect (expect spectrum)", P2_EFFECT_GET, expect: SPECTRUM),
  .read("p1 wheel brightness (expect 00)", P1_BRIGHT_GET, expect: h("00")),
  .record("p1 wheel effect (record)", P1_EFFECT_GET, slot: "p1"),
  .record("live wheel effect (record)", LIVE_EFFECT_GET, slot: "live"),
  .write("p2 wheel brightness → 40", P2_BRIGHT_SET, h("40")),
  .read("p2 wheel brightness read back (expect 40)", P2_BRIGHT_GET, expect: h("40")),
  .read("p1 wheel brightness (expect unchanged 00)", P1_BRIGHT_GET, expect: h("00")),
  .write("p2 wheel effect → static red", P2_EFFECT_SET, RED),
  .read("p2 wheel effect read back (expect red)", P2_EFFECT_GET, expect: RED),
  .same("p1 wheel effect (expect unchanged)", P1_EFFECT_GET, slot: "p1"),
  .same("live wheel effect (expect unchanged)", LIVE_EFFECT_GET, slot: "live"),
]
let RESTORE: [Step] = [
  .write("p2 wheel effect: restore spectrum", P2_EFFECT_SET, SPECTRUM),
  .read("p2 wheel effect read back (expect spectrum)", P2_EFFECT_GET, expect: SPECTRUM),
  .write("p2 wheel brightness: restore 00", P2_BRIGHT_SET, h("00")),
  .read("p2 wheel brightness read back (expect 00)", P2_BRIGHT_GET, expect: h("00")),
  .read("active profile (expect 01)", ACTIVE, expect: h("01")),
]
var STEPS = MAIN + RESTORE
let FIRST_WRITE = 6, RESTORE_AT = MAIN.count

final class Probe: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  var central: CBCentralManager!
  var mouse: CBPeripheral?
  var writeChar: CBCharacteristic?
  var step = 0
  var attempt = 1
  var req: UInt8 = 0xb0
  var expectLen = 0
  var data = Data()
  var status: UInt8? = nil
  var failed = false

  override init() { super.init(); central = CBCentralManager(delegate: self, queue: nil) }

  func centralManagerDidUpdateState(_ c: CBCentralManager) {
    guard c.state == .poweredOn else { return }
    guard let m = c.retrieveConnectedPeripherals(withServices: [SERVICE]).first(where: { ($0.name ?? "").uppercased().contains("BSK") })
    else { print("BSK V3 PRO not connected over Bluetooth"); exit(1) }
    mouse = m; m.delegate = self; c.connect(m)
  }
  func centralManager(_ c: CBCentralManager, didConnect p: CBPeripheral) { p.discoverServices([SERVICE]) }
  func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
    guard let s = p.services?.first(where: { $0.uuid == SERVICE }) else { print("vendor service missing"); exit(1) }
    p.discoverCharacteristics([WRITE, NOTIFY], for: s)
  }
  func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor s: CBService, error: Error?) {
    writeChar = s.characteristics?.first { $0.uuid == WRITE }
    guard let n = s.characteristics?.first(where: { $0.uuid == NOTIFY }), writeChar != nil else { print("characteristics missing"); exit(1) }
    p.setNotifyValue(true, for: n)
  }
  func peripheral(_ p: CBPeripheral, didUpdateNotificationStateFor ch: CBCharacteristic, error: Error?) {
    if let error { print("notify failed: \(error.localizedDescription)"); exit(1) }
    run()
  }

  func run() {
    guard step < STEPS.count else { print(failed ? "\nFINISHED WITH DIFFERENCES (see ✗ above)" : "\nDONE: all steps passed"); exit(failed ? 1 : 0) }
    req += 1
    data = Data(); status = nil; expectLen = 0
    var pkts: [Data]
    switch STEPS[step] {
    case .read(let label, let key, _), .record(let label, let key, _), .same(let label, let key, _):
      print("\n> \(label)\(attempt > 1 ? " (retry \(attempt - 1))" : "")"); pkts = [Data([req, 0, 0, 0]) + key]
    case .write(let label, let key, let payload):
      print("\n> \(label)"); pkts = [Data([req, UInt8(payload.count), 0, 0]) + key, payload]
    }
    for p in pkts { print("    \(hex(p))"); mouse!.writeValue(p, for: writeChar!, type: .withResponse) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [s = step, a = attempt] in self.finishStep(s, a) }
  }

  func next() { step += 1; attempt = 1; run() }

  func finishStep(_ s: Int, _ a: Int) {
    guard s == step, a == attempt else { return }
    guard status == 0x02 else {
      print("  ✗ no success reply (status \(status.map { String(format: "%02x", $0) } ?? "none"))")
      // A silent read is retried twice (reads change nothing); a write is never repeated.
      if case .write = STEPS[step] {} else if status == nil, attempt < 3 { attempt += 1; return run() }
      return bail()
    }
    switch STEPS[step] {
    case .read(_, _, let expected):
      print("  value: \(hex(data))")
      if data != expected { print("  ✗ expected \(hex(expected))"); return bail() }
      print("  ✓ matches")
    case .record(_, _, let slot):
      print("  value: \(hex(data))  (recorded)")
      recorded[slot] = data
    case .same(_, _, let slot):
      print("  value: \(hex(data))")
      if data != recorded[slot] { print("  ✗ expected unchanged \(recorded[slot].map(hex) ?? "?")"); return bail() }
      print("  ✓ unchanged")
    case .write:
      print("  ✓ write acknowledged")
    }
    next()
  }

  /// Before the first write: stop. After it: jump to the restore (or keep going if already restoring).
  func bail() {
    failed = true
    if step < FIRST_WRITE { print("  not writing anything"); exit(1) }
    if step < RESTORE_AT { print("  → running the restore"); step = RESTORE_AT; attempt = 1; return run() }
    next()
  }

  func peripheral(_ p: CBPeripheral, didWriteValueFor ch: CBCharacteristic, error: Error?) {
    if let error { print("  write error: \(error.localizedDescription)") }
  }
  func peripheral(_ p: CBPeripheral, didUpdateValueFor ch: CBCharacteristic, error: Error?) {
    guard let v = ch.value else { return }
    print("  < \(hex(v))")
    if v.count == 8 && v[0] == req && status == nil { status = v[7]; expectLen = Int(v[1]); return }
    if status == 0x02 && data.count < expectLen { data.append(v.prefix(expectLen - data.count)) }
  }
}

let probe = Probe()
DispatchQueue.main.asyncAfter(deadline: .now() + 120) { print("timed out"); exit(1) }
RunLoop.main.run()
