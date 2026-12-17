// READ-ONLY check of launcher/hid.swift against the dongle: firmware, battery, DPI stages of profile 1, profile list.
// Build + run (Terminal panel):
//   swiftc launcher/hid.swift probe/hid-read/main.swift -o /tmp/hid-read && /tmp/hid-read
import Foundation

func hex(_ b: [UInt8]) -> String { b.map { String(format: "%02x", $0) }.joined(separator: " ") }

let hid = RazerHid()
let reads: [(String, RazerCommand, Int)] = [
  ("firmware", RazerCommand(cls: 0x00, id: 0x81, size: 0x02, args: []), 2),
  ("battery", RazerCommand(cls: 0x07, id: 0x80, size: 0x02, args: []), 2),
  ("profile list", RazerCommand(cls: 0x05, id: 0x81, size: 0x06, args: []), 6),
  ("DPI stages p1", RazerCommand(cls: 0x04, id: 0x86, size: 0x26, args: [0x01]), 38),
]
for (label, cmd, n) in reads {
  print("> \(label)  \(hex(Array(RazerHid.frame(cmd).prefix(9))))")
  do { print("  < \(hex(Array(try hid.send(cmd).prefix(n))))") }
  catch { print("  ✗ \(error)") }
}
hid.close()
