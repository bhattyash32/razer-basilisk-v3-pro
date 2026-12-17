// Bluetooth HYPERSHIFT button WRITE test (only the bytes approved in chat), wheel tilt right (slot 0x35), profile 1.
//   swift probe/ble-hypershift-test.swift
// Read (must match) → write Hypershift layer = key A (payload byte 2 = 01) → read back (normal lane must be unchanged)
// → restore: write the Hypershift block exactly as it was read, then re-write the normal layer with the already-verified
//   Right Arrow payload (a no-op if byte 2 really is the layer; repairs the normal layer if it isn't) → read (must match).
// If anything fails after the change was sent, the restore still runs.
// Usage: Terminal panel, Mouse Control app closed.
import CoreBluetooth
import Foundation

let SERVICE = CBUUID(string: "52401523-F97C-7F90-0E7F-6C6F4E36DB1C")
let WRITE = CBUUID(string: "52401524-F97C-7F90-0E7F-6C6F4E36DB1C")
let NOTIFY = CBUUID(string: "52401525-F97C-7F90-0E7F-6C6F4E36DB1C")

func h(_ s: String) -> Data { Data(s.split(separator: " ").map { UInt8($0, radix: 16)! }) }
func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined(separator: " ") }

let GET = h("08 84 01 35"), SET = h("08 04 01 35")
let ORIGINAL = h("35 00 02 0e 02 01 00 69 4f 00 00 14 00 00 00 00")  // normal Right Arrow, Hypershift turbo tilt-right
let CHANGED  = h("35 00 02 02 02 02 00 00 4f 04 00 00 00 00 00 00")  // normal Right Arrow, Hypershift key A
let HYPER_A        = h("01 35 01 02 02 00 04 00 00 00")
let HYPER_RESTORE  = h("01 35 01 0e 01 69 00 14 00 00")
let NORMAL_RESTORE = h("01 35 00 02 02 00 4f 00 00 00")              // verified 2026-12-05

enum Step {
  case read(String, Data, expect: Data?)
  case write(String, Data, Data)
}
let RESTORE: [Step] = [
  .write("restore Hypershift layer (as read)", SET, HYPER_RESTORE),
  .write("re-write normal layer Right Arrow (verified bytes)", SET, NORMAL_RESTORE),
  .read("read back (expect original)", GET, expect: ORIGINAL),
]
var STEPS: [Step] = [
  .read("check current (expect original)", GET, expect: ORIGINAL),
  .write("set Hypershift layer = key A", SET, HYPER_A),
  .read("read back (expect Hypershift A, normal unchanged)", GET, expect: CHANGED),
] + RESTORE
let FIRST_WRITE = 1

final class Probe: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  var central: CBCentralManager!
  var mouse: CBPeripheral?
  var writeChar: CBCharacteristic?
  var step = 0
  var req: UInt8 = 0x80
  var expectLen = 0
  var data = Data()
  var status: UInt8? = nil
  var failed = false
  var restoring = false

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
    guard step < STEPS.count else { print(failed ? "\nFAILED\(restoring ? " (restore was sent)" : "")" : "\nDONE: all steps passed"); exit(failed ? 1 : 0) }
    req += 1
    data = Data(); status = nil; expectLen = 0
    var pkts: [Data]
    switch STEPS[step] {
    case .read(let label, let key, _):
      print("\n> \(label)"); pkts = [Data([req, 0, 0, 0]) + key]
    case .write(let label, let key, let payload):
      print("\n> \(label)"); pkts = [Data([req, UInt8(payload.count), 0, 0]) + key, payload]
    }
    for p in pkts { print("    \(hex(p))"); mouse!.writeValue(p, for: writeChar!, type: .withResponse) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [s = step, n = STEPS.count] in self.finishStep(s, n) }
  }

  func finishStep(_ s: Int, _ n: Int) {
    guard s == step, n == STEPS.count else { return }
    guard status == 0x02 else {
      print("  ✗ no success reply (status \(status.map { String(format: "%02x", $0) } ?? "none"))")
      return bail()
    }
    switch STEPS[step] {
    case .read(_, _, let expected):
      print("  value: \(hex(data))")
      if let expected {
        if data != expected { print("  ✗ expected \(hex(expected))"); return bail() }
        print("  ✓ matches")
      }
    case .write:
      print("  ✓ write acknowledged")
    }
    step += 1
    run()
  }

  /// `set`: nothing written yet → stop; after its write → run the restore. Restore steps: keep going.
  func bail() {
    failed = true
    if restoring || step >= 3 { restoring = true; step += 1; return run() }
    if step < FIRST_WRITE { print("  not writing anything"); exit(1) }
    print("  → running the restore")
    restoring = true
    STEPS = RESTORE; step = 0; run()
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
DispatchQueue.main.asyncAfter(deadline: .now() + 40) { print("timed out"); exit(1) }
RunLoop.main.run()
