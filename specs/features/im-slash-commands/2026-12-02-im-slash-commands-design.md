# IM 斜杠指令体系设计文档

> 基线版本：`release/2026.12.4`（commit `83a7279d0`，2026-12-04 同步最新代码现状更新）

## 1. 概述

### 1.1 问题/背景与最新代码现状

LobsterAI 的 IM 通道由 `@lobsterai/dsh-channels`（覆盖飞书、微信 iLink、钉钉、企业微信、QQ、Telegram、Discord、POPO 共 8 个平台）经 `/dsh-bridge/channel-event` 转发至主进程 `DshImInboundHandler`（`src/main/im/dshImInboundHandler.ts`），统一路由到 `CoworkStore` + `IMStore` + `DshRuntimeAdapter` 执行。

在近期提交（`67ede2f04`、`0d9dbbf37`、`c2a3b2e46`、`262d54a7f`）后，各平台基础消息与原生文件/图片收发已全部打通（8 平台均已实现 `sendFile` 与 `FILE_PLATFORMS` 覆盖），但 **IM 斜杠指令目前仅在微信私聊做了最小硬编码实现，其余 7 个平台仍完全缺失**，且指令覆盖面与鲁棒性均不完整：

#### 当前 8 平台 IM 能力与斜杠指令现状矩阵

| 能力 / 指令 | 微信（Weixin） | 飞书 / 钉钉 / 企微 / QQ / Telegram / Discord / POPO（其余 7 平台） |
|---|---|---|
| `/new`、`/reset` | ⚠️ 仅私聊精准全等匹配（无参数、无附件）；**不继承原会话 `modelOverride`/权限**；不支持 `/clear` | ❌ 原样作为普通文本发给 LLM |
| `/stop` | ⚠️ 仅私聊精准全等匹配；已支持清缓冲图片与 `discardOnStop`，但**未取消 `ImApprovalRelay` 待决审批**，也未检查桌面端触发的运行态 | ❌ 打断旧轮次后把 `"/stop"` 压入队列并作为新 prompt 发给 LLM；群聊非发起者甚至无法打断 |
| `/help` | ⚠️ 仅私聊精准全等匹配（返回硬编码 `imWeixinCommandHelp`） | ❌ 原样发给 LLM |
| `/goal` | ⚠️ 走 `DshRuntimeAdapter` 原生 `isGoalCommandPrompt` 透传，仅微信在空回复时补发 `imWeixinGoalStatus`/`imWeixinNoGoal` | ⚠️ 底层可触发 DSH `/goal`，但查询/修改若无 assistant 文本则**静默无回复**（`dshImInboundHandler.ts:1102` 硬编码了 `platform === Weixin`） |
| `/clear`、`/model`、`/status`、`/compact`、`/permission` | ❌ 全部未支持 | ❌ 全部未支持 |
| 群聊权限门禁 / 持久化幂等回执 | ❌ 无（仅内存 512 条 `seenMessageIds`） | ❌ 无 |
| 原生图片/文件出站（`sendFile`） | ✅ 已支持 | ✅ 全部 7 平台均已支持 |
| 流式进度反馈（`IM_REPLY_FEEDBACK_PLATFORMS`） | ❌ 未接入 | 飞书/钉钉/企微/QQ/POPO ✅；Telegram/Discord ❌ |
| 工具审批接力（`ImApprovalRelay`） | ✅ 文本 `1/2/0`（但 `/stop` 未联动取消） | ✅ 文本 `1/2/0`（但 `/stop` 未联动取消） |
| `AskUserQuestion` 提问接力 | ❌ 显式跳过 | ❌ 显式跳过 |

#### 微信现有硬编码实现（`67ede2f04`）的分析：需保留的亮点 vs 必须补齐的缺口

1. **值得保留并推广到全平台的工程亮点**：
   - **`/new` 的队列栅栏机制**（`dshImInboundHandler.ts:478, 564, 636-639`）：将 `/new` 作为独立批次放入 `pendingEvents`，不被前后消息合并、也不被后续消息打断，确保用户连续发送 `/new` 和 `hello` 时严格先完成会话切换，再让 `hello` 进入新会话执行。
   - **`/stop` 的防回灌与防抖取消**（`dshImInboundHandler.ts:506-530, 660`）：通过 `active.discardOnStop = true` 避免在语音 ASR/预处理阶段被 `/stop` 中止的批次在 `finally` 中被重新放回 `pendingEvents`；同时保留队列中已排队的 `/new`，并能在 `mediaCoalesceMs` 缓冲图片期间直接取消未派发的图片批次。
2. **当前必须解决的核心问题**：
   - **平台硬编码**：`weixinCommand()`（`dshImInboundHandler.ts:266-271`）写死了 `platform === Weixin && chatType !== 'group'`，飞书/钉钉/企微/QQ/Telegram/Discord/POPO 均无法使用任何斜杠指令。
   - **指令集与语法过窄**：仅支持精确字面量 `/new`、`/reset`、`/stop`、`/help`，不支持大小写、`/clear`、中英文别名、`/new <首条消息>`，且完全缺少高频刚需指令 `/model`、`/status`、`/compact`、`/permission`。
   - **`/new` 未继承会话模型配置且不兼容多平台复杂映射**：当前 `createSession` 未保留原会话 `modelOverride` / `modelPresetId` / `thinkingLevel` / `contextWindowOverride` / `permissionPreset`；且推广到普通共享群（`ordinaryGroup`）、飞书话题（`topicAlias`）与带历史 `openclaw_session_key` 的多行映射时，当前仅更新单行（且跳过 `ordinaryGroup`），会导致下一条消息回弹到旧会话。
   - **审批等待态冲突**：等待 `ImApprovalRelay` 确认期间发送 `/stop` 或 `/new`，未主动取消待决审批并清理超时定时器。
   - **`/goal` 仅微信有空回复兜底**：其余 7 个平台执行 `/goal` 查询时会静默无反馈。
   - **驱动层文本归一化不足**：`telegram.mjs`、`wecom.mjs`、`dingtalk.mjs` 会将引用内容拼为 `[引用: ...]\n正文` 写入 `text`，`telegram.mjs` 保留 `/cmd@bot_username`，直接匹配 `event.text` 会在引用回复或 Telegram 群聊场景误判/漏判。
   - **缺少群聊权限门禁与重启幂等**：缺少类似 DSH 的 `allow: 'all' | 'admins'` 管理员限制，且内存去重在重启后无法防止飞书/企微重投导致的二次 `/new`。

参考 DeepSeek Harness `0.2.3-alpha.3` 的 `@deepseek-ai/dsh-im` + `@deepseek-ai/dsh-im-session-commands` + `@deepseek-ai/dsh-commands` 实现，结合 LobsterAI 现有微信命令基础与 8 平台 Cowork 双向同步架构，需要将当前的微信局部逻辑重构升级为全平台统一的前置斜杠指令子系统。

### 1.2 目标

1. **统一替换微信局部硬编码，覆盖全部 8 大 IM 平台（含私聊与群聊）**：移除 `dshImInboundHandler.ts` 中微信专属的 `WeixinCommand` / `stopWeixinTurn` 硬编码分支，在 `DshImInboundHandler` 前端建立全平台通用的 `ImCommandRouter`，命中已注册指令直接执行并回复，**不进入 LLM 上下文、不耗 Token、不破坏 Prompt KV Cache**（`/compact` 自身的摘要压缩除外）。
2. **本次落地 7 个核心与高频指令（含中英文别名）+ 兼容已有 `/goal` 全平台回显**：
   - `/stop`（即时中止运行中任务、取消待决审批、清空普通待发队列与图片防抖缓冲，保留已排队 `/new`）
   - `/new` / `/clear` / `/reset`（以队列栅栏方式在当前 `CoworkSession` 上**原地重置底层 DSH 上下文**，保留桌面端唯一的 IM 侧边栏条目、平台图标、聊天历史与模型/预设/思考深度/权限配置，并在聊天流中插入「已开启新会话，上下文已重置」分割线；支持 `/new <首条消息>`）
   - `/model`（查看当前会话模型与可选编号目录、按编号/名称/规范 ID 切换或恢复默认，并与桌面端 UI 双向同步）
   - `/status`（查看会话、Agent、模型、权限预设、运行状态、排队数、上下文占用与最近活跃时间）
   - `/help`（列出全平台可用指令及用法，含 `/goal` 说明）
   - `/compact`（透传触发 DSH 原生上下文压缩）
   - `/permission`（查看/切换当前会话 DSH 权限预设，不污染全局默认）
   - 同步将已有 `/goal` 空回复兜底回显（`dshImInboundHandler.ts:1102`）从仅限微信推广至全 8 平台。
