// USB access from the Mouse Control app: the HyperSpeed dongle (1532:00AB) and the mouse on its cable (1532:00AA). Both
// have the same interfaces. With the cable in, the mouse answers there and the dongle replies status 4, so the cable wins.
// Same 90-byte feature-report protocol as web/src/protocol.ts (verified in probe/PHASE1.md / PHASE2.md):
//   [0] status [1] txn 1f [2..3] 0 [4] 0 [5] size [6] class [7] id [8..87] args [88] CRC = XOR 2..87 [89] 0
// Safety: `allowed(_:)` is the only gate. Reads (id bit 7 set) are allowed; writes only in the exact formats verified on
// this mouse (the same set the web app sends). Never 06/0A (reset flash), bootloader, or 05/08.

import Foundation
import IOKit.hid

struct RazerCommand { let cls: UInt8; let id: UInt8; let size: UInt8; let args: [UInt8] }

enum HidError: Error, CustomStringConvertible {
  case notFound, openFailed(Int32), refused(String), io(Int32), busy(String), mismatch, status(UInt8)
  var description: String {
    switch self {
    case .notFound: return "no dongle or USB cable found"
    case .openFailed(let r): return "couldn't open the mouse over USB (\(String(format: "0x%08x", r)))"
    case .refused(let s): return "refused: \(s)"
    case .io(let r): return "USB error \(String(format: "0x%08x", r))"
    case .busy(let last): return "mouse stayed busy (asleep, off, or on Bluetooth?) last reply: \(last)"
    case .mismatch: return "reply was for another command"
    case .status(let s): return "status \(s)"
    }
  }
}

final class RazerHid {
  static let VID = 0x1532, DONGLE = 0x00AB, CABLE = 0x00AA
  static let LEN = 90

