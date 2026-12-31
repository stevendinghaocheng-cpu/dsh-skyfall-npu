// SkydiveEngine.swift — self-contained macOS computer-use engine for DSH.
//
// No Skyfall.app, no CUA plugin: accessibility reading, input posting,
// window listing and capture in one binary, over one stdio JSON-RPC channel.
//
//   swiftc -O -framework AppKit -framework ApplicationServices -framework CoreGraphics \
//     native/macos/SkydiveEngine.swift -o native/bin/darwin-arm64/skydive-engine
//
// Methods: doctor, apps, front, windows, look, click, type, press, scroll,
// drag, open, capture, act, stop.
//
// Speed comes from three choices:
//   1. one persistent process, so no spawn and no model warm-up per call;
//   2. `look` returns text with stable [e1] ids kept in memory, so a later
//      click resolves by id without re-reading the tree and without a screenshot;
//   3. AX actions (AXPress, focus) are preferred over synthetic mouse events,
//      so a click needs no pointer move and no foreground switch.

import Foundation
import AppKit
import ApplicationServices
import CoreGraphics
import Carbon.HIToolbox

// MARK: - JSON

func emit(_ object: Any) {
  guard let data = try? JSONSerialization.data(withJSONObject: object, options: []),
        let text = String(data: data, encoding: .utf8) else {
    FileHandle.standardOutput.write(#"{"ok":false,"error":"encode failed"}"#.data(using: .utf8)!)
    return
  }
  FileHandle.standardOutput.write((text + "\n").data(using: .utf8)!)
}

func num(_ v: Any?) -> Double? { (v as? NSNumber)?.doubleValue }
func str(_ v: Any?) -> String? { v as? String }
func dict(_ v: Any?) -> [String: Any]? { v as? [String: Any] }

func ms(_ since: CFAbsoluteTime) -> Int { Int(((CFAbsoluteTimeGetCurrent() - since) * 1000).rounded()) }

// Persistent keyboard event source. nil source (anonymous per-event) is ignored
// by WeChat-style custom text views and IME-backed fields; .combinedSessionState
// is the standard reliable synthetic-input source (cliclick-style).
let kbSource = CGEventSource(stateID: .combinedSessionState)

// US ANSI layout keycodes. WeChat-style custom text views ignore unicode-string
// events with virtualKey 0; real keycodes (as System Events posts) get through.
let usKeycodes: [UInt16: Int64] = [
  97: 0, 98: 11, 99: 8, 100: 2, 101: 14, 102: 3, 103: 5, 104: 4, 105: 34, 106: 38,
  107: 40, 108: 37, 109: 46, 110: 45, 111: 31, 112: 35, 113: 12, 114: 15, 115: 1, 116: 17,
  117: 32, 118: 9, 119: 13, 120: 7, 121: 16, 122: 6,
  65: 0, 66: 11, 67: 8, 68: 2, 69: 14, 70: 3, 71: 5, 72: 4, 73: 34, 74: 38,
  75: 40, 76: 37, 77: 46, 78: 45, 79: 31, 80: 35, 81: 12, 82: 15, 83: 1, 84: 17,
  85: 32, 86: 9, 87: 13, 88: 7, 89: 16, 90: 6,
  48: 29, 49: 18, 50: 19, 51: 20, 52: 21, 53: 23, 54: 22, 55: 26, 56: 28, 57: 25,
  32: 49, 45: 27, 61: 24, 91: 33, 93: 30, 92: 42, 59: 41, 39: 39, 44: 43, 46: 47, 47: 44, 96: 50,
  33: 18, 64: 19, 35: 20, 36: 21, 37: 23, 94: 22, 38: 26, 42: 28, 40: 25, 41: 29,
  95: 27, 43: 24, 123: 33, 125: 30, 124: 42, 58: 41, 34: 39, 60: 43, 62: 47, 63: 44, 126: 50
]
let shiftScalars: Set<UInt16> = [33, 64, 35, 36, 37, 94, 38, 42, 40, 41, 95, 43, 123, 125, 124, 58, 34, 60, 62, 63, 126]

func axString(_ el: AXUIElement, _ attr: String) -> String {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(el, attr as CFString, &value) == .success else { return "" }
  if let s = value as? String { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
  if let n = value as? NSNumber { return n.stringValue }
  return ""
}

func axFrame(_ el: AXUIElement) -> CGRect? {
  var pos: CFTypeRef?
  var size: CFTypeRef?
  guard AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &pos) == .success,
        AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &size) == .success,
        let posRaw = pos, let sizeRaw = size,
        CFGetTypeID(posRaw) == AXValueGetTypeID(), CFGetTypeID(sizeRaw) == AXValueGetTypeID() else { return nil }
  var pt = CGPoint.zero
  var sz = CGSize.zero
  guard AXValueGetValue(posRaw as! AXValue, .cgPoint, &pt),
        AXValueGetValue(sizeRaw as! AXValue, .cgSize, &sz) else { return nil }
  guard sz.width > 1, sz.height > 1 else { return nil }
  return CGRect(origin: pt, size: sz)
}

