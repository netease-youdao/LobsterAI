# DSH `/goal` 与 `/plan` 模式对齐设计文档

> **基准运行时**：`@deepseek-ai/dsh@0.3.0-rc.3`（`package.json` 的 `dsh.version` 与 `vendor/dsh-runtime/current`）。
> **历史参考**：`specs/features/cowork-goal-mode/2026-06-30-cowork-goal-mode-design.md`、`specs/features/cowork-goal-mode/2026-06-30-cowork-goal-command-rpc-design.md`、`specs/features/cowork-plan-mode/2026-06-21-cowork-plan-mode-design.md`。本文为自包含的迭代设计，统一取代上述 OpenClaw 时期的实现假设。

## 1. 概述

### 1.1 问题与背景

LobsterAI 已将 Cowork 底层引擎切换为 DSH，Profile 加载栈为 `@deepseek-ai/dsh-base` → `@deepseek-ai/dsh-web-app` → `@lobsterai/dsh-bundle`（`src/main/libs/dsh/dshProfileManager.ts`）。DSH `0.3.0-rc.3` 已经内建完整的 Goal 与 Plan Mode 领域能力，其中 `dsh-web-app` 将 `command-goal`、`tool-goal`、`plan-mode` 在 host 层禁用，交由各 agent preset 自行挂载。

当前两个模式的接入现状明显割裂：

1. **`/goal` 已复用底层，但外层存在较重二次封装与协议漂移**
   - `preset-lobsterai` 已挂载 `@deepseek-ai/dsh-command-goal` 与 `@deepseek-ai/dsh-tool-goal`，但完全未调用 DSH 暴露的 7 个带 CAS 校验的 `goals/*` Typert RPC；状态栏按钮也拼成 `/goal ...` 文本走 `commands/execute`，并在 `dshRuntimeAdapter.ts` 的 `executeGoalCommand` 与 `runTurn` 中维护了两套重复分发路径。
   - `translateLobsterGoalCommandToDsh` 只处理 `status`/`pause`/`resume`/`clear`/`start|create|set|edit`，而前端乐观更新 `src/renderer/utils/goalCommand.ts` 仍识别 `complete`/`done`/`block`/`blocked`，导致这些输入被当成目标文本提交（如 `/goal edit complete`）；`/goal` 与 `/goal status` 的返回文本在桌面端也被静默丢弃。
   - `CoworkGoal` 丢弃了 DSH 的 `revision`、`maxGoalRounds` 和进程内激活态 `activation`（`armed` / `disarmed`），且 `applyProjectionControlFrame` 未消费控制流的 `goal` 投影增量。应用重启或 idle agent 被回收后，`phase` 仍为 `active` 但 `activation` 已变为 `disarmed`，UI 仍显示为运行中并提供 `/goal pause` 而非 `/goal resume`。
2. **`/plan` 完全未接入 DSH，属于独立的上层 Prompt 封装**
   - `preset-lobsterai` 未挂载 `@deepseek-ai/dsh-plan-mode`；若用户切到 DSH 内置 preset（`standard`/`ptc`/`cordis`），`plan-mode` 反而会被加载但未被 LobsterAI UI 接管。
   - 桌面端与 IM 均无 `/plan` 斜杠命令；`CoworkCollaborationMode.Plan` 仅存于 Redux 内存态 `draftCollaborationModes`，不进入 DSH 会话日志，无法随 resume / fork 恢复。
   - 规划规则由前端 `buildPlanModeSystemPrompt()` 生成 `# Plan Mode` 塞入 `customSystemPrompt`（影响 prompt 前缀稳定性，主进程还需靠正则 `containsPlanModePrompt` 拦截落库并在关闭时显式传空字符串清理）。
   - 方案产出依赖普通文本里的 `<proposed_plan>` 标签，退出依赖点击确认后另起一轮或 `isPlanImplementationApproval()` 自然语言正则，与 DSH「口头同意不结束 plan mode，必须经 `exit_plan_mode` 审批或 `/plan off` 退出」的语义相反。
   - `user-questions/request` 渲染层（`QuestionDock` 与 `CoworkQuestionWizard`）未读取 `question.detail`（计划 Markdown）与 `question.intent`（`plan-review`）；主进程 `cancelledInteraction` 统一返回 `ASK_ABORTED` 而非 `ASK_CANCELLED`，会导致 `exit_plan_mode` 被用户取消时按工具错误重跑，而不是优雅结束本轮。

### 1.2 目标

- **单一事实源**：以 DSH 会话日志与投影（`goal`、`plan`）及实时激活态（`goal/activation-changed`、`goals/get`）作为 Goal 与 Plan 的权威状态，SQLite `cowork_sessions.goal_json` 仅保留作冷启动列表展示缓存，不再把 Plan 状态写入 `customSystemPrompt` 或 SQLite。
- **直接复用 DSH 原生能力**：
  - `/goal`：结构化 UI 操作（含编辑轮次上限、暂停、恢复、完成、清除）与活会话激活态查询直接使用 `goals/*` Typert RPC（带 CAS `{ id, revision }`）；斜杠命令及带附件的创建/编辑直接走 `commands/execute`；收口 `executeGoalCommand` 与 `runTurn` 的重复逻辑，消除前后端语法漂移。
  - `/plan`：在 `preset-lobsterai` 挂载 `@deepseek-ai/dsh-plan-mode`，支持 `/plan`、`/plan <message>`、`/plan off` 命令与 `plan` 投影同步，通过 `user-questions/request` 原生承接 `exit_plan_mode` 审批流，并复用 `ProposedPlanBlock` 视觉展示。
- **兼容与不回退**：
  - 零 DSH 源码补丁（不新增 `scripts/dsh-patches/` 文件），全部通过公开 Cordis 配置、Typert RPC、投影与事件完成。
  - 保留旧 OpenClaw SQLite goal 的延迟迁移，以及历史消息中 `<proposed_plan>` 标签的只读渲染、搜索与摘要能力。
  - 保持手机远控、IM 与定时任务的安全边界（不引入会卡死或绕过审批的交互）。
- **控制大文件复杂度**：将 Goal/Plan 控制与解析逻辑从 `src/main/libs/agentEngine/dshRuntimeAdapter.ts` 和 `src/main/main.ts` 中拆出为独立模块与 `src/main/ipcHandlers/cowork/` 处理器，不继续膨胀大文件。

### 1.3 非目标

- **IM 端 `/plan`**：IM 渠道 `userQuestionsDisabled = true`，无法承接 `exit_plan_mode` 交互审批，本期不在 IM 开放 `/plan`（IM 端 `/goal` 保持现有透传与状态回复行为，并同步受益于后端对齐）。
- **手机远控端 `plan-review` 与 `/goal`**：手机协议目前不支持 `q.intent` 问题卡（`src/main/libs/dsh/dshRemoteInteractions.ts:55`）及无 `requestId` 的 `/goal` 多轮命令，本期维持“仅桌面端处理”的边界，并显式阻断远控触发 `/plan` 与 `exit_plan_mode`。
- **切换权限预设**。计划模式保留用户的 `permissionPreset`，在工具调用时额外检查当前生效的计划状态。退出后仍按用户的原权限预设处理。
- **删除历史 `<proposed_plan>` 解析器**：保留只读渲染与侧栏预览/搜索剥离，仅停止在通用 Plan Mode 新回复中要求模型输出 `<proposed_plan>`。

---

## 2. 用户场景

