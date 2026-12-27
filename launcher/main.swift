// Mouse Control: a small Mac app that serves the built web UI (bundled in Contents/Resources/web) on
// http://127.0.0.1:<PORT> and shows it in its own window (window.swift). The page can also be opened in Chrome, where it
// uses WebHID directly; in the app's window it reaches the dongle through /api/hid/exchange.
//
// Security: listens on the loopback interface only, serves only files inside the bundled web folder, and rejects
// requests whose Host header isn't 127.0.0.1/localhost (blocks DNS-rebinding pages).
// The Bluetooth bridge (ble.swift) is reachable only as POST /api/ble/* with a JSON body and an Origin on the allowlist,
// so other websites can't use it.
// The port is fixed so the page's origin (and so its saved settings in localStorage) stays the same between runs.

import AppKit
import Network

let PORT: UInt16 = 47811
let URL_STRING = "http://127.0.0.1:\(PORT)/"
let ALLOWED_HOSTS: Set<String> = ["127.0.0.1:\(PORT)", "localhost:\(PORT)"]
// Pages allowed to use the Bluetooth bridge: the app itself, and the dev server (cross-origin, so it gets CORS headers).
let SELF_ORIGINS: Set<String> = ["http://127.0.0.1:\(PORT)", "http://localhost:\(PORT)"]
let DEV_ORIGINS: Set<String> = ["http://127.0.0.1:5173"]

var bleBridge: BleBridge? // created on first use, so macOS only asks for Bluetooth permission when it's needed
func ble() -> BleBridge { if bleBridge == nil { bleBridge = BleBridge() }; return bleBridge! }

let webRoot: URL = Bundle.main.resourceURL!.appendingPathComponent("web").standardizedFileURL

let MIME: [String: String] = [
  "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
  "json": "application/json", "svg": "image/svg+xml", "png": "image/png", "ico": "image/x-icon",
  "webmanifest": "application/manifest+json", "woff2": "font/woff2", "txt": "text/plain; charset=utf-8",
]

/// Shows the app's window.
func openUI(hash: String? = nil) { MainWindow.shared.show(hash: hash) }

/// Opens the page in a Chromium browser instead (WebHID works there without the app relaying the dongle).
func openInBrowser(hash: String? = nil) {
  let url = URL(string: URL_STRING + (hash.map { "#\($0)" } ?? ""))!
  // WebHID only works in Chromium browsers: prefer Chrome, then Edge, then Brave; else the default browser.
  for id in ["com.google.Chrome", "com.microsoft.edgemac", "com.brave.Browser"] {
    if let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) {
      NSWorkspace.shared.open([url], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration())
      return
    }
  }
  NSWorkspace.shared.open(url)
}

func respond(_ c: NWConnection, _ status: String, _ headers: [String: String] = [:], _ body: Data = Data(), head: Bool = false) {
  var h = "HTTP/1.1 \(status)\r\n"
  var all = headers
  all["Content-Length"] = String(body.count)
  all["Connection"] = "close"
  all["X-Content-Type-Options"] = "nosniff"
  all["Cache-Control"] = "no-cache"
  for (k, v) in all { h += "\(k): \(v)\r\n" }
  h += "\r\n"
  var out = Data(h.utf8)
  if !head { out.append(body) }
  c.send(content: out, completion: .contentProcessed { _ in c.cancel() })
}

struct Request { let method: String; let path: String; let headers: [String: String]; let body: Data }

func handle(_ c: NWConnection, _ r: Request) {
  guard ALLOWED_HOSTS.contains(r.headers["host"]?.lowercased() ?? "") else { return respond(c, "403 Forbidden") }
  if r.path.hasPrefix("/api/") { return handleApi(c, r) }
  guard r.method == "GET" || r.method == "HEAD" else { return respond(c, "405 Method Not Allowed", ["Allow": "GET, HEAD"]) }

  var path = r.path
  if let q = path.firstIndex(where: { $0 == "?" || $0 == "#" }) { path = String(path[..<q]) }
  path = path.removingPercentEncoding ?? "/"
  if path.hasSuffix("/") { path += "index.html" }
  let file = webRoot.appendingPathComponent(String(path.drop(while: { $0 == "/" }))).standardizedFileURL
  // Only files inside the bundled web folder.
  guard file.path.hasPrefix(webRoot.path + "/"),
        let data = try? Data(contentsOf: file) else { return respond(c, "404 Not Found") }
  let type = MIME[file.pathExtension.lowercased()] ?? "application/octet-stream"
  respond(c, "200 OK", ["Content-Type": type], data, head: r.method == "HEAD")
}

func hexBytes(_ s: String) -> [UInt8]? {
  let t = s.replacingOccurrences(of: " ", with: "")
  guard t.count % 2 == 0, t.count <= 512 else { return nil }
  var out: [UInt8] = []
  var i = t.startIndex
  while i < t.endIndex {
    let j = t.index(i, offsetBy: 2)
    guard let b = UInt8(t[i..<j], radix: 16) else { return nil }
    out.append(b); i = j
  }
  return out
}
func toHex(_ b: [UInt8]) -> String { b.map { String(format: "%02x", $0) }.joined() }