func axChildren(_ el: AXUIElement) -> [AXUIElement] {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &value) == .success,
        let kids = value as? [AXUIElement] else { return [] }
  return kids
}

func axActions(_ el: AXUIElement) -> [String] {
  var value: CFArray?
  guard AXUIElementCopyActionNames(el, &value) == .success, let names = value as? [String] else { return [] }
  return names
}

func axRole(_ el: AXUIElement) -> String {
  let r = axString(el, kAXRoleAttribute)
  let s = axString(el, kAXSubroleAttribute)
  return s.isEmpty ? r : "\(r)/\(s)"
}

// MARK: - App resolution

struct AppTarget {
  let app: NSRunningApplication
  var pid: pid_t { app.processIdentifier }
  var root: AXUIElement { AXUIElementCreateApplication(app.processIdentifier) }
  var name: String { app.localizedName ?? app.bundleURL?.lastPathComponent ?? "app" }
}

func allApps() -> [NSRunningApplication] {
  NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
    .sorted { ($0.localizedName ?? "") < ($1.localizedName ?? "") }
}

func resolveApp(_ params: [String: Any]) -> AppTarget? {
  if let pid = num(params["pid"]), let a = NSRunningApplication(processIdentifier: pid_t(pid)) { return AppTarget(app: a) }
  let apps = allApps()
  if let name = str(params["app"])?.lowercased(), !name.isEmpty {
    if let exact = apps.first(where: { ($0.localizedName ?? "").lowercased() == name }) { return AppTarget(app: exact) }
    if let byId = apps.first(where: { ($0.bundleIdentifier ?? "").lowercased() == name }) { return AppTarget(app: byId) }
    if let part = apps.first(where: { ($0.localizedName ?? "").lowercased().contains(name) }) { return AppTarget(app: part) }
  }
  if let front = NSWorkspace.shared.frontmostApplication, front.activationPolicy == .regular {
    return AppTarget(app: front)
  }
  return nil
}

func windowTitle(_ target: AppTarget) -> String {
  let root = target.root
  var value: CFTypeRef?
  for attr in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] {
    if AXUIElementCopyAttributeValue(root, attr as CFString, &value) == .success, let win = value, CFGetTypeID(win) == AXUIElementGetTypeID() {
      let t = axString(win as! AXUIElement, kAXTitleAttribute)
      if !t.isEmpty { return t }
    }
  }
  return axString(root, kAXTitleAttribute)
}

func mainWindow(_ target: AppTarget) -> (el: AXUIElement, frame: CGRect?)? {
  var value: CFTypeRef?
  for attr in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] {
    if AXUIElementCopyAttributeValue(target.root, attr as CFString, &value) == .success,
       let win = value, CFGetTypeID(win) == AXUIElementGetTypeID() {
      let el = win as! AXUIElement
      return (el, axFrame(el))
    }
  }
  let kids = axChildren(target.root).filter { axRole($0).hasPrefix("AXWindow") }
  return kids.first.map { ($0, axFrame($0)) }
}

func appWindows(_ target: AppTarget) -> [[String: Any]] {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(target.root, kAXWindowsAttribute as CFString, &value) == .success,
        let wins = value as? [AXUIElement] else { return [] }
  var out: [[String: Any]] = []
  for (i, w) in wins.enumerated() {
    let f = axFrame(w)
    out.append([
      "index": i,
      "title": axString(w, kAXTitleAttribute),
      "subrole": axString(w, kAXSubroleAttribute),
      "frame": f.map { ["x": Int($0.origin.x), "y": Int($0.origin.y), "width": Int($0.size.width), "height": Int($0.size.height)] } ?? NSNull(),
    ])
  }
  return out
}

// MARK: - Element store (the [e1] ids)

final class ElementStore {
  var items: [AXUIElement] = []
  var frames: [CGRect?] = []
  var labels: [String] = []

  func reset() { items.removeAll(); frames.removeAll(); labels.removeAll() }

  func add(_ el: AXUIElement, frame: CGRect?, label: String) -> Int {
    items.append(el); frames.append(frame); labels.append(label)
    return items.count
  }

  func count(_ id: String) -> Int? {
    let digits = id.filter { $0.isNumber }
    guard let n = Int(digits), n >= 1, n <= items.count else { return nil }
    return n - 1
  }

  var element: AXUIElement? { count("").flatMap { _ in nil } }
}

// MARK: - Look

struct LookOptions {
  var maxElements = 400
  var maxDepth = 24
  var includeMenus = false
  var find: String?
  var textOnly = true
}

let actionableRoles: Set<String> = [
  "AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXComboBox", "AXTextField",
  "AXTextArea", "AXSlider", "AXMenuButton", "AXLink", "AXMenuItem", "AXTabButton", "AXSwitch",
]

