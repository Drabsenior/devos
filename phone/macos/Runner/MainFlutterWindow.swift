import Cocoa
import FlutterMacOS

class MainFlutterWindow: NSWindow {
  override func awakeFromNib() {
    let flutterViewController = FlutterViewController()
    self.contentViewController = flutterViewController
    // A desktop window to start (sidebar, list, and what you open beside it); macOS remembers where you leave it.
    self.setContentSize(NSSize(width: 1360, height: 860))
    self.contentMinSize = NSSize(width: 1000, height: 640)
    self.isRestorable = false   // open at this size (or where you last left it, below), not a restored old frame
    self.title = "DevOS"
    self.center()
    self.setFrameAutosaveName("DevOSDesktop")

    RegisterGeneratedPlugins(registry: flutterViewController)

    super.awakeFromNib()
  }
}
