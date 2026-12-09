package com.youdao.lobsterai

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal object RemoteSessionTimeFormatter {
    fun format(date: Instant, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): String {
        val localDate = date.atZone(zone)
        val pattern = if (localDate.year == now.atZone(zone).year) "MM/dd HH:mm" else "yyyy/MM/dd HH:mm"
        return DateTimeFormatter.ofPattern(pattern, Locale.ROOT).format(localDate)
    }
}
