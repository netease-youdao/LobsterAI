import Foundation
import os.log
import UIKit

enum AppLog {
    private static let subsystem = Bundle.main.bundleIdentifier ?? "com.example.lobsterai"

    static let lifecycle = OSLog(subsystem: subsystem, category: "Lifecycle")
    static let renderer = OSLog(subsystem: subsystem, category: "Renderer")
    static let home = OSLog(subsystem: subsystem, category: "Home")
    static let speech = OSLog(subsystem: subsystem, category: "Speech")
    static let profile = OSLog(subsystem: subsystem, category: "Profile")
    static let account = OSLog(subsystem: subsystem, category: "Account")
    static let network = OSLog(subsystem: subsystem, category: "Network")
    static let remote = OSLog(subsystem: subsystem, category: "Remote")
}

/// Preserve existing synchronous crash breadcrumbs; ordinary events use the async sink.
enum RemoteListDiagnostics {
    static func record(_ event: String) {
        DiagnosticLog.store.record(event, category: .remote, synchronous: true)
    }
    static func recordIAP(_ event: String) {
        DiagnosticLog.store.record(event, category: .purchase, synchronous: true)
    }
}

enum AppDiagnostics {
    // Capture environment per run so retained logs remain interpretable across app upgrades.
    static func recordLaunch() {
        DispatchQueue.main.async {
            DiagnosticLog.record("app_root_appeared " + environmentMetadata.sorted { $0.key < $1.key }
                .map { "\($0.key)=\($0.value)" }.joined(separator: " "))
        }
    }

    private static var environmentMetadata: [String: String] {
        [
            "appVersion": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown",
            "build": Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown",
            "osVersion": UIDevice.current.systemVersion,
            "deviceModel": hardwareModel,
            "environment": AppConfiguration.environment.rawValue,
            "platform": "ios",
            "navigationSyncRevision": "2026-10-27.2"
        ]
    }
    /// Explicit user-initiated export only. Completion is delivered on the main queue.
    /// The caller owns the archive and must call remove() after sharing/uploading.
    static func export(completion: @escaping (Result<DiagnosticArchive, Error>) -> Void) {
        DispatchQueue.main.async {
            DiagnosticLog.store.export(metadata: environmentMetadata) { result in
                DispatchQueue.main.async { completion(result) }
            }
        }
    }

    private static var hardwareModel: String {
        var system = utsname()
        guard uname(&system) == 0 else { return "unknown" }
        return withUnsafeBytes(of: &system.machine) { bytes in
            String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
        }
    }
}
