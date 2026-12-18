package com.youdao.lobsterai

import androidx.compose.runtime.Composable

@Composable
internal fun rememberSubscriptionCheckout(
    account: LoginUser?, testModeEnabled: Boolean, onBenefitsChanged: (String) -> Unit,
): (@Composable (PurchasePlan?) -> Unit)? = null
