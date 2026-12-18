package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteCreditExhaustionTest {
    @Test fun recognizesLegacyAndPlanErrors() {
        assertTrue(RemoteCreditExhaustion.matches("积分额度已用完 [立即升级/充值](https://lobsterai.youdao.com/portal#/pricing)"))
        assertTrue(RemoteCreditExhaustion.matches("执行出错\nmodelSource: lobsterai-plan\nrawErrorPreview: 免费额度已用完，请升级套餐"))
        assertTrue(RemoteCreditExhaustion.matches("Your credits have been used up.\n\n[Upgrade](https://lobsterai.youdao.com/portal#/pricing)"))
        assertTrue(RemoteCreditExhaustion.matches("  积分已用尽  \r\n modelSource: lobsterai-plan "))
    }
    @Test fun preservesUnrelatedAndThirdPartyErrors() {
        for (text in listOf("", "请求超时", "Credits exhausted. Please upgrade.",
            "积分额度已用完\nmodelSource: custom-provider",
            "请求超时\nmodelSource: lobsterai-plan\nmodel: credits exhausted",
            "积分额度已用完 [购买](https://lobsterai.youdao.com.example.org/portal#/pricing)",
            "积分额度已用完 [购买](https://lobsterai.youdao.com/portal#/pricing)\nmodelSource: custom-provider")) {
            assertFalse(text, RemoteCreditExhaustion.matches(text))
        }
    }
}