### 场景 1：重启应用后恢复 `active` 但未激活的 Goal
- **Given** 会话在应用关闭前有一个 `phase: 'active'` 的目标，应用重启后 DSH 重新启动（`activation` 变为 `disarmed`）。
- **When** 用户打开该会话。
- **Then** 主进程不唤醒冷会话 agent，仅通过 `session/projections` 读取 `goal` 投影并标记 `activation: 'disarmed'`；状态栏显示目标为「待恢复/未激活」（而非运行中），并展示「继续」按钮（`/goal resume` 语义）以及 `roundsStarted / maxGoalRounds`。点击「继续」后调用 `goals/resume`，目标变为 `armed` 并自动续行。

### 场景 2：点击 Goal 状态栏按钮时发生并发修改（CAS）
- **Given** 模型正在运行第 2 轮目标并刚通过 `update_goal` 将目标 `revision` 递增为 3，前端仍持有 `revision: 2`。
- **When** 用户点击状态栏「暂停」或提交编辑弹窗。
- **Then** 主进程携带 `{ id, revision: 2 }` 调用 `goals/pause` 或 `goals/edit`，收到 DSH `GOAL_STALE_REVISION` 后不静默覆盖，而是立即拉取最新 `GoalView` 同步至 UI 并弹出轻提示（“目标状态已更新，请重试”）。

### 场景 3：桌面端输入 `/goal` 命令与状态查询
- **Given** 用户在已有会话的输入框中输入 `/goal` 或 `/goal status`。
- **When** 用户按回车提交。
- **Then** 不产生普通用户聊天气泡，通过 `commands/execute` 执行 `/goal`，并通过 Toast / 轻量提示展示当前目标状态、轮次与激活态（或“当前未设置目标”）。
- **When** 用户输入 `/goal 清理过期日志`（或附带图片/文件）提交。
- **Then** 经 `commands/execute` 调用原生 `/goal`，附件按 DSH 规则随 `agent.followup` 附加给首轮，目标创建并立即开始执行。

### 场景 4：通过按钮或 `/plan` 命令开关 Plan Mode（含持久化与运行中切换）
- **Given** 用户在一个空闲的已绑定会话中。
- **When** 用户点击「计划模式」开关或输入 `/plan`（不带参数）。
- **Then** 不发送聊天消息、不启动模型轮次；主进程调用 `commands/execute('/plan')`，DSH 写入 `plan/mode { active: true }`，`plan` 投影推送 `{ active: true, pending: false }`，输入框出现「计划模式」芯片。重启应用或 Fork 会话后，新会话仍自动恢复为「计划模式」。
- **When** 用户在模型正在输出时输入 `/plan off`（或点击芯片关闭）。
- **Then** DSH 返回 `queued`，`plan` 投影推送 `{ active: true, pending: true }`，芯片显示「下一步退出」过渡态；待下一个 `agent/pre-step` 被接受后自动变为 `{ active: false, pending: false }`。

### 场景 5：首页新建会话或输入 `/plan <任务>` 直接进入规划
- **Given** 用户在首页（尚无 `dshSessionId`）开启「计划模式」芯片并输入“重构认证模块”，或在已有空闲会话中输入 `/plan 重构认证模块`（可带附件）。
- **When** 用户提交。
- **Then** 创建/绑定 DSH 会话后，先执行 `commands/execute('/plan')` 提交 `plan/mode { active: true }`，再走常规 `promptSession`（保留完整 `requestId` / `rpcId` 回执与附件上传），聊天记录中显示干净的“重构认证模块”而非 `/plan` 前缀。

### 场景 6：通过 `exit_plan_mode` 审批、打回或取消计划
- **Given** 会话处于 Plan Mode，模型完成只读调研后调用 `exit_plan_mode({ plan: '# 认证重构方案\n...' })`。
- **When** DSH 发出 `user-questions/request`（`id: 'plan-review'`，`intent.kind === 'plan-review'`，`detail` 为完整 Markdown）。
- **Then**
  - `QuestionDock` 渲染专用 `PlanReviewCard`（复用 `ProposedPlanBlock` 样式展示完整 Markdown）。仅正文滚动，反馈框与「批准并执行」「提交修改意见」「稍后回复」按钮保持可见。
  - 本地交互会话处于计划模式且可以调用 `exit_plan_mode` 时，若模型正常结束并只用文字给出了可识别的方案，由宿主将其作为一次原生 `exit_plan_mode` 调用提交。已有工具调用、澄清问题、错误、截断或取消的响应不补交。宿主不生成审批答案。
  - 若用户点「批准并执行」，回传 `{ id: 'plan-review', selected: ['Approve'] }`（不带 `custom`）；DSH 在**同一轮的下一步**提交 `plan/mode { active: false }`、芯片自动消失、模型直接开始实施，无需用户再发一条消息；对话流中保留该次 `exit_plan_mode` 对应的只读计划卡片。
  - 若用户输入修改意见并提交，回传 `{ id: 'plan-review', selected: ['Keep planning'], custom: '<意见>' }`；DSH 保持 Plan Mode 并将意见作为工具错误返回模型继续修订。
  - 若用户点击取消/关闭以自行输入回复，主进程向 DSH 返回 `UserQuestionError('ASK_CANCELLED')`；DSH 优雅结束本轮（`concludeTurn`），不触发报错重跑，Plan Mode 保持开启。

### 场景 7：在 Plan Mode 下用户仅做口头确认
- **Given** 会话处于 Plan Mode，模型刚通过 `ask_user_question` 确认了一个细节，用户在输入框回复“好的，按这个开始实现吧”。
- **When** 用户提交。
- **Then** 通用 Plan Mode 下前端**不再**通过 `isPlanImplementationApproval()` 自动关闭 Plan Mode，而是继续以 Plan Mode 发送该消息；模型将确认的决定纳入方案并最终通过 `exit_plan_mode` 提交审批。用户如需强制立即退出，需点击芯片关闭或输入 `/plan off`。

---

## 3. 功能需求

### FR-1：DSH Preset 挂载与配置守卫
- 在 `dsh-bundles/lobsterai-host/cordis.patch.yml` 的 `preset-lobsterai.config.plugins` 中挂载 `@deepseek-ai/dsh-plan-mode`，与 DSH 内置 preset 保持完全一致的隔离结构（`cordis:group` + `group: true` + `isolate: { planMode: true }`），并配置非空 `config.section`。
- `config.section` 须保留 DSH 核心契约：不改文件/不写配置、不调用 `todo_write` 追踪规划阶段、工具目录不变以保 KV-cache、口头同意不结束 plan mode、通过 `exit_plan_mode` 提交以 `# ` 标题开头的完整 Markdown（且作为该条回复唯一且最后一个工具调用）。
- 在 `scripts/dsh-upgrade-check.cjs` 中增加检查，确保 `preset-lobsterai` 已启用 `command-goal`、`tool-goal` 与 `planning` 组内的 `plan-mode`。
- `approval-guard` 在工具预检和实际执行前分别核对 DSH 的 `plan.active`。激活期间只允许读取、搜索、查询目标、提问和提交计划。禁止写入、命令行、委派和其他通用工具，已有子任务也检查活跃父会话。待退出状态仍受限制，同一批调用中的批准不能放行该批次的写入。
- 批准后的下一步提醒模型执行获批内容，写入后提醒兑现方案中的验证要求。自动目标每轮保留工具限制，结束时使用 DSH 的 `roundsStarted` 及近期中断记录提示模型区分实际轮次。

