package com.youdao.lobsterai

import androidx.compose.runtime.Composable

@Composable
internal fun rememberSubscriptionCheckout(
    account: LoginUser?, testModeEnabled: Boolean,
    onPrices: (Map<String, SubscriptionPrice>) -> Unit = {},
    onBenefitsChanged: (String) -> Unit,
): (@Composable (PurchasePlan?) -> Unit)? = null
