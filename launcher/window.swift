// The app's own window: the bundled web UI in a WKWebView, loaded from the app's local server (127.0.0.1:47811).
// WKWebView has no WebHID, so in this window the page reaches the dongle through /api/hid/exchange instead (same as
// Bluetooth through /api/ble/exchange). While the window is open the app shows in the Dock; closed, it's menu-bar only.

import AppKit
import WebKit

final class MainWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  static let shared = MainWindow()
  private var window: NSWindow?
  private var web: WKWebView?

  /// Opens (or brings forward) the window; `hash` picks a section, e.g. "apps".
  func show(hash: String? = nil) {
    if window == nil { create(hash: hash) }
    else if let hash, let web { web.evaluateJavaScript("location.hash = \(jsString(hash))") }
    NSApp.setActivationPolicy(.regular)
    window?.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  func reload() { web?.reload() }

  private func create(hash: String?) {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .default() // keeps the page's saved backups between runs
    let web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.setValue(false, forKey: "drawsBackground") // no white flash before the dark page paints
    let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820),
                     styleMask: [.titled, .closable, .miniaturizable, .resizable],
                     backing: .buffered, defer: false)
    w.title = "Mouse Control"
    w.titlebarAppearsTransparent = true // dark title bar above the page (the page header starts below it)
    w.backgroundColor = NSColor(red: 0.06, green: 0.07, blue: 0.08, alpha: 1)
    w.appearance = NSAppearance(named: .darkAqua)
    w.minSize = NSSize(width: 900, height: 600)
    w.contentView = web
    w.isReleasedWhenClosed = false
    w.delegate = self
    w.center()
    w.setFrameAutosaveName("MouseControlMain")
    window = w
    self.web = web
    var url = URL_STRING + "?app"
    if let hash { url += "#" + hash }
    web.load(URLRequest(url: URL(string: url)!))
  }

  // Closing the window drops the page (and its polling) and hides the Dock icon; the menu-bar icon stays.
  func windowWillClose(_ n: Notification) {
    web?.stopLoading()
    window?.contentView = nil
    web = nil
    window = nil
    NSApp.setActivationPolicy(.accessory)
  }

  private func jsString(_ s: String) -> String {
    let data = try? JSONSerialization.data(withJSONObject: [s])
    return String(data: data ?? Data("[\"\"]".utf8), encoding: .utf8).map { String($0.dropFirst().dropLast()) } ?? "\"\""
  }

  private func isLocal(_ url: URL?) -> Bool {
    guard let url else { return false }
    return url.scheme == "blob" || url.scheme == "about" || (url.host == "127.0.0.1" && url.port == Int(PORT))
  }

  // MARK: navigation — the page stays on the local server; anything else opens in the default browser.

  func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if a.shouldPerformDownload { return decisionHandler(.download) }
    if isLocal(a.request.url) { return decisionHandler(.allow) }
    if let url = a.request.url { NSWorkspace.shared.open(url) }
    decisionHandler(.cancel)
  }

  func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = a.request.url, !isLocal(url) { NSWorkspace.shared.open(url) }
    return nil
  }

  func webView(_ w: WKWebView, navigationAction: WKNavigationAction, didBecome d: WKDownload) { d.delegate = self }
  func webView(_ w: WKWebView, navigationResponse: WKNavigationResponse, didBecome d: WKDownload) { d.delegate = self }

  // MARK: profile export (download) and import (file picker)

  func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String, completionHandler: @escaping (URL?) -> Void) {
    let p = NSSavePanel()
    p.nameFieldStringValue = name
    p.allowedContentTypes = [.json]
    guard let window else { return completionHandler(nil) }
    p.beginSheetModal(for: window) { r in
      guard r == .OK, let url = p.url else { return completionHandler(nil) }
      try? FileManager.default.removeItem(at: url) // the user confirmed replacing it in the panel
      completionHandler(url)
    }
  }

  func webView(_ w: WKWebView, runOpenPanelWith params: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    let p = NSOpenPanel()
    p.allowsMultipleSelection = params.allowsMultipleSelection
    p.canChooseDirectories = false
    p.allowedContentTypes = [.json]
    guard let window else { return completionHandler(nil) }
    p.beginSheetModal(for: window) { r in completionHandler(r == .OK ? p.urls : nil) }
  }

  // The page uses its own dialogs, but answer plain alert()/confirm() too rather than dropping them.
  func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
    let a = NSAlert(); a.messageText = m; a.runModal(); completionHandler()
  }
  func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    let a = NSAlert(); a.messageText = m; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
    completionHandler(a.runModal() == .alertFirstButtonReturn)
  }
}