  /// macOS only lets an app open a mouse's HID interface with Input Monitoring permission.
  static var access: String {
    switch IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) {
    case kIOHIDAccessTypeGranted: return "granted"
    case kIOHIDAccessTypeDenied: return "denied"
    default: return "unknown"
    }
  }
  /// Shows the system prompt once (and lists the app under Input Monitoring). Returns true if already granted.
  @discardableResult static func requestAccess() -> Bool { IOHIDRequestAccess(kIOHIDRequestTypeListenEvent) }

  /// The mouse is plugged in with its cable (needs no permission; doesn't open anything).
  static var cablePresent: Bool {
    let match = IOServiceMatching(kIOHIDDeviceKey) as NSMutableDictionary
    match[kIOHIDVendorIDKey] = VID
    match[kIOHIDProductIDKey] = CABLE
    let s = IOServiceGetMatchingService(kIOMainPortDefault, match)
    if s != 0 { IOObjectRelease(s) }
    return s != 0
  }

  /// All USB I/O runs on this queue (IOHID calls block).
  static let queue = DispatchQueue(label: "mousecontrol.hid")
  static let shared = RazerHid()

  private var manager: IOHIDManager?
  private var device: IOHIDDevice?
  private var pid = 0
  /// How the open device is connected, for labels.
  var connection: String { pid == RazerHid.CABLE ? "USB cable" : "Dongle" }

  /// Is this command allowed to be sent from the app? Returns why not, or nil.
  /// Reads are allowed. Writes: exactly the formats the web app sends, each verified on this mouse over WebHID
  /// (probe/PHASE1–3.md), with their argument ranges checked here too. Profile byte: 0 = live (not saved), 1–5 = stored.
  static func allowed(_ c: RazerCommand) -> String? {
    if c.cls == 0x06 && c.id == 0x0A { return "reset flash is never sent" }
    if c.cls == 0x05 && c.id == 0x08 { return "profile info write is never sent" }
    if c.cls == 0x00 && (c.id == 0x03 || c.id == 0x04) { return "mode/bootloader commands are never sent" }
    if c.id & 0x80 != 0 { return nil }
    let a = c.args, leds: Set<UInt8> = [0x01, 0x04, 0x0A]
    let stored = 1...5 as ClosedRange<UInt8>, anyProfile = 0...5 as ClosedRange<UInt8>
    func u16(_ i: Int) -> Int { Int(a[i]) << 8 | Int(a[i + 1]) }
    func dpiOK(_ v: Int) -> Bool { (100...30000).contains(v) }

    switch (c.cls, c.id) {
    case (0x04, 0x05): // current DPI: [p 1–5, xHi, xLo, yHi, yLo, 0, 0]
      guard c.size == 0x07, a.count == 7, stored.contains(a[0]), dpiOK(u16(1)), dpiOK(u16(3)), a[5] == 0, a[6] == 0
      else { return "DPI: exact shape only" }
      return nil
    case (0x04, 0x06): // DPI stages: [p, active, n, n × (i, xHi, xLo, yHi, yLo, 0, 0)], zero-padded up to 38 bytes
      guard c.size == 0x26, a.count >= 3, anyProfile.contains(a[0]) else { return "stages: exact shape only" }
      let n = Int(a[2])
      guard (1...5).contains(n), (1...n).contains(Int(a[1])), a.count == 3 + 7 * n || a.count == 38,
            a.count < 3 + 7 * n + 1 || a[(3 + 7 * n)...].allSatisfy({ $0 == 0 }) else { return "stages: exact shape only" }
      for i in 0..<n {
        let o = 3 + i * 7
        guard a[o] == UInt8(i + 1), dpiOK(u16(o + 1)), dpiOK(u16(o + 3)), a[o + 5] == 0, a[o + 6] == 0 else { return "stages: exact shape only" }
      }
      if a[0] == 0x00, n != 5 { return "live stages: five stages only" }
      return nil
    case (0x00, 0x05): // polling rate: 01 = 1000 Hz, 02 = 500, 08 = 125
      guard c.size == 0x01, a.count == 1, [0x01, 0x02, 0x08].contains(a[0]) else { return "polling: 1000/500/125 Hz only" }
      return nil
    case (0x07, 0x03): // sleep timer, seconds (60–900)
      guard c.size == 0x02, a.count == 2, (60...900).contains(u16(0)) else { return "sleep: 60–900 s only" }
      return nil
    case (0x02, 0x17): // smart reel: [p 1–5, on]
      guard c.size == 0x02, a.count == 2, stored.contains(a[0]), a[1] <= 1 else { return "smart reel: exact shape only" }
      return nil
    case (0x0F, 0x04): // brightness: [p, led, level]
      guard c.size == 0x03, a.count == 3, anyProfile.contains(a[0]), leds.contains(a[1]) else { return "brightness: exact shape only" }
      return nil
    case (0x0F, 0x02): // effect: static [p, led, 01, 00, 00, 01, r, g, b] or spectrum [p, led, 03, 00, 00, 00]
      guard a.count >= 2, anyProfile.contains(a[0]), leds.contains(a[1]) else { return "effect: exact shape only" }
      if c.size == 0x09, a.count == 9, Array(a[2...5]) == [0x01, 0x00, 0x00, 0x01] { return nil }
      if c.size == 0x06, a.count == 6, Array(a[2...5]) == [0x03, 0x00, 0x00, 0x00] { return nil }
      return "effect: static colour or spectrum only"
    case (0x02, 0x0C): // button: [p, btn, layer, cat, len, d0..d4]
      guard c.size == 0x0A, a.count == 10, anyProfile.contains(a[0]), a[2] <= 0x01, a[4] <= 5,
            HidSwitcher.BUTTONS.contains(a[1]) else { return "button: exact shape only" }
      // Left click on the normal layer must stay left click, or the mouse could become unusable.
      if a[1] == 0x01, a[2] == 0x00, Array(a[3...9]) != [0x01, 0x01, 0x01, 0, 0, 0, 0] { return "left click must stay left click" }
      return nil
    case (0x05, 0x02), (0x05, 0x03): // create / delete stored profile 2–5 (profile 1 is never deleted)
      guard c.size == 0x01, a.count == 1, (2...5).contains(a[0]) else { return "profiles 2–5 only" }
      return nil
    default:
      return "write \(String(format: "%02x/%02x", c.cls, c.id)) not allowed"
    }
  }

  static func frame(_ c: RazerCommand) -> [UInt8] {
    var r = [UInt8](repeating: 0, count: LEN)
    r[1] = 0x1F; r[5] = c.size; r[6] = c.cls; r[7] = c.id
    for (i, b) in c.args.prefix(80).enumerated() { r[8 + i] = b }
    r[88] = r[2..<88].reduce(0, ^)
    return r
  }

  /// Finds the control interface (Generic Desktop / Mouse collection with a 90-byte feature report) of the cable if it's
  /// plugged in, else of the dongle. Checked on every call, so plugging the cable in or out is followed.
  func open() throws {
    let want = RazerHid.cablePresent ? RazerHid.CABLE : RazerHid.DONGLE
    if device != nil, pid == want { return }
    close()
    let m = IOHIDManagerCreate(kCFAllocatorDefault, IOOptionBits(kIOHIDOptionsTypeNone))
    IOHIDManagerSetDeviceMatching(m, [kIOHIDVendorIDKey: RazerHid.VID, kIOHIDProductIDKey: want,
                                      kIOHIDDeviceUsagePageKey: 0x01, kIOHIDDeviceUsageKey: 0x02] as CFDictionary)
    let set = IOHIDManagerCopyDevices(m) as? Set<IOHIDDevice> ?? []
    guard let d = set.first(where: { (IOHIDDeviceGetProperty($0, kIOHIDMaxFeatureReportSizeKey as CFString) as? Int ?? 0) >= RazerHid.LEN })
    else { throw HidError.notFound }
    let r = IOHIDDeviceOpen(d, IOOptionBits(kIOHIDOptionsTypeNone)) // shared, not seized: Chrome can use it too
    guard r == kIOReturnSuccess else { throw HidError.openFailed(r) }
    manager = m; device = d; pid = want
  }

  func close() {
    if let d = device { IOHIDDeviceClose(d, IOOptionBits(kIOHIDOptionsTypeNone)) }
    device = nil; manager = nil
  }

  /// Sends one command and returns reply args (bytes 8..87). Blocking; call off the main thread.
  func send(_ c: RazerCommand) throws -> [UInt8] {
    if let why = RazerHid.allowed(c) { throw HidError.refused(why) }
    try open()
    guard let d = device else { throw HidError.notFound }
    let req = RazerHid.frame(c)
    var r = req.withUnsafeBufferPointer { IOHIDDeviceSetReport(d, kIOHIDReportTypeFeature, 0, $0.baseAddress!, RazerHid.LEN) }
    if r != kIOReturnSuccess { close(); throw HidError.io(r) }
    var last = "none"
    for attempt in 1...10 {
      usleep(attempt == 1 ? 30_000 : 60_000)
      // Same size as Chrome's receiveFeatureReport(0): exactly 90 bytes, no report-id byte.
      var buf = [UInt8](repeating: 0, count: RazerHid.LEN)
      var len = CFIndex(buf.count)
      r = buf.withUnsafeMutableBufferPointer { IOHIDDeviceGetReport(d, kIOHIDReportTypeFeature, 0, $0.baseAddress!, &len) }
      if r != kIOReturnSuccess { close(); throw HidError.io(r) }
      let res = Array(buf.prefix(len))
      last = "len \(len), try \(attempt): " + res.prefix(12).map { String(format: "%02x", $0) }.joined(separator: " ")
        + (res.count > 88 ? " … crc \(String(format: "%02x", res[88]))" : "")
      guard res.count >= RazerHid.LEN else { continue }
      let status = res[0]
      if status == 0x01 || status == 0x00 { continue } // busy / new
      guard res[6] == c.cls, res[7] == c.id else { throw HidError.mismatch }
      guard status == 0x02 else { throw HidError.status(status) }
      return Array(res[8..<88])
    }
    throw HidError.busy(last)
  }
}
