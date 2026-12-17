// Bluetooth WRITE to stored profile 2 (target 02), only the bytes approved in chat. Profile 1 stays active throughout.
//   gate reads: active = 01, list = 01 02, profile 2 table = 1800/2500/3000/4000/4400, profile 1 table = …/4500
//   → write profile 2 stage 5 = 4300 (0B 04 02 00 + 38 bytes) → read profile 2 (expect 4300)
//   → read profile 1 (expect unchanged 4500) → read live mirror, target 0 (expect unchanged: profile 1's)
//   → restore profile 2 stage 5 = 4400 (same key, original bytes) → read profile 2 (expect original)
// If anything fails after the first write was sent, the restore still runs.
// Usage: Terminal panel, Mouse Control app closed:  swift probe/ble-profile2-write.swift
import CoreBluetooth
import Foundation

let SERVICE = CBUUID(string: "52401523-F97C-7F90-0E7F-6C6F4E36DB1C")
let WRITE = CBUUID(string: "52401524-F97C-7F90-0E7F-6C6F4E36DB1C")
let NOTIFY = CBUUID(string: "52401525-F97C-7F90-0E7F-6C6F4E36DB1C")

func h(_ s: String) -> Data { Data(s.split(separator: " ").map { UInt8($0, radix: 16)! }) }
func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined(separator: " ") }

let SET_P2 = h("0b 04 02 00"), GET_P2 = h("0b 84 02 00"), GET_P1 = h("0b 84 01 00"), GET_LIVE = h("0b 82 00 00")
let ACTIVE = h("03 82 00 00"), LIST = h("03 80 00 00")
// Read replies (36 bytes, as read 2026-12-05).
let P2_NOW = h("04 05 01 08 07 08 07 00 00 02 c4 09 c4 09 00 00 03 b8 0b b8 0b 00 00 04 a0 0f a0 0f 00 00 05 30 11 30 11 00")
let P2_TEST = h("04 05 01 08 07 08 07 00 00 02 c4 09 c4 09 00 00 03 b8 0b b8 0b 00 00 04 a0 0f a0 0f 00 00 05 cc 10 cc 10 00")
let P1_NOW = h("04 05 01 08 07 08 07 00 00 02 c4 09 c4 09 00 00 03 b8 0b b8 0b 00 00 04 a0 0f a0 0f 00 00 05 94 11 94 11 00")
let LIVE_NOW = h("08 07 08 07 00 00 c4 09 c4 09 00 00 b8 0b b8 0b 00 00 a0 0f a0 0f 00 00 94 11 94 11 00 00")
// Write payloads (38 bytes: the same layout as the verified profile-1 write).
let PAY_TEST = P2_TEST + h("00 00")   // stage 5 = 4300
let PAY_RESTORE = P2_NOW + h("00 00") // stage 5 = 4400 (original)

enum Step {
  case read(String, Data, expect: Data)
  case write(String, Data, Data)
}
let MAIN: [Step] = [
  .read("active profile (expect 01)", ACTIVE, expect: h("01")),
  .read("profile list (expect 01 02)", LIST, expect: h("01 02")),
  .read("profile 2 table (expect …/4400)", GET_P2, expect: P2_NOW),
  .read("profile 1 table (expect …/4500)", GET_P1, expect: P1_NOW),
  .write("profile 2: stage 5 → 4300", SET_P2, PAY_TEST),
  .read("profile 2 read back (expect …/4300)", GET_P2, expect: P2_TEST),
  .read("profile 1 (expect unchanged …/4500)", GET_P1, expect: P1_NOW),
  .read("live mirror, target 0 (expect unchanged, profile 1)", GET_LIVE, expect: LIVE_NOW),
]
let RESTORE: [Step] = [
  .write("profile 2: restore stage 5 → 4400", SET_P2, PAY_RESTORE),
  .read("profile 2 read back (expect original …/4400)", GET_P2, expect: P2_NOW),
  .read("active profile (expect 01)", ACTIVE, expect: h("01")),
]
var STEPS = MAIN + RESTORE
let FIRST_WRITE = 4, RESTORE_AT = MAIN.count

final class Probe: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  var central: CBCentralManager!
  var mouse: CBPeripheral?
  var writeChar: CBCharacteristic?
  var step = 0
  var req: UInt8 = 0xa0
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
    guard step < STEPS.count else { print(failed ? "\nFINISHED WITH DIFFERENCES (see ✗ above; restore was sent)" : "\nDONE: all steps passed"); exit(failed ? 1 : 0) }
    req += 1
    data = Data(); status = nil; expectLen = 0
    var pkts: [Data]
    switch STEPS[step] {
    case .read(let label, let key, _):
      print("\n> \(label)"); pkts = [Data([req, 0, 0, 0]) + key]
    case .write(let label, let key, let payload):
      print("\n> \(label)")
      pkts = [Data([req, UInt8(payload.count), 0, 0]) + key]
      stride(from: 0, to: payload.count, by: 20).forEach { pkts.append(payload.subdata(in: $0..<min($0 + 20, payload.count))) }
    }
    for p in pkts { print("    \(hex(p))"); mouse!.writeValue(p, for: writeChar!, type: .withResponse) }
    // Saved writes can leave the mouse quiet for a moment: give each step 3 s.
    DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [s = step] in self.finishStep(s) }
  }

  func finishStep(_ s: Int) {
    guard s == step else { return }
    guard status == 0x02 else {
      print("  ✗ no success reply (status \(status.map { String(format: "%02x", $0) } ?? "none"))")
      return bail()
    }
    switch STEPS[step] {
    case .read(_, _, let expected):
      print("  value: \(hex(data))")
      if data != expected { print("  ✗ expected \(hex(expected))"); return bail() }
      print("  ✓ matches")
    case .write:
      print("  ✓ write acknowledged")
    }
    step += 1
    run()
  }

  /// Before the first write: stop. After it: jump to the restore (or keep going if already restoring).
  func bail() {
    failed = true
    if step < FIRST_WRITE { print("  not writing anything"); exit(1) }
    if step < RESTORE_AT { print("  → running the restore"); step = RESTORE_AT; return run() }
    step += 1; run()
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
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { print("timed out"); exit(1) }
RunLoop.main.run()
