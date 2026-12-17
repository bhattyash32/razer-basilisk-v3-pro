// Bluetooth static-colour WRITE test (only the bytes approved in chat), scroll wheel (LED 01):
//   live zone state 10 83 00 01 / stored (profile 1) 10 83 01 01 are both read first and must be spectrum (03 00 …);
//   write static red to the live key 10 03 00 01 → read back both → write spectrum back → read back both;
//   only if the stored profile-1 value changed too, write spectrum back to 10 03 01 01 and read it back.
// Brightness stays 0 throughout (lights off), so nothing visible changes.
// If anything fails after the change was sent, the restore still runs.
// Usage (Terminal panel, launcher closed): swift probe/ble-colour-test.swift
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
  case read(String, Data, expect: Data?)   // expect nil = just record
  case write(String, Data, Data)
  case restoreStoredIfChanged               // writes STORED_SET + SPECTRUM, then reads it back, only if needed
}
let STEPS: [Step] = [
  .read("live: check current (expect spectrum)", LIVE_GET, expect: SPECTRUM),
  .read("stored p1: check current (expect spectrum)", STORED_GET, expect: SPECTRUM),
  .write("live: set static red", LIVE_SET, RED),
  .read("live: read back (expect red)", LIVE_GET, expect: RED),
  .read("stored p1: read (record only)", STORED_GET, expect: nil),
  .write("live: restore spectrum", LIVE_SET, SPECTRUM),
  .read("live: read back (expect spectrum)", LIVE_GET, expect: SPECTRUM),
  .read("stored p1: read (record only)", STORED_GET, expect: nil),
  .restoreStoredIfChanged,
]
let RESTORE_STEP = 5

final class Probe: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  var central: CBCentralManager!
  var mouse: CBPeripheral?
  var writeChar: CBCharacteristic?
  var step = 0
  var req: UInt8 = 0x60
  var expectLen = 0
  var data = Data()
  var status: UInt8? = nil
  var failed = false
  var lastStored = Data()
  var storedRestoreSub = 0   // 0 = not started, 1 = write sent, 2 = read sent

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

  func send(_ pkts: [Data]) {
    for p in pkts { print("    \(hex(p))"); mouse!.writeValue(p, for: writeChar!, type: .withResponse) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [s = step, sub = storedRestoreSub] in self.finishStep(s, sub) }
  }

  func run() {
    guard step < STEPS.count else { print(failed ? "\nFAILED (restore was sent)" : "\nDONE: all steps passed"); exit(failed ? 1 : 0) }
    req += 1
    data = Data(); status = nil; expectLen = 0
    switch STEPS[step] {
    case .read(let label, let key, _):
      print("\n> \(label)"); send([Data([req, 0, 0, 0]) + key])
    case .write(let label, let key, let payload):
      print("\n> \(label)"); send([Data([req, UInt8(payload.count), 0, 0]) + key, payload])
    case .restoreStoredIfChanged:
      if storedRestoreSub == 0 {
        if lastStored == SPECTRUM { print("\n> stored p1 still spectrum: no stored restore needed"); step += 1; return run() }
        storedRestoreSub = 1
        print("\n> stored p1 changed: restore spectrum"); send([Data([req, UInt8(SPECTRUM.count), 0, 0]) + STORED_SET, SPECTRUM])
      } else {
        storedRestoreSub = 2
        print("\n> stored p1: read back (expect spectrum)"); send([Data([req, 0, 0, 0]) + STORED_GET])
      }
    }
  }

  func finishStep(_ s: Int, _ sub: Int) {
    guard s == step, sub == storedRestoreSub else { return }
    guard status == 0x02 else {
      print("  ✗ no success reply (status \(status.map { String(format: "%02x", $0) } ?? "none"))")
      return bail()
    }
    switch STEPS[step] {
    case .read(_, let key, let expected):
      print("  value: \(hex(data))")
      if key == STORED_GET { lastStored = data }
      if let expected {
        if data != expected {
          print("  ✗ expected \(hex(expected))")
          if step <= 1 { print("  not writing anything"); exit(1) }
          return bail()
        }
        print("  ✓ matches")
      }
    case .write:
      print("  ✓ write acknowledged")
    case .restoreStoredIfChanged:
      if storedRestoreSub == 1 { print("  ✓ write acknowledged"); return run() }
      print("  value: \(hex(data))")
      if data != SPECTRUM { print("  ✗ expected \(hex(SPECTRUM))"); failed = true } else { print("  ✓ matches") }
    }
    step += 1
    run()
  }

  func bail() {
    failed = true
    if step >= 2 && step < RESTORE_STEP { print("  → jumping to restore"); step = RESTORE_STEP; run() }
    else if step > RESTORE_STEP && step < STEPS.count { step += 1; run() }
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
DispatchQueue.main.asyncAfter(deadline: .now() + 40) { print("timed out"); exit(1) }
RunLoop.main.run()
