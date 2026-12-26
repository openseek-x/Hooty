@preconcurrency import ApplicationServices
import Foundation

/// Public HIServices constants first exported by macOS 27.3. Resolve the
/// documented symbols rather than embedding their values: Hooty's build
/// machines may have the 26.2 SDK. Never widen a targeted prompt on error.
package enum SystemAccess {
    @available(macOS 27.3, *) private static func constant(_ name: String) -> CFString? {
        guard let address = dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) else { return nil }
        return address.assumingMemoryBound(to: Unmanaged<CFString>?.self).pointee?.takeUnretainedValue()
    }
    package static func evidence(_ id: String) -> PermissionFlow.Evidence {
        if #available(macOS 27.3, *) {
            guard let key = constant("kAXTrustedCheckOptionTargetBundleIdentifier"),
                let all = constant("kAXTrustedCheckTargetAllApplications"),
                AXIsProcessTrustedWithOptions([key as String: id] as CFDictionary)
            else { return .missing }
            return AXIsProcessTrustedWithOptions([key as String: all] as CFDictionary) ? .broad : .target
        }
        return AXIsProcessTrusted() ? .broad : .missing
    }
    package static func prompt(_ id: String) {
        var options: [String: Any] = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true]
        if #available(macOS 27.3, *) {
            guard let key = constant("kAXTrustedCheckOptionTargetBundleIdentifier"),
                constant("kAXTrustedCheckTargetAllApplications") != nil
            else { return }
            options[key as String] = id
        }
        _ = AXIsProcessTrustedWithOptions(options as CFDictionary)
    }
}
