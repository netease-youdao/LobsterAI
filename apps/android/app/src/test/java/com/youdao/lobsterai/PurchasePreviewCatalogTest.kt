package com.youdao.lobsterai

import org.junit.Assert.assertTrue
import org.junit.Test

class PurchasePreviewCatalogTest {
    @Test fun agreementRemainsHttps() {
        assertTrue(HttpPurchasePlanCatalog.agreementUrl.startsWith("https://"))
    }
}