func shortValue(_ raw: String, secure: Bool) -> String {
  if secure { return "[secure]" }
  let oneLine = raw.replacingOccurrences(of: "\n", with: " ")
  return oneLine.count <= 90 ? oneLine : String(oneLine.prefix(90)) + "…"
}

func walk(target: AppTarget, window: AXUIElement?, opts: LookOptions) -> (lines: [String], store: ElementStore, elapsedMs: Int) {
  let started = CFAbsoluteTimeGetCurrent()
  let store = ElementStore()
  var lines: [String] = []
  let root = window ?? target.root
  var queue: [(el: AXUIElement, depth: Int)] = [(root, 0)]
  var visited = 0
  let findWords = (opts.find ?? "").lowercased().split(separator: " ").map(String.init).filter { !$0.isEmpty }

  while visited < queue.count && store.items.count < opts.maxElements {
    let (el, depth) = queue[visited]
    visited += 1
    let role = axString(el, kAXRoleAttribute)
    let subrole = axString(el, kAXSubroleAttribute)
    let isMenu = role == "AXMenuBar" || subrole == "AXMenuExtra" || role == "AXMenuBarItem"
    if isMenu && !opts.includeMenus && depth > 0 {
      // Menus are kept as a single summary line at the top level only.
      if depth == 0 {
        let items = axChildren(el).compactMap { axString($0, kAXTitleAttribute) }.filter { !$0.isEmpty }
        if !items.isEmpty {
          let ids = items.map { title -> String in
            let id = store.add(el, frame: nil, label: title)
            return "[e\(id)] \(title)"
          }
          lines.append("Menus: \(ids.joined(separator: ", "))")
        }
      }
      continue
    }

    let title = axString(el, kAXTitleAttribute)
    let desc = axString(el, kAXDescriptionAttribute)
    let placeholder = axString(el, "AXPlaceholderValue")
    let secure = role == "AXSecureTextField" || subrole == "AXSecureTextField"
    let rawValue = secure ? "" : axString(el, kAXValueAttribute)
    let value = shortValue(rawValue, secure: secure)
    let actions = axActions(el)
    let label = [title, desc, placeholder].first { !$0.isEmpty } ?? ""
    let isActionable = actionableRoles.contains(role) || actions.contains("AXPress")
    let frame = axFrame(el)

    var include = isActionable || secure || !label.isEmpty || role == "AXStaticText"
    if isMenu { include = !label.isEmpty }

    let text = label.isEmpty && value.isEmpty ? role : [label, value.isEmpty ? "" : "value=\"\(value)\""].filter { !$0.isEmpty }.joined(separator: " ")

    if include && (findWords.isEmpty || text.lowercased().contains(findWords.joined(separator: " ")) || findWords.allSatisfy({ text.lowercased().contains($0) })) {
      let id = store.add(el, frame: frame, label: text)
      let geom = frame.map { " @\(Int($0.origin.x)),\(Int($0.origin.y)) \(Int($0.size.width))x\(Int($0.size.height))" } ?? ""
      let act = actions.contains("AXPress") ? " ‼" : ""
      lines.append("- [e\(id)] \(role)\(act) \(text)\(geom)")
    }

    if depth < opts.maxDepth {
      for child in axChildren(el).prefix(60) { queue.append((child, depth + 1)) }
    }
  }

  var header = ["App: \(target.name) (pid \(target.pid))"]
  if let win = window {
    let t = axString(win, kAXTitleAttribute)
    let f = axFrame(win)
    header.append("Window: \(t.isEmpty ? "(untitled)" : t)\(f.map { " [\(Int($0.origin.x)),\(Int($0.origin.y)) \(Int($0.size.width))x\(Int($0.size.height))]" } ?? "")")
  }
  header.append("Elements: \(store.items.count) in \(ms(started)) ms   ‼ = has AXPress")
  return (header + lines, store, ms(started))
}

// MARK: - Input

func keyCode(_ key: String) -> CGKeyCode? {
  let map: [String: Int] = [
    "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E,
    "f": kVK_ANSI_F, "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J,
    "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O,
    "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T,
    "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y, "z": kVK_ANSI_Z,
    "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4,
    "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
    "return": kVK_Return, "enter": kVK_Return, "kp_enter": kVK_ANSI_KeypadEnter, "tab": kVK_Tab,
    "space": kVK_Space, "backspace": kVK_Delete, "delete": kVK_Delete, "forward_delete": kVK_ForwardDelete,
    "escape": kVK_Escape, "esc": kVK_Escape, "up": kVK_UpArrow, "down": kVK_DownArrow,
    "left": kVK_LeftArrow, "right": kVK_RightArrow, "home": kVK_Home, "end": kVK_End,
    "pageup": kVK_PageUp, "pagedown": kVK_PageDown, "help": kVK_Help, "forward": kVK_ForwardDelete,
    "minus": kVK_ANSI_Minus, "equal": kVK_ANSI_Equal, "lbracket": kVK_ANSI_LeftBracket,
    "rbracket": kVK_ANSI_RightBracket, "backslash": kVK_ANSI_Backslash, "semicolon": kVK_ANSI_Semicolon,
    "quote": kVK_ANSI_Quote, "comma": kVK_ANSI_Comma, "period": kVK_ANSI_Period, "slash": kVK_ANSI_Slash,
    "grave": kVK_ANSI_Grave, "-": kVK_ANSI_Minus, "=": kVK_ANSI_Equal, "[": kVK_ANSI_LeftBracket,
    "]": kVK_ANSI_RightBracket, "\\": kVK_ANSI_Backslash, ";": kVK_ANSI_Semicolon, "'": kVK_ANSI_Quote,
    ",": kVK_ANSI_Comma, ".": kVK_ANSI_Period, "/": kVK_ANSI_Slash,
    "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6,
    "f7": kVK_F7, "f8": kVK_F8, "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12,
  ]
  return map[key.lowercased()].map { CGKeyCode($0) }
}

