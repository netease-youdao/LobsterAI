package com.youdao.lobsterai

import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Test

class RemoteSessionTimeFormatterTest {
    @Test fun usesLocalYearAndStableFormat() {
        val cases = listOf(
            listOf("2026-01-02T01:04:00Z", "2026-10-23T00:00:00Z", "Asia/Shanghai", "01/02 09:04"),
            listOf("2025-10-19T07:19:00Z", "2026-10-23T00:00:00Z", "Asia/Shanghai", "2025/10/19 15:19"),
            listOf("2027-01-02T01:04:00Z", "2026-10-23T00:00:00Z", "Asia/Shanghai", "2027/01/02 09:04"),
            listOf("2025-12-31T16:30:00Z", "2026-01-01T01:00:00Z", "Asia/Shanghai", "01/01 00:30"),
            listOf("2025-12-31T15:59:00Z", "2025-12-31T16:01:00Z", "Asia/Shanghai", "2025/12/31 23:59"),
            listOf("2026-01-01T00:30:00Z", "2026-01-01T07:00:00Z", "America/Los_Angeles", "12/31 16:30"),
            listOf("2024-02-29T12:00:00Z", "2026-10-23T00:00:00Z", "UTC", "2024/02/29 12:00")
        )
        for ((date, now, zone, expected) in cases) {
            assertEquals(expected, RemoteSessionTimeFormatter.format(
                Instant.parse(date), Instant.parse(now), ZoneId.of(zone)))
        }
    }
}
