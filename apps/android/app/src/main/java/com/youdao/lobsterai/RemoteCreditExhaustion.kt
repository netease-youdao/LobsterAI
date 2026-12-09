package com.youdao.lobsterai

/** Only route our plan exhaustion to our checkout; preserve other providers' errors. */
internal object RemoteCreditExhaustion {
    fun matches(text: String): Boolean {
        val lines = text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
        val source = lines.firstOrNull { it.startsWith("modelSource:") }?.substringAfter(":")?.trim()
        if (source != null) {
            if (source != "lobsterai-plan") return false
        } else if (!text.contains("(https://lobsterai.youdao.com/portal#/pricing)")) return false
        val messages = lines.take(1) + lines.filter { it.startsWith("rawErrorPreview:") }
        val phrases = listOf("积分额度已用完", "免费额度已用完", "积分已用完", "积分已用尽",
            "credits exhausted", "credits have been exhausted", "credits have been used up", "credit quota exhausted")
        return messages.any { message -> phrases.any { message.contains(it, ignoreCase = true) } }
    }
}
