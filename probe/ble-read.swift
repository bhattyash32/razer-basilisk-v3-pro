// Bluetooth read test for the Basilisk V3 Pro ("BSK V3 PRO"), over Razer's vendor GATT service.
// Frame format from OpenSnek (Apache-2.0, github.com/gh123man/OpenSnek, docs/research/BLE_REVERSE_ENGINEERING.md):
//   request (write to …1524):  [req id, payload len, 00, 00, key0, key1, key2, key3]
//   reply (notify on …1525):   20-byte header [req id echo, data len, …, status at byte 7 (02 ok, 03 error, 05 bad param)],
//                              then 20-byte continuation chunks holding the data.
// This script can send ONLY the two read packets below (both GET keys, payload length 0). Nothing else is possible.
// Usage: swift probe/ble-read.swift
import CoreBluetooth
import Foundation

let SERVICE = CBUUID(string: "52401523-F97C-7F90-0E7F-6C6F4E36DB1C")
let WRITE = CBUUID(string: "52401524-F97C-7F90-0E7F-6C6F4E36DB1C")
let NOTIFY = CBUUID(string: "52401525-F97C-7F90-0E7F-6C6F4E36DB1C")

// The only packets this script will ever write. Approved by the user before running.
let PACKETS: [(label: String, bytes: [UInt8])] = [
  ("battery (key 05 81 00 01)", [0x30, 0x00, 0x00, 0x00, 0x05, 0x81, 0x00, 0x01]),
  ("DPI stages (key 0B 84 01 00)", [0x31, 0x00, 0x00, 0x00, 0x0B, 0x84, 0x01, 0x00]),
]

func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined(separator: " ") }

final class Probe: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  var central: CBCentralManager!
  var mouse: CBPeripheral?
  var writeChar: CBCharacteristic?
  var next = 0

  override init() { super.init(); central = CBCentralManager(delegate: self, queue: nil) }

  func centralManagerDidUpdateState(_ c: CBCentralManager) {
    guard c.state == .poweredOn else { return }
    let list = c.retrieveConnectedPeripherals(withServices: [SERVICE])
    guard let m = list.first(where: { ($0.name ?? "").uppercased().contains("BSK") }) else { print("BSK V3 PRO not connected over Bluetooth"); exit(1) }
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
    print("listening on …1525"); sendNext()
  }
  func sendNext() {
    guard next < PACKETS.count, let m = mouse, let w = writeChar else {
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) { print("\ndone"); exit(0) }
      return
    }
    let pkt = PACKETS[next]; next += 1
    print("\n> \(pkt.label): \(hex(Data(pkt.bytes)))")
    m.writeValue(Data(pkt.bytes), for: w, type: .withResponse)
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { self.sendNext() }
  }
  func peripheral(_ p: CBPeripheral, didWriteValueFor ch: CBCharacteristic, error: Error?) {
    if let error { print("  write error: \(error.localizedDescription)") }
  }
  func peripheral(_ p: CBPeripheral, didUpdateValueFor ch: CBCharacteristic, error: Error?) {
    guard let v = ch.value else { return }
    var note = ""
    if v.count == 20, v.count > 7 { note = "  (req \(String(format: "%02x", v[0])), len \(v[1]), status \(String(format: "%02x", v[7])))" }
    print("< \(v.count)B: \(hex(v))\(v.count == 20 && [0x30, 0x31].contains(v[0]) ? note : "")")
  }
}

let probe = Probe()
DispatchQueue.main.asyncAfter(deadline: .now() + 20) { print("timed out"); exit(1) }
RunLoop.main.run()
