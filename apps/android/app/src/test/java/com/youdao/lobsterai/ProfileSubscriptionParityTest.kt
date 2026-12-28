package com.youdao.lobsterai

import java.math.BigDecimal
import org.junit.Assert.*
import org.junit.Test

class ProfileSubscriptionParityTest {
    private val user = LoginUser("user-1", "owner-1", null, "User")
    private val credentials = ProfileCredentials("session", "login")

    @Test fun subscriptionFailurePreservesSummaryAndDoesNotInventTrial() {
        val provider = ProfileContentProvider(ProfileSummaryApi { _, _ -> ProfileSummary(null, BigDecimal("5500")) },
            ProfileTokenProvider { _, _, _ -> "token" }, ProfileSubscriptionApi { throw ProfileHttpException(500, "failed") })
        val content = provider.fetch(user, credentials)
        assertEquals("5500", content.creditsBalance)
        assertNull(content.subscription)
    }

    @Test fun subscriptionUnauthorizedRefreshesTokenOnceWithoutReloadingBalance() {
        val refreshes = mutableListOf<Boolean>()
        var summaryReads = 0
        val provider = ProfileContentProvider(ProfileSummaryApi { _, _ -> summaryReads++; ProfileSummary(null, BigDecimal.ONE) },
            ProfileTokenProvider { _, _, refresh -> refreshes += refresh; if (refresh) "fresh" else "old" },
            ProfileSubscriptionApi { token ->
                if (token == "old") throw ProfileHttpException(401, "expired")
                ProfileSubscription("active", "标准", "Standard")
            })
        assertEquals("Standard", provider.fetch(user, credentials).subscription?.displayName(AppLanguage.ENGLISH))
        assertEquals(listOf(false, true), refreshes)
        assertEquals(1, summaryReads)
    }

    @Test fun doesNotRefreshTwiceAcrossSummaryAndSubscription() {
        val refreshes = mutableListOf<Boolean>()
        val provider = ProfileContentProvider(ProfileSummaryApi { token, _ ->
            if (token == "old") throw ProfileHttpException(401, "expired")
            ProfileSummary(null, BigDecimal.ONE)
        }, ProfileTokenProvider { _, _, refresh -> refreshes += refresh; if (refresh) "fresh" else "old" },
            ProfileSubscriptionApi { throw ProfileHttpException(401, "expired") })
        assertNull(provider.fetch(user, credentials).subscription)
        assertEquals(listOf(false, true), refreshes)
    }

    @Test fun knownPlansUseEnglishWhenServerTranslationIsMissing() {
        val plans = mapOf(
            "标准" to "Standard", "标准版" to "Standard",
            "进阶" to "Advanced", "进阶版" to "Advanced",
            "专业" to "Professional", "专业版" to "Professional",
            "卓越" to "Excellent", "卓越版" to "Excellent",
        )
        for ((name, expected) in plans) {
            for (translation in listOf(null, "", " ")) {
                assertEquals(expected, ProfileSubscription("active", name, translation).displayName(AppLanguage.ENGLISH))
            }
        }
    }

    @Test fun cachedSubscriptionFollowsLanguageChanges() {
        val subscription = ProfileSubscription("active", " 标准 ", null)
        assertEquals("Standard", subscription.displayName(AppLanguage.ENGLISH))
        assertEquals("标准版", subscription.displayName(AppLanguage.SIMPLIFIED_CHINESE))
        assertEquals("Standard", subscription.displayName(AppLanguage.ENGLISH))
    }

    @Test fun serverTranslationUnknownAndMissingNamesArePreserved() {
        assertEquals("Custom Standard", ProfileSubscription("active", "标准", " Custom Standard ").displayName(AppLanguage.ENGLISH))
        assertEquals("Custom Plan", ProfileSubscription("active", "Custom Plan", null).displayName(AppLanguage.ENGLISH))
        assertNull(ProfileSubscription("active", null, null).displayName(AppLanguage.ENGLISH))
        assertNull(ProfileSubscription("active", " ", " ").displayName(AppLanguage.ENGLISH))
    }

    @Test fun inactiveAndUnknownStatesNeverDisplayHistoricalPaidName() {
        assertTrue(ProfileSubscription("expired", "专业", "Pro").isTrial)
        assertNull(ProfileSubscription("expired", "专业", "Pro").displayName(AppLanguage.ENGLISH))
        val future = ProfileSubscription("future-state", "专业", "Pro")
        assertFalse(future.isTrial)
        assertNull(future.displayName(AppLanguage.ENGLISH))
        assertEquals("Professional", ProfileSubscription("active", "专业", " ").displayName(AppLanguage.ENGLISH))
    }

    @Test fun profileActionPrefersEmployeeRateOverPlanStatus() {
        val zh = AppLanguage.SIMPLIFIED_CHINESE
        val standard = ProfileSubscription("active", "标准", "Standard", "1")
        val staff = standard.copy(employeeSubscriptionRate = BigDecimal("0.70"))
        assertEquals("员工7折", staff.planActionLabel(zh))
        assertEquals("员工7折", staff.copy(status = "free").planActionLabel(zh))
        assertEquals("员工8.5折", staff.copy(employeeSubscriptionRate = BigDecimal("0.85")).planActionLabel(zh))
        assertEquals("查看套餐", standard.planActionLabel(zh))
        assertEquals("升级", standard.copy(status = "free").planActionLabel(zh))
        assertEquals("查看套餐", null.planActionLabel(zh))
    }

    @Test fun employeeDiscountLabelMatchesIosCopy() {
        val employee = ProfileSubscription("active", "标准", "Standard", "1", BigDecimal("0.70"))
        assertEquals("员工7折", employee.employeeDiscountLabel(AppLanguage.SIMPLIFIED_CHINESE))
        assertEquals("Staff save 30%", employee.employeeDiscountLabel(AppLanguage.ENGLISH))
        assertNull(ProfileSubscription("active", "标准", "Standard", "1", null).employeeDiscountLabel(AppLanguage.SIMPLIFIED_CHINESE))
        assertNull(ProfileSubscription("active", "标准", "Standard", "1", BigDecimal.ONE).employeeDiscountLabel(AppLanguage.SIMPLIFIED_CHINESE))
        assertNull(ProfileSubscription("active", "标准", "Standard", "1", BigDecimal.ZERO).employeeDiscountLabel(AppLanguage.ENGLISH))
    }
}
