# 账号数据云端同步与历史任务批量同步设计文档

日期：2026-12-01。状态：待评审。

关联文档：[手机远程控制迁移到 DSH 设计方案](../mobile-remote-control/2026-11-26-dsh-remote-control-migration-design.md) · [桌面修复与接入方案](../mobile-remote-control/2026-11-27-dsh-desktop-remediation-design.md) · [桌面端加固方案](../mobile-remote-control/2026-11-28-dsh-desktop-hardening-design.md)。

**核心产品决策基线**：

1. **云端同步与手机远控解耦**：将原有单一开关拆分为 **L1「账号数据云端同步」** 与 **L2「手机远程访问」** 两层能力，支持先独立上线「账号数据云端同步」。
2. **新老用户差异化默认值**：**新用户默认开启**云端同步，**老用户默认关闭**云端同步；用户随时可自主开启或关闭。
3. **单向依赖约束**：使用「手机远程访问」**必须**开启「账号数据云端同步」（`remoteControlEnabled => cloudSyncEnabled`）；关闭云端同步会联动关闭手机远程访问，关闭手机远程访问不影响云端同步。
4. **历史任务统一一次确认**：不做无确认静默归属；老用户首次开启云端同步（或已开启但存在未归属老历史）时，**统一弹出一次「一键全部同步」确认弹窗**，由用户显式确认目标账号/空间和同步范围。

---

## 1. 概述

### 1.1 问题/背景

当前实现中，“账号数据同步至云端”与“允许手机远程控制本机”通过同一个 `enabled` 开关强耦合在一起，同时为了防范多账号/跨空间误传，采取了“老历史永不自动认领 + 无批量同步入口”的极端保守策略，导致以下问题：

1. **产品边界耦合过重**：
   - 用户只是希望把本机账号数据同步到云端（留存/多端查看），却必须打开“允许手机连接此电脑”并暴露远控能力；反之，研发侧也无法先独立灰度上线“账号数据云端同步”，再分阶段开放“手机远程访问”。
   - 界面文案全部与“手机连接 / 手机同步”绑定（如 `ownershipMobileContentSync`、`ownershipContentSync_local`），未能建立清晰中性的“账号云端同步”心智。
2. **老用户默认行为与历史迁移割裂**：
   - 新安装用户已启用强制登录（`AuthAccessPolicy.LoginRequired`），所有新建会话在创建事务中自动写入 `cowork_session_ownership`（`confirmed`）并进入同步队列。
   - 所有从旧版本升级的老用户（`AuthAccessPolicy.LegacyOptional`，即便升级前早已登录）或历史访客用户，其旧 `cowork_sessions` 在 `cowork_session_ownership` 中均为空（匿名/仅本机可见），自定义 Agent 在 `agent_ownership` 中为 `anonymous`，默认主助手 `main` 为 `default`。
   - 当前 `main` 的 `canAssociate` 恒为 `false`，且单任务关联不包含普通 fork、续聊旧任务不写入归属，导致老用户不得不对着几十上百条历史任务逐条执行「右键 → 关联账号 → 预览弹窗 → 确认关联」，体验极差且极易误以为“同步功能坏了”。
3. **批量历史同步缺少热优先调度**：
   - 现有 `RemoteTaskSyncState.pendingCandidates`、`RemoteStore.nextProjectionWork` 与 `RemoteAvailabilityPublisher.candidates` 的主分页扫描仍以 `dirty_at` / `local_id`（UUID 字典序）为主，大批量历史一次性入队后无法保证最近活跃任务优先完成同步。

#### 业界实践参考

- **DSH（DeepSeek Harness）**：设备级一次授权即可访问本机全量历史，逐会话勾选仅用于面向他人的 LiveShare。
- **Claude Code（Remote Control）**：支持全局开关、单会话 `/rc` 即时带历史接入，以及面向存量的统一导入向导。
- **OpenAI Codex（App / Codex Remote）**：数据底座与远控分层，强账号绑定下的线程天然同步，以活跃时间优先呈现。
- **Chrome / Notion / 微信桌面等本地转云产品**：采用“用户开启同步 + 一次性显式合并确认（One-time Consent）”，兼顾公用电脑/企业空间隐私红线与一键迁移体验。

### 1.2 目标与非目标

**目标**：

1. 建立 **L1 账号数据云端同步** 与 **L2 手机远程访问** 的分层开关、依赖约束与独立能力矩阵，支持**先独立上线账号数据云端同步**，后续无缝叠加手机远程访问。
2. 实现**新用户默认开启、老用户默认关闭**的持久化默认策略（复用 `AuthAccessPolicy`，尊重用户显式配置与换机恢复安全约束）。
3. 当老用户主动开启云端同步（或已开启但尚有未归属历史）时，**统一弹出一次「一键全部同步」确认弹窗**，支持全部历史 / 近 30 天 / 自定义选择，1 次确认完成批量归属与同步。
4. 解除默认主助手 `main` 的批量关联盲区，并将所有用户数据同步入口、历史补同步、同步进度与异常诊断统一收敛到「设置 → 数据与隐私（账号数据云端同步）」单一控制台（高频侧栏、聊天主界面、连接手机与设备管理不再分散露出同步入口；设备管理仅保留单向轻量跳转链接）。
5. 实现**按连通分量原子隔离、部分跳过、分片事务、幂等恢复**的批量归属引擎，并将三通道同步调度升级为**最近活跃优先（`updated_at DESC`）**。

**非目标**：

- 不做无用户确认的静默自动归属历史任务。
- 不修改已确认属于其他账号/其他空间的会话归属，不覆盖换机只读恢复记录（`restored_readonly`）或隔离记录（`quarantined`）。
- 本期聚焦**本机 → 云端上行同步（任务列表、对话历史、产物摘要、自定义 Agent 目录）及双向删除同步**；多桌面之间的云端下行拉取（Cloud → Desktop B）与冷历史按需拉取（`session.hydrate`）作为后续演进阶段，不在本期实现。
- 不提供“批量撤回已上传云端历史”功能（单个任务删除沿用既有双向删除协议）。

---

## 2. 双层能力模型与状态约束

### 2.1 分层定义

