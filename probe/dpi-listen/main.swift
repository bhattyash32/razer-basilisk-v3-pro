// LISTEN-ONLY: prints the mouse's vendor input reports (ids 4, 5, 8, 9) from the dongle while you press the DPI
// button. Sends nothing. Key, click and movement reports are never printed.
//   swiftc probe/dpi-listen/main.swift -o /tmp/dpi-listen && /tmp/dpi-listen [seconds]
import Foundation
import IOKit.hid

setbuf(stdout, nil)
let secs = CommandLine.arguments.count > 1 ? Double(CommandLine.arguments[1]) ?? 30 : 30
print("input monitoring granted:", IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) == kIOHIDAccessTypeGranted)
let m = IOHIDManagerCreate(kCFAllocatorDefault, IOOptionBits(kIOHIDOptionsTypeNone))
IOHIDManagerSetDeviceMatching(m, [kIOHIDVendorIDKey: 0x1532, kIOHIDProductIDKey: 0x00AB] as CFDictionary)
var bufs: [UnsafeMutablePointer<UInt8>] = []
for d in IOHIDManagerCopyDevices(m) as? Set<IOHIDDevice> ?? [] {
  let size = IOHIDDeviceGetProperty(d, kIOHIDMaxInputReportSizeKey as CFString) as? Int ?? 0
  let page = IOHIDDeviceGetProperty(d, kIOHIDPrimaryUsagePageKey as CFString) as? Int ?? 0
  let usage = IOHIDDeviceGetProperty(d, kIOHIDPrimaryUsageKey as CFString) as? Int ?? 0
  guard page == 1, size > 8 else { continue } // the composite interface only
  let r = IOHIDDeviceOpen(d, IOOptionBits(kIOHIDOptionsTypeNone))
  print("open \(page):\(usage) max \(size) →", String(format: "0x%08x", UInt32(bitPattern: r)))
  guard r == kIOReturnSuccess else { continue }
  let b = UnsafeMutablePointer<UInt8>.allocate(capacity: size); bufs.append(b)
  IOHIDDeviceRegisterInputReportCallback(d, b, size, { _, _, _, _, id, p, n in
    guard [4, 5, 8, 9].contains(id) else { return }
    print("rid \(id):", (0..<n).map { String(format: "%02x", p[$0]) }.joined(separator: " "))
  }, nil)
  IOHIDDeviceScheduleWithRunLoop(d, CFRunLoopGetMain(), CFRunLoopMode.defaultMode.rawValue)
}
CFRunLoopRunInMode(.defaultMode, secs, false)
