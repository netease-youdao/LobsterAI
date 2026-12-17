package com.youdao.lobsterai

/** SMS destinations in the same order as the web sign-in form. */
internal enum class LoginPhoneRegion(
    val prefix: String,
    val label: String,
    private val lengths: IntRange,
    private val leadingDigit: Char? = null,
) {
    MAINLAND("86", "中国大陆", 11..11, '1'),
    TAIWAN("886", "中国台湾", 9..9, '9'),
    HONG_KONG("852", "中国香港", 8..8),
    MACAO("853", "中国澳门", 8..8),
    MALAYSIA("60", "马来西亚", 9..10, '1'),
    SINGAPORE("65", "新加坡", 8..8);

    private fun nationalNumber(input: String): String =
        if (this == TAIWAN || this == MALAYSIA) input.removePrefix("0") else input

    // Reject an overlong paste as a whole. After switching regions allow deletion
    // even when the remaining digits still exceed the new limit.
    fun editedNumber(previous: String, input: String): String? {
        if (this == MAINLAND && (' ' in input || '-' in input)) {
            val digits = input.filterNot { it == ' ' || it == '-' }
            return loginNumber(digits)
        }
        if (input.any { it !in '0'..'9' }) return null
        return input.takeIf { it.length < previous.length || nationalNumber(it).length <= lengths.last }
    }

    fun loginNumber(input: String): String? {
        val number = nationalNumber(input)
        if (number.length !in lengths || number.any { it !in '0'..'9' } || number.first() == '0') return null
        if (leadingDigit != null && number.first() != leadingDigit) return null
        return if (this == MAINLAND) number else "$prefix-$number"
    }

    companion object {
        fun fromPrefix(prefix: String?) = entries.firstOrNull { it.prefix == prefix } ?: MAINLAND

        fun displayNumber(number: String): String = when {
            '-' in number -> "+" + number.replace('-', ' ')
            number.length == 11 -> "${number.take(3)} ${number.substring(3, 7)} ${number.takeLast(4)}"
            else -> number
        }
    }
}

/** One deadline per canonical destination, including when users switch back. */
internal class LoginCodeCooldowns(private val clock: () -> Long) {
    private val deadlines = mutableMapOf<String, Long>()

    fun record(number: String, deadline: Long = clock() + 60_000) {
        deadlines[number] = deadline
    }

    fun remaining(number: String?): Long {
        val now = clock()
        deadlines.values.removeAll { it <= now }
        return deadlines[number]?.minus(now) ?: 0L
    }

    fun active(): Map<String, Long> = deadlines.filterValues { it > clock() }
}
