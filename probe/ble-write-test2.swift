// Bluetooth WRITE tests, step 4 (only the bytes approved in chat). One test per run:
//   swift probe/ble-write-test2.swift sleep    sleep timer 300 s → 360 s → restore 300 s
//   swift probe/ble-write-test2.swift bright   wheel brightness 0 → 0x40 → restore 0
//   swift probe/ble-write-test2.swift button   tilt-right (normal layer) Right Arrow → key "A" → restore Right Arrow
// Each test: read → (refuse unless it matches the expected current value) → write → read back → write restore → read back.
// If anything fails after the change was sent, it still sends the restore.
// The launcher must not be running (one CoreBluetooth client at a time keeps request ids simple).
import CoreBluetooth
import Foundation

let SERVICE = CBUUID(string: "52401523-F97C-7F90-0E7F-6C6F4E36DB1C")
let WRITE = CBUUID(string: "52401524-F97C-7F90-0E7F-6C6F4E36DB1C")
let NOTIFY = CBUUID(string: "52401525-F97C-7F90-0E7F-6C6F4E36DB1C")

func h(_ s: String) -> Data { Data(s.split(separator: " ").map { UInt8($0, radix: 16)! }) }
func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined(separator: " ") }

struct Test {
  let getKey: Data, setKey: Data
  let current: Data      // expected readback before (and after restore)
  let changePayload: Data
  let changed: Data      // expected readback after the change
  let restorePayload: Data
}

let TESTS: [String: Test] = [
  "sleep": Test(getKey: h("05 84 00 00"), setKey: h("05 04 00 00"),
                current: h("2c 01"), changePayload: h("68 01"), changed: h("68 01"), restorePayload: h("2c 01")),
  "bright": Test(getKey: h("10 85 01 01"), setKey: h("10 05 01 01"),
                 current: h("00"), changePayload: h("40"), changed: h("40"), restorePayload: h("00")),
  "button": Test(getKey: h("08 84 01 35"), setKey: h("08 04 01 35"),
                 current: h("35 00 02 0e 02 01 00 69 4f 00 00 14 00 00 00 00"),
                 changePayload: h("01 35 00 02 02 00 04 00 00 00"),
                 changed: h("35 00 02 0e 02 01 00 69 04 00 00 14 00 00 00 00"),
                 restorePayload: h("01 35 00 02 02 00 4f 00 00 00")),
]

let T: Test = {
  guard CommandLine.arguments.count == 2, let t = TESTS[CommandLine.arguments[1]] else {
    print("usage: swift probe/ble-write-test2.swift sleep|bright|button"); exit(2)
  }
  return t
}()

enum Step { case read(String, Data), write(String, Data) }
let STEPS: [Step] = [
  .read("check current value", T.current),
  .write("change", T.changePayload),
  .read("read back (expect changed)", T.changed),
  .write("restore", T.restorePayload),
  .read("read back (expect original)", T.current),
]
let RESTORE_STEP = 3

final class Probe: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  var central: CBCentralManager!
  var mouse: CBPeripheral?
  var writeChar: CBCharacteristic?
  var step = 0
  var req: UInt8 = 0x50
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
    guard step < STEPS.count else { print(failed ? "\nFAILED (restore was sent)" : "\nDONE: all steps passed"); exit(failed ? 1 : 0) }
    req += 1
    data = Data(); status = nil; expectLen = 0
    var pkts: [Data]
    switch STEPS[step] {
    case .read(let label, _):
      pkts = [Data([req, 0, 0, 0]) + T.getKey]
      print("\n> \(label)")
    case .write(let label, let payload):
      pkts = [Data([req, UInt8(payload.count), 0, 0]) + T.setKey, payload]
      print("\n> \(label)")
    }
    for p in pkts { print("    \(hex(p))"); mouse!.writeValue(p, for: writeChar!, type: .withResponse) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [s = step] in self.finishStep(s) }
  }

  func finishStep(_ s: Int) {
    guard s == step else { return }
    guard status == 0x02 else {
      print("  ✗ no success reply (status \(status.map { String(format: "%02x", $0) } ?? "none"))")
      return bail()
    }
    if case .read(_, let expected) = STEPS[step] {
      print("  value: \(hex(data))")
      if data != expected {
        print("  ✗ expected \(hex(expected))")
        if step == 0 { print("  not writing anything"); exit(1) }
        return bail()
      }
      print("  ✓ matches")
    } else { print("  ✓ write acknowledged") }
    step += 1
    run()
  }

  /// After the change may have landed, always send the restore.
  func bail() {
    failed = true
    if step >= 1 && step < RESTORE_STEP { print("  → jumping to restore"); step = RESTORE_STEP; run() }
    else if step == RESTORE_STEP + 1 { step += 1; run() }
    else { exit(1) }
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
