import SwiftUI
import WebKit
import ImageIO
import UniformTypeIdentifiers

@MainActor
final class ConversationShareRenderer: NSObject, WKNavigationDelegate {
    let webView: WKWebView
    private var failure: Error?
    private var stopped = false

    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 540, height: 600), configuration: configuration)
        super.init()
        webView.navigationDelegate = self
        webView.isOpaque = true
        webView.backgroundColor = .white
        webView.overrideUserInterfaceStyle = .light
        webView.scrollView.isScrollEnabled = false
        webView.isUserInteractionEnabled = false
        webView.accessibilityElementsHidden = true
    }

    func stop() { stopped = true; webView.stopLoading() }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { failure = ConversationShareError.rendering }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failure = error }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failure = error }

    private func check() throws {
        try Task.checkCancellation()
        if stopped { throw CancellationError() }
        if let failure { throw failure }
    }

    // A silent/dead WebContent process must not strand the generation task indefinitely.
    private func evaluate(_ script: String) async throws -> Any {
        try check()
        return try await withCheckedThrowingContinuation { continuation in
            var completed = false
            let timeout = DispatchWorkItem {
                guard !completed else { return }; completed = true
                continuation.resume(throwing: ConversationShareError.timeout)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 20, execute: timeout)
            webView.evaluateJavaScript(script) { value, error in
                guard !completed else { return }; completed = true; timeout.cancel()
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume(returning: value ?? NSNull()) }
            }
        }
    }

    private func position(_ y: Int) async throws {
        try check()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            var completed = false
            let timeout = DispatchWorkItem {
                guard !completed else { return }; completed = true
                continuation.resume(throwing: ConversationShareError.timeout)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 20, execute: timeout)
            webView.callAsyncJavaScript("return await window.conversationShare.position(y)",
                arguments: ["y": y], in: nil, in: .page) { result in
                guard !completed else { return }; completed = true; timeout.cancel()
                switch result {
                case .success(let value):
                    guard let report = value as? [String: Any], report["height"] is NSNumber,
                          report["revision"] is NSNumber else {
                        continuation.resume(throwing: ConversationShareError.rendering); return
                    }
                    continuation.resume()
                case .failure(let error): continuation.resume(throwing: error)
                }
            }
        }
    }

    private func snapshot(height: Int) async throws -> UIImage {
        try check()
        let configuration = WKSnapshotConfiguration()
        configuration.rect = CGRect(x: 0, y: 0, width: 540, height: height)
        configuration.snapshotWidth = 540
        configuration.afterScreenUpdates = true
        return try await withCheckedThrowingContinuation { continuation in
            var completed = false
            let timeout = DispatchWorkItem {
                guard !completed else { return }; completed = true
                continuation.resume(throwing: ConversationShareError.timeout)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 20, execute: timeout)
            webView.takeSnapshot(with: configuration) { image, error in
                guard !completed else { return }; completed = true; timeout.cancel()
                if let image { continuation.resume(returning: image) }
                else { continuation.resume(throwing: error ?? ConversationShareError.rendering) }
            }
        }
    }

    func render(file: URL, jobID: String, blockCount: Int,
                progress: @escaping (String) -> Void) async throws -> URL {
        webView.loadFileURL(file, allowingReadAccessTo: file.deletingLastPathComponent())
        let deadline = Date().addingTimeInterval(45)
        var state: [String: Any]?
        while Date() < deadline {
            try check()
            let value = try await evaluate("window.conversationShare ? window.conversationShare.state() : null")
            if let report = value as? [String: Any] {
                if let error = report["error"] as? String {
                    throw error == "image" ? ConversationShareError.image : ConversationShareError.rendering
                }
                if report["ready"] as? Bool == true { state = report; break }
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        guard let state else { throw ConversationShareError.timeout }
        guard state["jobID"] as? String == jobID, state["blocks"] as? Int == blockCount,
              let height = state["height"] as? Double, let revision = state["revision"] as? Int else {
            throw ConversationShareError.rendering
        }
        let geometry = try ConversationShareGeometry(height: height)
        guard let canvas = CGContext(data: nil, width: geometry.pixelWidth, height: geometry.pixelHeight,
                                     bitsPerComponent: 8, bytesPerRow: geometry.pixelWidth * 4,
                                     space: CGColorSpaceCreateDeviceRGB(),
                                     bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
            throw ConversationShareError.tooLarge
        }
        canvas.setFillColor(UIColor.white.cgColor)
        canvas.fill(CGRect(x: 0, y: 0, width: geometry.pixelWidth, height: geometry.pixelHeight))
        progress(L10n.text("conversation.share.generating"))
        for strip in geometry.strips {
            try check()
            // Backgrounding can invalidate snapshot surfaces. Fail recoverably instead of exporting white strips.
            guard UIApplication.shared.applicationState == .active else { throw ConversationShareError.rendering }
            try await position(strip.lowerBound)
            let image = try await snapshot(height: strip.count)
            try check()
            guard let after = try await evaluate("window.conversationShare.state()") as? [String: Any],
                  after["ready"] as? Bool == true, after["revision"] as? Int == revision,
                  after["height"] as? Double == height,
                  let pixels = image.cgImage else { throw ConversationShareError.rendering }
            let target = CGRect(x: 0, y: CGFloat(geometry.height - strip.upperBound) * geometry.scale,
                                width: CGFloat(geometry.pixelWidth), height: CGFloat(strip.count) * geometry.scale)
            canvas.draw(pixels, in: target)
        }
        try check()
        guard let result = canvas.makeImage() else { throw ConversationShareError.rendering }
        let destination = file.deletingLastPathComponent().appendingPathComponent("LobsterAI.png")
        try await Task.detached(priority: .userInitiated) {
            guard let output = CGImageDestinationCreateWithURL(destination as CFURL, UTType.png.identifier as CFString, 1, nil)
            else { throw ConversationShareError.rendering }
            CGImageDestinationAddImage(output, result, nil)
            guard CGImageDestinationFinalize(output),
                  let source = CGImageSourceCreateWithURL(destination as CFURL, nil),
                  let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                  properties[kCGImagePropertyPixelWidth] as? Int == geometry.pixelWidth,
                  properties[kCGImagePropertyPixelHeight] as? Int == geometry.pixelHeight else {
                throw ConversationShareError.rendering
            }
        }.value
        try check()
        return destination
    }
}

/// Keep a real, non-hidden WebKit surface attached while its opaque progress overlay is shown.
struct ConversationShareRenderSurface: UIViewRepresentable {
    let renderer: ConversationShareRenderer
    func makeUIView(context: Context) -> Container { Container(webView: renderer.webView) }
    func updateUIView(_ view: Container, context: Context) {}
    final class Container: UIView {
        let webView: WKWebView
        init(webView: WKWebView) {
            self.webView = webView
            super.init(frame: .zero)
            clipsToBounds = true; addSubview(webView)
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
        override func layoutSubviews() {
            super.layoutSubviews()
            webView.transform = .identity
            webView.bounds = CGRect(x: 0, y: 0, width: 540, height: 600)
            let scale = min(bounds.width / 540, bounds.height / 600)
            webView.transform = CGAffineTransform(scaleX: max(scale, 0.01), y: max(scale, 0.01))
            webView.center = CGPoint(x: bounds.midX, y: bounds.midY)
        }
    }
}
