// Per-app profile switching: watch which app is in front and switch the mouse to the profile assigned to it.
// Rules live in ~/Library/Application Support/Mouse Control/app-profiles.json and are edited from the web page
// (POST /api/apps/state, /api/apps/set). Switching itself goes through a `ProfileSwitcher` per connection:
// Bluetooth uses the verified `03 02 00 00` + id; the dongle path is added separately (see hid.swift when present).

import AppKit

struct AppRule: Codable, Equatable { var bundleId: String; var name: String; var profile: Int }

struct AppRules: Codable, Equatable {
  var enabled = false
  /// Profile for apps without a rule (nil = leave the profile alone).
  var defaultProfile: Int? = nil
  var rules: [AppRule] = []

  func profile(for bundleId: String) -> Int? { rules.first { $0.bundleId == bundleId }?.profile ?? defaultProfile }
}

/// Something that can make stored profile `n` the active one. `done(nil)` = switched, else the reason it didn't.
protocol ProfileSwitcher: AnyObject {
  var name: String { get }
  var available: Bool { get }
  func switchTo(_ n: Int, done: @escaping (String?) -> Void)
}

/// Bluetooth: the launcher's own bridge, with the tested select command.
final class BleSwitcher: ProfileSwitcher {
  let name = "Bluetooth"
  var available: Bool { ble().canReach }
  func switchTo(_ n: Int, done: @escaping (String?) -> Void) {
    ble().exchange(key: [0x03, 0x02, 0x00, 0x00], payload: [UInt8(n)]) { r in
      switch r {
      case .success(let reply): done(reply.status == 0x02 ? nil : reply.status == 0x03 ? "profile \(n) doesn't exist on the mouse" : "status \(reply.status)")
      case .failure(let e): done(e.description)
      }
    }
  }
}

final class AppWatcher {
  static let shared = AppWatcher()

  private(set) var rules = AppRules()
  private(set) var front: (bundleId: String, name: String)?
  /// Apps seen in front recently (newest first), so the page can offer them without asking for file access.
  private(set) var recent: [(bundleId: String, name: String)] = []
  private(set) var lastApplied: Int?
  private(set) var lastMessage = ""
  var switchers: [ProfileSwitcher] = [BleSwitcher(), HidSwitcher()]
  var onChange: (() -> Void)?

  private let file: URL = {
    let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("Mouse Control", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.appendingPathComponent("app-profiles.json")
  }()
  private var pending: DispatchWorkItem?

  func start() {
    if let d = try? Data(contentsOf: file), let r = try? JSONDecoder().decode(AppRules.self, from: d) { rules = r }
    let ws = NSWorkspace.shared
    ws.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] n in
      guard let app = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
      self?.activated(app)
    }
    if let app = ws.frontmostApplication { activated(app) }
  }

  func update(_ r: AppRules) {
    rules = r
    // Switching over the dongle needs Input Monitoring; ask (once, macOS shows its prompt) when switching is turned on.
    if r.enabled, RazerHid.access != "granted" { RazerHid.requestAccess() }
    if let d = try? JSONEncoder().encode(r) { try? d.write(to: file, options: .atomic) }
    lastApplied = nil // re-evaluate the app in front with the new rules
    if let f = front { schedule(f.bundleId) }
    onChange?()
  }

  private func activated(_ app: NSRunningApplication) {
    guard let id = app.bundleIdentifier, id != Bundle.main.bundleIdentifier else { return }
    let name = app.localizedName ?? id
    front = (id, name)
    recent.removeAll { $0.bundleId == id }
    recent.insert((id, name), at: 0)
    if recent.count > 25 { recent.removeLast() }
    schedule(id)
    onChange?()
  }

  /// Wait a moment so quick Cmd-Tab hops don't each send a switch.
  private func schedule(_ bundleId: String) {
    pending?.cancel()
    let w = DispatchWorkItem { [weak self] in self?.apply(for: bundleId) }
    pending = w
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: w)
  }

  private func apply(for bundleId: String, tries: Int = 0) {
    guard rules.enabled, let want = rules.profile(for: bundleId), (1...5).contains(want), want != lastApplied else { return }
    guard let sw = switchers.first(where: { $0.available }) else {
      // Bluetooth takes a moment to come up after launch: try a few more times before giving up.
      if tries < 3 {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
          if self?.front?.bundleId == bundleId { self?.apply(for: bundleId, tries: tries + 1) }
        }
      } else { lastMessage = "Mouse not connected"; onChange?() }
      return
    }
    sw.switchTo(want) { [weak self] err in
      guard let self else { return }
      if let err { self.lastMessage = "Couldn't switch to profile \(want): \(err)" }
      else { self.lastApplied = want; self.lastMessage = "Profile \(want) (\(sw.name))" }
      self.onChange?()
    }
  }

  // MARK: page API

  func state() -> [String: Any] {
    func app(_ a: (bundleId: String, name: String)) -> [String: Any] { ["bundleId": a.bundleId, "name": a.name] }
    return [
      "enabled": rules.enabled,
      "defaultProfile": rules.defaultProfile ?? NSNull(),
      "rules": rules.rules.map { ["bundleId": $0.bundleId, "name": $0.name, "profile": $0.profile] },
      "front": front.map(app) ?? NSNull(),
      "recent": recent.map(app),
      "lastApplied": lastApplied ?? NSNull(),
      "message": lastMessage,
      "connections": switchers.filter { $0.available }.map { $0.name },
    ]
  }

  /// Validates and stores rules sent by the page. Returns an error message, or nil when saved.
  func set(from body: [String: Any]) -> String? {
    var r = rules
    if let e = body["enabled"] as? Bool { r.enabled = e }
    if body.keys.contains("defaultProfile") {
      if body["defaultProfile"] is NSNull { r.defaultProfile = nil }
      else if let p = body["defaultProfile"] as? Int, (1...5).contains(p) { r.defaultProfile = p }
      else { return "defaultProfile must be 1–5 or null" }
    }
    if let list = body["rules"] as? [[String: Any]] {
      guard list.count <= 100 else { return "too many rules" }
      var out: [AppRule] = []
      for item in list {
        guard let id = item["bundleId"] as? String, !id.isEmpty, id.count <= 200,
              let p = item["profile"] as? Int, (1...5).contains(p) else { return "each rule needs bundleId and profile 1–5" }
        let name = String((item["name"] as? String ?? id).prefix(100))
        out.removeAll { $0.bundleId == id }
        out.append(AppRule(bundleId: id, name: name, profile: p))
      }
      r.rules = out
    }
    update(r)
    return nil
  }
}

