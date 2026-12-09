package com.youdao.lobsterai

/** One bounded emoji sequence, never arbitrary text, markup or a remote resource. */
internal object AgentAvatarEmoji {
    private const val BASE = "[\\x{1F000}-\\x{1FAFF}\\x{2190}-\\x{23FF}\\x{2600}-\\x{27BF}\\x{2B00}-\\x{2BFF}\\x{00A9}\\x{00AE}\\x{3030}\\x{303D}\\x{3297}\\x{3299}]"
    private const val UNIT = "$BASE[\\x{FE0E}\\x{FE0F}]?[\\x{1F3FB}-\\x{1F3FF}]?"
    private val pattern = Regex("(?:[0-9#*]\\x{FE0F}?\\x{20E3}|[\\x{1F1E6}-\\x{1F1FF}]{2}|$UNIT(?:\\x{200D}$UNIT)*(?:[\\x{E0020}-\\x{E007E}]+\\x{E007F})?)")
    fun resolve(icon: String?): String? = icon?.trim()?.takeIf {
        it.toByteArray(Charsets.UTF_8).size <= 128 && pattern.matches(it)
    }
}
