import SwiftUI
import Combine

/// Public mapping requests carry no login credentials. Cache and responses are environment scoped.
final class ModelIconStore: ObservableObject {
    static let shared = ModelIconStore()
    @Published private(set) var catalog: ModelIconCatalog?
    private var environment: AppEnvironment
    private var request: URLSessionDataTask?
    private var token = UUID()
    private var lastAttempt: Date?
    private var observer: NSObjectProtocol?
    private let defaults: UserDefaults
    private let session: URLSession
    private let center: NotificationCenter

    init(defaults: UserDefaults = .standard, session: URLSession? = nil, center: NotificationCenter = .default) {
        self.defaults = defaults
        self.center = center
        environment = AppConfiguration.environment
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.timeoutIntervalForRequest = 15
        self.session = session ?? URLSession(configuration: configuration)
        restoreCache()
        observer = center.addObserver(forName: AppConfiguration.environmentDidChange, object: nil, queue: .main) { [weak self] _ in
            self?.switchEnvironment()
        }
    }

    deinit { request?.cancel(); if let observer = observer { center.removeObserver(observer) } }

    private var cacheKey: String { "lobster.model-icons.v1.\(environment.rawValue)" }
    private func restoreCache() {
        catalog = defaults.data(forKey: cacheKey).flatMap { try? JSONDecoder().decode(ModelIconCatalog.self, from: $0) }
    }

    private func switchEnvironment() {
        request?.cancel(); request = nil; token = UUID(); lastAttempt = nil
        environment = AppConfiguration.environment
        restoreCache()
        loadIfNeeded()
    }

    func loadIfNeeded() {
        if environment != AppConfiguration.environment { switchEnvironment(); return }
        guard request == nil, lastAttempt.map({ Date().timeIntervalSince($0) >= 60 }) ?? true else { return }
        lastAttempt = Date()
        let expectedEnvironment = environment
        let revision = AppConfiguration.requestRevision
        let expectedToken = UUID(); token = expectedToken
        let key = cacheKey
        var urlRequest = URLRequest(url: environment.modelIconCatalogURL)
        urlRequest.cachePolicy = .reloadIgnoringLocalCacheData
        request = session.dataTask(with: urlRequest) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self = self, self.token == expectedToken,
                      AppConfiguration.environment == expectedEnvironment,
                      AppConfiguration.requestRevision == revision else { return }
                self.request = nil
                guard error == nil, let response = response as? HTTPURLResponse,
                      (200..<300).contains(response.statusCode), let data = data, data.count <= 1_048_576,
                      let catalog = try? JSONDecoder().decode(ModelIconCatalog.self, from: data) else { return }
                self.catalog = catalog
                self.defaults.set(data, forKey: key)
            }
        }
        request?.resume()
    }

    func iconKey(for identity: ModelIconIdentity) -> String? {
        if let catalog = catalog { return catalog.iconKey(for: identity) }
        return ModelIconCatalog.desktopFallback(for: identity)
    }
}

struct ModelBrandIcon: View {
    let identity: ModelIconIdentity
    var size: CGFloat = 18
    @ObservedObject private var store = ModelIconStore.shared

    var body: some View {
        let key = store.iconKey(for: identity)
        let asset = key.map { "model-icon-" + $0 }
        Group {
            if let asset = asset, UIImage(named: asset) != nil {
                Image(asset).resizable().scaledToFit()
            } else {
                Image("model-icon-Custom").resizable().scaledToFit()
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .onAppear { store.loadIfNeeded() }
    }
}
