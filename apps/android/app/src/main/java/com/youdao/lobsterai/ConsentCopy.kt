package com.youdao.lobsterai

internal object ConsentCopy {
    fun text(key: String, language: AppLanguage): String =
        (if (language == AppLanguage.SIMPLIFIED_CHINESE) chinese else english).getValue(key)
    private val chinese = mapOf(
        "welcome" to "欢迎使用 LobsterAI",
        "introduction" to "感谢您选择 LobsterAI。我们重视您的隐私与个人信息安全。",
        "read" to "开始使用前，请阅读并了解",
        "agreement" to "《LobsterAI服务协议》",
        "privacy" to "《LobsterAI个人信息处理规则》",
        "and" to "与",
        "period" to "。",
        "details" to "这两份文件介绍了 LobsterAI 的服务内容和使用规则，以及个人信息的收集、使用、存储、保护和对外提供方式。您也可以从中了解如何管理个人信息、行使相关权利。",
        "authorization" to "点击“同意”，表示您接受上述协议与政策，并同意我们在提供基本服务所必需的范围内处理您的个人信息。涉及额外的信息处理或设备权限时，我们会在您使用相应功能前说明用途，并另行征求您的同意。",
        "decline" to "不同意",
        "accept" to "同意",
        "link_error" to "暂时无法打开链接，请稍后重试。",
    )
    private val english = mapOf(
        "welcome" to "Welcome to LobsterAI",
        "introduction" to "Thank you for choosing LobsterAI. Your privacy and the security of your personal information matter to us.",
        "read" to "Before getting started, please read and understand the ",
        "agreement" to "LobsterAI Service Agreement",
        "privacy" to "LobsterAI Personal Information Processing Rules",
        "and" to " and ",
        "period" to ".",
        "details" to "These documents describe what LobsterAI offers, the rules for using it, and how personal information is collected, used, stored, protected and shared. They also explain how you can manage your information and exercise your rights.",
        "authorization" to "By tapping Agree, you accept these documents and consent to the processing of personal information necessary to provide our basic services. If a feature needs additional data processing or device permissions, we will explain why and ask for your consent before you use it.",
        "decline" to "Disagree",
        "accept" to "Agree",
        "link_error" to "Unable to open the link. Please try again later.",
    )
}
