import XCTest
import SwiftUI
import WebKit
import os.log

final class HarnessMarker: NSObject {}
enum L10n {
    static func source(_ value: String) -> String { value }
    static func text(_ key: String) -> String { key }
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
        static let surface = Color.white, overlay = Color.black.opacity(0.4)
        static let modalSurface = Color.white, subtleBorder = Color.gray.opacity(0.2)
        static let fileTable = Color.blue, titleText = Color.primary
        static let secondaryText = Color.secondary, primaryText = Color.primary
    }
}
enum LobsterIconName: String {
    case table, close, photo, chevronLeft, copy, check
}
enum LobsterTypography {
    case cardTitle, caption, navigationTitle, secondaryBody
    var pointSize: CGFloat { 15 }
    func uiFont(at size: CGFloat) -> UIFont { .systemFont(ofSize: size) }
}

@MainActor final class RecordingWebView: WKWebView {
    var loads = 0
    var silent = false
    override func loadHTMLString(_ string: String, baseURL: URL?) -> WKNavigation? {
        loads += 1
        return super.loadHTMLString(silent ? "<html><body>no renderer</body></html>" : string, baseURL: baseURL)
    }
    override func evaluateJavaScript(_ script: String, completionHandler: ((Any?, Error?) -> Void)? = nil) {
        if silent { completionHandler?(nil, nil) }
        else { super.evaluateJavaScript(script, completionHandler: completionHandler) }
    }
}

@MainActor final class ReaderPresentingController: UIViewController {
    var disappearances = 0
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        disappearances += 1
    }
}

@MainActor final class NativeMarkdownStreamTests: XCTestCase {
    final class State {
        var height: CGFloat = 1
        var rendered = false
        var failed = false
    }
    var state: State!
    var coordinator: RemoteMarkdownWebView.Coordinator!
    var web: RecordingWebView!

    override func setUp() { makeRenderer() }

    private func makeRenderer(startsWithSnapshot: Bool = false) {
        state = State()
        let state = self.state!
        coordinator = RemoteMarkdownWebView.Coordinator(
            startsWithSnapshot: startsWithSnapshot,
            renderedHeight: Binding(get: { state.height }, set: { state.height = $0 }),
            isRendered: Binding(get: { state.rendered }, set: { state.rendered = $0 }),
            renderFailed: Binding(get: { state.failed }, set: { state.failed = $0 }))
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(coordinator!, name: "remoteMarkdownHeight")
        configuration.userContentController.add(coordinator!, name: "remoteMarkdownCode")
        web = RecordingWebView(frame: CGRect(x: 0, y: 0, width: 375, height: 600), configuration: configuration)
        web.navigationDelegate = coordinator
        coordinator.attach(web)
    }
    override func tearDown() { discardRenderer() }