| 层级 | 配置项 | 核心职责 | 默认值（无显式保存值时） |
| --- | --- | --- | --- |
| **L1 底座** | **账号数据云端同步**（`cloudSyncEnabled`） | 同步当前账号及空间下已归属的任务摘要、对话正文、交付文件/产物摘要、自定义 Agent 目录与双向删除；**不开放任何远程命令执行与远程控制写权限** | **新用户**（`AuthAccessPolicy.LoginRequired` 且非换机恢复）：**`true`（默认开启）**<br>**老用户**（`AuthAccessPolicy.LegacyOptional`）或换机备份恢复：**`false`（默认关闭）** |
| **L2 上层** | **手机远程访问**（`remoteControlEnabled`） | 在云端同步基础上，开放手机对本机的远程控制（新建任务、续发对话、停止运行、双端审批与问答、远程 Agent 设置、可选防休眠联动） | **独立上线云端同步阶段**：关闭/不暴露（`false`）<br>**上线手机远控阶段**：默认 `false`（由用户显式开启），旧内测已显式保存 `enabled: true` 的账号升级保留为 `true` |

### 2.2 状态合法性与联动规则

严格维持不变式：**`remoteControlEnabled === true` ⇒ `cloudSyncEnabled === true`**。

| 当前状态 `(cloudSync, remoteControl)` | 用户操作 | 系统行为 | 目标状态 |
| --- | --- | --- | --- |
| `(false, false)` | 打开「账号数据云端同步」 | ① 若本机存在未关联历史且该账号空间未决策过 → 弹出一次性「同步历史任务到云端」确认弹窗：<br>　- 点「开启并一键同步历史」：开启云端同步 + 批量归属所选历史 + 记 `completed`；<br>　- 点「开启，仅同步今后新建任务」：开启云端同步 + 历史留本机 + 记 `dismissed`；<br>　- 点「取消 / Esc」：取消开启，保持关闭且不记决策。<br>② 若无未关联历史或已决策过 → 直接开启云端同步。 | `(true, false)` 或保持 `(false, false)` |
| `(true, false)` | 关闭「账号数据云端同步」 | 直接关闭云端同步，断开同步连接与同步 worker；本地新建任务仍继续记录本地 `cowork_session_ownership`（保障多账号本机隔离及日后重新开启时自动续传）。 | `(false, false)` |
| `(true, false)` | 打开「手机远程访问」 | 满足前置条件，直接开启手机远程访问，增量公告远程控制能力并启动命令通道。 | `(true, true)` |
| `(false, false)` | 打开「手机远程访问」 | 弹出前置确认：“使用手机远程访问必须先开启账号数据云端同步” → 用户确认「同时开启」后联动开启两者（若存在未关联老历史且该空间未决策，顺滑衔接一次性历史批量同步弹窗）。 | `(true, true)` 或保持 `(false, false)` |
| `(true, true)` | 关闭「手机远程访问」 | 仅关闭远程控制：撤销全部远程命令能力公告、停止命令领取、安全收尾既有在途命令回执；**云端同步继续运行**。 | `(true, false)` |
| `(true, true)` | 关闭「账号数据云端同步」 | 弹出二次确认：“关闭云端同步将同时关闭手机远程访问。已同步的云端数据不受影响，后续新内容将暂停上传。”确认后原子关闭两者。 | `(false, false)` |

> **未登录态约束**：登出或处于未登录态时，云端同步与手机远程访问均不可运行；本地已保存的按账号空间维度偏好保留，重新登录对应账号后按其持久化偏好恢复。

---

## 3. 用户场景

### 场景 1：全新安装的新用户，默认开启账号数据云端同步

**Given** 用户首次全新安装 LobsterAI，系统初始化 `AuthAccessPolicy.LoginRequired`。
**When** 用户完成登录进入主界面并创建新任务。
**Then** 「账号数据云端同步」默认已开启（`cloudSyncEnabled = true`，`remoteControlEnabled = false`）；因本机无任何旧历史，不弹出历史迁移弹窗；用户创建的所有任务与自定义 Agent 自动写入当前账号归属并静默同步至云端。用户可在「设置 → 数据与隐私」随时查看同步状态或手动关闭。

### 场景 2：老用户升级到新版，默认关闭云端同步、零打扰

**Given** 用户在旧版本已有 90 个本地历史任务（75 个在 `main` 下，15 个在 2 个自定义 Agent 下），升级到新版，系统识别为 `AuthAccessPolicy.LegacyOptional`。
**When** 用户启动应用并处于登录态。
**Then** 「账号数据云端同步」默认处于关闭状态（`cloudSyncEnabled = false`），不建立云端同步连接、不弹打扰弹窗、本地历史全部照常可见可用，零额外资源开销。

### 场景 3：老用户主动开启云端同步，一键同步全部历史任务

**Given** 场景 2 中的老用户进入「设置 → 数据与隐私」，点击打开「账号数据云端同步」开关。
**When** 系统检测到本机存在 90 个未关联历史任务（含 2 个匿名自定义 Agent），且当前账号空间（如 `王宁 · 个人空间`）尚未决策过。
**Then** 立即弹出一次「同步历史任务到云端」确认弹窗：
- 清晰展示目标：`同步至「王宁 · 个人空间」`；
- 默认选中 `全部历史任务（90 个，含 2 个自定义 Agent）`，支持切换 `仅最近 30 天` 或 `自定义选择`；
- 用户点击「开启并一键同步历史」后，开关生效并在后台分片完成归属，按**最近活跃优先**顺序上传至云端，设置页实时展示温和进度（`正在同步历史任务：36 / 90`）。

### 场景 4：老用户在企业空间开启云端同步，防私人历史误混

**Given** 老用户本机有 50 个未关联的旧历史任务，当前登录在「XX 公司（企业空间）」。
**When** 用户开启「账号数据云端同步」。
**Then** 弹窗以醒目的企业空间徽标标注 `目标空间：企业空间 · XX 公司`，明确提醒“同步后仅该企业空间可见，退出或切回个人空间后隐藏”。用户可选择「开启，仅同步今后新建任务」保护私人历史，之后切回个人空间再开启云端同步时，个人空间因尚未决策过，仍会独立弹出该一次性确认窗口。

### 场景 5：老用户选择“仅同步今后新建任务”后，日后在「数据与隐私」统一补同步

