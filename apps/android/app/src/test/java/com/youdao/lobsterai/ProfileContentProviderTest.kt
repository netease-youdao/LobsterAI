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
            api = ProfileSummaryApi { token ->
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

    @Test
    fun refreshesExpiredAccessTokenOnce() {
        val requestedTokens = mutableListOf<String>()
        var tokenCalls = 0
        val provider = ProfileContentProvider(
            api = ProfileSummaryApi { token ->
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
            api = ProfileSummaryApi { token ->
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
            api = ProfileSummaryApi { throw ProfileHttpException(500, "failed") },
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
