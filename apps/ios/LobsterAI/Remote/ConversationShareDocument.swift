import Foundation
import UIKit

enum ConversationShareDocument {
    static func escape(_ text: String) -> String {
        text.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
    }

    static func html(title: String, messages: [ConversationShareMessage], jobID: String, date: Date = Date()) throws -> String {
        let sections = try messages.map { message in
            let body = try message.blocks.map { block -> String in
                let value: String
                switch block.content {
                case .text(let text, let markdown):
                    value = markdown ? try RemoteMarkdownRenderer.htmlBody(for: text)
                        : "<div class=\"plain\">\(escape(text))</div>"
                case .image(let url):
                    value = "<img class=\"attachment\" src=\"\(escape(url.absoluteString))\">"
                case .file(let name): value = "<div class=\"file\">\(escape(name))</div>"
                }
                return "<div data-share-block=\"\(escape(block.id))\">\(value)</div>"
            }.joined(separator: "\n")
            return "<section class=\"\(message.isUser ? "question" : "answer")\">\(body)</section>"
        }.joined(separator: "\n")
        let formatter = DateFormatter()
        formatter.locale = L10n.locale
        formatter.dateStyle = .long
        let dateLabel = L10n.text("conversation.share.export_date", formatter.string(from: date))
        let logo = UIImage(named: "LaunchLogo")?.pngData().map {
            "<img class=\"logo\" src=\"data:image/png;base64,\($0.base64EncodedString())\">"
        } ?? ""
        let blockIDs = messages.flatMap { $0.blocks.map(\.id) }
        let configuration: [String: Any] = ["jobID": jobID, "blocks": blockIDs]
        let json = String(data: try JSONSerialization.data(withJSONObject: configuration), encoding: .utf8)!
            .replacingOccurrences(of: "<", with: "\\u003c")
        return """
        <!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=540,initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:">
        <link rel="stylesheet" href="katex.min.css"><style>
        * { box-sizing:border-box; animation:none!important; transition:none!important; }
        html,body { margin:0; padding:0; width:540px; background:#fff; color:#30323a; overflow:hidden; }
        body { font:18px -apple-system,BlinkMacSystemFont,sans-serif; line-height:1.85; overflow-wrap:anywhere; }
        #capture { width:540px; padding:40px; display:flow-root; transform-origin:top left; }
        .brand { display:flex; align-items:center; gap:8px; font-size:18px; font-weight:600; margin-bottom:22px; }
        .logo { width:36px; height:36px; border-radius:8px; } h1 { font-size:28px; line-height:1.5; margin:0; }
        .date { font-size:13px; color:#626570; margin:7px 0 22px; }
        section { margin:24px 0; display:flow-root; } .question { width:fit-content; max-width:calc(100% - 18px); margin-left:auto; margin-right:0; padding:12px 14px; background:#f0f0f6; border-radius:18px 18px 4px 18px; }
        .answer+.answer { border-top:1px solid #e5e5e9; padding-top:24px; }
        [data-share-block]+[data-share-block] { margin-top:16px; }
        p { margin:0 0 14px; } p:last-child { margin-bottom:0; }
        h2,h3,h4,h5,h6 { line-height:1.4; margin:24px 0 12px; } h2 { font-size:23px; } h3 { font-size:21px; }
        .plain,pre { white-space:pre-wrap; overflow-wrap:anywhere; word-break:break-word; }
        pre { font:14px/1.6 ui-monospace,Menlo,monospace; padding:14px; background:#f5f5f8; border-radius:10px; }
        code { font-family:ui-monospace,Menlo,monospace; font-size:.88em; } pre code { font-size:inherit; }
        a { color:#4547d6; overflow-wrap:anywhere; } ul,ol { padding-left:26px; }
        .md-internal-pill,.md-local-path-ref,.md-artifact-chip,.md-local-path-chip,.md-local-service-chip { display:inline-flex; align-items:center; gap:4px; padding:1px 6px; border-radius:5px; background:#f2f4f8; color:#30323a; font:inherit; font-size:.9em; font-weight:500; border:0; }
        .md-chip-icon { width:14px; height:14px; flex-shrink:0; }
        blockquote { margin:14px 0; border-left:3px solid #c8cad4; padding-left:14px; }
        table { width:100%; table-layout:fixed; border-collapse:collapse; margin:18px 0; font-size:15px; }
        td,th { border:1px solid #dfe1e8; padding:8px; vertical-align:top; overflow-wrap:anywhere; word-break:break-word; }
        th { background:#f3f4f7; } .table-label { font-size:13px; color:#626570; }
        img { max-width:100%; height:auto; } .attachment { display:block; border-radius:10px; }
        .file { padding:12px; background:#f5f5f8; border-radius:8px; }
        details { border-left:2px solid #dfe1e8; padding-left:12px; } summary { font-weight:600; }
        .math-inline { display:inline-block; max-width:100%; }
        .math-inline.math-fallback { display:inline; }
        .math-display { display:block; margin:18px 0; padding:26px 10px; background:#f7f7f9; border-radius:12px; max-width:100%; }
        .katex-display { margin:0; text-align:center; } .katex { font-size:1.1em; }
        /* Measure the formula's intrinsic width, not KaTeX's full-width block container. */
        .katex-display > .katex { display:inline-block; }
        .math-wrap > .katex, .math-wrap > .katex-display > .katex { display:inline-block; max-width:100%; }
        .math-wrap > .katex > .katex-html, .math-wrap > .katex-display > .katex > .katex-html {
          white-space:normal; overflow-wrap:normal; line-height:1.8;
        }
        .math-fallback { white-space:pre-wrap; overflow-wrap:anywhere; font-family:ui-monospace,Menlo,monospace; font-size:.9em; }
        footer { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:30px; border-top:1px solid #e5e5e9; padding-top:14px; font-size:12px; color:#626570; }
        .website-qr { width:78px; height:78px; flex:none; image-rendering:pixelated; }
        </style></head><body><main id="capture"><header><div class="brand">\(logo)\(escape(L10n.text("usage.share_brand")))</div><h1>\(escape(title))</h1><div class="date">\(escape(dateLabel))</div></header>
        \(sections)
        <footer><span>\(escape(L10n.text("conversation.share.disclaimer")))</span><img class="website-qr" src="share-website-qr.png" alt="LobsterAI"></footer></main>
        <script>window.shareConfiguration=\(json);</script>
        <script src="katex.min.js"></script><script src="math-layout.js"></script><script src="conversation-share.js"></script>
        </body></html>
        """
    }
}
