package com.youdao.lobsterai

internal fun checkInText(key: String, language: AppLanguage, vararg arguments: String): String {
    val chinese = language == AppLanguage.SIMPLIFIED_CHINESE
    var text = when (key) {
        "title" -> if (chinese) "每日积分礼" else "Daily credit gift"
        "claim" -> if (chinese) "立即领取" else "Claim now"
        "claiming" -> if (chinese) "领取中…" else "Claiming…"
        "already_claimed" -> if (chinese) "今日已领取" else "Already claimed today"
        "claimed" -> if (chinese) "今日已领" else "Claimed today"
        "received" -> if (chinese) "奖励到账啦" else "Reward received"
        "reward" -> if (chinese) "+%@积分" else "+%@ credits"
        "validity" -> if (chinese) "有效期%@天" else "Valid for %@ days"
        "failed" -> if (chinese) "领取失败，请重试" else "Unable to claim credits. Please try again."
        "load_failed" -> if (chinese) "暂时无法加载活动，请重试" else "Unable to load the activity. Please try again."
        "login" -> if (chinese) "登录后领取每日积分礼" else "Log in to claim daily credits"
        else -> key
    }
    arguments.forEach { text = text.replaceFirst("%@", it) }
    return text
}
