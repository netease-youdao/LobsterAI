package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class LoginUserTest {
    @Test
    fun displayNameMatchesIosFallbackOrder() {
        assertEquals("服务端昵称", LoginUser("user", "owner", "13800000000", "SDK 昵称", " 服务端昵称 ").displayName)
        assertEquals("昵称", LoginUser("user", "owner", "13800000000", " 昵称 ").displayName)
        assertEquals("13800000000", LoginUser("user", "owner", "13800000000", " ").displayName)
        assertEquals("user", LoginUser("user", "owner", null, null).displayName)
    }

    @Test
    fun ownerIdentityPrefersYoudaoUserId() {
        assertEquals("owner", LoginUser("user", " owner ", null, null).ownerId)
        assertEquals("user", LoginUser("user", " ", null, null).ownerId)
    }
}
