import XCTest
import SwiftUI
import WebKit
import CoreImage
import Vision
import os.log

final class HarnessMarker: NSObject {}
enum L10n {
    static let locale = Locale(identifier: "zh_CN")
    static func source(_ value: String) -> String { value }
    static func text(_ value: String, _ args: CVarArg...) -> String {
        let strings = ["usage.share_brand":"LobsterAI 有道龙虾", "conversation.share.disclaimer":"内容由 AI 生成，仅供参考", "conversation.share.export_date":"%@ · 对话分享"]
        let format = strings[value] ?? value
        return args.isEmpty ? format : String(format:format,arguments:args)
    }
}
enum AppLog { static let renderer = OSLog.disabled }
struct AppAppearanceStore {
    static let shared = AppAppearanceStore()
    let uiContentSizeCategory = UIContentSizeCategory.large
}
enum LobsterTheme {
    enum Colors {
        static let processText = Color.gray, conversationText = Color.primary
        static let processTextLight = 0x626570, conversationTextLight = 0x30323a
        static let processTextDark = 0xacaeb8, conversationTextDark = 0xe6e7eb
    }
}

@MainActor final class ConversationShareNativeTests: XCTestCase {
    var window: UIWindow!
    var renderer: ConversationShareRenderer!
    var directory: URL!
    override func setUp() {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first!
        window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.rootViewController = UIViewController()
        renderer = ConversationShareRenderer()
        let surface = ConversationShareRenderSurface.Container(webView: renderer.webView)
        surface.frame = window.bounds
        window.rootViewController!.view.addSubview(surface)
        window.makeKeyAndVisible(); surface.layoutIfNeeded()
        // Production progress content completely covers the capture surface.
        let overlay = UIView(frame: window.bounds); overlay.backgroundColor = .white
        window.rootViewController!.view.addSubview(overlay)
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try! FileManager.default.copyItem(at: Bundle(for: HarnessMarker.self).url(forResource: "MarkdownAssets", withExtension: nil)!, to: directory)
    }
    override func tearDown() {
        renderer.stop(); window.isHidden = true
        renderer = nil; window = nil
        try? FileManager.default.removeItem(at: directory)
    }
    func file(_ body: String) throws -> URL {
        let url = directory.appendingPathComponent("index.html")
        try body.write(to: url, atomically: true, encoding: .utf8)
        return url
    }
    func html(_ text: String) throws -> String {
        try ConversationShareDocument.html(title: "完整对话 · 公式", messages: [
            .init(isUser: true, blocks: [.init(id: "q", content: .text("请保留完整内容", markdown: false))]),
            .init(isUser: false, blocks: [.init(id: "a", content: .text(text, markdown: true))])], jobID: "test")
    }
    func js(_ source: String) async throws -> Any? { try await renderer.webView.evaluateJavaScript(source) }
    func testWorksheetSharing() async throws {
        let text = #"""
        **Equation rendering example**

        A synthetic worksheet exercises horizontal wrapping and a trailing disclosure.

        $$2(x+1)+3(x+2)+4(x+3)+5(x+4)=14x+40 \Rightarrow 14x=42 \Rightarrow x=3 \Rightarrow \boxed{x+1=4}$$

        <details><summary>Check the result</summary>End of example.</details>
        """#
        let output = try await renderer.render(file: file(html(text)), jobID: "test", blockCount: 2, progress: { _ in })
        XCTAssertNotNil(UIImage(contentsOfFile: output.path)?.cgImage)
        let attachment = XCTAttachment(contentsOfFile: output)
        attachment.name = "Worksheet export"; attachment.lifetime = .keepAlways; add(attachment)
        // A valid long equation must remain typeset, including the final boxed result.
        let source = try await js("[...document.querySelectorAll('.math-display.math-wrap .katex annotation')].pop()?.textContent") as? String
        XCTAssertEqual(source, #"2(x+1)+3(x+2)+4(x+3)+5(x+4)=14x+40 \Rightarrow 14x=42 \Rightarrow x=3 \Rightarrow \boxed{x+1=4}"#)
        let fallbackCount = try await js("document.querySelectorAll('[data-math-state=fallback]').length") as? Int
        XCTAssertEqual(fallbackCount, 0)
        let wrapped = try await js("""
        (() => {
          const html = [...document.querySelectorAll('.math-display.math-wrap .katex-html')].pop();
          const tops = [...html.children].map(child => child.getBoundingClientRect().top);
          return Math.max(...tops) - Math.min(...tops) > 20;
        })()
        """) as? Bool
        XCTAssertEqual(wrapped, true)
        let fits = try await js("""
        [...document.querySelectorAll('[data-share-block],.math-source')].every(el => {
          const rect = el.getBoundingClientRect();
          return rect.left >= -1 && rect.right <= 541 && el.scrollWidth <= el.clientWidth + 2;
        })
        """) as? Bool
        XCTAssertEqual(fits, true)
        let tail = try await js("document.querySelector('details').open && document.querySelector('details').textContent.includes('End of example.')") as? Bool
        XCTAssertEqual(tail, true)
    }
    func testWideMatrixAndInlineFormulaStayTypeset() async throws {
        let matrix = #"\begin{bmatrix}"# + (0..<24).map { "x_{\($0)}" }.joined(separator: "&") + #"\end{bmatrix}"#
        let inline = #"S_{12}=\sum_{j=1}^{12}(2j+1)=2\sum_{j=1}^{12}j+12=2\cdot78+12=156+12=\boxed{168}"#
        let text = "$$\(matrix)$$\n\n长行内公式 $\(inline)$ 完整保留。"
        let output = try await renderer.render(file: file(html(text)), jobID: "test", blockCount: 2, progress: { _ in })
        XCTAssertNotNil(UIImage(contentsOfFile: output.path)?.cgImage)
        let sources = try await js("[...document.querySelectorAll('.katex annotation')].map(el => el.textContent)") as? [String]
        XCTAssertEqual(sources, [matrix, inline])
        let fallbackCount = try await js("document.querySelectorAll('[data-math-state=fallback]').length") as? Int
        XCTAssertEqual(fallbackCount, 0)
        let fits = try await js("[...document.querySelectorAll('.math-source')].every(el => el.scrollWidth <= el.clientWidth + 2)") as? Bool
        XCTAssertEqual(fits, true)
        let attachment = XCTAttachment(contentsOfFile: output)
        attachment.name = "Wide rendered formulas"; attachment.lifetime = .keepAlways; add(attachment)
    }
    func testLongImageHasEveryStripAndFirstMiddleLastPixels() async throws {
        try await assertBands(count: 121)
    }
    func testHighResolutionImageKeepsLastPartialStrip() async throws {
        try await assertBands(count: 7)
    }
    func assertBands(count: Int) async throws {
        // A unique full-width color per 100px catches skipped, repeated, flipped and blank strips.
        let bands = (0..<count).map { i in "<div style='height:100px;background:rgb(\((i*37)%240),\((i*71)%240),\((i*19)%240))'></div>" }.joined()
        var doc = try html("placeholder")
        let lower = doc.range(of: "<main id=\"capture\">")!.lowerBound
        let upper = doc.range(of: "</main>")!.upperBound
        doc.replaceSubrange(lower..<upper, with: "<main id='capture' style='padding:0'><div data-share-block='q'></div><div data-share-block='a' style='margin:0'>\(bands)<div style='height:37px;background:rgb(11,22,33)'></div></div></main>")
        let output = try await renderer.render(file: file(doc), jobID: "test", blockCount: 2, progress: { _ in })
        let image = try XCTUnwrap(UIImage(contentsOfFile: output.path)?.cgImage)
        let geometry = try ConversationShareGeometry(height: Double(count * 100 + 37))
        let scale = Int(geometry.scale)
        XCTAssertEqual(image.width, geometry.pixelWidth); XCTAssertEqual(image.height, geometry.pixelHeight)
        let ctx = try XCTUnwrap(CGContext(data:nil,width:image.width,height:image.height,bitsPerComponent:8,bytesPerRow:image.width*4,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(image,in:CGRect(x:0,y:0,width:image.width,height:image.height))
        let bytes = ctx.data!.assumingMemoryBound(to: UInt8.self)
        for i in 0..<count {
            let offset = ((i*100+50)*scale*image.width+200*scale)*4
            for (channel, expected) in [(i*37)%240,(i*71)%240,(i*19)%240].enumerated() {
                XCTAssertEqual(Int(bytes[offset+channel]), expected, accuracy: 2, "band \(i), channel \(channel)")
            }
        }
        let end = ((geometry.pixelHeight-10)*image.width+200*scale)*4
        XCTAssertEqual(bytes[end],11); XCTAssertEqual(bytes[end+1],22); XCTAssertEqual(bytes[end+2],33)
    }
    func testRealMarkdownFormulasTablesAndSilentFallback() async throws {
        let text = """
        行内公式 $x^2+y^2=z^2$，完整保留。

        $$
        \\frac{1}{2} + \\sum_{i=1}^{n} i
        $$

        $\\notARealCommand{x}$

        | 项目 | A | B | C | D | E |
        | --- | --- | --- | --- | --- | --- |
        | 全部保留 | 11 | 22 | 33 | 44 | LAST-CELL |

        ```swift
        \(String(repeating: "longCode", count: 90))
        ```

        最后一段 END-OF-CONTENT
        """
        let output = try await renderer.render(file: file(html(text)), jobID: "test", blockCount: 2, progress: { _ in })
        XCTAssertTrue(FileManager.default.fileExists(atPath: output.path))
        let attachment = XCTAttachment(contentsOfFile: output)
        attachment.name = "Conversation export"; attachment.lifetime = .keepAlways; add(attachment)
        let rendered = try await js("document.querySelectorAll('[data-math-state=rendered]').length") as? Int
        let fallback = try await js("document.querySelectorAll('[data-math-state=fallback]').length") as? Int
        XCTAssertEqual(rendered,2); XCTAssertEqual(fallback,1)
        let tail = try await js("document.getElementById('capture').textContent.includes('END-OF-CONTENT') && document.getElementById('capture').textContent.includes('LAST-CELL')") as? Bool
        XCTAssertEqual(tail,true)
        let tables = try await js("document.querySelectorAll('table').length") as? Int
        XCTAssertEqual(tables,2)
        let exported = try XCTUnwrap(UIImage(contentsOfFile:output.path))
        let detector = try XCTUnwrap(CIDetector(ofType:CIDetectorTypeQRCode,context:CIContext(),options:[CIDetectorAccuracy:CIDetectorAccuracyHigh]))
        for width: CGFloat in [1080,540] {
            let format = UIGraphicsImageRendererFormat(); format.scale = 1
            let image = UIGraphicsImageRenderer(size:CGSize(width:width,height:exported.size.height*width/exported.size.width),format:format).image { _ in
                exported.draw(in:CGRect(x:0,y:0,width:width,height:exported.size.height*width/exported.size.width))
            }
            let codes = detector.features(in:CIImage(cgImage:try XCTUnwrap(image.cgImage))).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
            XCTAssertEqual(codes,["https://lobsterai.youdao.com/"], "QR must survive exported image at \(width)px width")
        }
    }
    func testQuestionBubblesFitContentAndWrapWithoutClipping() async throws {
        let long = String(repeating:"长问题需要完整换行显示。",count:40) + "QUESTION-END"
        let doc = try ConversationShareDocument.html(title:"问题宽度",messages:[
            .init(isUser:true,blocks:[.init(id:"short",content:.text("你好",markdown:false))]),
            .init(isUser:true,blocks:[.init(id:"long",content:.text(long,markdown:false))])],jobID:"test")
        _ = try await renderer.render(file:file(doc),jobID:"test",blockCount:2,progress:{_ in})
        // WebKit can append a layout newline to a section's innerText.
        let valid = try await js("""
          (()=>{const [a,b]=document.querySelectorAll('.question');const x=a.getBoundingClientRect(), y=b.getBoundingClientRect();
          return x.width < 120 && y.width > x.width && Math.abs(x.right-y.right)<1 && y.width<=442
            && b.scrollWidth<=b.clientWidth && b.innerText.trimEnd().endsWith('QUESTION-END') && y.height>x.height;})()
        """) as? Bool
        XCTAssertEqual(valid,true)
    }
    func testLongConversationWithFormulasHasReadableBeginningMiddleAndEnd() async throws {
        let paragraphs = (0..<48).map { index in
            "SECTION-\(index)\n\n完整保留本段内容，公式与文字一起排版。\n\n$\\frac{1}{2}+x^2$\n\n"
        }.joined()
        let text = "BEGINNING CONTENT\n\n" + paragraphs + "\n\nFINAL CONTENT"
        let question = String(repeating: "这是一个需要完整展示的多行问题，请保留每行文字。", count: 12) + "QUESTION END"
        let doc = try ConversationShareDocument.html(title:"长对话完整性",messages:[
            .init(isUser:true,blocks:[.init(id:"q",content:.text(question,markdown:false))]),
            .init(isUser:false,blocks:[.init(id:"a",content:.text(text,markdown:true))])],jobID:"test")
        let output = try await renderer.render(file:file(doc),jobID:"test",blockCount:2,progress:{_ in})
        let pixels = try XCTUnwrap(UIImage(contentsOfFile:output.path)?.cgImage)
        XCTAssertGreaterThan(pixels.height, 6000)
        let formulaCount = try await js("document.querySelectorAll('[data-math-state=rendered]').length") as? Int
        XCTAssertEqual(formulaCount, 48)
        let intact = try await js("""
          (()=>{const text=document.querySelector('#capture').textContent;
            return text.includes('QUESTION END') && Array.from({length:48},(_,i)=>'SECTION-'+i).every(v=>text.includes(v));})()
        """) as? Bool
        XCTAssertEqual(intact,true)
        // Verify the PNG itself, not just DOM contents: OCR three distant regions.
        for marker in ["BEGINNING CONTENT", "SECTION-24", "FINAL CONTENT"] {
            let measured = try await js("""
              (()=>{const el=Array.from(document.querySelectorAll('p')).find(p=>p.textContent==='\(marker)');
                const r=el.getBoundingClientRect(), root=document.querySelector('#capture').getBoundingClientRect();
                return {y:r.top-root.top,height:r.height};})()
            """) as? [String:Double]
            let rect = try XCTUnwrap(measured)
            let scale = CGFloat(pixels.width) / 540
            let area = CGRect(x:0,y:max(0,(rect["y"]!-4)*scale),width:CGFloat(pixels.width),height:(rect["height"]!+8)*scale)
            let crop = try XCTUnwrap(pixels.cropping(to:area))
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate; request.recognitionLanguages = ["en-US"]
            try VNImageRequestHandler(cgImage:crop).perform([request])
            let recognized = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator:" ")
            XCTAssertTrue(recognized.contains(marker), "Missing PNG text \(marker): \(recognized)")
        }
        let attachment=XCTAttachment(contentsOfFile:output);attachment.name="long-conversation-formulas";attachment.lifetime = .keepAlways;add(attachment)
    }
    func testWhiteRenderWithValidLayoutCannotReachPreview() async throws {
        // The DOM still reports the expected message count, height and revision.
        let doc = try html("Complete reply").replacingOccurrences(
            of: "</style>", with: "#capture { visibility:hidden; }</style>")
        do {
            _ = try await renderer.render(file: file(doc), jobID: "test", blockCount: 2, progress: { _ in })
            XCTFail("A white PNG must not reach the preview or share sheet")
        } catch ConversationShareError.rendering {
            let ready = try await js("window.conversationShare.state().ready") as? Bool
            XCTAssertEqual(ready, true)
            XCTAssertFalse(FileManager.default.fileExists(atPath: directory.appendingPathComponent("LobsterAI.png").path))
        }
    }
    func testMissingImageFailsInsteadOfSilentlyOmittingIt() async throws {
        let doc = try ConversationShareDocument.html(title:"image",messages:[.init(isUser:false,blocks:[.init(id:"a",content:.image(directory.appendingPathComponent("missing.png")))])],jobID:"test")
        do { _ = try await renderer.render(file:file(doc),jobID:"test",blockCount:1,progress:{_ in}); XCTFail("must not export partial content") }
        catch { XCTAssertFalse(FileManager.default.fileExists(atPath:directory.appendingPathComponent("LobsterAI.png").path)) }
    }
    func testChangedDocumentCannotBeCaptured() async throws {
        _ = try await renderer.render(file:file(html("Stable content")),jobID:"test",blockCount:2,progress:{_ in})
        _ = try await js("document.querySelector('[data-share-block]').textContent='changed'")
        try await Task.sleep(nanoseconds:100_000_000)
        let ready = try await js("window.conversationShare.state().ready") as? Bool
        XCTAssertEqual(ready,false)
        do {
            let result = try await renderer.webView.callAsyncJavaScript("return await window.conversationShare.position(0)",arguments:[:],in:nil,in:.page)
            XCTAssertNil(result as? [String: Any], "must not return capture geometry for a stale layout")
        } catch {}
    }
    func testCancellationAndPixelBudget() async throws {
        renderer.stop()
        do { _ = try await renderer.render(file:file(html("cancelled")),jobID:"test",blockCount:2,progress:{_ in}); XCTFail() }
        catch { XCTAssertTrue(error is CancellationError) }
        for height in [Double.nan, .infinity, -1, 0, 32_001,100_001] { XCTAssertThrowsError(try ConversationShareGeometry(height:height)) }
        for height in [1.0,599.2,600,601,9_999,32_000] {
            let value = try ConversationShareGeometry(height:height)
            XCTAssertEqual(value.strips.first?.lowerBound,0); XCTAssertEqual(value.strips.last?.upperBound,Int(ceil(height)))
            XCTAssertEqual(value.strips.reduce(0){$0+$1.count},Int(ceil(height)))
            XCTAssertLessThanOrEqual(value.pixelHeight*value.pixelWidth,24_000_000)
        }
    }
}
