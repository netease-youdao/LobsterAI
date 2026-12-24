package com.youdao.lobsterai

import org.commonmark.parser.Parser
import org.commonmark.renderer.html.HtmlRenderer
import org.commonmark.ext.gfm.tables.TablesExtension
import org.json.JSONObject
import org.json.JSONArray
import java.text.DateFormat
import java.util.Date
import java.util.UUID

/** Isolated HTML export. Untrusted Markdown never gains script or file access. */
internal object ConversationShareDocument {
    fun escape(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")
    private val mathAndCode = Regex("""(?s)(```.*?(?:```|\z)|~~~.*?(?:~~~|\z)|(`+)[^`]*?\2)|\$\$(.+?)\$\$|\\\[(.+?)\\\]|\\\((.+?)\\\)|(?<!\\)\$(?!\$|\s)([^$\n]*?\S)(?<!\\)\$""")
    fun markdown(source: String): String {
        val extensions = listOf(TablesExtension.create())
        val parser = Parser.builder().extensions(extensions).build()
        val renderer = HtmlRenderer.builder().extensions(extensions).escapeHtml(true).build()
        fun leaf(value: String): String {
            val formulas = mutableListOf<Pair<String, Boolean>>()
            val prefix = "LOBSTERMATH" + UUID.randomUUID().toString().replace("-", "")
            val protected = mathAndCode.replace(value) { match ->
                if (match.groups[1] != null) match.value else {
                    val latex = (3..6).firstNotNullOf { match.groups[it]?.value }
                    val display = match.groups[3] != null || match.groups[4] != null
                    "${prefix}TOKEN${formulas.size}END".also { formulas += latex to display }
                }
            }
            val node = RemoteMarkdownQuotedStrong.parse(protected, parser::parse)
            node.accept(object : org.commonmark.node.AbstractVisitor() {
                override fun visit(link: org.commonmark.node.Link) { link.destination = "#"; visitChildren(link) }
            })
            var body = renderer.render(node)
            formulas.forEachIndexed { index, (latex, display) ->
                body = body.replace("${prefix}TOKEN${index}END", "<span class=\"math-source ${if (display) "math-display" else "math-inline"}\" data-display=\"$display\">${escape(latex)}</span>")
            }
            return body
        }
        fun parts(values: List<RemoteMarkdownDisclosures.Part>): String = values.joinToString("\n") {
            when (it) {
                is RemoteMarkdownDisclosures.Part.Markdown -> leaf(it.source)
                is RemoteMarkdownDisclosures.Part.Disclosure -> "<details open><summary>${escape(it.title)}</summary>${parts(it.body)}</details>"
            }
        }
        return parts(RemoteMarkdownDisclosures.parse(source))
    }
    private fun content(message: ConversationShareMessage): String = message.blocks.joinToString("\n") { block ->
        val value = when {
            block.image != null -> "<img class=\"attachment\" src=\"${escape(block.image)}\">"
            block.fileName != null -> "<div class=\"file\">${escape(block.fileName)}</div>"
            block.markdown -> markdown(block.text)
            else -> "<div class=\"plain\">${escape(block.text)}</div>"
        }
        "<div data-share-block=\"${escape(block.id)}\">$value</div>"
    }
    fun html(title: String, messages: List<ConversationShareMessage>, job: String,
             selection: List<ConversationShareRow>? = null, selected: Set<String> = emptySet(), dark: Boolean = false,
             fontScale: Float = 1f, date: Date = Date()): String {
        val selecting = selection != null
        val config = JSONObject().put("jobID", job).put("blocks", JSONArray(messages.flatMap { it.blocks.map { block -> block.id } }))
        val rows = messages.mapIndexed { index, message ->
            val type = if (message.isUser) "question" else "answer"
            if (!selecting) "<section class=\"$type\">${content(message)}</section>"
            else {
                val enabled = selection!![index].eligible
                """<section class="selection-row" role="checkbox" tabindex="0" aria-checked="${message.id in selected}" aria-disabled="${!enabled}" data-id="${escape(message.id)}">
                <span class="check" aria-hidden="true"></span><div class="message $type">${content(message)}</div></section>"""
            }
        }.joinToString("\n")
        val header = if (selecting) "" else """<header><div class="brand"><img class="logo" src="brand.png">LobsterAI有道龙虾</div><h1>${escape(title)}</h1><div class="date">${escape(DateFormat.getDateInstance(DateFormat.LONG).format(date))} · ${shareText("对话分享", "Conversation")}</div></header>"""
        val footer = if (selecting) "" else """<footer><span>${shareText("内容由 AI 生成，仅供参考", "AI-generated content. For reference only.")}</span><img class="website-qr" src="share-website-qr.png" alt="LobsterAI"></footer>"""
        return """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=${if (selecting) "device-width" else "540"},initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:">
        <link rel="stylesheet" href="katex.min.css"><link rel="stylesheet" href="conversation-share.css">
        ${if (selecting) """<link rel="stylesheet" href="conversation-selection.css"><style>:root{--body-size:${17 * fontScale}px;--surface:${if (dark) "#0b0c10" else "#ffffff"};--text:${if (dark) "#e6e7eb" else "#30323a"};--question:${if (dark) "#30313b" else "#eeeef4"};--accent:${if (dark) "#b3b5ff" else "#4547d6"};--formula-surface:${if (dark) "#292a30" else "#ffffff"};--check-outline:${if (dark) "#a4a8b6" else "#777b88"};--check-mark:${if (dark) "#1c1c1e" else "white"};}</style>""" else ""}
        </head><body><main id="capture">$header$rows$footer</main>
        <script>window.shareConfiguration=${config.toString().replace("<", "\\u003c")};${if (selecting) "shareConfiguration.viewportWidth=window.innerWidth;" else ""}</script>
        <script src="katex.min.js"></script><script src="math-layout.js"></script><script src="conversation-share.js"></script>${if (selecting) "<script src=\"conversation-selection.js\"></script>" else ""}</body></html>"""
    }
}

internal fun shareText(zh: String, en: String) = if (L10n.languageTag == AppLanguage.ENGLISH.languageTag) en else zh
