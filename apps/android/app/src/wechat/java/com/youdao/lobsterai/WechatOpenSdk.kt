package com.youdao.lobsterai

import android.content.Context
import android.os.SystemClock
import com.tencent.mm.opensdk.constants.Build
import com.tencent.mm.opensdk.modelbiz.WXLaunchMiniProgram
import com.tencent.mm.opensdk.openapi.WXAPIFactory
import java.time.Instant
import org.json.JSONObject

internal interface WechatSigning {
    fun checkAvailable(context: Context)
    fun launch(context: Context, action: JSONObject, requestStarted: Long)
}

internal object WechatOpenSdk : WechatSigning {
    val enabled get() = BuildConfig.WECHAT_TEST_APP_ID.isNotBlank()

    fun api(context: Context) = WXAPIFactory.createWXAPI(context.applicationContext, BuildConfig.WECHAT_TEST_APP_ID, true)

    override fun checkAvailable(context: Context) {
        check(enabled && InstallationConsent.create(context).accepted)
        val api = api(context)
        try {
            if (!api.isWXAppInstalled) throw CheckoutError("wechat_missing")
            if (api.wxAppSupportAPI < Build.LAUNCH_MINIPROGRAM_SUPPORTED_SDK_INT) throw CheckoutError("wechat_version")
            if (!api.registerApp(BuildConfig.WECHAT_TEST_APP_ID)) throw CheckoutError("wechat_registration")
        } finally { api.detach() }
    }

    fun signingRequest(action: JSONObject, requestStarted: Long): WXLaunchMiniProgram.Req {
        val args = action.getJSONObject("paymentAction")
        check(action.getString("actionStatus") == "ready" && args.getString("type") == "wechat_app_sign" &&
            args.getString("appId") == BuildConfig.WECHAT_TEST_APP_ID && args.getInt("miniProgramType") == 0)
        val window = Instant.parse(args.getString("firstLaunchBefore")).toEpochMilli() -
            Instant.parse(action.getString("serverTime")).toEpochMilli()
        if (window <= SystemClock.elapsedRealtime() - requestStarted + 500) throw CheckoutError("action_expired")
        val request = WXLaunchMiniProgram.Req().apply {
            userName = args.getString("userName")
            path = args.getString("path")
            miniprogramType = WXLaunchMiniProgram.Req.MINIPTOGRAM_TYPE_RELEASE
        }
        check(request.userName.isNotBlank() && request.path.isNotBlank() && request.checkArgs())
        return request
    }

    override fun launch(context: Context, action: JSONObject, requestStarted: Long) {
        checkAvailable(context)
        val request = signingRequest(action, requestStarted)
        val api = api(context)
        try {
            WechatCheckoutLog.sdkRequest(BuildConfig.WECHAT_TEST_APP_ID, request.userName, request.path, request.miniprogramType)
            if (!api.sendReq(request)) throw CheckoutError("wechat_launch_failed")
        }
        finally { api.detach() }
    }
}