/// Menu-bar icon: shows the app in front and its profile, toggles switching, opens the page.
final class StatusMenu: NSObject, NSMenuDelegate {
  private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  private let menu = NSMenu()
  private weak var dpiItem: NSMenuItem?

  override init() {
    super.init()
    if let b = item.button {
      b.image = NSImage(systemSymbolName: "computermouse", accessibilityDescription: "Mouse Control")
      b.image?.isTemplate = true
    }
    menu.delegate = self
    item.menu = menu
    AppWatcher.shared.onChange = { [weak self] in self?.refreshTitle() }
    DpiWatcher.shared.onChange = { [weak self] dpi in
      BatteryReader.shared.dpiChanged(dpi)
      self?.dpiItem?.title = "\(dpi) DPI" // live while the menu is open
      DpiOverlay.shared.show(dpi)
    }
    DpiWatcher.shared.start()
    refreshTitle()
  }

  private func refreshTitle() {
    let w = AppWatcher.shared
    item.button?.title = w.rules.enabled ? (w.lastApplied.map { " \($0)" } ?? "") : ""
  }

  func menuNeedsUpdate(_ m: NSMenu) {
    m.removeAllItems()
    let w = AppWatcher.shared

    // Battery: show the last reading at once, then refresh it while the menu is open.
    let bat = m.addItem(withTitle: "Battery: checking…", action: nil, keyEquivalent: "")
    bat.isEnabled = false
    let dpi = m.addItem(withTitle: "DPI: checking…", action: nil, keyEquivalent: "")
    dpi.isEnabled = false
    dpiItem = dpi
    dpi.image = NSImage(systemSymbolName: "computermouse", accessibilityDescription: nil)
    func show(_ b: Battery?, fresh: Bool) {
      if let b {
        let age = Date().timeIntervalSince(b.at)
        bat.title = b.title + (fresh || age < 60 ? "" : " · \(Int(age / 60)) min ago")
        bat.image = NSImage(systemSymbolName: b.symbol, accessibilityDescription: nil)
        dpi.title = b.dpi.map { "\($0) DPI" } ?? "DPI: not read"
      } else if fresh {
        bat.title = "Battery: mouse not responding"
        bat.image = NSImage(systemSymbolName: "battery.0percent", accessibilityDescription: nil)
        dpi.title = "DPI: mouse not responding"
      }
    }
    if let b = BatteryReader.shared.last { show(b, fresh: false) }
    BatteryReader.shared.read { b in show(b ?? BatteryReader.shared.last, fresh: b != nil || BatteryReader.shared.last == nil) }
    m.addItem(.separator())

    if let f = w.front {
      let p = w.rules.profile(for: f.bundleId)
      m.addItem(withTitle: "\(f.name): \(p.map { "profile \($0)" } ?? "no profile set")", action: nil, keyEquivalent: "").isEnabled = false
    }
    if !w.lastMessage.isEmpty { m.addItem(withTitle: w.lastMessage, action: nil, keyEquivalent: "").isEnabled = false }
    m.addItem(.separator())
    let t = m.addItem(withTitle: "Switch profile by app", action: #selector(toggle), keyEquivalent: "")
    t.target = self
    t.state = w.rules.enabled ? .on : .off
    let o = m.addItem(withTitle: "Choose apps…", action: #selector(openApps), keyEquivalent: "")
    o.target = self
    m.addItem(.separator())
    let ov = m.addItem(withTitle: "Show DPI on Screen", action: #selector(toggleOverlay), keyEquivalent: "")
    ov.target = self
    ov.state = DpiOverlay.enabled ? .on : .off
    let low = m.addItem(withTitle: "Low Battery Notification", action: #selector(toggleLowBattery), keyEquivalent: "")
    low.target = self
    low.state = LowBatteryAlert.shared.enabled ? .on : .off
    let login = m.addItem(withTitle: "Open at Login", action: #selector(toggleLogin), keyEquivalent: "")
    login.target = self
    login.state = LoginItem.enabled ? .on : .off
    m.addItem(.separator())
    let open = m.addItem(withTitle: "Open Mouse Control", action: #selector(openMain), keyEquivalent: "o")
    open.target = self
    let br = m.addItem(withTitle: "Open in Browser", action: #selector(openBrowser), keyEquivalent: "")
    br.target = self
    m.addItem(withTitle: "Quit Mouse Control", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
  }

  @objc private func toggle() {
    var r = AppWatcher.shared.rules
    r.enabled.toggle()
    AppWatcher.shared.update(r)
  }
  @objc private func toggleOverlay() { DpiOverlay.enabled.toggle() }
  @objc private func toggleLowBattery() { LowBatteryAlert.shared.toggle() }
  @objc private func toggleLogin() { LoginItem.set(!LoginItem.enabled) }
  @objc private func openApps() { openUI(hash: "apps") }
  @objc private func openMain() { openUI() }
  @objc private func openBrowser() { openInBrowser() }
}
