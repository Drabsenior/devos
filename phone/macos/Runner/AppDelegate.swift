import Cocoa
import FlutterMacOS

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