// Keyboard post route mirrors the mouse route: postToPid when the target app
// resolves (bypasses the HID tap — no Input Monitoring TCC dependency), else
// the .cghidEventTap. macOS 15+ silently drops tap-posted keyboard events
// when the posting process lacks Input Monitoring, while mouse injection
// (Accessibility) still works.
// Per-character posting with a real US-layout keycode (unicode string rides
// along). Unmapped characters (CJK, emoji) fall back to keycode 0 + unicode,
// which IME-backed fields accept as composition input.
func postType(_ text: String, toPid: pid_t? = nil) {
  for ch in text {
    var chunk = Array(String(ch).utf16)
    let code = CGKeyCode(usKeycodes[chunk[0]] ?? 0)
    var flags: CGEventFlags = []
    if (65...90).contains(chunk[0]) || shiftScalars.contains(chunk[0]) { flags.insert(.maskShift) }
    if let down = CGEvent(keyboardEventSource: kbSource, virtualKey: code, keyDown: true) {
      down.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
      down.flags = flags
      if let pid = toPid { down.postToPid(pid) } else { down.post(tap: .cghidEventTap) }
    }
    if let up = CGEvent(keyboardEventSource: kbSource, virtualKey: code, keyDown: false) {
      up.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
      up.flags = flags
      if let pid = toPid { up.postToPid(pid) } else { up.post(tap: .cghidEventTap) }
    }
  }
}

func postCombo(_ combo: String, toPid: pid_t? = nil) -> Bool {
  let parts = combo.lowercased().split(separator: "+").map { $0.trimmingCharacters(in: .whitespaces) }
  guard let last = parts.last, let code = keyCode(last) else { return false }
  var flags: CGEventFlags = []
  for mod in parts.dropLast() {
    switch mod {
    case "cmd", "command", "meta", "super": flags.insert(.maskCommand)
    case "ctrl", "control": flags.insert(.maskControl)
    case "alt", "opt", "option": flags.insert(.maskAlternate)
    case "shift": flags.insert(.maskShift)
    case "fn", "function": flags.insert(.maskSecondaryFn)
    default: break
    }
  }
  if let down = CGEvent(keyboardEventSource: kbSource, virtualKey: code, keyDown: true),
     let up = CGEvent(keyboardEventSource: kbSource, virtualKey: code, keyDown: false) {
    down.flags = flags
    up.flags = flags
    if let pid = toPid {
      down.postToPid(pid)
      up.postToPid(pid)
    } else {
      down.post(tap: .cghidEventTap)
      up.post(tap: .cghidEventTap)
    }
    return true
  }
  return false
}

// osascript-backed keyboard. WindowServer checks kTCCServiceListenEvent
// (Input Monitoring) on every CGEventPost keyboard event — mouse injection
// checks Accessibility instead. A process holding Accessibility but not
// Input Monitoring gets silent keyboard drops. System Events' own process
// context carries the grant, so spawning osascript is the reliable route.
// kb:"cg" opts back into direct CGEvent posting (once Input Monitoring is
// granted to the responsible process).
func osascriptRun(_ script: String) -> Bool {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
  p.arguments = ["-e", script]
  p.standardOutput = FileHandle.nullDevice
  p.standardError = FileHandle.nullDevice
  do { try p.run(); p.waitUntilExit(); return p.terminationStatus == 0 } catch { return false }
}

func postTypeOsascript(_ text: String, submit: Bool) -> Bool {
  let esc = text.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
  var script = "tell application \"System Events\" to keystroke \"\(esc)\""
  if submit { script += "\ntell application \"System Events\" to key code 36" }
  return osascriptRun(script)
}

func postComboOsascript(_ combo: String) -> Bool {
  let parts = combo.lowercased().split(separator: "+").map { $0.trimmingCharacters(in: .whitespaces) }
  guard let last = parts.last, let code = keyCode(last) else { return false }
  var mods: [String] = []
  for mod in parts.dropLast() {
    switch mod {
    case "cmd", "command", "meta", "super": mods.append("command down")
    case "ctrl", "control": mods.append("control down")
    case "alt", "opt", "option": mods.append("option down")
    case "shift": mods.append("shift down")
    case "fn", "function": mods.append("function down")
    default: break
    }
  }
  let using = mods.isEmpty ? "" : " using {" + mods.joined(separator: ", ") + "}"
  return osascriptRun("tell application \"System Events\" to key code \(code)\(using)")
}

