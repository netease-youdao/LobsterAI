package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class DeviceOaidTest {
    @Test fun routesByDeviceIncludingPreSplitHonorAndIqoo() {
        assertEquals(OaidSource.HUAWEI, OaidSource.select("HUAWEI", "HONOR"))
        assertEquals(OaidSource.HUAWEI, OaidSource.select("Huawei", "Huawei"))
        assertEquals(OaidSource.HONOR, OaidSource.select("HONOR", "Honor"))
        assertEquals(OaidSource.HONOR, OaidSource.select("", "honor"))
        assertEquals(OaidSource.IQOO, OaidSource.select("vivo", "iQOO"))
        assertEquals(OaidSource.IQOO, OaidSource.select("IQOO", "vivo"))
    }

    @Test fun existingDevicesStayWithUmeng() {
        for ((maker, brand) in listOf("Xiaomi" to "Redmi", "Xiaomi" to "POCO", "Xiaomi" to "Xiaomi",
                "OPPO" to "OPPO", "OPPO" to "OnePlus", "realme" to "realme", "vivo" to "vivo", "" to "")) {
            assertEquals(OaidSource.UMENG, OaidSource.select(maker, brand))
        }
    }

    @Test fun limitFlagOverridesAValidIdAndInvalidResultsAreDropped() {
        val id = "b25d9356-d568-4f5a-b579-2cc3c3e30976"
        assertEquals(id, allowedOaid(" $id ", false))
        assertNull(allowedOaid(id, true))
        for (bad in listOf(null, "", "  ", "00000000-0000-0000-0000-000000000000", "null", "unknown",
                "__OAID__", "a\nb", "x".repeat(129))) assertNull(allowedOaid(bad, false))
    }

    @Test fun directVendorCacheReadsOnlyUmidAndDoesNotPollForOaid() {
        val work = ArrayDeque<() -> Unit>()
        var now = 0L
        val cache = BusinessIdentifierCache({ now }, work::addLast)
        fun lookup() = cache.lookup({ true }, { "umid" }, readOaid = null)
        assertEquals(BusinessIdentifiers(), lookup())
        work.removeFirst().invoke()
        now += 61_000
        assertEquals(BusinessIdentifiers(umid = "umid"), lookup())
        assertTrue(work.isEmpty())
    }
}
