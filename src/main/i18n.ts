/**
 * Lightweight i18n module for the Electron main process.
 *
 * Mirrors the renderer's i18nService pattern but runs in Node (no DOM/window).
 * Keeps only the small subset of keys needed by main-process code
 * (tray menu, session titles, etc.).
 *
 * Usage:
 *   import { t, setLanguage } from './i18n';
 *   setLanguage('en');
 *   const label = t('trayShowWindow'); // "Open LobsterAI"
 *   const msg = t('imMissingCredentials', { fields: 'appId, appSecret' });
 */

import { messageEditTranslations } from '../shared/cowork/messageEdit';
import { modelGatewayTranslations } from '../shared/cowork/modelGateway';
import { desktopCompanionTranslations } from '../shared/desktopCompanion/copy';
import { imCommandTranslations } from '../shared/im/commandCopy';
import { imageEditingTranslations } from '../shared/imageEditing/copy';
import { mediaTranslations } from '../shared/media/copy';
import { neteaseMailTranslations } from '../shared/neteaseMail/copy';
import { modelContextWindowTranslations } from '../shared/providers/contextWindowCopy';
import { remoteAgentSettingsTranslations } from '../shared/remote/agentSettingsCopy';
import { remoteAnnotationTranslations } from '../shared/remote/annotationCopy';

export type LanguageType = 'zh' | 'en';

