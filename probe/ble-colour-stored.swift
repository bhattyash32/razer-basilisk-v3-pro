// Bluetooth SAVED-colour test (only the bytes approved in chat), scroll wheel (LED 01), brightness stays 0.
// Three runs, with a mouse power cycle (off → on) between `set` and `check`:
//   swift probe/ble-colour-stored.swift set      check both are spectrum → write static red to stored profile 1
//                                                 (10 03 01 01) → read stored back (expect red) → read live (record)
//   swift probe/ble-colour-stored.swift check    read stored + live (record): after a power cycle, live red = it persisted
//   swift probe/ble-colour-stored.swift restore  spectrum back to stored (10 03 01 01) and live (10 03 00 01), each read back
// If `set` fails after its write was sent, it runs the restore itself.
// Usage: Terminal panel, Mouse Control app closed.
import CoreBluetooth
import Foundation

let SERVICE = CBUUID(string: "52401523-F97C-7F90-0E7F-6C6F4E36DB1C")
let WRITE = CBUUID(string: "52401524-F97C-7F90-0E7F-6C6F4E36DB1C")
let NOTIFY = CBUUID(string: "52401525-F97C-7F90-0E7F-6C6F4E36DB1C")

func h(_ s: String) -> Data { Data(s.split(separator: " ").map { UInt8($0, radix: 16)! }) }
func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined(separator: " ") }

let LIVE_GET = h("10 83 00 01"), LIVE_SET = h("10 03 00 01")
let STORED_GET = h("10 83 01 01"), STORED_SET = h("10 03 01 01")
let SPECTRUM = h("03 00 00 00 00 00 00 00 00 00")
let RED = h("01 00 00 01 ff 00 00 00 00 00")

enum Step {
  case read(String, Data, expect: Data?)  // expect nil = record only
  case write(String, Data, Data)
}
let RESTORE: [Step] = [
  .write("stored p1: restore spectrum", STORED_SET, SPECTRUM),
  .read("stored p1: read back (expect spectrum)", STORED_GET, expect: SPECTRUM),
  .write("live: restore spectrum", LIVE_SET, SPECTRUM),
  .read("live: read back (expect spectrum)", LIVE_GET, expect: SPECTRUM),
]
let MODES: [String: [Step]] = [
  "set": [
    .read("live: check current (expect spectrum)", LIVE_GET, expect: SPECTRUM),
    .read("stored p1: check current (expect spectrum)", STORED_GET, expect: SPECTRUM),
    .write("stored p1: set static red", STORED_SET, RED),
    .read("stored p1: read back (expect red)", STORED_GET, expect: RED),
    .read("live: read (record only)", LIVE_GET, expect: nil),
  ],
  "check": [
    .read("stored p1: read (record only)", STORED_GET, expect: nil),
    .read("live: read (record only)", LIVE_GET, expect: nil),
  ],
  "restore": RESTORE,
]
let MODE = CommandLine.arguments.count == 2 ? CommandLine.arguments[1] : ""
var STEPS: [Step] = MODES[MODE] ?? { print("usage: swift probe/ble-colour-stored.swift set|check|restore"); exit(2) }()
let FIRST_WRITE = STEPS.firstIndex { if case .write = $0 { return true } else { return false } } ?? STEPS.count

final class Probe: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  var central: CBCentralManager!
  var mouse: CBPeripheral?
  var writeChar: CBCharacteristic?
  var step = 0
  var req: UInt8 = 0x70
  var expectLen = 0
  var data = Data()
  var status: UInt8? = nil
  var failed = false
  var restoring = MODE == "restore"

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
    guard step < STEPS.count else { print(failed ? "\nFAILED\(restoring && MODE != "restore" ? " (restore was sent)" : "")" : "\nDONE: all steps passed"); exit(failed ? 1 : 0) }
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
      print("  value: \(hex(data))\(data == RED ? "  (static red)" : data == SPECTRUM ? "  (spectrum)" : "")")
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
    if restoring { step += 1; return run() }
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