### FR-2：Goal 数据模型、投影与激活态对齐
- 扩展 `src/shared/cowork/goal.ts` 中的 `CoworkGoal`：
  - 新增可选持久化/映射字段：`revision?: number`、`maxGoalRounds?: number`、`blockedCode?: string`。
  - 新增可选运行时字段：`activation?: CoworkGoalActivation`（`'armed' | 'disarmed'`，**不写入**或读取 SQLite 时始终归一化为 `'disarmed'`，防止跨重启残留旧激活态）。
  - 保留 `tokenStart` / `tokensUsed` / `tokenBudget` / `usage_limited` / `budget_limited` 等旧字段以兼容历史 SQLite 记录与旧 UI 测试，但不作为 DSH 状态判断依据。
- `applyProjectionControlFrame`（`session/control`）同时处理 `goal` 与 `plan` 投影的 `baseline` 与 `projection` 增量帧，并维护当前活会话 ID 集合 `liveDshSessionIds`。
- 冷会话水合：打开未在 `liveDshSessionIds` 中的会话时，通过 `session/projections`（不激活 agent）读取 `goal`（`activation` 固定为 `'disarmed'`）与 `plan`；WebSocket 重连或进入已处于 `liveDshSessionIds` 且 `phase === 'active'` 的会话时，调用 `goals/get` 刷新精确 `activation`。
- `remote:goal/activation-changed` 除更新活跃 turn 的 `turn.goalArmed` 外，同步更新已缓存的 `CoworkGoal.activation` 并广播 `goalUpdate` 到渲染进程（不因仅 `activation` 变化触发不必要的 SQLite 写入）。
- Goal 状态栏 UI 按 `status` 与 `activation` 区分状态：
  - `active + armed`：运行中/已激活，主操作为「暂停」（`pause`）。
  - `active + disarmed`：已暂停续行（重启/错误/达输出上限），主操作为「继续」（`resume`）。
  - `paused` / `blocked`：主操作为「继续」（`resume`），若 `roundsStarted >= maxGoalRounds` 时提示需先提高轮次上限（或禁用直接续行并引导编辑上限）。
  - 副操作保留「编辑」「清除」，并可选提供「标记完成」（调用 `goals/complete`）；展示 `roundsStarted / maxGoalRounds`（若 `maxGoalRounds` 存在）。

### FR-3：Goal RPC 与命令通路收口
- `DshTypertClient` 新增 7 个方法，严格匹配 `dsh-goal/lib/typert.host.js` 参数名：
  - `getGoal(agentId)` → `goals/get` (`{ agentId }`)
  - `createGoal(agentId, request)` → `goals/create` (`{ agentId, request }`) → `{ ref }`
  - `editGoal(agentId, ref, request)` → `goals/edit` (`{ agentId, ref, request }`) → `GoalView`
  - `pauseGoal(agentId, ref)` → `goals/pause` (`{ agentId, ref }`) → `GoalView`
  - `resumeGoal(agentId, ref)` → `goals/resume` (`{ agentId, ref }`) → `GoalView`
  - `completeGoal(agentId, ref)` → `goals/complete` (`{ agentId, ref }`) → `GoalView`
  - `clearGoal(agentId, ref)` → `goals/clear` (`{ agentId, ref }`) → `GoalRef`
- 分工与 DSH 官方 `dsh-client-ui-goal` 一致：
  - **结构化 UI 操作**（状态栏按钮、编辑弹窗、无附件的目标提交）：走新增/扩展的结构化 Goal Action IPC → `goals/*` RPC（带 `ref` CAS）。其中对 `phase === 'complete'` 的目标点击“新建/编辑”时，按 `dsh-command-goal` 语义改为调用 `goals/create` 替换，而非对已完成目标 `goals/edit`。
  - **斜杠命令 `/goal ...` 与带附件的创建/编辑**：走 `commands/execute`（`dsh-command-goal` 负责将 `submittedAttachments` 通过 `agent.followup` 注入会话）。
- **语法与乐观更新单一事实源**：
  - 将 `/goal` 命令解析抽到 `src/shared/cowork/goalCommand.ts`，同时服务于主进程适配器与前端 `src/renderer/utils/goalCommand.ts`。
  - 规范语法对齐 DSH：`[<objective>|clear|edit <objective>|pause|resume]`；保留 `start`/`create`/`set`/`status` 作为兼容别名（UI 按钮和菜单不再拼 `/goal start`）。
  - 移除前端乐观更新对 `complete`/`done`/`block`/`blocked` 的伪解析分支；在 `src/renderer/utils/goalCommand.ts` 与 `CoworkPromptInput` 中，带 CAS 的结构化操作采用 single-flight 防重入，以主进程返回的权威 `CoworkGoal` 更新 Redux。
  - 若用户输入 `/goal` 或 `/goal status`，IPC 返回 `message`（`execution.result.text`），桌面端以 Toast 展示（不静默丢弃）。
- **保留 Goal 工具门控**：继续在 `dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs` 保持 `create_goal`/`update_goal`/`get_goal` 的显式门控（仅在已有 goal 或本轮通过 `/goal`/Goal 入口激活时放行），并在 `CoworkSession` 存在 `goal` 时自动随 `bindSessionContext` 放行。*(见第 8 节待确认项)*
- **收口重复代码**：将 `dshRuntimeAdapter.ts` 中 `executeGoalCommand` 与 `runTurn` 的 goal 分支合并到新模块 `src/main/libs/agentEngine/dshGoalController.ts`，统一负责会话绑定、模型同步、旧 SQLite goal 桥接、`followSession` 启动与 `GOAL_STALE_REVISION` 回刷。

### FR-4：Plan Mode 状态、命令与投影对齐
- 将 `CoworkCollaborationMode` 从 `src/renderer/types/cowork.ts` 迁至 `src/shared/cowork/planMode.ts` 并从原路径 re-export；在 `src/shared/cowork/planMode.ts` 新增：
  - `CoworkPlanState`：`{ active: boolean; pending: boolean }`（与 DSH `plan` 投影结构 1:1 对应；约定有效目标态为 `pending ? !active : active`）。
  - `parsePlanSlashCommand(input: string)`：仅当 `/plan` 后为空或空白时返回 `{ kind: 'enter', message: '' }`；仅当 `/plan` 后去除首尾空白精确为 `off`（忽略大小写）时返回 `{ kind: 'exit' }`（避免把 `/plan offline mode` 误判为关闭）；其余返回 `{ kind: 'enter', message }`。
- 新增 `CoworkIpcChannel` 常量（`src/shared/cowork/constants.ts`）：
  - `SetPlanMode`（`cowork:session:setPlanMode`）：`{ sessionId, active }`，调用 `commands/execute('/plan' | '/plan off')`，返回 `{ success, plan, outcomeText?, error? }`。
  - `HydrateSessionModes`（`cowork:session:hydrateModes`）：`{ sessionId }`，非激活读取冷会话 `goal` + `plan`（活会话且 `goal.phase === 'active'` 时顺带 `goals/get`）。
  - `StreamPlan`（`cowork:stream:plan`）：主进程 → 渲染进程广播 `{ sessionId, plan: CoworkPlanState }`。
  - `GoalAction`（`cowork:session:goalAction`）：`{ sessionId, action, ref?, objective?, maxGoalRounds? }`，走 `goals/*` CAS RPC（保留 `GoalCommand` 兼容旧调用方或于 `src/main/ipcHandlers/cowork/modes.ts` 中一并承接）。
