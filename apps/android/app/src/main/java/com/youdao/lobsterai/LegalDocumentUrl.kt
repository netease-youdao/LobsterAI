package com.youdao.lobsterai

import java.net.URI

internal object LegalDocumentUrl {
    fun isAllowed(raw: String): Boolean = runCatching {
        val uri = URI(raw.trim())
        uri.scheme.equals("https", ignoreCase = true) && !uri.host.isNullOrBlank() && uri.userInfo == null
    }.getOrDefault(false)
}
