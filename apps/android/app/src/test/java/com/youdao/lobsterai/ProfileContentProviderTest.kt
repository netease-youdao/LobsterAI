package com.youdao.lobsterai

import java.math.BigDecimal
import org.junit.Assert.assertEquals
import org.junit.Test

class ProfileContentProviderTest {
    private val user = LoginUser("user-1", "owner-1", null, "登录昵称")
    private val credentials = ProfileCredentials("session", "login")

    @Test fun prefersValidatedProfileAvatarAndFallsBackToTheSignedInAccount() {
        val login = user.copy(avatarUrl = "https://example.test/login.jpg")
        fun resolved(profile: String?) = ProfileContent.from(ProfileSummary(null, null, profile), login).avatarUrl
        assertEquals("https://example.test/profile.jpg", resolved(" https://example.test/profile.jpg "))
        assertEquals(login.avatarUrl, resolved("file:///avatar.jpg"))
        assertEquals(login.avatarUrl, resolved("https://"))
        assertEquals(login.avatarUrl, resolved("https://example.test:99999/avatar.jpg"))
        assertEquals(null, validatedAvatarUrl("  "))
    }

    @Test
    fun fetchesProfileSummaryAndBuildsCreditsPresentation() {
        val refreshFlags = mutableListOf<Boolean>()
        val provider = ProfileContentProvider(
            api = ProfileSummaryApi { token, endpoint ->
                assertEquals("/api/user/profile-summary", endpoint.path)
                assertEquals("access-token", token)
                ProfileSummary(" 测试用户 ", BigDecimal("5300.50"))
            },
            tokens = ProfileTokenProvider { _, _, refresh ->
                refreshFlags += refresh
                "access-token"
            },
        )

        assertEquals(ProfileContent("测试用户", "测试用户", "5300.5"), provider.fetch(user, credentials))
        assertEquals(listOf(false), refreshFlags)
    }

    @Test fun teamUsesFullProfileEvenAfterTokenRefresh() {
        val team = TeamProfile(WorkspaceTeam(42, "Studio", true), false, BigDecimal("125"), BigDecimal("8000"))
        val provider = ProfileContentProvider(
            api = ProfileSummaryApi { token, endpoint ->
                assertEquals("/api/user/profile", endpoint.path)
                if (token == "expired") throw ProfileHttpException(401, "expired")
                ProfileSummary(null, null, team = team)
            },
            tokens = ProfileTokenProvider { _, _, refresh -> if (refresh) "fresh" else "expired" },
            subscriptions = ProfileSubscriptionApi { throw AssertionError("Team requested personal subscription") },
        )

        val content = provider.fetch(user.copy(enterpriseId = 42), credentials)
        assertEquals(team, content.team)
        assertEquals("125", content.creditsBalance)
        assertEquals("125 / 8,000", team.formattedQuota())
    }

    @Test fun quotaBarUsesRemainingShareAndClampsInvalidLimits() {
        val team = TeamProfile(WorkspaceTeam(42, "Studio", false), false, BigDecimal("25"), BigDecimal("100"))
        assertEquals(.25f, team.remainingFraction)
        assertEquals(0f, team.copy(limit = BigDecimal.ZERO).remainingFraction)
        assertEquals(0f, team.copy(remaining = BigDecimal("-1")).remainingFraction)
        assertEquals(1f, team.copy(remaining = BigDecimal("105")).remainingFraction)
    }

    @Test(expected = IllegalStateException::class)
    fun rejectsProfileFromAnotherTeam() {
        val team = TeamProfile(WorkspaceTeam(24, "Other", false), false, BigDecimal.ONE, BigDecimal.TEN)
        ProfileContent.from(ProfileSummary(null, null, team = team), user.copy(enterpriseId = 42))
    }

    @Test
    fun refreshesExpiredAccessTokenOnce() {
        val requestedTokens = mutableListOf<String>()
        var tokenCalls = 0
        val provider = ProfileContentProvider(
            api = ProfileSummaryApi { token, _ ->
                requestedTokens += token
                if (token == "expired-token") throw ProfileHttpException(401, "expired")
                ProfileSummary(null, BigDecimal.ZERO)
            },
            tokens = ProfileTokenProvider { _, _, _ ->
                tokenCalls += 1
                if (tokenCalls == 1) "expired-token" else "refreshed-token"
            },
        )

        assertEquals(ProfileContent(null, "登录昵称", "0"), provider.fetch(user, credentials))
        assertEquals(listOf("expired-token", "refreshed-token"), requestedTokens)
        assertEquals(2, tokenCalls)
    }

    @Test fun businessCodeExpiryUsesRejectedTokenAndRetriesOnlyOnce() {
        var reads = 0
        val provider = ProfileContentProvider(
            api = ProfileSummaryApi { token, _ ->
                reads++
                if (token == "old") throw ProfileHttpException(200, "expired", 40101)
                ProfileSummary(null, BigDecimal.ZERO)
            },
            tokens = object : ProfileTokenProvider {
                override fun accessToken(user: LoginUser, credentials: ProfileCredentials, forceRefresh: Boolean) = "old"
                override fun refreshAccessToken(user: LoginUser, credentials: ProfileCredentials, rejectedToken: String): String {
                    assertEquals("old", rejectedToken)
                    return "new"
                }
            },
        )
        assertEquals("0", provider.fetch(user, credentials).creditsBalance)
        assertEquals(2, reads)
    }

    @Test(expected = ProfileHttpException::class)
    fun doesNotRetryNonAuthorizationFailures() {
        var tokenCalls = 0
        val provider = ProfileContentProvider(
            api = ProfileSummaryApi { _, _ -> throw ProfileHttpException(500, "failed") },
            tokens = ProfileTokenProvider { _, _, _ -> tokenCalls += 1; "token" },
        )
        try {
            provider.fetch(user, credentials)
        } finally {
            assertEquals(1, tokenCalls)
        }
    }

    @Test
    fun clampsNegativeCreditsAndFallsBackForBlankNickname() {
        val content = ProfileContent.from(ProfileSummary("  ", BigDecimal("-2.4")), user)
        assertEquals(ProfileContent(null, "登录昵称", "0"), content)
    }

    @Test
    fun keepsMissingCreditsUnavailableInsteadOfInventingZero() {
        val content = ProfileContent.from(ProfileSummary(null, null), user)
        assertEquals(ProfileContent(null, "登录昵称", null), content)
    }
}
