# Windows 远程凭据不可读（`Local State` 密钥丢失）预防与恢复设计文档

日期：2026-12-21  
关联模块：云端同步（Cloud Sync）、手机远程控制（Mobile Remote Control）、Electron 生命周期  
状态：已确认（按方案 A 实施，重置后自动开启云端同步）

---

## 1. 概述

### 1.1 问题

Windows 用户在未升级、未换机、未清理整目录、也未切换 Windows 账号的情况下，仅经历一次正常退出后重启（间隔 8 秒），即出现以下联动故障且彻底无法自行恢复：

1. **设置 → 设备管理**：当前设备持续报错「**本机远程凭据无法读取，需要恢复**」，下方提示「**原有数据已保留，请联系技术支持恢复后重新检查。**」。若用户中途尝试关闭云同步再重开，还会并排显示误导性的「**已在本机关闭，联网后同步**」。反复点击「重新检查」或重启应用/重启电脑均无效。
2. **设置 → 数据与隐私**：云同步开关处于「已关闭」状态，重新打开时被吞成泛化报错「**未能保存设置，请重试。**」，点击右侧「重试」仅刷新状态、清空红字，无法恢复也未说明真正原因。

### 1.2 根因

结合线上用户日志（`main-2026-12-21.log`、`remote.log`、`install-timing.log`）、现场文件截图与源码分析，完整因果链如下：