const translations: Record<LanguageType, Record<string, string>> = {
  zh: {
    coworkEditRepeatedFailure: '相同的编辑已连续失败，本轮已暂停。请核对文件中的目标文字，然后在对话中继续。',
    coworkEditNoProgress: '文件反复回到了相同状态，本轮编辑已暂停。请查看当前文件，在对话中说明还需修改的部分后继续。',
    coworkOutputNoProgress: '模型续写时再次达到输出上限，仍未生成答复，本轮已停止。',
    coworkOutputLimitReached: '本轮已达到输出上限，已生成的内容会保留。发送“继续”可接着生成。',
    remoteDecisionDesktopTitle: '需要确认操作',
    remoteDecisionDesktopSummary: '请在电脑查看完整操作并处理。',
    remoteDecisionReadDirectoryTitle: '查看当前工作目录',
    remoteDecisionReadDirectorySummary: '显示工作区「{workspace}」的当前目录。',
    remoteDecisionDeleteScriptTitle: '确认运行脚本（含文件删除操作）',
    remoteDecisionScriptTitle: '确认运行命令',
    remoteDecisionRunScript: '仅本次允许在以下目录运行所列完整命令。',
    remoteDecisionEscalatedScript: '仅本次允许放宽沙箱限制，在以下目录运行所列完整命令。',
    remoteDecisionFileWriteTitle: '确认写入文件',
    remoteDecisionFileWrite: '仅本次允许创建或覆盖以下文件。',
    remoteDecisionEscalatedFileWrite: '仅本次允许放宽沙箱限制，创建或覆盖以下文件。',
    remoteDecisionFileEditTitle: '确认修改文件',
    remoteDecisionFileEdit: '仅本次允许修改以下文件。',
    remoteDecisionEscalatedFileEdit: '仅本次允许放宽沙箱限制，修改以下文件。',
    remoteDecisionApplyPatchTitle: '确认应用文件补丁',
    remoteDecisionApplyPatch: '仅本次允许应用以下文件补丁。',
    remoteDecisionEscalatedApplyPatch: '仅本次允许放宽沙箱限制，应用以下文件补丁。',
    remoteDecisionPreviewTruncated: '…（共 {chars} 字符，完整内容请在电脑查看）',
    remoteDecisionTrashTitle: '确认移入废纸篓',
    remoteDecisionTrashTimestampSummary: '将 {source} 移入废纸篓。如果重名，目标文件名会加上时分秒，仍重名时可能覆盖。随后将列出桌面上的 {extension} 文件。仅本次有效。',
    remoteDecisionTrashSummary: '仅本次允许 Bash 在工作区外操作，将 {source} 移入废纸篓。废纸篓中的同名文件可能被覆盖。',
    remoteDecisionDesktopFileDeletionSummary: '永久删除桌面文件 {target}，不移入废纸篓，可能无法恢复。命令可能在删除后检查该路径。仅允许本次执行。',
    remoteDecisionDeletionTitle: '确认删除文件',
    remoteDecisionDeletionSummary: '工作区：{workspace}\n删除目标：{targets}\n{recursive}直接删除，不移入废纸篓，可能无法恢复。仅允许本次执行。',
    remoteDecisionRecursiveWarning: '包含目录及其全部子项。',
    remoteDecisionTargetSeparator: '、',
    remoteDecisionNetworkTitle: '确认网络访问',
    remoteDecisionNetworkSummary: 'Codex 请求本次访问 {origin}。\n允许后当前操作可向该主机发送或读取数据。仅允许本次访问。',
    agentSettingsApprovalTitle: '确认修改助手设置',
    agentSettingsApprovalDescription: '{section}将发生以下变更（− 删除，+ 新增）：\n{preview}\n仅允许本次修改。',
    agentSettingsSection_identity: '助手身份',
    agentSettingsSection_memory: '助手记忆',
    agentSettingsSection_userProfile: '关于你',
    quarantineRecoveryTitle: '任务安全恢复',
    quarantineRecoveryDescription: '归属无法确认的任务保持隔离，不会自动重新执行。可查看日志，并停止本次应用运行中已确认属于当前账号的隔离任务。',
    quarantineRecoveryCount: '当前可安全提交停止请求的任务：{count}。此处不显示隔离会话的内容。',
    quarantineRecoveryClose: '关闭',
    quarantineRecoveryStop: '停止这些任务',
    quarantineRecoverySubmitted: '已提交 {count} 个停止请求。',
    quarantineRecoverySafety: '停止请求不代表引擎已确认结束。隔离状态与原始执行证据保持不变；未验证的任务请联系支持处理。',
    startupRecoveryTitle: '启动未完成',
    startupRecoveryDescription: '本地数据或运行状态未能完成安全初始化。请查看日志并重启应用；如果仍无法启动，请联系支持处理。',
    startupRecoverySafety: '现有数据已保留，任务不会从此窗口重新执行。请勿删除数据库或重置账号归属来绕过此问题。',
    startupRecoveryRestart: '重启应用',
    startupRecoveryLogs: '显示日志文件',
    startupRecoveryQuit: '退出应用',
    ownershipCurrentAccount: '当前账号',
    ownershipPersonalScope: '个人空间',
    ownershipEnterpriseScope: '企业空间',
    ownershipOperationBusy: '任务正在处理其他操作，请稍后重试。',
    agentAccessUnavailable: '当前账号无法访问此 Agent。',
    remoteRestoredHistoryReadOnly: '此会话是从备份恢复的只读历史。请新建会话继续工作。',
    libraryFileUnavailable: '文件不可用或当前账号无权访问。',
    agentIdentityReused: '此 Agent 标识已使用，请重新创建。',
    agentDefaultProtected: '默认 Agent 无法删除。',
    agentForeignSessions: '此 Agent 关联其他账号或归属待确认的任务，无法删除。',
    agentDeleteBusy: '此 Agent 仍有运行中任务或待核对的操作，请结束并完成同步后再删除。',
    agentAccountChanged: '账号已切换，请重新操作。',
    remoteExecutionFailed: '任务执行异常，请在电脑查看详情。',
    remoteModelConnectionInterrupted: '与模型服务的连接中断，请检查电脑网络后重试。',
    sessionDeletionStopUnconfirmed: '尚未确认任务已停止，暂未删除。请稍后重试。',
    sessionDeletionTargetChanged: '任务已变化，请刷新后重新确认删除。',
    coworkSessionCommandBusy: '当前任务正在处理其他操作，请稍后重试。',
    remoteSessionRecoveryRequired: '模型设置尚未确认，请稍后重试。如果更新仍未完成，可重启桌面应用后重试。原任务不会自动重新执行。',
    remoteTurnStillActive: '上轮回复已结束，仍有待处理的消息或子任务。本次消息未发送，请稍后重试。',
    remoteTurnRecoveryRequired: '上轮任务的执行状态尚未确认。本次操作未生效，请稍后重试。原任务不会自动重新执行。',
    remotePermissionRequired: '需要操作确认',
    remoteReviewOnDesktop: '请在电脑端查看并确认此操作。',
    remoteSecureStorageUnavailable: '系统安全存储暂不可用，恢复后将重新检查远程连接。',
    remoteIdentityUnreadable: '本机远程凭据无法读取。原有本地数据已保留，可在设备管理中重新检查或重新生成本机凭据。',
    remoteIdentityInvalid: '本机远程凭据校验失败。原有本地数据已保留，可在设备管理中重新检查或重新生成本机凭据。',
    remoteLocalStorageUnavailable: '无法访问本机远程凭据文件，请检查文件权限和磁盘后重新检查。',
    remoteInitializationUnavailable: '本机远程模块未能初始化，请重新检查或联系技术支持。',
    ...messageEditTranslations.zh,
    ...modelGatewayTranslations.zh,
    mcpOAuthPageBrand: 'LobsterAI',
    mcpOAuthPageContext: '连接器授权',
    mcpQichachaTitle: '连接企查查',
    mcpQichachaDenied: '企查查未授予访问权限，请重新连接。',
    mcpQichachaSuccess: '企查查授权成功',
    mcpQichachaSuccessHint: '现在可以回到 LobsterAI 查询企业数据。',
    mcpQichachaCloseNow: '立即关闭',
    mcpQichachaAutoClose: '{seconds} 秒后自动关闭',
    mcpQichachaClosed: '企查查连接尚未完成。请重新连接，并等待授权窗口自动关闭。',
    mcpQichachaConfigChanged: '企查查配置已发生更改，请重新连接。',
    mcpQichachaPageFailed: '无法加载企查查授权页，请检查网络后重新连接。',
    mcpQichachaSyncFailed: '企查查授权已保存，本机引擎尚未确认配置。请重新同步连接器配置。',
    mcpQichachaTimeout: '未能在 5 分钟内完成企查查授权，请重新连接。',
    wecomExternalTokenExpired: '企业微信正在使用环境变量 WECOM_CLI_ACCESS_TOKEN。请移除该配置并重启应用，再扫码授权。',
    wecomScanIncomplete: '扫码授权未完成，请重试。',
    mcpNotionOAuthPageTitle: '已收到 Notion 授权',
    mcpNotionOAuthPageClose: '你可以关闭此页，',
    mcpNotionOAuthPageReturn: '返回 LobsterAI 查看连接状态。',
    modelPresetBalanced: '快速',
    modelPresetUltimate: '旗舰',
    modelPresetPricingHint: '按候选模型权重选择，当前会话保持固定。实际积分按底层模型扣费。',
    modelPresetLoginRequired: '请登录后选择模型模式。',
    modelPresetInvalidSession: '无效的聊天模型模式或会话。',
    modelPresetSessionBusy: '请等待当前回复结束后再切换模型。',
    modelPresetModelMismatch: '实际模型与所选模型不一致，请重新选择。',
    modelPresetAccountChanged: '账号已切换，请重新选择模型。',
    coworkLegacyContinuationUnavailable: '暂时无法确认旧任务已停止。请稍后重试，或新建任务继续。',
    coworkLegacyContinuationNote: '已保留历史并继续。上一轮的执行结果未确认，原请求未重新发送。',
    coworkHistoryRecoveryTitle: '从历史继续的任务',
    coworkHistoryRecoveryChanged: '原任务状态已更新，请重新打开任务后重试。',
    coworkSessionAdmissionFailed: '会话未能启动，请检查模型或运行环境后重试。',

    ...desktopCompanionTranslations.zh,
    ...imCommandTranslations.zh,
    ...mediaTranslations.zh,
    ...neteaseMailTranslations.zh,
    ...modelContextWindowTranslations.zh,
    ...imageEditingTranslations.zh,
    ...remoteAnnotationTranslations.zh,
    ...remoteAgentSettingsTranslations.zh,
    browserPasskeyChooseAccountTitle: '使用通行密钥',
    browserPasskeyChooseAccountMessage: '选择用于登录 {site} 的账号',
    browserPasskeyUnnamedAccount: '已保存的账号',
    browserPasskeyCancel: '取消',
    xaiAuthMigrationPending: '请等待 AI 引擎完成认证数据升级后，再更改 xAI 登录；若升级失败，请先修复引擎。',
    xaiAuthStoreFailed: '无法访问 xAI 认证存储，请检查 AI 引擎状态后重试。',
    dshPermissionPending: '权限设置尚待本机引擎确认。',
    dshStopAwaitingConfirmation: '上一个任务的停止结果仍待本机引擎确认。',
    openClawAccountRecoveryPending: '正在恢复 AI 引擎…',
    openClawAccountRecoveryStopping: '正在停止 AI 引擎…',
    openClawAccountRecoveryAuthPending: '正在更新登录状态…',
    openClawAccountRecoveryPreparing: '正在准备 AI 引擎配置…',
    openClawAccountRecoveryStarting: '正在启动 AI 引擎并加载插件…',
    openClawAccountRecoveryConfirming: '正在确认 AI 引擎配置并恢复连接…',
    openClawAccountRecoveryRetrying: '正在自动重试恢复 AI 引擎…',
    openClawAccountRecoveryFailed: 'AI 引擎恢复失败：{error}',
    openClawStartupMigrationFailed: 'AI 引擎状态升级失败：{error}',
    openClawPluginVerificationFailed: 'AI 引擎插件校验失败，已停止自动重启。请处理以下插件错误后重试：\n{error}',
    openClawStartupMigrationRefused: 'AI 引擎启动迁移未完成，已停止自动重启。请先处理以下旧数据，再重启 AI 引擎：\n{error}',
    openClawStartupCompatibilityRepairing: '正在备份并修复旧版引擎状态…',
    openClawRepairCommandTimeout: '修复命令 {command} 等待 {seconds} 秒后超时，修复已停止。诊断记录：{path}',
    openClawRepairCommandFailed: '修复命令 {command} 未完成。诊断记录：{path}',
    openClawDreamingStateRepairing: '正在备份并处理旧版记忆状态…',
    openClawRuntimeFilesMissing: 'AI 引擎运行文件缺失或无法读取，已停止启动。请退出应用，使用包含修复的最新安装包覆盖安装后重试。',
    openClawLoopbackBlocked: '本机连接自检失败（{code}），已暂停启动 AI 引擎。',

    // Tray menu
    trayShowWindow: '打开 LobsterAI',
    trayNewTask: '新建任务',
    trayViewCompletedTask: '查看完成的任务',
    trayCompletedTaskTooltip: 'LobsterAI - {count} 个任务已完成',
    traySettings: '设置',
    trayQuit: '退出',

    // Quit confirmation (native dialog shown on user-initiated quit)
    appQuitConfirmTitle: '退出 LobsterAI？',
    appQuitConfirmDetail: '退出后，定时任务和 IM 回复将暂停。',
    appQuitConfirmUnsafeMarkdown: '有文档修改尚未保存，也尚未备份。退出后这些修改将丢失。请取消退出，返回文档保存修改。',
    appQuitConfirmQuit: '退出',
    appQuitConfirmCancel: '取消',
    taskCompletionNotificationTitle: '任务已完成',
    taskCompletionNotificationBody: '有任务已完成，点击查看结果',
    taskCompletionOverlayDescription: '有任务已完成',
    permissionNotificationTitle: '等待你的确认',
    permissionNotificationBody: 'Agent 请求执行 {toolName}，等待你的确认',
    permissionNotificationBodyGeneric: 'Agent 请求执行操作，等待你的确认',
    questionNotificationTitle: '等待你的回答',
    questionNotificationBody: '需要你回答问题后才能继续',
    browserCredentialApprovalHeader: '保存的登录信息',
    browserCredentialApprovalTitle: '允许 Agent 自动登录',
    browserCredentialApprovalSubtitle: 'LobsterAI 将在隔离页面中填写，密码不会提供给 Agent。',
    browserCredentialApprovalQuestion: '是否允许 Agent 使用账号 {username} 登录 {origin}？',
    browserCredentialApprovalReason: 'Agent 给出的原因：{reason}',
    browserCredentialApprovalAllow: '允许并继续',
    browserCredentialApprovalAllowDescription: '自动填写已保存的账号密码并继续当前任务',
    browserCredentialApprovalDeny: '拒绝',
    browserCredentialApprovalDenyDescription: '不使用保存的登录信息',
    browserCredentialSelectionQuestion: '选择允许 Agent 用于登录 {origin} 的账号',
    browserCredentialSelectionTitle: '选择登录账号',
    browserCredentialSelectionSubtitle: '选定后，LobsterAI 将自动完成账号密码填写。',
    browserCredentialSelectionDescription: '使用该账号继续登录',
    contextMenuCut: '剪切',
    contextMenuCopy: '复制',
    contextMenuPaste: '粘贴',
    contextMenuSelectAll: '全选',
    agentBrowserMenuScreenshot: '截图',
    agentBrowserMenuNewBlankPage: '空白页',
    agentBrowserMenuZoom: '缩放',
    agentBrowserMenuZoomOut: '缩小',
    agentBrowserMenuResetZoom: '重置为 100%',
    agentBrowserMenuZoomIn: '放大',
    agentBrowserMenuClearCookies: '清除 Cookie',
    agentBrowserMenuClearCache: '清除缓存',
    agentBrowserMenuUnavailable: '浏览器窗口当前不可用。',
    agentBrowserMenuOpenFailed: '无法打开浏览器菜单。',
    agentBrowserZoomFailed: '调整浏览器缩放失败。',

    // Session titles (created by ChannelSessionSync)
    coworkDefaultSessionTitle: '新对话',
    dshExternalSessionDefaultTitle: 'DSH 会话',
    coworkUnsentRetryUnavailable: '这条消息的状态已变化，请查看当前对话。',
    coworkEditUnsupported: '历史消息已改为从该消息新建分支会话，不再支持原地覆盖编辑。',
    coworkWorkspaceChangesTitle: '工作区变更',
    cronSessionPrefix: '定时',
    scheduledPreviousRunUnconfirmed: '上次运行仍待确认，请稍后再试。',
    scheduledConversationBusy: '此定时任务的会话正在运行，请等待当前对话完成后再试。',
    heartbeatUsageTitle: '后台心跳检查',
    heartbeatUsagePurpose: '检查后台事件和异步任务完成状态',
    channelPrefixFeishu: '飞书',
    channelPrefixDingtalk: '钉钉',
    channelPrefixWecom: '企微',
    channelPrefixNim: '云信',
    channelPrefixWeixin: '微信',
    channelPrefixNeteaseBee: '小蜜蜂',
    channelPrefixEmail: '邮件',

    // Timeout hint
    taskTimedOut: '[任务超时] 任务因超过最大允许时长而被自动停止。你可以继续对话以从中断处继续。',

    // Thinking-only hint
    taskThinkingOnly:
      '[模型未输出内容] 模型已完成思考但未生成可见回复。你可以继续对话，让模型重新输出结果。',
    taskOutputTruncated:
      '[输出未完成] 模型已达到本次输出长度上限。部分结果已保留，但任务未确认完成；你可以继续对话以从中断处继续。',

    // Feishu bot install
    feishuVerifyCredentialsFailed: '凭证验证失败，请检查 App ID 和 App Secret 是否正确',
    feishuVerifyFailed: '验证失败',

    // Cowork working directory checks
    workspaceSessionUnavailable: '无法使用此会话的工作目录，请检查当前账号和会话状态。',
    workspaceDirectoryInvalid: '工作目录无效，请重新选择文件夹。',
    workspaceDirectoryMissing: '找不到文件夹，请检查磁盘连接或重新选择文件夹。',
    workspaceDirectoryPermissionDenied: '权限不足，请检查文件夹的访问权限。',
    workspaceDirectoryOutsideRoot: '只能浏览当前工作目录内的文件夹。',
    workspaceDirectoryReadFailed: '无法读取文件夹，请检查工作目录后重试。',
    workspaceCreateDocumentFailed: '无法新建文档，请检查工作目录后重试。',
    coworkWorkingDirectoryMissing:
      '工作目录不可用：{path}。外接磁盘可能未连接，或文件夹已被移动、重命名或删除。请重新连接磁盘或恢复该文件夹，或改用其他文件夹。',
    coworkWorkingDirectoryNotFolder: '所选工作目录是文件而不是文件夹：{path}。请选择其他文件夹。',
    coworkWorkingDirectoryDriveRoot: '不能将磁盘根目录用作工作目录（{path}）。请选择其中的子文件夹，例如：{example}',

    // Cowork error messages (shared with renderer via classifyErrorKey)
    coworkErrorAuthInvalid: 'API 密钥无效或已过期，请检查配置。',
    coworkErrorSubagentSummaryFailed: '子任务已完成，但主 Agent 未能恢复汇总。请继续对话以重试汇总。',
    coworkSessionModelOverrideUnavailable:
      '此对话选择的模型 {model} 已不可用（服务商或模型已被移除或停用），已切换回 Agent 默认模型。',
    coworkErrorLobsterAILoginExpired: '登录状态已过期，请重新登录后继续使用 LobsterAI 套餐模型。',
    coworkErrorOAuthInvalid: 'OAuth 授权已失效或权限不足，请重新授权后重试。',
    coworkErrorModelAccessDenied: '当前账号无权访问该模型，请切换模型或检查服务商账号权限。',
    coworkErrorQuotaExhausted:
      '积分额度已用完，请升级套餐后继续使用。[立即升级/充值](https://lobsterai.youdao.com/portal#/pricing)',
    coworkErrorFreeQuotaExhausted:
      '积分额度已用完，请升级套餐后继续使用。[立即升级/充值](https://lobsterai.youdao.com/portal#/pricing)',
    coworkErrorEnterpriseMemberQuotaExhausted: '当前团队成员周期额度已用完。',
    coworkErrorEnterprisePoolExhausted: '当前团队积分池已用完。',
    coworkErrorEnterpriseCreditBatchesExpired: '当前团队积分批次已全部过期。',
    coworkErrorInsufficientBalance: 'API 余额不足，请充值后重试。',
    coworkErrorModelServiceUnavailable: '该模型服务暂不可用，请切换模型或稍后重试。',
    coworkErrorProviderCooldown: '模型凭据暂时处于冷却期，请稍后重试或切换其他服务商。',
    coworkErrorInputTooLong: '输入内容过长，超出模型上下文限制。',
    coworkErrorContextRecoveryFailed: '上下文超出模型限制，自动压缩未能恢复本轮，会话记录已保留。请缩短本次输入，或在新会话中分批发送。',
    coworkErrorContextOverflowCompactionFailed: '上下文超出当前窗口，且自动压缩摘要失败。请尝试切换更大的上下文窗口或模型、手动执行压缩，或新建会话并只保留关键结论。',
    coworkErrorContextOverflowStillTooLarge: '已自动压缩历史上下文，但本轮输入或文件内容仍超出当前上下文窗口。请缩短或分块提供大文件、切换更大的上下文窗口，或新建会话按路径分段读取。',
    coworkErrorMessageTooLarge:
      '本次消息过大，请减少附件、压缩图片或拆分提交。（单次整体需小于 30MB）',
    coworkErrorCouldNotProcessPdf: '无法处理 PDF 文件。',
    coworkErrorModelNotFound: '请求的模型不存在或不可用。',
    coworkGatewaySessionSyncTimeout: 'OpenClaw 引擎响应缓慢，消息尚未发送。请等待 1~2 分钟后重新发送；若频繁出现，请检查系统内存与磁盘占用，并将 LobsterAI 加入杀毒软件白名单。',
    coworkErrorTranscriptOversized: '该任务的历史记录过大。为保护 AI 引擎，本次消息未发送；请新建任务继续，原任务记录仍会保留。',
    coworkErrorGatewayHeapOutOfMemory: '本地 AI 引擎内存不足并已自动重启。当前任务可能过大，请等待恢复后在新任务中继续。',
    coworkErrorWorkspaceAliasRepointed: 'AI 引擎无法确认工作区目录：它被移动过，或被替换成了指向其他位置的链接，本次消息未发送。请恢复原来的目录或链接后重试；如果问题持续，请联系客服并附上日志。',
    coworkErrorGatewayDisconnected: 'AI 引擎连接中断，请重试。',
    coworkErrorServiceRestart: 'AI 引擎正在重启，请稍后重试。',
    coworkErrorGatewayDraining: 'AI 引擎正在重启中，请稍等片刻后重试。',
    openClawConfigApplyPending: 'OpenClaw 正在应用配置，请稍后重试。',
    openClawConfigApplyPendingForModel:
      '所选模型的最新设置尚未确认生效。请稍后重新发送；如有任务运行，配置会在任务结束后应用。',
    openClawConfigApplyOverdue:
      'OpenClaw 正在等待活动任务结束后应用配置。请完成或停止活动任务，然后重试。',
    openClawConfigApplyStalled: '最新配置在重启 AI 引擎后仍无法应用（{detail}）。',
    coworkErrorModelResponseTimeout: '模型响应超时，请稍后重试。',
    coworkErrorNetworkError: '网络连接失败，请检查网络设置。',
    coworkErrorNetworkErrorViaSystemProxy:
      '网络连接中断。你开启了“使用系统代理”，请求在经过代理软件转发时中断。请在代理软件里把 {host} 设为直连，或在设置中关闭“使用系统代理”后重试。',
    coworkErrorRateLimit: '请求过于频繁，请稍后再试。',
    coworkErrorModelOverloaded: '模型服务当前繁忙或容量不足，请稍后重试。',
    coworkErrorContentFiltered: '内容未通过安全审核，请修改后重试。',
    coworkErrorToolLoopBlocked:
      '检测到 AI 在重复执行同一个工具调用且没有新的进展（通常是在等待一个耗时较长的后台任务），本轮已被安全停止。后台任务可能仍在运行，可以继续发消息让 AI 接着处理。',
    coworkErrorModelStreamInterrupted:
      '回复过程中与模型服务的连接反复中断，已自动重连 {attempts} 次仍未成功。之前已完成的步骤都已保留，发送“继续”即可接着完成。',
    coworkErrorModelRoutedToPlan:
      '当前任务选择的模型是「{requested}」，但 AI 引擎把它解析成了套餐模型「{resolved}」。为避免误用套餐额度，这条消息没有发送。请重新选择模型后重试；如果仍然出现，请重启 LobsterAI。',
    coworkErrorRunUsedPlanModel:
      '这一轮本应使用你选择的「{requested}」，但 AI 引擎实际调用了套餐模型「{actual}」并且失败了，所以出现了套餐相关的报错。请重新选择模型后重试；如果仍然出现，请重启 LobsterAI。',
    coworkErrorOutputLimitReached:
      '模型单次回复达到了输出长度上限，任务没有完成。可以继续发消息让它从中断处接着做；如果反复出现，可以让它分段完成，比如分批写入文件、用脚本生成大段数据。',
    coworkErrorOutputLimitReachedWithSettings:
      '模型单次回复达到了输出长度上限，任务没有完成。可以继续发消息让它从中断处接着做；如果反复出现，可以在模型设置中调大「最大输出 Token」，或让它分段完成，比如分批写入文件、用脚本生成大段数据。',
    coworkErrorServerError: '服务端出现错误，请稍后重试。',
    coworkErrorEngineNotReady: 'AI 引擎正在启动中，请稍等几秒后重试。',
    serverModelMetadataUnavailable: '套餐模型信息暂不可用，请刷新后重试。',
    dshPluginLocalApprovalRequired: '此插件操作需要在桌面端使用工作区写入权限并单独确认。',
    dshPluginConfirmOperation: '该插件可能发送项目数据或调用外部模型并产生费用。请核对本次操作和参数。',
    dshPluginTasksRunning: '请等待任务结束后再重启并应用更新。',
    dshPluginStageFailed: '无法验证当前版本或准备候选版本。请确认插件已启用并正常运行，检查网络和磁盘空间后重试。',
    dshPluginChangeUnavailable: '当前无法修改插件，请先处理待生效的更新或退出基础模式。',
    dshPluginModelUnavailable: '所选插件模型（{model}）当前不可用，请检查对应插件状态或在模型选择器中切换其他模型。',
    serverModelRuntimeProfileUnsupported: '该套餐模型的任务兼容配置不受当前版本支持。',
    serverModelToolCallingUnavailable: '该模型尚未开放任务工具调用。',
    serverModelAgenticNotReady: '该模型正在进行任务能力验证，请稍后再试。',
    coworkErrorModelStreamEmptySseData:
      '模型流式响应格式异常：模型服务返回了空的 SSE data 帧。请稍后重试，或检查当前模型代理配置。',
    coworkErrorModelStreamOnlyEmptySseData:
      '模型流式响应一直为空：模型服务连续返回空的 SSE data 帧。请稍后重试，或检查当前模型代理配置。',
    coworkErrorUnknown: '任务执行出错，请重试。如果问题持续出现，请检查模型配置。',
    coworkBtwDisconnected: 'AI 引擎连接中断，顺便问问未能完成。',
    coworkBtwTimeout: '顺便问问等待回答超时，请重试。',
    coworkBtwInvalidResult: 'AI 引擎返回了无效的顺便问问结果。',
    coworkBtwFailed: '顺便问问回答失败，请重试。',
    coworkBtwRequestRequired: '会话、运行标识和问题不能为空。',
    coworkBtwInvalidIdentifier: '顺便问问的会话或运行标识无效。',
    coworkBtwQuestionRequired: '请输入顺便问问的问题。',
    coworkBtwSingleLine: '顺便问问暂时只支持单行问题。',
    coworkBtwResultTruncated: '（回答过长，已截断）',
    coworkBtwAlreadyPending: '当前对话已有一个正在回答的顺便问问。',
    coworkBtwRunConflict: '顺便问问的运行标识与现有任务冲突。',
    coworkBtwSessionNotFound: '找不到会话 {sessionId}。',
    coworkBtwUnavailable: '当前运行时暂不支持顺便问问。',
    coworkBtwSubmitFailed: '提交顺便问问失败。',
    coworkBtwNoPending: '找不到正在回答的顺便问问。',
    coworkBtwStopFailed: '停止顺便问问失败，请重试。',

    // Exec approval continuation
    execApprovalApproved: '用户已确认执行该命令，请检查执行结果并继续。',
    execApprovalDenied: '用户已拒绝执行该命令。',
    execApprovalsResolved: '操作审批已处理，请检查每项实际审批决定和工具结果后继续，不要重复执行已完成的操作。',
    approvalRequiresUpgrade: '审批记录由新版应用创建，请升级后处理。',
    approvalSubmitFailed: '审批提交失败：{message}',

    // Skill manager errors
    skillErrNoSkillMd: '来源中未找到 SKILL.md',
    skillChatAudit: '是否安装技能「{name}」？安全扫描风险等级为 {risk}。',
    skillChatInstallDisabled: '安装并保持禁用',
    skillChatInstall: '安装并启用',
    skillChatInstallPermission: '将选中的本地技能安装到当前实例的「我的技能」。',
    skillChatReadOnly: '只读会话无法安装技能。',
    agentRulesChatSavePermission: '将对话中确认的角色与规则保存到当前智能体专属的 SOUL.md，不会影响工作目录或其他智能体。',
    agentRulesChatReadOnly: '只读会话无法修改当前智能体的角色与规则。',
    deliverFileReadOnly: '只读会话无法写入或交付文件。',
    deliverFileOutsideWorkspace: '将文件交付到当前工作目录之外的位置（例如桌面）。',
    skillErrInvalidSource:
      '无效的技能来源。支持 owner/repo、仓库链接、npm 包名、ClawHub 链接或 GitHub tree/blob 链接。',
    skillErrClawhubNotFound: '在 ClawHub 上未找到该技能，请检查链接是否正确。',
    skillErrClawhubDownloadFailed: '从 ClawHub 下载技能失败，请稍后重试。',

    // Auth quota
    authPlanFree: '免费',
    authQuotaUnavailable: '会员与额度暂不可用',
    authPlanStandard: '标准',
    enterpriseAccountContextMismatchTitle: '团队身份已失效',
    enterpriseAccountContextMismatchMessage:
      '当前团队身份与登录凭证不一致。相关图片和视频任务已停止轮询，请重新登录或重新选择团队身份后再试。',
    enterpriseAccountContextMismatchConfirm: '知道了',
    terminalCloseTitle: '要关闭终端「{title}」吗？',
    terminalCloseDetail: '终端中可能有任务正在运行，关闭后将终止这些任务。',
    terminalKeep: '保留终端',
    terminalEnd: '结束并关闭',
    authAccountChanged: '登录账号已发生变化，请重试。',
    authLoginRequired: '请先登录后再试。',
    mediaTaskAccountMismatch: '该媒体任务属于其他账号，无法操作。',
    enterpriseMediaQuotaUnavailable: '当前团队的媒体生成额度暂不可用。',

    // Data migration dialogs
    dataMigrationBackupDialogTitle: '备份 LobsterAI 数据',
    dataMigrationRestoreDialogTitle: '导入 LobsterAI 数据备份',
    dataMigrationBackupArchiveFilter: 'LobsterAI 备份包',
    dataMigrationAllFilesFilter: '所有文件',
    dataMigrationBackupBlockedByActiveWorkloads:
      '当前有正在运行的 Agent 或定时任务，请停止或等待任务完成后再备份。',
    dataMigrationRestoreProgressTitle: '正在导入 LobsterAI 数据',
    dataMigrationRestoreProgressDesc: '正在恢复备份并校验数据，完成后应用会自动重启。',
    dataMigrationRestoreProgressWarning: '请不要关闭应用或重启电脑，否则可能中断本次数据迁移。',
    dataMigrationPhaseCheckingSpace: '正在检查磁盘剩余空间...',
    dataMigrationPhaseCreatingRollback: '正在为当前数据生成回滚备份...',
    dataMigrationPhaseExtracting: '正在解压并校验备份内容...',
    dataMigrationPhaseSanitizing: '正在重写路径并处理跨机配置...',
    dataMigrationPhaseApplying: '正在替换应用数据并校验完整性...',
    dataMigrationPhaseCompleted: '导入完成，正在重启应用...',

    decisionModelErrorInvalidEndpoint: '请输入有效的 HTTP 或 HTTPS 接口地址。',
    decisionModelErrorMissingModel: '请选择或填写模型 ID。',
    decisionModelDisplayName: '决策模型',

    // ── IM connectivity test messages ───────────────────────────────────
    // Common
    imMissingCredentials: '缺少必要配置项: {fields}',
    imFillCredentials: '请补全配置后重新测试连通性。',
    imAuthProbeTimeout: '鉴权探测超时',
    imAuthFailed: '鉴权失败: {error}',
    imAuthFailedSuggestion: '请检查 ID/Secret/Token 是否正确，且机器人权限已开通。',
    imChannelEnabledNotConnected: 'IM 渠道已启用但当前未连接。',
    imChannelEnabledNotConnectedSuggestion: '请检查网络、机器人配置和平台侧事件开关。',
    imChannelRunning: 'IM 渠道已启用且运行正常。',
    imChannelNotEnabled: 'IM 渠道当前未启用。',
    imChannelNotEnabledSuggestion: '请点击对应 IM 渠道胶囊按钮启用该渠道。',
    imNoInboundAfter2Min: '已连接超过 2 分钟，但尚未收到任何入站消息。',
    imNoInboundSuggestion: '请确认机器人已在目标会话中，或按平台规则 @机器人 触发消息。',
    imInboundDetected: '已检测到入站消息。',
    imGatewayJustStarted: '网关刚启动，入站活动检查将在 2 分钟后更准确。',
    imNoOutbound: '已收到消息，但尚未观察到成功回发。',
    imNoOutboundSuggestion: '请检查消息发送权限、机器人可见范围和会话回包权限。',
    imOutboundDetected: '已检测到成功回发消息。',
    imNoInboundForOutboundCheck: '尚未收到可用于评估回发能力的入站消息。',
    imRecentError: '最近错误: {error}',
    imRecentErrorConnectedSuggestion: '当前已连接，但建议修复该错误避免后续中断。',
    imRecentErrorDisconnectedSuggestion: '该错误可能阻断对话，请优先修复后重试。',
    imConfigIncomplete: '配置不完整',
    imUnknownPlatform: '未知平台。',

    // QQ
    imQqOpenClawHint: 'QQ 通过 OpenClaw 运行时运行，Bot 将在 OpenClaw Gateway 启动后自动连接。',
    imQqMentionHint: '频道中需 @机器人 触发对话，也支持私信和群聊。',
    imQqAuthPassed: 'QQ 鉴权通过（AccessToken 已获取）。',
    imEmailImapAuthPassed: 'IMAP 邮箱登录验证通过。',
    imEmailImapAuthFailed: 'IMAP 邮箱登录验证失败',
    imEmailWsAuthPassed: 'API Key 已配置。',
    imQqAccessTokenFailed: '获取 AccessToken 失败',
    imQqFillAppIdSecret: '请补全 AppID 和 AppSecret 后重新测试连通性。',
    imQqAuthFailed: 'QQ 鉴权失败: {error}',
    imQqCheckAppIdSecret: '请检查 AppID 和 AppSecret 是否正确，且机器人权限已开通。',

    // Telegram
    imTelegramMissingBotToken: '缺少必要配置项: botToken',
    imTelegramFillBotToken: '请补全 Bot Token 后重新测试连通性。',
    imTelegramAuthPassed: 'Telegram Bot 鉴权通过: @{username}',
    imTelegramAuthFailed: 'Telegram Bot 鉴权失败: {error}',
    imTelegramAuthFailedUnknown: '未知错误',
    imTelegramCheckToken: '请检查 Bot Token 是否正确。',
    imTelegramCheckTokenNetwork: '请检查 Bot Token 是否正确，且网络通畅。',
    imTelegramOpenClawHint:
      'Telegram 通过 OpenClaw 运行时运行，Bot 将在 OpenClaw Gateway 启动后自动连接。',

    // Discord
    imDiscordMissingBotToken: '缺少必要配置项: botToken',
    imDiscordFillBotToken: '请补全 Bot Token 后重新测试连通性。',
    imDiscordAuthPassed: 'Discord Bot 鉴权通过（Bot: {username}）。',
    imDiscordAuthFailed: 'Discord Bot 鉴权失败: {error}',
    imDiscordCheckTokenNetwork: '请检查 Bot Token 是否正确，且网络通畅。',
    imDiscordOpenClawHint:
      'Discord 通过 OpenClaw 运行时运行，Bot 将在 OpenClaw Gateway 启动后自动连接。',
    imDiscordGroupMention: 'Discord 群聊中仅响应 @机器人的消息。',

    // Feishu
    imFeishuFillAppIdSecret: '请补全 App ID 和 App Secret 后重新测试连通性。',
    imFeishuAuthPassed: '飞书鉴权通过（Bot: {botName}）',
    imFeishuAuthFailed: '飞书鉴权失败: {error}',
    imFeishuCheckAppIdSecret: '请检查 App ID 和 App Secret 是否正确。',
    imFeishuOpenClawHint:
      '飞书通过 OpenClaw 运行时运行，Bot 将在 OpenClaw Gateway 启动后自动连接。',
    imFeishuGroupMention: '飞书群聊中仅响应 @机器人的消息。',
    imFeishuGroupMentionSuggestion: '请在群聊中使用 @机器人 + 内容触发对话。',
    imFeishuEventSubscription: '飞书需要开启消息事件订阅（im.message.receive_v1）才能收消息。',
    imFeishuEventSubscriptionSuggestion: '请在飞书开发者后台确认事件订阅、权限和发布状态。',
    imFeishuAuthPassedWithBot: '飞书鉴权通过（Bot: {botName}）。',

    // DingTalk
    imDingtalkFillClientIdSecret: '请补全 Client ID 和 Client Secret 后重新测试连通性。',
    imDingtalkAuthPassed: '钉钉鉴权通过。',
    imDingtalkAuthFailed: '钉钉鉴权失败: {error}',
    imDingtalkCheckClientIdSecret:
      '请检查 Client ID 和 Client Secret 是否正确，且机器人权限已开通。',
    imDingtalkOpenClawHint:
      '钉钉通过 OpenClaw 运行时运行，Bot 将在 OpenClaw Gateway 启动后自动连接。',
    imDingtalkBotMembership: '钉钉机器人需被加入目标会话并具备发言权限。',
    imDingtalkBotMembershipSuggestion: '请确认机器人在目标会话中，且企业权限配置允许收发消息。',

    // WeCom
    imWecomFillBotIdSecret: '请补全 Bot ID 和 Secret 后重新测试连通性。',
    imWecomConnectionReplaced: '另一客户端已接管此机器人。如需在本机接管，请关闭并保存，再启用并保存。',
    imWecomInvalidCredentials: '企微拒绝了 Bot ID 或 Secret。请更新凭据并保存。',
    imWecomReconnecting: '暂时无法连接企微，正在自动重试。',
    imWecomDuplicateBot: '本机的「{name}」已启用同一 Bot ID。如需切换，请先关闭该机器人。',
    imWecomConfigReady: '企业微信配置已就绪（Bot ID: {botId}）。',
    imWecomOpenClawHint:
      '企业微信通过 OpenClaw 运行时运行，Bot 将在 OpenClaw Gateway 启动后自动连接。',
    imWecomConfigReadyOpenClaw: '企业微信配置已就绪（Bot ID: {botId}），通过 OpenClaw 运行。',

    // Weixin
    imWeixinNotEnabled: '微信渠道当前未启用。',
    imWeixinQrSessionExpired: '本次微信扫码已结束，请重新获取二维码。',
    imWeixinGatewayUnavailable: 'AI 引擎尚未连接，请启动引擎后重新扫码。',
    imWeixinQrInvalidResponse: '未能获取有效的微信二维码，请重试；若持续失败，请更新应用。',
    imWeixinQrScanReady: '请使用手机微信扫描二维码完成连接。',
    imWeixinQrConnected: '已成功连接到微信。',
    imWeixinQrAlreadyConnected: '该微信机器人已连接，无需重复绑定。',
    imWeixinQrExpired: '二维码已过期，请重新获取。',
    imWeixinQrTimeout: '扫码超时，请重试。',
    imWeixinQrAccountMissing: '微信登录成功但未返回账号信息，请重新扫码。',
    imWeixinQrTokenMissing: '微信登录未返回有效凭据，请重新扫码。',
    imWeixinQrVerifyRequired: '当前扫码触发了配对码校验，请稍后重新获取二维码重试。',
    imWeixinCredentialsMissing: '微信登录凭据缺失，请重新扫码连接。',
    imWeixinCredentialsExpired: '微信授权已过期，请重新扫码连接。',
    imWeixinRescanSuggestion: '请点击「重新扫码」完成微信授权，再点击保存生效。',
    imWeixinConnected: '微信渠道已连接到运行引擎。',
    imWeixinVoiceDownloadFailed: '语音下载失败，请重试或直接发送文字。',
    imWeixinVoiceTranscribeFailed: '语音识别失败，请重试或直接发送文字。',
    imWeixinCommandHelp: '/new 或 /reset：开始新会话，保留旧记录。\n/stop：停止当前回复。\n/help：查看命令。\n/goal：查看目标；/goal 目标内容：设置目标。',
    imWeixinNothingToStop: '当前没有待停止的回复。',
    imWeixinGoalStatus: '当前目标：{objective}（{status}）',
    imWeixinNoGoal: '当前会话没有目标。',
    imWeixinStopRequested: '已请求停止当前回复。',
    imWeixinStopUnavailable: '当前无法停止这条回复。',
    imNewSessionStarted: '新会话已创建。',
    imWeixinOwnerSessionTitle: '我的微信',
    imWeixinContactSessionPrefix: '微信联系人',
    imInputFile: '输入文件: {path}',
    imFileSendFailed: '文件「{name}」未能发出。',
    imFileDownloadFailed: '无法接收文件「{names}」，请重新发送。',
    imReplyFilesSent: '文件已发送',
    popoScheduleGroupUnavailable: '请在目标泡泡群里创建提醒，或在机器人私聊中指定它已接入的群号。',
    popoScheduleInvalidMention: '请提供要 @ 的泡泡账号邮箱或数字 AppID。',
    imReplyCompleted: '已完成',
    imReplyElapsed: '耗时 {seconds}s',
    imReplyThinking: '思考中…',
    imReplyStopped: '已停止回复',
    imImageDefaultPrompt: '请查看这张图片。',
    // IM approval relay
    imApprovalPromptHeader: '⚠️ 需要你的确认才能继续执行',
    imApprovalActionLabel: '操作：{action}',
    imApprovalReasonLabel: '说明：{reason}',
    imApprovalOnceOnlyHint: '此操作需逐次确认，请回复 1（本次允许）或 0（拒绝）。',
    imApprovalReplyHint: '请直接回复：\n• 1 或 同意 — 本次允许\n• 2 — 本会话允许此类操作\n• 0 或 拒绝 — 拒绝本次操作',
    imApprovalTimeoutFooter: '（{seconds} 秒内未回复将自动拒绝，也可在电脑端弹窗操作）',
    imApprovalAllowedOnceAck: '✅ 已允许本次操作，继续执行…',
    imApprovalAllowedSessionAck: '✅ 已允许本次会话中的此类操作，继续执行…',
    imApprovalDeniedAck: '❌ 已拒绝该操作。',
    imApprovalDeniedForModel: '用户在 IM 端拒绝了该操作。',
    imApprovalTimedOutNotice: '⏱️ 确认已超时，本次操作已自动拒绝。',
    imApprovalTimedOutForModel: 'IM 端确认超时（{seconds} 秒未回复），已自动拒绝该操作。',
    imApprovalResolvedOnDesktopNotice: 'ℹ️ 该操作已在电脑端处理。',
    imApprovalInvalidReplyReminder: '当前有待确认的操作，请回复 1（本次允许）、2（本会话允许此类操作）或 0（拒绝）。',
    imApprovalSupersededForModel: '该审批请求已被新的审批请求替代。',
    openClawConfigSyncFailed: 'AI 引擎配置同步失败，请重试。',
    imWeixinEnableSuggestion: '请启用微信渠道后重新测试连通性。',
    imWeixinConfigReady: '微信配置已就绪。',
    imWeixinOpenClawHint:
      '微信通过 AI 引擎运行，Bot 将在保存配置且引擎就绪后自动连接。',
    imWeixinConfigReadyOpenClaw: '微信配置已就绪。',

    // NIM
    imNimFillCredentials: '请补全 AppKey、Account 和 Token 后重新测试连通性。',
    imNimConfigReady: '云信配置已就绪（Account: {account}）。',
    imNimOpenClawHint: '云信通过 OpenClaw 运行时运行，Bot 将在 OpenClaw Gateway 启动后自动连接。',
    imNimP2pOnly: '云信 IM 当前仅支持 P2P（私聊）消息。',
    imNimP2pOnlySuggestion: '请通过私聊方式向机器人账号发送消息触发对话。',

    // Xiaomifeng
    imNeteaseBeeConfigReady: '小蜜蜂配置已就绪（Client ID: {clientId}）。',

    // POPO
    imPopoFillWebhookCredentials: '请补全 appKey、appSecret、token 和 aesKey 后重新测试连通性。',
    imPopoFillWsCredentials: '请补全 appKey、appSecret 和 aesKey 后重新测试连通性。',
    imPopoConfigReady: 'POPO 配置已就绪。',
    imPopoConnected: 'POPO 机器人已连接到 DSH 渠道。',
    imPopoPairingPrompt: '请在 LobsterAI 的此机器人设置中批准配对码 {code}，然后重新发送消息。',

    // Email Channel
    emailSettings: '邮件设置',
    emailInstance: '邮箱账号',
    addEmailInstance: '添加邮箱账号',
    emailInstanceName: '账号名称',
    emailInstanceNamePlaceholder: '例如：工作邮箱',
    emailAddress: '邮箱地址',
    emailAddressPlaceholder: 'user@example.com',
    emailPassword: '密码',
    emailPasswordPlaceholder: '邮箱密码或应用专用密码',
    emailApiKey: 'API Key',
    emailApiKeyPlaceholder: 'ck_live_xxxxxxxx',
    getApiKey: '获取 API Key',
    apiKeyHint: '点击「获取 API Key」按钮在浏览器中完成邮箱验证',
    emailTransportMode: '传输模式',
    emailTransportImap: 'IMAP/SMTP（传统模式）',
    emailTransportWs: 'WebSocket（安全模式，无需密码）',
    emailAgentBinding: '绑定 Agent',
    emailAgentBindingHint: '该邮箱的所有邮件对话将路由到选定的 Agent',
    emailAllowFrom: '允许的发件人（白名单）',
    emailAllowFromPlaceholder: 'user@example.com\n*.trusted-domain.com\n*@company.com',
    emailAllowFromHint: '支持通配符，每行一个。留空表示接受所有发件人。',
    emailAdvancedOptions: '高级选项',
    emailImapSmtpConfig: 'IMAP/SMTP 服务器配置',
    emailImapHost: 'IMAP Host',
    emailImapPort: 'IMAP Port',
    emailSmtpHost: 'SMTP Host',
    emailSmtpPort: 'SMTP Port',
    emailServerConfigHint: '留空则自动根据邮箱域名推断',
    emailReplyStrategy: '回复策略',
    emailReplyMode: '回复模式',
    emailReplyModeImmediate: '立即发送（流式，每个块一封邮件）',
    emailReplyModeAccumulated: '累积发送（流式，缓冲后一封邮件）',
    emailReplyModeComplete: '完成后发送（等待完整回复）',
    emailReplyTo: '回复范围',
    emailReplyToSender: '仅回复发件人',
    emailReplyToAll: '回复发件人 + 所有收件人',
    emailA2aConfig: 'Agent-to-Agent 配置',
    emailA2aEnabled: '启用 A2A',
    emailA2aAgentDomains: 'Agent 域名',
    emailA2aAgentDomainsPlaceholder: 'agents.example.com',
    emailA2aAgentDomainsHint: '允许进行 Agent 协作的域名，每行一个',
    emailA2aMaxTurns: 'A2A最大往返次数',
    emailConnectivityFailAlert: '连通性测试失败，请检查配置',
    emailConnected: '已连接',
    emailDisconnected: '未连接',
    emailSaveSuccess: '配置已保存',
    emailSaveError: '保存失败',
    emailValidationError: '配置验证失败',
    emailMaxInstancesExceeded: '最多支持 {count} 个邮箱账号',
    emailDuplicateEmail: '邮箱地址「{email}」重复',
    emailDuplicateInstanceId: '实例 ID「{id}」重复',
    emailInvalidEmail: '邮箱地址格式不正确',
    emailMissingPassword: '实例「{name}」使用 IMAP 模式但未填写密码',
    emailMissingApiKey: '实例「{name}」使用 WebSocket 模式但未填写 API Key',
    emailInvalidApiKey: '实例「{name}」的 API Key 格式不正确（应以 ck_ 开头）',
    emailGatewayRestarting: '正在重启 OpenClaw Gateway...',
    emailDeleteConfirm: '确定要删除邮箱账号「{name}」吗？',
    emailEnterValidEmailFirst: '请先填写有效的邮箱地址',
    emailVerifyInBrowserAndPaste: '请在浏览器中完成验证，然后将 API Key 粘贴回来',
    testConnection: '测试连接',
    emailTestSuccess: '连接测试成功！',
    emailTestFailed: '连接测试失败：{error}',

    htmlShareAccessModeUpdateFailed: '访问方式更新失败。',
    htmlShareStatusUpdateFailed: '分享开关更新失败。',
    nodeDeploymentAccessStatusApplyFailed: '服务已部署，但访问状态更新失败：{message}',

    'enterprise.updateBlocked': '版本更新由企业统一管理',
  },
  en: {
    coworkEditRepeatedFailure: 'The same edit failed repeatedly, so this turn was paused. Check the target text and send a message to continue.',
    coworkEditNoProgress: 'Edits repeatedly returned the file to the same state, so this turn was paused. Review the file and describe the remaining changes to continue.',
    coworkOutputNoProgress: 'The model reached the output limit again while continuing. This turn stopped without an answer.',
    coworkOutputLimitReached: 'This turn reached the output limit. Any output has been kept. Send “Continue” to resume.',
    remoteDecisionDesktopTitle: 'Confirm this action',
    remoteDecisionDesktopSummary: 'Review and respond to the full request on your computer.',
    remoteDecisionReadDirectoryTitle: 'Read current directory',
    remoteDecisionReadDirectorySummary: 'Show the current directory for workspace “{workspace}”.',
    remoteDecisionDeleteScriptTitle: 'Run a script that includes file deletion?',
    remoteDecisionScriptTitle: 'Run this command?',
    remoteDecisionRunScript: 'Allow the full command below to run once in this directory.',
    remoteDecisionEscalatedScript: 'Allow the full command below to run once with relaxed sandbox restrictions in this directory.',
    remoteDecisionFileWriteTitle: 'Confirm file write',
    remoteDecisionFileWrite: 'Allow creating or overwriting the file below once.',
    remoteDecisionEscalatedFileWrite: 'Allow creating or overwriting the file below once with relaxed sandbox restrictions.',
    remoteDecisionFileEditTitle: 'Confirm file edit',
    remoteDecisionFileEdit: 'Allow editing the file below once.',
    remoteDecisionEscalatedFileEdit: 'Allow editing the file below once with relaxed sandbox restrictions.',
    remoteDecisionApplyPatchTitle: 'Confirm file patch',
    remoteDecisionApplyPatch: 'Allow applying the file patch below once.',
    remoteDecisionEscalatedApplyPatch: 'Allow applying the file patch below once with relaxed sandbox restrictions.',
    remoteDecisionPreviewTruncated: '… ({chars} chars total; review full content on your computer)',
    remoteDecisionTrashTitle: 'Move to Trash?',
    remoteDecisionTrashTimestampSummary: 'Move {source} to Trash once. A name conflict adds the current time to the name. A second conflict may overwrite an item. Then list the {extension} files on the Desktop.',
    remoteDecisionTrashSummary: 'Allow Bash to operate outside the workspace once and move {source} to Trash. An existing item with the same name may be overwritten.',
    remoteDecisionDesktopFileDeletionSummary: 'Permanently delete the desktop file {target}. This bypasses Trash and may be irreversible. The command may check the path afterwards. Approval applies once.',
    remoteDecisionDeletionTitle: 'Confirm file deletion',
    remoteDecisionDeletionSummary: 'Workspace: {workspace}\nDelete: {targets}\n{recursive}Deletion bypasses Trash and may be irreversible. Approval applies once.',
    remoteDecisionRecursiveWarning: 'Includes folders and their contents. ',
    remoteDecisionTargetSeparator: ', ',
    remoteDecisionNetworkTitle: 'Confirm network access',
    remoteDecisionNetworkSummary: 'Codex requests access to {origin}.\nThis action can send or read data from that host. Approval applies once.',
    agentSettingsApprovalTitle: 'Confirm agent settings change',
    agentSettingsApprovalDescription: 'Changes to {section} (− removed, + added):\n{preview}\nAllow this change only.',
    agentSettingsSection_identity: 'Assistant identity',
    agentSettingsSection_memory: 'Assistant memory',
    agentSettingsSection_userProfile: 'About you',
    quarantineRecoveryTitle: 'Task safety recovery',
    quarantineRecoveryDescription: 'Tasks with unverified ownership remain isolated and are not automatically rerun. View logs or stop isolated tasks witnessed for this account during this app process.',
    quarantineRecoveryCount: 'Tasks eligible for a safe stop request: {count}. Isolated conversation contents are not shown.',
    quarantineRecoveryClose: 'Close',
    quarantineRecoveryStop: 'Stop these tasks',
    quarantineRecoverySubmitted: '{count} stop requests submitted.',
    quarantineRecoverySafety: 'A stop request does not confirm that the engine has stopped. Isolation and execution evidence are retained. Contact support for unverified tasks.',
    startupRecoveryTitle: 'Startup could not finish',
    startupRecoveryDescription: 'Local data or execution state could not be initialized safely. Check the logs and restart the app. Contact support if startup continues to fail.',
    startupRecoverySafety: 'Existing data is retained. This window does not restart tasks. Do not delete the database or reset account ownership to bypass this issue.',
    startupRecoveryRestart: 'Restart app',
    startupRecoveryLogs: 'Show log file',
    startupRecoveryQuit: 'Quit app',
    ownershipCurrentAccount: 'Current account',
    ownershipPersonalScope: 'Personal workspace',
    ownershipEnterpriseScope: 'Team workspace',
    ownershipOperationBusy: 'Another task operation is in progress. Please try again shortly.',
    agentAccessUnavailable: 'This Agent is unavailable for the current account.',
    remoteRestoredHistoryReadOnly: 'This conversation was restored as read-only history. Start a new conversation to continue.',
    libraryFileUnavailable: 'The file is unavailable or inaccessible to the current account.',
    agentIdentityReused: 'This Agent ID has already been used. Create a new Agent.',
    agentDefaultProtected: 'The default Agent cannot be deleted.',
    agentForeignSessions: 'This Agent has tasks belonging to another account or awaiting ownership verification.',
    agentDeleteBusy: 'This Agent has active tasks or unresolved operations. Finish and synchronize them before deleting.',
    agentAccountChanged: 'The account has changed. Please try again.',
    remoteExecutionFailed: 'Task execution failed; see the desktop for details.',
    remoteModelConnectionInterrupted: 'The connection to the model service was interrupted. Check the desktop network connection and try again.',
    sessionDeletionStopUnconfirmed: 'The task has not been confirmed stopped and was not deleted. Try again shortly.',
    sessionDeletionTargetChanged: 'The task changed. Refresh and confirm deletion again.',
    coworkSessionCommandBusy: 'The task is processing another operation. Try again shortly.',
    remoteSessionRecoveryRequired: 'Model settings are still pending. Retry later or restart the app if the update remains pending. The original task will not be replayed.',
    remoteTurnStillActive: 'The last reply ended with messages or subtasks still pending. Your message was not sent. Please retry later.',
    remoteTurnRecoveryRequired: 'The previous task is still being checked. This action did not take effect. Retry later. The original task will not be replayed.',
    remotePermissionRequired: 'Permission required',
    remoteReviewOnDesktop: 'Review this operation on the desktop.',
    remoteSecureStorageUnavailable: 'Secure system storage is temporarily unavailable. Remote access will be checked again after recovery.',
    remoteIdentityUnreadable: 'Local remote credentials cannot be read. Existing local data is preserved. Check again or regenerate local credentials in Device Management.',
    remoteIdentityInvalid: 'Local remote credentials failed validation. Existing local data is preserved. Check again or regenerate local credentials in Device Management.',
    remoteLocalStorageUnavailable: 'Local remote credential files cannot be accessed. Check file permissions and disk access, then check again.',
    remoteInitializationUnavailable: 'The local remote module could not initialize. Check again or contact support.',
    ...messageEditTranslations.en,
    ...modelGatewayTranslations.en,
    mcpOAuthPageBrand: 'LobsterAI',
    mcpOAuthPageContext: 'Connector authorization',
    mcpQichachaTitle: 'Connect Qichacha',
    mcpQichachaDenied: 'Qichacha did not grant access. Please connect again.',
    mcpQichachaSuccess: 'Qichacha authorized',
    mcpQichachaSuccessHint: 'Return to LobsterAI to look up company information.',
    mcpQichachaCloseNow: 'Close now',
    mcpQichachaAutoClose: 'Closing in {seconds} s',
    mcpQichachaClosed: 'The Qichacha connection is incomplete. Connect again and wait for the authorization window to close automatically.',
    mcpQichachaConfigChanged: 'Your Qichacha configuration changed. Please connect again.',
    mcpQichachaPageFailed: 'Could not load the Qichacha authorization page. Check your connection and try again.',
    mcpQichachaSyncFailed: 'Your Qichacha authorization was saved. Please sync the connector configuration again.',
    mcpQichachaTimeout: 'Qichacha authorization did not finish within five minutes. Please connect again.',
    wecomExternalTokenExpired: 'Remove the WECOM_CLI_ACCESS_TOKEN environment override and restart the app to authorize WeCom by QR code.',
    wecomScanIncomplete: 'QR authorization did not complete. Please try again.',
    mcpNotionOAuthPageTitle: 'Notion authorization received',
    mcpNotionOAuthPageClose: 'You can close this tab',
    mcpNotionOAuthPageReturn: 'and return to LobsterAI to check the connection status.',
    modelPresetBalanced: 'Fast',
    modelPresetUltimate: 'Flagship',
    modelPresetPricingHint: 'Weighted model selection stays fixed for this conversation. Credits are charged at the underlying model rate.',
    modelPresetLoginRequired: 'Sign in to choose a model preset.',
    modelPresetInvalidSession: 'Invalid chat model preset or session.',
    modelPresetSessionBusy: 'Wait for the current reply to finish before switching models.',
    modelPresetModelMismatch: 'The resolved model differs from your selection. Please select again.',
    modelPresetAccountChanged: 'The account changed. Please select a model again.',
    coworkLegacyContinuationUnavailable: 'The previous task could still be active. Try again later or start a new task.',
    coworkLegacyContinuationNote: 'Continued with history preserved. The previous outcome is unknown. Its request was not resent.',
    coworkHistoryRecoveryTitle: 'Task continued from history',
    coworkHistoryRecoveryChanged: 'The original task changed. Reopen it and try again.',
    coworkSessionAdmissionFailed: 'The session could not start. Check the model or runtime and try again.',

    ...desktopCompanionTranslations.en,
    ...imCommandTranslations.en,
    ...mediaTranslations.en,
    ...neteaseMailTranslations.en,
    ...modelContextWindowTranslations.en,
    ...imageEditingTranslations.en,
    ...remoteAnnotationTranslations.en,
    ...remoteAgentSettingsTranslations.en,
    openClawRepairCommandTimeout: 'Repair command {command} timed out after {seconds} seconds. Repair has stopped. Diagnostics: {path}',
    openClawRepairCommandFailed: 'Repair command {command} did not complete. Diagnostics: {path}',
    browserPasskeyChooseAccountTitle: 'Use a passkey',
    browserPasskeyChooseAccountMessage: 'Choose an account to sign in to {site}',
    browserPasskeyUnnamedAccount: 'Saved account',
    browserPasskeyCancel: 'Cancel',
    xaiAuthMigrationPending: 'Wait for the AI engine credential migration to finish before changing xAI login. If migration failed, repair the engine first.',
    xaiAuthStoreFailed: 'Unable to access the xAI credential store. Check the AI engine status and retry.',
    dshPermissionPending: 'The local engine has not confirmed the permission change.',
    dshStopAwaitingConfirmation: 'The local engine has not yet confirmed the previous stop request.',
    openClawAccountRecoveryPending: 'Restoring the AI engine…',
    openClawAccountRecoveryStopping: 'Stopping the AI engine…',
    openClawAccountRecoveryAuthPending: 'Updating sign-in state…',
    openClawAccountRecoveryPreparing: 'Preparing AI engine configuration…',
    openClawAccountRecoveryStarting: 'Starting the AI engine and loading plugins…',
    openClawAccountRecoveryConfirming: 'Confirming AI engine configuration and restoring the connection…',
    openClawAccountRecoveryRetrying: 'Automatically retrying AI engine recovery…',
    openClawAccountRecoveryFailed: 'AI engine recovery failed: {error}',
    openClawStartupMigrationFailed: 'AI engine state migration failed: {error}',
    openClawPluginVerificationFailed: 'AI engine plugin verification failed. Automatic restarts stopped. Fix the plugin error and retry:\n{error}',
    openClawStartupMigrationRefused: 'AI engine startup migrations did not complete. Automatic restarts stopped. Handle the legacy data below, then restart the AI engine:\n{error}',
    openClawStartupCompatibilityRepairing: 'Backing up and repairing legacy engine state…',
    openClawDreamingStateRepairing: 'Backing up and handling legacy memory state…',
    openClawRuntimeFilesMissing: 'AI engine runtime files are missing or unreadable. Startup has stopped. Quit the app and reinstall using the latest installer containing the fix, then try again.',
    openClawLoopbackBlocked: 'Local connection self-test failed ({code}). AI engine startup is paused.',

    // Tray menu
    trayShowWindow: 'Open LobsterAI',
    trayNewTask: 'New Task',
    trayViewCompletedTask: 'View Completed Task',
    trayCompletedTaskTooltip: 'LobsterAI - {count} completed task(s)',
    traySettings: 'Settings',
    trayQuit: 'Quit',

    // Quit confirmation (native dialog shown on user-initiated quit)
    appQuitConfirmTitle: 'Quit LobsterAI?',
    appQuitConfirmDetail: 'Quitting pauses scheduled tasks and IM replies.',
    appQuitConfirmUnsafeMarkdown: 'Some document changes have not been saved or backed up. Quitting will lose these changes. Cancel and return to the document to save your changes.',
    appQuitConfirmQuit: 'Quit',
    appQuitConfirmCancel: 'Cancel',
    taskCompletionNotificationTitle: 'Task Complete',
    taskCompletionNotificationBody: 'A task has finished. Click to view the result.',
    taskCompletionOverlayDescription: 'Task complete',
    permissionNotificationTitle: 'Waiting for Your Confirmation',
    permissionNotificationBody: 'The agent requests to run {toolName} and is waiting for your confirmation.',
    permissionNotificationBodyGeneric: 'The agent requests to run an action and is waiting for your confirmation.',
    questionNotificationTitle: 'Waiting for Your Answer',
    questionNotificationBody: 'Waiting for your answer to continue.',
    browserCredentialApprovalHeader: 'Saved login',
    browserCredentialApprovalTitle: 'Allow Agent sign-in',
    browserCredentialApprovalSubtitle: 'LobsterAI fills the isolated page without revealing the password to the Agent.',
    browserCredentialApprovalQuestion: 'Allow the Agent to sign in to {origin} as {username}?',
    browserCredentialApprovalReason: 'Reason from the Agent: {reason}',
    browserCredentialApprovalAllow: 'Allow and continue',
    browserCredentialApprovalAllowDescription: 'Fill the saved username and password and continue the current task',
    browserCredentialApprovalDeny: 'Deny',
    browserCredentialApprovalDenyDescription: 'Do not use the saved login',
    browserCredentialSelectionQuestion: 'Choose an account the Agent may use to sign in to {origin}',
    browserCredentialSelectionTitle: 'Choose a sign-in account',
    browserCredentialSelectionSubtitle: 'LobsterAI will fill the selected account automatically.',
    browserCredentialSelectionDescription: 'Continue with this account',
    contextMenuCut: 'Cut',
    contextMenuCopy: 'Copy',
    contextMenuPaste: 'Paste',
    contextMenuSelectAll: 'Select All',
    agentBrowserMenuScreenshot: 'Screenshot',
    agentBrowserMenuNewBlankPage: 'Blank page',
    agentBrowserMenuZoom: 'Zoom',
    agentBrowserMenuZoomOut: 'Zoom out',
    agentBrowserMenuResetZoom: 'Reset to 100%',
    agentBrowserMenuZoomIn: 'Zoom in',
    agentBrowserMenuClearCookies: 'Clear Cookie',
    agentBrowserMenuClearCache: 'Clear cache',
    agentBrowserMenuUnavailable: 'The browser window is unavailable.',
    agentBrowserMenuOpenFailed: 'Failed to open the browser menu.',
    agentBrowserZoomFailed: 'Failed to adjust browser zoom.',

    // Session titles
    coworkDefaultSessionTitle: 'New Chat',
    dshExternalSessionDefaultTitle: 'DSH Session',
    coworkUnsentRetryUnavailable: 'This message has changed. Check the current conversation.',
    coworkEditUnsupported: 'In-place historical message editing has been replaced by forking a new session from any message.',
    coworkWorkspaceChangesTitle: 'Workspace changes',
    cronSessionPrefix: 'Cron',
    scheduledPreviousRunUnconfirmed: 'The previous run is still awaiting confirmation. Try again later.',
    scheduledConversationBusy: 'This scheduled task conversation is busy. Try again after the current turn finishes.',
    heartbeatUsageTitle: 'Background heartbeat',
    heartbeatUsagePurpose: 'Check background events and asynchronous task completion',
    channelPrefixFeishu: 'Feishu',
    channelPrefixDingtalk: 'DingTalk',
    channelPrefixWecom: 'WeCom',
    channelPrefixNim: 'NIM',
    channelPrefixWeixin: 'WeChat',
    channelPrefixNeteaseBee: 'Xiaomifeng',
    channelPrefixEmail: 'Email',

    // Timeout hint
    taskTimedOut:
      '[Task timed out] The task was automatically stopped because it exceeded the maximum allowed duration. You can continue the conversation to pick up where it left off.',

    // OAuth flow messages
    qwenOAuthRequestingDeviceCode: 'Requesting device authorization code...',
    qwenOAuthOpeningBrowser: 'Opening browser for authorization...',
    qwenOAuthWaitingForUser: 'Waiting for user authorization...',
    qwenOAuthSuccess: 'OAuth authorization successful',
    qwenOAuthFailed: 'OAuth authorization failed',
    qwenOAuthTimeout: 'OAuth authorization timeout',
    // Thinking-only hint
    taskThinkingOnly:
      '[No output] The model finished thinking but did not generate a visible reply. You can continue the conversation to ask it to output the result.',
    taskOutputTruncated:
      '[Output incomplete] The model reached the output limit for this response. The partial result was preserved, but the task is not confirmed complete. Continue the conversation to resume.',

    // Feishu bot install
    feishuVerifyCredentialsFailed:
      'Credential validation failed. Please check your App ID and App Secret.',
    feishuVerifyFailed: 'Verification failed',

    // Cowork working directory checks
    workspaceSessionUnavailable: 'This session’s working folder is unavailable. Check your account and session.',
    workspaceDirectoryInvalid: 'The working folder is invalid. Choose another folder.',
    workspaceDirectoryMissing: 'Folder not found. Check the drive connection or choose another folder.',
    workspaceDirectoryPermissionDenied: 'Access denied. Check the folder permissions.',
    workspaceDirectoryOutsideRoot: 'Choose a folder within the current workspace.',
    workspaceDirectoryReadFailed: 'Cannot read the folder. Check the working folder and try again.',
    workspaceCreateDocumentFailed: 'Cannot create the document. Check the working folder and try again.',
    coworkWorkingDirectoryMissing:
      'The working folder is unavailable: {path}. An external drive may be disconnected, or the folder was moved, renamed or deleted. Reconnect the drive or restore the folder, or use a different folder.',
    coworkWorkingDirectoryNotFolder: 'The selected working folder is a file, not a folder: {path}. Choose another folder.',
    coworkWorkingDirectoryDriveRoot:
      'A drive root cannot be used as the working folder ({path}). Choose a subfolder instead, for example: {example}',

    // Cowork error messages
    coworkErrorAuthInvalid: 'Invalid or expired API key. Please check your configuration.',
    coworkErrorSubagentSummaryFailed: 'Subtasks finished, but the main agent could not resume the summary. Send a follow-up to retry.',
    coworkSessionModelOverrideUnavailable:
      "The model {model} selected for this conversation is no longer available because its provider or model was removed or disabled. Switched back to the agent's default model.",
    coworkErrorLobsterAILoginExpired:
      'Your login session has expired. Sign in again to continue using LobsterAI plan models.',
    coworkErrorOAuthInvalid: 'OAuth authorization is invalid or missing required access. Re-authenticate and try again.',
    coworkErrorModelAccessDenied: 'This account is not allowed to access the selected model. Switch models or check provider account permissions.',
    coworkErrorQuotaExhausted:
      'Your credits have been used up. Upgrade your plan to continue.\n\n[Upgrade or recharge](https://lobsterai.youdao.com/portal#/pricing)',
    coworkErrorFreeQuotaExhausted:
      'Your credits have been used up. Upgrade your plan to continue.\n\n[Upgrade or recharge](https://lobsterai.youdao.com/portal#/pricing)',
    coworkErrorEnterpriseMemberQuotaExhausted: 'The current team member period quota has been used up.',
    coworkErrorEnterprisePoolExhausted: 'The current team credit pool has been used up.',
    coworkErrorEnterpriseCreditBatchesExpired: 'All credit batches for the current team have expired.',
    coworkErrorInsufficientBalance: 'Insufficient API balance. Please top up and try again.',
    coworkErrorModelServiceUnavailable: 'This model service is temporarily unavailable. Switch models or try again later.',
    coworkErrorProviderCooldown: 'The model credentials are temporarily in cooldown. Try again later or switch providers.',
    coworkErrorInputTooLong: 'Input too long, exceeding model context limit.',
    coworkErrorContextRecoveryFailed: 'The context exceeds the model limit and automatic compaction could not recover this turn. Your conversation history has been kept. Shorten this input, or split it across a new conversation.',
    coworkErrorContextOverflowCompactionFailed: 'The context exceeded the current window and automatic compaction failed to summarize the history. Try switching to a larger context window or model, running manual compaction, or starting a new conversation with key conclusions.',
    coworkErrorContextOverflowStillTooLarge: 'Earlier history was compacted, but this turn\'s input or attached content still exceeds the current context window. Shorten or split large inputs into chunks, switch to a larger context window, or start a new conversation and read files in sections.',
    coworkErrorMessageTooLarge:
      'This message is too large. Reduce attachments, compress images, or split it up. (Keep each message under about 30 MB.)',
    coworkErrorCouldNotProcessPdf: 'Unable to process the PDF file.',
    coworkErrorModelNotFound: 'The requested model does not exist or is unavailable.',
    coworkGatewaySessionSyncTimeout: 'The OpenClaw engine is responding slowly and your message has not been sent. Please wait a minute or two and resend. If this happens frequently, check system memory and disk usage, and add LobsterAI to your antivirus allowlist.',
    coworkErrorTranscriptOversized: 'This task history is too large. The message was not sent to protect the AI engine. Continue in a new task; the original task will be preserved.',
    coworkErrorGatewayHeapOutOfMemory: 'The local AI engine ran out of memory and is restarting automatically. This task may be too large; wait for recovery and continue in a new task.',
    coworkErrorWorkspaceAliasRepointed: 'The AI engine could not verify the workspace folder because it was moved or replaced with a link to another location. The message was not sent. Restore the original folder or link and retry; if the problem continues, contact support with your logs.',
    coworkErrorGatewayDisconnected: 'AI engine connection lost. Please retry.',
    coworkErrorServiceRestart: 'AI engine is restarting. Please try again later.',
    coworkErrorGatewayDraining: 'AI engine is restarting. Please wait a moment and try again.',
    openClawConfigApplyPending: 'OpenClaw is applying configuration. Please try again shortly.',
    openClawConfigApplyPendingForModel:
      "The latest settings for the selected model haven't been confirmed as applied. Please try sending again shortly. If tasks are running, the settings will be applied after they finish.",
    openClawConfigApplyOverdue:
      'OpenClaw is waiting for active tasks to finish before applying configuration. Complete or stop the active tasks, then try again.',
    openClawConfigApplyStalled: 'The latest configuration still could not be applied after restarting the AI engine ({detail}).',
    coworkErrorModelResponseTimeout: 'The model response timed out. Please try again.',
    coworkErrorNetworkError: 'Network connection failed. Please check your network settings.',
    coworkErrorNetworkErrorViaSystemProxy:
      'The network connection was interrupted while going through your system proxy. In your proxy app, route {host} directly (DIRECT), or turn off "Use System Proxy" in Settings, then try again.',
    coworkErrorRateLimit: 'Too many requests. Please try again later.',
    coworkErrorModelOverloaded:
      'The model service is temporarily busy or at capacity. Please try again later.',
    coworkErrorContentFiltered:
      'Content did not pass the safety review. Please modify and try again.',
    coworkErrorToolLoopBlocked:
      'This turn was stopped safely because the AI kept repeating the same tool call with no new progress (usually while waiting on a slow background task). The background task may still be running — send another message to continue.',
    coworkErrorModelStreamInterrupted:
      'The connection to the model service kept dropping during the reply, and {attempts} automatic reconnects did not get through. Steps already completed are kept — send "continue" to pick up where it left off.',
    coworkErrorModelRoutedToPlan:
      'This task is set to {requested}, but the AI engine resolved it to the plan model {resolved}. The message was not sent, so your plan quota is not used by mistake. Reselect the model and try again; if this keeps happening, restart LobsterAI.',
    coworkErrorRunUsedPlanModel:
      'This turn should have used your selected model {requested}, but the AI engine called the plan model {actual} instead, and that call failed. That is why a plan error appeared. Reselect the model and try again; if this keeps happening, restart LobsterAI.',
    coworkErrorOutputLimitReached:
      'The model hit its output length limit before finishing this task. Send another message to let it continue where it stopped. If this keeps happening, ask it to work in smaller steps, such as writing files in batches or generating large data with a script.',
    coworkErrorOutputLimitReachedWithSettings:
      'The model hit its output length limit before finishing this task. Send another message to let it continue where it stopped. If this keeps happening, raise Max Output Tokens in the model settings, or ask it to work in smaller steps, such as writing files in batches or generating large data with a script.',
    coworkErrorServerError: 'Server error occurred. Please try again later.',
    coworkErrorEngineNotReady: 'AI engine is starting up. Please wait a few seconds and try again.',
    serverModelMetadataUnavailable:
      'Package model information is temporarily unavailable. Refresh and try again.',
    serverModelRuntimeProfileUnsupported:
      'This package model task profile is not supported by the current version.',
    serverModelToolCallingUnavailable:
      'Agent tool calling is not enabled for this model yet.',
    serverModelAgenticNotReady:
      'This model is still undergoing agent capability validation. Please try again later.',
    dshPluginLocalApprovalRequired: 'Use a desktop session with workspace write access and confirm this plugin action.',
    dshPluginConfirmOperation: 'This plugin may send project data or incur additional model charges. Review the action and arguments.',
    dshPluginTasksRunning: 'Wait for active tasks to finish before restarting to apply updates.',
    dshPluginStageFailed: 'Could not verify or stage this update. Check plugin health, disk space and network connectivity.',
    dshPluginChangeUnavailable: 'Cannot change plugins. Resolve staged updates or exit base mode first.',
    dshPluginModelUnavailable:
      'The selected plugin model ({model}) is currently unavailable. Check the plugin status or choose another model.',
    coworkErrorModelStreamEmptySseData:
      'Model stream format error: the model service returned an empty SSE data frame. Please retry later or check the current model proxy configuration.',
    coworkErrorModelStreamOnlyEmptySseData:
      'Model stream stayed empty: the model service kept returning empty SSE data frames. Please retry later or check the current model proxy configuration.',
    coworkErrorUnknown:
      'Task failed due to an unexpected error. Please retry. If the issue persists, check your model configuration.',
    coworkBtwDisconnected: 'The AI engine disconnected before the BTW side question completed.',
    coworkBtwTimeout: 'The BTW side question timed out. Please try again.',
    coworkBtwInvalidResult: 'The AI engine returned an invalid BTW side-question result.',
    coworkBtwFailed: 'The BTW side question failed. Please try again.',
    coworkBtwRequestRequired: 'Session, run id, and BTW side question are required.',
    coworkBtwInvalidIdentifier: 'The BTW session or run identifier is invalid.',
    coworkBtwQuestionRequired: 'Enter a BTW side question.',
    coworkBtwSingleLine: 'BTW side questions currently support one line only.',
    coworkBtwResultTruncated: '(Answer truncated because it was too long.)',
    coworkBtwAlreadyPending: 'This conversation already has a pending BTW side question.',
    coworkBtwRunConflict: 'The BTW side-question run id conflicts with an existing run.',
    coworkBtwSessionNotFound: 'Session {sessionId} was not found.',
    coworkBtwUnavailable: 'BTW side questions are unavailable in the current runtime.',
    coworkBtwSubmitFailed: 'Failed to submit the BTW side question.',
    coworkBtwNoPending: 'No pending BTW side question was found.',
    coworkBtwStopFailed: 'Failed to stop the BTW side question. Please try again.',

    // Exec approval continuation
    execApprovalApproved:
      'The user approved the command execution. Please check the result and continue.',
    execApprovalDenied: 'The user denied the command execution.',
    execApprovalsResolved: 'Operation approvals have been handled. Check each actual approval decision and tool result before continuing; do not repeat completed operations.',
    approvalRequiresUpgrade: 'These approval records require a newer app version. Please update.',
    approvalSubmitFailed: 'Approval submission failed: {message}',

    // Skill manager errors
    skillErrNoSkillMd: 'No SKILL.md found in source',
    skillChatAudit: 'Install skill “{name}”? The security scan reported a {risk} risk.',
    skillChatInstallDisabled: 'Install disabled',
    skillChatInstall: 'Install and enable',
    skillChatInstallPermission: 'Install the selected local skill into My Skills for this instance.',
    skillChatReadOnly: 'Skill installation requires a writable session.',
    agentRulesChatSavePermission: 'Save the confirmed role and rules to this agent\'s private SOUL.md without touching the working folder or other agents.',
    agentRulesChatReadOnly: 'Updating this agent\'s role and rules requires a writable session.',
    deliverFileReadOnly: 'Delivering files requires a writable session.',
    deliverFileOutsideWorkspace: 'Deliver a file to a location outside the current working folder (such as Desktop).',
    skillErrInvalidSource:
      'Invalid skill source. Use owner/repo, repo URL, npm package spec, ClawHub URL, or a GitHub tree/blob URL.',
    skillErrClawhubNotFound: 'Skill not found on ClawHub. Please check the URL.',
    skillErrClawhubDownloadFailed: 'Failed to download skill from ClawHub. Please try again later.',

    // Auth quota
    authPlanFree: 'Free',
    authQuotaUnavailable: 'Plan and balance temporarily unavailable',
    authPlanStandard: 'Standard',
    enterpriseAccountContextMismatchTitle: 'Team identity expired',
    enterpriseAccountContextMismatchMessage:
      'Your team identity no longer matches the login credentials. Related image and video polling has stopped. Sign in again or choose a team identity before retrying.',
    enterpriseAccountContextMismatchConfirm: 'OK',
    terminalCloseTitle: 'Close terminal “{title}”?',
    terminalCloseDetail: 'Closing will terminate any tasks still running in this terminal.',
    terminalKeep: 'Keep open',
    terminalEnd: 'Terminate and close',
    authAccountChanged: 'The signed-in account changed. Try again.',
    authLoginRequired: 'Sign in and try again.',
    mediaTaskAccountMismatch: 'This media task belongs to another account.',
    enterpriseMediaQuotaUnavailable: 'Media generation quota is unavailable for this team.',

    // Data migration dialogs
    dataMigrationBackupDialogTitle: 'Back Up LobsterAI Data',
    dataMigrationRestoreDialogTitle: 'Import LobsterAI Data Backup',
    dataMigrationBackupArchiveFilter: 'LobsterAI Backup',
    dataMigrationAllFilesFilter: 'All Files',
    dataMigrationBackupBlockedByActiveWorkloads:
      'An agent or scheduled task is still running. Stop it or wait for it to finish before backing up.',
    dataMigrationRestoreProgressTitle: 'Importing LobsterAI data',
    dataMigrationRestoreProgressDesc:
      'Restoring the backup and validating data. LobsterAI will restart automatically when finished.',
    dataMigrationRestoreProgressWarning:
      'Do not close the app or restart the computer, or the migration may be interrupted.',
    dataMigrationPhaseCheckingSpace: 'Checking available disk space...',
    dataMigrationPhaseCreatingRollback: 'Creating rollback backup of current data...',
    dataMigrationPhaseExtracting: 'Extracting and validating backup archive...',
    dataMigrationPhaseSanitizing: 'Rewriting paths and preparing migrated data...',
    dataMigrationPhaseApplying: 'Applying restored data and verifying integrity...',
    dataMigrationPhaseCompleted: 'Import complete. Restarting LobsterAI...',

    decisionModelErrorInvalidEndpoint: 'Enter a valid HTTP or HTTPS endpoint URL.',
    decisionModelErrorMissingModel: 'Select or enter a model ID.',
    decisionModelDisplayName: 'Decision model',

    // ── IM connectivity test messages ───────────────────────────────────
    // Common
    imMissingCredentials: 'Missing required configuration: {fields}',
    imFillCredentials: 'Please complete the configuration and test connectivity again.',
    imAuthProbeTimeout: 'Authentication probe timed out',
    imAuthFailed: 'Authentication failed: {error}',
    imAuthFailedSuggestion:
      'Please check that your ID/Secret/Token are correct and that bot permissions are enabled.',
    imChannelEnabledNotConnected: 'IM channel is enabled but not currently connected.',
    imChannelEnabledNotConnectedSuggestion:
      'Please check the network, bot configuration, and platform-side event settings.',
    imChannelRunning: 'IM channel is enabled and running normally.',
    imChannelNotEnabled: 'IM channel is not currently enabled.',
    imChannelNotEnabledSuggestion: 'Please click the IM channel toggle button to enable it.',
    imNoInboundAfter2Min: 'Connected for over 2 minutes but no inbound messages received.',
    imNoInboundSuggestion:
      'Please verify the bot is in the target conversation, or @mention the bot per platform rules.',
    imInboundDetected: 'Inbound messages detected.',
    imGatewayJustStarted:
      'Gateway just started; inbound activity check will be more accurate after 2 minutes.',
    imNoOutbound: 'Messages received but no successful outbound reply observed.',
    imNoOutboundSuggestion:
      'Please check message send permissions, bot visibility scope, and reply permissions.',
    imOutboundDetected: 'Successful outbound reply detected.',
    imNoInboundForOutboundCheck:
      'No inbound messages received yet to evaluate outbound capability.',
    imRecentError: 'Recent error: {error}',
    imRecentErrorConnectedSuggestion:
      'Currently connected, but fixing this error is recommended to prevent future interruptions.',
    imRecentErrorDisconnectedSuggestion:
      'This error may block conversations. Please fix it and retry.',
    imConfigIncomplete: 'Configuration incomplete',
    imUnknownPlatform: 'Unknown platform.',

    // QQ
    imQqOpenClawHint:
      'QQ runs via OpenClaw runtime. The bot will connect automatically when OpenClaw Gateway starts.',
    imQqMentionHint:
      '@mention the bot in channels to start a conversation. Direct messages and group chats are also supported.',
    imQqAuthPassed: 'QQ authentication passed (AccessToken obtained).',
    imEmailImapAuthPassed: 'IMAP email login verification passed.',
    imEmailImapAuthFailed: 'IMAP email login verification failed',
    imEmailWsAuthPassed: 'API Key configured.',
    imQqAccessTokenFailed: 'Failed to obtain AccessToken',
    imQqFillAppIdSecret: 'Please provide the AppID and AppSecret and test connectivity again.',
    imQqAuthFailed: 'QQ authentication failed: {error}',
    imQqCheckAppIdSecret:
      'Please check that the AppID and AppSecret are correct and that bot permissions are enabled.',

    // Telegram
    imTelegramMissingBotToken: 'Missing required configuration: botToken',
    imTelegramFillBotToken: 'Please provide the Bot Token and test connectivity again.',
    imTelegramAuthPassed: 'Telegram Bot authentication passed: @{username}',
    imTelegramAuthFailed: 'Telegram Bot authentication failed: {error}',
    imTelegramAuthFailedUnknown: 'Unknown error',
    imTelegramCheckToken: 'Please check that the Bot Token is correct.',
    imTelegramCheckTokenNetwork:
      'Please check that the Bot Token is correct and the network is reachable.',
    imTelegramOpenClawHint:
      'Telegram runs via OpenClaw runtime. The bot will connect automatically when OpenClaw Gateway starts.',

    // Discord
    imDiscordMissingBotToken: 'Missing required configuration: botToken',
    imDiscordFillBotToken: 'Please provide the Bot Token and test connectivity again.',
    imDiscordAuthPassed: 'Discord Bot authentication passed (Bot: {username}).',
    imDiscordAuthFailed: 'Discord Bot authentication failed: {error}',
    imDiscordCheckTokenNetwork:
      'Please check that the Bot Token is correct and the network is reachable.',
    imDiscordOpenClawHint:
      'Discord runs via OpenClaw runtime. The bot will connect automatically when OpenClaw Gateway starts.',
    imDiscordGroupMention: 'Discord only responds to @mentioned messages in group chats.',

    // Feishu
    imFeishuFillAppIdSecret:
      'Please provide the App ID and App Secret and test connectivity again.',
    imFeishuAuthPassed: 'Feishu authentication passed (Bot: {botName})',
    imFeishuAuthFailed: 'Feishu authentication failed: {error}',
    imFeishuCheckAppIdSecret: 'Please check that the App ID and App Secret are correct.',
    imFeishuOpenClawHint:
      'Feishu runs via OpenClaw runtime. The bot will connect automatically when OpenClaw Gateway starts.',
    imFeishuGroupMention: 'Feishu only responds to @mentioned messages in group chats.',
    imFeishuGroupMentionSuggestion:
      'Please @mention the bot in group chats to start a conversation.',
    imFeishuEventSubscription:
      'Feishu requires the message event subscription (im.message.receive_v1) to receive messages.',
    imFeishuEventSubscriptionSuggestion:
      'Please verify event subscriptions, permissions, and publish status in the Feishu Developer Console.',
    imFeishuAuthPassedWithBot: 'Feishu authentication passed (Bot: {botName}).',

    // DingTalk
    imDingtalkFillClientIdSecret:
      'Please provide the Client ID and Client Secret and test connectivity again.',
    imDingtalkAuthPassed: 'DingTalk authentication passed.',
    imDingtalkAuthFailed: 'DingTalk authentication failed: {error}',
    imDingtalkCheckClientIdSecret:
      'Please check that the Client ID and Client Secret are correct and that bot permissions are enabled.',
    imDingtalkOpenClawHint:
      'DingTalk runs via OpenClaw runtime. The bot will connect automatically when OpenClaw Gateway starts.',
    imDingtalkBotMembership:
      'The DingTalk bot must be added to the target conversation with messaging permissions.',
    imDingtalkBotMembershipSuggestion:
      'Please verify the bot is in the target conversation and enterprise permissions allow sending and receiving messages.',

    // WeCom
    imWecomFillBotIdSecret: 'Please provide the Bot ID and Secret and test connectivity again.',
    imWecomConnectionReplaced: 'Another client took over this bot. To reconnect here, turn it off and save, then turn it on and save again.',
    imWecomInvalidCredentials: 'WeCom rejected the Bot ID or Secret. Update the credentials and save.',
    imWecomReconnecting: 'Unable to connect to WeCom. Retrying automatically.',
    imWecomDuplicateBot: '“{name}” already uses this Bot ID on this device. Turn it off before switching.',
    imWecomConfigReady: 'WeCom configuration is ready (Bot ID: {botId}).',
    imWecomOpenClawHint:
      'WeCom runs via OpenClaw runtime. The bot will connect automatically when OpenClaw Gateway starts.',
    imWecomConfigReadyOpenClaw:
      'WeCom configuration is ready (Bot ID: {botId}), running via OpenClaw.',

    // Weixin
    imWeixinNotEnabled: 'WeChat channel is not currently enabled.',
    imWeixinQrSessionExpired: 'This WeChat login session has ended. Please request a new QR code.',
    imWeixinGatewayUnavailable: 'The AI engine is not connected. Start the engine and try scanning again.',
    imWeixinQrInvalidResponse: 'Could not get a valid WeChat QR code. Try again; if this continues, update the app.',
    imWeixinQrScanReady: 'Scan the QR code with WeChat on your phone to connect.',
    imWeixinQrConnected: 'Successfully connected to WeChat.',
    imWeixinQrAlreadyConnected: 'This WeChat bot is already connected.',
    imWeixinQrExpired: 'The QR code has expired. Please request a new one.',
    imWeixinQrTimeout: 'QR code login timed out. Please try again.',
    imWeixinQrAccountMissing: 'WeChat login completed without an account ID. Please scan again.',
    imWeixinQrTokenMissing: 'WeChat login did not return valid credentials. Please scan again.',
    imWeixinQrVerifyRequired: 'WeChat requested an interactive verification code. Please request a new QR code and try again.',
    imWeixinCredentialsMissing: 'WeChat login credentials are missing. Please scan the QR code again.',
    imWeixinCredentialsExpired: 'Your WeChat authorization has expired. Please scan the QR code again.',
    imWeixinRescanSuggestion: 'Click "Rescan" to authorize WeChat, then click Save to apply.',
    imWeixinConnected: 'WeChat channel is connected to the AI engine.',
    imWeixinVoiceDownloadFailed: 'Failed to download the voice message. Please try again or send text.',
    imWeixinVoiceTranscribeFailed: 'Could not transcribe the voice message. Please try again or send text.',
    imWeixinCommandHelp: '/new or /reset: start a new conversation and keep the old history.\n/stop: stop the current reply.\n/help: list commands.\n/goal: show the goal. /goal <objective>: set a goal.',
    imWeixinNothingToStop: 'There is no reply to stop.',
    imWeixinGoalStatus: 'Current goal: {objective} ({status})',
    imWeixinNoGoal: 'This conversation has no goal.',
    imWeixinStopRequested: 'Requested a stop for the current reply.',
    imWeixinStopUnavailable: 'Unable to stop the current reply.',
    imNewSessionStarted: 'New conversation started.',
    imWeixinOwnerSessionTitle: 'My WeChat',
    imWeixinContactSessionPrefix: 'WeChat Contact',
    imInputFile: 'Input Files: {path}',
    imFileSendFailed: 'Could not send the file “{name}”.',
    imFileDownloadFailed: 'Could not receive the following files. Please send them again: {names}',
    imReplyFilesSent: 'File sent',
    popoScheduleGroupUnavailable: 'Create the reminder in the target POPO group, or send this bot a known group number in a direct chat.',
    popoScheduleInvalidMention: 'Provide a POPO account email or numeric AppID for each mention.',
    imReplyCompleted: 'Completed',
    imReplyElapsed: 'Elapsed {seconds}s',
    imReplyThinking: 'Thinking…',
    imReplyStopped: 'Reply stopped',
    imImageDefaultPrompt: 'Please inspect this image.',
    // IM approval relay
    imApprovalPromptHeader: '⚠️ Confirmation required to continue',
    imApprovalActionLabel: 'Action: {action}',
    imApprovalReasonLabel: 'Reason: {reason}',
    imApprovalOnceOnlyHint: 'This action needs confirmation each time. Reply 1 (allow once) or 0 (deny).',
    imApprovalReplyHint: 'Reply directly:\n• 1 or yes — Allow once\n• 2 — Allow similar actions in this session\n• 0 or no — Deny',
    imApprovalTimeoutFooter: '(Auto-denied in {seconds}s if unanswered; you can also respond on desktop)',
    imApprovalAllowedOnceAck: '✅ Allowed once. Continuing…',
    imApprovalAllowedSessionAck: '✅ Allowed similar actions for this session. Continuing…',
    imApprovalDeniedAck: '❌ Denied this action.',
    imApprovalDeniedForModel: 'The user denied this action from IM.',
    imApprovalTimedOutNotice: '⏱️ Confirmation timed out. This action was automatically denied.',
    imApprovalTimedOutForModel: 'IM confirmation timed out after {seconds}s; action was automatically denied.',
    imApprovalResolvedOnDesktopNotice: 'ℹ️ This confirmation was handled on desktop.',
    imApprovalInvalidReplyReminder: 'A confirmation is pending. Reply 1 (allow once), 2 (allow similar actions in this session), or 0 (deny).',
    imApprovalSupersededForModel: 'Superseded by a newer approval request.',
    openClawConfigSyncFailed: 'Failed to sync the AI engine configuration. Please try again.',
    imWeixinEnableSuggestion: 'Please enable the WeChat channel and test connectivity again.',
    imWeixinConfigReady: 'WeChat configuration is ready.',
    imWeixinOpenClawHint:
      'WeChat runs via the AI engine. The bot will connect automatically once saved and ready.',
    imWeixinConfigReadyOpenClaw: 'WeChat configuration is ready.',

    // NIM
    imNimFillCredentials:
      'Please provide the AppKey, Account, and Token and test connectivity again.',
    imNimConfigReady: 'NIM configuration is ready (Account: {account}).',
    imNimOpenClawHint:
      'NIM runs via OpenClaw runtime. The bot will connect automatically when OpenClaw Gateway starts.',
    imNimP2pOnly: 'NIM currently only supports P2P (direct) messages.',
    imNimP2pOnlySuggestion:
      'Please send a direct message to the bot account to start a conversation.',

    // Netease Bee
    imNeteaseBeeConfigReady: 'Netease Bee configuration is ready (Client ID: {clientId}).',

    // POPO
    imPopoFillWebhookCredentials:
      'Please provide the appKey, appSecret, token, and aesKey and test connectivity again.',
    imPopoFillWsCredentials:
      'Please provide the appKey, appSecret, and aesKey and test connectivity again.',
    imPopoConfigReady: 'POPO configuration is ready.',
    imPopoConnected: 'The POPO bot is connected to the DSH channel.',
    imPopoPairingPrompt: 'Approve pairing code {code} in this bot’s LobsterAI settings, then send your message again.',

    // Email Channel
    emailSettings: 'Email Settings',
    emailInstance: 'Email Account',
    addEmailInstance: 'Add Email Account',
    emailInstanceName: 'Account Name',
    emailInstanceNamePlaceholder: 'e.g., Work Email',
    emailAddress: 'Email Address',
    emailAddressPlaceholder: 'user@example.com',
    emailPassword: 'Password',
    emailPasswordPlaceholder: 'Email password or app-specific password',
    emailApiKey: 'API Key',
    emailApiKeyPlaceholder: 'ck_live_xxxxxxxx',
    getApiKey: 'Get API Key',
    apiKeyHint: 'Click "Get API Key" to verify your email in browser',
    emailTransportMode: 'Transport Mode',
    emailTransportImap: 'IMAP/SMTP (Traditional)',
    emailTransportWs: 'WebSocket (Secure, no password required)',
    emailAgentBinding: 'Agent Binding',
    emailAgentBindingHint: 'All email conversations will be routed to the selected Agent',
    emailAllowFrom: 'Allowed Senders (Whitelist)',
    emailAllowFromPlaceholder: 'user@example.com\n*.trusted-domain.com\n*@company.com',
    emailAllowFromHint: 'Supports wildcards, one per line. Empty = accept all senders.',
    emailAdvancedOptions: 'Advanced Options',
    emailImapSmtpConfig: 'IMAP/SMTP Server Configuration',
    emailImapHost: 'IMAP Host',
    emailImapPort: 'IMAP Port',
    emailSmtpHost: 'SMTP Host',
    emailSmtpPort: 'SMTP Port',
    emailServerConfigHint: 'Leave empty to auto-detect from email domain',
    emailReplyStrategy: 'Reply Strategy',
    emailReplyMode: 'Reply Mode',
    emailReplyModeImmediate: 'Immediate (streaming, one email per block)',
    emailReplyModeAccumulated: 'Accumulated (streaming, buffered)',
    emailReplyModeComplete: 'Complete (wait for full response)',
    emailReplyTo: 'Reply Recipients',
    emailReplyToSender: 'Sender only',
    emailReplyToAll: 'Sender + all recipients',
    emailA2aConfig: 'Agent-to-Agent Configuration',
    emailA2aEnabled: 'Enable A2A',
    emailA2aAgentDomains: 'Agent Domains',
    emailA2aAgentDomainsPlaceholder: 'agents.example.com',
    emailA2aAgentDomainsHint: 'Domains allowed for agent collaboration, one per line',
    emailA2aMaxTurns: 'A2A Max Ping-Pong Turns',
    emailConnectivityFailAlert: 'Connectivity test failed, please check your configuration',
    emailConnected: 'Connected',
    emailDisconnected: 'Disconnected',
    emailSaveSuccess: 'Configuration saved',
    emailSaveError: 'Save failed',
    emailValidationError: 'Configuration validation failed',
    emailMaxInstancesExceeded: 'Maximum {count} email accounts supported',
    emailDuplicateEmail: 'Email address "{email}" is duplicated',
    emailDuplicateInstanceId: 'Instance ID "{id}" is duplicated',
    emailInvalidEmail: 'Invalid email address format',
    emailMissingPassword: 'Instance "{name}" uses IMAP mode but password is missing',
    emailMissingApiKey: 'Instance "{name}" uses WebSocket mode but API Key is missing',
    emailInvalidApiKey: 'Instance "{name}" has invalid API Key format (should start with ck_)',
    emailGatewayRestarting: 'Restarting OpenClaw Gateway...',
    emailDeleteConfirm: 'Delete email account "{name}"?',
    emailEnterValidEmailFirst: 'Please enter a valid email address first',
    emailVerifyInBrowserAndPaste:
      'Please complete verification in browser, then paste API Key here',
    testConnection: 'Test Connection',
    emailTestSuccess: 'Connection test successful!',
    emailTestFailed: 'Connection test failed: {error}',

    htmlShareAccessModeUpdateFailed: 'Failed to update access mode.',
    htmlShareStatusUpdateFailed: 'Failed to update share access.',
    nodeDeploymentAccessStatusApplyFailed:
      'The service was deployed, but its access settings could not be updated: {message}',

    'enterprise.updateBlocked': 'Updates are managed by enterprise',
  },
};

let currentLanguage: LanguageType = 'zh';

/** Set the active language. Call this when app_config.language changes. */
export function setLanguage(language: LanguageType): void {
  currentLanguage = language;
}

export function getLanguage(): LanguageType {
  return currentLanguage;
}

/**
 * Look up a translation key without falling back to the raw key string.
 */
export function lookupTranslation(key: string): string | undefined {
  const primary = translations[currentLanguage];
  if (Object.prototype.hasOwnProperty.call(primary, key)) {
    return primary[key];
  }
  const fallback = translations[currentLanguage === 'zh' ? 'en' : 'zh'];
  if (Object.prototype.hasOwnProperty.call(fallback, key)) {
    return fallback[key];
  }
  return undefined;
}

/**
 * Look up a translation key and optionally interpolate `{param}` placeholders.
 * Returns the key itself if no translation exists.
 *
 *   t('imMissingCredentials', { fields: 'appId, appSecret' })
 *   // => "缺少必要配置项: appId, appSecret"
 */
export function t(key: string, params?: Record<string, string | number>): string {
  let text = lookupTranslation(key) ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(`{${k}}`, String(v));
    }
  }
  return text;
}
