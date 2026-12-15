import SwiftUI
import WebKit

/// WebKit converts local spreadsheets using the system renderer. Its default desktop
/// viewport makes even a four-column table unreadable on a phone.
struct SpreadsheetPreview: UIViewRepresentable {
    enum Format: String {
        case csv, xlsx

        init?(url: URL, fileExtension: String) {
            guard url.isFileURL, url.pathExtension.lowercased() == fileExtension.lowercased() else { return nil }
            self.init(rawValue: fileExtension.lowercased())
        }
    }

    let url: URL
    let format: Format
    let onFailure: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(url: url, onFailure: onFailure) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        // The system workbook uses scripts to switch sheets. CSV needs no document scripts.
        configuration.defaultWebpagePreferences.allowsContentJavaScript = format == .xlsx
        configuration.userContentController.addUserScript(WKUserScript(
            source: Self.layoutScript(for: format), injectionTime: .atDocumentEnd,
            forMainFrameOnly: false, in: .defaultClient
        ))
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        let file = url
        let rules = #"[{"trigger":{"url-filter":"^https?:"},"action":{"type":"block"}},{"trigger":{"url-filter":"^wss?:"},"action":{"type":"block"}}]"#
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "OfflineSpreadsheets", encodedContentRuleList: rules) {
            [weak view, weak coordinator = context.coordinator] list, _ in
            guard let view, let coordinator else { return }
            guard let list else { coordinator.onFailure(); return }
            view.configuration.userContentController.add(list)
            view.loadFileURL(file, allowingReadAccessTo: file)
        }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.navigationDelegate = nil
        view.stopLoading()
    }

    private static func layoutScript(for format: Format) -> String {
        // Preserve workbook colors, widths, number formats and sheet tabs.
        let style = format == .xlsx ? """
        td { -webkit-text-size-adjust: 135%; padding-block: 6px !important; }
        """ : """
        :root { color-scheme: light dark; --grid: #dce0e5; --head: #f2f4f7; }
        @media (prefers-color-scheme: dark) { :root { --grid: #393940; --head: #242429; } }
        body { margin: 0; padding: 12px; color: CanvasText; background: Canvas; font: -apple-system-body; }
        table { width: 100%; border-spacing: 0; border-collapse: collapse; }
        td { font: inherit; min-width: 3em; padding: 10px 8px; border: 1px solid var(--grid);
             vertical-align: top; white-space: pre-wrap; overflow-wrap: anywhere; }
        tr:first-child td { font-weight: 600; background: var(--head); }
        """
        return """
        (() => {
            const viewport = document.querySelector('meta[name=viewport]') || document.createElement('meta');
            viewport.name = 'viewport';
            viewport.content = 'width=device-width, initial-scale=1, minimum-scale=0.25, maximum-scale=5, user-scalable=yes';
            document.head.appendChild(viewport);
            const style = document.createElement('style');
            style.textContent = `\(style)`;
            document.head.appendChild(style);
        })();
        """
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        let url: URL
        let onFailure: () -> Void

        init(url: URL, onFailure: @escaping () -> Void) {
            self.url = url
            self.onFailure = onFailure
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            // Only the requested local file may replace the main document.
            guard let target = action.request.url, let frame = action.targetFrame else {
                decisionHandler(.cancel)
                return
            }
            let allowed = frame.isMainFrame ? target == url : (!target.isFileURL && action.navigationType == .other)
            decisionHandler(allowed ? .allow : .cancel)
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
