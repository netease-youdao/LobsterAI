package com.youdao.lobsterai

import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext

@Composable
internal fun rememberSubscriptionCheckout(
    account: LoginUser?, testModeEnabled: Boolean, onBenefitsChanged: (String) -> Unit,
): (@Composable (PurchasePlan?) -> Unit)? {
    val context = LocalContext.current.applicationContext
    val api = remember(account?.ownerId, testModeEnabled, LoginGateway.sessionGeneration()) {
        account?.takeIf { WechatOpenSdk.enabled }?.let { WechatSubscriptionApi(context, it) }
    } ?: return null
    return { selected ->
        key(api) {
            WechatCheckout(api, selected) { onBenefitsChanged(api.account.ownerId) }
        }
    }
}
