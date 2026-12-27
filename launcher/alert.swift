// Low-battery notification: once at 20% and once more at 10%, never while charging. Every battery reading goes through
// `check` (battery.swift): the ones for the menu and a quiet one every 10 minutes.

import AppKit
import UserNotifications
import os

private let alertLog = Logger(subsystem: "local.mousecontrol.launcher", category: "battery")

/// When to notify. `warned` is the lowest level already notified (nil = none since the last charge).
enum LowBatteryRule {
  static let LEVELS = [20, 10]
  /// Above this the battery counts as recharged, even if the app never saw it charging. The gap to 20 stops repeats
  /// when the reading wobbles around a level.
  static let RESET = 30

  static func next(percent: Int, charging: Bool, warned: Int?) -> (notify: Bool, warned: Int?) {
    if charging || percent > RESET { return (false, nil) }
    guard percent > 0, let level = LEVELS.filter({ percent <= $0 }).min() else { return (false, warned) } // 0 = no real reading
    if let w = warned, w <= level { return (false, warned) }
    return (true, level)
  }
}

final class LowBatteryAlert: NSObject, UNUserNotificationCenterDelegate {
  static let shared = LowBatteryAlert()
  private static let OFF = "lowBatteryAlertOff", WARNED = "lowBatteryWarned"
  private var center: UNUserNotificationCenter { .current() }

  var enabled: Bool { !UserDefaults.standard.bool(forKey: Self.OFF) }

  /// Asks macOS for permission to notify (it shows its prompt once).
  func start() {
    center.delegate = self
    if enabled { requestPermission(openSettingsIfDenied: false) }
    // Shows a sample, to check that notifications arrive: open "Mouse Control.app" --args --test-low-battery
    if CommandLine.arguments.contains("--test-low-battery") { notify(percent: 20) }
  }

  func toggle() {
    UserDefaults.standard.set(enabled, forKey: Self.OFF)
    if enabled { requestPermission(openSettingsIfDenied: true) }
  }

  private func requestPermission(openSettingsIfDenied: Bool) {
    center.requestAuthorization(options: [.alert, .sound]) { ok, err in
      alertLog.notice("notifications allowed: \(ok, privacy: .public) \(err?.localizedDescription ?? "", privacy: .public)")
      guard !ok, openSettingsIfDenied else { return }
      DispatchQueue.main.async {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")!)
      }
    }
  }

  func check(percent: Int, charging: Bool) {
    guard enabled else { return }
    let d = UserDefaults.standard
    let r = LowBatteryRule.next(percent: percent, charging: charging, warned: d.object(forKey: Self.WARNED) as? Int)
    if let w = r.warned { d.set(w, forKey: Self.WARNED) } else { d.removeObject(forKey: Self.WARNED) }
    if r.notify { notify(percent: percent) }
    else if charging || percent > LowBatteryRule.RESET { center.removeDeliveredNotifications(withIdentifiers: ["low-battery"]) }
  }

  private func notify(percent: Int) {
    let c = UNMutableNotificationContent()
    c.title = "Mouse battery low"
    c.body = "Your Basilisk V3 Pro is at \(percent)%. Plug in its USB cable to charge it; you can keep using it."
    c.sound = .default
    center.add(UNNotificationRequest(identifier: "low-battery", content: c, trigger: nil)) { err in
      alertLog.notice("low battery notification at \(percent, privacy: .public)%: \(err?.localizedDescription ?? "sent", privacy: .public)")
    }
  }

  /// Show it even while the app's own window is in front.
  func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification,
                              withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done([.banner, .list, .sound])
  }

  /// Clicking it opens the window.
  func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse,
                              withCompletionHandler done: @escaping () -> Void) {
    openUI()
    done()
  }
}
