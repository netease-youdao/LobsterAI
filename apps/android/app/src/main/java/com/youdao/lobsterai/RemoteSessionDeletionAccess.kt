package com.youdao.lobsterai

/** Mobile deletion is independent of message projection and desktop presence. */
internal enum class RemoteSessionDeletionAccess(
    val reason: String,
    val unavailableMessage: String?,
    val diagnosticEvent: DiagnosticEvent,
) {
    AVAILABLE("available", null, DiagnosticEvent.REMOTE_DELETION_AVAILABLE),
    NETWORK_UNAVAILABLE("network_unavailable", "网络不可用，联网后可删除。", DiagnosticEvent.REMOTE_DELETION_NETWORK_UNAVAILABLE),
    SERVICE_LOADING("service_loading", "正在连接服务，暂时无法删除。", DiagnosticEvent.REMOTE_DELETION_SERVICE_LOADING),
    SERVICE_UNSUPPORTED("service_unsupported", "当前服务暂不支持从手机删除任务。", DiagnosticEvent.REMOTE_DELETION_SERVICE_UNSUPPORTED),
    SERVICE_DISABLED("service_disabled", "服务暂未开放任务删除。", DiagnosticEvent.REMOTE_DELETION_SERVICE_DISABLED),
    DEVICE_UNAVAILABLE("device_unavailable", "电脑信息暂不可用，无法确认删除权限。", DiagnosticEvent.REMOTE_DELETION_DEVICE_UNAVAILABLE),
    DEVICE_UNSUPPORTED("device_unsupported", "当前电脑暂不支持从手机删除任务。", DiagnosticEvent.REMOTE_DELETION_DEVICE_UNSUPPORTED),
    CONTROL_DENIED("control_denied", "没有这台电脑的任务控制权限，无法删除。", DiagnosticEvent.REMOTE_DELETION_CONTROL_DENIED),
    BASELINE_UNAVAILABLE("baseline_unavailable", "任务的删除校验信息尚未同步，暂时无法删除。", DiagnosticEvent.REMOTE_DELETION_BASELINE_UNAVAILABLE),
    CONTROL_VERSION_UNAVAILABLE("control_version_unavailable", "任务的控制信息尚未同步，暂时无法删除。", DiagnosticEvent.REMOTE_DELETION_CONTROL_VERSION_UNAVAILABLE),
}

/** Only booleans are retained: diagnostics cannot expose task/account content or identities. */
internal data class RemoteSessionDeletionCheck(
    val networkAvailable: Boolean,
    val serviceLoaded: Boolean,
    val serviceSupported: Boolean,
    val serviceAvailable: Boolean,
    val deviceFound: Boolean,
    val deviceSupported: Boolean,
    val controlAccess: Boolean,
    val baselinePresent: Boolean,
    val controlVersionPresent: Boolean,
) {
    val access: RemoteSessionDeletionAccess get() = when {
        !networkAvailable -> RemoteSessionDeletionAccess.NETWORK_UNAVAILABLE
        !serviceLoaded -> RemoteSessionDeletionAccess.SERVICE_LOADING
        !serviceSupported -> RemoteSessionDeletionAccess.SERVICE_UNSUPPORTED
        !serviceAvailable -> RemoteSessionDeletionAccess.SERVICE_DISABLED
        !deviceFound -> RemoteSessionDeletionAccess.DEVICE_UNAVAILABLE
        !deviceSupported -> RemoteSessionDeletionAccess.DEVICE_UNSUPPORTED
        !controlAccess -> RemoteSessionDeletionAccess.CONTROL_DENIED
        !baselinePresent -> RemoteSessionDeletionAccess.BASELINE_UNAVAILABLE
        !controlVersionPresent -> RemoteSessionDeletionAccess.CONTROL_VERSION_UNAVAILABLE
        else -> RemoteSessionDeletionAccess.AVAILABLE
    }
    val isAvailable: Boolean get() = access == RemoteSessionDeletionAccess.AVAILABLE
    val diagnosticMessage: String get() =
        "deletion_access reason=${access.reason} network_available=$networkAvailable " +
            "service_loaded=$serviceLoaded service_supported=$serviceSupported service_available=$serviceAvailable " +
            "device_found=$deviceFound device_supported=$deviceSupported control_access=$controlAccess " +
            "baseline_present=$baselinePresent control_version_present=$controlVersionPresent"

    companion object {
        fun evaluate(
            networkAvailable: Boolean, capabilities: RemoteControlCapabilities?,
            device: RemoteDesktop?, session: RemoteSessionSummary,
        ) = RemoteSessionDeletionCheck(
            networkAvailable = networkAvailable,
            serviceLoaded = capabilities != null,
            serviceSupported = capabilities?.capabilities?.contains("session_delete_v1") == true,
            serviceAvailable = capabilities?.sessionDeletion?.available == true,
            deviceFound = device?.id == session.deviceId,
            deviceSupported = device?.capabilities?.contains("session_delete_v1") == true,
            controlAccess = device?.hasControlAccess == true && device.grantActive && device.hasReadAccess,
            // Never invent a deletion guard or substitute controlVersion for it.
            baselinePresent = session.deletionGuard != null,
            controlVersionPresent = session.controlVersion != null,
        )
    }
}
