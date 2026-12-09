package com.youdao.lobsterai

import org.json.JSONObject

internal object PurchasePresentationFixture {
    fun plan(id: String, name: String, order: Int): JSONObject =
        JSONObject().put("id", id).put("name", listOf("standard_v2", "advanced", "professional", "excellent")[order])
            .put("displayName", name).put("displayNameEn", name).put("monthlyPrice", 69)
            .put("monthlyCredits", 5000).put("bonusCredits", 500).put("sortOrder", order).put("features", "{}")
}
