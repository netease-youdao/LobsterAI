package com.youdao.lobsterai

import android.content.Context
import android.content.ContextWrapper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.youdao.lobsterai.auth.AuthIdentity
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class AccountAvatarPersistenceTest {
    @Test fun avatarsAreOptionalWhenRestoringAnExistingAccount() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext
        val name = "account-avatar-test-" + UUID.randomUUID()
        val prefs = app.getSharedPreferences(name, Context.MODE_PRIVATE)
        val context = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = prefs
        }
        try {
            val store = AccountStore(context)
            val user = store.save(AuthIdentity("fixture", "owner", null, "name", "https://example.com/avatar.png"))
            assertEquals(user, store.read())
            prefs.edit().remove("avatar_url").commit()
            assertEquals(user.copy(avatarUrl = null), store.read())
            prefs.edit().putString("avatar_url", "corrupt").commit()
            assertEquals(user.copy(avatarUrl = null), store.read())
            assertEquals(user.ownerId, store.read()?.ownerId)
        } finally {
            app.deleteSharedPreferences(name)
        }
    }
}