- **命令与首轮同步策略（保留 `requestId` 回执）**：
  - 纯 `/plan` 或 `/plan off`（无正文）：
    - 已有 `dshSessionId`：调 `SetPlanMode` IPC（附带附件且为 `/plan off` 时按 DSH 规则拒绝并提示），不创建用户消息、不触发 turn，弹 Toast 提示状态（“已开启计划模式” / “将在下一步进入计划模式” / “已关闭计划模式”）。
    - 空白/首页草稿（尚无 `dshSessionId`）：仅切换 Redux `draftCollaborationModes[draftKey]`。
  - `/plan <message>`（带正文）或首页开启「计划模式」后提交首轮：
    - 先解析出干净正文 `<message>`，在确保 `dshSessionId` 已创建且已绑定上下文/模型后，若当前 DSH 目标态与 `active: true` 不一致，先执行一次 `commands/execute('/plan')`（无附件、不触发 `agent.steer`），**再**走常规 `promptSession` 提交 `<message>` 与附件，从而完整保留 `requestId` / `rpcId` 回执、远控入队记录和附件链路。
    - 运行中输入 `/plan <message>` 时，同样先执行 `commands/execute('/plan')` 排队 `pending: true`，再沿用现有 steer / follow-up 链路发送 `<message>`。
  - 已有会话且 `plan` 投影已为 `{ active: true, pending: false }` 时，后续普通发送无需重复调用 `/plan`。
- **移除 `customSystemPrompt` 中的 `# Plan Mode` 与自动退出正则**：
  - 通用 Plan Mode 不再调用 `buildPlanModeSystemPrompt()`，不再向 `customSystemPrompt` 写入 `# Plan Mode`。
  - `src/main/main.ts` 计算 `turnIsPlan`（传给 `mediaDefaults.turn`）改为读取显式 `collaborationMode === Plan` / DSH 当前 `plan` 投影（`active || pending`）/ `parsePlanSlashCommand(prompt)`（并兼容 `isPptOutlineSystemPrompt` 与历史残留 `containsPlanModePrompt`）；保留 `main.ts:11936` 对老会话 SQLite 中历史 `# Plan Mode` 的一次性清理。
  - 通用 Plan Mode 下移除 `CoworkPromptInput.tsx` 对 `isPlanImplementationApproval()` 的调用。
  - 停止在通用 Plan Mode 提交时清空 `effectiveRuntimeSkillIds`（`coworkStartRequest.ts` 与 `CoworkView.tsx`），因为 `exit_plan_mode` 批准后会直接在**同一轮下一步**开始实施；`plan:policy` 会约束模型在规划阶段仅将技能作为参考而不执行写操作。
- **技能/非默认预设兼容**：
  - 当会话使用 DSH 内置 `standard`/`ptc`/`cordis` preset 时，由于均使用同一个 `plan` 投影和 `/plan` 命令，自动复用上述全部状态与审批能力，不再叠加重复的 `# Plan Mode` `customSystemPrompt`。

### FR-5：`exit_plan_mode` 审批交互与 `ASK_CANCELLED` 修复
- **区分用户取消与系统中止**（`src/main/libs/agentEngine/dshRuntimeAdapter.ts`）：
  - 在 `respondToPermission` 中，当 `pending.kind === 'user-questions'` 且 `result.behavior !== 'allow'` 时，返回 `UserQuestionError` 的 `code: 'ASK_CANCELLED'`（使 `dsh-plan-mode` 执行 `exec.concludeTurn()` 并返回 `{ approved: false }`，不浪费报错轮次）。
  - 在 `onAbort`（`evt.signal.aborted`，如用户点停止按钮或连接断开）时，保持返回 `code: 'ASK_ABORTED'`。
- **扩展问题模型与渲染层**：
  - `src/renderer/components/cowork/interactions/questionDockModel.ts` 的 `DockQuestion` 新增可选字段 `detail?: string` 与 `intent?: { kind: 'plan-review'; approve: string; callId?: string }`，并在 `permissionDockRequest` 中透传（同时把 `question.header` 映射到 `heading`，若 `title` 不存在）。
  - 效仿 `QuestionDockCard` 对 `MediaConfirmationCard` 的分派模式（`QuestionDock.tsx:81-85`），新增 `PlanReviewCard.tsx`：
    - 使用 `ProposedPlanBlock`（复用既有 Markdown 渲染、标题提取与复制能力，支持长方案滚动画布/折叠展开）展示 `question.detail`。
    - 主按钮「批准并执行」：调用 `onRespond` 回传 `{ behavior: 'allow', updatedInput: { answers: [{ id: question.id, selected: [intent.approve] }] } }`（**严格省略 `custom`**，避免触发 `dsh-plan-mode` 的 `item.custom !== undefined` 拒绝分支）。
    - 次操作「修改意见」输入框 + 提交：回传 `{ behavior: 'allow', updatedInput: { answers: [{ id: question.id, selected: [keepPlanningLabel], ...(feedback ? { custom: feedback } : {}) }] } }`。
    - 取消按钮「稍后回复」：回传 `{ behavior: 'deny', message: 'User dismissed plan review.' }`，触发 `ASK_CANCELLED`。
    - 禁用普通 `StandardQuestionDockCard` 的“跳过（Skip）”与“单选 180ms 自动提交”，防止误点直接批准整个方案。
  - `CoworkQuestionWizard.tsx`（若因回退打开全局弹窗）同步支持透传并渲染 `detail`（Markdown）与 `intent.kind === 'plan-review'`。
- **已提交计划的持久化展示**：
  - `dshRuntimeAdapter.ts` 在收到 `tool/call`（`name === 'exit_plan_mode'`）时照常写入工具消息（`toolInput.plan`）；在对话流渲染层（`AssistantTurnBlock` / `ToolCallGroup` / `AssistantMessageItem`）将 `exit_plan_mode` 识别为独立计划卡片（复用 `ProposedPlanBlock`），显示其状态徽章（待审批 / 已批准 / 已要求修订 / 已取消，由对应 `tool/result` 推导），避免审批完成后计划正文折叠进普通工具行。
  - `src/renderer/components/cowork/messageDisplayUtils.ts` 中的 `isPlanToolName`（用于 `todo_write` / `update_plan` 活动清单）**不要**吞掉 `exit_plan_mode`。
  - 保留 `<proposed_plan>` 解析器（`proposedPlanParser.ts`）与 `ProposedPlanBlock` 对历史消息的只读渲染、搜索与侧栏预览剥离。

### FR-6：PPT 大纲衔接与 `userQuestionsDisabled` / 远控防护
- **PPT 大纲衔接（推荐方案）**：保留 `src/shared/pptCreation/outline.ts` 的 PPT 领域约束，但一期与通用 Plan Mode **解耦为独立提示词分支**（不破坏刚落地的 PPT 创作流程与 `<proposed_plan>` 逐页大纲契约）；当 `pptOutline === true` 且未显式调用 DSH `/plan` 时，仍走 `PPT_OUTLINE_PROMPT_MARKER` 与 `ProposedPlanBlock` 确认流，或在二期再统一迁移到 `exit_plan_mode`。*(若确认希望一期直接统一，见第 8 节待确认项)*
- **远控与无交互渠道防护**：
  - `dsh-bundles/lobsterai-host/plugins/remote-tool-scope.mjs` 的 `localOnly` 新增 `'exit_plan_mode'`。
  - `dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs` 在 `bound?.userQuestionsDisabled === true` 时，将 `'exit_plan_mode'` 同时加入 `denyList` 并在 `before-execute` 中拦截（因为 `dsh-plan-mode` 直接调用 `ctx.get('userQuestions')` 而不经 `ask_user_question` 工具）。
  - `dshRuntimeAdapter.ts` 的远控准入检查（当前 `L3845`）同步拦截 `isPlanCommandPrompt(prompt)`，返回与 `/goal` 一致的“需桌面端处理”提示。

