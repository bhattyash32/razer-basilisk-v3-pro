// Live DPI: the mouse announces each DPI change in an input report, so nothing is polled and nothing is sent.
//   report 05: [05, 02, xHi, xLo, yHi, yLo, …]
// Updates the menu-bar menu and shows a small overlay in the bottom-right corner for a moment.

import AppKit
import IOKit.hid
import os

private let dpiLog = Logger(subsystem: "local.mousecontrol.launcher", category: "dpi")

/// Input report → X DPI, or nil when it isn't a DPI announcement.
func parseDpiReport(id: UInt32, _ b: [UInt8]) -> Int? {
  guard id == 5, b.count >= 6, b[0] == 0x05, b[1] == 0x02 else { return nil }
  let x = Int(b[2]) << 8 | Int(b[3])
  return (100...30000).contains(x) ? x : nil
}

final class DpiWatcher {
  static let shared = DpiWatcher()
  /// Runs on the main thread for every announced change.
  var onChange: ((Int) -> Void)?
  private(set) var last: (dpi: Int, at: Date)?

  private var manager: IOHIDManager?
  private var open: [IOHIDDevice: UnsafeMutablePointer<UInt8>] = [:]

  /// Needs Input Monitoring (the app never asks for it here). Only this mouse is opened, and only report 05 is looked at.
  func start() {
    guard manager == nil, RazerHid.access == "granted" else { return }
    let m = IOHIDManagerCreate(kCFAllocatorDefault, IOOptionBits(kIOHIDOptionsTypeNone))
    IOHIDManagerSetDeviceMatchingMultiple(m, [
      [kIOHIDVendorIDKey: 0x1532, kIOHIDProductIDKey: 0x00AB], // HyperSpeed dongle
      [kIOHIDVendorIDKey: 0x1532, kIOHIDProductIDKey: 0x00AA], // USB cable
      [kIOHIDVendorIDKey: 0x068E, kIOHIDProductIDKey: 0x00AC], // Bluetooth
    ] as CFArray)
    let me = Unmanaged.passUnretained(self).toOpaque()
    IOHIDManagerRegisterDeviceMatchingCallback(m, { ctx, _, _, d in
      Unmanaged<DpiWatcher>.fromOpaque(ctx!).takeUnretainedValue().added(d)
    }, me)
    IOHIDManagerRegisterDeviceRemovalCallback(m, { ctx, _, _, d in
      Unmanaged<DpiWatcher>.fromOpaque(ctx!).takeUnretainedValue().removed(d)
    }, me)
    // Common modes: keeps working while the menu is open.
    IOHIDManagerScheduleWithRunLoop(m, CFRunLoopGetMain(), CFRunLoopMode.commonModes.rawValue)
    manager = m
  }

  private func added(_ d: IOHIDDevice) {
    let size = IOHIDDeviceGetProperty(d, kIOHIDMaxInputReportSizeKey as CFString) as? Int ?? 0
    // The dongle and the cable have several interfaces; the one with report 05 is the only one with reports over 8 bytes.
    let usb = IOHIDDeviceGetProperty(d, kIOHIDTransportKey as CFString) as? String == "USB"
    guard open[d] == nil, size > 8 || (!usb && size >= 6) else { return }
    let r = IOHIDDeviceOpen(d, IOOptionBits(kIOHIDOptionsTypeNone))
    guard r == kIOReturnSuccess else {
      return dpiLog.error("couldn't listen for DPI changes: \(String(r, radix: 16), privacy: .public)")
    }
    let buf = UnsafeMutablePointer<UInt8>.allocate(capacity: size)
    open[d] = buf
    IOHIDDeviceRegisterInputReportCallback(d, buf, size, { ctx, _, _, _, id, p, n in
      guard id == 5 else { return }
      Unmanaged<DpiWatcher>.fromOpaque(ctx!).takeUnretainedValue().report(id, Array(UnsafeBufferPointer(start: p, count: n)))
    }, Unmanaged.passUnretained(self).toOpaque())
    IOHIDDeviceScheduleWithRunLoop(d, CFRunLoopGetMain(), CFRunLoopMode.commonModes.rawValue)
    let cable = IOHIDDeviceGetProperty(d, kIOHIDProductIDKey as CFString) as? Int == RazerHid.CABLE
    dpiLog.notice("listening for DPI changes (\(usb ? (cable ? "USB cable" : "dongle") : "Bluetooth", privacy: .public))")
  }