// Paste route: a Chinese IME converts consecutive ASCII keystrokes into
// pinyin, garbling keystroke-typed text. Clipboard + cmd+v is IME-immune.
// The previous string clipboard content is restored after the paste lands.
func postPaste(_ text: String) -> Bool {
  let pb = NSPasteboard.general
  let old = pb.string(forType: .string)
  pb.clearContents()
  pb.setString(text, forType: .string)
  let ok = postComboOsascript("cmd+v")
  DispatchQueue.global().asyncAfter(deadline: .now() + 0.35) {
    if let old = old {
      pb.clearContents()
      pb.setString(old, forType: .string)
    }
  }
  return ok
}

func postMouse(_ type: CGEventType, _ point: CGPoint, button: CGMouseButton = .left, clickState: Int64 = 1, toPid: pid_t? = nil) {
  guard let ev = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button) else { return }
  if type == .leftMouseDown || type == .rightMouseDown || type == .leftMouseUp || type == .rightMouseUp {
    ev.setIntegerValueField(.mouseEventClickState, value: clickState)
  }
  // postToPid delivers to the app's own event stream WITHOUT warping the global
  // cursor — the user's pointer never moves. Fall back to the HID tap (which
  // warps the cursor) when no pid is given or the app ignores pid-posted events.
  if let pid = toPid { ev.postToPid(pid) } else { ev.post(tap: .cghidEventTap) }
}

// MARK: - Cursor save / restore (global-post mode)

func currentCursor() -> CGPoint? { CGEvent(source: nil)?.location }

func restoreCursor(_ p: CGPoint) {
  CGWarpMouseCursorPosition(p)
  CGAssociateMouseAndMouseCursorPosition(1)
  if let ev = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left) {
    ev.post(tap: .cghidEventTap)
  }
}

// Resolve the mouse-post route for an action. "auto" (default): postToPid when the
// target app resolves — no cursor theft. "global": HID tap with cursor restore.
func mouseRoute(_ params: [String: Any], _ target: AppTarget?) -> (toPid: pid_t?, restore: Bool) {
  switch (str(params["mouse"]) ?? "auto").lowercased() {
  case "global": return (nil, (num(params["restore"]) ?? 1) != 0)
  case "pid": return (target?.pid, false)
  default:
    if let t = target { return (t.pid, false) }
    return (nil, (num(params["restore"]) ?? 1) != 0)
  }
}

func focusElement(_ el: AXUIElement) {
  // Ask the owning app to focus the element; no pointer move, no activation.
  _ = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
}

func raiseApp(_ target: AppTarget) {
  NSWorkspace.shared.activateFileViewerSelecting([])
  target.app.activate(options: [.activateIgnoringOtherApps])
}

// MARK: - Capture

func windowNumber(target: AppTarget, frame: CGRect?) -> CGWindowID? {
  let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  var best: (id: CGWindowID, area: Int)?
  for row in info {
    guard let owner = (row[kCGWindowOwnerPID as String] as? NSNumber)?.intValue, owner == Int(target.pid),
          let idRaw = row[kCGWindowNumber as String] as? NSNumber,
          let b = row[kCGWindowBounds as String] as? [String: Any],
          let w = (b["Width"] as? NSNumber)?.doubleValue, let h = (b["Height"] as? NSNumber)?.doubleValue,
          h > 40, w > 40 else { continue }
    if let frame {
      let x = (b["X"] as? NSNumber)?.doubleValue ?? 0
      let y = (b["Y"] as? NSNumber)?.doubleValue ?? 0
      if abs(x - frame.origin.x) < 2, abs(y - frame.origin.y) < 2 { return idRaw.uint32Value }
    }
    let area = Int(w * h)
    if best == nil || area > best!.area { best = (idRaw.uint32Value, area) }
  }
  return best?.id
}

