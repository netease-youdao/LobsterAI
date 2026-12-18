package com.youdao.lobsterai

import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Production AppContent + real toolbar, drawer and Android back dispatcher, without a server. */
@RunWith(AndroidJUnit4::class)
class DrawerNavigationParityTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    @Test fun deviceHistoryRequestOpensUsableDrawerOnHome() {
        verifyDeviceNavigation(offlineComputer, removed = false, viaMenu = false, expectHistory = true)
    }

    private val offlineComputer = RemoteDesktop("history-mac", "Mac", null, null, "offline", null, true, true, true,
        capabilities = emptySet())

    @Test fun removedConnectionHistoryCardUsesLatestDeviceCapabilitiesOnTap() {
        val writable = offlineComputer.copy(connectionStatus = "online", protocolVersion = 1,
            hasControlAccess = true, capabilities = setOf("session.read", "session.create"))
        verifyDeviceNavigation(writable, removed = true, viaMenu = false, expectHistory = false)
    }

    @Test fun readOnlyCurrentComputerMenuOpensHistoryOnHome() {
        val syncOnly = offlineComputer.copy(connectionStatus = "online", protocolVersion = 1,
            capabilities = setOf("session.read"))
        verifyDeviceNavigation(syncOnly, removed = false, viaMenu = true, expectHistory = true)
    }

    private fun verifyDeviceNavigation(device: RemoteDesktop, removed: Boolean, viaMenu: Boolean, expectHistory: Boolean) {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity(separateTask = true)
        try {
            inst.runOnMainSync {
                prepareOfflineAccount(activity)
                setState(activity, "remoteSnapshot", RemoteDesktopSnapshot(listOf(device), 0))
                setState(activity, "remoteDevicesSnapshotLoaded", true)
                setState(activity, "networkAvailable", viaMenu)
                if (removed) setState(activity, "confirmedDisconnections", mapOf(device.id to "test"))
                setState(activity, "selectedRemoteDeviceId", device.id)
                val current = state(activity, "screen") as Enum<*>
                setState(activity, "screen", current.javaClass.enumConstants!!.first { (it as Enum<*>).name == "DEVICES" })
            }
            fun awaitAction(label: String): AccessibilityNodeInfo {
                fun find(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
                    if (node == null) return null
                    if (node.contentDescription == label || node.text?.toString()?.lines()?.contains(label) == true) return node
                    return (0 until node.childCount).firstNotNullOfOrNull { find(node.getChild(it)) }
                }
                val deadline = SystemClock.uptimeMillis() + 6000
                do {
                    if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                    find(inst.uiAutomation.rootInActiveWindow)?.let { return it }
                    SystemClock.sleep(60)
                } while (SystemClock.uptimeMillis() < deadline)
                error("Missing action: $label")
            }
            fun tap(label: String) {
                var action = awaitAction(L10n.source(label))
                while (!action.isClickable) action = requireNotNull(action.parent)
                assertTrue(action.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            }
            if (viaMenu) {
                awaitAction(L10n.source("查看同步任务"))
                tap("管理此电脑")
                tap("向此电脑发任务")
            } else {
                if (removed) awaitAction(L10n.source("恢复帮助"))
                tap("查看历史任务")
            }
            // Once settled, only the exposed side of the reveal drawer has action semantics.
            inst.waitForIdleSync()
            SystemClock.sleep(500)
            awaitAction(L10n.source(if (expectHistory) "搜索任务" else "打开菜单"))
            inst.runOnMainSync {
                assertEquals("HOME", (state(activity, "screen") as Enum<*>).name)
                if (expectHistory) activity.onBackPressedDispatcher.onBackPressed()
                assertEquals("HOME", (state(activity, "screen") as Enum<*>).name)
            }
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun drawerAvailabilityAndDetailOriginMatchNavigationHierarchy() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity(separateTask = true)
        fun main(action: () -> Unit) = inst.runOnMainSync(action)
        fun settle() { SystemClock.sleep(500); inst.waitForIdleSync() }
        fun enum(name: String) = state(activity, "screen")!!.javaClass.enumConstants!!.first { (it as Enum<*>).name == name }
        fun navigate(name: String) { main { setState(activity, "screen", enum(name)) }; settle() }
        fun find(node: AccessibilityNodeInfo?, description: String): AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.contentDescription?.toString()?.equals(description, ignoreCase = true) == true ||
                node.text?.toString() == description) return node
            for (i in 0 until node.childCount) find(node.getChild(i), description)?.let { return it }
            return null
        }
        val automation = inst.uiAutomation
        fun currentRoot(): AccessibilityNodeInfo? {
            if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
            else automation.serviceInfo = automation.serviceInfo
            return automation.rootInActiveWindow?.takeIf { it.refresh() }
        }
        fun menu(): AccessibilityNodeInfo? {
            val root = currentRoot()
            return find(root, "打开菜单") ?: find(root, "Open menu")
        }
        fun awaitMenu(): AccessibilityNodeInfo? {
            val end = SystemClock.uptimeMillis() + 5000
            while (SystemClock.uptimeMillis() < end) { menu()?.let { return it }; SystemClock.sleep(50) }
            return null
        }
        fun click(node: AccessibilityNodeInfo) {
            var target = node
            while (!target.isClickable) target = target.parent ?: error("No clickable parent")
            assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK)); settle()
        }
        try {
            main {
                prepareOfflineAccount(activity)
            }; settle()
            listOf("HOME", "DEVICES").forEach { route ->
                navigate(route)
                val menuBounds = android.graphics.Rect()
                requireNotNull(awaitMenu()) { "$route needs menu" }.getBoundsInScreen(menuBounds)
                android.os.ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(
                    "input tap ${menuBounds.centerX()} ${menuBounds.centerY()}"
                )).use { it.readBytes() }
                settle()
                val end = SystemClock.uptimeMillis() + 5000
                while (SystemClock.uptimeMillis() < end && find(currentRoot(), L10n.source("搜索任务")) == null) {
                    SystemClock.sleep(50)
                }
                assertNotNull("$route menu tap must expose the drawer",
                    find(currentRoot(), L10n.source("搜索任务")))
                // Closing a drawer via system Back must retain its underlying destination.
                android.os.ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(
                    "input keyevent KEYCODE_BACK"
                )).use { it.readBytes() }
                assertNotNull("$route menu must return after closing the drawer", awaitMenu())
                assertEquals(route, (state(activity, "screen") as Enum<*>).name)
            }
            main {
                setState(activity, "selectedSession", RemoteSessionSummary("pending:drawer-navigation-fixture", "d", "Computer", "Test", "", "2026-10-27T00:00:00Z", null))
                setState(activity, "remoteMessagesLoading", false)
                setState(activity, "remoteMessages", listOf(RemoteMessageItem("drawer-body", "1", "1", "assistant", "", false,
                    listOf(RemoteContentBlock("text", (1..30).joinToString("\n\n") { "**Navigation body $it** — swipe this conversation without opening a row." }, null, "body")), "completed")))
                setState(activity, "sessionDetailBackScreen", enum("HOME"))
                setState(activity, "screen", enum("SESSION_DETAIL"))
            }; settle()
            assertNotNull("Drawer detail needs menu", awaitMenu())
            // Production detail content must open the drawer from the body too.
            val metrics = activity.resources.displayMetrics
            val bodyY = (metrics.heightPixels * .48f).toInt()
            android.os.ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(
                "input swipe ${(metrics.widthPixels * .15f).toInt()} $bodyY ${(metrics.widthPixels * .85f).toInt()} $bodyY 350"
            )).use { it.readBytes() }
            val deadline = SystemClock.uptimeMillis() + 5000
            while (menu() != null && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(50)
            assertNull("Body drag exposes drawer and hides covered menu", menu())
            main { activity.onBackPressedDispatcher.onBackPressed() }; settle()
            assertNotNull(awaitMenu())
            main { setState(activity, "sessionDetailBackScreen", enum("SESSIONS")) }; settle()
            assertEquals("History detail remains visible", "SESSION_DETAIL", (state(activity, "screen") as Enum<*>).name)
            assertEquals("SESSIONS", (state(activity, "sessionDetailBackScreen") as Enum<*>).name)
            assertNull("History detail must use Back", menu())
            main { activity.onBackPressedDispatcher.onBackPressed() }; settle()
            assertEquals("SESSIONS", (state(activity, "screen") as Enum<*>).name)
            assertNull("History must use Back", menu())
            main { field("profileReturnScreen").set(activity, enum("HOME")) }
            main { activity.onBackPressedDispatcher.onBackPressed() }; settle()
            assertEquals("PROFILE", (state(activity, "screen") as Enum<*>).name)
            assertNull(menu())
            main { activity.onBackPressedDispatcher.onBackPressed() }; settle()
            assertEquals("HOME", (state(activity, "screen") as Enum<*>).name)
            navigate("TASK_SEARCH")
            if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
            val backIcon = find(currentRoot(), "返回") ?: find(currentRoot(), "Back")
            val hit = android.graphics.Rect()
            requireNotNull(backIcon) { "Missing search toolbar back button" }.getBoundsInScreen(hit)
            // Accessibility ACTION_CLICK bypasses overlay hit-testing; inject a real tap.
            val start = SystemClock.uptimeMillis()
            for (action in listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP)) {
                val event = android.view.MotionEvent.obtain(start, SystemClock.uptimeMillis(), action,
                    hit.exactCenterX(), hit.exactCenterY(), 0)
                event.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                automation.injectInputEvent(event, true)
                event.recycle()
                SystemClock.sleep(30)
            }
            settle()
            assertEquals("Edge gesture must leave the search back button tappable", "HOME",
                (state(activity, "screen") as Enum<*>).name)
            // Legacy entry state must not cause Profile <-> History back loops.
            main { field("profileReturnScreen").set(activity, enum("SESSIONS")) }
            navigate("SESSIONS")
            main { activity.onBackPressedDispatcher.onBackPressed() }; settle()
            assertEquals("PROFILE", (state(activity, "screen") as Enum<*>).name)
            assertNull("Profile must not expose drawer", menu())
            main { activity.onBackPressedDispatcher.onBackPressed() }; settle()
            assertEquals("HOME", (state(activity, "screen") as Enum<*>).name)
            fun swipe(cancelled: Boolean = false, short: Boolean = false, vertical: Boolean = false) {
                val metrics = activity.resources.displayMetrics
                val x = 14f * activity.resources.displayMetrics.density
                val y = metrics.heightPixels * .48f
                val downTime = SystemClock.uptimeMillis()
                for (i in 0..21) {
                    val fraction = minOf(i, 20) / 20f
                    val action = when (i) { 0 -> android.view.MotionEvent.ACTION_DOWN
                        21 -> if (cancelled) android.view.MotionEvent.ACTION_CANCEL else android.view.MotionEvent.ACTION_UP
                        else -> android.view.MotionEvent.ACTION_MOVE }
                    val event = android.view.MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action,
                        x + if (vertical) 0f else metrics.widthPixels * (if (short) .1f else .65f) * fraction,
                        y + if (vertical) metrics.heightPixels * .2f * fraction else 0f, 0)
                    event.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                    // Exercise the app's edge threshold independently of the OEM system-back recognizer.
                    main { activity.dispatchTouchEvent(event) }
                    event.recycle()
                    SystemClock.sleep(16)
                }
                settle()
            }
            main { field("profileReturnScreen").set(activity, enum("HOME")) }
            navigate("PROFILE")
            swipe(short = true)
            assertEquals("Short drag must not pop", "PROFILE", (state(activity, "screen") as Enum<*>).name)
            swipe(cancelled = true)
            assertEquals("Cancelled drag must not pop", "PROFILE", (state(activity, "screen") as Enum<*>).name)
            swipe(vertical = true)
            assertEquals("Vertical scroll must not pop", "PROFILE", (state(activity, "screen") as Enum<*>).name)
            swipe()
            assertEquals("My page itself must swipe back", "HOME", (state(activity, "screen") as Enum<*>).name)
            for (route in listOf("PROFILE_PRICING", "PROFILE_USAGE", "PROFILE_LANGUAGE", "PROFILE_FONT_SIZE",
                "PROFILE_STORAGE", "PROFILE_PRIVACY", "PROFILE_HELP", "PROFILE_ABOUT", "SESSIONS")) {
                navigate(route); swipe()
                assertEquals("$route swipe returns to My", "PROFILE", (state(activity, "screen") as Enum<*>).name)
            }
            val planLabel = "Navigation fixture plan"
            main {
                setState(activity, "testModeEnabled", false)
                setState(activity, "profileContent", ProfileContent(null, "Fixture", null,
                    ProfileSubscription("active", planLabel, planLabel)))
            }; settle()
            if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
            assertNotNull("Profile should show the account's plan badge", find(currentRoot(), planLabel))
            val viewPlans = find(currentRoot(), "查看套餐") ?: find(currentRoot(), "View plans")
            if (BuildConfig.SUBSCRIPTIONS_ENABLED) {
                click(requireNotNull(viewPlans) { "Missing View plans button" })
                assertEquals("View plans opens the catalog outside test mode", "PROFILE_PURCHASE",
                    (state(activity, "screen") as Enum<*>).name)
                swipe()
                assertEquals("Purchase returns to entry page", "PROFILE", (state(activity, "screen") as Enum<*>).name)
            } else {
                assertNull("Checkout is hidden in this build", viewPlans)
                main {
                    setState(activity, "profileContent", ProfileContent(null, "Fixture", null,
                        ProfileSubscription("free", null, null)))
                }
                for (route in listOf("PROFILE", "PROFILE_USAGE")) {
                    navigate(route)
                    if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                    for (label in listOf("升级", "Upgrade", "升级解锁更多积分与权益", "Upgrade for more credits and benefits")) {
                        assertNull("$route must hide $label", find(currentRoot(), label))
                    }
                }
                navigate("PROFILE_PURCHASE")
                assertEquals("Disabled checkout returns to My", "PROFILE", (state(activity, "screen") as Enum<*>).name)
            }
            // My can also originate from a conversation; do not hardcode Home.
            main { field("profileReturnScreen").set(activity, enum("SESSION_DETAIL")) }
            swipe()
            assertEquals("My preserves conversation origin", "SESSION_DETAIL", (state(activity, "screen") as Enum<*>).name)
        } finally { main { activity.finish() }; settle() }
    }
    private fun prepareOfflineAccount(activity: MainActivity) {
        // This navigation fixture must not subscribe fake sessions on a signed-in device.
        if (field("connectivityListening").getBoolean(activity)) {
            val manager = activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
            manager.unregisterNetworkCallback(field("connectivityCallback").get(activity) as android.net.ConnectivityManager.NetworkCallback)
            field("connectivityListening").setBoolean(activity, false)
        }
        field("profileOwnerId").set(activity, "drawer-navigation-fixture")
        setState(activity, "profileLoading", true)
        setState(activity, "remoteHomeLoading", true)
        setState(activity, "remoteLoading", true)
        setState(activity, "remoteSessionsLoading", true)
        setState(activity, "user", LoginUser("drawer-navigation-fixture", null, null, null))
        setState(activity, "networkAvailable", false)
        setState(activity, "remoteClient", null)
        setState(activity, "showLaunchScreen", false)
    }

    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String): Any? = (field("${name}\$delegate").get(activity) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST") private fun setState(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
}
