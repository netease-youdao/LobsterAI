package com.youdao.lobsterai

import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.net.SocketTimeoutException

@RunWith(AndroidJUnit4::class)
class BillingFlowTest {
    @get:Rule val consent = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()

    private class Merchant : BillingApi {
        val first = BillOrder("ORDER-A", "198.00".toBigDecimal(), "标准", "2026-11-09 18:04", null, null)
        val second = first.copy(id = "ORDER-B", amount = "529.00".toBigDecimal())
        var reads = 0
        var posts = 0
        var accepted = false
        var rejectEmailOnce = false
        override suspend fun orders(): List<BillOrder> {
            reads++
            return listOf(if (accepted) first.copy(invoiceNo = "INV-A", status = "pending") else first, second)
        }
        override suspend fun submit(orders: List<BillOrder>, draft: InvoiceDraft) {
            posts++
            assertEquals(listOf(first.id), orders.map { it.id })
            if (rejectEmailOnce) {
                if (posts == 1) throw ProfileHttpException(200, "Invalid email", 40706)
                assertEquals("new@example.com", draft.email)
                accepted = true
                return
            }
            assertEquals("test@example.com", draft.email)
            accepted = true
            throw SocketTimeoutException()
        }
        override suspend fun detail(id: String): BillDetail {
            assertEquals(first.id, id)
            return BillDetail("INV-A", "pending", first.amount, "personal", "ordinary", "Test", null, "test@example.com", null)
        }
    }

    private fun nodes(): List<AccessibilityNodeInfo> {
        if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
        fun walk(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> =
            if (node == null) emptyList() else listOf(node) + (0 until node.childCount).flatMap { walk(node.getChild(it)) }
        return walk(inst.uiAutomation.rootInActiveWindow)
    }
    private fun await(label: String): AccessibilityNodeInfo {
        val end = SystemClock.elapsedRealtime() + 5000
        do {
            val tree = nodes()
            tree.firstOrNull { node ->
                (node.text?.toString()?.lines()?.contains(label) == true ||
                    node.contentDescription?.toString()?.lines()?.contains(label) == true)
            }?.let { return it }
            SystemClock.sleep(80)
        } while (SystemClock.elapsedRealtime() < end)
        error("Missing $label. Visible labels: " + nodes().mapNotNull { it.text ?: it.contentDescription }.joinToString())
    }

    private fun tap(label: String) {
        var node = await(label)
        while (!node.isClickable && node.parent != null) node = node.parent
        assertTrue(label, node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
        inst.waitForIdleSync()
    }

    private fun fillFocused(value: String) {
        val end = SystemClock.elapsedRealtime() + 5000
        do {
            val field = nodes().firstOrNull { node -> node.isFocused && node.actionList.any {
                it.id == AccessibilityNodeInfo.ACTION_SET_TEXT
            } }
            if (field != null && field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value)
            })) {
                inst.waitForIdleSync()
                return
            }
            SystemClock.sleep(80)
        } while (SystemClock.elapsedRealtime() < end)
        error("No focused editable field")
    }

    private fun page(body: (Merchant) -> Unit) {
        val activity = foregroundUiTestActivity()
        val api = Merchant()
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme { Surface {
                Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                    BillingScreen(api, AppLanguage.SIMPLIFIED_CHINESE, onLogin = {})
                }
            } } } }
            body(api)
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun closingSingleAndBatchPreviewsPreservesOrdersWithoutReload() = page { api ->
        tap("批量开票")
        tap("订单号 ORDER-A")
        await("已选 1 笔")
        tap("去开票")
        await("共 1 笔订单")
        await("折扣价")
        tap("关闭")
        await("已选 1 笔")
        tap("全选")
        await("已选 2 笔")
        tap("去开票")
        await("共 2 笔订单")
        await("¥727.00")
        tap("关闭")
        await("已选 2 笔")
        assertEquals(1, api.reads)
        assertEquals(0, api.posts)
    }

    private fun fillInvoice() {
        // The first invalid field gains focus. Accessibility edits use the same draft bindings as the IME.
        fillFocused("Test")
        assertTrue(nodes().first { it.isFocused && it.isEditable }.performAction(
            AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id))
        inst.waitForIdleSync()
        fillFocused("test@example.com")
        val bounds = android.graphics.Rect()
        await("填写开票信息").getBoundsInScreen(bounds)
        val time = SystemClock.uptimeMillis()
        listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP).forEach { action ->
            val event = android.view.MotionEvent.obtain(time, SystemClock.uptimeMillis(), action,
                bounds.centerX().toFloat(), bounds.centerY().toFloat(), 0)
            try { assertTrue(inst.uiAutomation.injectInputEvent(event, true)) } finally { event.recycle() }
        }
        inst.waitForIdleSync()
    }

    @Test fun invalidServerFieldRequiresAnEditBeforeSuccessfulRetry() = page { api ->
        api.rejectEmailOnce = true
        tap("订单号 ORDER-A")
        tap("提交开票申请")
        fillInvoice()
        tap("提交开票申请")
        await("请填写有效的电子邮箱。")
        tap("提交开票申请")
        assertEquals(1, api.posts)
        fillFocused("new@example.com")
        tap("提交开票申请")
        await("开票申请已提交")
        assertEquals(2, api.posts)
        tap("完成")
        await("发票详情")
    }

    @Test fun acceptedTimeoutReconcilesBeforeRetryAndOpensDetail() = page { api ->
        tap("订单号 ORDER-A")
        tap("提交开票申请")
        fillInvoice()
        tap("提交开票申请")
        await("暂时无法确认申请是否已提交，请先核对订单状态。")
        tap("核对订单状态")
        tap("返回并刷新账单")
        tap("发票详情")
        await("INV-A")
        await("test@example.com")
        tap("关闭")
        assertEquals(1, api.posts)
    }
}
