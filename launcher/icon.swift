// Draws the app icon (an original top-down mouse on a dark tile, matching the UI's colours) as a 1024×1024 PNG.
// Usage: swift launcher/icon.swift out.png
import AppKit

let S: CGFloat = 1024
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png"

let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(S), pixelsHigh: Int(S), bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                           bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let cg = NSGraphicsContext.current!.cgContext
cg.translateBy(x: 0, y: S); cg.scaleBy(x: 1, y: -1) // top-left origin

func rgb(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
  CGColor(red: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: a)
}
func linear(_ path: CGPath, _ colors: [CGColor], from: CGPoint, to: CGPoint) {
  cg.saveGState(); cg.addPath(path); cg.clip()
  let g = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: nil)!
  cg.drawLinearGradient(g, start: from, end: to, options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
  cg.restoreGState()
}

// Tile: the standard macOS icon grid (824 pt square, centred, continuous-ish corners), with a soft drop shadow.
let tile = CGPath(roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerWidth: 185, cornerHeight: 185, transform: nil)
cg.saveGState()
cg.setShadow(offset: CGSize(width: 0, height: -10), blur: 28, color: rgb(0x000000, 0.45))
cg.addPath(tile); cg.setFillColor(rgb(0x0b0d10)); cg.fillPath()
cg.restoreGState()
linear(tile, [rgb(0x1d2430), rgb(0x0b0d10)], from: CGPoint(x: 512, y: 100), to: CGPoint(x: 512, y: 924))

// Teal glow under the mouse.
cg.saveGState(); cg.addPath(tile); cg.clip()
let glow = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: [rgb(0x2ee6b8, 0.35), rgb(0x2ee6b8, 0)] as CFArray, locations: nil)!
cg.drawRadialGradient(glow, startCenter: CGPoint(x: 512, y: 560), startRadius: 0, endCenter: CGPoint(x: 512, y: 560), endRadius: 330, options: [])
cg.restoreGState()

// Mouse body: a top-down egg shape, narrower at the front.
let body = CGMutablePath()
body.move(to: CGPoint(x: 512, y: 210))
body.addCurve(to: CGPoint(x: 700, y: 520), control1: CGPoint(x: 640, y: 210), control2: CGPoint(x: 700, y: 380))
body.addCurve(to: CGPoint(x: 512, y: 830), control1: CGPoint(x: 712, y: 700), control2: CGPoint(x: 640, y: 830))
body.addCurve(to: CGPoint(x: 324, y: 520), control1: CGPoint(x: 384, y: 830), control2: CGPoint(x: 312, y: 700))
body.addCurve(to: CGPoint(x: 512, y: 210), control1: CGPoint(x: 324, y: 380), control2: CGPoint(x: 384, y: 210))
body.closeSubpath()
cg.saveGState()
cg.setShadow(offset: CGSize(width: 0, height: 18), blur: 40, color: rgb(0x000000, 0.6))
cg.addPath(body); cg.setFillColor(rgb(0xe6e9ed)); cg.fillPath()
cg.restoreGState()
linear(body, [rgb(0xffffff), rgb(0xe6e9ed), rgb(0xaab2bc)], from: CGPoint(x: 430, y: 230), to: CGPoint(x: 600, y: 830))

// Black details, clipped to the body: centre split between the buttons and a diagonal band.
cg.saveGState(); cg.addPath(body); cg.clip()
cg.setFillColor(rgb(0x0e1013))
cg.fill(CGRect(x: 494, y: 200, width: 36, height: 300))
let band = CGMutablePath()
band.move(to: CGPoint(x: 300, y: 590)); band.addLine(to: CGPoint(x: 730, y: 470))
band.addLine(to: CGPoint(x: 730, y: 500)); band.addLine(to: CGPoint(x: 300, y: 622)); band.closeSubpath()
cg.addPath(band); cg.fillPath()
cg.restoreGState()

// Scroll wheel, lit in the UI's accent colour.
let wheel = CGPath(roundedRect: CGRect(x: 489, y: 285, width: 46, height: 130), cornerWidth: 23, cornerHeight: 23, transform: nil)
cg.saveGState()
cg.setShadow(offset: .zero, blur: 36, color: rgb(0x2ee6b8, 0.9))
cg.addPath(wheel); cg.setFillColor(rgb(0x2ee6b8)); cg.fillPath()
cg.restoreGState()
linear(wheel, [rgb(0x7ff5d6), rgb(0x2ee6b8), rgb(0x14a985)], from: CGPoint(x: 512, y: 285), to: CGPoint(x: 512, y: 415))

NSGraphicsContext.current = nil
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print("wrote \(out)")
