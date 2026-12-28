import AppKit
import ApplicationServices

let args = CommandLine.arguments
let pid = Int32(args[1])!

let application = AXUIElementCreateApplication(pid)
AXUIElementSetAttributeValue(application, "AXFrontmost" as CFString, true as CFBoolean)
usleep(120000)
func findWindow() -> [String: Any]? {
  let windows =
    CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0)
    as! [[String: Any]]
  return windows.first { w in
    w["kCGWindowOwnerPID"] as? Int32 == pid && w["kCGWindowLayer"] as? Int == 0
      && (w["kCGWindowBounds"] as! [String: Double])["Width"]! > 300
  }
}
for _ in 0..<60 {
  if findWindow() != nil { break }
  usleep(100000)
}
guard let win = findWindow() else { exit(3) }
let bounds = win["kCGWindowBounds"] as! [String: Double]
print(win["kCGWindowNumber"]!)
func attr(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var result: CFTypeRef?
  AXUIElementCopyAttributeValue(element, name as CFString, &result)
  return result
}
func inspect(_ el: AXUIElement) {
  if let role = attr(el, "AXRole") as? String, role == "AXTextField" || role == "AXTextArea" {
    print(
      "field", attr(el, "AXDescription") ?? "" as CFString, attr(el, "AXValue") ?? "" as CFString,
      "selection", attr(el, "AXSelectedText") ?? "" as CFString)
  }
  for child in attr(el, "AXChildren") as? [AXUIElement] ?? [] { inspect(child) }
}
for action in args.dropFirst(2) {
  let parts = action.split(separator: ",").map(String.init)
  switch parts[0] {
  case "ax":
    if let el = attr(application, "AXFocusedUIElement") { inspect(el as! AXUIElement) }
  case "click", "move", "drag":
    let point = CGPoint(x: bounds["X"]! + Double(parts[1])!, y: bounds["Y"]! + Double(parts[2])!)
    func mouse(_ type: CGEventType, _ p: CGPoint) {
      let event = CGEvent(
        mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: .left)!
      event.setIntegerValueField(.mouseEventClickState, value: 1)
      guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { exit(2) }
      event.post(tap: .cghidEventTap)
      usleep(30000)
    }
    mouse(.mouseMoved, point)
    if parts[0] != "move" {
      mouse(.leftMouseDown, point)
      var end = point
      if parts[0] == "drag" {
        end.x += Double(parts[3])!
        mouse(.leftMouseDragged, end)
      }
      mouse(.leftMouseUp, end)
    }
  case "scroll":
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { exit(2) }
    let scroll = CGEvent(
      scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1,
      wheel1: Int32(parts[1])!, wheel2: 0, wheel3: 0)!
    scroll.post(tap: .cghidEventTap)
  case "key":
    for down in [true, false] {
      let event = CGEvent(keyboardEventSource: nil, virtualKey: UInt16(parts[1])!, keyDown: down)!
      var flags: CGEventFlags = []
      if [123, 124, 125, 126].contains(Int(parts[1])!) {
        flags = [.maskSecondaryFn, .maskNumericPad]
      }
      if [115, 117, 119].contains(Int(parts[1])!) { flags = [.maskSecondaryFn] }
      if parts.contains("cmd") { flags.insert(.maskCommand) }
      if parts.contains("shift") { flags.insert(.maskShift) }
      if parts.contains("alt") { flags.insert(.maskAlternate) }
      let special: [String: UniChar] = [
        "123": 0xf702, "124": 0xf703, "125": 0xf701, "126": 0xf700, "117": 0xf728,
      ]
      if var ch = special[parts[1]] {
        event.keyboardSetUnicodeString(stringLength: 1, unicodeString: &ch)
      }
      event.flags = flags
      guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { exit(2) }
      event.post(tap: .cghidEventTap)
    }
  default: fatalError("Unknown action")
  }
  usleep(130000)
}
