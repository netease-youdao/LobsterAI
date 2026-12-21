import Foundation

#if canImport(LobsterNativeLogin)
import LobsterNativeLogin
#endif

enum BusinessRequestURL {
    static func make(_ components: URLComponents) -> URL? {
        guard components.scheme == "https", components.user == nil, components.password == nil,
              components.port == nil || components.port == 443,
              AppEnvironment.allCases.contains(where: { $0.apiBaseURL.host == components.host }),
              components.path.hasPrefix("/api/"), !components.path.hasPrefix("/api/auth/"),
              components.path != "/api/auth", components.path != "/api/remote/v1/ws" else {
            return components.url
        }
        let bundle = Bundle.main
        func configured(_ key: String) -> String {
            let value = (bundle.object(forInfoDictionaryKey: key) as? String)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard let value, !value.isEmpty, !value.contains("$(") else { return "unknown" }
            return value
        }
        var fields = [
            URLQueryItem(name: "client_platform", value: "ios"),
            URLQueryItem(name: "app_version", value: configured("CFBundleShortVersionString")),
            URLQueryItem(name: "app_channel", value: "appStore")
        ]
        #if canImport(LobsterNativeLogin)
        if UserDefaults.standard.bool(forKey: InstallationConsent.key),
           let id = LobsterNativeTelemetry.businessUMID?.trimmingCharacters(in: .whitespacesAndNewlines),
           !id.isEmpty, id.lowercased() != "null", id.contains(where: { $0 != "0" && $0 != "-" }) {
            fields.append(URLQueryItem(name: "umid", value: id))
        }
        #endif
        // Keep the original query bytes (including repeated names and encoded cursors).
        var added = URLComponents()
        added.queryItems = fields
        var result = components
        result.percentEncodedQuery = [components.percentEncodedQuery,
            added.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "&")
        return result.url
    }
}

enum AppEnvironment: String, CaseIterable {
    case test
    case production

    private var catalogBaseURL: URL {
        let path = self == .test ? "test" : "prod"
        return URL(string: "https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/\(path)")!
    }

    var expertAvatarCatalogURL: URL { catalogBaseURL.appendingPathComponent("expert-store") }
    var modelIconCatalogURL: URL { catalogBaseURL.appendingPathComponent("models-by-id") }
    var mobileVersionURL: URL { catalogBaseURL.appendingPathComponent("mobile-version") }

    var apiBaseURL: URL {
        switch self {
        case .test:
            var components = URLComponents()
            components.scheme = "https"
            components.host = Bundle.main.object(forInfoDictionaryKey: "LobsterTestAPIHost") as? String
            return components.url.flatMap { $0.host?.isEmpty == false ? $0 : nil }
                ?? URL(string: "https://example.invalid")!
        case .production:
            return URL(string: "https://lobsterai-server.youdao.com")!
        }
    }
}

enum AppConfiguration {
    static let appStoreURL = URL(string: "https://apps.apple.com/cn/app/lobsterai/id6812988856")!
    static let repositoryURL = URL(string: "https://github.com/netease-youdao/LobsterAI")!
    static let licenseURL = repositoryURL.appendingPathComponent("blob/main/LICENSE")
    static let forkURL = repositoryURL.appendingPathComponent("fork")
    private static let environmentInfoKey = "LobsterAPIEnvironment"
    static let environmentPreferenceKey = "lobster.api.environment"
    private static let revisionKey = "lobster.api.environment.revision"
    static let environmentWillChange = Notification.Name("LobsterAPIEnvironmentWillChange")
    static let environmentDidChange = Notification.Name("LobsterAPIEnvironmentDidChange")

    static var environment: AppEnvironment {
        environment(defaults: .standard)
    }

    // A distinct revision also rejects old responses after production → test → production.
    static var requestRevision: String {
        UserDefaults.standard.string(forKey: revisionKey) ?? "initial"
    }

    static func environment(defaults: UserDefaults) -> AppEnvironment {
        resolveEnvironment(from: defaults.string(forKey: environmentPreferenceKey)
            ?? Bundle.main.object(forInfoDictionaryKey: environmentInfoKey))
    }

    static func select(_ environment: AppEnvironment, defaults: UserDefaults = .standard,
                       notificationCenter: NotificationCenter = .default) {
        precondition(Thread.isMainThread)
        guard environment != self.environment(defaults: defaults) else { return }
        notificationCenter.post(name: environmentWillChange, object: nil)
        defaults.set(environment.rawValue, forKey: environmentPreferenceKey)
        defaults.set(UUID().uuidString, forKey: revisionKey)
        notificationCenter.post(name: environmentDidChange, object: nil)
    }

    static var apiBaseURL: URL {
        environment.apiBaseURL
    }

    static func resolveEnvironment(from value: Any?) -> AppEnvironment {
        if let rawValue = value as? String,
           let environment = AppEnvironment(rawValue: rawValue.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) {
            return environment
        }

        return .production
    }
}

enum AppUpdateChecker {
    private struct Response: Decodable {
        struct Payload: Decodable {
            struct Versions: Decodable { let ios: String }
            let value: Versions
        }
        let code: Int
        let data: Payload
    }

    @MainActor static func availableVersion(
        installedVersion: String? = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
        session: URLSession = .shared
    ) async -> String? {
        guard let installedVersion, let current = components(installedVersion) else { return nil }
        let revision = AppConfiguration.requestRevision
        var request = URLRequest(url: AppConfiguration.environment.mobileVersionURL,
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        request.httpShouldHandleCookies = false
        guard let (data, response) = try? await session.data(for: request),
              !Task.isCancelled, revision == AppConfiguration.requestRevision,
              (response as? HTTPURLResponse)?.statusCode == 200,
              let result = try? JSONDecoder().decode(Response.self, from: data), result.code == 0
        else { return nil }
        let version = result.data.value.ios.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let latest = components(version), current.lexicographicallyPrecedes(latest) else { return nil }
        return version
    }

    // Compare release numbers numerically, treating 1.2 and 1.2.0 as the same release.
    private static func components(_ version: String) -> [Int]? {
        let parts = version.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...3).contains(parts.count) else { return nil }
        var numbers = [0, 0, 0]
        for (index, part) in parts.enumerated() {
            guard part.allSatisfy({ $0.isASCII && $0.isNumber }), let number = Int(part) else { return nil }
            numbers[index] = number
        }
        return numbers
    }
}

/// Ten taps must finish within one fixed window; later taps never extend it.
struct TestModeUnlockGesture {
    static let windowDuration: TimeInterval = 3
    private(set) var deadline: TimeInterval?
    private var count = 0

    mutating func tap(at time: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Bool {
        if let deadline, time >= deadline || time < deadline - Self.windowDuration {
            reset()
        }
        if deadline == nil { deadline = time + Self.windowDuration }
        count += 1
        guard count == 10 else { return false }
        reset()
        return true
    }

    mutating func reset() {
        deadline = nil
        count = 0
    }
}