3. **对齐 DSH 治理能力**：
   - 在 `IMSettings` 新增 `commandPolicy`（默认 `allow: 'all'`，预留 `admins` 管理员白名单与按实例覆盖）；`/status`、`/help`、无参 `/model`、无参 `/permission` 始终保持只读非特权。
   - 基于 `lobsterai.sqlite` 新增 `im_command_receipts` 两阶段持久化回执（`pending → done`，7 天过期清理），防止平台重投或进程重启导致重复重置。
4. **保持既有行为零回归**：完整保留 `dshImInboundHandler.test.ts` 中现有微信 `/new`、`/reset`、`/stop`、`/help`、`/goal` 的队列顺序与防抖取消语义，保留 `c2a3b2e46` + `262d54a7f` 的直聊/群聊/话题标题保护规则与 `automationOwnership` 账号隔离。

### 1.3 非目标（本次不做，留待后续迭代）

- 不替换为 `@deepseek-ai/dsh-im-bundle`（保留 LobsterAI 8 平台驱动与 Cowork 会话体系）。
- 本期不新增 `/think`、`/btw`、`/agent`、`/cwd`（路由架构支持后续直接增量注册；`/goal` 继续沿用现有 DSH 原生透传链路并解除微信平台限制）。
- 本期不改造普通非指令消息的运行期投递模式（`interrupt → steer/followup` 单独迭代）。
- 本期不改造桌面端 IM 设置页 UI（`IMSettings.tsx` 管理员白名单可视化表单留待 Phase 2，本期仅落后端类型、存储与权限校验，默认 `allow: 'all'` 开箱可用）。
- 本期不实现平台卡片交互按钮回调（如飞书流式卡片停止按钮、下拉框）、Telegram/Discord 原生斜杠菜单注册与流式编辑，以及 `AskUserQuestion` 的 IM 转发接力。

---

## 2. 参考与架构决策

### 2.1 DSH 0.2.3-alpha.3 IM 实现要点与差异取舍

| 维度 | DSH 0.2.3-alpha.3（`dsh-im` + `dsh-im-session-commands`） | LobsterAI 方案设计 |
|---|---|---|
| **指令拦截时机** | `im/message` 瀑布链头部（`{ prepend: true }`），命中即返回 `handled` | `DshImInboundHandler.enqueue()` 最前端，早于 `ImApprovalRelay` 与普通消息入队；其中 `/new` 复用队列栅栏保证与后续消息严格有序 |
| **指令词法解析** | Intake 层剥离前导 `@bot` 后用 `/^\/([A-Za-z0-9][A-Za-z0-9_.-]*)(?=$|\s)/` 提取 `{ name, rawInput }` | 驱动层补充未拼引用前缀的 `commandText` 与 `addressed`；主进程解析器支持英/中文别名及 Telegram `/cmd@bot` 语法，过滤 `/new/project` 等路径 |
| **支持指令** | 内置 `/stop`、`/clear`、`/new`、`/status`、`/help` + `passthrough: ['compact']`；**尚未支持 `/model`** | 覆盖以上全部，并**补齐 `/model`（含智能预设、官方模型、自定义模型）与 `/permission`**，且兼容现有原生 `/goal` 全平台透传 |
| **会话重置机制** | 递增 `generation` 派生新 `sessionId`，保留原会话 `composition`（模型/工作目录/预设）与唯一 `ImSessionRecord` | 与 DSH/OpenClaw 两层模型一致：**外层 `CoworkSession` 唯一不变**（侧边栏 1 聊天 = 1 条目，保留 IM 图标、置顶、模型/预设、权限预设与完整聊天记录），仅通过 `DshRuntimeAdapter.resetSessionContext()` **原地轮换底层 DSH `claudeSessionId`**、清理旧 DSH 磁盘线程并插入 `CoworkSystemMessageKind.SessionReset` 分割线 |
| **权限策略** | `allow: 'all' \| 'admins'`，`admins` 支持 `userId` 或 `botId\|userId`；`/status`、`/help` 免权 | 完全对齐该模型，挂载在 `IMSettings.commandPolicy`，同时兼容 `platform:instanceId\|senderId`、`platform\|senderId` 与裸 `senderId` |
| **幂等与防重跑** | `im_session_commands` 存储域两阶段回执（`pending → done`），7 天清理 | 复用 `lobsterai.sqlite` 新增 `im_command_receipts` 表，同样采用 `pending → done` 两阶段回执，默认保留 7 天 |

### 2.2 为什么指令路由放在 Electron 主进程而非 `@lobsterai/dsh-channels`

1. `/new` 需要在同一条 `CoworkSession` 上调用 `DshRuntimeAdapter.resetSessionContext()` 原地轮换底层 DSH 会话、清理退役 DSH 文件、清空旧目标与临时权限、写入 `SessionReset` 分割线消息并刷新桌面端上下文占用。
2. `/model` 需要汇总 LobsterAI 主进程掌握的三类模型（智能预设 `ModelPresetId`、服务端套餐模型、`AppConfig.providers` 自定义模型），并经 `remoteSessionCommands.patchConfiguration` + `recordSessionModelChange` 保证桌面端与 DSH 运行时双向同步。
3. `/permission` 需要经 `DshBootstrap.setPermissionPreset(preset, sessionId)` 修改单会话权限而不污染全局默认。
4. `automationOwnership` 账号权限校验、`ImApprovalRelay` 审批状态与 `DshImInboundHandler` 队列栅栏均位于主进程。

---

## 3. 用户场景

### 场景 1：任务运行中或审批等待中执行 `/stop`（全 8 平台）
**Given** 用户在任意已接入平台（飞书/微信/钉钉/企微/QQ/Telegram/Discord/POPO）的私聊或群聊中发起了一个任务，Agent 正在执行工具、处于图片防抖缓冲期，或正在等待 `ImApprovalRelay` 权限审批  
**When** 用户发送 `/stop`（或群聊中 `@机器人 /stop`，或 `/停止`）  
**Then**
- 当前运行中的任务立即被中止（标记 `discardOnStop = true` 防预处理批次重入队列）；
- 若存在待决审批请求一并取消并清理超时定时器；
- 队列中未执行的普通待发消息与图片防抖缓冲被清空（队列中已排队的 `/new` 保留）；
- `"/stop"` 不会作为用户消息发给大模型，也不会触发新一轮推理；
- 流式占位卡片正常收尾，IM 侧收到明确回复：`已停止当前任务。`（或无活动任务时回复 `当前没有正在运行的任务。`）。

### 场景 2：使用 `/new` / `/clear` / `/reset` 开启新对话并保留模型配置
**Given** 当前 IM 聊天（单聊、普通共享群、飞书话题、Telegram Topic 或历史 OpenClaw 迁移会话）已映射到包含多轮历史消息的 Cowork 会话 S1，且用户此前通过 `/model` 将 S1 切换为模型 M1  
**When** 用户发送 `/new`（或 `/clear`、`/reset`、`/新建`）  
**Then**
- 若 S1 正在运行或等待审批，先安全停止并取消待决审批；
- `/new` 作为独立队列栅栏执行，若用户紧接着发送普通消息 `hello`，严格在重置完成后于全新的底层上下文中执行；
- **侧边栏仍保持唯一的 IM 会话条目 S1**（IM 平台图标、标题、置顶状态、工作目录、`modelOverride` / `modelPresetId` / `thinkingLevel` / `contextWindowOverride` / `permissionPreset` 全部天然保留）；
- 底层 DSH 线程（`claudeSessionId`）轮换为全新空上下文，退役的旧 DSH 磁盘文件被清理，旧 `goal` 与会话级临时工具授权清空，桌面端上下文占用归零；
- S1 的本地聊天记录完整保留可上翻查阅，并在重置位置插入居中分割线 `已开启新会话，上下文已重置`；
- IM 侧收到回复：`已开启新会话，下一轮对话将使用全新上下文。`（若配置了显式模型/预设则附带当前沿用模型提示）；
- 若用户发送 `/new 帮我整理一下今天的待办`，系统完成上下文重置后，立即将 `帮我整理一下今天的待办` 作为新上下文的首条消息执行。

