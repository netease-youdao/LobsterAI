import UIKit
import Combine
import ImageIO

/// Shared presentation-only cache. All state is accessed on the main thread;
/// downloads and image decoding stay off it. No Agent/session data is modified.
final class ExpertAvatarStore: ObservableObject {
    static let shared = ExpertAvatarStore()
    @Published private(set) var revision = 0
    @Published private(set) var catalogRevision = 0
    private var environment: AppEnvironment
    private var generation = UUID()
    private var catalog: ExpertAvatarCatalog?
    private var catalogTask: ExpertAvatarRequest?
    private var imageTasks: [String: ExpertAvatarRequest] = [:]
    private let images: NSCache<NSString, UIImage>
    private var imageRetryAfter: [String: Date] = [:]
    private var refreshAfter = Date.distantPast
    private var missingRefreshAfter = Date.distantPast
    private var client: ExpertAvatarHTTPClient
    private let cacheDirectory: URL
    private let configuration: () -> URLSessionConfiguration
    private let currentEnvironment: () -> AppEnvironment
    private let now: () -> Date
    private let center: NotificationCenter
    private var observer: NSObjectProtocol?

    init(cacheDirectory: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ExpertAvatars", isDirectory: true),
         configuration: @escaping () -> URLSessionConfiguration = { .default },
         environment: @escaping () -> AppEnvironment = { AppConfiguration.environment },
         center: NotificationCenter = .default, now: @escaping () -> Date = Date.init,
         images: NSCache<NSString, UIImage> = NSCache()) {
        self.cacheDirectory = cacheDirectory
        self.configuration = configuration
        self.currentEnvironment = environment
        self.environment = environment()
        self.center = center
        self.now = now
        self.images = images
        client = ExpertAvatarHTTPClient(cacheDirectory: cacheDirectory.appendingPathComponent(self.environment.rawValue + "/images"),
                                       configuration: configuration())
        images.countLimit = 64
        images.totalCostLimit = 8 * 1024 * 1024
        restore()
        observer = center.addObserver(forName: AppConfiguration.environmentDidChange, object: nil, queue: .main) { [weak self] _ in
            self?.synchronizeEnvironment()
        }
    }

    deinit {
        catalogTask?.cancel()
        imageTasks.values.forEach { $0.cancel() }
        if let observer = observer { center.removeObserver(observer) }
    }

    private var catalogFile: URL { cacheDirectory.appendingPathComponent(environment.rawValue + "/catalog.json") }
    var scopeID: UUID { generation }

    private func restore() {
        // Do not allocate an unexpectedly large/corrupt cache file.
        guard let size = try? catalogFile.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              size <= 3 * 1024 * 1024, let data = try? Data(contentsOf: catalogFile) else { catalog = nil; return }
        catalog = ExpertAvatarCatalog.restore(data)
    }

    private func synchronizeEnvironment() {
        guard environment != currentEnvironment() else { return }
        generation = UUID()
        catalogTask?.cancel(); catalogTask = nil
        imageTasks.values.forEach { $0.cancel() }; imageTasks.removeAll()
        images.removeAllObjects(); imageRetryAfter.removeAll()
        environment = currentEnvironment()
        client = ExpertAvatarHTTPClient(cacheDirectory: cacheDirectory.appendingPathComponent(environment.rawValue + "/images"),
                                       configuration: configuration())
        refreshAfter = .distantPast; missingRefreshAfter = .distantPast
        restore()
        catalogRevision += 1
    }

    func image(for icon: String) -> UIImage? {
        guard environment == currentEnvironment(), imageURL(for: icon) != nil else { return nil }
        return images.object(forKey: icon as NSString)
    }

    func imageURL(for icon: String) -> URL? {
        guard environment == currentEnvironment(), let value = catalog?.images[icon] else { return nil }
        return ExpertAvatarReference.imageURL(value)
    }

