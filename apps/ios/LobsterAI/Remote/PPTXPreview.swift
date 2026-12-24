import QuickLook
import SwiftUI
import WebKit

/// Quick Look can reuse a rounded shape from another slide. Render the original
/// PPTX locally, keeping the system preview as the fallback for unsupported decks.
struct PPTXPreview: UIViewRepresentable {
    let url: URL
    let onFailure: () -> Void

    static func supports(_ url: URL, fileExtension: String) -> Bool {
        url.isFileURL && fileExtension.lowercased() == "pptx" && url.pathExtension.lowercased() == "pptx"
    }

    func makeCoordinator() -> Coordinator { Coordinator(url: url, onFailure: onFailure) }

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
        static let scheme = "lobster-pptx"
        static let entry = URL(string: "\(scheme)://preview/index.html")!
        static let failureHandler = "pptxFailed"
        private let url: URL
        private let onFailure: () -> Void

        init(url: URL, onFailure: @escaping () -> Void) {
            self.url = url
            self.onFailure = onFailure
        }

        // Only the bundled viewer and this one file are visible to the web content.
        func resource(for request: URL) -> (file: URL, type: String)? {
            guard request.scheme == Self.scheme, request.host == Self.entry.host else { return nil }
            let type: String
            switch request.path {
            case "/deck.pptx":
                return (url, "application/octet-stream")
            case Self.entry.path:
                type = "text/html"
            case "/pptx-renderer.min.js", "/viewer.js":
                type = "text/javascript"
            default:
                return nil
            }
            guard let file = Bundle(for: Coordinator.self).url(
                forResource: request.lastPathComponent, withExtension: nil, subdirectory: "PPTXPreview"
            ) else { return nil }
            return (file, type)
        }

        func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
            guard let request = task.request.url, let resource = resource(for: request),
                  let data = try? Data(contentsOf: resource.file, options: .mappedIfSafe) else {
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
