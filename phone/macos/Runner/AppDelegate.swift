import Cocoa
import FlutterMacOS
import UserNotifications

@main
class AppDelegate: FlutterAppDelegate {
  override func applicationDidFinishLaunching(_ notification: Notification) {
    // The Window menu lists the open windows by itself (and ⌘` goes round them); this one also brings back a closed main window.
    let item = NSMenuItem(title: "DevOS Main Window", action: #selector(DevOSWindows.showMain), keyEquivalent: "0")
    item.target = DevOSWindows.shared
    NSApp.windowsMenu?.insertItem(item, at: 0)
  }

  override func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    return true
  }

  /// The Dock icon, with the main window closed and only task windows open: the main window comes back.
  override func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if DevOSWindows.shared.mainIsVisible { return true }
    DevOSWindows.shared.showMain()
    return false
  }

  override func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool {
    return true
  }
}

/// Getting your attention from outside the app (ADR 0029): macOS notifications, shown only while another app is in front,
/// and the number on the Dock icon. Dart (lib/mac_attention.dart) decides what for.
class DevOSAttention: NSObject, UNUserNotificationCenterDelegate {
  static let shared = DevOSAttention()
  private var channel: FlutterMethodChannel!

  func start(_ messenger: FlutterBinaryMessenger) {
    channel = FlutterMethodChannel(name: "devos/attention", binaryMessenger: messenger)
    channel.setMethodCallHandler { [weak self] call, result in self?.handle(call, result) }
  }

  private func handle(_ call: FlutterMethodCall, _ result: @escaping FlutterResult) {
    let center = UNUserNotificationCenter.current()
    switch call.method {
    case "ask":
      center.delegate = self   // here, after launch: Firebase's plugin puts itself there while the app starts
      center.requestAuthorization(options: [.alert, .sound]) { ok, _ in DispatchQueue.main.async { result(ok) } }
    case "badge":
      let n = call.arguments as? Int ?? 0
      NSApp.dockTile.badgeLabel = n > 0 ? "\(n)" : nil
      result(nil)
    case "notify":
      let a = call.arguments as? [String: Any] ?? [:]
      if !NSApp.isActive { show(a, center) }
      result(nil)
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func show(_ a: [String: Any], _ center: UNUserNotificationCenter) {
    let c = UNMutableNotificationContent(), data = a["data"] as? [String: String] ?? [:]
    c.title = a["title"] as? String ?? "DevOS"
    c.body = a["body"] as? String ?? ""
    c.sound = .default
    c.userInfo = data
    // The list's reminder replaces the one before it; the same for one task's.
    let id = data["screen"] ?? data["task_id"] ?? data["chat_id"] ?? UUID().uuidString
    center.add(UNNotificationRequest(identifier: id, content: c, trigger: nil)) { error in
      // Not allowed, or macOS wouldn't take it: the Dock icon jumps once instead.
      if error != nil { DispatchQueue.main.async { NSApp.requestUserAttention(.informationalRequest) } }
    }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
    let data = response.notification.request.content.userInfo as? [String: String] ?? [:]
    DispatchQueue.main.async {
      NSApp.activate(ignoringOtherApps: true)
      self.channel.invokeMethod("open", arguments: data)
      done()
    }
  }
}