### 场景 3：使用 `/model` 查看与切换当前会话模型
**Given** 用户已配置套餐模型（如智能预设 `balanced` / `ultimate`、具体云端模型）和/或自定义 Provider 模型  
**When** 用户发送 `/model`  
**Then** IM 返回当前会话生效模型（含来源：会话指定 / Agent 默认 / 全局默认）及带编号的可选模型分组列表（最多展示 30 项，按聊天缓存 10 分钟）与切换示例。  
**When** 用户接着发送 `/model 2` 或 `/model deepseek` 或 `/model balanced` 或 `/model default`  
**Then**
- 唯一匹配目标模型后，通过与桌面端一致的 `patchConfiguration` + `recordSessionModelChange` 写入目标模型；
- 桌面端该 IM 会话底部的模型下拉同步更新，且转录流中记录模型变更系统提示；
- 若有运行中任务，提示“当前轮次继续使用原模型，下一轮将切换为 `<新模型>`”；空闲时回复“已将当前会话模型切换为 `<新模型>`。”；
- 若模糊关键词命中多个候选，不执行切换，返回匹配候选编号列表供用户选择。

### 场景 4：使用 `/status` 与 `/help` 查看状态和帮助
**Given** 任意已准入聊天成员（无论是否在管理员列表中）  
**When** 发送 `/status`  
**Then** 返回当前会话名称/ID、绑定 Agent、当前模型（及思考深度）、权限预设、运行状态（运行中/等待审批/空闲）、排队消息数、上下文占用（如 `18.5k / 128k (14%)`）和最近活跃时间；若聊天尚未建立会话，返回当前默认配置与“尚未建立会话”提示。  
**When** 发送 `/help`  
**Then** 返回按固定顺序排列的可用指令清单（含 `/goal` 简要说明）与简短用法（跟随主进程语言 `zh` / `en`）。

### 场景 5：使用 `/compact` 压缩长会话上下文
**Given** 当前聊天存在已有历史对话的会话  
**When** 用户发送 `/compact`（或 `/压缩`）  
**Then** 调用 `runtime.compactContext(sessionId)` 触发 DSH 原生 `/compact`：
- 压缩成功：回复压缩完成及最新上下文占用比例，桌面端同步出现手动压缩系统卡片；
- 无可压缩历史或尚未产生 DSH 历史：直接回复友好提示（如“当前会话暂无可压缩的历史上下文。”）；
- 若会话正在运行中：拒绝执行并提示先 `/stop` 或等待当前任务完成。

### 场景 6：使用 `/permission` 查看与切换单会话权限预设
**Given** 当前聊天处于私聊，或群聊且发送者有特权指令权限  
**When** 用户发送 `/permission`  
**Then** 回复当前会话权限预设及可选预设说明（`read-only` / `workspace-write` / `danger-full-access`）。  
**When** 用户发送 `/permission read-only`（或别名 `readonly` / `只读`、`workspace` / `工作区`、`full` / `完全访问`）  
**Then** 仅切换当前会话的权限预设（调用 `dshBootstrap.setPermissionPreset(preset, sessionId)`，不修改全局默认），并回复确认。

### 场景 7：群聊管理员权限门禁
**Given** 配置 `IMSettings.commandPolicy.allow = 'admins'` 且 `admins = ['ou_admin_1', 'feishu:botA|ou_admin_2']`  
**When** 非管理员群成员发送 `/new`、`/model <arg>`、`/compact`、`/permission <arg>` 或企图 `/stop` 他人发起的任务  
**Then** 拒绝执行副作用，回复 `你没有权限执行这个命令。`；该成员发送 `/status`、`/help`、无参 `/model`、无参 `/permission` 或 `/stop` 本人发起的任务仍正常执行。

---

## 4. 功能需求

### FR-1：跨平台指令词法解析与别名（`imCommandParser.ts`）

1. **输入来源**：优先读取驱动透传的 `event.commandText`；未提供时回退至 `event.text` 并做兼容性清理（剥离首行 `[引用: ...]\n` 兼容前缀以及前导空白）。
2. **群聊寻址校验（`addressed`）**：
   - `chatType === 'direct'`：恒视为 `addressed = true`。
   - `chatType === 'group'`：若驱动提供了 `event.addressed` 字段，必须为 `true` 才解析为指令；若驱动未提供（向后兼容旧驱动/测试），保持视为 `true`（因现有驱动在群聊已默认完成 `@mention` 过滤）。
3. **词法规则**：
   - 仅当文本以 `/` 开头（剥离前导空白后），提取首个 token：
     `/^\/([A-Za-z0-9\u4e00-\u9fa5][A-Za-z0-9_.\-\u4e00-\u9fa5]*)(?:@([A-Za-z0-9_]+))?(?=$|\s)/`
   - 若 `@targetBot` 存在（典型如 Telegram 群聊 `/stop@other_bot`），且驱动提供了本 bot 的 `botUsername` 并且不匹配（忽略大小写），则忽略该指令，不当作本 bot 指令处理。
   - 若 `/` 后紧跟路径含额外 `/` 或非法紧接字符（如 `/new/project`、`/usr/local/bin`、`/clear()`），正则不匹配，返回 `null`，消息继续走普通对话流程。
   - `rawArgs` 保留首个 token 之后的原文，`args` 为 `rawArgs.trim()`。
4. **规范命令与别名表**（大小写不敏感）：

| 规范命令 (`ImSlashCommand`) | 英文/简写别名 | 中文别名 | 权限级别 |
|---|---|---|---|
| `stop` | `stop`, `cancel`, `abort` | `停止`, `中止`, `取消` | 特权（群聊也允许当前任务发起者本人执行） |
| `new` | `new`, `clear`, `reset` | `新建`, `新会话`, `清空`, `重置` | 特权 |
| `model` | `model`, `models` | `模型` | 无参查看非特权；带参切换为特权 |
| `status` | `status` | `状态` | 非特权（只读） |
| `help` | `help`, `commands` | `帮助`, `指令`, `命令` | 非特权（只读） |
| `compact` | `compact` | `压缩` | 特权 |
| `permission` | `permission`, `perm`, `mode` | `权限` | 无参查看非特权；带参切换为特权 |

5. **未注册命令与既有 `/goal` 透传兼容**：
   - 不在上述 7 个命令表中的斜杠消息（如 `/skill-creator`、`/goal ...` 或未知 `/xxx`），**不拦截**，原样放行给后续对话管线。
   - 同时将 `dshImInboundHandler.ts:1102` 现有的 `/goal` 空回复兜底回显（`if (!assistantReply && isGoalCommandPrompt(modelPrompt))`）解除 `platform === RetainedImPlatform.Weixin` 限制，使其在全部 8 个平台生效。
6. **携带附件的指令**：
   - 对 `/new <首条消息>`（或 `/new` 附带图片/文件且意图作为新会话首轮输入）：新建会话后将剩余正文与附件一并作为新会话首轮输入入队；
   - 对无参纯控制指令（`/stop`、`/status`、`/help`、`/model`、`/compact`、`/permission`）及无参 `/new`：若同时附带图片/文件/语音附件，为避免误把带图普通消息截断，当且仅当文本严格命中指令且无附件时触发无参控制指令（与微信现有 `event.attachments?.length || event.quotedFileKeys?.length` 保护一致，同时允许 `/new <文本>` 带附件）。

