// Read-only: lists the Bluetooth LE GATT services and characteristics of the connected Razer mouse ("BSK V3 PRO").
// It never writes, never subscribes, and never reads characteristic values. Usage: swift probe/ble-services.swift
import CoreBluetooth
import Foundation

final class Probe: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  var central: CBCentralManager!
  var mouse: CBPeripheral?
  var pending = 0

  override init() { super.init(); central = CBCentralManager(delegate: self, queue: nil) }

  func centralManagerDidUpdateState(_ c: CBCentralManager) {
    guard c.state == .poweredOn else { print("Bluetooth state: \(c.state.rawValue) (5 = on)"); if c.state != .unknown && c.state != .resetting { exit(1) }; return }
    // HID (1812), Device Information (180A) and Battery (180F) are the services an LE mouse normally has.
    let list = c.retrieveConnectedPeripherals(withServices: [CBUUID(string: "1812"), CBUUID(string: "180A"), CBUUID(string: "180F")])
    print("connected LE peripherals: " + list.map { $0.name ?? "?" }.joined(separator: ", "))
    guard let m = list.first(where: { ($0.name ?? "").uppercased().contains("BSK") }) else { print("BSK V3 PRO not found among connected devices"); exit(1) }
    mouse = m; m.delegate = self
    c.connect(m) // attaches this process to the existing link; doesn't re-pair
  }

  func centralManager(_ c: CBCentralManager, didConnect p: CBPeripheral) { print("attached to \(p.name ?? "?")"); p.discoverServices(nil) }
  func centralManager(_ c: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) { print("connect failed: \(error?.localizedDescription ?? "?")"); exit(1) }

  func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
    if let error { print("service discovery failed: \(error.localizedDescription)"); exit(1) }
    let services = p.services ?? []
    print("services: \(services.count)")
    pending = services.count
    if pending == 0 { finish() }
    for s in services { p.discoverCharacteristics(nil, for: s) }
  }

  func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor s: CBService, error: Error?) {
    print("\nservice \(s.uuid.uuidString)  (\(s.uuid))")
    if let error { print("  characteristics failed: \(error.localizedDescription)") }
    for ch in s.characteristics ?? [] {
      var props: [String] = []
      let pr = ch.properties
      if pr.contains(.read) { props.append("read") }
      if pr.contains(.write) { props.append("write") }
      if pr.contains(.writeWithoutResponse) { props.append("write-no-resp") }
      if pr.contains(.notify) { props.append("notify") }
      if pr.contains(.indicate) { props.append("indicate") }
      print("  char \(ch.uuid.uuidString)  (\(ch.uuid))  [\(props.joined(separator: ", "))]")
    }
    pending -= 1
    if pending == 0 { finish() }
  }

  func finish() {
    if let m = mouse { central.cancelPeripheralConnection(m) } // detaches this process only; the mouse stays connected to macOS
    print("\ndone")
    exit(0)
  }
}

let probe = Probe()
DispatchQueue.main.asyncAfter(deadline: .now() + 20) { print("timed out"); exit(1) }
RunLoop.main.run()