**Given** 用户开启云端同步时选择了「仅同步今后新建任务」，历史任务保留在本机。
**When** 用户希望把全部或部分历史补同步到云端。
**Then** 用户进入「设置 → 数据与隐私 → 账号数据云端同步」卡片，点击 `本机历史数据 · [同步历史]`，在弹窗中可一键同步全部、仅同步最近 30 天，或切换到「自定义选择」（支持搜索、按 Agent 折叠/整组勾选及分批展开单任务）精准补同步；主界面侧栏、任务右键菜单、聊天页与连接手机/设备管理不再分散堆叠同步入口。

### 场景 6：未来开启手机远程访问时强制校验云端同步前置条件

**Given** 手机远程访问功能开放后，某老用户的「账号数据云端同步」处于关闭状态。
**When** 用户打开侧栏「连接手机」或「设置 → 远程设备」，点击开启「允许手机远程访问此电脑」。
**Then** 系统弹出提示：“使用手机远程访问必须先开启账号数据云端同步。”提供「同时开启」主按钮；用户确认后原子开启云端同步与手机远程访问，若存在未同步老历史且未决策过，紧接弹出一次性历史批量同步弹窗。若用户之后关闭「手机远程访问」，云端同步继续保持开启；若用户直接关闭「账号数据云端同步」，则弹出确认并联动关闭「手机远程访问」。

### 场景 7：批量历史中混有运行中或冲突任务（部分跳过不阻断）

**Given** 本机有 100 个未关联历史任务，其中 1 个正在运行（`running`）、1 个存在历史孤儿 `remote_sync`。
**When** 用户确认一键同步全部历史。
**Then** 预览明确提示“可同步 98 个，2 个因正在执行或状态受限将自动跳过”；提交后 98 个健康任务全部完成归属并同步，被跳过的 2 个任务保留原状，不阻断整体流程。

### 场景 8：批量归属途中切号 / 切空间 / 进程意外退出

**Given** 300 个历史任务正在分片归属，已提交前 100 个。
**When** 用户切换账号/空间或进程崩溃。
**Then** 切号立即经 `accountGeneration` 栅栏中止后续分片，已提交的 100 个归属原账号，未提交的 200 个保持匿名；同账号重启后，已完成分片保持幂等不重复处理，剩余未同步任务可一键续跑。

---

## 4. 功能需求

### FR-1：解耦的「账号数据云端同步」开关与新老用户默认策略

1. **持久化维度**：按 `(owner.userId, owner.scopeKey, normalizedRoute)` 独立持久化：
   - `cloudSyncEnabled?: boolean`
   - `remoteControlEnabled?: boolean`
2. **默认值解析规则**（优先级从高到低）：
   1. 未登录（`owner === null`）→ `(false, false)`；
   2. 存在显式保存的新版双字段偏好 → 读取保存值，并强制归一化 `remoteControlEnabled = cloudSyncEnabled && remoteControlEnabled`；
   3. 存在旧版显式保存的远控偏好（`desktopStartup` / 旧 `settings.enabled`）：
      - 若旧值为 `true` → 迁移为 `(cloudSyncEnabled: true, remoteControlEnabled: 手机远控功能已开放 ? true : false)`；
      - 若旧值为 `false` → 迁移为 `(false, false)`；
   4. 换机/备份恢复（存在 `RemoteHistoryRestore.NamespaceKey`）→ 强制 `(false, false)`，需用户显式开启；
   5. 其余首次判定按 `AuthAccessPolicy`：
      - **`AuthAccessPolicy.LoginRequired`（新用户）** → `(cloudSyncEnabled: true, remoteControlEnabled: false)`；
      - **`AuthAccessPolicy.LegacyOptional`（老用户）** → `(cloudSyncEnabled: false, remoteControlEnabled: false)`。
3. **关闭云端同步时的本地归属行为**：
   - 本地新建会话仍按现有逻辑写入 `cowork_session_ownership`（保证本机多账号隔离，且重新开启云端同步后自动增量上传，不制造新的匿名历史）；
   - 关闭后完全停止后台同步连接与投影/上传 worker，本地任务创建、对话、停止、删除 100% 独立可用。
4. **独立上线开关（Feature Gate）**：
   - 手机远程访问 UI 入口与 L2 能力受独立特性配置控制；当仅上线“账号数据云端同步”时，侧栏手机入口与远程设备控制开关隐藏，仅保留「设置 → 数据与隐私 → 账号数据云端同步」与任务归属/批量同步入口，后端强制 `remoteControlEnabled = false`。

### FR-2：纯云端同步模式 vs 远控模式的能力隔离

- **纯云端同步模式（`cloudSyncEnabled = true, remoteControlEnabled = false`）**：
  - 仅同步已归属的会话摘要、消息内容、产物摘要、自定义 Agent 目录与双向删除；
  - 禁用全部远程命令能力（`session.create`、`session.continue`、`run.cancel`、`approval.respond`、`question.respond`）、禁用 `agent_selection_v1`、`agent_settings_v1`、`approval_dual_control_v1` 与远端输入准备；
  - `RemoteBridge.claim()` 短路返回 `false`，不发起命令轮询，任何迟到/意外命令在 `commandAdmitted()` 拒绝；
  - 不自动拉起系统防休眠（`prevent_sleep_enabled` 保持独立通用设置）。
- **远控模式（`cloudSyncEnabled = true, remoteControlEnabled = true`）**：
  - 完整启用全部已验证远程控制能力与命令核对闭环（沿用既有 DSH 远控设计）。

### FR-3：一次性「一键全部同步」确认弹窗（`LegacyHistorySyncModal`）

1. **两种触发途径**：
   - **途径 A（主路径，老用户主动开启云端同步）**：老用户在开关关闭态点击打开「账号数据云端同步」（或联动开启「手机远程访问」），主进程检查 `unassociatedSessionCount > 0 || unassociatedAgentCount > 0` 且当前账号空间 `decision === null`，先弹出该确认弹窗再提交开关变更：
     - 主按钮 `开启并一键同步历史`：保存 `cloudSyncEnabled = true` → 分片批量归属 → 记 `decision = 'completed'`；
     - 次按钮 `开启，仅同步今后新建任务`：保存 `cloudSyncEnabled = true` → 历史留本机 → 记 `decision = 'dismissed'`；
     - 关闭 / `Esc` / 取消：**取消开启操作**，开关保持关闭，不记录 `dismissed`。
   - **途径 B（兜底路径，已开启云端同步但存在未决策的存量老历史）**：例如旧内测已开启开关升级后、或已开启云同步的账号尚有未关联历史且 `decision === null`：
     - 在无隐私协议、登录门禁、启动广告、迁移报告遮挡时自动弹出一次；
     - 主按钮 `一键同步`（记 `completed`）、次按钮 `仅保留在本机`（记 `dismissed`）、关闭/`Esc`（自动弹出场景记 `dismissed` 防反复打扰，手动从设置页点开则仅关闭弹窗）。
