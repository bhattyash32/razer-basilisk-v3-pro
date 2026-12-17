// Bluetooth WRITE test (approved bytes only): DPI stage 5 4500 → 4400 → read back → restore 4500 → read back.
// Payload = the mouse's own DPI-table readback (stage IDs 01..05, active 04) padded to 38 bytes, with only stage 5's X/Y changed,
// which is how OpenSnek's shipping code builds it (buildPreservingDpiStagePayload). Key 0B 04 01 00 = set, 0B 84 01 00 = get.
// It refuses to write unless the first readback exactly matches the table we expect, so it can't overwrite anything else.
// Usage: swift probe/ble-write-test.swift
import CoreBluetooth
import Foundation

let SERVICE = CBUUID(string: "52401523-F97C-7F90-0E7F-6C6F4E36DB1C")
let WRITE = CBUUID(string: "52401524-F97C-7F90-0E7F-6C6F4E36DB1C")
let NOTIFY = CBUUID(string: "52401525-F97C-7F90-0E7F-6C6F4E36DB1C")

func h(_ s: String) -> Data { Data(s.split(separator: " ").map { UInt8($0, radix: 16)! }) }
func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined(separator: " ") }

// Expected current table (36 bytes, as read on 2026-12-05).
let EXPECTED = h("04 05 01 08 07 08 07 00 00 02 c4 09 c4 09 00 00 03 b8 0b b8 0b 00 00 04 a0 0f a0 0f 00 00 05 94 11 94 11 00")

enum Step { case read(String, UInt8), write(String, [Data]) }
let STEPS: [Step] = [
  .read("check current table", 0x30),
  .write("set stage 5 = 4400", [
    h("31 26 00 00 0b 04 01 00"),
    h("04 05 01 08 07 08 07 00 00 02 c4 09 c4 09 00 00 03 b8 0b b8"),
    h("0b 00 00 04 a0 0f a0 0f 00 00 05 30 11 30 11 00 00 00"),
  ]),
  .read("read back (expect 4400)", 0x32),
  .write("restore stage 5 = 4500", [
    h("33 26 00 00 0b 04 01 00"),
    h("04 05 01 08 07 08 07 00 00 02 c4 09 c4 09 00 00 03 b8 0b b8"),
    h("0b 00 00 04 a0 0f a0 0f 00 00 05 94 11 94 11 00 00 00"),
  ]),
  .read("read back (expect 4500)", 0x34),
]

final class Probe: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  var central: CBCentralManager!
  var mouse: CBPeripheral?
  var writeChar: CBCharacteristic?
  var step = 0
  var currentReq: UInt8 = 0
  var expectLen = 0
  var data = Data()
  var status: UInt8? = nil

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
    guard step < STEPS.count else { print("\nDONE: all steps completed"); exit(0) }
    data = Data(); status = nil; expectLen = 0
    switch STEPS[step] {
    case .read(let label, let req):
      currentReq = req
      let pkt = Data([req, 0, 0, 0, 0x0b, 0x84, 0x01, 0x00])
      print("\n> \(label): \(hex(pkt))")
      mouse!.writeValue(pkt, for: writeChar!, type: .withResponse)
    case .write(let label, let pkts):
      currentReq = pkts[0][0]
      print("\n> \(label):")
      for p in pkts { print("    \(hex(p))"); mouse!.writeValue(p, for: writeChar!, type: .withResponse) }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [s = step] in self.finishStep(s) }
  }

  func finishStep(_ s: Int) {
    guard s == step else { return }
    guard status == 0x02 else { print("  ✗ no success reply (status \(status.map { String(format: "%02x", $0) } ?? "none")); stopping"); stopSafely(); return }
    if case .read(_, _) = STEPS[step] {
      print("  table: \(hex(data))")
      let st5 = data.count >= 35 ? Int(data[31]) | Int(data[32]) << 8 : -1
      print("  stage 5 = \(st5)")
      if step == 0 && data != EXPECTED { print("  ✗ table differs from the expected one; not writing anything"); exit(1) }
    } else { print("  ✓ write acknowledged") }
    step += 1
    run()
  }

  /// If the 4400 write may have landed, make sure the restore still runs.
  func stopSafely() {
    if step >= 1 && step <= 2 { print("  → jumping to restore"); step = 3; run() } else { exit(1) }
  }

  func peripheral(_ p: CBPeripheral, didWriteValueFor ch: CBCharacteristic, error: Error?) {
    if let error { print("  write error: \(error.localizedDescription)") }
  }
  func peripheral(_ p: CBPeripheral, didUpdateValueFor ch: CBCharacteristic, error: Error?) {
    guard let v = ch.value else { return }
    print("  < \(hex(v))")
    if v.count == 8 && v[0] == currentReq { status = v[7]; expectLen = Int(v[1]); return }
    if status == 0x02 && data.count < expectLen { data.append(v.prefix(expectLen - data.count)) }
  }
}

let probe = Probe()
DispatchQueue.main.asyncAfter(deadline: .now() + 30) { print("timed out"); exit(1) }
RunLoop.main.run()