func capture(target: AppTarget, maxWidth: Int, format: String) -> [String: Any] {
  let started = CFAbsoluteTimeGetCurrent()
  guard let (win, frame) = mainWindow(target) else { return ["ok": false, "error": "no window"] }
  _ = win
  // CGWindowListCreateImage is obsolete on macOS 15+; screencapture -l <id>
  // captures one window without the whole screen and needs no extra permission.
  guard let wid = windowNumber(target: target, frame: frame) else {
    return ["ok": false, "error": "no window number", "screenRecording": CGPreflightScreenCaptureAccess()]
  }
  let tmp = NSTemporaryDirectory() + "skydive-cap-\(UUID().uuidString).\(format == "png" ? "png" : "jpg")"
  let proc = Process()
  proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  proc.arguments = ["-x", "-o", "-l", String(wid), "-t", format == "png" ? "png" : "jpg", tmp]
  do { try proc.run(); proc.waitUntilExit() } catch { return ["ok": false, "error": "screencapture failed: \(error.localizedDescription)"] }
  guard proc.terminationStatus == 0, let rawData = try? Data(contentsOf: URL(fileURLWithPath: tmp)) else {
    return ["ok": false, "error": "capture failed (Screen Recording permission?)", "screenRecording": CGPreflightScreenCaptureAccess()]
  }
  try? FileManager.default.removeItem(atPath: tmp)
  guard let rep0 = NSBitmapImageRep(data: rawData) else { return ["ok": false, "error": "decode failed"] }
  guard let cg = rep0.cgImage else { return ["ok": false, "error": "cgImage failed"] }
  let srcW = cg.width
  let srcH = cg.height
  let targetW = min(srcW, maxWidth)
  let targetH = max(1, Int(Double(srcH) * Double(targetW) / Double(srcW)))
  var encoded = rawData
  if targetW < srcW {
    let rep = NSBitmapImageRep(cgImage: cg)
    rep.size = NSSize(width: targetW, height: targetH)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    rep.draw(in: NSRect(x: 0, y: 0, width: targetW, height: targetH))
    NSGraphicsContext.restoreGraphicsState()
    let props: [NSBitmapImageRep.PropertyKey: Any] = format == "png" ? [:] : [.compressionFactor: 0.7]
    let scaled: Data? = format == "png"
      ? rep.representation(using: .png, properties: props)
      : rep.representation(using: .jpeg, properties: props)
    if let scaled { encoded = scaled }
  }
  return [
    "ok": true, "mimeType": format == "png" ? "image/png" : "image/jpeg",
    "width": targetW, "height": targetH, "sourceWidth": srcW, "sourceHeight": srcH,
    "captureMs": ms(started), "dataBase64": encoded.base64EncodedString(),
  ]
}

// MARK: - Server

final class Engine {
  let store = ElementStore()
  var lastTarget: AppTarget?
  var lastWindow: AXUIElement?
  var steps = 0

  func target(_ params: [String: Any]) -> AppTarget? {
    if let t = resolveApp(params) { lastTarget = t; return t }
    return lastTarget
  }