---

## 4. 实现方案

### 4.1 整体架构与数据流

```mermaid
flowchart LR
  subgraph Renderer["Renderer (React + Redux)"]
    UI["CoworkPromptInput / GoalBar / PlanChip"]
    Dock["QuestionDock -> PlanReviewCard"]
    Svc["coworkService"]
    Slice["coworkSlice (session.goal, planStates)"]
    UI --> Svc
    Dock --> Svc
    Slice --> UI
  end

  subgraph Main["Main Process (Electron)"]
    IPC["ipcHandlers/cowork/modes.ts"]
    GoalCtrl["dshGoalController.ts"]
    PlanCtrl["dshPlanMode.ts"]
    Adapter["dshRuntimeAdapter.ts"]
    Client["DshTypertClient"]
    IPC --> Adapter
    Adapter --> GoalCtrl --> Client
    Adapter --> PlanCtrl --> Client
  end

  subgraph DSH["DSH 0.3.0-rc.3 Host + preset-lobsterai"]
    GoalSvc["dsh-goal (goals/* RPC + goal proj)"]
    GoalCmd["dsh-command-goal (/goal)"]
    GoalDrv["dsh-goal-round-driver"]
    PlanSvc["dsh-plan-mode (/plan + plan proj + exit_plan_mode)"]
    CtrlStream["session/control + goal/activation-changed"]
    Client <-->|"goals/* (CAS)"| GoalSvc
    Client <-->|"commands/execute"| GoalCmd
    Client <-->|"commands/execute"| PlanSvc
    Client <-->|"user-questions/request"| PlanSvc
    CtrlStream --> Client
    GoalSvc --> GoalDrv
  end

  Svc <--> IPC
  Adapter -->|"StreamGoal / StreamPlan"| Svc
  Svc --> Slice
```

### 4.2 DSH Host Bundle 配置

在 `dsh-bundles/lobsterai-host/cordis.patch.yml` 的 `preset-lobsterai.config.plugins` 中（紧随 `tool-goal` 后）插入：

```yaml
- id: planning
  name: cordis:group
  group: true
  isolate:
    planMode: true
  config:
    - id: plan-mode
      name: '@deepseek-ai/dsh-plan-mode'
      config:
        section: |
          You are in plan mode. Stay in plan mode until the user approves your plan through exit_plan_mode or switches the session mode. Imperative language to implement changes means plan the implementation, not execute it. A user's conversational agreement — including an answer confirming something you asked — approves nothing and does not end plan mode; fold the confirmed decision into the plan and submit it through exit_plan_mode.

          Explore first. Use non-mutating reads, searches, static analysis, and checks to ground the plan in the actual repository. Do not edit or write files, change configuration, run formatters or code generation that rewrites tracked files, commit, or otherwise carry out the plan. Prefer existing functions and patterns over new machinery.

          The tool catalog stays the same across modes for request-cache stability. These plan-mode rules override any later tool description or guidance that suggests using mutation tools; those tools remain listed to keep the tool catalog unchanged. Do not use todo_write to track this planning phase: it tracks implementation after an approved plan, while the plan itself belongs in exit_plan_mode.

          Resolve discoverable facts by inspection. Use ask_user_question only for user-owned choices or material ambiguity that inspection cannot answer. Do not ask the user where code lives or how current behavior works when you can find out.

          Write the plan in the same language as the user's request. Make it decision-complete: state the goal and success criteria; group implementation changes by subsystem; identify public API, schema, and data-flow changes; cover edge cases, failure modes, tests, acceptance criteria, and explicit assumptions (include layout, visual direction, responsiveness, and interactive states when UI changes are involved).

          When ready, call exit_plan_mode with the complete plan markdown, starting with a # title. Make exit_plan_mode the only and final tool call in that assistant response: it presents the plan for approval, and implementation begins only in a later step after approval. Do not paste the final plan as a plain reply or wrap it in <proposed_plan>, and do not ask "should I proceed?" through prose or ask_user_question. If review rejects it, incorporate the feedback and present again. If the review channel is unavailable or aborted, stay in plan mode and ask the user to switch modes manually; do not proceed with implementation.
```

> 注：以上英文基线与 DSH `dsh-base/cordis.patch.yml:360-371` 保持同构，仅补充「使用与用户相同的语言输出」「涉及 UI 时补充布局/视觉/响应式/交互状态」「不要包裹在 `<proposed_plan>` 中」，确保模型（含非中文/双语模型）稳定遵循 `exit_plan_mode` 协议。

### 4.3 `exit_plan_mode` 交互时序

```mermaid
sequenceDiagram
  participant M as Model (in Plan Mode)
  participant P as dsh-plan-mode
  participant A as dshRuntimeAdapter
  participant D as PlanReviewCard (UI)

  M->>P: tool/call exit_plan_mode({ plan: "# ..." })
  P-->>A: waterfall user-questions/request (id=plan-review, detail=plan, intent=plan-review)
  A-->>D: permissionRequest (localOnly=true)
  alt 批准并执行
    D->>A: allow + answers:[{ id:"plan-review", selected:["Approve"] }]
    A->>P: result { answers }
    P->>P: pendingIntents.set({ active:false, narrate:false })
    P-->>M: { approved: true }
    Note over P,M: 下一个 accepted agent/pre-step 写入 plan/mode { active:false }
    P-->>A: session/control projection plan={ active:false, pending:false }
  else 提出修改意见
    D->>A: allow + answers:[{ id:"plan-review", selected:["Keep planning"], custom }]
    A->>P: result { answers }
    P-->>M: PlanModeError(PLAN_REVISION_REQUESTED, feedback)
  else 用户点取消/稍后回复
    D->>A: deny
    A->>P: rejected UserQuestionError(ASK_CANCELLED)
    P->>P: exec.concludeTurn()
    P-->>M: { approved: false } (turn ends, plan stays active)
  end
```

### 4.4 大文件拆出计划（遵循 `AGENTS.md`）

为避免继续向 `src/main/libs/agentEngine/dshRuntimeAdapter.ts`（~6400 行）和 `src/main/main.ts`（~18000 行）堆叠逻辑，按如下边界拆出：

