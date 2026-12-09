package com.youdao.lobsterai

/** Source strings are translated at presentation time, including after language changes. */
internal enum class MediaPermissionNotice(val title: String, val message: String) {
    CAMERA("无法打开相机", "未获得相机权限，请在系统设置中允许 LobsterAI 使用相机。\n\n" + MediaPermissionPurpose.CAMERA),
    MICROPHONE("语音输入不可用", MobileAsrFailure.MICROPHONE_PERMISSION_DENIED.userMessage + "\n\n" + MediaPermissionPurpose.MICROPHONE),
}

/** Shared purpose copy for permission notices and the privacy settings page. */
internal object MediaPermissionPurpose {
    const val CAMERA = "用于聊天中拍摄和发送照片，支持 AI 图片分析处理、图片文字提取和内容总结。"
    const val MICROPHONE = "用于语音输入，将你口述的内容通过在线语音识别转换为文字，供 AI 助手理解和处理。"
    const val PHOTOS = "用于聊天中发送照片或视频，供 AI 助手分析处理，以及添加问题反馈截图。"
}
