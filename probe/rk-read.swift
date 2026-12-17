// Read-only probe for the Royal Kludge RK-S98 (VID 0x258A, PID 0x0150).
// Only IOHIDDeviceGetReport(kIOHIDReportTypeFeature) is called. Nothing is ever written.
// Build: swiftc -O probe/rk-read.swift -o probe/rk-read
import Foundation
import IOKit.hid

let vid = 0x258A, pid = 0x0150
let featureIDs: [Int: Int] = [5: 5, 6: 1031, 10: 7]   // report ID -> payload length (from descriptor)

func prop(_ d: IOHIDDevice, _ k: String) -> Int {
    (IOHIDDeviceGetProperty(d, k as CFString) as? NSNumber)?.intValue ?? -1
}
func hex(_ b: ArraySlice<UInt8>) -> String { b.map { String(format: "%02x", $0) }.joined(separator: " ") }

let mgr = IOHIDManagerCreate(kCFAllocatorDefault, IOOptionBits(kIOHIDOptionsTypeNone))
IOHIDManagerSetDeviceMatching(mgr, [kIOHIDVendorIDKey: vid, kIOHIDProductIDKey: pid] as CFDictionary)
guard let set = IOHIDManagerCopyDevices(mgr) as? Set<IOHIDDevice>, !set.isEmpty else {
    print("RK-S98 not found (is it connected by dongle/cable?)"); exit(1)
}
for d in set.sorted(by: { prop($0, kIOHIDLocationIDKey) < prop($1, kIOHIDLocationIDKey) }) {
    let up = prop(d, kIOHIDPrimaryUsagePageKey), u = prop(d, kIOHIDPrimaryUsageKey)
    let feat = prop(d, kIOHIDMaxFeatureReportSizeKey)
    print(String(format: "== loc 0x%08x  usage 0x%04x:0x%02x  maxFeature %d", prop(d, kIOHIDLocationIDKey), up, u, feat))
    if feat <= 0 || up < 0xFF00 { continue }
    let r = IOHIDDeviceOpen(d, IOOptionBits(kIOHIDOptionsTypeNone))
    if r != kIOReturnSuccess { print(String(format: "   open failed 0x%08x (Input Monitoring?)", r)); continue }
    for (rid, len) in featureIDs.sorted(by: { $0.key < $1.key }) {
        var buf = [UInt8](repeating: 0, count: len + 1); buf[0] = UInt8(rid)
        var n = buf.count
        let rr = IOHIDDeviceGetReport(d, kIOHIDReportTypeFeature, CFIndex(rid), &buf, &n)
        if rr != kIOReturnSuccess { print(String(format: "   feature %02x: error 0x%08x", rid, rr)); continue }
        let body = buf[0..<n]
        let nz = body.enumerated().filter { $0.element != 0 }.count
        print(String(format: "   feature %02x: %d bytes, %d non-zero", rid, n, nz))
        // print first 96 bytes, then any later non-zero runs
        print("     " + hex(body.prefix(96)))
        if n > 96 {
            var i = 96
            while i < n {
                let row = body[i..<min(i + 32, n)]
                if row.contains(where: { $0 != 0 }) { print(String(format: "     +%04d ", i) + hex(row)) }
                i += 32
            }
        }
    }
    IOHIDDeviceClose(d, IOOptionBits(kIOHIDOptionsTypeNone))
}
