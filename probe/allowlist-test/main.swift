// Checks RazerHid.allowed() (launcher/hid.swift) against every write the web app can build. Sends nothing.
import Foundation
enum HidSwitcher { static let BUTTONS: [UInt8] = [0x01, 0x02, 0x03, 0x04, 0x05, 0x09, 0x0A, 0x34, 0x35, 0x6A, 0x60, 0x0F, 0x0E] }
struct C: Decodable { let cls: UInt8; let id: UInt8; let size: UInt8; let args: [UInt8] }
struct Cases: Decodable { let ok: [C]; let bad: [C] }
let cases = try JSONDecoder().decode(Cases.self, from: FileHandle.standardInput.readDataToEndOfFile())
var fails = 0
func show(_ c: C) -> String { String(format: "%02x/%02x", c.cls, c.id) + " " + c.args.map { String(format: "%02x", $0) }.joined(separator: " ") }
for c in cases.ok { if let why = RazerHid.allowed(RazerCommand(cls: c.cls, id: c.id, size: c.size, args: c.args)) { fails += 1; print("✗ refused \(show(c)): \(why)") } }
for c in cases.bad { if RazerHid.allowed(RazerCommand(cls: c.cls, id: c.id, size: c.size, args: c.args)) == nil { fails += 1; print("✗ allowed \(show(c))") } }
print(fails == 0 ? "allowlist: \(cases.ok.count) web writes allowed, \(cases.bad.count) bad ones refused" : "\(fails) failures")
exit(fails == 0 ? 0 : 1)