  private func removed(_ d: IOHIDDevice) {
    guard let buf = open.removeValue(forKey: d) else { return }
    IOHIDDeviceUnscheduleFromRunLoop(d, CFRunLoopGetMain(), CFRunLoopMode.commonModes.rawValue)
    IOHIDDeviceClose(d, IOOptionBits(kIOHIDOptionsTypeNone))
    buf.deallocate()
  }

  private func report(_ id: UInt32, _ b: [UInt8]) {
    dpiLog.notice("report 05: \(b.prefix(8).map { String(format: "%02x", $0) }.joined(separator: " "), privacy: .public)")
    guard let x = parseDpiReport(id: id, b) else { return }
    last = (x, Date())
    onChange?(x)
  }
}

/// "4000 DPI" in the bottom-right corner of the screen the pointer is on. Never takes focus or clicks.
final class DpiOverlay {
  static let shared = DpiOverlay()
  static let SECONDS = 2.0
  private static let KEY = "dpiOverlayOff"
  static var enabled: Bool {
    get { !UserDefaults.standard.bool(forKey: KEY) }
    set { UserDefaults.standard.set(!newValue, forKey: KEY) }
  }

  private let size = NSSize(width: 190, height: 76)
  private var hide: DispatchWorkItem?
  private let value = NSTextField(labelWithString: "")
  private lazy var panel: NSPanel = {
    let p = NSPanel(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel],
                    backing: .buffered, defer: false)
    p.level = .statusBar
    p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    p.ignoresMouseEvents = true
    p.hidesOnDeactivate = false
    p.isOpaque = false
    p.backgroundColor = .clear
    p.hasShadow = true
    p.appearance = NSAppearance(named: .darkAqua)
    p.contentView = content()
    return p
  }()

  func content() -> NSView {
    let v = NSView(frame: NSRect(origin: .zero, size: size))
    v.wantsLayer = true
    v.layer?.backgroundColor = NSColor(srgbRed: 0.07, green: 0.08, blue: 0.10, alpha: 0.94).cgColor
    v.layer?.cornerRadius = 16
    v.layer?.borderWidth = 1
    v.layer?.borderColor = NSColor(white: 1, alpha: 0.14).cgColor
    let icon = NSImageView(image: NSImage(systemSymbolName: "computermouse.fill", accessibilityDescription: "Mouse")!
      .withSymbolConfiguration(.init(pointSize: 24, weight: .regular))!)
    icon.contentTintColor = NSColor(srgbRed: 0.18, green: 0.91, blue: 0.73, alpha: 1)
    value.font = .monospacedDigitSystemFont(ofSize: 30, weight: .bold)
    value.textColor = .white
    let unit = NSTextField(labelWithString: "DPI")
    unit.font = .systemFont(ofSize: 13, weight: .semibold)
    unit.textColor = NSColor(white: 1, alpha: 0.6)
    let text = NSStackView(views: [value, unit])
    text.alignment = .firstBaseline
    text.spacing = 5
    let row = NSStackView(views: [icon, text])
    row.alignment = .centerY
    row.spacing = 12
    row.translatesAutoresizingMaskIntoConstraints = false
    v.addSubview(row)
    NSLayoutConstraint.activate([row.centerXAnchor.constraint(equalTo: v.centerXAnchor),
                                 row.centerYAnchor.constraint(equalTo: v.centerYAnchor)])
    return v
  }

  func setValue(_ dpi: Int) { value.stringValue = "\(dpi)" }

  func show(_ dpi: Int) {
    guard DpiOverlay.enabled else { return }
    setValue(dpi)
    let at = NSEvent.mouseLocation
    if let area = (NSScreen.screens.first { NSMouseInRect(at, $0.frame, false) } ?? NSScreen.main)?.visibleFrame {
      panel.setFrameOrigin(NSPoint(x: area.maxX - size.width - 24, y: area.minY + 24))
    }
    NSAnimationContext.runAnimationGroup { $0.duration = 0; panel.animator().alphaValue = 1 } // also stops a fade-out
    panel.orderFrontRegardless()

    hide?.cancel()
    let h = DispatchWorkItem { [weak self] in
      guard let self else { return }
      NSAnimationContext.runAnimationGroup({ $0.duration = 0.35; self.panel.animator().alphaValue = 0 }) {
        if self.panel.alphaValue == 0 { self.panel.orderOut(nil) } // not if it was shown again meanwhile
      }
    }
    hide = h
    DispatchQueue.main.asyncAfter(deadline: .now() + DpiOverlay.SECONDS, execute: h)
  }
}
