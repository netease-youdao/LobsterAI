import XCTest

final class RemoteMathPlaceholderProcessorTests: XCTestCase {
    // The unit test target has no Down dependency. Use Foundation's CommonMark
    // parser to check the exact range of each strongly emphasized run.
    private func renderStrong(_ source: String) throws -> String {
        try RemoteMarkdownQuotedStrong.render(source) { markdown in
            let text = try AttributedString(markdown: markdown, options: .init(interpretedSyntax: .inlineOnly))
            return text.runs.map { run in
                let value = String(text[run.range].characters)
                return run.inlinePresentationIntent?.contains(.stronglyEmphasized) == true
                    ? "<strong>\(value)</strong>" : value
            }.joined()
        }
    }

    func testQuotedStrongBetweenChineseCharacters() throws {
        XCTAssertEqual(
            try renderStrong("属于**“赛博朋克程序员猫”**风格"),
            "属于<strong>“赛博朋克程序员猫”</strong>风格"
        )
        XCTAssertEqual(
            try renderStrong("**「猫」**和**『狗』**都叫**‘小白’**。"),
            "<strong>「猫」</strong>和<strong>『狗』</strong>都叫<strong>‘小白’</strong>。"
        )
    }

    func testQuotedStrongRespectsCodeEscapesAndStreamingFragments() throws {
        XCTAssertEqual(try renderStrong("`属于**“猫”**风格`"), "属于**“猫”**风格")
        XCTAssertEqual(try renderStrong(#"属于\*\*“猫”\*\*风格"#), "属于**“猫”**风格")
        XCTAssertEqual(try renderStrong("属于**“猫”"), "属于**“猫”")
        XCTAssertEqual(try renderStrong("如**“猫”*"), "如**“猫”*")
        XCTAssertEqual(try renderStrong("前**“猫”**粗体**"), "前**“猫”<strong>粗体</strong>")
        XCTAssertEqual(try renderStrong("如**“未完，后面**粗体**"), "如**“未完，后面<strong>粗体</strong>")
        XCTAssertEqual(try renderStrong("前**“测试**加粗**结束”**后"), "前**“测试<strong>加粗</strong>结束”**后")
        XCTAssertEqual(try renderStrong("**普通**“猫”**加粗**"), "<strong>普通</strong>“猫”<strong>加粗</strong>")
    }

    func testRemoteFileStatusBeforeAndAfterPublication() {
        typealias Status = RemoteMarkdownArtifactLinkContext.Availability
        XCTAssertEqual(Status.remoteFile("desktop_only", reason: nil), .notSynced)
        XCTAssertEqual(Status.remoteFile("desktop_only", reason: ""), .notSynced)
        XCTAssertEqual(Status.remoteFile("desktop_only", reason: "upload_pending"), .syncing)
        XCTAssertEqual(Status.remoteFile("desktop_only", reason: "UPLOAD_PENDING"), .syncing)
        XCTAssertEqual(Status.remoteFile("desktop_only", reason: "SYNC_PENDING"), .syncing)
        for phase in ["pending", "uploading", "validating", "UPLOADING"] {
            XCTAssertEqual(Status.remoteFile("desktop_only", reason: nil, syncState: phase), .syncing)
            XCTAssertEqual(Status.remoteFile("desktop_only", reason: "", syncState: phase), .syncing)
        }
        XCTAssertEqual(Status.remoteFile("desktop_only", reason: "FILE_TYPE_NOT_ALLOWED"), .desktopOnly)
        XCTAssertEqual(Status.remoteFile("missing", reason: nil), .unavailable)
        XCTAssertEqual(Status.remoteFile("ready", reason: nil, syncState: "pending"), .ready)
    }

    func testProtectsInlineAndDisplayMathWithoutChangingCode() {
        let source = #"""
        Inline $E=mc^2$ and \(a+b\).

        $$\frac{1}{2}$$

        `$not_math$`
        ```text
        \[not_math\]
        ```
        """#

        let result = RemoteMathPlaceholderProcessor.protect(source)

        XCTAssertEqual(result.formulas.count, 3)
        XCTAssertEqual(result.formulas.filter(\.isDisplay).count, 1)
        XCTAssertTrue(result.formulas.contains(.init(latex: "E=mc^2", isDisplay: false)))
        XCTAssertTrue(result.formulas.contains(.init(latex: #"\frac{1}{2}"#, isDisplay: true)))
        XCTAssertTrue(result.markdown.contains("`$not_math$`"))
        XCTAssertTrue(result.markdown.contains(#"\[not_math\]"#))
    }

    func testDoesNotTreatCurrencyAsMath() {
        let result = RemoteMathPlaceholderProcessor.protect("The price changed from $40 to $50.")

        XCTAssertTrue(result.formulas.isEmpty)
        XCTAssertEqual(result.markdown, "The price changed from $40 to $50.")
    }

    func testExtractsGitHubTableWithAlignmentAndRows() {
        let source = """
        总览

        | 维度 | Notion | Obsidian |
        |:---|:---:|---:|
        | 平台 | **Web** | `iOS` |
        | 同步 | 云同步 | 本地文件 |

        结论
        """

        let result = RemoteMarkdownTableProcessor.extract(from: source)

        XCTAssertEqual(result.tables.count, 1)
        XCTAssertEqual(result.tables[0].headers, ["维度", "Notion", "Obsidian"])
        XCTAssertEqual(result.tables[0].alignments, [.leading, .center, .trailing])
        XCTAssertEqual(result.tables[0].rows.count, 2)
        XCTAssertTrue(result.markdown.contains(RemoteMarkdownTableProcessor.token(0)))
        XCTAssertFalse(result.markdown.contains("|:---|"))
        XCTAssertTrue(result.markdown.contains("总览"))
        XCTAssertTrue(result.markdown.contains("结论"))
    }

    func testTableParserIgnoresCodeFencesAndKeepsEscapedOrCodePipesInCells() {
        let source = #"""
        ```markdown
        | fake | table |
        | --- | --- |
        ```

        | A | B |
        | --- | --- |
        | a \| b | `x|y` |
        """#

        let result = RemoteMarkdownTableProcessor.extract(from: source)

        XCTAssertEqual(result.tables.count, 1)
        XCTAssertEqual(result.tables[0].rows, [[#"a \| b"#, "`x|y`"]])
        XCTAssertTrue(result.markdown.contains("| fake | table |"))
    }

    func testDoesNotTreatOrdinaryPipeTextAsTable() {
        let source = "A | B\nThis is not a separator"
        let result = RemoteMarkdownTableProcessor.extract(from: source)

        XCTAssertTrue(result.tables.isEmpty)
        XCTAssertEqual(result.markdown, source)
    }

    func testDisclosurePreservesStructureAndStripsAttributes() {
        let source = "<details open onclick=bad><summary style='color:red'>标题</summary>\n\n正文\n</details>"
        let result = RemoteMarkdownDisclosureProcessor.protect(source)
        XCTAssertEqual(result.replacements.map(\.html).reversed(), ["<details open>", "<summary>", "</summary>", "</details>"])
        XCTAssertTrue(result.markdown.contains("标题"))
        XCTAssertTrue(result.markdown.contains("正文"))
        XCTAssertFalse(result.markdown.contains("onclick"))
        for replacement in result.replacements {
            XCTAssertEqual(result.restore(in: "<p>\(replacement.token)</p>"), replacement.html)
        }
    }

    func testDisclosureIgnoresCodeAndUnfinishedFences() {
        for source in [
            "```html\n<details><summary>code</summary></details>\n```",
            "~~~~html\n<details>\n~~~~",
            "```html\n<details>",
            "`<details>`", "``<summary>`code`</summary>``",
            "    <details>"
        ] {
            let result = RemoteMarkdownDisclosureProcessor.protect(source)
            XCTAssertEqual(result.markdown, source)
            XCTAssertTrue(result.replacements.isEmpty)
        }
    }

    func testDisclosureDoesNotChangeOtherHTMLOrCodeContainers() {
        for source in [
            "<details-panel>custom</details-panel>",
            "<!-- <details><summary>comment</summary></details> -->",
            "> ```html\n> <details><summary>code</summary></details>\n> ```",
            "- ```html\n  <details><summary>code</summary></details>\n  ```"
        ] {
            let result = RemoteMarkdownDisclosureProcessor.protect(source)
            XCTAssertEqual(result.markdown, source)
            XCTAssertTrue(result.replacements.isEmpty)
        }
    }

    func testDisclosureAfterLongerClosingFenceAndQuotedAngleBracket() {
        let source = "```html\n<details>example</details>\n````\n<details title=\"a > b\"><summary>Real</summary>body</details>"
        let result = RemoteMarkdownDisclosureProcessor.protect(source)
        XCTAssertEqual(result.replacements.count, 4)
        XCTAssertTrue(result.markdown.contains("<details>example</details>"))
        XCTAssertFalse(result.markdown.contains("b\">"))
    }

    func testOrdinaryMarkdownIsUnchanged() {
        let source = "# Title\n\n**bold** [link](https://example.com)\n\n- item\n\n> quote\n\n`code`\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n$E=mc^2$"
        XCTAssertEqual(RemoteMarkdownDisclosureProcessor.protect(source).markdown, source)
    }

    func testNestedDisclosuresAndQuotedOpenText() {
        let result = RemoteMarkdownDisclosureProcessor.protect(
            "<details title='open'><summary>外层</summary>\n<details open=\"false\"><summary>内层</summary>内容</details></details>"
        )
        XCTAssertEqual(result.replacements.map(\.html).reversed(), [
            "<details>", "<summary>", "</summary>", "<details open>",
            "<summary>", "</summary>", "</details>", "</details>"
        ])
    }

    func testGenerationInjectionReplacesOnlyFinalTemplateMarker() {
        let marker = "LOBSTERMARKDOWNGENERATION"
        let document = "<p>\(marker)</p><script>var generation='\(marker)'</script>"

        let injected = RemoteDocumentGenerationInjector.inject(
            generation: "generation-1", marker: marker, into: document
        )

        XCTAssertEqual(
            injected,
            "<p>\(marker)</p><script>var generation='generation-1'</script>"
        )
        XCTAssertNil(RemoteDocumentGenerationInjector.inject(
            generation: "generation-1", marker: marker, into: "<p>no marker</p>"
        ))
    }

    func testMarkdownLinkProcessorBindsMatchedArtifactsAndDowngradesLocalLinks() {
        let context = RemoteMarkdownArtifactLinkContext(entries: [
            .init(id: "art-xlsx", fileName: "采购清单示例.xlsx", availability: .ready, canOpen: true),
            .init(id: "art-desk", fileName: "local-only.pptx", availability: .desktopOnly, canOpen: false),
            .init(id: "art-sync", fileName: "syncing.pdf", availability: .syncing, canOpen: false),
        ])
        let source = """
        已生成 [采购清单示例.xlsx](file:///Users/demo/采购清单示例.xlsx)，另有 [演示文稿](file:///Users/demo/local-only.pptx)、[同步中报告](file:///Users/demo/syncing.pdf) 以及未同步文件 [notes.txt](./tmp/notes.txt) 和 Windows 路径 [数据表](C:\\work\\data.csv)。
        """

        let result = RemoteMarkdownLinkProcessor.protect(source, context: context)
        let restored = result.restore(in: result.markdown)

        XCTAssertTrue(restored.contains(#"class="md-artifact-chip" data-artifact-id="art-xlsx""#))
        XCTAssertTrue(restored.contains(#"class="md-local-path-chip" data-reason="desktop_only""#))
        XCTAssertTrue(restored.contains(#"class="md-local-path-chip" data-reason="syncing""#))
        XCTAssertTrue(restored.contains(#"<span class="md-local-path-ref">notes.txt</span>"#))
        XCTAssertTrue(restored.contains(#"<span class="md-local-path-ref">数据表</span>"#))
        XCTAssertFalse(restored.contains("file:///"))
        XCTAssertFalse(restored.contains("./tmp/notes.txt"))
    }

    func testMarkdownLinkProcessorHandlesLocalServiceKitAndUnsafeSchemes() {
        let source = """
        预览地址 [本地服务](http://localhost:3000/app) 和 [局域网](https://my-mac.local:8080)，内部协议 [快捷动作](kit://open/settings)，锚点 [跳过](#artifact-42) [章节](#overview)，非法协议 [点我](javascript:alert(1)) 以及空目标 [空链接]()。
        """

        let result = RemoteMarkdownLinkProcessor.protect(source)
        let restored = result.restore(in: result.markdown)

        XCTAssertTrue(restored.contains(#"class="md-local-service-chip" data-local-url="http://localhost:3000/app""#))
        XCTAssertTrue(restored.contains(#"class="md-local-service-chip" data-local-url="https://my-mac.local:8080""#))
        XCTAssertTrue(restored.contains(#"<span class="md-internal-pill">快捷动作</span>"#))
        XCTAssertFalse(restored.contains("跳过"))
        XCTAssertFalse(restored.contains("#artifact-42"))
        XCTAssertTrue(restored.contains("章节"))
        XCTAssertFalse(restored.contains("#overview"))
        XCTAssertTrue(restored.contains("点我"))
        XCTAssertFalse(restored.contains("javascript:"))
        XCTAssertTrue(restored.contains("空链接"))
        XCTAssertFalse(restored.contains("]("))
    }

    func testMarkdownLinkProcessorSuppressesStandaloneMatchedArtifactLinesOnlyWhenProseExists() {
        let context = RemoteMarkdownArtifactLinkContext(entries: [
            .init(id: "art-1", fileName: "report.xlsx", availability: .ready, canOpen: true),
            .init(id: "art-2", fileName: "chart.png", availability: .ready, canOpen: true),
        ])

        let withProse = """
        已为你整理好采购清单。

        [report.xlsx](file:///Users/demo/report.xlsx)

        MEDIA:/Users/demo/chart.png
        """
        let stripped = RemoteMarkdownLinkProcessor.protect(withProse, context: context)
        let strippedRestored = stripped.restore(in: stripped.markdown)
        XCTAssertEqual(strippedRestored, "已为你整理好采购清单。")

        let onlyLink = "[report.xlsx](file:///Users/demo/report.xlsx)"
        let preserved = RemoteMarkdownLinkProcessor.protect(onlyLink, context: context)
        let preservedRestored = preserved.restore(in: preserved.markdown)
        XCTAssertTrue(preservedRestored.contains(#"class="md-artifact-chip" data-artifact-id="art-1""#))
    }

    func testMarkdownLinkProcessorPreservesExternalLinksCodeAndImages() {
        let source = #"""
        访问 [官网](https://example.com/docs)、[邮件](mailto:hi@example.com)、[电话](tel:+8610086) 和图片 ![预览](file:///tmp/img.png)。

        行内代码 `[report.xlsx](file:///tmp/report.xlsx)` 不应被改写。

        ```markdown
        [report.xlsx](file:///tmp/report.xlsx)
        ```
        """#

        let result = RemoteMarkdownLinkProcessor.protect(source)
        let restored = result.restore(in: result.markdown)

        XCTAssertTrue(restored.contains("[官网](https://example.com/docs)"))
        XCTAssertTrue(restored.contains("[邮件](mailto:hi@example.com)"))
        XCTAssertTrue(restored.contains("[电话](tel:+8610086)"))
        XCTAssertTrue(restored.contains("![预览](file:///tmp/img.png)"))
        XCTAssertTrue(restored.contains("`[report.xlsx](file:///tmp/report.xlsx)`"))
        XCTAssertTrue(restored.contains("```markdown\n[report.xlsx](file:///tmp/report.xlsx)\n```"))
        XCTAssertTrue(result.replacements.isEmpty)
    }

    func testMarkdownLinkProcessorHandlesBalancedParensAngleBracketsAndAutolinks() {
        let context = RemoteMarkdownArtifactLinkContext(entries: [
            .init(id: "art-parens", fileName: "report (final).xlsx", availability: .ready, canOpen: true),
            .init(id: "art-space", fileName: "my file.pdf", availability: .ready, canOpen: true),
        ])
        let source = """
        下载 [report (final).xlsx](file:///tmp/report%20(final).xlsx "Final Copy")、[**PDF**](<file:///tmp/my file.pdf>) 以及 <file:///tmp/auto.csv> 和 <http://127.0.0.1:5173>。
        """

        let result = RemoteMarkdownLinkProcessor.protect(source, context: context)
        let restored = result.restore(in: result.markdown)

        XCTAssertTrue(restored.contains(#"data-artifact-id="art-parens""#))
        XCTAssertTrue(restored.contains(#"data-artifact-id="art-space""#))
        XCTAssertTrue(restored.contains(#"<span class="md-chip-label">PDF</span>"#))
        XCTAssertTrue(restored.contains(#"<span class="md-local-path-ref">auto.csv</span>"#))
        XCTAssertTrue(restored.contains(#"class="md-local-service-chip" data-local-url="http://127.0.0.1:5173""#))
    }
}