    func load(_ icon: String) {
        precondition(Thread.isMainThread)
        synchronizeEnvironment()
        guard ExpertAvatarReference.isImage(icon) else { return }
        let missing = catalog?.images[icon] == nil
        if now() >= refreshAfter || (missing && now() >= missingRefreshAfter) { refresh() }
        guard image(for: icon) == nil, imageTasks[icon] == nil,
              now() >= (imageRetryAfter[icon] ?? .distantPast), let url = imageURL(for: icon) else { return }
        let expected = generation
        imageTasks[icon] = client.load(url, limit: 2 * 1024 * 1024, cachedImage: true) { [weak self] result in
            let image = (try? result.get()).flatMap(Self.decodeImage)
            DispatchQueue.main.async {
                guard let self = self, self.generation == expected, self.environment == self.currentEnvironment() else { return }
                self.imageTasks.removeValue(forKey: icon)
                if let image = image, self.imageURL(for: icon) == url {
                    self.images.setObject(image, forKey: icon as NSString, cost: 256 * 256 * 4)
                    self.imageRetryAfter.removeValue(forKey: icon)
                    self.revision += 1
                } else {
                    self.client.discardCachedImage(url)
                    self.imageRetryAfter[icon] = self.now().addingTimeInterval(30)
                }
            }
        }
    }

    private func refresh() {
        guard catalogTask == nil else { return }
        let expected = generation
        // Missing hashes share one refresh/backoff; a long list must not cause a request storm.
        missingRefreshAfter = now().addingTimeInterval(30)
        catalogTask = client.load(environment.expertAvatarCatalogURL, limit: 32 * 1024) { [weak self] result in
            let manifest = result.flatMap { data in Result { try ExpertAvatarManifest.parse(data) } }
            DispatchQueue.main.async {
                guard let self = self, self.generation == expected, self.environment == self.currentEnvironment() else { return }
                guard case .success(let value) = manifest else { self.finishRefresh(nil); return }
                if self.catalog?.version == value.version && self.catalog?.sha256 == value.sha256 {
                    self.finishRefresh(self.catalog)
                    return
                }
                self.downloadCatalog(value, generation: expected)
            }
        }
    }

    private func downloadCatalog(_ manifest: ExpertAvatarManifest, generation expected: UUID) {
        guard let url = ExpertAvatarReference.assetURL(manifest.catalogUrl) else { finishRefresh(nil); return }
        catalogTask = client.load(url, limit: 4 * 1024 * 1024) { [weak self] result in
            let catalog = try? ExpertAvatarCatalog.parse(result.get(), manifest: manifest)
            DispatchQueue.main.async {
                guard let self = self, self.generation == expected, self.environment == self.currentEnvironment() else { return }
                self.finishRefresh(catalog)
            }
        }
    }

    private func finishRefresh(_ updated: ExpertAvatarCatalog?) {
        catalogTask = nil
        refreshAfter = now().addingTimeInterval(updated == nil ? 30 : 300)
        missingRefreshAfter = now().addingTimeInterval(30)
        guard let updated = updated else { return } // Keep the last validated mapping offline.
        let changed = catalog?.sha256 != updated.sha256 || catalog?.version != updated.version
        catalog = updated
        if changed {
            imageRetryAfter = imageRetryAfter.filter { updated.images[$0.key] != nil }
            // Persist the small derived mapping atomically; a failed write cannot erase the old file.
            if let data = try? JSONEncoder().encode(updated) {
                try? FileManager.default.createDirectory(at: catalogFile.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? data.write(to: catalogFile, options: .atomic)
            }
            catalogRevision += 1
        }
    }

    private static func decodeImage(_ data: Data) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let type = CGImageSourceGetType(source) as String?,
              ["public.png", "public.jpeg", "org.webmproject.webp"].contains(type),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 256,
                kCGImageSourceShouldCacheImmediately: true
              ] as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }
}