func handleApi(_ c: NWConnection, _ r: Request) {
  let origin = r.headers["origin"] ?? ""
  let isDev = DEV_ORIGINS.contains(origin)
  guard SELF_ORIGINS.contains(origin) || isDev else { return respond(c, "403 Forbidden") }
  var cors: [String: String] = [:]
  if isDev { cors = ["Access-Control-Allow-Origin": origin, "Vary": "Origin"] }
  if r.method == "OPTIONS" && isDev {
    return respond(c, "204 No Content", cors.merging(["Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600"]) { a, _ in a })
  }
  guard r.method == "POST" else { return respond(c, "405 Method Not Allowed", ["Allow": "POST"]) }
  guard (r.headers["content-type"] ?? "").lowercased().hasPrefix("application/json") else { return respond(c, "415 Unsupported Media Type") }
  func json(_ code: String, _ obj: [String: Any]) {
    let body = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8)
    respond(c, code, cors.merging(["Content-Type": "application/json"]) { a, _ in a }, body)
  }
  let body = (try? JSONSerialization.jsonObject(with: r.body.isEmpty ? Data("{}".utf8) : r.body)) as? [String: Any] ?? [:]
  switch r.path {
  case "/api/apps/state":
    json("200 OK", AppWatcher.shared.state())
  case "/api/apps/set":
    if let err = AppWatcher.shared.set(from: body) { return json("400 Bad Request", ["error": err]) }
    json("200 OK", AppWatcher.shared.state())
  case "/api/hid/status":
    // USB reachability (dongle or cable) from this app (read-only: firmware + battery). {"request": true} shows the permission prompt.
    if body["request"] as? Bool == true { RazerHid.requestAccess() }
    RazerHid.queue.async {
      var out: [String: Any] = ["access": RazerHid.access]
      do {
        let fw = try RazerHid.shared.send(RazerCommand(cls: 0x00, id: 0x81, size: 0x02, args: []))
        out["found"] = true
        out["connection"] = RazerHid.shared.connection
        out["firmware"] = "\(fw[0]).\(fw[1])"
        if let b = try? RazerHid.shared.send(RazerCommand(cls: 0x07, id: 0x80, size: 0x02, args: [])) {
          out["battery"] = Int((Double(b[1]) / 255 * 100).rounded())
        } else { out["battery"] = NSNull() } // mouse asleep / on Bluetooth: only the dongle answers
      } catch {
        out["found"] = false
        out["error"] = "\(error)"
      }
      DispatchQueue.main.async { json("200 OK", out) }
    }
  case "/api/hid/exchange":
    // One command over USB (cable if plugged in, else dongle); RazerHid.allowed() decides (reads, plus writes only once verified).
    guard let cls = body["cls"] as? Int, let id = body["id"] as? Int, let size = body["size"] as? Int,
          (0...255).contains(cls), (0...255).contains(id), (0...80).contains(size),
          let args = hexBytes(body["args"] as? String ?? ""), args.count <= 80
    else { return json("400 Bad Request", ["error": "cls, id, size (0–80) and args (hex, ≤80 bytes) required"]) }
    let cmd = RazerCommand(cls: UInt8(cls), id: UInt8(id), size: UInt8(size), args: args)
    RazerHid.queue.async {
      let out: (String, [String: Any])
      do { out = ("200 OK", ["args": toHex(try RazerHid.shared.send(cmd)), "connection": RazerHid.shared.connection]) }
      catch HidError.refused(let why) { out = ("403 Forbidden", ["error": "refused: \(why)"]) }
      catch HidError.status(let st) { out = ("502 Bad Gateway", ["error": "mouse replied with status \(st)", "status": Int(st)]) }
      catch HidError.busy(let last) { out = ("503 Service Unavailable", ["error": "mouse not responding (asleep, off, or on Bluetooth?)", "busy": true, "detail": last]) }
      catch { out = ("503 Service Unavailable", ["error": "\(error)"]) }
      DispatchQueue.main.async { json(out.0, out.1) }
    }
  case "/api/ble/status":
    json("200 OK", ble().status())
  case "/api/ble/exchange":
    guard let k = (body["key"] as? String).flatMap(hexBytes), k.count == 4,
          let p = hexBytes(body["payload"] as? String ?? "") else { return json("400 Bad Request", ["error": "key (4 hex bytes) and payload (hex) required"]) }
    ble().exchange(key: k, payload: p) { result in
      switch result {
      case .success(let reply): json("200 OK", ["status": Int(reply.status), "data": toHex(reply.data)])
      case .failure(.refused(let why)): json("403 Forbidden", ["error": "refused: \(why)"])
      case .failure(let e): json("503 Service Unavailable", ["error": e.description])
      }
    }
  default:
    respond(c, "404 Not Found", cors)
  }
}