### FR-2：权限控制模型（对齐 DSH `allow` + `admins`）

在 `IMSettings`（`src/main/im/types.ts`、`src/renderer/types/im.ts`、`src/renderer/types/electron.d.ts`）中新增可选配置（缺省即 `allow: 'all'`，完全向后兼容）：

```ts
export const ImCommandAllowPolicy = {
  All: 'all',
  Admins: 'admins',
} as const;
export type ImCommandAllowPolicy =
  typeof ImCommandAllowPolicy[keyof typeof ImCommandAllowPolicy];

export interface ImCommandPolicyConfig {
  /** 'all': 允许所有已准入成员；'admins': 特权指令仅允许 admins 列表成员执行 */
  allow: ImCommandAllowPolicy;
  /** 支持裸 senderId（如 'ou_xxx'）、'platform|senderId' 或 'platform:instanceId|senderId' */
  admins: string[];
  /** 可选按实例覆盖（key 为 'platform:instanceId'，如 'feishu:default'） */
  perInstance?: Record<string, { allow?: ImCommandAllowPolicy; admins?: string[] }>;
}
```

权限判定规则：
1. **账号归属门禁优先**：无论何种命令，必须先通过 `canUseAutomationSource(coworkStore, sourceId)` 与 `agentOwnership.canView(agentId, owner)` 检查，与普通入站消息一致。
2. **只读命令始终放行**：`/help`、`/status`、无参 `/model`、无参 `/permission` 对所有已准入发送者放行。
3. **特权命令判定**：
   - 解析生效策略：优先取 `perInstance['platform:instanceId']`，回退到全局 `commandPolicy`，默认 `{ allow: 'all', admins: [] }`。
   - 若 `allow === 'all'`：放行。
   - 若 `allow === 'admins'`：
     - 发送者命中 `admins`（匹配 `senderId`、`platform|senderId` 或 `platform:instanceId|senderId`）：放行；
     - 特例：对于 `/stop`，若 `activeRun` 正是由该 `senderId` 本人发起（`activeRun.events[0].senderId === event.senderId`），即使不是 admin 也允许中止自己发起的任务；
     - 其余情况拒绝，回复 `imCommandPermissionDenied`。

### FR-3：`/stop` 详细规范

1. 在 `enqueue()` 中早于 `ImApprovalRelay` 与 `enqueueConversationEvent` 即时拦截执行，**不排在正在运行的 `activeRun` 后面**。
2. 停止范围（完整继承并增强现有 `stopWeixinTurn` 能力）：
   - 仅移除 `state.pendingEvents` 中的普通消息，**保留已排队的 `/new` 命令事件**；
   - 若 `state.debounceTimer` 存在（如图片防抖缓冲期），清除定时器并触发队列收敛/结算；
   - 若存在 `approvalRelay.hasPendingApproval(queueKey)`，调用新增的 `approvalRelay.cancelPendingForQueue(queueKey, reason)` 主动拒绝待决审批并清理超时定时器；
   - 若 `state.activeRun` 存在且不是正在执行的 `/new` 栅栏：
     - 若 `active.dispatchedToRuntime && !runtime.stopSession`，返回 `imCommandStopUnavailable`；
     - 标记 `active.discardOnStop = true` 与 `active.interrupted = true`（确保预处理阶段被停的批次不会被 `finally` 放回队列）；
     - 若 `active.dispatchedToRuntime && active.sessionId` 已知，调用 `runtime.stopSession(active.sessionId)`；
   - 若队列无 `activeRun`，但通过 `resolveImConversationRoute` 解析出的 `existingSession` 满足 `runtime.isSessionActive?.(existingSession.id) === true`（例如用户在桌面端手动续聊触发了运行），同样调用 `runtime.stopSession(existingSession.id)`。
3. 反馈策略：
   - 若触发了运行中会话停止：回复 `imCommandStopRequested`；
   - 若仅取消了缓冲图片/普通排队消息/待决审批：回复 `imReplyStopped`；
   - 若无任何运行中任务、审批或待发消息：回复 `imCommandNothingToStop`。
4. **流式进度卡片收尾**：`activeRun` 被停止后，`processBatch()` 在 `run.interrupted || outcome.kind === 'stopped'` 分支自动调用 `await progress?.finish('')`（更新占位卡为 `imReplyStopped`），不会遗留悬空卡片。

### FR-4：`/new`、`/clear`、`/reset` 详细规范

1. **采用队列栅栏模式（保留并推广现有微信 `67ede2f04` 的顺序保证）**：
   - 收到 `/new`（或 `/clear`、`/reset`）且通过权限校验后：
     - 若当前存在待决审批（`approvalRelay.hasPendingApproval(queueKey)`），立即调用 `approvalRelay.cancelPendingForQueue(queueKey, ...)` 取消审批；
     - 将该 `/new` 命令作为**栅栏事件**送入 `enqueueConversationEvent(queueKey, event, { interruptActiveRun: true })`：打断此前正在运行的普通轮次，并在 `drainConversation` 中将其切分为独立批次（不与前后普通消息合并、也不被后续新到的消息打断）。
     - 这样可以严格保证：用户连续发送 `/new` 与 `hello` 时，旧轮次先停止 → `/new` 完成底层上下文重置 → `hello` 自动在全新空上下文上执行。
2. **原地重置底层 DSH 上下文（对齐 DSH `sessions.reset` 与 OpenClaw `sessionKey` / `sessionId` 两层架构）**：
   - 通过共享 helper `resolveImConversationRoute(event)` 解析当前聊天对应的路由与 `existingSession`；
   - 若 `existingSession` 尚不存在（从未发过消息）：纯 `/new` 直接回复 `imCommandNewSessionCreated`（不创建空会话壳）；带参数的 `/new <首条消息>` 则在回复后将 `<首条消息>` 入队，由常规入站流程建立唯一一条会话。
   - 若 `existingSession` 已存在：调用 `runtime.resetSessionContext(existingSession.id)`（在 `DshRuntimeAdapter` 实现、经 `CoworkEngineRouter` 转发）：
     - **不新建 `CoworkSession`、不改动 `im_session_mappings`**：侧边栏永远只有 1 条带 IM 图标的会话，天然保留 `modelOverride`、`modelPresetId`、`thinkingLevel`、`contextWindowOverride`、`contextWindowOwnerKey`、`permissionPreset`、`cwd`、`title` 与 `pinned`；
     - 停止当前会话残留轮次与观察器，清理会话级临时运行态（`sessionAllowedScopes`、`sessionUnlockedCapabilities`、`sessionResolvedContextTokens`、`sessionBoundModels`、`lastCancelledTurnBySession`）；
     - 若 DSH Host 就绪，立即创建全新空 DSH 会话并写入 `cowork_sessions.claude_session_id = dsh:<newId>` 及 `local_dsh_session_bindings`；否则将 `claude_session_id` 置 `null` 延迟建会话；
     - 同步清空 `goal = null` 与 `continuity_capsule`，并在 `cowork_messages` 插入系统分割线消息（`kind: CoworkSystemMessageKind.SessionReset`），经 `'message'` 与归零的 `'contextUsageUpdate'` 事件实时推送到桌面端 UI；
     - 调用 `hostManager.deleteSessionFiles(previousDshSessionId)` 清理退役的 DSH 磁盘文件（完整历史已由 LobsterAI 本地 `cowork_messages` 保存），防止重启后 `dshExternalSessionSync` 把旧 DSH 线程重新扫回侧边栏；
     - **Lazy Context Bridge 防回灌保护**：在 `dshRuntimeAdapter.ts` 计算 `hasLegacyHistory` / `buildLazyContextBridgePrefix` 时，通过 `sliceMessagesAfterLastReset(priorMessages)` 仅取最后一条 `SessionReset` 分割线之后的消息，确保即使在 DSH 离线状态下重置，后续首轮也不会把旧历史回灌进新模型上下文。
