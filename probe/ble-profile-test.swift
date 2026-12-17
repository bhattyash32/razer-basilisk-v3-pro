// Bluetooth PROFILE SELECTOR test (only the bytes approved in chat). The mouse has one profile (1), so this checks the
// selector without changing anything:
//   read list (expect [01]) → read active (expect 01) → select 02 (not assigned: expect status 03 = rejected)
//   → read active (expect 01) → select 01 (already active: expect 02) → read active (expect 01)
// If the select-02 is unexpectedly accepted, the select-01 that follows switches back.
// Usage: Terminal panel, Mouse Control app closed:  swift probe/ble-profile-test.swift [switch]
import CoreBluetooth
import Foundation

let SERVICE = CBUUID(string: "52401523-F97C-7F90-0E7F-6C6F4E36DB1C")
let WRITE = CBUUID(string: "52401524-F97C-7F90-0E7F-6C6F4E36DB1C")
let NOTIFY = CBUUID(string: "52401525-F97C-7F90-0E7F-6C6F4E36DB1C")

func h(_ s: String) -> Data { Data(s.split(separator: " ").map { UInt8($0, radix: 16)! }) }
func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined(separator: " ") }

struct Step {
  let label: String
  let key: Data
  let payload: Data
  let status: UInt8      // expected status
  let data: Data?        // expected reply data (reads)
  let gate: Bool         // a mismatch here stops before any write
}
let LIST = h("03 80 00 00"), ACTIVE = h("03 82 00 00"), SELECT = h("03 02 00 00")
let CHECK: [Step] = [
  Step(label: "read profile list (expect 01)", key: LIST, payload: Data(), status: 0x02, data: h("01"), gate: true),
  Step(label: "read active profile (expect 01)", key: ACTIVE, payload: Data(), status: 0x02, data: h("01"), gate: true),
  Step(label: "select profile 02 (not assigned: expect rejected, status 03)", key: SELECT, payload: h("02"), status: 0x03, data: nil, gate: false),
  Step(label: "read active profile (expect still 01)", key: ACTIVE, payload: Data(), status: 0x02, data: h("01"), gate: false),
  Step(label: "select profile 01 (already active: expect status 02)", key: SELECT, payload: h("01"), status: 0x02, data: nil, gate: false),
  Step(label: "read active profile (expect 01)", key: ACTIVE, payload: Data(), status: 0x02, data: h("01"), gate: false),
]
// `switch`: profiles 1 and 2 exist; 1 → 2 → back to 1. The switch back always runs.
let SWITCH: [Step] = [
  Step(label: "read profile list (expect 01 02)", key: LIST, payload: Data(), status: 0x02, data: h("01 02"), gate: true),
  Step(label: "read active profile (expect 01)", key: ACTIVE, payload: Data(), status: 0x02, data: h("01"), gate: true),
  Step(label: "select profile 02 (expect status 02)", key: SELECT, payload: h("02"), status: 0x02, data: nil, gate: false),
  Step(label: "read active profile (expect 02)", key: ACTIVE, payload: Data(), status: 0x02, data: h("02"), gate: false),
  Step(label: "read active DPI table, target 0 (record)", key: h("0b 82 00 00"), payload: Data(), status: 0x02, data: nil, gate: false),
  Step(label: "read base DPI table, target 1 (record: 4500 = always profile 1, 4400 = follows active)", key: h("0b 84 01 00"), payload: Data(), status: 0x02, data: nil, gate: false),
  Step(label: "read profile 2 DPI table, target 2 (record)", key: h("0b 84 02 00"), payload: Data(), status: 0x02, data: nil, gate: false),
  Step(label: "select profile 01 (switch back, expect status 02)", key: SELECT, payload: h("01"), status: 0x02, data: nil, gate: false),
  Step(label: "read active profile (expect 01)", key: ACTIVE, payload: Data(), status: 0x02, data: h("01"), gate: false),
]
let STEPS: [Step] = CommandLine.arguments.dropFirst().first == "switch" ? SWITCH : CHECK

final class Probe: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  var central: CBCentralManager!
  var mouse: CBPeripheral?
  var writeChar: CBCharacteristic?
  var step = 0
  var req: UInt8 = 0x90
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
    guard step < STEPS.count else { print(failed ? "\nFINISHED WITH DIFFERENCES (see ✗ above)" : "\nDONE: all steps as expected"); exit(failed ? 1 : 0) }
    let s = STEPS[step]
    req += 1
    data = Data(); status = nil; expectLen = 0
    print("\n> \(s.label)")
    var pkts = [Data([req, UInt8(s.payload.count), 0, 0]) + s.key]
    if !s.payload.isEmpty { pkts.append(s.payload) }
    for p in pkts { print("    \(hex(p))"); mouse!.writeValue(p, for: writeChar!, type: .withResponse) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [i = step] in self.finishStep(i) }
  }

  func finishStep(_ i: Int) {
    guard i == step else { return }
    let s = STEPS[step]
    let st = status.map { String(format: "%02x", $0) } ?? "none"
    var ok = status == s.status
    if status == 0x02 && expectLen > 0 { print("  value: \(hex(data))") }
    if let want = s.data, status == 0x02 { ok = ok && data == want }
    if ok { print("  ✓ status \(st)\(s.data != nil ? ", value matches" : "")") }
    else {
      print("  ✗ got status \(st); expected \(String(format: "%02x", s.status))\(s.data.map { " with " + hex($0) } ?? "")")
      failed = true
      if s.gate { print("  not writing anything"); exit(1) }
    }
    step += 1
    run()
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
DispatchQueue.main.asyncAfter(deadline: .now() + 30) { print("timed out"); exit(1) }
RunLoop.main.run()
