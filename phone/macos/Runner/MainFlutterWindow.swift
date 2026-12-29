import Cocoa
import FlutterMacOS

class MainFlutterWindow: NSWindow {
  override func awakeFromNib() {
    let flutterViewController = DevOSWindows.shared.start(main: self)
    self.contentViewController = flutterViewController
    // A desktop window to start (sidebar, list, and what you open beside it); macOS remembers where you leave it.
    self.setContentSize(NSSize(width: 1360, height: 860))
    self.contentMinSize = NSSize(width: 1000, height: 640)
    self.isRestorable = false   // open at this size (or where you last left it, below), not a restored old frame
    self.title = "DevOS"
    self.tabbingMode = .disallowed   // "Merge All Windows" makes tabs of the task windows, not of this one
    self.center()
    self.setFrameAutosaveName("DevOSDesktop")

    super.awakeFromNib()
  }
}

/// The app's windows (ADR 0028): the main one, and one for each task you open in its own. They all show the same running
/// app (one engine, one Store, one connection): what is on this Mac unsent, being recorded or typed has one owner.
/// Dart (lib/windows.dart) decides what each window shows; this makes, names, raises and closes them.
class DevOSWindows: NSObject, NSWindowDelegate {
  static let shared = DevOSWindows()

  private var engine: FlutterEngine!
  private var channel: FlutterMethodChannel!
  private weak var main: NSWindow?
  private var mainView: FlutterViewController!
  private var windows: [String: NSWindow] = [:]
  private var corner = NSPoint.zero
  private let frameName = "DevOSTask"

  /// Starts the app and returns what the main window shows.
  func start(main: NSWindow) -> FlutterViewController {
    self.main = main
    let project = FlutterDartProject()
    engine = FlutterEngine(name: "devos", project: project)
    // Not in Flutter's public headers yet (3.41 uses it for its own experimental windows). If an update takes it away,
    // DevOS runs as before, in one window, and doesn't offer others.
    let many = NSSelectorFromString("enableMultiView")
    let several = engine.responds(to: many)
    if several {
      _ = engine.perform(many)
      project.dartEntrypointArguments = ["windows"]
      engine.run(withEntrypoint: nil)   // before the first view: with several, views are added to a running engine
    }
    mainView = FlutterViewController(engine: engine, nibName: nil, bundle: nil)
    RegisterGeneratedPlugins(registry: engine)
    channel = FlutterMethodChannel(name: "devos/windows", binaryMessenger: engine.binaryMessenger)
    channel.setMethodCallHandler { [weak self] call, result in self?.handle(call, result) }
    DevOSAttention.shared.start(engine.binaryMessenger)
    NotificationCenter.default.addObserver(self, selector: #selector(cameToFront), name: NSWindow.didBecomeKeyNotification, object: nil)
    return mainView
  }

  private func handle(_ call: FlutterMethodCall, _ result: @escaping FlutterResult) {
    let a = call.arguments as? [String: Any] ?? [:], key = a["key"] as? String ?? ""
    switch call.method {
    case "main":
      result(mainView.viewIdentifier)
    case "open":
      result(open(key, a))
    case "name":
      if let w = windows[key] { name(w, a) }
      result(nil)
    case "front":   // no key: the main window
      if key.isEmpty { showMain() } else { raise(windows[key]) }
      result(nil)
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func open(_ key: String, _ a: [String: Any]) -> Int64 {
    if let w = windows[key], let c = w.contentViewController as? FlutterViewController {
      raise(w)
      return c.viewIdentifier
    }
    let view = FlutterViewController(engine: engine, nibName: nil, bundle: nil)
    let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 760, height: 820),
                     styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    w.isReleasedWhenClosed = false
    w.isRestorable = false
    w.contentViewController = view
    w.contentMinSize = NSSize(width: 480, height: 420)
    w.setContentSize(NSSize(width: 760, height: 820))
    w.tabbingIdentifier = "DevOSTask"
    w.delegate = self
    name(w, a)
    // As big as the last one you sized; each a step down and right of the one before.
    w.setFrameUsingName(frameName)
    if windows.isEmpty, let m = main, m.isVisible {
      w.setFrameTopLeftPoint(NSPoint(x: m.frame.minX + 60, y: m.frame.maxY - 60))
      corner = .zero
    }
    corner = w.cascadeTopLeft(from: corner)
    windows[key] = w
    w.makeKeyAndOrderFront(nil)
    return view.viewIdentifier
  }

  private func name(_ w: NSWindow, _ a: [String: Any]) {
    w.title = a["title"] as? String ?? "DevOS"
    if #available(macOS 11.0, *) { w.subtitle = a["subtitle"] as? String ?? "" }
  }

  private func raise(_ w: NSWindow?) {
    guard let w = w else { return }
    if w.isMiniaturized { w.deminiaturize(nil) }
    w.makeKeyAndOrderFront(nil)
  }

  /// Also when it was closed: with task windows open that only hides it.
  @objc func showMain() { raise(main) }

  var mainIsVisible: Bool { main.map { $0.isVisible || $0.isMiniaturized } ?? false }

  @objc private func cameToFront(_ n: Notification) {
    guard let c = (n.object as? NSWindow)?.contentViewController as? FlutterViewController else { return }
    channel.invokeMethod("front", arguments: c.viewIdentifier)
  }

  func windowDidEndLiveResize(_ n: Notification) {
    (n.object as? NSWindow)?.saveFrame(usingName: frameName)
  }

  func windowWillClose(_ n: Notification) {
    guard let w = n.object as? NSWindow, let key = windows.first(where: { $0.value === w })?.key else { return }
    windows[key] = nil
    // The view goes once Dart has stopped drawing in it.
    channel.invokeMethod("closed", arguments: key) { _ in w.contentViewController = nil }
  }
}