3. **聊天流内分割线渲染**：
   - 桌面端在 [AssistantTurnBlock.tsx](file:///Users/wangning/Dev/test3/LobsterAI/src/renderer/components/cowork/AssistantTurnBlock.tsx) 与 [messageDisplayUtils.ts](file:///Users/wangning/Dev/test3/LobsterAI/src/renderer/components/cowork/messageDisplayUtils.ts) 中将 `CoworkSystemMessageKind.SessionReset` 渲染为独立居中分割线（与 `ModelChangeDivider` / `ContextCompactionDivider` 风格一致），展示 `coworkSessionContextResetDivider`（`已开启新会话，上下文已重置` / `Started a new session — context reset`）。
4. 触发 `notifySessionsChanged(existingSession.id)` 并回复 `imCommandNewSessionCreated`（若沿用了显式模型/预设则回复 `imCommandNewSessionCreatedWithModel` 并提示可用 `/model default` 恢复默认）。
5. **带参数 `/new <首条消息>`**：完成原地重置并回复后，将剥离 `/new` 后的剩余文本（及随附附件）推入队列最前端，在全新的底层上下文中直接开始首轮对话。

### FR-5：`/model` 详细规范

1. **统一模型目录服务（`imModelCatalog.ts`）**：
   从主进程实时聚合当前账号可见的可用模型，按固定顺序分组编号（`1, 2, 3...`）：
   - **分组 1：智能预设（Presets）** — 当账号已登录且服务端模型可用时，列出可访问的 `ModelPresetId.Balanced`（`yd-fast`）与 `ModelPresetId.Ultimate`（`yd-ultra`）；
   - **分组 2：官方/套餐模型（Server Models）** — 来自 `lobsterai-server` 已加载且 `accessible !== false` 的模型（剔除与预设重复的虚拟模型 ID）；
   - **分组 3：自定义/第三方模型（Custom Providers）** — 来自 `app_config.providers` 中 `enabled !== false` 且具备有效凭据或本地 loopback 地址的 Provider 下的模型。
2. **无参 `/model`（查看与列举）**：
   - 解析当前会话实际生效模型与来源（会话覆盖 / Agent 默认 / 全局默认），以及 `thinkingLevel`；
   - 格式化输出紧凑编号清单（最多展示 **30 项**，超出提示可用关键词筛选 `/model <关键词>`）；
   - 按 `queueKey` 缓存该编号快照（**TTL 10 分钟**），供用户紧接着输入 `/model 3` 快速选择。
3. **带参 `/model <query>`（切换模型）**：
   - **恢复默认**：`query` 为 `default` / `reset` / `默认` / `重置` 时，清空 `session.modelOverride = ''` 与 `modelPresetId = null`，回落到 Agent/全局默认模型。
   - **目标解析顺序**：
     1. 纯正整数：从 `queueKey` 编号缓存查找（缓存过期或不存在时，重新生成最新目录按序号匹配；若越界提示先发 `/model` 查看列表）；
     2. 精确匹配：`presetId`（`balanced`/`ultimate`）、预设别名（`均衡`/`极速`/`旗舰`/`yd-fast`/`yd-ultra`）、完整 `provider/modelId`、或裸 `modelId`；
     3. 唯一子串模糊匹配（忽略大小写，匹配 `modelId`、`label`、`provider/modelId`）：命中唯一项直接切换；命中多项则列出前 8 个匹配项及编号并刷新编号缓存，要求用户选择，不执行切换；未命中则报错提示。
   - **会话准备**：若当前聊天尚无关联 `CoworkSession`，先按规范路由创建新会话并建立映射，再执行写入。
   - **权威写入路径（与桌面端 `main.ts:12902-12935` 一致）**：
     - 命中智能预设：调用与桌面端一致的预设选择入口（设置 `modelPresetId` + `modelOverride = lobsterai-server/yd-fast|yd-ultra` + `patchConfiguration`）；
     - 命中普通/自定义模型：规范化 ref 后调用 `patchConfiguration(sessionId, patch, { modelPresetId: null, contextWindowOverride, contextWindowOwnerKey })` + `recordSessionModelChange()` + `notifySessionsChanged(sessionId)`。
   - **运行中提示**：若目标会话正处于活跃运行态，仍写入配置（DSH 在下一步/下一轮生效），回复中明确说明“当前任务继续使用原模型，下一轮对话将切换为 `<新模型>`”。

### FR-6：`/status` 详细规范

读取当前路由解析结果、队列状态、运行时状态与上下文统计，输出结构化多行文本：
- **会话**：`<session.title>`（短 ID 前 8 位）或 `尚未建立`
- **智能体**：`<agent.name>`（`<agentId>`）
- **模型**：`<生效模型展示名>`（`<provider/modelId>`）+ 思考等级（如有）+ 来源标记
- **权限**：`<权限预设本地化名称>`（`read-only` / `workspace-write` / `danger-full-access`）
- **状态**：`运行中` / `等待审批` / `空闲`
- **排队消息**：`<pendingEvents.length>`
- **上下文**：`<usedTokens> / <contextTokens> (<percent>%)`（调用 `runtime.getContextUsage(sessionId)`，失败或未知时省略或显示 `暂无数据`）
- **最近活跃**：相对时间（`<N> 秒前` / `<N> 分钟前` / `<N> 小时前` / `<N> 天前`）

### FR-7：`/help` 详细规范

按固定顺序列出 7 个内置指令（`/stop`、`/new`、`/model`、`/status`、`/compact`、`/permission`、`/help`）以及原生透传指令 `/goal` 的常用别名、简要说明及典型用法示例，通过 `src/main/i18n.ts` 支持 `zh` / `en` 自动跟随应用语言。

### FR-8：`/compact` 详细规范

1. 若当前聊天尚无 `existingSession`：回复 `imCommandNoSession`。
2. 若当前会话正在运行中（`hasActiveRun` 或 `runtime.isSessionActive?.(sessionId)` 为 `true`）：回复 `imCommandCompactBusy`（提示先等待完成或 `/stop` 后再压缩）。
3. 调用 `runtime.compactContext(sessionId)`（底层执行 DSH `/compact`）：
   - `result.compacted === true`：广播 `notifySessionsChanged(sessionId)`，回复 `imCommandCompactDone`（若 `result.usage?.percent != null` 附带压缩后上下文占比）；
   - `result.compacted === false`：回复 `imCommandCompactSkipped`（透出简洁本地化原因，如暂无可压缩历史）。
4. 失败异常时捕获并返回友好错误，不抛出中断入站链路。

### FR-9：`/permission` 详细规范

1. **无参 `/permission`**：
   - 查询当前会话有效权限预设 `getPermissionPreset(session?.id)`（无会话时显示全局默认）；
   - 输出当前预设与 3 个可选预设列表及别名：
     - `read-only`（只读模式，别名 `readonly` / `只读`）
     - `workspace-write`（工作区可写，别名 `workspace` / `默认` / `工作区`）
     - `danger-full-access`（完全访问，别名 `full` / `full-access` / `auto` / `完全访问`）
2. **带参 `/permission <preset>`**：
   - 校验特权权限（FR-2）；
   - 解析规范值与别名到 `DshPermissionPreset`；无效值返回可用选项提示；
   - 若当前聊天尚无会话，先创建并绑定会话再应用（**绝不**在无 `sessionId` 时调用 `setPermissionPreset(preset, undefined)`，避免从单个 IM 聊天篡改全局默认权限预设）；
   - 调用 `setPermissionPreset(validatedPreset, session.id, assertAccess)`，并广播 `notifySessionsChanged(session.id)`；
   - 回复确认文本。

### FR-10：两阶段持久化回执与幂等保障（`imCommandReceiptStore.ts`）

借鉴 DSH `dsh-im-session-commands` 的 `im_session_commands` 设计，在 `lobsterai.sqlite` 新增表 `im_command_receipts`：

```sql
CREATE TABLE IF NOT EXISTS im_command_receipts (
  receipt_key TEXT PRIMARY KEY,      -- `${platform}:${instanceId}:${messageId}`
  command TEXT NOT NULL,             -- 规范命令名，如 'new', 'model'
  status TEXT NOT NULL,              -- 'pending' | 'done'
  reply_text TEXT NOT NULL DEFAULT '',
  session_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_im_command_receipts_created_at
  ON im_command_receipts(created_at);
```

生命周期：
1. **有 `messageId` 的写副作用指令**（`/stop`、`/new`、`/clear`、`/reset`、`/model <arg>`、`/compact`、`/permission <arg>`）：
   - 先查询 `im_command_receipts`：
     - 命中 `status = 'done'`：直接重放 `reply_text`，**不重复执行副作用**；
     - 命中 `status = 'pending'`（上次执行中途进程崩溃/重启）：更新为 `status = 'done'` 并回复 `imCommandInterrupted`；
   - 首次执行前写入 `status = 'pending'`；
   - 执行完成后先更新为 `status = 'done'` + `reply_text`，再调用 `sendReply`（保证即便发送重试也不会二次执行 `/new`）。
2. **只读指令**（`/status`、`/help`、无参 `/model`、无参 `/permission`）：不写 `pending`，但已记录 `done` 仍按 `messageId` 去重，防止平台重投刷屏。
3. **过期清理**：启动及写入时节流清理 `created_at < now - 7 天` 的已完成回执（`RETENTION_MS = 7 * 86_400_000`）。
4. **同 `receipt_key` 串行锁**：防止并发重复投递穿透。

### FR-11：驱动层 `commandText` 与 `addressed` 透传

在 `@lobsterai/dsh-channels` 的 8 个驱动中以最小非破坏性改动补充可选字段：
- `telegram.mjs`：传递 `commandText`（拼接 `[引用: ...]` 之前的原始 `rawText`）、`addressed`（私聊为 `true`，群聊为现有 mention/bot_command 判定结果）、`botUsername`（来自 `this.botInfo?.username`）。
- `wecom.mjs`、`dingtalk.mjs`：传递 `commandText`（拼接引用前缀之前的 `mainText` / `rawText`）。
- `feishu.mjs`、`discord.mjs`、`qq.mjs`、`popo.mjs`、`weixin.mjs`：传递 `commandText`（清理 `@bot` 后的用户原始输入）与 `addressed`（已通过群聊 `@bot` 过滤的为 `true`；仅当群聊开启 `requireMention: false` 且未 `@bot` 时为 `false`）。
- `parseDshImInboundEvent`（`src/main/im/dshImInboundHandler.ts`）透传上述可选字段，缺省时完全向后兼容。

---

## 5. 实现方案

### 5.1 整体数据流与拦截顺序

```mermaid
flowchart TD
    A["IM 平台驱动 (@lobsterai/dsh-channels)"] -->|"POST /dsh-bridge/channel-event (text, commandText, addressed)"| B["DshImInboundHandler.enqueue()"]
    B --> C{"账号归属校验 & 内存去重"}
    C -->|"未通过/重复"| X1["忽略"]
    C -->|"通过"| D["parseImSlashCommand(event)"]
    D -->|"命中 /stop /model /status /help /compact /permission"| E["ImCommandRouter.handleImmediate()"]
    E --> E1{"权限策略校验 (allow / admins)"}
    E1 -->|"拒绝"| E2["回复权限不足"]
    E1 -->|"通过"| E3{"查 im_command_receipts 幂等回执"}
    E3 -->|"已 done/pending"| E4["重放回执/中断提示"]
    E3 -->|"首次"| E5["写 pending → 执行处理器 → 写 done → sendReply"]
    D -->|"命中 /new /clear /reset"| N1{"权限校验 & 取消待决审批"}
    N1 -->|"拒绝"| E2
    N1 -->|"通过"| N2["入队列栅栏 (打断旧普通轮次, 独立批次执行 ImCommandRouter.executeNewSession)"]
    N2 -->|"/new 带首条消息"| G
    D -->|"非指令 / 未注册指令 (含 /goal, /skill-creator)"| F{"存在 pendingApproval?"}
    F -->|"是"| F1["ImApprovalRelay.tryHandleInboundReply()"]
    F -->|"否"| G["enqueueConversationEvent() → processBatch() → CoworkRuntime"]
```

### 5.2 模块拆分与职责边界

遵循仓库 `AGENTS.md` 对大文件（`main.ts`、`dshImInboundHandler.ts`）的控制原则，抽取独立、纯 Node 可单测的模块，同时清除 `dshImInboundHandler.ts` 中临时硬编码的微信命令分支：

| 模块 | 职责 |
|---|---|
| `src/shared/im/commands.ts`（新增） | 跨进程共享 `as const` 常量与类型：`ImSlashCommand`、`ImCommandAllowPolicy`、`ImCommandReceiptStatus`、`ImCommandPolicyConfig` |
| `src/shared/im/commandCopy.ts`（新增） | 中/英双语命令回复文案字典 `imCommandTranslations`（展开挂接到 `src/main/i18n.ts`，替代并统一现有 `imWeixinCommand*` 词条） |
| `src/main/im/imCommandParser.ts`（新增） | 纯函数词法解析：支持英/中文别名、Telegram `/cmd@bot`、引用头剥离、`addressed` 门禁、路径防误判、附件校验 |
| `src/main/im/imConversationRoute.ts`（新增） | 从 `dshImInboundHandler.ts` 抽取的会话路由与标题解析逻辑（完整保留 `directTitle`/`groupTitle`/`imSessionTitle`/`topic`/`ordinaryGroup`/遗留映射逻辑），供普通入站与全部斜杠指令共用 |
| `src/main/im/imCommandReceiptStore.ts`（新增） | 封装 `im_command_receipts` SQLite 表的建表、读写、7 天过期清理（可注入 `Database.Database` 单测） |
| `src/main/im/imModelCatalog.ts`（新增） | 聚合智能预设 + Server 模型 + 自定义 Provider 模型为统一编号列表，提供按 `queueKey` 的 10 分钟序号缓存（上限 30 项展示）、精确/模糊匹配算法 |
| `src/main/im/imCommandRouter.ts`（新增） | 指令分发引擎：同 `receipt_key` 串行锁、权限校验、两阶段回执管理与 7 个指令处理器 |
| `src/main/im/imApprovalRelay.ts`（微调） | 新增 `cancelPendingForQueue(queueKey, reason)` 方法，供 `/stop` 与 `/new` 干净取消待决审批 |
| `src/main/im/imStore.ts`（微调） | 新增 `rebindSessionMappings(oldSessionId, newSessionId, agentId)` 事务方法，托管 `im_command_receipts` 表初始化 |
| `src/main/im/dshImInboundHandler.ts`（重构微调） | ① 移除硬编码 `WeixinCommand` / `weixinCommand` / `isWeixinNewSession` / `stopWeixinTurn`；② 复用 `imConversationRoute`；③ 扩展 `DshImInboundEvent`（`commandText?`、`addressed?`、`botUsername?`）；④ 在 `enqueue()` 与 `drainConversation()` 接入通用 `ImCommandRouter` 与通用 `/new` 队列栅栏；⑤ 将 L1102 `/goal` 空回复兜底解除 `platform === Weixin` 限制 |
| `src/main/main.ts`（最小胶水） | 在 `new DshImInboundHandler(...)` 处注入 `commandRouter` 依赖（`listModels`、`applyModelSelection`、`getPermissionPreset`、`setPermissionPreset`、`getAgentName`），不新增业务逻辑到 `main.ts` |

### 5.3 核心接口契约草案

```ts
// src/shared/im/commands.ts
export const ImSlashCommand = {
  Stop: 'stop',
  New: 'new',
  Model: 'model',
  Status: 'status',
  Help: 'help',
  Compact: 'compact',
  Permission: 'permission',
} as const;
export type ImSlashCommand = typeof ImSlashCommand[keyof typeof ImSlashCommand];

export const ImCommandAllowPolicy = {
  All: 'all',
  Admins: 'admins',
} as const;
export type ImCommandAllowPolicy = typeof ImCommandAllowPolicy[keyof typeof ImCommandAllowPolicy];

export const ImCommandReceiptStatus = {
  Pending: 'pending',
  Done: 'done',
} as const;
export type ImCommandReceiptStatus = typeof ImCommandReceiptStatus[keyof typeof ImCommandReceiptStatus];
```

```ts
// src/main/im/imCommandParser.ts
export interface ParsedImSlashCommand {
  command: ImSlashCommand;
  /** 用户实际输入的命令名（不含前导 '/'，如 'clear' 或 '模型'） */
  invokedName: string;
  /** 规范名后保留原始空白的剩余输入 */
  rawArgs: string;
  /** trim 后的参数文本 */
  args: string;
  /** Telegram /cmd@bot 中的 bot 名（如有） */
  targetBot?: string;
}

export function parseImSlashCommand(input: {
  text: string;
  commandText?: string;
  chatType?: 'direct' | 'group';
  addressed?: boolean;
  botUsername?: string;
  hasAttachments?: boolean;
}): ParsedImSlashCommand | null;
```

```ts
// src/main/im/imModelCatalog.ts
export const ImModelEntryKind = {
  Preset: 'preset',
  Server: 'server',
  Custom: 'custom',
} as const;
export type ImModelEntryKind = typeof ImModelEntryKind[keyof typeof ImModelEntryKind];

export interface ImModelCatalogEntry {
  kind: ImModelEntryKind;
  /** 规范引用，如 'lobsterai-server/yd-fast' 或 'deepseek/deepseek-chat' */
  ref: string;
  /** 展示名，如 '均衡模式 (yd-fast)' 或 'DeepSeek Chat' */
  label: string;
  providerLabel: string;
  presetId?: ModelPresetId;
  aliases?: string[];
}
```

### 5.4 `DshImInboundHandler` 与 `ImCommandRouter` 的协作契约

为避免循环依赖，`DshImInboundHandler` 向 `ImCommandRouter` 暴露受控的 `ImCommandQueueControl` 回调对象：
- `getQueueState(queueKey)`: 返回 `{ hasActiveRun: boolean; activeSessionId: string | null; activeRequesterSenderId?: string; pendingCount: number; hasPendingApproval: boolean }`
- `stopQueue(queueKey, routeSessionId)`: 中止 `activeRun`（置 `discardOnStop = true`）、取消待决审批、清空普通 `pendingEvents`（保留已排队的 `/new`）与 `debounceTimer`、必要时调用 `runtime.stopSession(routeSessionId)`，返回 `{ outcome: 'stop-requested' | 'stopped-pending' | 'nothing-to-stop' | 'stop-unavailable' }`
- `enqueueNewSessionCommand(queueKey, event, parsed)`: 将 `/new` 作为独立队列栅栏入队（打断当前普通 `activeRun`，不被后续消息合并/打断），轮到该批次执行时回调 `ImCommandRouter.executeNewSession(...)`；若带 `<首条消息>`，在完成重绑后立即将剩余正文/附件推入下一批次。

### 5.5 关键并发与顺序保障

1. **`/stop` 绕过排队**：直接同步标记 `activeRun.discardOnStop = true` + `activeRun.interrupted = true`、取消待决审批并调 `stopSession`，确保长任务或 300s 审批等待秒级中止。
2. **`/new` 队列栅栏与并发保护**：
   - 在 `enqueue()` 中先做权限校验与待决审批取消，再进入 `enqueueConversationEvent(queueKey, event, { interruptActiveRun: true })`；
   - `drainConversation()` 保证 `/new` 独占一个批次（不与前后普通消息合并），且在 `activeRun` 执行 `/new` 期间，后续到达的新消息不会打断 `/new`（沿用并泛化现有 `!isWeixinNewSession(activeRun.events[0])` 保护）；
   - 因此旧轮次必定先结束、`/new` 必定完整创建并重绑映射、随后排队的普通消息必定落入新会话，彻底消除并发竞态。
3. **`/compact` 与运行态互斥**：检查 `hasActiveRun || runtime.isSessionActive?.(sessionId)`，运行中直接拒绝，避免与流式输出并发写 DSH Session Log。
4. **同 `receipt_key` 串行链**：平台短时间重投同一条 `messageId` 时，后到达的请求排队等前一个落盘 `done` 后直接重放回执，绝不并发执行两次 `/new`。

---

## 6. 边界情况

| 场景 | 处理方式 |
|---|---|
| 用户输入文件路径 `/usr/local/bin`、`/new/project` 或 `/clear()` | 词法正则要求命令名后必须为行尾或空白，不命中，按普通消息发给 LLM |
| 用户输入 `/skill-creator 帮我做个技能`、`/goal 完成周报` 或 `/unknown` | 不在 7 个拦截命令表中，放行给后续流程；其中 `/goal` 沿用 DSH 原生透传并在全 8 平台补齐空回复兜底 |
| 用户在微信/企微/钉钉/Telegram 中**引用一条消息**再发 `/stop` 或 `/new` | 优先解析驱动提供的未拼引用头 `commandText`，能准确命中指令 |
| Telegram 群聊用户输入 `/stop@other_bot` | 对比 `botUsername` 不匹配，忽略不响应；`/stop@my_bot` 匹配则正常执行 |
| 群聊配置 `requireMention: false` 且用户未 `@机器人` 直接发 `/status` | 驱动标注 `addressed: false`，命令路由器跳过不误拦截群友闲聊 |
| 审批等待态（`ImApprovalRelay` 等待 `1/2/0`）下发送 `/stop` 或 `/new` | 指令路由器优先级高于 `ImApprovalRelay`：先取消待决审批并停止任务，不会弹出“请回复 1/2/0”的误导提示 |
| 历史 OpenClaw 迁移过来的 DM / 共享群 / 飞书话题会话执行 `/new` | 因外层 `CoworkSession` ID 不变，所有历史/共享群/话题映射自然保持稳定，绝不回弹，也不在侧边栏产生重复残影；底层通过 `resetSessionContext()` 轮换为全新 DSH 线程并通过 `sliceMessagesAfterLastReset` 禁用 Lazy Context Bridge |
| 用户先执行 `/model deepseek-v4` 后再执行 `/new` | 原会话的 `modelOverride` / `modelPresetId` / `thinkingLevel` / `contextWindowOverride` / `permissionPreset` 天然保留，无需重复选模型；如需恢复默认模型可执行 `/model default` |
| 用户连续快速发送 `/new` 和 `hello` 两条消息 | 凭借 `/new` 队列栅栏，先完成底层 DSH 上下文重置与分割线写入，再让 `hello` 在新上下文中执行 |
| 图片防抖缓冲期（`mediaCoalesceMs`）内发送 `/stop` | 直接取消 `debounceTimer` 并丢弃缓冲图片，不触发 `startSession`，回复已停止 |
| 群聊共享会话下用户发 `/new` | 仅原地重置当前 `(platform, groupId, agentId)` 共享会话的底层上下文，不影响其他群或其他 Agent；侧边栏仍保持唯一群聊条目，历史消息在分割线上方可查 |
| 聊天从未发过普通消息，首条消息就是 `/status`、`/compact`、`/model xxx`、`/permission xxx` | `/status` 显示“尚未建立会话”及默认配置；`/compact` 提示暂无可压缩历史；`/model xxx` 和 `/permission xxx` 会自动为该聊天创建初始会话并绑定后再应用设置，确保设置可持久生效且不污染全局默认 |
| `/model` 关键词模糊匹配命中多个模型（如 `/model deepseek` 命中 3 个） | 不盲切，返回匹配候选编号列表并更新编号缓存，用户回复 `/model 2` 即可完成切换 |
| `/model` 切换到当前账号无权限的套餐模型或被删/禁用的自定义模型 | 目录仅列出 `accessible !== false` 且 `enabled !== false` 的模型；若手动输入完整 ID 但不可用，返回明确错误提示，不写入损坏的 `modelOverride` |
| 正在执行任务时发 `/model xxx` 或 `/permission xxx` | 允许更新（按 DSH 语义当前步骤保持原配置，下一步/下一轮生效），回复中明确提醒“下一轮对话生效” |
| 用户发送 `/new 帮我查一下天气`（带参数，甚至附带图片） | 完成新建并重绑后，将剩余文本与附件作为新会话的首条消息入队执行 |
| 进程在执行 `/new` 写 `pending` 回执后异常崩溃，重启后平台重投同一 `messageId` | 读到 `im_command_receipts` 中 `status = 'pending'`，落定为 `done` 并回复中断提示，避免二次重置用户刚开启的新会话 |
| 账号切换或远程源被禁用（`canUseAutomationSource` 返回 `false`） | 在命令路由最前端即被拦截并静默返回，绝不越权操作其他账号会话 |
| 用户在桌面端打开该 IM 会话的同时在 IM 发 `/new`、`/model`、`/permission`、`/compact` | 所有写操作后均触发 `notifySessionsChanged`，模型变更调用 `recordSessionModelChange`，桌面端 UI 实时刷新无分叉 |

---

## 7. 涉及文件

### 新增文件
- `src/shared/im/commands.ts` — 共享指令常量与配置类型
- `src/shared/im/commandCopy.ts` — 中英文双语指令文案表
- `src/main/im/imCommandParser.ts` + `imCommandParser.test.ts` — 指令解析与别名测试
- `src/main/im/imConversationRoute.ts` + `imConversationRoute.test.ts` — 抽取的会话路由与标题解析及单元测试
- `src/main/im/imCommandReceiptStore.ts` + `imCommandReceiptStore.test.ts` — SQLite 命令回执持久化与过期清理
- `src/main/im/imModelCatalog.ts` + `imModelCatalog.test.ts` — 统一模型目录聚合、10 分钟编号缓存与匹配算法
- `src/main/im/imCommandRouter.ts` + `imCommandRouter.test.ts` — 指令路由、权限门禁、幂等控制与 7 个指令处理器测试

### 修改文件
- `src/common/coworkSystemMessages.ts` — 新增 `CoworkSystemMessageKind.SessionReset`
- `src/main/i18n.ts`、`src/renderer/services/i18n.ts` — 引入 `imCommandTranslations` 与聊天内分割线文案 `coworkSessionContextResetDivider`
- `src/main/libs/agentEngine/types.ts`、`coworkEngineRouter.ts`、`dshRuntimeAdapter.ts` — 新增 `resetSessionContext(sessionId)` 原地轮换底层 DSH 上下文、删除退役 DSH 磁盘文件、插入 `SessionReset` 分割线，并通过 `sliceMessagesAfterLastReset` 防止 Lazy Context Bridge 回灌旧历史
- `src/renderer/components/cowork/messageDisplayUtils.ts`、`AssistantTurnBlock.tsx`、`messageSpeech/eligibility.ts`、`src/renderer/services/localServiceContextParser.ts` — 渲染 `SessionReset` 居中分割线并识别为对话边界
- `src/main/im/types.ts`、`src/renderer/types/im.ts`、`src/renderer/types/electron.d.ts` — `IMSettings` 增加可选 `commandPolicy?: ImCommandPolicyConfig`
- `src/main/im/imStore.ts` — 新增 `im_command_receipts` 建表与 `getCommandReceiptStore()`
- `src/main/im/imApprovalRelay.ts` — 新增 `cancelPendingForQueue` 方法
- `src/main/im/dshImInboundHandler.ts` — 移除微信硬编码分支、复用 `imConversationRoute`、透传 `commandText`/`addressed`/`botUsername`、接入 `ImCommandRouter` 与通用 `/new` 队列栅栏、推广 `/goal` 空回复兜底至全 8 平台
- `src/main/im/dshImInboundHandler.test.ts` — 保持并扩展既有微信命令回归测试至全平台
- `src/main/main.ts` — 在 `DshImInboundHandler` 构造处注入 `ImCommandRouter` 依赖（最小胶水，不写业务逻辑）
- `dsh-bundles/lobsterai-channels/plugins/drivers/{dingtalk,discord,telegram,wecom,weixin}.mjs` — 透传去引用/去提及后的 `commandText`（及 Telegram `botUsername`）

---

## 8. 验收标准与测试计划

### 8.1 自动化测试（Vitest + TypeCheck + Lint）
1. `imCommandParser.test.ts`：覆盖全部 7 个指令及中英文别名、大小写、Telegram `@bot` 匹配/不匹配、路径防误判（`/new/project`、`/clear()`）、未注册命令与 `/goal` / `/skill-creator` 透传、`addressed: false` 跳过、引用头剥离、带附件规则。
2. `imCommandReceiptStore.test.ts`：覆盖 `pending → done` 状态机、重复 `messageId` 重放、崩溃遗留 `pending` 返回中断提示、7 天过期清理。
3. `imModelCatalog.test.ts`：覆盖 Preset + Server + Custom 聚合排序、30 项展示上限、10 分钟序号缓存命中/过期回退、精确匹配、唯一模糊匹配、多匹配消歧、`default/reset`。
4. `imCommandRouter.test.ts` + `dshImInboundHandler.test.ts`：
   - 现有微信回归用例全通过（`/help`、`/stop` 空闲/运行中/缓冲图片、`/new` 与 `/reset` 后紧跟普通消息串行执行、`/goal` 空回复兜底）并覆盖其余 7 个平台；
   - `/stop` 在运行中、审批等待中、空闲时、桌面端触发运行、群聊本人/非本人/管理员场景下均不触发 LLM；
   - `/new` 与 `/clear` 在原 `CoworkSession` 上原地重置底层 DSH 上下文（保留唯一侧边栏条目、IM 图标、历史记录与模型/预设/权限配置，插入 `SessionReset` 分割线，清理退役 DSH 文件并阻止 Lazy Context Bridge 回灌），且支持 `/new <首条消息>`；
   - `/model` 无参列举与带参切换（Preset/Server/Custom/Default），触发 `patchConfiguration` + `recordSessionModelChange` + `notifySessionsChanged`；
   - `/status`、`/help` 非特权访问及内容完整；
   - `/compact` 空闲压缩、运行中拒绝、无历史提示；
   - `/permission` 无参查看、带参单会话切换（不改全局默认）、无会话自动建会话绑定；
   - `allow: 'admins'` 拦截与 `senderId` / `platform|senderId` / `platform:instanceId|senderId` 匹配。
5. 验证命令：
   - `npm test -- src/main/im/`
   - `npm run compile:electron`
   - `npx tsc`
   - `npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored <changed-files>`

### 8.2 手工端到端验收（`npm run electron:dev:dsh`）
- 至少在微信 + 1~2 个其他平台（如飞书/Telegram，覆盖私聊与群聊）实测全部 7 条指令及 `/goal`：
  1. 发起长任务后发送 `/stop`，确认立即中止、流式卡片收尾且不再触发二次回复；
  2. 先 `/model <编号>` 切模型，再发送 `/new` 后追问“刚才我们聊了什么”，确认上下文已清空、沿用了刚切的模型，且桌面端侧边栏仍只保留唯一一条带 IM 图标的会话，聊天流中出现「已开启新会话，上下文已重置」分割线；
  3. 发送 `/model` 与 `/model <编号>` / `/model default`，确认桌面端该 IM 会话下拉框同步切换，下一轮实际请求使用新模型；
  4. 发送 `/compact`、`/permission read-only`、`/status`、`/help`、`/goal`，确认各平台返回文案准确、中英文切换正常。

---

## 9. 后续演进（Phase 2 / Phase 3 规划摘要）

本期完成 Phase 1 全平台斜杠指令框架后，后续可平滑扩展：
- **Phase 2**：在 `ImCommandRouter` 扩展 `/think`、`/btw`、`/agent`；补齐 `AskUserQuestion` 的 IM 转发接力；将运行中普通追问从强制中断升级为可配置 `steer | followup | interrupt`；在桌面端 `IMSettings.tsx` 中提供 `commandPolicy`（管理员白名单）图形配置 UI。
- **Phase 3**：飞书/钉钉流式卡片“停止”按钮与审批/模型交互卡片回调；Telegram/Discord 自动注册原生 `/` 快捷菜单并接入流式消息编辑。
