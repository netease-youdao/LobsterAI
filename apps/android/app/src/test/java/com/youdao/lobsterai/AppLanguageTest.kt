package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class AppLanguageTest {
    @Test fun unavailableAgentNoticeMatchesIosInBothLanguages() {
        val message = RemoteInputPreparationFailure.message("AGENT_UNAVAILABLE")
        assertEquals("当前 Agent 不可用，请在电脑端检查访问权限和启用状态后重试。",
            L10n.source(message, AppLanguage.SIMPLIFIED_CHINESE))
        assertEquals("This Agent is unavailable. Check its access permissions and enabled status on the computer, then try again.",
            L10n.source(message, AppLanguage.ENGLISH))
        assertEquals("Task Not Submitted", L10n.source("任务未提交", AppLanguage.ENGLISH))
        assertEquals("Message Not Sent", L10n.source("消息未发送", AppLanguage.ENGLISH))
    }

    @org.junit.Test fun offlinePresentationHasEnglishAndChineseCopy() {
        val messages = mapOf(
            "网络不可用，请检查网络连接。" to "Network unavailable. Please check your connection.",
            "暂时无法加载会话" to "Unable to load conversations",
            "暂时无法加载消息" to "Unable to load messages",
            "网络不可用，联网后将自动加载。" to "Network unavailable. Content will load automatically when you reconnect.",
            "网络不可用，草稿已保留" to "Network unavailable. Your draft has been saved.",
            "正在准备输入" to "Preparing input…",
            "任务状态暂未更新，请稍后查看。" to "Task status has not been updated yet. Please check again shortly.",
            "尚未获取错误详情，请在电脑查看。" to "Error details are not available yet. Please check on your computer.",
        )
        messages.forEach { (chinese, english) ->
            assertEquals(english, L10n.source(chinese, AppLanguage.ENGLISH))
            assertEquals(chinese, L10n.source(chinese, AppLanguage.SIMPLIFIED_CHINESE))
        }
    }

    @Test fun simplifiedChineseLocalesResolveToSimplifiedChinese() {
        listOf("zh-Hans", "zh-CN", "zh-SG", "zh-Hans-CN").forEach {
            assertEquals(AppLanguage.SIMPLIFIED_CHINESE, AppLanguage.resolve(listOf(it)))
        }
    }

    @Test fun unsupportedAndTraditionalChineseLocalesResolveToEnglish() {
        listOf("en", "en-US", "fr-FR", "zh-Hant", "zh-TW", "zh-HK").forEach {
            assertEquals(AppLanguage.ENGLISH, AppLanguage.resolve(listOf(it)))
        }
        assertEquals(AppLanguage.ENGLISH, AppLanguage.resolve(emptyList()))
    }

    @Test fun storedPreferenceValuesAreStableAndUnknownValuesUseSystem() {
        assertEquals(AppLanguagePreference.SYSTEM, AppLanguagePreference.fromStorage(null))
        assertEquals(AppLanguagePreference.SYSTEM, AppLanguagePreference.fromStorage("unknown"))
        assertEquals(AppLanguagePreference.SIMPLIFIED_CHINESE, AppLanguagePreference.fromStorage("zh-Hans"))
        assertEquals(AppLanguagePreference.ENGLISH, AppLanguagePreference.fromStorage("en"))
    }

    @Test fun semanticAndLegacyStringsUseSelectedLanguage() {
        assertEquals("Language", L10n.text("profile.language.title", AppLanguage.ENGLISH))
        assertEquals("语言", L10n.text("profile.language.title", AppLanguage.SIMPLIFIED_CHINESE))
        assertEquals("Remote Sessions", L10n.source("远程会话", AppLanguage.ENGLISH))
        assertEquals("Generated Files", L10n.source("生成文件", AppLanguage.ENGLISH))
        assertEquals("远程会话", L10n.source("远程会话", AppLanguage.SIMPLIFIED_CHINESE))
        assertEquals("Results · %lld", IOS_ENGLISH_SOURCE["搜索结果 · %lld"])
        assertEquals("Results · 12", L10n.source("搜索结果 · 12", AppLanguage.ENGLISH))
    }

    @Test fun attachmentFailureMessagesHaveEnglishTranslations() {
        val messages = mapOf(
            "当前模型" to "The current model",
            "电脑端未能读取或验证附件，请确认电脑在线后重试。" to
                "The computer could not read or verify the attachments. Make sure it is online and try again.",
            "附件格式或内容无法处理，请更换附件后重试。" to
                "The attachment format or content could not be processed. Replace the attachments and try again.",
        )
        messages.forEach { (chinese, english) ->
            assertEquals(english, L10n.source(chinese, AppLanguage.ENGLISH))
            assertEquals(chinese, L10n.source(chinese, AppLanguage.SIMPLIFIED_CHINESE))
        }
        for (reason in listOf("ASSET_UNAVAILABLE", "ATTACHMENT_INVALID")) {
            val chinese = RemoteInputPreparationFailure.message(reason)
            assertEquals(messages.getValue(chinese), L10n.source(chinese, AppLanguage.ENGLISH))
        }
    }

    @Test fun unsupportedImageMessagePreservesTheModelNameInBothLanguages() {
        for (modelName in listOf("DeepSeek-V4.1", "模型 A", "Model / Vision")) {
            val chinese = "$modelName 不支持图片输入，请更换为标有“可读图”的模型或移除图片。"
            assertEquals(
                "$modelName does not support image input. Choose a model labeled “Vision” or remove the images.",
                L10n.source(chinese, AppLanguage.ENGLISH),
            )
            assertEquals(chinese, L10n.source(chinese, AppLanguage.SIMPLIFIED_CHINESE))
        }
    }

}
