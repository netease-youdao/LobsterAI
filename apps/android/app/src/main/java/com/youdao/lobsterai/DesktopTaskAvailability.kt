package com.youdao.lobsterai

internal enum class DesktopTaskAvailability(val title: String, val placeholder: String?) {
    READY("", null), LOADING("", null),
    NETWORK("网络未连接", "网络未连接，暂无法发起任务"),
    MISSING("尚未连接电脑", "请先连接电脑或切换至云端运行"),
    DISABLED("电脑端远控已关闭", "电脑已关闭远控，暂无法发起任务"),
    OFFLINE("电脑设备已离线", "电脑已离线，暂无法发起任务"),
    SYNC_ONLY("未开启手机远程控制", "未开启远程控制，暂无法发起任务"),
    UNAVAILABLE("当前电脑暂不可用", "当前电脑暂不可发起任务");

    fun subtitle(cloud: Boolean, other: Boolean): String = when (this) {
        NETWORK -> "请检查手机网络，当前可看缓存历史"
        MISSING -> if (cloud) "连接电脑，或切换到“云端运行”使用" else "请在电脑端登录同账号并开启连接"
        SYNC_ONLY -> when { cloud -> "仅同步历史，可切至“云端运行”"; other -> "仅同步历史，可切至其他在线电脑"; else -> "仅同步历史，请在电脑端开启远控" }
        DISABLED -> if (cloud) "请在电脑端开启，或切至“云端运行”" else "仍可查看历史，请在电脑端开启远控"
        OFFLINE -> when { cloud && other -> "可切换到“云端运行”或其他在线电脑"; cloud -> "可切换到“云端运行”使用"; other -> "可切换到其他在线电脑使用"; else -> "仍可查看历史任务，上线后可发任务" }
        else -> when { cloud -> "仍可查看历史，或切至云端运行"; other -> "仍可查看历史，或切至其他在线电脑"; else -> "仍可查看历史任务，请稍后重试" }
    }

    companion object {
        fun resolve(device: RemoteDesktop?, network: Boolean, loading: Boolean, failed: Boolean, canCreate: Boolean) = when {
            !network -> NETWORK
            loading -> LOADING
            device?.hasReadAccess != true -> if (failed) UNAVAILABLE else MISSING
            !device.remoteEnabled || device.blockReason == "REMOTE_DISABLED" -> DISABLED
            device.blockReason != null -> UNAVAILABLE
            device.connectionStatus == "offline" -> OFFLINE
            !device.isOnline -> UNAVAILABLE
            device.isSyncOnly -> SYNC_ONLY
            device.availableForHomeTask && canCreate -> READY
            else -> UNAVAILABLE
        }
    }
}

internal fun conversationLockedMessage(device: RemoteDesktop?, online: Boolean, confirming: Boolean = false): String? = when {
    !online -> "网络未连接，无法继续对话"
    device == null -> null
    device.blockReason == "DEVICE_RETIRED" -> "电脑已移除"
    !device.remoteEnabled || device.blockReason == "REMOTE_DISABLED" -> "电脑端已关闭远控，无法继续对话"
    device.blockReason != null -> "当前电脑暂不可用"
    confirming -> "正在确认电脑连接状态"
    device.connectionStatus == "offline" -> "设备离线，无法继续对话"
    !device.isOnline -> "连接状态未知"
    device.isSyncOnly -> "未开启远程控制，无法继续对话"
    else -> null
}
