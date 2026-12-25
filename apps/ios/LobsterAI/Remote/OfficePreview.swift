import PDFKit
import QuickLook
import SwiftUI
import WebKit

struct ArtifactPDFPreview: UIViewRepresentable {
    let url: URL
    let onFailure: () -> Void

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.autoScales = true
        guard url.isFileURL, let document = PDFDocument(url: url),
              !document.isLocked, document.pageCount > 0, document.page(at: 0) != nil else {
            DispatchQueue.main.async(execute: onFailure)
            return view
        }
        view.document = document
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {}
}

/// Render the original file offline. Unsupported content falls back to the system reader.
struct OfficePreview: UIViewRepresentable {
    enum Format: String, CaseIterable {
        case docx, xlsx, pptx

        init?(url: URL, fileExtension: String) {
            guard url.isFileURL, url.pathExtension.lowercased() == fileExtension.lowercased() else { return nil }
            self.init(rawValue: fileExtension.lowercased())
        }

        var directory: String { self == .pptx ? "PPTXPreview" : "OfficePreview" }
        var sourcePath: String { self == .pptx ? "/deck.pptx" : "/source" }
        var scripts: Set<String> {
            switch self {
            case .pptx: return ["/pptx-renderer.min.js", "/viewer.js"]
            case .docx, .xlsx: return ["/jszip.min.js", "/renderer.js", "/viewer.js"]
            }
        }
    }

    let url: URL
    let format: Format
    let onFailure: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(url: url, format: format, onFailure: onFailure) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(context.coordinator, forURLScheme: Coordinator.scheme)
        configuration.userContentController.add(context.coordinator, name: Coordinator.failureHandler)
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.load(URLRequest(url: Coordinator.entry))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.navigationDelegate = nil
        view.configuration.userContentController.removeScriptMessageHandler(forName: Coordinator.failureHandler)
        view.stopLoading()
    }

    final class Coordinator: NSObject, WKURLSchemeHandler, WKNavigationDelegate, WKScriptMessageHandler {
        static let scheme = "lobster-office"
        static let entry = URL(string: "\(scheme)://preview/index.html")!
        static let failureHandler = "officeFailed"
        private let url: URL
        private let format: Format
        private let onFailure: () -> Void

        init(url: URL, format: Format, onFailure: @escaping () -> Void) {
            self.url = url
            self.format = format
            self.onFailure = onFailure
        }

        // Only the bundled viewer and this one file are visible to the web content.
        func resource(for request: URL) -> (file: URL, type: String)? {
            guard request.scheme == Self.scheme, request.host == Self.entry.host else { return nil }
            let type: String
            switch request.path {
            case format.sourcePath:
                return (url, "application/octet-stream")
            case Self.entry.path:
                type = "text/html"
            case let path where format.scripts.contains(path):
                type = "text/javascript"
            default:
                return nil
            }
            let name = request.path == "/renderer.js" ? "\(format.rawValue).min.js" : request.lastPathComponent
            guard let file = Bundle(for: Coordinator.self).url(
                forResource: name, withExtension: nil, subdirectory: format.directory
            ) else { return nil }
            return (file, type)
        }

        func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
            guard let request = task.request.url, let resource = resource(for: request),
                  let data = try? Data(contentsOf: resource.file, options: .mappedIfSafe),
                  format == .pptx || data.count <= 24 * 1024 * 1024 else {
                task.didFailWithError(URLError(.fileDoesNotExist))
                return
            }
            task.didReceive(URLResponse(url: request, mimeType: resource.type,
                                        expectedContentLength: data.count, textEncodingName: nil))
            task.didReceive(data)
            task.didFinish()
        }

        func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let allowed = action.targetFrame?.isMainFrame == true && action.request.url == Self.entry
            decisionHandler(allowed ? .allow : .cancel)
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.frameInfo.isMainFrame { onFailure() }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { onFailure() }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { onFailure() }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { onFailure() }
    }
}

/// Supply the display name separately because downloaded files use a generic cache URL.
struct RemoteQuickLookPreview: UIViewControllerRepresentable {
    let url: URL
    let title: String

    func makeCoordinator() -> Coordinator { Coordinator(url: url, title: title) }

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: QLPreviewController, context: Context) {}

    final class Coordinator: NSObject, QLPreviewControllerDataSource, QLPreviewItem {
        let previewItemURL: URL?
        let previewItemTitle: String?

        init(url: URL, title: String) {
            previewItemURL = url
            previewItemTitle = title
        }

        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(
            _ controller: QLPreviewController, previewItemAt index: Int
        ) -> QLPreviewItem { self }
    }
}
