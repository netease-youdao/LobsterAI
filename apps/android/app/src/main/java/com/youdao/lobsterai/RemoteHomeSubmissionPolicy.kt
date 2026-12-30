package com.youdao.lobsterai

/** Local preflight only: it never submits, clears a draft or retries a command. */
internal object RemoteHomeSubmissionPolicy {
    fun fileScope(cloud: Boolean, device: RemoteDesktop?, availability: DesktopTaskAvailability?): String? = when {
        cloud && device?.isSyncOnly == true -> "本次在云端运行。当前电脑仅同步，云端不能直接读取电脑文件。"
        cloud -> "本次在云端运行。请上传需要使用的本地文件。"
        device != null && (!device.hasReadAccess || !device.grantActive) -> "此电脑尚未授权手机执行任务，请先确认远控权限。"
        device?.isSyncOnly == true -> "此电脑仅同步历史，开启手机远控后才能执行任务。"
        availability == DesktopTaskAvailability.READY -> "本次在所选电脑运行。请上传需要使用的手机文件。"
        device != null && !device.hasControlAccess -> "此电脑尚未授权手机执行任务，请先确认远控权限。"
        else -> null
    }

    fun desktopDestination(environment: String, owner: String?, screen: String, generation: Int,
                           deviceId: String?, revision: Int): String =
        "computer:$environment:$owner:$screen:$generation:$revision:${deviceId.orEmpty()}"

    fun currentTarget(expected: RemoteDesktop, selected: RemoteDesktop?, networkAvailable: Boolean,
                      connectionStale: Boolean, canSendText: Boolean): Boolean =
        networkAvailable && !connectionStale && canSendText && selected?.id == expected.id &&
            selected.grantId == expected.grantId && selected.availableForHomeTask

    fun connectionError(
        networkAvailable: Boolean,
        hasDevice: Boolean,
        deviceOnline: Boolean,
        connectionStale: Boolean,
    ): String? = when {
        !networkAvailable -> "网络未连接，请检查网络连接后重试。"
        !hasDevice -> "请先连接并选择一台可远程控制的电脑。"
        !deviceOnline -> "电脑未连接，请确认电脑在线并重新连接后重试。"
        connectionStale -> "暂时无法连接电脑，请检查电脑连接后重试。"
        else -> null
    }
}
