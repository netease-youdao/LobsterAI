package com.youdao.lobsterai

/** Display-only state: never changes the selected computer or its stored preferences. */
internal data class HomeDevicePresentation(
    val title: String,
    val status: String,
    val isOnline: Boolean,
) {
    companion object {
        fun from(device: RemoteDesktop?, language: AppLanguage, loading: Boolean = false,
                 error: String? = null): HomeDevicePresentation {
            if (device == null) {
                val title = when {
                    loading -> "正在查找设备"
                    error != null -> "设备加载失败"
                    else -> "暂无设备"
                }
                return HomeDevicePresentation(L10n.source(title, language), error.orEmpty(), false)
            }
            val trimmedTitle = device.displayName.trim()
            // RemoteDesktop's default display name is a Chinese source literal.
            // Translate only that fallback; preserve actual device and host names.
            val title = if (trimmedTitle.isEmpty() || (device.name.isBlank() && device.hostName == null)) {
                L10n.source("未命名电脑", language)
            } else trimmedTitle
            val status = when (device.connectionStatus) {
                "online" -> L10n.source("在线", language)
                "offline" -> L10n.source("电脑离线", language)
                else -> L10n.source("状态未知", language)
            }
            return HomeDevicePresentation(title, status, device.isOnline)
        }
    }
}
