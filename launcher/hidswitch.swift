// Per-app switching over USB (dongle or cable). USB has no "make profile N active" command (only the bottom button does it), so
// a switch loads stored profile N's settings into the live layer (profile byte 00) instead — what Synapse calls
// "on-the-fly" settings. The live layer isn't saved: after the mouse restarts it runs its own active profile again.
//
// What gets copied (each write format verified on this mouse, probe/PHASE3.md):
//   - DPI stages        04/86 p → 04/06 00      (five-stage tables only)
//   - brightness ×3     0F/84 p led → 0F/04 00 led
//   - buttons ×13 ×2    02/8C p btn layer → 02/0C 00 btn layer   (left click, normal layer, must stay left click)
// Not copied: colour/effect. Over the dongle the effect read doesn't return the stored profile's colour (it echoes the
// live one), so there's nothing reliable to copy. The live colour stays as it is.

import Foundation

final class HidSwitcher: ProfileSwitcher {
  var name: String { RazerHid.cablePresent ? "USB cable" : "Dongle" }
  static let BUTTONS: [UInt8] = [0x01, 0x02, 0x03, 0x04, 0x05, 0x09, 0x0A, 0x34, 0x35, 0x6A, 0x60, 0x0F, 0x0E]
  static let LEDS: [UInt8] = [0x01, 0x04, 0x0A]

  /// While a switch runs the USB queue is busy for a few seconds; the page polls `available`, so don't wait on it.
  private var busy = false
  private var lastOpen = false

  /// Can open the mouse over USB (permission granted, dongle or cable plugged in). Whether the mouse answers is found out by the switch.
  var available: Bool {
    guard RazerHid.access == "granted" else { return false }
    if busy { return lastOpen }
    lastOpen = RazerHid.queue.sync { (try? RazerHid.shared.open()) != nil }
    return lastOpen
  }

  func switchTo(_ n: Int, done: @escaping (String?) -> Void) {
    busy = true
    RazerHid.queue.async {
      var err: String?
      do { try HidSwitcher.load(UInt8(n)) } catch { err = "\(error)" }
      DispatchQueue.main.async { self.busy = false; done(err) }
    }
  }

  /// Copies stored profile `p` into the live layer. Runs on RazerHid.queue.
  static func load(_ p: UInt8) throws {
    let h = RazerHid.shared
    func cmd(_ cls: UInt8, _ id: UInt8, _ size: UInt8, _ args: [UInt8]) throws -> [UInt8] {
      try h.send(RazerCommand(cls: cls, id: id, size: size, args: args))
    }

    // The profile has to exist (an unassigned profile reads back factory defaults).
    let count = Int(try cmd(0x05, 0x80, 0x01, [])[0])
    let list = try cmd(0x05, 0x81, 0x06, [])
    let ids = list[1...min(5, max(count, 1))].filter { (1...5).contains($0) }
    guard ids.contains(p) else { throw HidError.refused("profile \(p) doesn't exist on the mouse") }

    // DPI stages: reply [p, active, count, 5 × 7 bytes] → write [00, active, count, …].
    let st = try cmd(0x04, 0x86, 0x26, [p])
    if st[2] == 5 { _ = try cmd(0x04, 0x06, 0x26, [0x00] + Array(st[1..<38])) }

    // Brightness per zone: reply [p, led, level].
    for led in LEDS {
      let b = try cmd(0x0F, 0x84, 0x03, [p, led])
      _ = try cmd(0x0F, 0x04, 0x03, [0x00, led, b[2]])
    }

    // Buttons, both layers: reply [p, btn, layer, cat, len, d0..d4]. Only write the ones that differ from live.
    for layer: UInt8 in [0x00, 0x01] {
      for btn in BUTTONS {
        let want = Array(try cmd(0x02, 0x8C, 0x0A, [p, btn, layer])[3..<10])
        let live = Array(try cmd(0x02, 0x8C, 0x0A, [0x00, btn, layer])[3..<10])
        if want == live { continue }
        // Never change left click on the normal layer (the app refuses it anyway): keep it as it is.
        if btn == 0x01, layer == 0x00 { continue }
        _ = try cmd(0x02, 0x0C, 0x0A, [0x00, btn, layer] + want)
      }
    }
  }
}
