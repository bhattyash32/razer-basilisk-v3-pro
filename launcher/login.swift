// Open at Login, through macOS's own login items (System Settings > General > Login Items).
// Turned on once, the first time the app runs; after that the menu-bar item controls it.

import AppKit
import ServiceManagement

enum LoginItem {
  static var enabled: Bool { SMAppService.mainApp.status == .enabled }

  static func set(_ on: Bool) {
    do {
      if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
    } catch {
      NSLog("Mouse Control: open at login \(on ? "on" : "off") failed: \(error.localizedDescription)")
    }
  }

  static func enableOnFirstRun() {
    let key = "loginItemOffered"
    if UserDefaults.standard.bool(forKey: key) { return }
    UserDefaults.standard.set(true, forKey: key)
    set(true)
  }
}