2. **弹窗内容**：
   - 醒目展示目标账号与空间（企业空间加专属警示标签）；
   - 范围选择：`全部历史任务（推荐）` / `仅最近 30 天` / `自定义选择`（按 Agent 分组、`updated_at DESC` 排序勾选）；
   - 跳过项透明提示（忙碌任务 / 状态受限任务数）；
   - 简明说明：“同步后仅当前账号在当前空间可见；不会重新执行旧任务；本地目录与文件保留在本机。”

### FR-4：入口收敛、集中诊断与文案去耦合

1. **「设置 → 数据与隐私」作为账号数据云端同步唯一控制台（置顶卡片）**：
   - 主开关：「同步任务记录与助手到云端」（显示当前同步到的账号与空间）；
   - 同步状态摘要：已开启 / 同步中（后台待上传任务或文件数）/ 同步暂停（仅在断网或账号、设备级阻断时展示）；单任务失败/版本冲突、文件跳过明细与已删除任务待确认均在后台静默处理与遥测上报，不在设置页展示焦虑型失败清单或“打开诊断日志”按钮（统一收口至应用公用的日志导出）；
   - 未同步历史行（当云端同步已开启且 `unassociatedSessionCount > 0 || unassociatedAgentCount > 0` 时展示）：`本机历史数据 · [同步历史]`，弹窗自定义选择支持按助手/任务标题搜索、按助手折叠/整组勾选及每组增量展开；
   - 依赖说明：当手机远程访问已上线且开启时，标注“已联动手机远程访问”；
   - 异常轻感知：仅当云端同步已开启且存在需要用户介入的账号/设备/版本级硬阻断（如登录过期、设备被移除/注销、安全存储不可用、版本需升级、保存失败）时，在设置侧栏「数据与隐私」Tab 上展示轻量提示点。
2. **高频主路径零侵入**：
   - 侧栏 Agent 菜单、Agent 悬停浮卡、Agent 设置弹窗、单条任务菜单、任务悬停浮卡、侧栏多选底栏及聊天详情页（含标题栏与聊天顶部）均不露出同步或归属入口。
3. **连接手机与设备管理边界清晰**：
   - 侧栏「连接手机」弹层仅保留二维码、远程访问开关（含云同步前置依赖确认）、防休眠开关与连接类提示；
   - 「设置 → 设备管理」仅保留二维码、本机连接状态/重命名、与弹层一致的远程访问开关（可开可关）和防休眠开关，以及多设备在线连接管理；连接中、重连等启动过渡状态持续 15 秒以上才在卡片下方提示，通过一行轻量单向链接引导前往「数据与隐私」管理数据同步，不重复渲染历史同步与任务异常列表。
4. **去“手机耦合”文案统一**：
   - 将既有 `ownership*` 词条中与“手机”强绑定的归属/内容同步描述更新为中性云端表述，并更新设备管理帮助说明指向「设置 → 数据与隐私」，中英文双语同步更新。

### FR-5：批量归属引擎（原子分量、部分跳过、分片事务、能力自适应）

1. **连通分量切分**：按 `subagent_runs` 构建父子有向图，每棵独立会话树（root → all descendants）或每个匿名自定义 Agent 及其直属匿名任务树为一个最小原子单元；普通 fork 作为独立分量纳入 `all_legacy` / `recent_30d` / `agent_tasks` 范围。
2. **部分跳过不阻断**：逐分量执行与单任务关联一致的可见性、归属冲突、孤儿 `remote_sync`、空闲（无 `running` / 非终态 run / 待决审批 / 活跃 inbox）检查；忙碌分量归入 `skippedBusy`，异常分量归入 `skippedIneligible`，其余健康分量照常提交。
3. **分片事务与并发栅栏**：
   - 按每片最多 **25 个会话**分批执行；
   - 每片先校验 `actor`、`accountGeneration` 和路由未变化，再通过 `ownershipOperationGate.tryAcquire(chunkResources)` 局部加锁（若片内某分量刚好变为忙碌，仅剔除该分量入 `skippedBusy`）；
   - 在单一 `runSessionTransaction(() => agentOwnership.transaction(...))` 内提交 `agent_ownership`、`cowork_session_ownership`（`source = 'legacy_batch_claim'`）、`signOwnership`、`remote_publication_origins`（无历史远端发布事实时直接绑定当前规范路由与 `dataSpaceId`，免二次确认）、`remote_sync`、`markProjectionDirty` 与批次账本；
   - 释放锁后推送进度并 `setImmediate` 让出事件循环，守住主线程响应性基准（p95 ≤ 100 ms，峰值 ≤ 500 ms）。
4. **`agent_ownership_claim_v1` 能力降级**：若当前服务端未公告 `agent_ownership_claim_v1`，批量引擎自动暂缓提升匿名自定义 Agent 本体（记入 `deferredAgentIds`），先将全部匿名任务归属并同步（保留 `anonymous` Agent 摘要），不因能力缺失阻断任务同步。

### FR-6：海量历史同步的“最近活跃优先（Hot-First）”调度

1. `RemoteStore.controlBindings()`、`RemoteStore.nextProjectionWork()`、`RemoteAvailabilityPublisher.candidates()` 与 `RemoteTaskSyncState.pendingCandidates()` 统一引入 `cowork_sessions.updated_at DESC` 优先级（新交互/活跃会话仍可插队），解决批量关联后按 UUID 字典序随机同步的问题。
2. 沿用既有三通道与限流机制（Control 摘要先行、Live/History 后台 `activeImportCount <= 2` 限速回填、单条故障独立隔离），保证最近任务秒级可见且不拖慢本地使用。