  func handle(_ req: [String: Any]) -> [String: Any] {
    let started = CFAbsoluteTimeGetCurrent()
    steps += 1
    guard let method = str(req["method"]) else { return ["ok": false, "error": "method required"] }
    let params = dict(req["params"]) ?? [:]

    switch method {
    case "doctor":
      let v = ProcessInfo.processInfo.operatingSystemVersion
      return [
        "ok": true, "platform": "darwin",
        "osVersion": "\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)",
        "accessibility": AXIsProcessTrusted(),
        "screenRecording": CGPreflightScreenCaptureAccess(),
        "frontmost": frontmostInfo(),
      ]

    case "apps":
      return ["ok": true, "apps": allApps().map { ["name": $0.localizedName ?? "", "bundleId": $0.bundleIdentifier ?? "", "pid": Int($0.processIdentifier)] }]

    case "front":
      return ["ok": true, "frontmost": frontmostInfo()]

    case "windows":
      guard let t = target(params) else { return ["ok": false, "error": "app not found"] }
      return ["ok": true, "app": t.name, "pid": Int(t.pid), "windows": appWindows(t)]

    case "look":
      guard let t = target(params) else { return ["ok": false, "error": "app not found"] }
      let opts = LookOptions(
        maxElements: max(10, min(4000, Int(num(params["maxElements"]) ?? 400))),
        maxDepth: max(2, min(120, Int(num(params["maxDepth"]) ?? 24))),
        includeMenus: (num(params["includeMenus"]) ?? 0) == 1,
        find: str(params["find"]))
      let winOpt = mainWindow(t)
      let win = winOpt?.el ?? t.root
      let (lines, newStore, elapsed) = walk(target: t, window: winOpt?.el, opts: opts)
      store.items = newStore.items
      store.frames = newStore.frames
      store.labels = newStore.labels
      lastTarget = t
      lastWindow = win
      return ["ok": true, "app": t.name, "pid": Int(t.pid), "window": axString(win ?? t.root, kAXTitleAttribute),
              "elapsedMs": elapsed, "elements": store.items.count, "text": lines.joined(separator: "\n")]

    case "click":
      return clickAction(params)

    case "type":
      guard let text = str(params["text"]) else { return ["ok": false, "error": "text required"] }
      var used: String?
      if let id = str(params["id"]), let idx = store.count(id) {
        let el = store.items[idx]
        focusElement(el)
        used = "id:\(id)"
        usleep(60_000)
      }
      let submit = (num(params["submit"]) ?? 0) == 1
      let kbMode = (str(params["kb"]) ?? "osascript").lowercased()
      if kbMode == "cg" {
        let kbPid = (str(params["mouse"]) ?? "auto").lowercased() == "global" ? nil : resolveApp(params)?.pid
        postType(text, toPid: kbPid)
        if submit { _ = postCombo("return", toPid: kbPid) }
        return ["ok": true, "verb": "type", "chars": text.count, "focus": used ?? "current focus",
                "kbRoute": kbPid != nil ? "pid:\(kbPid!)" : "global", "elapsedMs": ms(started)]
      }
      if kbMode == "paste" {
        let ok = postPaste(text)
        if submit { _ = postComboOsascript("return") }
        return ["ok": ok, "verb": "type", "chars": text.count, "focus": used ?? "current focus",
                "kbRoute": "paste", "elapsedMs": ms(started)]
      }
      let ok = postTypeOsascript(text, submit: submit)
      return ["ok": ok, "verb": "type", "chars": text.count, "focus": used ?? "current focus",
              "kbRoute": "osascript", "elapsedMs": ms(started)]

    case "press":
      guard let keys = str(params["keys"]) else { return ["ok": false, "error": "keys required"] }
      if (str(params["kb"]) ?? "osascript").lowercased() == "cg" {
        let kbPid = (str(params["mouse"]) ?? "auto").lowercased() == "global" ? nil : resolveApp(params)?.pid
        if postCombo(keys, toPid: kbPid) {
          return ["ok": true, "verb": "press", "keys": keys,
                  "kbRoute": kbPid != nil ? "pid:\(kbPid!)" : "global", "elapsedMs": ms(started)]
        }
        return ["ok": false, "error": "unknown key combo \"\(keys)\""]
      }
      if postComboOsascript(keys) {
        return ["ok": true, "verb": "press", "keys": keys, "kbRoute": "osascript", "elapsedMs": ms(started)]
      }
      return ["ok": false, "error": "unknown key combo \"\(keys)\""]

    case "scroll":
      let amount = max(1, min(20, Int(num(params["amount"]) ?? 1)))
      var dy: Int32 = 0
      var dx: Int32 = 0
      switch (str(params["direction"]) ?? "down").lowercased() {
      case "up": dy = Int32(amount)
      case "down": dy = -Int32(amount)
      case "left": dx = Int32(amount)
      case "right": dx = -Int32(amount)
      default: return ["ok": false, "error": "direction must be up, down, left or right"]
      }
      var point: CGPoint?
      if let id = str(params["id"]), let idx = store.count(id), let f = store.frames[idx], !f.isEmpty {
        point = CGPoint(x: f.midX, y: f.midY)
      } else if let x = num(params["x"]), let y = num(params["y"]) {
        point = CGPoint(x: x, y: y)
      }
      if let point { postMouse(.mouseMoved, point, toPid: target(params)?.pid) }
      if let ev = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) {
        if let point { ev.location = point }
        if let pid = target(params)?.pid, (str(params["mouse"]) ?? "auto").lowercased() != "global" {
          ev.postToPid(pid)
        } else { ev.post(tap: .cghidEventTap) }
      }
      return ["ok": true, "verb": "scroll", "direction": str(params["direction"]) ?? "down", "amount": amount, "elapsedMs": ms(started)]

    case "drag":
      var points: [CGPoint] = []
      if let lines = params["lines"] as? [[Any]] {
        for line in lines { for p in line { if let arr = p as? [NSNumber], arr.count == 2 { points.append(CGPoint(x: arr[0].doubleValue, y: arr[1].doubleValue)) } } }
      }
      if points.isEmpty, let x1 = num(params["x1"]), let y1 = num(params["y1"]), let x2 = num(params["x2"]), let y2 = num(params["y2"]) {
        points = [CGPoint(x: x1, y: y1), CGPoint(x: x2, y: y2)]
      }
      guard points.count >= 2 else { return ["ok": false, "error": "drag needs lines or x1,y1,x2,y2"] }
      let route = mouseRoute(params, target(params))
      let before = route.restore ? currentCursor() : nil
      let stepMs = max(0, min(20, Int(num(params["stepMs"]) ?? 4)))
      postMouse(.leftMouseDown, points[0], toPid: route.toPid)
      usleep(8_000)
      var posted = 0
      for i in 1..<points.count {
        let a = points[i - 1], b = points[i]
        let dist = hypot(b.x - a.x, b.y - a.y)
        let steps = max(2, min(48, Int(dist / 10)))
        for s in 1...steps {
          let t = Double(s) / Double(steps)
          let p = CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
          postMouse(.leftMouseDragged, p, toPid: route.toPid)
          posted += 1
          if stepMs > 0 { usleep(useconds_t(stepMs * 1000)) }
        }
      }
      postMouse(.leftMouseUp, points[points.count - 1], toPid: route.toPid)
      if let b = before { restoreCursor(b) }
      return ["ok": true, "verb": "drag", "points": points.count, "interpolated": posted,
              "mouse": route.toPid != nil ? "pid" : "global", "elapsedMs": ms(started)]

    case "open":
      if let url = str(params["url"]), let u = URL(string: url) {
        NSWorkspace.shared.open(u)
        return ["ok": true, "verb": "open", "url": url, "elapsedMs": ms(started)]
      }
      guard let appName = str(params["app"]) else { return ["ok": false, "error": "app or url required"] }
      let proc = Process()
      proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
      proc.arguments = ["-a", appName]
      do { try proc.run(); proc.waitUntilExit() } catch { return ["ok": false, "error": "open failed: \(error.localizedDescription)"] }
      guard proc.terminationStatus == 0 else { return ["ok": false, "error": "could not open \"\(appName)\""] }
      Thread.sleep(forTimeInterval: 0.4)
      return ["ok": true, "verb": "open", "app": appName, "elapsedMs": ms(started)]

    case "capture":
      guard let t = target(params) else { return ["ok": false, "error": "app not found"] }
      var out = capture(target: t, maxWidth: max(320, min(4000, Int(num(params["maxWidth"]) ?? 1600))), format: str(params["format"]) ?? "jpeg")
      out["app"] = t.name
      out["pid"] = Int(t.pid)
      return out

    case "act":
      guard let inner = dict(params["action"]) ?? dict(params) else { return ["ok": false, "error": "action required"] }
      return handle(inner)

    default:
      return ["ok": false, "error": "unknown method \"\(method)\""]
    }
  }

  func clickAction(_ params: [String: Any]) -> [String: Any] {
    let started = CFAbsoluteTimeGetCurrent()
    let button: CGMouseButton = (str(params["button"]) ?? "left") == "right" ? .right : .left
    let clicks = max(1, min(3, Int(num(params["clicks"]) ?? 1)))

    // id route: prefer the element's own AXPress, else click its center.
    if let id = str(params["id"]), let idx = store.count(id) {
      let el = store.items[idx]
      let actions = axActions(el)
      if actions.contains("AXPress") && (num(params["mouse"]) ?? 0) != 1 {
        AXUIElementPerformAction(el, "AXPress" as CFString)
        return ["ok": true, "verb": "click", "id": id, "route": "axpress", "elapsedMs": ms(started)]
      }
      if let f = store.frames[idx], !f.isEmpty {
        let pt = CGPoint(x: f.midX, y: f.midY)
        let route = mouseRoute(params, lastTarget)
        let before = route.restore ? currentCursor() : nil
        postMouse(.mouseMoved, pt, toPid: route.toPid)
        usleep(6_000)
        for c in 1...clicks {
          postMouse(button == .right ? .rightMouseDown : .leftMouseDown, pt, button: button, clickState: Int64(c), toPid: route.toPid)
          usleep(25_000)
          postMouse(button == .right ? .rightMouseUp : .leftMouseUp, pt, button: button, clickState: Int64(c), toPid: route.toPid)
        }
        if let b = before { restoreCursor(b) }
        return ["ok": true, "verb": "click", "id": id, "route": "frame", "point": [Int(pt.x), Int(pt.y)],
                "mouse": route.toPid != nil ? "pid" : "global", "elapsedMs": ms(started)]
      }
      return ["ok": false, "error": "element \(id) has no frame and no AXPress"]
    }

    guard let x = num(params["x"]), let y = num(params["y"]) else { return ["ok": false, "error": "id or x,y required"] }
    let pt = CGPoint(x: x, y: y)
    let route = mouseRoute(params, target(params))
    let before = route.restore ? currentCursor() : nil
    postMouse(.mouseMoved, pt, toPid: route.toPid)
    usleep(6_000)
    for c in 1...clicks {
      postMouse(button == .right ? .rightMouseDown : .leftMouseDown, pt, button: button, clickState: Int64(c), toPid: route.toPid)
      usleep(25_000)
      postMouse(button == .right ? .rightMouseUp : .leftMouseUp, pt, button: button, clickState: Int64(c), toPid: route.toPid)
    }
    if let b = before { restoreCursor(b) }
    return ["ok": true, "verb": "click", "route": "point", "mouse": route.toPid != nil ? "pid" : "global", "elapsedMs": ms(started)]
  }

  func frontmostInfo() -> [String: Any] {
    guard let app = NSWorkspace.shared.frontmostApplication else { return [:] }
    return ["name": app.localizedName ?? "", "bundleId": app.bundleIdentifier ?? "", "pid": Int(app.processIdentifier)]
  }
}

// MARK: - Main loop

let engine = Engine()
let stdin = FileHandle.standardInput
var buffer = Data()

func flushLines() {
  while let range = buffer.range(of: Data([0x0A])) {
    let line = buffer.subdata(in: buffer.startIndex..<range.lowerBound)
    buffer.removeSubrange(buffer.startIndex...range.lowerBound)
    guard let text = String(data: line, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
          let data = text.data(using: .utf8),
          let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
    let id = req["id"]
    var reply = engine.handle(req)
    reply["id"] = id ?? NSNull()
    emit(reply)
  }
}

emit(["ready": true, "pid": ProcessInfo.processInfo.processIdentifier])
flushLines()

while true {
  let chunk = stdin.availableData
  if chunk.isEmpty { break }
  buffer.append(chunk)
  flushLines()
}