| 新模块 | 承担职责 | 移入的函数/类型 | 保持不变的行为 |
| --- | --- | --- | --- |
| `src/shared/cowork/goalCommand.ts` | `/goal` 命令解析、别名归一化与动作分类 | `GoalCommandKind`、`parseGoalCommand`、`translateGoalCommandToDsh`（原 `dshRuntimeAdapter.ts` 内 `DshGoalCommandKind`、`translateLobsterGoalCommandToDsh`） | 兼容 `start`/`create`/`set`/`status`；保留裸 `/goal <obj>` |
| `src/main/libs/agentEngine/dshGoalController.ts` | Goal 命令/RPC 执行、投影映射、CAS 冲突回刷、旧 SQLite goal 桥接 | `executeGoalAction`、`executeGoalCommand`、`extractGoalFromDshPayload`、`extractGoalFromProjections`、`mapDshGoalPhaseToStatus`、`DshGoalOperation` | 账号与远控 `checkAccess` 校验顺序、`withLocalGoalCommand` 作用域、多轮 `followSession` 生命周期、旧会话 `resume`/`pause` 桥接 |
| `src/main/libs/agentEngine/dshPlanMode.ts` | `plan` 投影解析、`/plan` / `/plan off` 调度、首轮进入 Plan Mode 辅助 | `extractPlanFromProjections`、`parseDshPlanProjection`、`setSessionPlanMode`、`syncPlanModeBeforePrompt` | 不激活冷会话读取；错误码与账号校验一致 |
| `src/main/ipcHandlers/cowork/modes.ts` | 注册 Goal/Plan IPC 处理器（注入 `deps`，不反向 import `main.ts`） | `registerCoworkModeHandlers(deps)`，覆盖 `GoalCommand`（从 `main.ts:12451-12508` 迁出）、`GoalAction`、`SetPlanMode`、`HydrateSessionModes` | `CoworkIpcChannel.GoalCommand` 请求/响应结构向后兼容（仅新增可选 `message` 字段） |
| `src/renderer/components/cowork/interactions/PlanReviewCard.tsx` | `exit_plan_mode` 专属审批卡 | `PlanReviewCard`（复用 `ProposedPlanBlock`） | 普通 `AskUserQuestion` 与 `MediaConfirmationCard` 流程完全不变 |

`dshRuntimeAdapter.ts` 仅保留：
- 委派 `runGoalCommand` / `runGoalAction` / `setPlanMode` / `hydrateSessionModes` 给对应 controller；
- `applyProjectionControlFrame` 转发 `goal` / `plan` 投影并维护 `liveDshSessionIds`；
- `remote:goal/activation-changed` 同步 `CoworkGoal.activation` 并 `emit('goalUpdate')`；
- `respondToPermission` 区分 `ASK_CANCELLED` 与 `ASK_ABORTED`；
- `runTurn` 在远控检查中新增 `isPlanCommandPrompt`，并在提交 `promptSession` 前调用 `syncPlanModeBeforePrompt`。

### 4.5 投影与 `activation` 同步细则

- **冷/活会话区分**：
  - `DshSessionControlFrameType.Baseline` 给出 `ctx.sessions.list()` 中所有活会话；将其 key 记入 `liveDshSessionIds`。收到某会话的 `Projection` 增量帧时也将该 `sessionId` 加入 `liveDshSessionIds`；WebSocket 断开时清空 `liveDshSessionIds`（并将缓存中已加载的 `active` goal 视为 `disarmed`？**注意**：WebSocket 短暂重连不代表 DSH 进程重启，因此断连时不主动篡改 UI，待重连后新 `baseline` 到来时，对 `phase === 'active'` 的活会话调 `goals/get` 刷新精确 `activation`；若活会话已不在新 `baseline` 中且 DSH 曾重启，则标记 `disarmed`）。
  - 注意：`Typert` 对 `goals/*` 的 `agentId` 参数解析会调用 `ApiSessionAgentController.resolveAgent(sessionId)`（自动恢复冷会话）。因此**只读水合**（`HydrateSessionModes`）必须先查 `liveDshSessionIds`：不在集合中时只调 `session/projections` 而不调 `goals/get`，避免点击侧栏历史会话时批量唤醒冷 agent。
- **`goals/create` 返回值处理**：
  - DSH `goals/create` 返回 `{ ref: { id, revision } }`（非完整 `GoalView`），调用成功后顺带 read `goals/get(agentId)`（此时 agent 必已存活）构造完整 `CoworkGoal` 返回并更新 Redux/SQLite。
- **`plan` 投影与 `draftCollaborationModes` 合并**：
  - Redux `coworkSlice` 新增 `sessionPlanStates: Record<string, CoworkPlanState>`（key 为 `coworkSessionId`）。
  - 对于已存在真实会话且 `sessionPlanStates[sessionId]` 已水合的，UI 芯片与按钮读取 `sessionPlanStates[sessionId]`；对于尚未创建/未绑定 `dshSessionId` 的草稿会话（如 `__home__`、`temp-*`），读取 `draftCollaborationModes[draftKey]`。
  - 芯片展示态：
    - `active: false, pending: false`：不显示。
    - `active: false, pending: true`：显示「计划模式（即将生效）」。
    - `active: true, pending: false`：显示「计划模式」。
    - `active: true, pending: true`：显示「计划模式（即将退出）」。

### 4.6 实施步骤（建议分两阶段提交/验收）

1. **Phase 1 — `/goal` 对齐与收口**
   - 扩展 `CoworkGoal`、新增 `src/shared/cowork/goalCommand.ts`、清理 `src/renderer/utils/goalCommand.ts` 的 `complete/done/block` 伪乐观分支。
   - 在 `DshTypertClient` 新增 `goals/*` 7 个方法及类型定义。
   - 拆出 `dshGoalController.ts` 与 `ipcHandlers/cowork/modes.ts`，合并 `executeGoalCommand` 与 `runTurn` 的 goal 分支。
   - 在 `dshRuntimeAdapter.ts` 接入 `session/control` 的 `goal` 投影、`liveDshSessionIds`、`remote:goal/activation-changed` 广播与 `HydrateSessionModes`。
   - 更新 `CoworkPromptInput.tsx`（Goal 状态栏支持 `disarmed` 态、轮次展示、CAS `GoalAction`、`/goal` 状态 Toast、移除 `/goal start` 拼接）与 `i18n.ts`（`zh`/`en`）。
2. **Phase 2 — `/plan` 原生接入与 `exit_plan_mode` 审批**
   - 在 `cordis.patch.yml` 挂载 `planning` / `plan-mode`，更新 `scripts/dsh-upgrade-check.cjs`。
   - 更新 `remote-tool-scope.mjs` 与 `tool-disclosure.mjs` 屏蔽远控/无交互会话的 `exit_plan_mode`。
   - 迁出 `CoworkCollaborationMode` 至 `src/shared/cowork/planMode.ts`，新增 `CoworkPlanState` 与 `parsePlanSlashCommand`。
   - 拆出 `dshPlanMode.ts`，接入 `SetPlanMode` / `StreamPlan` IPC、首轮 `syncPlanModeBeforePrompt`、`main.ts` 的 `turnIsPlan` 替换与远控 `/plan` 拦截。
   - 修复 `dshRuntimeAdapter.ts` 的 `ASK_CANCELLED` vs `ASK_ABORTED`。
   - 扩展 `questionDockModel.ts` / `QuestionDock.tsx` / `CoworkQuestionWizard.tsx`，新增 `PlanReviewCard.tsx`，在对话流中为 `exit_plan_mode` 渲染 `ProposedPlanBlock` 状态卡。
   - 在 `CoworkPromptInput.tsx` 支持 `/plan`、`/plan <msg>`、`/plan off`，接入 `sessionPlanStates`（含 `pending` 态），移除通用 Plan Mode 的 `buildPlanModeSystemPrompt()` 与 `isPlanImplementationApproval()` 调用；停止在通用 Plan Mode 清空 `runtimeSkillIds`。
   - 为 `i18n.ts` 补齐全部中英文文案，补齐单元测试与 `dsh:e2e` 覆盖。

---

## 5. 边界情况