    private func discardRenderer() {
        coordinator.cancel()
        web.navigationDelegate = nil
        web.configuration.userContentController.removeScriptMessageHandler(forName: "remoteMarkdownHeight")
        web.configuration.userContentController.removeScriptMessageHandler(forName: "remoteMarkdownCode")
        web.stopLoading()
        web = nil; coordinator = nil; state = nil
    }
    func delay(_ seconds: Double) async { try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) }
    func until(_ condition: @escaping () -> Bool, seconds: Double = 5) async -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { if condition() { return true }; await delay(0.05) }
        return condition()
    }
    func render(_ text: String, streaming: Bool) {
        coordinator.render(text, tone: .primary, isStreaming: streaming, reduceMotion: false, in: web)
    }

    func testRecreatedCloudStreamDisplaysAccumulatedTextBeforeAnimatingNewDeltas() async throws {
        render("开头", streaming: true)
        let firstReady = await until { self.state.rendered }
        XCTAssertTrue(firstReady)
        discardRenderer()
        makeRenderer(startsWithSnapshot: true)

        let accumulated = "开头" + String(repeating: "离屏时收到的文字", count: 160)
        render(accumulated, streaming: true)
        let ready = await until { self.state.rendered }
        XCTAssertTrue(ready)
        let body = "document.getElementById('content').textContent.trim()"
        let initial = try await web.evaluateJavaScript(body) as? String
        XCTAssertEqual(initial, accumulated)

        let updated = accumulated + "新收到的文字"
        render(updated, streaming: true)
        let applied = await until { self.coordinator.lastSource == updated }
        XCTAssertTrue(applied)
        XCTAssertTrue(coordinator.animate)
        await delay(0.5)
        let final = try await web.evaluateJavaScript(body) as? String
        XCTAssertEqual(final, updated)
    }

    func testOpeningAndClosingReaderKeepsConversationMounted() async throws {
        guard Bundle.main.bundleIdentifier == "local.review.markdown.host" else {
            throw XCTSkip("Run native.py --hosted to exercise UIKit presentation transitions")
        }
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 375, height: 812))
        let host = ReaderPresentingController()
        window.rootViewController = host
        host.view.addSubview(web)
        window.makeKeyAndVisible()
        defer { window.isHidden = true; web.removeFromSuperview() }
        render("```js\nconst value = 42;\n```", streaming: false)
        let ready = await until { self.state.rendered }
        XCTAssertTrue(ready)
        let loadsBefore = web.loads
        _ = try await web.evaluateJavaScript("window.originalCodeBlock = document.querySelector('.code-block'); true")
        let disappearancesBefore = host.disappearances
        for _ in 0..<2 {
            let hasExpand = try await web.evaluateJavaScript("document.querySelector('[data-action=expand]') !== null") as? Bool
            XCTAssertEqual(hasExpand, false)
            _ = try await web.evaluateJavaScript("""
            window.webkit.messageHandlers.remoteMarkdownCode.postMessage({
              action: 'expand', code: 'const value = 42;\\n', language: 'js'
            }); true
            """)
            let opened = await until { host.presentedViewController != nil }
            XCTAssertTrue(opened)
            await delay(0.6)
            let navigation = try XCTUnwrap(host.presentedViewController as? UINavigationController)
            XCTAssertEqual(navigation.modalPresentationStyle, .overFullScreen)
            let reader = try XCTUnwrap(navigation.topViewController as? RemoteCodeReaderController)
            XCTAssertTrue(navigation.isNavigationBarHidden)
            let loaded = await until { reader.reader?.isLoading == false }
            XCTAssertTrue(loaded)
            await delay(0.2)
            let toolbar = try await reader.reader?.evaluateJavaScript("""
            (() => { const b = document.querySelector('[data-action=close]');
              return b.getAttribute('aria-label') === '关闭' &&
                b.getBoundingClientRect().width >= 44 && b.getBoundingClientRect().height >= 44; })()
            """) as? Bool
            XCTAssertEqual(toolbar, true)
            XCTAssertEqual(host.disappearances, disappearancesBefore)
            XCTAssertNotNil(web.window)
            for dark in [false, true] {
                navigation.overrideUserInterfaceStyle = dark ? .dark : .light
                await delay(0.15)
                let image = UIGraphicsImageRenderer(bounds: navigation.view.bounds).image { _ in
                    navigation.view.drawHierarchy(in: navigation.view.bounds, afterScreenUpdates: true)
                }
                let attachment = XCTAttachment(image: image)
                attachment.name = dark ? "Code reader dark" : "Code reader light"
                attachment.lifetime = .keepAlways
                add(attachment)
                try image.pngData()?.write(to: URL(fileURLWithPath: "/tmp/code-reader-close-\(dark ? "dark" : "light").png"))
            }
            _ = try await reader.reader?.evaluateJavaScript("document.querySelector('[data-action=close]').click()")
            let closed = await until { host.presentedViewController == nil }
            XCTAssertTrue(closed)
            XCTAssertEqual(host.disappearances, disappearancesBefore)
            XCTAssertEqual(web.loads, loadsBefore)
            let retained = try await web.evaluateJavaScript("originalCodeBlock === document.querySelector('.code-block')") as? Bool
            XCTAssertEqual(retained, true)
        }
    }

    func testCodeActionsAndReader() async throws {
        let code = "const long = \"" + String(repeating: "word ", count: 40) + "\";\n"
        let source = "```js\n" + code + "```"
        render(source, streaming: false)
        let ready = await until { self.state.rendered }
        XCTAssertTrue(ready)
        let toolbarCheck = try await web.evaluateJavaScript("""
        (() => {
          const buttons = Array.from(document.querySelectorAll('.code-actions button'));
          const actions = buttons.map(b => b.dataset.action);
          const copy = buttons[0];
          const svg = copy && copy.querySelector('svg');
          const rect = copy && copy.getBoundingClientRect();
          const svgRect = svg && svg.getBoundingClientRect();
          return {
            actions,
            wrappedByDefault: document.querySelector('.code-block').dataset.wrap === 'true',
            buttonCompact: !!rect && rect.width >= 32 && rect.width <= 38 && rect.height >= 32 && rect.height <= 38,
            iconCompact: !!svgRect && svgRect.width >= 14 && svgRect.width <= 18 && svgRect.height >= 14 && svgRect.height <= 18,
            hasLabel: !!copy && !!copy.getAttribute('aria-label')
          };
        })()
        """) as? [String: Any]
        XCTAssertEqual(toolbarCheck?["actions"] as? [String], ["copy"])
        XCTAssertEqual(toolbarCheck?["wrappedByDefault"] as? Bool, true)
        XCTAssertEqual(toolbarCheck?["buttonCompact"] as? Bool, true)
        XCTAssertEqual(toolbarCheck?["iconCompact"] as? Bool, true)
        XCTAssertEqual(toolbarCheck?["hasLabel"] as? Bool, true)
        let pasteboardChange = UIPasteboard.general.changeCount
        _ = try await web.evaluateJavaScript("""
        const bridge = window.webkit.messageHandlers.remoteMarkdownCode;
        const post = bridge.postMessage.bind(bridge);
        bridge.postMessage = payload => { window.copiedPayload = payload; post(payload); };
        document.querySelector('[data-action=copy]').click();
        """)
        await delay(0.1)
        let copied = try await web.evaluateJavaScript("window.copiedPayload.code") as? String
        let copiedState = try await web.evaluateJavaScript("document.querySelector('[data-action=copy]').dataset.copied") as? String
        XCTAssertEqual(copied, code)
        XCTAssertEqual(copiedState, "true")
        XCTAssertGreaterThan(UIPasteboard.general.changeCount, pasteboardChange)
        for (width, size) in [(288, 17), (375, 17), (724, 33)] {
            web.frame.size.width = CGFloat(width)
            _ = try await web.evaluateJavaScript("document.body.style.fontSize = '\(size)px'")
            let fits = try await web.evaluateJavaScript("""
            document.documentElement.scrollWidth <= innerWidth &&
            document.querySelector('pre').scrollWidth <= document.querySelector('pre').clientWidth
            """) as? Bool
            XCTAssertEqual(fits, true, "width=\(width), size=\(size)")
        }
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 375, height: 600))
        window.rootViewController = UIViewController()
        window.rootViewController?.view.addSubview(web)
        web.frame = window.bounds
        window.isHidden = false
        defer { window.isHidden = true; web.removeFromSuperview() }
        _ = try await web.evaluateJavaScript("document.body.style.fontSize = '17px'")
        for dark in [false, true] {
            window.overrideUserInterfaceStyle = dark ? .dark : .light
            web.overrideUserInterfaceStyle = dark ? .dark : .light
            await delay(0.2)
            let ink = try await web.evaluateJavaScript("getComputedStyle(document.querySelector('.code-toolbar')).color") as? String
            XCTAssertEqual(ink, dark ? "rgb(158, 164, 184)" : "rgb(98, 101, 112)")
        }
        let reader = RemoteCodeReaderController(code: code, language: "js")
        reader.loadViewIfNeeded()
        let loaded = await until { reader.reader?.isLoading == false }
        XCTAssertTrue(loaded)
        await delay(0.3)
        let readerState = try await reader.reader?.evaluateJavaScript("""
        ({ text: document.querySelector('code').textContent,
           noExpand: document.querySelector('[data-action=expand]') === null,
           lineNumbers: document.querySelectorAll('.reader-gutter span').length,
           flat: getComputedStyle(document.querySelector('.code-block')).borderRadius === '0px',
           fixed: (() => {
             const toolbar = document.querySelector('.code-toolbar'), body = document.querySelector('.reader-body');
             const top = toolbar.getBoundingClientRect().top;
             body.scrollTop = 100;
             return toolbar.getBoundingClientRect().top === top;
           })(),
           highlighted: document.querySelectorAll('.hljs-keyword').length > 0 })
        """) as? [String: Any]
        XCTAssertEqual(readerState?["text"] as? String, code)
        XCTAssertEqual(readerState?["noExpand"] as? Bool, true)
        XCTAssertEqual(readerState?["lineNumbers"] as? Int, 1)
        XCTAssertEqual(readerState?["flat"] as? Bool, true)
        XCTAssertEqual(readerState?["fixed"] as? Bool, true)
        XCTAssertEqual(readerState?["highlighted"] as? Bool, true)
        reader.close()
    }

    func testMultipleCodeBlocksRetainSelectionAndDefaultWrap() async throws {
        let first = "```js\nconst value = \"" + String(repeating: "long ", count: 80) + "\";\n```"
        let second = "```swift\nlet number = 42\n```"
        let source = first + "\n\n" + second
        render(source, streaming: false)
        let ready = await until { self.state.rendered }
        XCTAssertTrue(ready)
        _ = try await web.evaluateJavaScript("""
        window.firstCode = document.querySelector('.code-block');
        const range = document.createRange();
        range.selectNodeContents(firstCode.querySelector('.hljs-keyword'));
        getSelection().removeAllRanges(); getSelection().addRange(range);
        """)
        render(source + "\n\n新增的消息尾部", streaming: true)
        await delay(0.6)
        let state = try await web.evaluateJavaScript("""
        (() => {
          const blocks = document.querySelectorAll('.code-block');
          return {
            reused: firstCode === blocks[0],
            selected: getSelection().toString(),
            bothWrapped: blocks[0].dataset.wrap === 'true' && blocks[1].dataset.wrap === 'true',
            copyOnly: Array.from(blocks).every(b =>
              Array.from(b.querySelectorAll('.code-actions button')).map(btn => btn.dataset.action).join(',') === 'copy'
            )
          };
        })()
        """) as? [String: Any]
        XCTAssertEqual(state?["reused"] as? Bool, true)
        XCTAssertEqual(state?["selected"] as? String, "const")
        XCTAssertEqual(state?["bothWrapped"] as? Bool, true)
        XCTAssertEqual(state?["copyOnly"] as? Bool, true)
    }

    func testReaderKeepsEmbeddedFencesAndHTMLInert() async throws {
        let code = "```html\n<script>window.injected = true</script>\n```\n中文 👨‍👩‍👧‍👦\n"
        let reader = RemoteCodeReaderController(code: code, language: "html")
        reader.loadViewIfNeeded()
        defer { reader.close() }
        let loaded = await until { reader.reader?.isLoading == false }
        XCTAssertTrue(loaded)
        await delay(0.3)
        let result = try await reader.reader?.evaluateJavaScript("""
        ({ text: document.querySelector('pre code').textContent,
           blocks: document.querySelectorAll('.code-block').length,
           scripts: document.querySelectorAll('pre script').length,
           safe: window.injected !== true })
        """) as? [String: Any]
        XCTAssertEqual(result?["text"] as? String, code)
        XCTAssertEqual(result?["blocks"] as? Int, 1)
        XCTAssertEqual(result?["scripts"] as? Int, 0)
        XCTAssertEqual(result?["safe"] as? Bool, true)
    }

    func testBundledHighlightingStreamingAndSafeFallback() async throws {
        let code = "// 中文注释 👨‍👩‍👧‍👦\nconst html = \"<script>alert(1)</script>\";\nlet n = 42;"
        let source = "```js\n" + code + "\n```"
        render(source, streaming: false)
        let ready = await until { self.state.rendered }
        XCTAssertTrue(ready)
        let result = try await web.evaluateJavaScript("""
        ({ loaded: typeof hljs === 'object',
           highlighted: document.querySelectorAll('pre .hljs-keyword').length > 0,
           text: document.querySelector('pre code').textContent,
           scripts: document.querySelectorAll('pre script').length })
        """) as? [String: Any]
        XCTAssertEqual(result?["loaded"] as? Bool, true)
        XCTAssertEqual(result?["highlighted"] as? Bool, true)
        XCTAssertEqual(result?["text"] as? String, code + "\n")
        XCTAssertEqual(result?["scripts"] as? Int, 0)
        render("```js\nconst value = \"unfinished", streaming: true)
        await delay(0.5)
        let partial = try await web.evaluateJavaScript("document.querySelector('pre code').textContent") as? String
        XCTAssertTrue(partial?.contains("unfinished") == true)
        render("```js\nconst value = \"finished\";\n```\n\n$E=mc^2$", streaming: false)
        await delay(0.5)
        let final = try await web.evaluateJavaScript("[document.querySelectorAll('.hljs-string').length, document.querySelectorAll('.katex').length]") as? [Int]
        XCTAssertEqual(final, [1, 1])
        XCTAssertEqual(web.loads, 1)

        // A missing/failed optional highlighter must not break the rest of Markdown.
        _ = try await web.evaluateJavaScript("window.hljs = undefined")
        render("```js\nconst n = 7;\n```\n\n**粗体** $a+b$", streaming: false)
        await delay(0.5)
        let fallback = try await web.evaluateJavaScript("""
        [document.querySelectorAll('pre span').length,
         document.querySelectorAll('strong').length, document.querySelectorAll('.katex').length]
        """) as? [Int]
        XCTAssertEqual(fallback, [0, 1, 1])
        XCTAssertTrue(state.rendered)
        XCTAssertFalse(state.failed)
    }

    func testTypographyAndSalaryTableAtNarrowAndLargeTextWidths() async throws {
        let source = """
        普通正文，**重点数字 12,116 元**。

        ### **2025 年北京平均工资**

        | 统计标准 | 年平均工资 | 月均 |
        | --- | --- | --- |
        | 全口径城镇单位就业人员（社保缴费基数核定用） | 145,391 元 | 12,116 元 |
        | 城镇非私营单位就业人员 | 232,740 元 | 约 19,395 元 |

        <details><summary>数据口径说明</summary><p>税前工资，包含奖金。</p></details>
        """
        render(source, streaming: false)
        let ready = await until { self.state.rendered }
        XCTAssertTrue(ready)
        let weights = try await web.evaluateJavaScript("""
        ['p', 'p strong', 'h3', 'h3 strong', 'th'].map(selector =>
          getComputedStyle(document.querySelector(selector)).fontWeight)
        """) as? [String]
        XCTAssertEqual(weights, ["400", "600", "600", "600", "600"])
        let disclosure = try await web.evaluateJavaScript("""
        (() => {
          const summary = document.querySelector('summary');
          const style = getComputedStyle(summary);
          const before = getComputedStyle(summary, '::before').transform;
          summary.click();
          return style.fontWeight === '500' && style.listStyleType === 'none'
            && summary.getBoundingClientRect().height >= 44
            && summary.parentElement.open
            && before !== getComputedStyle(summary, '::before').transform;
        })()
        """) as? Bool
        XCTAssertEqual(disclosure, true)

        // Use actual WKWebView layout: a wrapping CSS declaration alone cannot
        // prove that commas, CJK headers and localized units survive narrow widths.
        for (width, fontSize) in [(343, 17), (288, 17), (724, 17), (343, 33)] {
            web.frame.size.width = CGFloat(width)
            _ = try await web.evaluateJavaScript("document.body.style.fontSize = '\(fontSize)px'")
            await delay(0.1)
            let layout = try await web.evaluateJavaScript("""
            (() => {
              const table = document.querySelector('table');
              const scroll = table.parentElement;
              const cell = table.querySelector('td:nth-child(2)');
              const text = cell.firstChild;
              const tops = Array.from({length: '145,391'.length}, (_, i) => {
                const range = document.createRange();
                range.setStart(text, i); range.setEnd(text, i + 1);
                return range.getBoundingClientRect().top;
              });
              const header = table.querySelector('th:nth-child(2)');
              return {
                digitsOnOneLine: new Set(tops).size === 1,
                headerOnOneLine: header.getBoundingClientRect().height < \(fontSize) * 3,
                pageFits: document.documentElement.scrollWidth <= innerWidth,
                scrollFits: scroll.clientWidth <= innerWidth,
                tableCanScroll: scroll.scrollWidth <= scroll.clientWidth || (scroll.scrollLeft = 100) > 0
              };
            })()
            """) as? [String: Bool]
            XCTAssertEqual(layout, ["digitsOnOneLine": true, "headerOnOneLine": true,
                                    "pageFits": true, "scrollFits": true, "tableCanScroll": true],
                           "width=\(width), font=\(fontSize)")
        }
        web.frame.size.width = 343
        _ = try await web.evaluateJavaScript("document.body.style.fontSize = '17px'")
        _ = try await web.evaluateJavaScript("document.querySelector('.table-scroll').scrollLeft = 0")
        // A window is required for WebKit to observe appearance trait changes.
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 343, height: 600))
        window.rootViewController = UIViewController()
        window.rootViewController?.view.addSubview(web)
        window.isHidden = false
        defer { window.isHidden = true; web.removeFromSuperview() }
        for dark in [false, true] {
            window.overrideUserInterfaceStyle = dark ? .dark : .light
            web.overrideUserInterfaceStyle = dark ? .dark : .light
            await delay(0.2)
            let color = try await web.evaluateJavaScript("getComputedStyle(document.body).color") as? String
            XCTAssertEqual(color, dark ? "rgb(230, 231, 235)" : "rgb(48, 50, 58)")
        }
    }

    func testRealMarkdownBurstFinalAndReuse() async throws {
        render("开始", streaming: true)
        // Completion within one throttle window must preserve the live intent.
        let source = "开始 **粗体** [链接](https://example.com)\n\n```swift\nlet x = 1\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n$E=mc^2$"
        render(source, streaming: false)
        let ready = await until { self.state.rendered }
        XCTAssertTrue(ready)
        XCTAssertTrue(coordinator.animate)
        await delay(0.5)
        let counts = try await web.evaluateJavaScript("[document.querySelectorAll('strong').length, document.querySelectorAll('table').length, document.querySelectorAll('.katex').length]") as? [Int]
        XCTAssertEqual(counts, [1, 1, 1])
        render(source + "\n\n最终尾部", streaming: false)
        await delay(0.5)
        let text = try await web.evaluateJavaScript("document.getElementById('content').textContent") as? String
        XCTAssertTrue(text?.contains("最终尾部") == true)
        XCTAssertEqual(web.loads, 1)
        XCTAssertFalse(state.failed)
    }

    func testSilentRendererStillTimesOutDuringContinuousUpdates() async {
        web.silent = true
        render("初始", streaming: true)
        for index in 0..<30 {
            await delay(0.1)
            render("初始" + String(repeating: "新", count: index + 1), streaming: true)
        }
        render("完成", streaming: false)
        let failed = await until({ self.state.failed }, seconds: 3)
        XCTAssertTrue(failed, "Updates must not erase the readiness deadline")
        XCTAssertFalse(state.rendered)
        XCTAssertFalse(coordinator.documentLoading)
        XCTAssertEqual(web.loads, 1)
    }

    func testCancelBeforeThrottleDoesNotLoad() async {
        render("不应加载", streaming: true)
        coordinator.cancel()
        await delay(0.3)
        XCTAssertEqual(web.loads, 0)
        XCTAssertNil(coordinator.pendingRender)
        XCTAssertNil(coordinator.readinessToken)
    }

    func testStaleNavigationFailureCannotInvalidateReplacement() async throws {
        render("第一份", streaming: false)
        let ready = await until { self.state.rendered }
        XCTAssertTrue(ready)
        let oldNavigation = coordinator.activeNavigation
        coordinator.documentLoaded = false
        render("第二份", streaming: false)
        await delay(0.5)
        coordinator.webView(web, didFail: oldNavigation, withError: NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled))
        XCTAssertTrue(state.rendered)
        XCTAssertFalse(state.failed)
        let text = try await web.evaluateJavaScript("document.getElementById('content').textContent") as? String
        XCTAssertTrue(text?.contains("第二份") == true)
    }

    func testSmoothInitialRevealAnimatesFinalizedLiveReplyOnceAndTracksCompletion() async throws {
        RemoteMarkdownRevealTracker.reset()
        let revealID = "live:test:msg1"
        let source = String(repeating: "平滑流式输出测试。", count: 12)
        coordinator.render(
            source, tone: .primary, isStreaming: false, reduceMotion: false,
            prefersSmoothReveal: true, revealID: revealID, in: web
        )
        let ready = await until { self.state.rendered }
        XCTAssertTrue(ready)
        XCTAssertTrue(coordinator.animate, "A newly arrived live finalized reply should smoothly reveal")
        let settled = await until({ RemoteMarkdownRevealTracker.hasCompleted(revealID) }, seconds: 4)
        XCTAssertTrue(settled, "Completed smooth reveal should be recorded to prevent replay on cell reuse")
        let fullText = try await web.evaluateJavaScript("document.getElementById('content').textContent") as? String
        XCTAssertEqual(fullText?.trimmingCharacters(in: .whitespacesAndNewlines), source)

        // Simulating SwiftUI List cell recreation with the same revealID must render immediately without replay.
        let secondState = State()
        let secondCoordinator = RemoteMarkdownWebView.Coordinator(
            renderedHeight: Binding(get: { secondState.height }, set: { secondState.height = $0 }),
            isRendered: Binding(get: { secondState.rendered }, set: { secondState.rendered = $0 }),
            renderFailed: Binding(get: { secondState.failed }, set: { secondState.failed = $0 }))
        let config = WKWebViewConfiguration()
        config.userContentController.add(secondCoordinator, name: "remoteMarkdownHeight")
        config.userContentController.add(secondCoordinator, name: "remoteMarkdownCode")
        let secondWeb = RecordingWebView(frame: CGRect(x: 0, y: 0, width: 375, height: 600), configuration: config)
        secondWeb.navigationDelegate = secondCoordinator
        secondCoordinator.attach(secondWeb)
        defer {
            secondCoordinator.cancel()
            secondWeb.navigationDelegate = nil
            secondWeb.configuration.userContentController.removeScriptMessageHandler(forName: "remoteMarkdownHeight")
            secondWeb.configuration.userContentController.removeScriptMessageHandler(forName: "remoteMarkdownCode")
            secondWeb.stopLoading()
        }
        secondCoordinator.render(
            source, tone: .primary, isStreaming: false, reduceMotion: false,
            prefersSmoothReveal: true, revealID: revealID, in: secondWeb
        )
        let secondReady = await until { secondState.rendered }
        XCTAssertTrue(secondReady)
        XCTAssertFalse(secondCoordinator.animate, "Already-settled live reply must not replay animation on reuse")
    }

    func testIncrementalContinuationToleratesMinorTrailingEditsButRejectsReplacements() {
        XCTAssertTrue(RemoteMarkdownRevealTracker.isIncrementalContinuation(previous: "你好世界 ", next: "你好世界\n\n继续补充"))
        XCTAssertTrue(RemoteMarkdownRevealTracker.isIncrementalContinuation(previous: "**粗体*", next: "**粗体** 补充"))
        XCTAssertFalse(RemoteMarkdownRevealTracker.isIncrementalContinuation(previous: "原本完全不同的很长一段内容", next: "权威修正"))
    }
}