func serve(_ c: NWConnection) {
  c.start(queue: .main)
  var buf = Data()
  func read() {
    c.receive(minimumIncompleteLength: 1, maximumLength: 16384) { data, _, done, err in
      if let data { buf.append(data) }
      if let end = buf.range(of: Data("\r\n\r\n".utf8)) {
        let head = String(decoding: buf[..<end.lowerBound], as: UTF8.self)
        let lines = head.components(separatedBy: "\r\n")
        let parts = lines.first?.split(separator: " ") ?? []
        guard parts.count >= 2 else { return respond(c, "400 Bad Request") }
        var headers: [String: String] = [:]
        for l in lines.dropFirst() {
          guard let colon = l.firstIndex(of: ":") else { continue }
          headers[l[..<colon].lowercased()] = l[l.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        }
        let length = Int(headers["content-length"] ?? "0") ?? 0
        guard length <= 16384 else { return respond(c, "413 Payload Too Large") }
        let body = buf[end.upperBound...]
        if body.count >= length {
          return handle(c, Request(method: String(parts[0]), path: String(parts[1]), headers: headers, body: Data(body.prefix(length))))
        }
      }
      if done || err != nil || buf.count > 65536 { return c.cancel() }
      read()
    }
  }
  read()
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  var listener: NWListener?
  var status: StatusMenu?

  /// Started at login (or with MC_NO_OPEN / --background): stay in the menu bar and don't open the window.
  /// Opening the app by hand (Finder, Launchpad, Spotlight) still opens it.
  lazy var startInBackground: Bool = {
    let ev = NSAppleEventManager.shared().currentAppleEvent
    let atLogin = ev?.eventID == kAEOpenApplication &&
      ev?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
    return atLogin || ProcessInfo.processInfo.environment["MC_NO_OPEN"] != nil
      || CommandLine.arguments.contains("--background")
  }()

  func applicationDidFinishLaunching(_ n: Notification) {
    _ = startInBackground // read while the launch event is still current
    LoginItem.enableOnFirstRun()
    buildMenu()
    status = StatusMenu()
    AppWatcher.shared.start()
    LowBatteryAlert.shared.start()
    BatteryReader.shared.startBackgroundReads()
    let params = NWParameters.tcp
    params.allowLocalEndpointReuse = true
    params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: PORT)!)
    do {
      let l = try NWListener(using: params)
      l.newConnectionHandler = serve
      l.stateUpdateHandler = { state in
        switch state {
        case .ready: if !self.startInBackground { openUI() }
        case .failed(let e): self.fail("Couldn't start on port \(PORT): \(e.localizedDescription)\n\nIs another copy already running?")
        default: break
        }
      }
      l.start(queue: .main)
      listener = l
    } catch {
      fail("Couldn't start: \(error.localizedDescription)")
    }
  }

  // Opening the app again (Finder, Spotlight) re-opens the page.
  func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows: Bool) -> Bool { openUI(); return false }

  func fail(_ msg: String) {
    let a = NSAlert()
    a.messageText = "Mouse Control"
    a.informativeText = msg
    a.runModal()
    NSApp.terminate(nil)
  }

  @objc func open(_ sender: Any?) { openUI() }
  @objc func openBrowser(_ sender: Any?) { openInBrowser() }
  @objc func reload(_ sender: Any?) { MainWindow.shared.reload() }

  /// Shown while the window is open (the app is in the Dock then). Edit is what makes copy/paste work in text fields.
  func buildMenu() {
    let main = NSMenu()
    func sub(_ title: String, _ items: [(String, Selector?, String)]) {
      let it = NSMenuItem(); it.title = title
      let m = NSMenu(title: title)
      for (t, sel, key) in items {
        if t == "-" { m.addItem(.separator()) } else { m.addItem(withTitle: t, action: sel, keyEquivalent: key) }
      }
      it.submenu = m
      main.addItem(it)
    }
    sub("Mouse Control", [
      ("About Mouse Control", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""), ("-", nil, ""),
      ("Open in Browser", #selector(openBrowser(_:)), ""), ("-", nil, ""),
      ("Hide Mouse Control", #selector(NSApplication.hide(_:)), "h"),
      ("Quit Mouse Control", #selector(NSApplication.terminate(_:)), "q"),
    ])
    sub("Edit", [
      ("Undo", Selector(("undo:")), "z"), ("Redo", Selector(("redo:")), "Z"), ("-", nil, ""),
      ("Cut", #selector(NSText.cut(_:)), "x"), ("Copy", #selector(NSText.copy(_:)), "c"),
      ("Paste", #selector(NSText.paste(_:)), "v"), ("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    sub("View", [("Reload", #selector(reload(_:)), "r")])
    sub("Window", [
      ("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
      ("Close", #selector(NSWindow.performClose(_:)), "w"),
    ])
    NSApp.mainMenu = main
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory) // menu-bar app; it shows in the Dock only while its window is open
app.run()