| 场景 | 处理方式 |
| --- | --- |
| 应用重启后 `goal.phase === 'active'` | 冷会话不调 `goals/get`，`activation` 置为 `'disarmed'`；UI 显示“继续”而非“暂停”，点击后调 `goals/resume` 重新激活 |
| `goal.roundsStarted >= goal.maxGoalRounds` 时点击继续 | DSH `goals/resume` 返回 `GOAL_INVALID_TRANSITION`；UI 禁用直接继续或弹出提示，引导用户先在编辑弹窗调高轮次上限 |
| Goal 并发编辑/暂停/清除导致 `GOAL_STALE_REVISION` 或 `GOAL_NOT_FOUND` | 捕获后回刷 `goals/get` 并推送 `goalUpdate`，提示用户“目标状态已更新，请重试”，不静默覆盖 |
| Goal 为 `complete` 时通过 UI 新建或编辑目标 | 调用 `goals/create`（与 `dsh-command-goal` 一致），不向已完成目标发 `goals/edit` |
| 创建/编辑 Goal 时附带图片或文件 | 走 `commands/execute`（`/goal <obj>` 或 `/goal edit <obj>`），因为 `goals/create` RPC 不接受附件 |
| 历史 OpenClaw 会话只有 SQLite `goal_json`、DSH 无 goal 事件 | 保留 `dshGoalController.ts` 一次性桥接：`resume`/`edit` → `goals/create`，`pause` → 本地标记 paused，`clear` → 清空 |
| 用户输入 `/plan offline mode` 或 `/plan off the record` | 仅精确匹配 `off`（trim 后）视为退出；上述输入按进入 Plan Mode + 正文处理，与 `dsh-plan-mode` 源码一致 |
| 用户附带图片/文件输入 `/plan off` | 拒绝提交并提示“关闭计划模式不能携带附件”，与 `dsh-plan-mode` 一致 |
| 运行中连续点击「计划模式」开 → 关 | DSH `set(agent, true)` 返回 `queued`，`set(agent, false)` 返回 `cancelled`；`plan` 投影回到 `{ active: false, pending: false }` |
| `exit_plan_mode` 审批期间用户直接点全局「停止」 | `evt.signal.aborted` 触发 `ASK_ABORTED`，终止本轮，Plan Mode 保持开启 |
| `exit_plan_mode` 审批期间用户在卡片点击「批准」但草稿框残留文本 | 批准分支强制省略 `custom` 字段（不传 `""`），避免误触发 `PLAN_REVISION_REQUESTED` |
| `exit_plan_mode` 审批期间用户切到其他会话再切回 | `pendingInteractions` 与 `QuestionDock` 按 `sessionId` 保留挂起请求，切回后仍可继续审批（与现有 `QuestionDock` 一致） |
| `exit_plan_mode` 审批通过但模型在下一步执行前被中断 | `plan/mode { active: false }` 尚未在 `pre-step` 写入，DSH 与 UI 保持 `{ active: true, pending: false }`，与底层真实日志一致 |
| 同时处于 Goal 与 Plan Mode | DSH 两者独立正交；UI 芯片区允许分别显示（或在切换时沿用现有互斥提示：当前点击 Goal 输入框时若不强制关闭 Plan，则由用户主动 `/plan off`） |
| IM / 定时任务会话（`userQuestionsDisabled = true`） | `tool-disclosure.mjs` 隐藏并拒绝 `exit_plan_mode`；IM 不解析 `/plan`，避免进入无法审批退出的 Plan Mode |
| 手机远控会话 | 拒绝 `/goal` 与 `/plan` 命令；`remote-tool-scope.mjs` 禁用 `create_goal`/`get_goal`/`update_goal`/`exit_plan_mode`；`dshRemoteInteractions.ts` 保持对 `q.intent` 返回 `null`（仅桌面端可见） |
| 使用 DSH 内置 `standard`/`ptc`/`cordis` preset | 共享相同 `plan`/`goal` 投影与 `exit_plan_mode`，不额外注入 `# Plan Mode` |
| 历史会话含 `<proposed_plan>` 标签或 SQLite `systemPrompt` 残留 `# Plan Mode` | 消息继续通过 `proposedPlanParser` + `ProposedPlanBlock` 只读渲染；`main.ts` 继续在下次 `continueSession` 时清理历史 `# Plan Mode` |
| `dsh-plan-mode` 注入的 `user/message`（`source.kind === 'plan-mode'`） | `dshExternalEventTranslator.ts:296` 与 `dshRuntimeAdapter.ts` 仅展示 `source.kind === 'user'`，不会泄漏为可见聊天气泡 |
| PPT 大纲模式（`shouldUsePptOutlinePrompt`） | 一期保持独立于 DSH `plan-mode`，继续使用 `PPT_OUTLINE_PROMPT_MARKER` 与 `<proposed_plan>` 确认流，避免影响 PPT 创作链路 |

---

## 6. 涉及文件

### DSH Bundle 与脚本
- `dsh-bundles/lobsterai-host/cordis.patch.yml`：在 `preset-lobsterai` 挂载 `planning`（`@deepseek-ai/dsh-plan-mode`）。
- `dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs`：在 `userQuestionsDisabled` 时拦截 `exit_plan_mode`（保留 `create_goal`/`update_goal`/`get_goal` 门控）。
- `dsh-bundles/lobsterai-host/plugins/remote-tool-scope.mjs`：`localOnly` 新增 `'exit_plan_mode'`。
- `scripts/dsh-upgrade-check.cjs`：校验 `preset-lobsterai` 已启用 `command-goal`、`tool-goal` 与 `plan-mode`。

### 跨进程共享 (`src/shared/`)
- `src/shared/cowork/constants.ts`：新增 `GoalAction`、`SetPlanMode`、`HydrateSessionModes`、`StreamPlan` 常量。
- `src/shared/cowork/goal.ts`：扩展 `CoworkGoal`（`revision`、`maxGoalRounds`、`blockedCode`、`activation`、`CoworkGoalActivation`）。
- `src/shared/cowork/goalCommand.ts`（新增 + `.test.ts`）：共享 `/goal` 解析与向 DSH 翻译逻辑。
- `src/shared/cowork/planMode.ts`（+ 更新 `.test.ts`）：迁入 `CoworkCollaborationMode`，新增 `CoworkPlanState`、`parsePlanSlashCommand`、`isPlanCommandPrompt`。

### 主进程 (`src/main/`)
- `src/main/libs/dsh/dshTypertClient.ts`（+ 更新 `.test.ts`）：新增 `goals/*` 7 个 RPC 方法与类型。
- `src/main/libs/agentEngine/dshGoalController.ts`（新增 + `.test.ts`）：Goal 控制器与投影提取/CAS 回刷。
- `src/main/libs/agentEngine/dshPlanMode.ts`（新增 + `.test.ts`）：Plan Mode 控制器与投影提取。
- `src/main/libs/agentEngine/dshRuntimeAdapter.ts`（+ 更新 `.test.ts`）：移除内联 Goal 重复逻辑并委派给上述两模块；接入 `session/control` 的 `goal`/`plan` 投影与 `liveDshSessionIds`；广播 `activation-changed`；区分 `ASK_CANCELLED` 与 `ASK_ABORTED`；远控拦截 `/plan`；首轮前 `syncPlanModeBeforePrompt`。
- `src/main/libs/agentEngine/types.ts`、`src/main/libs/agentEngine/coworkEngineRouter.ts`：新增 `planUpdate` 事件与 `runGoalAction` / `setPlanMode` / `hydrateSessionModes` 接口。
- `src/main/ipcHandlers/cowork/modes.ts`（新增 + `.test.ts`）：注册 Goal/Plan IPC 处理器（迁出 `main.ts` 原 `GoalCommand` 处理器）。
- `src/main/main.ts`：注册 `registerCoworkModeHandlers`，转发 `planUpdate` 流事件，更新 `turnIsPlan` 计算来源。
- `src/main/preload.ts`：通过 `contextBridge` 暴露新 IPC 方法与 `onStreamPlan` 订阅。

