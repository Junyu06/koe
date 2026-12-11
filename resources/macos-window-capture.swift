// One-shot screenshot helper. Reads one JSON request on stdin:
//
//   {"items": [{"kind": "window", "windowId": 123, "label": "previous"},
//              {"kind": "display", "which": "cursor" | "all", "displayId": 1, "label": "screen"}],
//    "maxEdge": 1568, "quality": 0.7, "dir": "/tmp/x", "excludePid": 456}
//
// writes one JPEG per image into `dir` (longest edge at most maxEdge) and
// prints one JSON result:
//
//   {"ok": true, "images": [{"label", "kind", "path", "width", "height", ...} | {"label", "kind", "error"}]}
//   {"ok": false, "code": "...", "error": "..."}
//
// Window capture uses SCContentFilter(desktopIndependentWindow:), so a window
// covered by other windows is still captured whole. Display capture leaves out
// the app with pid `excludePid` (default: our parent, the Electron app).
// Needs macOS 14 (SCScreenshotManager) and Screen Recording permission.

import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit

func printResult(_ result: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: result, options: []) {
        FileHandle.standardOutput.write(data)
    } else {
        FileHandle.standardOutput.write(#"{"ok":false,"code":"internal","error":"unencodable result"}"#.data(using: .utf8)!)
    }
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

func fail(_ code: String, _ message: String) -> Never {
    printResult(["ok": false, "code": code, "error": message])
    exit(1)
}

func number(_ value: Any?) -> Double? {
    (value as? NSNumber)?.doubleValue
}

func scaledSize(width: Double, height: Double, maxEdge: Double) -> (Int, Int) {
    let longest = max(width, height)
    let scale = longest > maxEdge ? maxEdge / longest : 1.0
    return (max(1, Int((width * scale).rounded())), max(1, Int((height * scale).rounded())))
}

func writeJPEG(_ image: CGImage, to url: URL, quality: Double) -> Bool {
    guard let destination = CGImageDestinationCreateWithURL(url as CFURL, "public.jpeg" as CFString, 1, nil) else {
        return false
    }
    CGImageDestinationAddImage(
        destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
    )
    return CGImageDestinationFinalize(destination)
}

// Display under the mouse pointer; CGEvent locations use the same top-left
// global coordinates as CGGetDisplaysWithPoint.
func cursorDisplayId() -> CGDirectDisplayID {
    guard let location = CGEvent(source: nil)?.location else { return CGMainDisplayID() }
    var displayId: CGDirectDisplayID = 0
    var count: UInt32 = 0
    if CGGetDisplaysWithPoint(location, 1, &displayId, &count) == .success, count > 0 {
        return displayId
    }
    return CGMainDisplayID()
}

@available(macOS 14.0, *)
func isPermissionError(_ error: Error) -> Bool {
    let nsError = error as NSError
    return nsError.domain == SCStreamErrorDomain && nsError.code == SCStreamError.userDeclined.rawValue
}

@available(macOS 14.0, *)
func capture(request: [String: Any]) async -> Never {
    let items = request["items"] as? [[String: Any]] ?? []
    let maxEdge = max(64, number(request["maxEdge"]) ?? 1568)
    let quality = min(1, max(0.1, number(request["quality"]) ?? 0.7))
    let dir = URL(fileURLWithPath: request["dir"] as? String ?? NSTemporaryDirectory(), isDirectory: true)
    let excludePid = Int(number(request["excludePid"]) ?? Double(getppid()))

    let content: SCShareableContent
    do {
        content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    } catch {
        fail(isPermissionError(error) ? "permission" : "shareable-content", error.localizedDescription)
    }
    let excludedApps = content.applications.filter { Int($0.processID) == excludePid }

    var results: [[String: Any]] = []
    for item in items {
        let label = item["label"] as? String ?? ""
        let kind = item["kind"] as? String ?? "display"
        var targets: [(SCContentFilter, [String: Any])] = []

        if kind == "window" {
            let windowId = Int(number(item["windowId"]) ?? 0)
            guard let window = content.windows.first(where: { Int($0.windowID) == windowId }) else {
                results.append([
                    "label": label, "kind": kind, "windowId": windowId,
                    "error": "window \(windowId) is not capturable (closed or minimized)",
                ])
                continue
            }
            targets.append((
                SCContentFilter(desktopIndependentWindow: window),
                ["kind": "window", "windowId": windowId]
            ))
        } else if kind == "display" {
            var displays: [SCDisplay]
            if (item["which"] as? String) == "all" {
                displays = content.displays
            } else {
                let target = number(item["displayId"]).map { CGDirectDisplayID($0) } ?? cursorDisplayId()
                displays = content.displays.filter { $0.displayID == target }
                if displays.isEmpty, let first = content.displays.first {
                    displays = [first]
                }
            }
            for (index, display) in displays.enumerated() {
                targets.append((
                    SCContentFilter(display: display, excludingApplications: excludedApps, exceptingWindows: []),
                    ["kind": "display", "displayId": Int(display.displayID), "index": index, "count": displays.count]
                ))
            }
        } else {
            results.append(["label": label, "kind": kind, "error": "unknown kind"])
            continue
        }

        for (filter, meta) in targets {
            var result = meta
            result["label"] = label

            let scale = Double(filter.pointPixelScale)
            let rect = filter.contentRect
            let (width, height) = scaledSize(
                width: Double(rect.width) * scale, height: Double(rect.height) * scale, maxEdge: maxEdge
            )
            let config = SCStreamConfiguration()
            config.width = width
            config.height = height
            config.showsCursor = false
            config.ignoreShadowsSingleWindow = true
            config.capturesAudio = false

            do {
                let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                let url = dir.appendingPathComponent("capture-\(UUID().uuidString).jpg")
                if writeJPEG(image, to: url, quality: quality) {
                    result["path"] = url.path
                    result["width"] = image.width
                    result["height"] = image.height
                } else {
                    result["error"] = "jpeg encode failed"
                }
            } catch {
                result["error"] = error.localizedDescription
                if isPermissionError(error) {
                    result["code"] = "permission"
                }
            }
            results.append(result)
        }
    }

    printResult(["ok": true, "images": results])
    exit(0)
}

if #unavailable(macOS 14.0) {
    fail("unsupported", "Window capture needs macOS 14 or later")
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let request = (try? JSONSerialization.jsonObject(with: input)) as? [String: Any] else {
    fail("bad-request", "Expected one JSON object on stdin")
}

// Asking ScreenCaptureKit without permission raises the system prompt on every
// call, so report the missing grant instead and let the app ask once.
guard CGPreflightScreenCaptureAccess() else {
    fail("permission", "Screen Recording permission is not granted")
}

if #available(macOS 14.0, *) {
    Task {
        await capture(request: request)
    }
    dispatchMain()
}