1. **Windows 凭据密文与解密主密钥生命周期错位（根本诱因）**
   - LobsterAI 将远程设备身份密文 `identity.bin`（以及 `checkpoint.bin`、`registrations/*.bin`、`security-v1/`）持久化在 `userData` **外部**的 `%APPDATA%\LobsterAI-remote-identity\<sha256(userData)>\`。
   - 但在 Windows 上，Electron `safeStorage` 底层依赖 Chromium `OSCrypt`：实际用于加解密 `identity.bin` 的随机 AES-256-GCM 主密钥以 Windows DPAPI 加密形态存放在 `userData` **内部**的 `%APPDATA%\LobsterAI\Local State`（`os_crypt.encrypted_key` 字段）。
   - Chromium 的 `os_crypt` 策略为：**只要某次启动读取 `Local State` 失败、JSON 截断损坏或调用 Windows DPAPI `CryptUnprotectData` 失败一次，便会静默生成全新随机 AES 主密钥并覆写 `Local State`**。现场截图证实：`identity.bin` 完好停留在 `2026/12/10`（198 字节），同目录 `SharedStorage` 仍为 `2026/3/23`，唯独 `Local State` 在故障重启的同一分钟（`2026/12/21 21:04`）被重写为 `490 字节` 的全新最小文件，且后续多次重启不再变化。
   - **退出路径加重风险**：`src/main/main.ts` 的 `runAppCleanupAndExit` 在清理完成后调用 `app.exit(0)` 直接退出进程，跳过 Chromium `PrefService` 优雅刷盘收尾，在杀软实时扫描或并发写盘场景下增加 `Local State` 写残/锁冲突概率。

2. **有探测机制却无主密钥备份（无损恢复形同虚设）**
   - `src/main/remote/remoteProfileProbe.ts` 已实现 Windows 下通过隔离 Electron 子进程（`--lobster-remote-profile-check`）读取备份 `Local State` 并无损重包装旧密文的能力，但只扫描 `Local State.bak`、`Local State.old`、`LobsterAI.bak/old*/Local State`。
   - **LobsterAI 自身从未创建过任何 `Local State` / `os_crypt.encrypted_key` 备份**，因此一旦主 `Local State` 被覆写，探测必然返回 `null`。

3. **`hasIdentityEvidence` 拦截造成永久死锁（无脱困出口）**
   - `src/main/remote/remoteIdentityRecovery.ts` 第 104 行规定：若 `probe` 未找到旧密钥，且 `hasIdentityEvidence(store) || namespace || hasUnrestoredRemoteSidecars(userData)` 为真，直接抛出 `IdentityUnreadable`。
   - 任何曾经正常使用过云同步/远控的用户，其 `lobsterai.sqlite` 的 `remote_state` 表中都必然存在 `databaseInstance` / `securityJournalHead` / `ownershipProof:*` 证据。在旧 `Local State` 密钥永久丢失的情况下，密码学上已不可能解密 `identity.bin`（技术支持也无法恢复），但客户端既不提供可控的凭据重置出口，又引导用户“联系技术支持恢复”，形成永久死锁。

4. **前端报错吞错与状态冲突（次生 UI 缺陷）**
   - `src/renderer/services/remoteSettings.ts` 的 `reconcile()` 在开启云同步因 `IdentityUnreadable` 失败后，将错误统一设为 `'remoteSaveFailed'`。
   - `src/renderer/components/settings/CloudSyncSettingsCard.tsx` 在 `!cloudSyncOn` 分支忽略了 `remoteConnectionFailure(state)`（本已返回 `remoteLocalIdentityUnreadable`），直接展示「未能保存设置，请重试。」并将「重试」绑定为 `SyncNoticeAction.Refresh`（只调 `refresh()`）。
   - `src/renderer/components/remote/RemoteDeviceSettings.tsx` 在 `initializationFailed` 状态下仍渲染 `disablePending`（「已在本机关闭，联网后同步」），而凭据不可读时本地撤销队列永远无法上传。

### 1.3 目标与非目标

**目标**：
1. **防患于未然（Windows 无损自愈）**：在 `LobsterAI-remote-identity` 侧冗余持久化 DPAPI 密文态的 `os_crypt.encrypted_key` 密钥环；主 `Local State` 丢失或被 Chromium 重置时，能够自动通过既有隔离进程 + 完整安全校验无损重包装原身份，做到原会话不变只读、无需重绑设备、用户无感恢复。
2. **收敛退出风险**：将常规清理后的退出方式从 `app.exit(0)` 收敛为 `app.quit()`（保留超时 watchdog 与 macOS 弹窗特例兜底），保障 Chromium 优雅关闭与配置文件完整刷盘。
3. **打破永久死锁（可控自助重置）**：当旧主密钥确实永久不可恢复（如未升级前的存量故障机、Windows 强改密码致 DPAPI 失效、`identity_invalid` 损坏）时，在「设备管理」提供显式二次确认的「重新生成本机凭据」安全通道，完整保留本地数据与原始证据，安全隔离旧历史并恢复新任务同步与远控能力。
4. **准确呈现状态与脱敏诊断**：消除「未能保存设置，请重试。」吞错和冲突文案，补齐脱敏后的闭集诊断字段，便于后续快速定性。

**非目标**：
- 不引入第三方 native C++ DPAPI 扩展（继续复用 Electron `safeStorage` 与现有 `--lobster-remote-profile-check` 机制，保持零新增 native 构建风险）。
- 不允许在启动、自动重试、`重新检查` 或普通开启云同步时**静默**替换或重置已绑定的 `identity.bin`。
- 不放宽 `RemoteSecurityJournal` / `RemoteSecurityCoordinator` 对历史归属证明和执行日志的校验标准；也不试图绕过 `restored_readonly` 重新赋予未知历史会话远程执行权限。
- 不修改服务端 API、数据库结构或移动端源码。

---

## 2. 用户场景

### 场景 1：Windows 机器 `Local State` 被重写后的无损自动自愈
- **Given** 用户此前在 Windows 上已正常初始化过云同步/远控，客户端已在 `%APPDATA%\LobsterAI-remote-identity\<profileHash>\` 下持久化了对应的 DPAPI 密文态 `os-crypt-keys.json`；之后 `%APPDATA%\LobsterAI\Local State` 被清理、写残或被 Chromium 重置为新密钥。
- **When** 用户重启 LobsterAI，远程模块初始化遇到 `IdentityUnreadable`。
- **Then** 主进程自动触发单飞无损探测（绝不执行重置），使用 `os-crypt-keys.json` 中的历史 DPAPI 密钥在隔离进程中解密 `identity.bin` / `checkpoint.bin` / `registrations/*.bin`，完成 `databaseInstance`、`checkpoint` 与 `security-v1` HMAC 校验后，将明文通过当前健康 `safeStorage` 重包装写入 `recovered-envelopes/`，随即用**原身份**完成初始化并恢复在线同步；用户无感知，历史会话保持可读写且不需重新绑定设备。

### 场景 2：旧密钥永久丢失（如存量故障机或 DPAPI 失效）后的显式自助重置
- **Given** 用户的 `identity.bin` 无法用当前 `safeStorage` 解密，且无任何可用备份密钥（或凭据状态为 `IdentityInvalid`），本地已有历史云同步数据（`hasIdentityEvidence(store) === true`，甚至此前已经历过一次备份恢复而存在 `restoredHistoryNamespace`）。
- **When** 用户打开「设置 → 设备管理」，看到「本机远程凭据无法读取，需要恢复」，点击次级操作「重新生成本机凭据」并在二次确认弹窗中确认（明确知晓旧同步会话将转为本地只读、原数据与备份完整保留、新任务恢复同步）。
- **Then** 若当时无活跃 Agent/远控任务，客户端先备份 `lobsterai.sqlite` 与 remote sidecar 至 `userData/remote-restore-evidence/<newNamespace>/`，保留原 `identity.bin` 与 `security-v1/` 不删，在新命名空间生成并验证新身份（同时写入新 `os-crypt-keys.json`），执行 `detachRemoteHistory(..., false)` 清理死锁的 `pendingDisable` 与旧同步账本并将旧已同步会话标记为 `restored_readonly`，然后以健康状态完成 `RemoteBridge` 初始化并**自动开启云端同步**（手机远控保持关闭，可按需开启）。设备管理与数据与隐私界面立即解除阻塞，用户可直接使用云同步并按需开启手机连接。

### 场景 3：凭据异常时在「数据与隐私」页查看与操作云同步
- **Given** 本机远程凭据处于 `IdentityUnreadable` / `IdentityInvalid`，且云同步开关处于关闭状态。
- **When** 用户打开「设置 → 数据与隐私」，或尝试点击「自动同步任务、文件和助手」开关。
- **Then** 卡片直接展示真实的本机凭据异常提示（「本机远程凭据无法读取，需要恢复」），而非误导性的「未能保存设置，请重试。」；右侧操作按钮提供「前往设备管理」（或直达修复页），不再展示无意义的 `refresh()` 重试按钮。

### 场景 4：存在活跃任务或账号切换时的安全拦截
- **Given** 用户在「设备管理」点击「重新生成本机凭据」并确认，但此时仍有运行中的对话任务，或执行期间发生退出登录/切换账号/切换企业空间。
- **When** 主进程收到 `resetIdentity` 请求或正在异步探测/备份期间。
- **Then** 请求被安全拒绝（提示稍后重试或账号已变更），原数据库、sidecar 与凭据文件保持原样不被破坏。

---

## 3. 功能需求

### FR-1：Windows `os_crypt` 密钥环冗余备份
- 仅在 `win32` 平台启用。
- 每次成功加载并解密当前活跃身份目录（兼容默认根目录和 `restoredHistoryNamespace` 目录）的 `identity.bin` 后，读取 `userData/Local State` 中的 `os_crypt.encrypted_key`（非空字符串、长度有界 `<= 64 KiB`）。
- 将该 DPAPI 密文字符串去重头插写入当前活跃身份目录下的 `os-crypt-keys.json`（JSON 格式：`{ "version": 1, "keys": ["<encrypted_key>", ...] }`，最多保留 4 个不重复历史键，文件权限 `0o600`，采用 `wx` 临时文件 + `fsync` + `rename` 原子写入）。
- 若 `Local State` 中当前的 `encrypted_key` 已位于密钥环首位，不执行任何磁盘写入（避免启动热路径无谓 I/O）。
- **绝不**存储解密后的明文 AES 密钥、**绝不**拷贝 `Local State` 中的其他字段，也不将该文件纳入数据迁移导出白名单。

### FR-2：多密钥环无损探测与启动单飞自动自愈
- 扩展 `probeRemoteProfile`（`src/main/remote/remoteProfileProbe.ts`）：
  - 除既有 `Local State.bak`、`Local State.old`、`LobsterAI.bak/old*/Local State` 外，优先读取活跃身份目录下的 `os-crypt-keys.json` 中的历史 `encrypted_key` 列表作为最高优先级候选。
  - 支持**按文件维度跨候选密钥匹配**：当 `identity.bin`、`checkpoint.bin`、`registrations/*.bin` 分属不同时期（如 `identity.bin` 用 K1 加密、后续重注册的 `registrations/*.bin` 用 K2 加密）时，可分别使用命中的候选密钥解出并组装完整结果，再统一交由上层校验并按当前主密钥重包装至 `recovered-envelopes/`。
  - 保持子进程最小权限与强校验：`resources/desktop-entry.cjs` 继续只返回结构合法的 `RemoteIdentity` JSON 或非负整数 checkpoint，绝不透传任意明文。
- **启动无损自愈（仅限原身份重包装）**：
  - 当 `initializeRemoteBridgeOnce()` 在 Windows 上首次抛出 `IdentityUnreadable` 时，若检测到活跃身份目录存在 `os-crypt-keys.json` 或 `userData` 存在常规 `Local State.bak/.old` 候选文件，调度**至多一次（单进程每账号 epoch 一次）**单飞异步无损恢复（`recoverRemoteIdentity(..., { mode: 'lossless-only' })`）。
  - 无损恢复成功并完成 `databaseInstance` / `checkpoint` / `security-v1` HMAC 完整校验后，保存 `recovered-envelopes/` 并调用 `remoteInitialization.retryRecovered()` 自动拉起 `RemoteBridge`。
  - 若无损恢复失败或无候选密钥，**绝不**自动触发 `detachRemoteHistory` / 凭据重置，维持 `IdentityUnreadable` 状态并通知前端。
- 手动点击「重新检查」（`retry: true`）时，若当前为 `IdentityUnreadable` 且在 Windows 上存在候选密钥备份，同样先尝试一次无损恢复再重新初始化（仍然绝不触发重置）。

### FR-3：常规退出链路收敛（降低 `Local State` 损坏概率）
- `src/main/main.ts` 的 `runAppCleanupAndExit` 在 `runAppCleanup()` 正常完成后：
  - 将 `isCleanupFinished = true` 后，常规退出改为调用 `app.quit()` 让 Electron/Chromium 完整执行 `will-quit` 与 `PrefService` 落盘，而不是立即调用 `app.exit(0)` 硬中断主循环。
  - 保留一个短兜底定时器（如 `3000ms`，`unref()`）：若 `app.quit()` 因异常原生窗口/句柄未能退出，再回退调用 `exitAppProcess(0)`，避免回归“后台僵尸进程”问题。
  - 清理超时（`APP_CLEANUP_WATCHDOG_MS = 10_000`）仍走 `exitAppProcess(1)`；macOS 退出确认弹窗打开期间仍保留原有 `SIGKILL` 保护；数据迁移恢复前的重启仍保留既有显式退出契约。

### FR-4：用户显式确认的本机凭据重置（安全脱困通道）
- 新增显式请求字段 `RemoteConfigureRequest.resetIdentity?: boolean`（`src/shared/remote/constants.ts`）：
  - 必须携带 `expectedAccountEpoch`，且禁止与 `enabled` / `cloudSyncEnabled` / `remoteControlEnabled` / `retry` / `reregister` / `name` / `workspace` 等其他写操作同请求混用。
  - 仅在主进程确认当前无运行中的 `remoteBridge`、且当前初始化失败为 `IdentityUnreadable` 或 `IdentityInvalid`、且账号/空间有效且无活跃任务（`!hasActiveGatewayWorkloads()`）时允许执行。
- 执行逻辑（`resetRemoteIdentity` / `recoverRemoteIdentity({ mode: 'explicit-reset' })`）：
  1. 若失败原因为 `IdentityUnreadable`，先执行一次无损探测（`probe`）；若恰好能无损恢复原身份（例如用户刚恢复了旧 `Local State`），优先无损恢复并返回，**不降级历史会话**。
  2. 若无损恢复不可行（或失败类型为 `IdentityInvalid`）：
     - 若存在上次中断遗留的 `PendingDetach`，先按匹配规则回滚其 sidecar 移动并清理标记。
     - 校验当前 `safeStorage.isEncryptionAvailable()` 且随机 UUID 加解密回环通过（否则返回 `SecureStorageUnavailable`，不改动数据库）。
     - 等待 `store.waitRunRecovery()`、校验 `verifyExecutionDatabaseHealth()`、暂停 `pauseSyncTargetProjection()`、再次校验账号代次与活跃任务。
     - 生成新 `freshNamespace = randomUUID()`；备份完整 `lobsterai.sqlite` 到 `userData/remote-restore-evidence/<freshNamespace>.sqlite`。
     - 在 `remoteIdentityRoot(appData, freshNamespace)` 下创建并回验新 `identity.bin`，并立即在 Windows 上写入该命名空间对应的 `os-crypt-keys.json`。
     - 写入 `PendingDetach`（含 `namespace: freshNamespace` 与原活跃 `identity.bin` 的 SHA-256 或缺失标记 `identityHash: null`），执行 `detachRemoteSidecars(userData, freshNamespace)` 搬移旧 sidecar 到证据目录。
     - 在单个 SQLite 事务中执行 `detachRemoteHistory(store.db, freshNamespace, false)`：
       - 将原 `confirmed` 会话的 `ownership_status` 置为 `restored_readonly`；
       - 清空 `remote_*` / `availability_*` / `local_execution_*` 旧账本（含死锁的 `pendingDisable:*`、`controlQueue:*`、`databaseInstance`、`securityJournalHead` 等），保留 `remote_write_context`、`remote_source_owner`、`remote_publication_origins`、`remote_publication_policy`；
       - 写入 `restoredHistoryNamespace = freshNamespace` 与 `remoteRecoveryNewTasksOnly = true`；
       - 注意：必须支持**已有 `restoredHistoryNamespace` 的二次重置**（旧命名空间目录完整保留在 `LobsterAI-remote-restores/<oldNamespace>/` 不删，DB 切换到 `<freshNamespace>`）。
     - 清除 `PendingDetach`，通过 `remoteInitialization.retryRecovered()` 初始化新 `RemoteBridge`，随后立即调用 `bridge.configure({ cloudSyncEnabled: true })` **顺带开启云端同步**（手机远控 `remoteControlEnabled` 保持不擅自开启，由用户按需打开；若为无损恢复则保留原 `remoteControlEnabled` 偏好），刷新 `recoveryNewTasksOnly` 状态并通知前端。
  3. 原始 `%APPDATA%\LobsterAI-remote-identity\<profileHash>\`（及可能存在的旧命名空间目录）全程保持只读、不删除。

### FR-5：前端错误呈现、恢复交互与文案修正
1. **「设置 → 设备管理」（`RemoteDeviceSettings.tsx`）**：
   - 当 `state.initializationFailure` 为 `IdentityUnreadable` 或 `IdentityInvalid`（且已登录、`!signInRequired`）时：
     - **隐藏** `disablePending`（「已在本机关闭，联网后同步」），避免在凭据不可读时给出矛盾提示。
     - 更新帮助文案：说明原有本地数据已保留，可先尝试「重新检查」；若此前未备份系统配置，可选择「重新生成本机凭据」重新启用同步与连接。
     - 在「重新检查」旁提供次级操作按钮 **「重新生成本机凭据」**。
     - 点击后打开**二次确认弹窗**（遵循现有 `Modal` 无障碍规范），清晰列出三点影响：
       1. 原有本地会话、文件和智能体会完整保留（并自动备份数据库）；
       2. 此前已云端同步的历史会话将转为只读参考，新创建的任务会正常恢复云端同步；
       3. 如手机端仍显示旧的离线设备，可在设备列表中手动移除。
     - 确认后调用 `remoteSettingsService.submit({ resetIdentity: true })`；若因当前有活跃任务失败，明确提示用户先等待或停止正在进行的任务后再重试；成功后关闭弹窗、显示轻量成功提示（区分“已无损恢复原凭据”或“已重新生成本机凭据，可重新开启同步与连接”）。
2. **「设置 → 数据与隐私」（`CloudSyncSettingsCard.tsx` + `remoteSettings.ts`）**：
   - 在 `remoteSettings.ts` 的 `reconcile()` 中：若 `current.initializationFailure` 存在且本次操作是开启云同步/远控，不再覆盖写入泛化的 `'remoteSaveFailed'`（由 `state.initializationFailure` 本身驱动精准提示）。
   - 在 `CloudSyncSettingsCard.tsx` 的 `resolveCloudSyncCardStatus()` 中：即使 `!cloudSyncOn`，只要 `state?.initializationFailure` 存在（且非静默背景错误），优先展示 `remoteConnectionFailure(state)` 对应的真实提示（如「本机远程凭据无法读取，需要恢复」），并将动作按钮改为「前往设备管理」（通过 `Settings.tsx` → `DataPrivacySettingsSection` 透传 `onOpenDeviceManagement` 回调切换至 `SettingsTabId.RemoteDevices`），而不再显示误导性的「未能保存设置，请重试。」+ 无效 `refresh()`。
   - 在 `hasCloudSyncAttention()` 中保持与阻塞提示一致，避免在已关闭状态下对非凭据问题产生噪音，但允许用户打开「数据与隐私」页时明确看到凭据不可读状态。
3. **顶部/侧边远控浮窗（`RemoteControlPopover.tsx`）**：
   - 当 `state?.initializationFailure` 存在且 `!enabled` 时，检查 `remoteAttention`（`remoteControlState.ts:184` 当前在 `!state.enabled` 时返回 `null`）：在浮窗中若用户点击开启开关触发 `initializationFailure`，由 `resolveEnableRemoteErrorKey()` 已能返回 `remoteLocalIdentityUnreadable`，同时浮窗可提供「设备管理」快捷跳转。

### FR-6：脱敏诊断日志与可观测性
- 扩展 `RemoteInitializationDiagnostic` 与 `[RemoteInitialization]` 日志（仅使用闭集枚举和布尔标记，**严禁记录任何路径、密钥、密文或原生异常原文**）：
  - 在 `desktop.remote_initialization`（`failure = identity_unreadable`）与 `desktop.identity_recovery` 中补充：
    - `reason`：`identity_missing` | `directory_not_empty` | `decrypt_failed_cipher_ok` | `decrypt_failed_cipher_broken` | `pending_detach_present` | `probe_no_candidate` | `probe_no_match` | `probe_incomplete` | `blocked_by_evidence` | `active_workloads`
    - `hasKeyRingBackup`: boolean
    - `hasLegacyProfileBackup`: boolean
    - `localStatePresent`: boolean（仅检查 `Local State` 是否存在及是否包含 `os_crypt.encrypted_key`，不输出内容）
    - `localStateNewerThanIdentity`: boolean（对比两者 `mtimeMs`，快速识别 `Local State` 被覆盖）
  - 新增 `event: 'desktop.identity_auto_recovery'` 与 `event: 'desktop.identity_reset'` 的脱敏生命周期事件，记录 `result`（`recovered_lossless` / `reset_completed` / `failed`）与闭集 `reason`。

---

## 4. 实现方案

### 4.1 整体恢复状态流转

```mermaid
flowchart TD
    A["启动 / 初始化 RemoteBridge"] --> B["loadRemoteIdentity (profileCipher + safeStorage)"]
    B -- "解密成功" --> C["Windows: 同步更新 os-crypt-keys.json (DPAPI 密文)"]
    C --> D["正常建立 RemoteBridge"]
    B -- "IdentityUnreadable" --> E{"Windows 且存在密钥环或\nLocal State 备份?"}
    E -- "是（单次单飞）" --> F["隔离进程 --lobster-remote-profile-check\n按文件匹配历史 DPAPI 密钥"]
    F -- "全部解密 + 校验 DB/checkpoint/security-v1 通过" --> G["saveRecoveredEnvelope\n用当前 safeStorage 重包装"]
    G --> H["retryRecovered() 原身份无损上线"]
    E -- "否" --> I["维持 IdentityUnreadable\nUI 精准提示（不再吞成 remoteSaveFailed）"]
    F -- "无匹配 / 校验不通过" --> I
    I --> J{"用户操作"}
    J -- "重新检查 (retry)" --> K["再次尝试无损探测 + 重新初始化\n（绝不重置）"]
    J -- "重新生成本机凭据 + 二次确认\n(resetIdentity)" --> L{"无活跃任务 & 账号一致 &\nsafeStorage 健康?"}
    L -- "否" --> M["安全拒绝并提示原因"]
    L -- "是" --> N["先再试一次无损探测（IdentityUnreadable）"]
    N -- "无损成功" --> H
    N -- "无果 / IdentityInvalid" --> O["备份 SQLite & sidecar 至 remote-restore-evidence\n新建 namespace 身份 + 写入新 os-crypt-keys.json\ndetachRemoteHistory(false) 清理旧账本"]
    O --> P["retryRecovered() 新身份就绪（旧同步会话只读）"]
```

### 4.2 Windows `os_crypt` 密钥环模块（新增纯模块 `src/main/remote/remoteOsCryptKeyBackup.ts`）

为保持大文件简洁和便于纯单测，将密钥环读写与 `Local State` 检查抽取为独立小模块 `src/main/remote/remoteOsCryptKeyBackup.ts`：

- **常量定义**（遵循 `as const` 规则）：
  ```ts
  export const REMOTE_OS_CRYPT_KEY_RING_FILE = 'os-crypt-keys.json';
  const MAX_KEY_RING_ENTRIES = 4;
  const MAX_LOCAL_STATE_BYTES = 1024 * 1024;
  const MAX_ENCRYPTED_KEY_CHARS = 65536;
  ```
- **`readLocalStateEncryptedKey(userData: string): { present: boolean; encryptedKey: string | null; mtimeMs: number | null }`**
  - 使用 `lstatSync` 检查常规文件且 `<= 1 MiB`，解析 JSON 中的 `os_crypt.encrypted_key`（非空字符串且长度受限）；任意异常吞为 `{ present, encryptedKey: null, mtimeMs }`，不阻断启动。
- **`syncOsCryptKeyRing(identityDir: string, userData: string): void`**
  - 仅在 `process.platform === 'win32'` 时由调用方触发。
  - 读取 `Local State` 中的 `encryptedKey`；读取现有 `path.join(identityDir, REMOTE_OS_CRYPT_KEY_RING_FILE)`（容忍缺失或损坏）。
  - 若 `existing[0] === encryptedKey`，直接返回（零写入）。
  - 构造 `[encryptedKey, ...existing.filter(k => k !== encryptedKey)].slice(0, MAX_KEY_RING_ENTRIES)`，通过 `wx` 临时文件 + `fsyncSync` + `renameSync` 原子写入 `{ version: 1, keys }`（权限 `0o600`）。
  - 写入失败仅记录脱敏 `console.warn`，绝不影响正常 `RemoteBridge` 启动。
- **`readOsCryptKeyRing(identityDir: string): string[]`**
  - 有界读取（`<= 256 KiB`），验证结构后返回合法字符串数组；损坏或不存在返回 `[]`。

**调用时机**：
1. `src/main/libs/mobileRemoteControl.ts`：`loadRemoteIdentity` 与 `createRemoteDatabaseFence` 成功后（确认当前活跃身份可读），若 `process.platform === 'win32'`，调用 `syncOsCryptKeyRing(activeIdentityDir, rawUserData)`。
2. `src/main/remote/remoteIdentityRecovery.ts`：无损恢复写入 `recovered-envelopes/` 成功后，以及显式重置在新命名空间 `loadRemoteIdentity` 成功后，调用 `syncOsCryptKeyRing`。

### 4.3 多密钥按文件探测升级（`src/main/remote/remoteProfileProbe.ts` + `resources/desktop-entry.cjs`）

- 升级 `probeRemoteProfile(userData: string, bytes: Buffer[], options?: { identityDir?: string })`：
  - 候选密钥来源（按优先级去重）：
    1. 若提供 `identityDir`，读取 `readOsCryptKeyRing(identityDir)` 中的所有 `encrypted_key`（跳过与当前 `userData/Local State` 中相同但已失败的那个 key，避免浪费一次子进程启动）。
    2. 既有传统备份文件：`Local State.bak`、`Local State.old`、`%APPDATA%/LobsterAI.bak/Local State`、`%APPDATA%/LobsterAI.old*/Local State` 中解析出的 `os_crypt.encrypted_key`。
  - **按文件逐一收敛**：
    - 维护 `resolved: Array<string | null> = bytes.map(() => null)`。
    - 对每个去重后的候选 `encrypted_key`，仅将尚未解出的文件子集连同其原始索引（保留 `index === 1 && isCheckpoint` 语义）发送给隔离进程 `--lobster-remote-profile-check`（单进程检查即可，不需要所有文件都被同一把密钥加密）。
    - 在 `resources/desktop-entry.cjs` 中支持接收 `{ items: Array<{ kind: 'identity' | 'checkpoint' | 'registration'; ciphertext: string }> }`（兼容旧 `{ ciphertexts }` 格式以便向后兼容测试）：逐项 `try { safeStorage.decryptString } catch { return null }`，单项失败不中断其余项，返回 `{ values: Array<string | null> }`，同时继续对每个成功项做严格的 schema 白名单校验（UUID / 43 位 base64url / 非负整数 / `registrationScope === installationId`）。
    - 若一轮探测结束后 `resolved.every(v => v !== null)`，返回 `resolved as string[]`；若全部候选试完仍有未解出项，且无候选因 I/O 中断未完成，返回 `null`。
  - **严格保留防伪检测**：沿用 [remoteProfileProbe.ts:65](file:///Users/wangning/Dev/test3/LobsterAI/src/main/remote/remoteProfileProbe.ts#L65) 校验——若隔离进程启动后 Chromium 篡改了临时 `Local State` 里的 `encrypted_key`，视为该候选不可用（不误判为不匹配）。

### 4.4 启动单飞无损自愈与显式凭据重置（`remoteIdentityRecovery.ts` + `handlers.ts` + `main.ts`）

1. **拆分 `remoteIdentityRecovery.ts` 模式**（使用 `as const` 常量）：
   ```ts
   export const RemoteIdentityRecoveryMode = {
     LosslessOnly: 'lossless_only',
     Enable: 'enable',
     ExplicitReset: 'explicit_reset',
   } as const;
   export type RemoteIdentityRecoveryMode =
     typeof RemoteIdentityRecoveryMode[keyof typeof RemoteIdentityRecoveryMode];
   ```
   - `LosslessOnly`：仅执行 `probe` → 验证 `databaseInstance` / `checkpoint` / `security-v1` MAC → `saveRecoveredEnvelope` → 更新 `os-crypt-keys.json`。**绝不**进入 `detachRemoteHistory`。
   - `Enable`：保持原有逻辑（先无损探测；仅当无 `hasIdentityEvidence`、无 `namespace`、无未恢复 sidecar 时才允许自动 detach）。
   - `ExplicitReset`：
     - 若当前失败为 `IdentityUnreadable` 且 `identity.bin` 存在且大小合法，先尝试一次无损探测；若能无损恢复直接返回 `{ outcome: 'recovered_lossless' }`（用户零损失）。
     - 否则允许在 `hasIdentityEvidence(store)` 或已有 `namespace` 的情况下执行安全重建：
       - 回滚任意遗留的 `PendingDetach`（若 `pending.identityHash` 与当前文件匹配或同为缺失标记）。
       - 检查 `hasUnrestoredRemoteSidecars(userData)`：若仍有未回滚的损坏 sidecar 目录，拒绝覆盖并返回 `LocalStorageUnavailable`。
       - 验证当前 `safeStorage` 加解密回环。
       - 执行 `store.waitRunRecovery()` → `verifyExecutionDatabaseHealth()` → `pauseSyncTargetProjection()` → `assertCurrent()`。
       - 备份 `lobsterai.sqlite` 至 `remote-restore-evidence/<fresh>.sqlite`。
       - 在 `remoteIdentityRoot(appData, fresh)` 下调用 `loadRemoteIdentity(..., cipher, true)` 创建新身份，并写入新命名空间的 `os-crypt-keys.json`。
       - 关闭 `store.history`，持久化 `PendingDetach`（支持 `identityHash: string | null`），执行 `detachRemoteSidecars(userData, fresh)`。
       - 在 SQLite 事务中调用 `detachRemoteHistory(store.db, fresh, false)`，写入 `RemoteHistoryRestore.NewTasksOnly = true`，并清理 `PendingDetach`。
       - 返回 `{ outcome: 'reset_completed' }`。
   - **修复 `PendingDetach` 回滚对二次重置的兼容**：
     - 扩展 `PendingDetach` 记录结构为 `{ namespace: string; previousNamespace?: string | null; identityHash: string | null }`，校验时比对 `store.get(RemoteHistoryRestore.NamespaceKey) === (pending.previousNamespace ?? null)`，并按当前活跃 `identity.bin` 哈希（不存在时为 `null`）匹配，确保即使上次是在已有 `namespace` 上重置中断也能安全回滚。

2. **启动单飞无损自愈接入（`src/main/main.ts`）**：
   - 维护 `autoLosslessRecoveryAttemptedEpoch: string | null = null`。
   - 在 `startRemoteForCurrentAccount()` 捕获 `IdentityUnreadable` 后，若满足：
     - `process.platform === 'win32'`
     - `autoLosslessRecoveryAttemptedEpoch !== getRemoteAccountEpoch()`
     - `!recoveringRemoteIdentity && !isQuitting && gotTheLock && remoteStartupReady && accountRuntimeReady`
     - `hasWindowsKeyRecoveryCandidate(activeIdentityDir, userData)` 为真（存在 `os-crypt-keys.json` 或 `Local State.bak/.old`）
   - 则标记 `autoLosslessRecoveryAttemptedEpoch = epoch` 并异步触发一次 `recoverIdentityLossless()`；成功后调用 `remoteInitialization.retryRecovered()` 并 `remoteSettingsController?.notify()`。

3. **IPC 契约与 Handler（`constants.ts` / `configureRemoteSettings.ts` / `handlers.ts`）**：
   - `RemoteConfigureRequest` 新增 `resetIdentity?: boolean`。
   - `configureRemoteSettings.ts` 校验：`if (input.resetIdentity !== undefined && (typeof input.resetIdentity !== 'boolean' || !input.expectedAccountEpoch)) throw new Error('Invalid identity reset request');`，且 `resetIdentity: true` 时拒绝合并其他配置变更字段。
   - `handlers.ts`：
     - `changes.resetIdentity === true` 路由至 `deps.resetIdentity()`（在 `main.ts` 中调用 `recoverRemoteIdentity({ mode: RemoteIdentityRecoveryMode.ExplicitReset, ... })` + `remoteInitialization.retryRecovered()`）。
     - 若存在活跃任务（`hasActiveGatewayWorkloads()`），抛出专用错误码 `RemoteSettingsError.ActiveWorkloads`（`as const`），避免前端展示含糊错误。
     - `changes.retry === true` 且当前 `initializationFailure === IdentityUnreadable` 且在 Windows 存在候选密钥备份时，先走一次 `deps.recoverLossless()` 再执行 `initializeRemoteBridge(true)`。
   - 为避免给本已庞大的 `src/main/main.ts` 增加复杂度，将 Windows 密钥备份探测与单飞恢复协调逻辑封装在 `src/main/remote/` 新模块中，`main.ts` 仅做极薄的依赖装配。

### 4.5 退出流程收敛（`src/main/main.ts`）

- 在 `runAppCleanupAndExit`（[main.ts:17093-17115](file:///Users/wangning/Dev/test3/LobsterAI/src/main/main.ts#L17093-L17115)）的 `.finally()` 中：
  - 将 `isCleanupFinished = true; isCleanupInProgress = false;` 后：
    - 若是 macOS 且 `appQuitConfirmationGate.isPromptOpen()`，保持原 `exitAppProcess(0)`（`SIGKILL`）。
    - 否则启动一个 `3000ms` 兜底定时器（`.unref()`）调用 `exitAppProcess(0)`，并先执行 **`app.quit()`**，让 Chromium 正常触发 `will-quit` 并完成 `Local State` / `Preferences` 刷盘。
  - Watchdog 超时（10s）仍直接调用 `exitAppProcess(1)`。

### 4.6 前端交互与状态修正

1. **`src/renderer/services/remoteSettings.ts`**：
   - `reconcile()`：
     - 新增 `RemoteSettingsError.ActiveWorkloads` 识别分支，直接透出错误码不走 `remoteSaveFailed`。
     - 当 `current.initializationFailure` 存在且本次请求为开启云同步/远控时，若 `current.initializationFailure` 已清晰描述根因，将 `error` 设为 `null`（让各视图统一由 `state.initializationFailure` 渲染一致的本地凭据异常状态，不叠加重复/模糊的 `remoteSaveFailed`）。
   - `confirmsChanges()`：支持 `changes.resetIdentity === true` 的确认判定（`!state.initializationFailure` 即视为重置成功）。
   - `RemoteTelemetryUiAction` 新增 `ResetIdentity: 'reset_identity'`（同步更新 `src/shared/remote/telemetryUi.ts`）。

2. **`src/renderer/components/settings/CloudSyncSettingsCard.tsx` + `DataPrivacySettingsSection.tsx` + `Settings.tsx`**：
   - 新增 `SyncNoticeAction.ManageDevices = 'manage_devices'`。
   - `CloudSyncSettingsCardProps` 新增可选回调 `onOpenDeviceManagement?: () => void`（由 `Settings.tsx` 传入 `() => setActiveTab(SettingsTabId.RemoteDevices)`，经 `DataPrivacySettingsSection` 透传）。
   - `resolveCloudSyncCardStatus()` 在 `!cloudSyncOn` 分支中：
     - 若 `!error && isBlockingCloudSyncFailure(failureKey)`（特别是 `state?.initializationFailure` 存在时），返回：
       - `badgeTone: SettingsStatusTone.Warning`（或 `Neutral` + 明确 danger notice）
       - `syncNotice: { tone: SyncNoticeTone.Danger, message: t(failureKey), action: SyncNoticeAction.ManageDevices }`（无回调时降级为 `Reconnect`）
     - 若 `error` 与 `state?.initializationFailure` 同时存在，优先展示 `failureKey` 而非 `'remoteSaveFailed'`。
   - 在 `CloudSyncSettingsCard` 的开关点击处理中：若 `state.initializationFailure` 为 `IdentityUnreadable` / `IdentityInvalid`，点击开关不再盲目触发 `ownershipBatchService.requestEnableCloudSync()` 导致无意义报错，而是直接跳转「设备管理」或聚焦提示区。

3. **`src/renderer/components/remote/RemoteDeviceSettings.tsx`**：
   - `disablePending` 增加 `!initializationFailed` 门禁：
     ```ts
     const disablePending = Boolean(state && !initializationFailed && !state.enabled && !state.localDisableUnsaved
       && (state.settingsSyncStatus === RemoteSyncStatus.Pending || state.settingsSyncStatus === RemoteSyncStatus.Error));
     ```
   - 新增 `canResetIdentity = Boolean(state?.owner && !signInRequired && (state.initializationFailure === RemoteInitializationFailure.IdentityUnreadable || state.initializationFailure === RemoteInitializationFailure.IdentityInvalid))`。
   - 在「重新检查」按钮同排增加次级按钮「重新生成本机凭据」（`ACTION_CLASS`），点击打开二次确认 `Modal`，确认按钮执行 `submit({ resetIdentity: true }, DeviceAction.ResetIdentity)`。
   - 成功后通过 `feedback` 展示恢复结果提示，并自动恢复 `remoteDeviceConnectionsService` 轮询与设备开关展示。

4. **中英文文案（`src/renderer/services/i18n.ts`、`src/main/i18n.ts`）**：
   - 新增/更新中英双语键（遵循 `AGENTS.md` 不硬编码用户可见文案）：
     - `remoteLocalIdentityRecoveryHelp`：更新为「原有本地数据已保留。可先尝试重新检查；若无法恢复原凭据，可重新生成本机凭据以恢复同步与连接。」
     - `remoteResetIdentityAction` / `remoteResettingIdentity`：「重新生成本机凭据」 / 「正在重新生成…」
     - `remoteResetIdentityModalTitle`：「重新生成本机同步凭据」
     - `remoteResetIdentityModalDesc`：清晰说明 3 点影响（保留本地数据并备份、原已同步会话转为只读参考、新建任务恢复同步且手机端可移除旧设备）
     - `remoteResetIdentityConfirm`：「确认重新生成」
     - `remoteResetIdentitySuccess`：「已重新生成本机凭据并开启云端同步，原有会话已保留为只读历史。」
     - `remoteResetIdentityActiveWorkloads`：「当前有正在运行的任务，请等待完成或停止后再重新生成凭据。」
     - `cloudSyncGoToDeviceManagement`：「前往设备管理」

---

## 5. 边界情况与安全约束

| 场景 | 处理方式 |
|---|---|
| `Local State` 被清空/覆写，但 `os-crypt-keys.json` 存在且 Windows 用户密码未强改 | 启动单飞无损自愈通过隔离进程解出原 `identity.bin`（含 `checkpoint.bin` / `registrations/*.bin`），完整验证 `databaseInstance`、`checkpoint` 与 `security-v1` HMAC 后重包装至 `recovered-envelopes/`，原身份上线，**零数据降级** |
| 经历过一次无损恢复后（`identity.bin` 由 K1 加密、后续新注册文件由 K2 加密），`Local State` 再次被重置为 K3 | `os-crypt-keys.json` 保留最多 4 个不重复历史键（同时保留 K1 与 K2），按文件跨密钥匹配全部解出并统一用 K3 重包装 |
| Windows 管理员强改密码导致 DPAPI 失效，旧 `os-crypt-keys.json` 全部解不开 | 隔离进程探测发现 Chromium 无法用旧密钥解密（或篡改了临时 `Local State`），判定不可恢复并保持 `IdentityUnreadable`，不陷入重试循环；用户可通过「重新生成本机凭据」安全脱困 |
| 存量故障机升级到新版本（升级前已丢 `Local State`，无 `os-crypt-keys.json`） | 启动保持 `IdentityUnreadable` 不静默修改数据；「数据与隐私」不再吞成 `未能保存设置`，引导至「设备管理」一键二次确认重置凭据 |
| 已通过数据迁移/历史重置存在 `restoredHistoryNamespace` 后，再次发生凭据不可读 | `syncOsCryptKeyRing` 与 `probeRemoteProfile` 均定位到当前活跃命名空间目录；若仍需重置，`ExplicitReset` 允许从旧 `namespace` 切换到新 `freshNamespace`，旧命名空间目录原样保留 |
| `ExplicitReset` 期间恰好有活跃 Agent 对话、账号切换或退出登录 | `hasActiveGatewayWorkloads()` 返回 `ActiveWorkloads` 明确拒绝；异步步骤前后均执行 `assertCurrent()`，任何代次变化立即中止，不落库不搬移文件 |
| `ExplicitReset` 搬移 sidecar 后、SQLite 事务提交前进程崩溃 | `PendingDetach` 持久化在 SQLite 中，下次重置或启动校验检测到后优先回滚 sidecar 搬移，确保数据库与 sidecar 一致 |
| `identity.bin` 自身字节损坏超限或被删除（`IdentityInvalid` / 缺失） | `ExplicitReset` 允许 `identityHash: null` 完成隔离重建（先备份原 SQLite 并保留原目录），不因 `readBounded(identityFile)` 抛 `ENOENT` 或 `IdentityInvalid` 而卡死 |
| 卸载应用并选择 `--delete-app-data` | `os-crypt-keys.json` 位于 `<profileHash>/` 目录内，既有 `scripts/support/remote-identity/after-profile-removal.ps1` / `.sh` 会连同目录一并清理，无残留 |
| 非 Windows 平台（macOS / Linux） | 不写入 `os-crypt-keys.json`、不启动 Windows profile 探测子进程；若发生钥匙串不可读，同样支持显式二次确认的「重新生成本机凭据」安全脱困 |
| `app.quit()` 优雅退出卡住 | 3 秒兜底定时器触发 `exitAppProcess(0)`，既保障 Chromium 正常落盘 `Local State`，又不回归僵尸进程问题 |

---

## 6. 涉及文件

| 模块 | 文件路径 | 变更内容 |
|---|---|---|
| 共享常量与契约 | `src/shared/remote/constants.ts` | `RemoteConfigureRequest` 新增 `resetIdentity`；`RemoteSettingsError` 新增 `ActiveWorkloads` |
| 遥测常量 | `src/shared/remote/telemetryUi.ts` | `RemoteTelemetryUiAction` 新增 `ResetIdentity` |
| Windows 密钥环备份 | `src/main/remote/remoteOsCryptKeyBackup.ts`（新增） | 读取 `Local State` `os_crypt.encrypted_key`、原子维护 `os-crypt-keys.json`、生成脱敏诊断元数据 |
| 隔离进程探测 | `src/main/remote/remoteProfileProbe.ts`、`resources/desktop-entry.cjs` | 接入 `os-crypt-keys.json` 优先候选、支持多密钥按文件匹配 |
| 身份恢复与重置 | `src/main/remote/remoteIdentityRecovery.ts` | 区分 `LosslessOnly` / `Enable` / `ExplicitReset` 模式；支持有历史证据及已有 `namespace` 的安全重置与中断回滚 |
| 诊断与初始化 | `src/main/remote/remoteInitialization.ts`、`src/main/libs/mobileRemoteControl.ts` | 成功加载后同步写入密钥环；补充闭集脱敏诊断字段 |
| IPC 与主进程装配 | `src/main/remote/configureRemoteSettings.ts`、`src/main/ipcHandlers/remote/handlers.ts`、`src/main/main.ts` | 校验并路由 `resetIdentity`、接入启动单飞无损自愈、正常退出改走 `app.quit()` + 3s 兜底 |
| 渲染层状态与 UI | `src/renderer/services/remoteSettings.ts`、`src/renderer/components/settings/CloudSyncSettingsCard.tsx`、`src/renderer/components/settings/DataPrivacySettingsSection.tsx`、`src/renderer/components/Settings.tsx`、`src/renderer/components/remote/RemoteDeviceSettings.tsx`、`src/renderer/components/remote/RemoteControlPopover.tsx` | 修复吞错、隐藏冲突的 `disablePending`、新增二次确认「重新生成本机凭据」弹窗与「前往设备管理」跳转 |
| 国际化 | `src/renderer/services/i18n.ts`、`src/main/i18n.ts` | 补齐中英文文案 |

---

## 7. 验收标准与测试计划

### 7.1 自动化测试（Vitest）
1. **密钥环备份与探测单测**（`remoteOsCryptKeyBackup.test.ts`、`remoteProfileProbe.test.ts`、`tests/remoteProfileWindows.test.ts`）：
   - 正常解密后写入 `os-crypt-keys.json`，重复启动不重复写盘；最多保留 4 键去重；不写入任何明文密钥或无关字段。
   - 模拟 `Local State` 被覆盖后，通过 `os-crypt-keys.json` 单密钥及多时期多密钥（`identity.bin` 用 K1、`registrations/*.bin` 用 K2）均能 100% 无损恢复并重包装至 `recovered-envelopes/`。
   - 模拟 Chromium 篡改临时 `Local State`（DPAPI 失效）时，探测拒绝误判并保持安全阻塞。
2. **显式凭据重置单测**（`remoteIdentityRecovery.test.ts`、`handlers.test.ts`、`configureRemoteSettings.test.ts`）：
   - `LosslessOnly` 与 `retry: true` 绝不触发 `detachRemoteHistory`。
   - `ExplicitReset` 在 `hasIdentityEvidence(store) === true`、存在 `pendingDisable`、以及已有 `restoredHistoryNamespace` 二次重置场景下均能成功备份 SQLite + sidecar、切换新 namespace、将旧 `confirmed` 会话转为 `restored_readonly`、保留原 `identity.bin` 不删，并在事务失败/中断后完整回滚。
   - `ExplicitReset` 遇到 `IdentityUnreadable` 但恰好可无损恢复时，优先走无损恢复且不将历史会话设为只读。
   - 存在活跃任务或账号切换时安全拒绝。
3. **渲染层逻辑单测**（`remoteSettings.test.ts`、`CloudSyncSettingsCard.test.ts`、`RemoteDeviceSettings.test.ts`、`remoteControlState.test.ts`）：
   - 云同步关闭态 + `IdentityUnreadable` 时，`CloudSyncSettingsCard` 展示 `remoteLocalIdentityUnreadable` 和「前往设备管理」，不展示 `remoteSaveFailed`。
   - `RemoteDeviceSettings` 在 `IdentityUnreadable` / `IdentityInvalid` 下隐藏 `remoteDisabledPending`，展示「重新生成本机凭据」入口与确认弹窗；确认后正确提交 `{ resetIdentity: true }`。
4. **静态检查与编译**：
   - `npm run compile:electron`、`npx tsc`、受影响文件 CI 级别 `npx eslint --max-warnings 0`。

### 7.2 Windows 真机验证清单
1. **无损自愈复现验证**：Windows 11 实机登录并开启云同步，确认生成 `os-crypt-keys.json`；退出应用后手动删除或替换 `%APPDATA%\LobsterAI\Local State`；重启应用，验证自动无损恢复原 `deviceId`、历史会话仍可继续对话（非只读）、无需重新绑定。
2. **永久丢密钥脱困验证**：清空 `os-crypt-keys.json` 与 `Local State` 模拟存量故障机重启：
   - 验证「数据与隐私」显示准确的本机凭据提示与「前往设备管理」，不再显示「未能保存设置，请重试。」；
   - 验证「设备管理」不再显示「已在本机关闭，联网后同步」，点击「重新生成本机凭据」并二次确认后，成功解除死锁、旧同步会话转为只读、新建任务云端同步与手机连接恢复正常、原 `identity.bin` 与 `remote-restore-evidence/` 备份完整存在。
3. **退出稳定性验证**：Windows / macOS 常规退出（托盘退出、快捷键退出、含自动更新重启）均正常退出且无后台残留进程，日志中无 `App cleanup did not finish` 或退出后 SQLite 异步报错异常扩散。