---

## 5. 实现方案

### 5.1 配置与偏好存储演进

在 [src/main/remote/remoteStartupPreference.ts](file:///Users/wangning/Dev/lobsterai/src/main/remote/remoteStartupPreference.ts) 和 [src/main/libs/mobileRemoteStartup.ts](file:///Users/wangning/Dev/lobsterai/src/main/libs/mobileRemoteStartup.ts) 中将原布尔偏好升级为结构化双开关偏好（向后兼容旧布尔格式）：

```ts
export interface CloudSyncAndRemotePreference {
  cloudSyncEnabled: boolean;
  remoteControlEnabled: boolean;
}
```

- 持久化键沿用 `desktopStartup:${JSON.stringify([owner.userId, owner.scopeKey])}` 下的按规范路由索引映射，值兼容旧版 `boolean`（`true` 视为已显式开启云端同步，`false` 视为显式关闭）与新版 `{ cloudSyncEnabled: boolean; remoteControlEnabled: boolean }`。
- 启动解析注入 `authAccessPolicy: AuthAccessPolicy`：
  - `readCloudSyncStartupPreference(store, owner, route, authAccessPolicy)`：
    - 若已有该 `(owner, route)` 显式记录 → 返回记录值并强制 `remoteControlEnabled = cloudSyncEnabled && remoteControlEnabled`；
    - 若存在 `RemoteHistoryRestore.NamespaceKey` → 返回 `{ cloudSyncEnabled: false, remoteControlEnabled: false }`；
    - 否则按 `authAccessPolicy`：
      - `AuthAccessPolicy.LoginRequired` → `{ cloudSyncEnabled: true, remoteControlEnabled: false }`；
      - `AuthAccessPolicy.LegacyOptional` → `{ cloudSyncEnabled: false, remoteControlEnabled: false }`。
- `RemoteSettingsState` 与 `RemoteConfigureRequest`（[src/shared/remote/constants.ts](file:///Users/wangning/Dev/lobsterai/src/shared/remote/constants.ts)）扩展可选字段：
  - `cloudSyncEnabled: boolean`、`remoteControlEnabled: boolean`（`enabled` 保留作为向后兼容别名映射 `cloudSyncEnabled`，避免破坏既有远控测试与组件）；
  - `RemoteConfigureRequest` 增加 `cloudSyncEnabled?: boolean`、`remoteControlEnabled?: boolean`，服务端写入前在主进程强校验不变式：
    - 请求 `{ cloudSyncEnabled: false }` 时自动归一化 `remoteControlEnabled = false`；
    - 请求 `{ remoteControlEnabled: true }` 且未显式带 `cloudSyncEnabled: true` 且当前 `cloudSyncEnabled === false` 时拒绝（返回明确错误码，要求前端经用户确认后显式传 `{ cloudSyncEnabled: true, remoteControlEnabled: true }`）。

### 5.2 `RemoteBridge` 纯云端同步模式适配与服务端边界

1. **桌面端能力门控**（[src/main/remote/remoteBridge.ts](file:///Users/wangning/Dev/lobsterai/src/main/remote/remoteBridge.ts) 与 [src/main/main.ts](file:///Users/wangning/Dev/lobsterai/src/main/main.ts)）：
   - `RemoteBridge` 启停由 `cloudSyncEnabled` 驱动；
   - 远程控制能力由 `isRemoteControlActive = cloudSyncEnabled && remoteControlEnabled && featureEnabled` 驱动：
     - `supportsCommand(type)` 前置校验 `isRemoteControlActive`；
     - `advertisedCapabilities()` 在 `!isRemoteControlActive` 时：
       - 保留：`session.read`、`same_account_access`、`session_agent_v1`、`agent_catalog_v1`、`reply_content_v1`、文件同步、积分、历史保留、删除同步等纯同步能力；
       - 剔除：`session.create`、`session.continue`、`run.cancel`、`approval.respond`、`question.respond`、`agent_selection_v1`、`agent_settings_v1`、`approval_dual_control_v1`、`input_schema_v2`；
     - `claim()` 已有守卫 `!Object.keys(CommandCapability).some(type => this.commandAvailable(type))`（`remoteBridge.ts:3208`），在纯云端同步模式下自动跳过命令轮询；
     - 当用户切换 `remoteControlEnabled`（在 `cloudSyncEnabled === true` 期间），仅触发一次能力变化 `queueControl()` 刷新服务端 `capabilities` 列表，无需重新注册设备或重传历史。
2. **与现有服务端的配合边界（透明列出，分阶段演进）**：
   - **阶段 1（零服务端改动即可上线纯云端同步）**：复用现有 `/api/remote/v1` 注册、心跳、三通道同步与删除同步接口；通过仅公告 `session.read` 等纯同步能力实现无控制权的安全只读同步。
   - **阶段 2（服务端建议小幅解耦增强，强烈推荐在规模化或手机远控正式上线前补齐）**：
     1. **设备在线槽位配额解耦**：当前 `connectionManagement` 要求建立 WS 且计入 `maxOnlineDesktops` 在线配额。建议服务端对“仅含 `session.read` 无控制能力”的纯云端同步设备放宽或独立计算配额，或允许纯同步模式不强依赖常驻 WS 槽位；
     2. **设备模式显式标识**：在 `/devices/{id}/settings` 中增加可选 `syncMode: 'cloud_sync' | 'remote_control'`（或基于 `capabilities` 判定），使手机端清晰区分“仅云端同步（只读查看历史）”与“可远程控制”设备，避免在未开放远控的设备上展示可发起新任务的误导入口。

### 5.3 批量归属共享契约、表结构与模块拆分

1. **共享常量与类型**（[src/shared/ownership/constants.ts](file:///Users/wangning/Dev/lobsterai/src/shared/ownership/constants.ts)、[src/shared/ownership/types.ts](file:///Users/wangning/Dev/lobsterai/src/shared/ownership/types.ts)）：
   - 新增 `OWNERSHIP_BATCH_SOURCE = 'legacy_batch_claim'`、`OwnershipBatchScope`（`all_legacy` / `recent_30d` / `agent_tasks` / `selected`）、`OwnershipBatchStatus`（`in_progress` / `completed` / `partial` / `aborted_account_changed`）、`OwnershipLegacyPromptDecision`（`dismissed` / `completed`）；
   - `OwnershipIpc` 新增 `GetLegacySummary`、`PreviewBatch`、`CommitBatch`、`GetBatchResult`、`DismissLegacyPrompt`、`BatchProgress`；
   - `OwnershipDetail` 新增 `unassociatedTaskCount?: number`。
2. **SQLite 增量持久化**：
   - 在 `OwnershipAssociationStore` 中新增 `ownership_batch_operations` 表记录批次幂等回执与进度；
   - 若批次包含自定义 Agent 提升，同步写入 `ownership_association_operations` 以完整复用 `prepareRemoteAdmission()` 准入逻辑；
   - 在 `kv` 中以 `ownership_legacy_prompt_state` 按 `payloadHash({ userId, scopeKey })` 记录一次性弹窗决策；
   - 在 `RemoteStore` 初始化补充索引 `idx_cowork_sessions_updated_at ON cowork_sessions(updated_at DESC, id)`；
   - 在 [ownershipPublication.ts](file:///Users/wangning/Dev/lobsterai/src/main/ownershipPublication.ts) 与 [ownershipAssociation.ts](file:///Users/wangning/Dev/lobsterai/src/main/ownershipAssociation.ts) 中通过 `isClaimedOwnershipSource(source)` 统一识别 `manual_claim` 与 `legacy_batch_claim`。
3. **主进程模块抽取**（避免增大 `main.ts` 和 `ownershipAssociation.ts`）：
   - 新建 `src/main/ownershipScopeResolver.ts`：共享的父子图构建、连通分量校验与空闲检查；
   - 新建 `src/main/ownershipBatchAssociation.ts`：`OwnershipBatchAssociationService`（`getLegacySummary`、`previewBatch`、`commitBatch` 分片事务、`getBatchResult`、`dismissLegacyPrompt`）；
   - 扩展 `src/main/ipcHandlers/ownership.ts`、`src/main/preload.ts`、`src/renderer/types/electron.d.ts` 注册并透出新增通道。

#### 老用户开启云端同步与批量归属时序

```mermaid
flowchart TD
  Toggle["老用户点击开启「账号数据云端同步」"] --> CheckSummary["ownership:getLegacySummary"]
  CheckSummary --> HasLegacy{"存在未关联历史<br/>且当前账号空间未决策？"}
  HasLegacy -- 否 --> EnableDirect["直接保存 cloudSyncEnabled=true<br/>启动纯云端同步"]
  HasLegacy -- 是 --> Modal["弹出一次性「同步历史任务到云端」确认弹窗<br/>展示目标账号/空间 + 范围选择"]
  Modal --> Choice{"用户选择"}
  Choice -- 取消 / Esc --> KeepOff["保持云端同步关闭<br/>不记录 dismissed"]
  Choice -- 开启，仅同步今后新建 --> EnableOnly["保存 cloudSyncEnabled=true<br/>记录 decision=dismissed<br/>历史保留本机"]
  Choice -- 开启并一键同步历史 --> EnableAndBatch["保存 cloudSyncEnabled=true<br/>启动 ownership:commitBatch"]
  EnableAndBatch --> Chunk["分片事务提交（≤25 会话/片）<br/>校验 accountGeneration + 局部锁 + 跳过忙碌分量"]
  Chunk --> Wake["notifyAssociationChanged + 推进度 + setImmediate"]
  Wake --> More{"还有分片？"}
  More -- 是 --> Chunk
  More -- 否 --> Done["记录 decision=completed<br/>按 updated_at DESC 优先同步至云端"]
```

### 5.4 热优先调度改造

1. **[src/main/remote/remoteStore.ts](file:///Users/wangning/Dev/lobsterai/src/main/remote/remoteStore.ts)**：`nextProjectionWork()` 关联 `cowork_sessions c` 按「显式高优/最近决策 > `c.updated_at DESC` > `r.dirty_at`」排序；`associateHistorical()` 支持传入 `source` 参数（默认 `manual_claim`，批量传 `legacy_batch_claim`）。
2. **[src/main/remote/remoteAvailabilityPublisher.ts](file:///Users/wangning/Dev/lobsterai/src/main/remote/remoteAvailabilityPublisher.ts)**：`candidates(context, lane)` 主扫描改用 `controlBindings(context.owner, 32, offset, 'recent')` 按 `updated_at DESC` 分页推进，同时保留顶部 8 条活跃会话插队槽位与退避防饥饿。
3. **[src/main/remote/remoteTaskSyncState.ts](file:///Users/wangning/Dev/lobsterai/src/main/remote/remoteTaskSyncState.ts)**：`pendingCandidates()` 关联 `cowork_sessions c`，未服务任务（`COALESCE(t.last_served_at, 0) = 0`）优先按 `c.updated_at DESC` 调度，已服务任务保持 `last_served_at` 公平轮转。

### 5.5 渲染端设置与交互落点

1. **云端同步设置卡片（`src/renderer/components/settings/CloudSyncSettingsCard.tsx`）**：
   - 挂载于 `DataPrivacySettingsSection`（[src/renderer/components/Settings.tsx](file:///Users/wangning/Dev/lobsterai/src/renderer/components/Settings.tsx)「数据与隐私」页顶部）；
   - 提供「同步任务记录与助手到云端」总开关、当前同步账号/空间、精简同步状态（已开启/同步中/同步暂停及账号或设备级阻断提示）、本机历史数据补同步入口，以及「关闭云端同步将联动关闭手机远程访问」二次确认弹窗；不向普通用户展示单任务/文件失败清单、删除待确认提示或打开诊断日志入口；
   - 仅在发生需要用户介入的账号/设备/版本级硬阻断时，通过 `hasCloudSyncAttention()` 在设置侧栏「数据与隐私」Tab 展示轻量提示点。
2. **远程设备页与连接手机弹层解耦（[src/renderer/components/remote/RemoteDeviceSettings.tsx](file:///Users/wangning/Dev/lobsterai/src/renderer/components/remote/RemoteDeviceSettings.tsx) 与 [RemoteControlPopover.tsx](file:///Users/wangning/Dev/lobsterai/src/renderer/components/remote/RemoteControlPopover.tsx)）**：
   - 开关明确控制 `remoteControlEnabled`；若 `cloudSyncEnabled === false`，点击开启先引导确认「同时开启云端同步与手机远程访问」；
   - 移除重复的待同步进度、历史同步提醒与任务内容异常列表；设备管理仅保留单向轻量链接跳转至「数据与隐私」。
3. **批量同步与异常诊断弹窗**：
   - `src/renderer/components/ownership/LegacyHistorySyncModal.tsx`（挂在 `App.tsx`，紧邻 `<OwnershipHost />`，自定义选择支持按助手/标题搜索、按助手折叠与分批展开）；
   - `<OwnershipHost />` 仅从「数据与隐私」异常任务列表点击进入，不再挂载于侧栏菜单、悬停浮卡、Agent 设置或聊天详情页。

---

## 6. 边界情况

| 场景 | 处理方式 |
| --- | --- |
| 新安装用户（`LoginRequired`）首次登录 | 默认 `cloudSyncEnabled = true, remoteControlEnabled = false`，无历史数据不弹窗；新建任务直接归属并自动上行同步。 |
| 新用户手动关闭云端同步后新建了 10 个任务，日后重新打开 | 关闭期间新建的 10 个任务已在创建事务中记录了当前账号的 `cowork_session_ownership`（非无主），重新开启云端同步后直接自动补传，不会误弹“历史无主任务迁移弹窗”。 |
| 老用户（`LegacyOptional`）从未开启云端同步 | 默认 `cloudSyncEnabled = false`，零后台同步连接、零弹窗打扰、本地新建任务按现有规则正常写入当前登录账号归属（未登录则保持匿名）。 |
| 老用户开启云端同步弹窗点「取消 / Esc」 | 视为取消本次开启操作：`cloudSyncEnabled` 保持 `false`，不记录 `dismissed`，下次再点开关仍会正常提示。 |
| 老用户在旧内测版已显式打开过原远控开关 | 升级后读取旧 `enabled: true` 显式偏好并保留 `cloudSyncEnabled = true`；若本机仍有遗留未关联老历史且该空间未决策，进入主界面且无前置弹窗遮挡时弹出一次「一键全部同步」确认窗。 |
| 换机备份恢复后的首次启动 | 检测到 `RemoteHistoryRestore.NamespaceKey`，无论新老策略均强制 `cloudSyncEnabled = false, remoteControlEnabled = false`，必须由用户显式重新开启；原有 `restored_readonly` 记录不会被批量认领覆盖。 |
| 已开启「手机远程访问」时关闭「账号数据云端同步」 | 二次确认后原子保存 `cloudSyncEnabled = false, remoteControlEnabled = false`，立即撤销远控能力与连接（离线则通过既有 `remoteDisableIntent` 持久化待撤销意图）。 |
| 关闭「手机远程访问」但保留「账号数据云端同步」 | 仅更新 `remoteControlEnabled = false`，通过 `PATCH /devices/{id}/settings` 移除全部命令与控制类能力，停止命令轮询，云端同步继续工作。 |
| 多账号共用电脑 / 个人空间 ↔ 企业空间切换 | 偏好与一次性弹窗决策均按 `(userId, scopeKey)` 隔离；企业空间弹窗有醒目标识；分片提交途中切号或切空间由 `accountGeneration` 栅栏立即中止，未提交任务保持匿名。 |
| 电脑离线时开启云端同步并批量同步历史 | 若已存在有效规范服务路由，允许完成本地开关持久化与历史归属并写入待同步队列，界面展示“已开启，联网后自动同步”，不误报“已同步”。 |
| 批次中夹杂 `running` / 待审批 / 孤儿 `remote_sync` / 异主子任务 | 按连通分量隔离，跳过忙碌项（`skippedBusy`）与不可关联项（`skippedIneligible`），其余健康任务照常提交并在结果中说明。 |
| 服务端未开启 `agent_ownership_claim_v1` | 批量归属暂缓提升匿名自定义 Agent 本体，先同步全部匿名任务（携带 `anonymous` Agent 摘要），不阻断同步进度。 |
| 服务端开启 `connectionManagement` 导致纯云同步占配额或离线暂停 | 短期按既有 `QuotaBlocked` 状态如实提示并支持在设备连接列表管理；同步推进服务端阶段 2 改造，将纯云同步设备与远控在线配额解耦。 |
| 企业配置隐藏远控页（`settings.remoteDevices === 'hide'`） | 「账号数据云端同步」位于「设置 → 数据与隐私」，不受远控页隐藏配置影响；若企业需单独隐藏云端同步，预留独立配置键 `settings.cloudSync === 'hide'`。 |

---

## 7. 涉及文件

| 层级 | 文件路径 | 变更类型 | 职责 |
| --- | --- | --- | --- |
| 共享契约 | `src/shared/remote/constants.ts` | 修改 | `RemoteSettingsState` / `RemoteConfigureRequest` 增加 `cloudSyncEnabled`、`remoteControlEnabled` 与只读同步相关状态定义 |
| 共享契约 | `src/shared/ownership/constants.ts` | 修改 | 新增 `OWNERSHIP_BATCH_SOURCE`、`OwnershipBatchScope`、`OwnershipBatchStatus`、`OwnershipLegacyPromptDecision` 与批量 IPC 常量 |
| 共享契约 | `src/shared/ownership/types.ts` | 修改 | 新增 `LegacyOwnershipSummary`、批量预览/提交/进度契约，扩展 `OwnershipDetail` 与 `OwnershipApi` |
| 主进程偏好 | `src/main/libs/mobileRemoteStartup.ts`、`src/main/remote/remoteStartupPreference.ts` | 修改 | 双开关偏好读写、结合 `AuthAccessPolicy` 解析新用户默认开 / 老用户默认关、兼容旧版偏好迁移与单向依赖归一化 |
| 主进程远控/同步 | `src/main/remote/remoteBridge.ts` | 修改 | 区分 `cloudSyncEnabled`（传输与同步）与 `remoteControlEnabled`（命令能力公告与轮询），支持纯云端同步模式 |
| 主进程归属 | `src/main/ownershipScopeResolver.ts` | 新增 | 提取共享父子图、连通分量校验与空闲检查逻辑 |
| 主进程归属 | `src/main/ownershipBatchAssociation.ts` | 新增 | 实现 `OwnershipBatchAssociationService`（汇总、预览、分片提交、幂等回执、弹窗决策持久化） |
| 主进程归属 | `src/main/ownershipAssociation.ts`、`src/main/ownershipAssociationStore.ts`、`src/main/ownershipPublication.ts` | 修改 | 复用 resolver、初始化 `ownership_batch_operations`、支持 `main` 的 `unassociatedTaskCount` 与 `legacy_batch_claim` 来源兼容 |
| 主进程存储/调度 | `src/main/remote/remoteStore.ts`、`src/main/remote/remoteAvailabilityPublisher.ts`、`src/main/remote/remoteTaskSyncState.ts` | 修改 | `updated_at DESC` 索引与热优先三通道调度、`associateHistorical` 支持批量 source |
| 主进程 IPC/装配 | `src/main/ipcHandlers/ownership.ts`、`src/main/ipcHandlers/remote/handlers.ts`、`src/main/main.ts`、`src/main/preload.ts`、`src/renderer/types/electron.d.ts` | 修改 | 注册批量归属 IPC、透出双开关配置与 `AuthAccessPolicy` 默认值注入 |
| 渲染端服务 | `src/renderer/services/ownership.ts`、`src/renderer/services/remoteSettings.ts` | 修改 | 管理云端同步/远控双状态、批量弹窗状态机、分片进度与账号代次清理 |
| 渲染端 UI | `src/renderer/components/settings/CloudSyncSettingsCard.tsx`、`src/renderer/components/ownership/LegacyHistorySyncModal.tsx`、`src/renderer/components/ownership/LegacyTaskSyncBanner.tsx` | 新增 | 数据与隐私页云端同步卡片、一次性批量历史同步弹窗、未同步任务详情页轻引导条 |
| 渲染端 UI | `src/renderer/components/Settings.tsx`、`App.tsx`、`Sidebar.tsx`、`OwnershipMenuItems.tsx`、`CoworkSessionDetail.tsx`、`RemoteDeviceSettings.tsx`、`RemoteControlPopover.tsx` | 修改 | 接入云端同步卡片、远控前置联动确认、`main` 批量入口、侧栏多选同步与去耦合状态展示 |
| 国际化 | `src/renderer/services/i18n.ts` | 修改 | 补全云端同步、双开关联动与批量归属中英文词条，更新既有强耦合“手机”文案 |
| 自动化测试 | `src/main/ownershipBatchAssociation.test.ts`、`src/main/remote/remoteStartupPreference.test.ts`、`src/main/remote/remoteBridge.syncOnly.test.ts` 等 | 新增/修改 | 覆盖新老默认值、双开关不变式、纯云端同步不公告命令能力、分片批量归属、热优先调度与切号栅栏 |

---

## 8. 实施分期与验收标准

### 8.1 分期上线节奏

- **Phase 1：独立上线「账号数据云端同步」+ 老用户历史批量同步**
  1. 双开关偏好模型与 `AuthAccessPolicy` 默认值（新用户默认开、老用户默认关）；
  2. `RemoteBridge` 纯云端同步模式（仅公告 `session.read` 等同步能力，零命令轮询）；
  3. 「设置 → 数据与隐私」云端同步卡片 + 一次性「同步历史任务到云端」确认弹窗 + `main` 主助手整组历史同步；
  4. 批量归属引擎（分片事务、部分跳过、`agent_ownership_claim_v1` 降级）与 `updated_at DESC` 热优先调度；
  5. 既有归属/同步文案去“手机”耦合。
- **Phase 2：叠加「手机远程访问」联动与长尾入口补齐**
  1. 开放手机远程访问开关，落地前置依赖确认（开远控必开云同步、关云同步联动关远控、关远控保留云同步）；
  2. 侧栏 `isBatchMode` 批量多选「同步到账号」与 `CoworkSessionDetail` 未同步历史顶部轻提示条；
  3. 配合服务端完成纯云端同步设备配额与展示态解耦。
- **Phase 3（远期演进）**：
  - 跨桌面云端下行拉取（电脑 A ↔ 电脑 B 双向历史同步）与超长冷历史按需拉取（`session.hydrate`）。

### 8.2 验收标准

1. **新老用户默认值与双开关不变式**：
   - 全新空库首次启动并登录：验证 `AuthAccessPolicy.LoginRequired`，`cloudSyncEnabled === true`、`remoteControlEnabled === false`，新建任务自动同步至云端且不弹历史迁移弹窗。
   - 老版本 SQLite 升级启动：验证 `AuthAccessPolicy.LegacyOptional`，`cloudSyncEnabled === false`、`remoteControlEnabled === false`，不发起任何远控/同步网络请求、不弹窗。
   - 纯云端同步模式下抓包与单测断言：`PATCH /devices/{id}/settings` 的 `capabilities` 包含 `session.read` 与同步能力，**不含**任何 `session.create / session.continue / run.cancel / approval.respond / question.respond / agent_selection_v1 / agent_settings_v1`，且 `/commands/claim` 请求次数为 **0**。
   - 双开关联动矩阵全部通过：开远控前置要求开云同步；关云同步二次确认后原子关闭远控；关远控后云同步继续正常上传新消息。
2. **一次性历史同步弹窗与批量引擎**：
   - 老用户开启云端同步触发一次确认弹窗：测试「开启并一键同步历史」、「开启，仅同步今后新建任务」、「取消 / Esc」三条路径的状态持久化与重启后表现。
   - 混合夹具（`main` 下 60 条 + 2 个自定义 Agent 下 20 条 + fork + 1 条 `running` + 1 条孤儿 `remote_sync`）：78 条成功归属（`source = 'legacy_batch_claim'`），2 条安全跳过，`main` 保持 `'default'`。
   - 双账号（A/B）与双空间（个人/企业）切换及提交中途切号、崩溃重启、`agent_ownership_claim_v1` 关闭均符合边界预期。
3. **热优先调度与工程质量**：
   - 200+ 条跨时间历史任务批量归属后，核对三通道优先输出最近活跃任务，主进程提交响应满足 p95 ≤ 100 ms、峰值 ≤ 500 ms。
   - 全量 `npm test`、`npm run compile:electron`、`npx tsc`、`npm run build` 及变更文件 CI ESLint（`--max-warnings 0`）全部通过。
