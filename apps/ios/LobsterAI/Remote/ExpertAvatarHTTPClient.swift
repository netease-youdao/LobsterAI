import Foundation

struct ExpertAvatarRequest {
    let cancel: () -> Void
}

/// Public assets only: no account credentials, cookies, redirects or unbounded response buffering.
final class ExpertAvatarHTTPClient {
    private let delegate = ExpertAvatarHTTPDelegate()
    private let session: URLSession
    private let cache: URLCache

    init(cacheDirectory: URL, configuration: URLSessionConfiguration = .default) {
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.httpAdditionalHeaders = nil
        configuration.timeoutIntervalForRequest = 15
        configuration.timeoutIntervalForResource = 25
        cache = URLCache(memoryCapacity: 4 * 1024 * 1024, diskCapacity: 32 * 1024 * 1024, directory: cacheDirectory)
        configuration.urlCache = cache
        session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    func discardCachedImage(_ url: URL) {
        cache.removeCachedResponse(for: URLRequest(url: url))
    }

    @discardableResult
    func load(_ url: URL, limit: Int, cachedImage: Bool = false,
              completion: @escaping (Result<Data, Error>) -> Void) -> ExpertAvatarRequest {
        var request = URLRequest(url: url)
        request.cachePolicy = cachedImage ? .returnCacheDataElseLoad : .reloadIgnoringLocalCacheData
        if cachedImage, let response = cache.cachedResponse(for: request),
           (response.response as? HTTPURLResponse)?.statusCode == 200, response.data.count <= limit {
            let work = DispatchWorkItem { completion(.success(response.data)) }
            DispatchQueue.global(qos: .utility).async(execute: work)
            return ExpertAvatarRequest { work.cancel() }
        }
        let task = session.dataTask(with: request)
        delegate.register(task, limit: limit, completion: completion)
        task.resume()
        return ExpertAvatarRequest { task.cancel() }
    }
}

private final class ExpertAvatarHTTPDelegate: NSObject, URLSessionDataDelegate {
    private struct Entry {
        let limit: Int
        let completion: (Result<Data, Error>) -> Void
        var data = Data()
    }
    private let lock = NSLock()
    private var entries: [Int: Entry] = [:]

    func register(_ task: URLSessionTask, limit: Int, completion: @escaping (Result<Data, Error>) -> Void) {
        lock.lock(); defer { lock.unlock() }
        entries[task.taskIdentifier] = Entry(limit: limit, completion: completion)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        lock.lock(); let limit = entries[dataTask.taskIdentifier]?.limit; lock.unlock()
        guard let limit = limit, (response as? HTTPURLResponse)?.statusCode == 200 else {
            finish(dataTask, error: ExpertAvatarError.invalidResponse); completionHandler(.cancel); return
        }
        guard response.expectedContentLength <= Int64(limit) else {
            finish(dataTask, error: ExpertAvatarError.tooLarge); completionHandler(.cancel); return
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        guard let entry = entries[dataTask.taskIdentifier] else { lock.unlock(); return }
        if data.count > entry.limit - entry.data.count {
            lock.unlock(); finish(dataTask, error: ExpertAvatarError.tooLarge); dataTask.cancel()
        } else {
            entries[dataTask.taskIdentifier]?.data.append(data)
            lock.unlock()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) { finish(task, error: error) }

    private func finish(_ task: URLSessionTask, error: Error?) {
        lock.lock(); let entry = entries.removeValue(forKey: task.taskIdentifier); lock.unlock()
        guard let entry = entry else { return }
        if let error = error { entry.completion(.failure(error)) }
        else { entry.completion(.success(entry.data)) }
    }
}