### 渲染进程 (`src/renderer/`)
- `src/renderer/types/electron.d.ts`、`src/renderer/types/cowork.ts`：更新 IPC 类型并 re-export `CoworkCollaborationMode`、`CoworkPlanState`。
- `src/renderer/store/slices/coworkSlice.ts`（+ 更新 `.test.ts`）：新增 `sessionPlanStates` 及 `updateSessionPlanState`。
- `src/renderer/services/cowork.ts`：新增 `runGoalAction`、`setPlanMode`、`hydrateSessionModes`，监听 `onStreamPlan`，`runGoalCommand` 返回 `message` 时弹 Toast，打开/切换会话时触发水合。
- `src/renderer/utils/goalCommand.ts`（+ 更新 `.test.ts`）：复用 `src/shared/cowork/goalCommand.ts`，移除 `complete`/`done`/`block`/`blocked` 伪乐观分支。
- `src/renderer/components/cowork/interactions/questionDockModel.ts`（+ 更新 `.test.ts`）：透传 `detail`、`intent`、`header`。
- `src/renderer/components/cowork/interactions/PlanReviewCard.tsx`（新增）：`exit_plan_mode` 专属审批卡（复用 `ProposedPlanBlock`）。
- `src/renderer/components/cowork/interactions/QuestionDock.tsx`、`src/renderer/components/cowork/CoworkQuestionWizard.tsx`：分派 `PlanReviewCard` 并支持 `detail` / `plan-review`。
- `src/renderer/components/cowork/CoworkPromptInput.tsx`、`CoworkView.tsx`、`CoworkSessionDetail.tsx`、`coworkStartRequest.ts`、`skillSystemPrompt.ts`：支持 `/plan`、`/plan <msg>`、`/plan off`；接入 `sessionPlanStates`（含 `pending`）与 `GoalAction`；更新 Goal 状态栏支持 `disarmed` 与轮次；移除通用 Plan Mode 的 `# Plan Mode` 注入、自动退出正则及 `runtimeSkillIds` 清空。
- `src/renderer/components/cowork/AssistantTurnBlock.tsx` / `ToolCallGroup.tsx` / `AssistantMessageItem.tsx`：将 `exit_plan_mode` 工具调用以 `ProposedPlanBlock` 状态卡呈现。
- `src/renderer/services/i18n.ts`：在 `zh` 与 `en` 区块同步新增文案键（Plan 状态/提示、PlanReviewCard 按钮、Goal 待恢复与 CAS 冲突提示）。

---

## 7. 验收标准

### 自动化验证
1. **类型检查**：`npx tsc` 与 `npm run compile:electron` 均零错误。
2. **ESLint**：对所有改动文件执行 `npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored <files>` 零错误零警告。
3. **单元测试（Vitest）**：
   - `goalCommand.test.ts`：覆盖 DSH 原生语法、兼容别名、`complete/done/block` 不再被误乐观更新、空目标校验。
   - `planMode.test.ts`：覆盖 `parsePlanSlashCommand`（`/plan`、`/plan off`、`/plan OFF`、`/plan offline mode`、`/plan 多行文本`）。
   - `dshTypertClient.test.ts`：覆盖 7 个 `goals/*` RPC 的路径与精确参数键（`agentId`/`ref`/`request`）。
   - `dshGoalController.test.ts` / `dshPlanMode.test.ts` / `dshRuntimeAdapter.test.ts`：覆盖 CAS 冲突回刷、冷会话不调用 `goals/get`、`activation-changed` 广播、`session/control` 的 `goal`/`plan` 增量更新、首轮 `/plan` → `promptSession` 顺序、`ASK_CANCELLED` vs `ASK_ABORTED`、远控拦截 `/plan`、旧 SQLite goal 桥接。
   - `questionDockModel.test.ts`：覆盖 `detail` 与 `intent.kind === 'plan-review'` 透传、批准时不含 `custom`。
   - `modes.test.ts`（`ipcHandlers/cowork/`）：覆盖账号/远控/删除态校验。
4. **DSH 集成校验**：
   - `npm run dsh:upgrade-check` 通过（含 `preset-lobsterai` 挂载 `plan-mode`、`command-goal`、`tool-goal` 且隐私禁用项不变）。
   - `npm run dsh:e2e`（或针对 `dshToolDisclosureE2e.test.ts` 与新增真实 DSH Goal/Plan 集成测试）验证 `exit_plan_mode` 在 `userQuestionsDisabled` 与远控场景被拦截。

### 手工验证（`npm run electron:dev:dsh`）
1. **Goal 全链路**：首页创建目标（含附件）→ 观察多轮自动续行与 `roundsStarted / maxGoalRounds` → 编辑目标 → 暂停 → 重启应用确认状态栏显示“继续”而非“暂停” → 点击继续恢复 → `/goal` 弹出状态提示 → 清除。
2. **Plan 全链路**：已有空闲会话 `/plan` 开启 → 重启应用确认仍为 Plan Mode → Fork 会话确认子会话继承 Plan Mode → 提问触发 `exit_plan_mode` → 分别验证「提出修改意见」「取消（确认不重跑报错）」「批准并执行（确认同轮继续实施且芯片自动消失）」→ 对话流保留可读计划卡片。
3. **运行中切换与口头同意**：运行中点击芯片或输入 `/plan off` 确认显示“即将退出”并在下一步生效；Plan Mode 下发送“好的，按这个开始实现吧”确认不会自动退出。
4. **历史与 PPT 兼容**：打开含 `<proposed_plan>` 的老会话确认渲染正常；PPT 创作开启“先确认大纲”确认流程不受影响。
5. **切换内置 preset**：新建使用 DSH `standard` preset 的会话，验证 `/plan` 与 `exit_plan_mode` 正常协作且无重复 prompt。

---

## 8. 待确认决策（已按推荐项写入正文）

1. **Goal 工具是否继续默认隐藏（`tool-disclosure.mjs`）**
   - **推荐（当前写入）**：继续默认隐藏，仅在已有 goal 或本轮通过 `/goal` / Goal 入口触发时放行 `create_goal`/`update_goal`/`get_goal`，避免普通对话被模型误转成多轮自动续行并节省 token。
   - **备选**：移除该门控，完全对齐 DSH 允许模型根据对话自主调用 `create_goal`。
2. **PPT 大纲是否一期就迁到 `exit_plan_mode`**
   - **推荐（当前写入）**：一期保持 PPT 大纲与通用 Plan Mode 解耦，保留 `PPT_OUTLINE_PROMPT_MARKER` 与 `<proposed_plan>`，二期再评估统一，降低对 PPT 创作链路的回归风险。
   - **备选**：一期直接将 `buildPptOutlineSystemPrompt()`、`pptCreationPrompt.ts`、`pptHomeDraft.ts` 改为走 DSH `plan-mode` + `exit_plan_mode`。
3. **Goal 状态栏是否新增「标记完成」按钮**
   - **推荐（当前写入）**：主进程 `DshTypertClient` 与 `GoalAction` 一并接好 `goals/complete`，UI 一期先保持现有「编辑 / 暂停恢复 / 清除」三个按钮（避免栏位变拥挤），如需手动完结可在状态栏直接加按钮。
