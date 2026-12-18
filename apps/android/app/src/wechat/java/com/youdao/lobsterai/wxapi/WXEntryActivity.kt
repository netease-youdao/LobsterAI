package com.youdao.lobsterai.wxapi

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import com.tencent.mm.opensdk.modelbase.BaseReq
import com.tencent.mm.opensdk.modelbase.BaseResp
import com.tencent.mm.opensdk.modelbiz.WXLaunchMiniProgram
import com.tencent.mm.opensdk.openapi.IWXAPIEventHandler
import com.youdao.lobsterai.InstallationConsent
import com.youdao.lobsterai.WechatCheckoutLog
import com.youdao.lobsterai.WechatOpenSdk

/** The purchase screen reconciles its own order on resume, including returns without a callback. */
class WXEntryActivity : Activity(), IWXAPIEventHandler {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handleReturn(intent, "onCreate")
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleReturn(intent, "onNewIntent")
    }
    private fun handleReturn(source: Intent?, entry: String) {
        WechatCheckoutLog.callbackTrace("sdk_callback_entry") { "entry=$entry" }
        try {
            val skipReason = when {
                source == null -> "missing_intent"
                !WechatOpenSdk.enabled -> "sdk_disabled"
                !InstallationConsent.create(this).accepted -> "consent_missing"
                else -> null
            }
            if (skipReason != null) {
                WechatCheckoutLog.callbackTrace("sdk_callback_dispatch") { "skipped=$skipReason" }
                return
            }
            val api = WechatOpenSdk.api(this)
            try {
                val handled = api.handleIntent(source, this)
                WechatCheckoutLog.callbackTrace("sdk_callback_dispatch") { "handled=$handled" }
            } finally { api.detach() }
        } catch (error: RuntimeException) {
            WechatCheckoutLog.callbackTrace("sdk_callback_dispatch") { "exception=${error.javaClass.simpleName}" }
        } finally { finish() }
    }
    override fun onReq(req: BaseReq?) {
        WechatCheckoutLog.callbackTrace("sdk_callback_request") { "type=${req?.type}" }
    }
    override fun onResp(resp: BaseResp?) {
        WechatCheckoutLog.callbackTrace("sdk_callback") {
            val miniProgram = resp as? WXLaunchMiniProgram.Resp
            "type=${resp?.type} miniProgram=${miniProgram != null} errCode=${resp?.errCode} " +
                "hasErrorText=${!resp?.errStr.isNullOrBlank()} hasExtMsg=${!miniProgram?.extMsg.isNullOrBlank()}"
        }
    }
}
