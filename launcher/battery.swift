// "USB" is the dongle, or the cable when it's plugged in (hid.swift).
// Battery level for the menu-bar menu. Reads only, over whichever connection answers:
//   Bluetooth: 05 81 00 01 → [raw], 05 85 00 01 → [charging]   (verified, BLUETOOTH_PLAN.md)
//   USB:       07/80 → [0, raw],   07/84 → [0, charging]        (verified, probe/PHASE1.md)
// raw is 0–255; percent = raw / 255 × 100, the same as the web app.
// Current DPI, also reads only:
//   Bluetooth: 0B 84 01 00 → profile 1's DPI table [active, count, n × (id, xLo, xHi, yLo, yHi, 0, 0)];
//              the active stage's X (there's no Bluetooth read of which profile is active)
//   USB:       04/85 [00] → [00, xHi, xLo, yHi, yLo] (live settings)

import AppKit
import CoreBluetooth

struct Battery { let percent: Int; let charging: Bool; var dpi: Int?; let via: String; let at: Date }

final class BatteryReader {
  static let shared = BatteryReader()
  private(set) var last: Battery?
  private var reading = false
  private var started = Date()
  private var waiting: [(Battery?) -> Void] = []

  /// Reads the battery; `done` runs on the main thread with nil when the mouse didn't answer (asleep, off, out of range).
  /// `quiet`: a background read, which must not make macOS ask for Bluetooth permission.
  func read(quiet: Bool = false, _ done: @escaping (Battery?) -> Void) {
    waiting.append(done)
    if reading { return }
    reading = true
    started = Date()
    let bluetoothOK = !quiet || CBCentralManager.authorization == .allowedAlways
    if !RazerHid.cablePresent, bluetoothOK, ble().canReach { readBle() } else { readUsb() }
  }

  /// Reads the battery every 10 minutes for the low-battery notification. A mouse that's asleep or off just doesn't answer.
  func startBackgroundReads() {
    DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
      if LowBatteryAlert.shared.enabled { self.read(quiet: true) { _ in } }
    }
    let t = Timer(timeInterval: 600, repeats: true) { _ in
      if LowBatteryAlert.shared.enabled { self.read(quiet: true) { _ in } }
    }
    t.tolerance = 60
    RunLoop.main.add(t, forMode: .common)
  }

  /// The mouse announced a new DPI (dpi.swift).
  func dpiChanged(_ dpi: Int) { last?.dpi = dpi }

  private func finish(_ reply: Battery?) {
    var b = reply
    // A change announced while this read was running is newer than what the read returned.
    if let l = DpiWatcher.shared.last, l.at > started { b?.dpi = l.dpi }
    if let b {
      last = b
      LowBatteryAlert.shared.check(percent: b.percent, charging: b.charging)
    }
    reading = false
    let w = waiting
    waiting = []
    w.forEach { $0(b) }
  }

  private static func percent(_ raw: UInt8) -> Int { Int((Double(raw) / 255 * 100).rounded()) }

  private func readBle() {
    ble().exchange(key: [0x05, 0x81, 0x00, 0x01], payload: []) { r in
      guard case .success(let lvl) = r, lvl.status == 0x02, let raw = lvl.data.first else {
        return DispatchQueue.main.async { self.readUsb() } // Bluetooth link up but no answer: try USB
      }
      ble().exchange(key: [0x05, 0x85, 0x00, 0x01], payload: []) { c in
        var charging = false
        if case .success(let ch) = c, ch.status == 0x02, let f = ch.data.first { charging = f != 0 }
        ble().exchange(key: [0x0B, 0x84, 0x01, 0x00], payload: []) { t in
          var dpi: Int?
          if case .success(let tb) = t, tb.status == 0x02 { dpi = Self.activeStageDpi(tb.data) }
          DispatchQueue.main.async {
            self.finish(Battery(percent: Self.percent(raw), charging: charging, dpi: dpi, via: "Bluetooth", at: Date()))
          }
        }
      }
    }
  }

  private func readUsb() {
    guard RazerHid.access == "granted" else { return finish(nil) }
    RazerHid.queue.async {
      var b: Battery?
      if let lvl = try? RazerHid.shared.send(RazerCommand(cls: 0x07, id: 0x80, size: 0x02, args: [])) {
        let ch = try? RazerHid.shared.send(RazerCommand(cls: 0x07, id: 0x84, size: 0x02, args: []))
        let d = try? RazerHid.shared.send(RazerCommand(cls: 0x04, id: 0x85, size: 0x07, args: [0x00]))
        let dpi = d.map { Int($0[1]) << 8 | Int($0[2]) }.flatMap { (100...30000).contains($0) ? $0 : nil }
        b = Battery(percent: Self.percent(lvl[1]), charging: (ch?[1] ?? 0) != 0, dpi: dpi, via: RazerHid.shared.connection, at: Date())
      }
      DispatchQueue.main.async { self.finish(b) }
    }
  }
}

extension BatteryReader {
  /// Bluetooth DPI table → the active stage's X DPI, or nil if the table doesn't list the active stage.
  static func activeStageDpi(_ d: [UInt8]) -> Int? {
    guard d.count >= 2 else { return nil }
    for i in 0..<min(Int(d[1]), 5) {
      let o = 2 + i * 7
      guard o + 2 < d.count else { break }
      if d[o] == d[0] { return Int(d[o + 1]) | Int(d[o + 2]) << 8 }
    }
    return nil
  }
}

extension Battery {
  var title: String { "Battery \(percent)%\(charging ? " · charging" : "") (\(via))" }
  var symbol: String {
    if charging { return "battery.100percent.bolt" }
    switch percent {
    case ..<13: return "battery.0percent"
    case ..<38: return "battery.25percent"
    case ..<63: return "battery.50percent"
    case ..<88: return "battery.75percent"
    default: return "battery.100percent"
    }
  }
}
