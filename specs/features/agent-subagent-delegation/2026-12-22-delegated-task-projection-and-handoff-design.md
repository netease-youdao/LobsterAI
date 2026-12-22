# 多 Agent 协作双向投影、按需接管与记忆闭环设计文档

> 迭代自 `2026-11-21-dsh-multi-agent-delegation-design.md`。解决跨 Agent 专家委派后「目标 Agent 左侧栏长期空壳、按专家维度无法反向溯源、无法直接接管继续对话、新对话中缺乏协作记忆」四大体验断层。

## 1. 概述

### 1.1 问题/背景

当前基于 DSH 的多 Agent 专家委派（`subagent` 传入 `agent_id` / 兼容旧版 `delegate_agent`）已经实现了运行时身份、人设、记忆、技能与工作目录隔离，并统一在发起方父会话的右侧「子任务面板」（`SubagentPanelContent.tsx`）展示执行轨迹。

但在真实高频使用中（例如用户在「翻译 Agent」中调用「博客发布 Agent」发布多篇文章），出现明显的**心智模型断裂（Mental Model Break）**：

1. **目标 Agent 呈“空壳/失忆”假象**：左侧「我的 Agent」树建立了极强的「数字同事 / 专家工位」隐喻——定时任务（🕒）、IM 消息（平台图标）、外部 DSH 会话（🧩）均会在对应 Agent 下留痕，唯独跨专家委派在目标 Agent 下完全不可见，展开「博客发布 Agent」始终显示 `暂无任务`。
2. **按专家维度反向溯源断裂**：事后想查找「博客发布 Agent 上次发布的文章链接或构建报错」时，用户自然会点开「博客发布 Agent」，而不是回忆当时是由主 Agent 还是翻译 Agent 发起的。
3. **缺少从目标专家直接接管的入口**：想顺手对刚发布的博客做微调（如「把刚才那篇封面换一下」）时，只能绕回父会话，无法直接从目标 Agent 侧无缝衔接上下文继续对话。
4. **跨会话记忆断层**：目标专家虽然拥有独立的 `<userData>/workspaces/<agentId>/memory/YYYY-MM-DD.md` 每日笔记与 SQLite FTS5 全文检索索引，但目前没有任何自动记录机制；次日直接向「博客发布 Agent」新开对话询问「昨天发了哪几篇博客」时，专家毫无印象。

#### 为什么不能直接退回“默认物化独立会话”？

本质矛盾在于：**多 Agent 协作是一张有向图（`翻译 Agent → 博客发布 Agent`），而左侧栏是一棵严格的单亲树（`Agent → 会话`）**。结合业内代表产品（OpenClaw、GrokBot、Orca、Meta Muse）与本仓库旧版 OpenClaw 实践的得失评估如下：

| 方案路线 | 核心做法 | 评估结论 |
|---|---|---|
| **仅保留在父会话右侧面板（现状）** | 目标 Agent 侧边栏无记录 | **体验不足**：目标 Agent 空壳、无法按专家反向查记录与接管。 |
| **默认物化为独立 `cowork_sessions`（旧 OpenClaw 模式）** | 每次委派都在目标 Agent 下建一条可编辑会话 | **不采用**：父会话可通过 `send_message` 持续追问同一 DSH 子会话，若用户同时在目标会话发言会产生双写与状态冲突；高频委派也会严重污染直聊列表。 |
| **引入多 Bot 全员群聊（GrokBot 群聊模式）** | 每次协作拉多 Bot 进同一群会话 | **不采用**：所有成员读取全群消息会导致 Token 爆炸（业内已有明显限流/成本反例），且偏离 LobsterAI 的专家工位心智。 |
| **单源事实 + 双向视图投影 + 回复时自动 Fork + 每日记忆留痕（本方案）** | 底层维持 DSH 单一真源（`subagent_runs` 隶属父树）；目标 Agent 左侧栏展示轻量只读协作引用；点击全宽溯源，用户开口追问时再按需 Fork（Lazy Fork）转正为独立会话；完成时顺手写入一行每日记忆供 FTS5 按需召回 | **采用**：同时满足「不空壳、可溯源、零双写、可接管、记得住、零常驻 Token 膨胀」，且与现有 `subagent_runs`、`listSubagentRunsByAgent`、DSH `session/fork` 及 `LobsterMemoryService` 底座高度契合。 |

### 1.2 目标

按「先消除核心痛点、再打通闭环、最后升级发起体验」的节奏，分三阶段收敛在一套统一架构内：

1. **P0 — 单源双向投影与全宽只读溯源**：
   - 在目标 Agent 左侧栏时间流中以轻量引用行展示**跨 Agent 专家委派记录**（严格过滤掉同人设内部 `subagent` / `subagent_fork`）。
   - 沿用现有 `AgentTaskRow` 来源微标、`AgentTaskHoverCard` 来源胶囊、`SidebarTaskFilterButton` 开关（新增「显示协作委派」，默认开启）的既有视觉与交互语法。
   - 委派执行中时，目标 Agent（含折叠态）同步呈现运行中动效；**委派完成后不触发目标 Agent 的绿色未读点（`CompletedUnread`）**，避免结果已回传父会话后的双重通知焦虑。
   - 点击目标 Agent 下的协作记录时，**空间锚定停留在目标 Agent 下不瞬移**，主画布以全宽只读模式展示完整执行轨迹，顶部提供来源面包屑与「前往来源对话 ↗」跳转（直达父会话并定位该子任务）。
2. **P1 — 按需接管（Lazy Fork）与每日记忆自动留痕**：
   - 在全宽委派详情视图顶部提供「转为独立对话」按钮、底部提供软输入区（`向「<专家名>」继续提问，发送后将自动转为独立对话`）：仅查看时零冗余写入、零双写冲突；用户发出追问或显式点击转正时，基于 DSH 原生 `session/fork`（对齐 `DshSideChatManager.promoteSideChat` 机制）一键 Fork 为真正属于目标 Agent 的独立 `cowork_sessions`，无缝携带完整前序上下文继续对话，且不影响原父会话。
   - 跨 Agent 委派成功完成且开启记忆功能时，主进程自动向目标 Agent 专属每日笔记 `memory/YYYY-MM-DD.md` 幂等追加一行紧凑工作日志，即时建立本地 FTS5 检索索引；**不自动注入 System Prompt**（零常驻 Token 成本），仅在用户后续直接向该专家提问时按需召回。
3. **P2 — 输入框 `@专家 Agent` 显式点名与全局检索闭环**：
   - 在 `CoworkPromptInput` 扩展 `@` 提及能力，支持 `@` 召唤当前允许协作的专家 Agent，降低自然语言猜意图的漏触发率，并在对话中提供可双向跳转的协作卡片。
   - 侧边栏全局搜索（`CoworkSearchModal`）纳入跨 Agent 委派记录，支持按专家或任务内容检索命中。

### 1.3 非目标（Out of Scope）

- 不在委派创建阶段自动物化独立的 `cowork_sessions` 记录（仅在用户主动触发接管/Lazy Fork 时物化）。
- 不将同 Agent 内部并行分身（`targetAgentId === parentAgentId`）投影到侧边栏或写入每日记忆。
- 不向目标 Agent 的 System Prompt 自动拼入 `memory/YYYY-MM-DD.md`（保持按需 `lobster_memory_search` 召回）。
- 不引入广播式多 Agent 群聊。
- 不修改 DSH 上游源码，保持 `npm run dsh:upgrade-check` 通过。

---

## 2. 用户场景

### 场景 1：跨专家委派在目标 Agent 左侧栏实时可见，消除“空壳感”

**Given** 用户已配置「翻译 Agent」与「博客发布 Agent」，其中「博客发布 Agent」此前从未被直接发起过对话（原显示 `暂无任务`）。

**When** 用户在「翻译 Agent」会话中发送：「帮我把这篇文章翻译完后，让博客发布 Agent 发布到博客」。

**Then** 当「翻译 Agent」调用 `subagent(agent_id: "blog-publisher", ...)` 后：
- 左侧栏「博客发布 Agent」立即出现运行中微动效（折叠态显示小菊花，展开态显示新的一行 `↳ 发布《xxx》到博客` 正在运行）；
- 发布完成、结果自动回传「翻译 Agent」后，该行状态转为已完成并显示相对时间，**但不给「博客发布 Agent」点亮绿色未读红点**；
- 悬停该行时，悬浮卡片清晰显示来源徽标 `来自 翻译 Agent`、所属父任务标题及耗时。

### 场景 2：从目标 Agent 反向溯源查看全宽执行详情（空间不瞬移）

**Given** 3 天后用户想查看「博客发布 Agent」上次发布某篇文章时的构建日志与线上地址，但记不清当时是从哪个 Agent 调用的。

**When** 用户展开「博客发布 Agent」并点击 `↳ 发布《xxx》到博客`。

**Then** 左侧栏选中态稳定停留在「博客发布 Agent」的该条协作记录上（不瞬移跳走）；主画布全宽展示这次委派的完整对话与工具调用轨迹；顶部来源条显示 `↳ 由 翻译 Agent 在「翻译并发布这篇技术文章」中委派 · 耗时 24s`，点击右侧「前往来源对话 ↗」才主动切换到「翻译 Agent」父会话并展开定位到该子任务。

### 场景 3：2 层链式委派准确展示直接发起方

**Given** 用户在「主 Agent」发起任务，由「主 Agent」委派「翻译 Agent」（depth = 1），再由「翻译 Agent」链式委派「博客发布 Agent」（depth = 2）。

**When** 用户在「博客发布 Agent」下查看该条协作记录及其悬浮卡片、详情顶栏。

**Then** 来源清晰标注直接发起方为「翻译 Agent」，并附带根会话上下文（如 `由 翻译 Agent 委派（源自 主 Agent ·「xxx」）`），点击「前往来源对话 ↗」可准确回到根会话并打开右侧子任务面板对应记录。

### 场景 4：查看后顺手追问，触发 Lazy Fork 无缝接管为独立对话（P1）

**Given** 用户正在「博客发布 Agent」下查看已完成的协作记录 `↳ 发布《xxx》到博客`，发现摘要略长想修改后重新发布。

**When** 用户在主画布底部的软输入框直接输入「把这篇文章摘要压缩到 80 字以内再重新 push 一下」并发送（或先点击顶部「转为独立对话」）。

**Then**
- 系统基于该委派子会话的前序上下文 Fork 出一条真正属于「博客发布 Agent」的独立 `cowork_sessions`；
- 界面平滑切换至这条新独立会话并立即发出用户的追问，携带完整前序记忆与上下文继续执行；
- 原「翻译 Agent」的父会话与 DSH 子会话树丝毫不受影响，原协作记录保留在历史中且顶部展示 `已派生独立对话 ↗` 快捷链接；
- 之后即使删除「翻译 Agent」的父会话，这条已经 Fork 转正的独立对话仍作为用户资产完整保留在「博客发布 Agent」下。

### 场景 5：次日直接新开对话向专家提问，通过每日记忆准确回忆（P1）

**Given** 昨天「博客发布 Agent」受「翻译 Agent」委派成功发布了文章《DSH 架构解析》（线上 URL 为 `https://blog.example.com/posts/dsh-arch`），且全局记忆开关处于开启状态。

**When** 今天用户直接点击「博客发布 Agent」**新建一个空白对话**，发送：「我昨天让你发的那篇 DSH 文章，链接是什么？帮我顺便改个标题」。

**Then** 「博客发布 Agent」通过内置 `lobster_memory_search` 从自己的 `memory/2026-12-21.md` 中召回昨天自动落盘的协作摘要，准确回答出文章标题与链接并推进后续修改，无需用户翻找历史记录复制粘贴。

### 场景 6：同人设分身防污染 & 一键过滤隐藏协作记录

**Given** 「主 Agent」在一次复杂调研中自行启动了 4 个同人设并行分身（`subagent` 未传其他专家 `agent_id`），同时「博客发布 Agent」收到过 3 条跨专家委派。

**When** 用户查看左侧栏「主 Agent」与「博客发布 Agent」，并在侧边栏顶部筛选器取消勾选「显示协作委派」。

**Then**
- 「主 Agent」的 4 个同人设分身**从未**出现在侧边栏；
- 取消勾选「显示协作委派」后，所有 Agent 下的 `↳` 协作引用行立即隐藏（行为与现有「显示定时任务」开关完全一致），刷新重启后偏好持久化保留。

### 场景 7：输入框 `@专家 Agent` 显式点名协作（P2）

**Given** 用户在「翻译 Agent」中刚翻译完一篇文章，希望精准调用「博客发布 Agent」发布。

**When** 用户在输入框敲入 `@`，在弹出的协作专家候选列表中选择「博客发布 Agent」，输入「把上面译好的文章发布到博客」并发送。

**Then** 输入框渲染高亮的 `@博客发布 Agent` 提及胶囊；发送后后端向模型透出明确的目标专家 `agent_id` 提示，大幅提高触发准确度，并在对话流中展示与目标 Agent 侧边栏双向关联的协作状态卡片。

---

## 3. 功能需求

### FR-1：跨 Agent 委派投影数据模型与主进程查询契约（P0）

1. **扩展 `SubagentRunWithParent` 与跨 Agent 过滤（`src/main/subagentRunStore.ts`）**：
   - `listSubagentRunsByAgent` 与 `countSubagentRunsByAgent` 新增可选过滤参数 `options?: { crossAgentOnly?: boolean }`：
     - 当 `crossAgentOnly === true` 时，增加 SQL 条件过滤掉同 Agent 分身：
       `COALESCE(NULLIF(TRIM(sr.agent_id), ''), 'main') != COALESCE(NULLIF(TRIM(cs.agent_id), ''), 'main')`
       （并对 2 层链式委派同步校验直接发起方 `callerAgentId !== targetAgentId`）。
   - 返回结构 `SubagentRunWithParent` 新增字段：
     - `callerAgentId: string | null`：直接发起委派的 Agent ID（depth-1 为父会话 `cs.agent_id`；depth-2 通过 `dsh_subagent_agent_bindings.parent_dsh_session_id` 反查直接父子会话对应的 `target_agent_id`，未命中时回退 `cs.agent_id`）。
     - `rootAgentId: string | null`：根 Cowork 会话的 `agent_id`（等同现有 `parentAgentId` 语义，保留 `parentAgentId` 兼容）。
     - `promotedSessionId: string | null`：若用户已基于该委派记录 Fork/转正为独立会话，记录最近一次关联的 `cowork_sessions.id`（若对应独立会话已被删除则查询时归零为 `null`）。
     - `updatedAt: number`：用于与普通会话按统一时间轴排序，取 `COALESCE(sr.ended_at, sr.created_at)`。
2. **复用并增强现有 IPC `CoworkIpcChannel.SubagentListByAgent`**：
   - `cowork:subagent:listByAgent` 参数扩展支持 `crossAgentOnly?: boolean`（默认 `false` 保持向后兼容，侧边栏调用显式传 `crossAgentOnly: true`）。
   - 保持现有 `deps.canViewAgent(options.agentId)` 与 `scopedSessionVisibilitySql` 多账号/远端权限边界不变。
3. **新增实时变更事件推送通道（`src/shared/cowork/constants.ts`）**：
   - 在 `CoworkIpcChannel` 新增常量 `SubagentsChanged: 'cowork:subagents:changed'`。
   - 载荷定义：
     ```ts
     export interface CoworkSubagentsChangedPayload {
       parentSessionId: string;
       agentIds: string[];
       runId?: string;
       status?: SubagentRunStatus;
     }
     ```
   - 当 `DshSubagentSessions` 发生以下变更时由主进程向窗口广播该事件（节流合并）：
     - 跨 Agent 委派记录新建（`observeCatalog` / `recordAgentBinding` / `setDelegatedAgent`）；
     - 状态流转（`observeNotice` 转为 `done` / `error` 或 `syncCatalog` 发现状态变化）；
     - 删除委派记录或删除父会话级联清理；
     - 委派记录转正（`SubagentPromote` 成功回写 `promotedSessionId`）。

### FR-2：左侧栏「我的 Agent」协作投影与筛选（P0）

1. **统一时间流混排（不增加第三层缩进）**：
   - `AgentSidebarTaskNode`（或新增判别联合 `AgentSidebarRowItem`）支持两种行类型，使用 `as const` 常量定义：
     ```ts
     export const AgentSidebarItemKind = {
       Session: 'session',
       DelegatedRun: 'delegated_run',
     } as const;
     export type AgentSidebarItemKind =
       typeof AgentSidebarItemKind[keyof typeof AgentSidebarItemKind];
     ```
   - 在目标 Agent 展开后的预览列表中，将普通会话与 `crossAgentOnly: true` 拉取的跨 Agent 委派记录按 `updatedAt` 倒序合并，复用现有默认预览条数（`AgentSidebarPageSize.Preview = 6`）与「展开显示 / 折叠显示」分页交互。
   - 当目标 Agent 没有直聊会话但存在跨 Agent 委派记录时，**不再显示 `暂无任务`**。
2. **视觉与状态克制规则**：
   - **前置来源图标**：协作记录行左侧展示轻量协作微标（如 `↳` / 协作委派图标，色值 `text-secondary`，尺寸对齐现有 `ClockIcon` `h-3.5 w-3.5`）。
   - **标题回退链**：优先 `run.label`，其次 `run.task` 首行截断，兜底为 `来自 <callerAgentName> 的协作任务`。
   - **运行态同步**：
     - 当 `run.status === 'running'` 时，任务行展示 `LoadingIcon`，且纳入所属 Agent 的 `hasRunningTask` 计算（因此目标 Agent 折叠时顶部也会转圈提示正在工作）。
     - **零未读红点**：`DelegatedRun` 永远**不**进入 `completedUnreadSessionIds`，完成后不亮绿色未读点，避免与父会话回传结果形成双重打扰。
     - **错误态**：若 `run.status === 'error'`，遵循现有侧边栏极简约定不在标题旁堆砌红叉，在 HoverCard 与主画布顶栏清晰展示失败状态。
   - **Hover 悬浮卡片（`AgentTaskHoverCard.tsx`）**：
     - 复用既有 `sourceLabel` 槽位展示 `来自 <直接发起方 Agent 名称>`；
     - 在元信息区增加一行父任务归属（如 `所属任务：<parentTitle>`；depth-2 时标明 `源自 <rootAgentName> · <parentTitle>`）及执行耗时。
   - **行操作菜单裁剪 & 批量模式隔离**：
     - 协作记录行不支持「重命名」「置顶」「分享」「进入批量选择」（在批量模式下置灰禁用，与不同 Agent 行的禁用视觉一致）。
     - `...` 菜单仅提供：
       1. `前往来源对话`（跳转父会话并定位该子任务）；
       2. `转为独立对话`（P1 启用，运行中禁用）；
       3. `删除此记录`（弹出明确确认框：「将同时移除「<父任务>」中对应的子任务记录」，调用现有 `cowork:subagent:delete`）。
3. **顶部筛选器开关（`SidebarTaskFilterButton.tsx` & `taskFilter.ts`）**：
   - 新增持久化偏好键 `DelegatedVisibilityKey = 'sidebar.showDelegated'`（默认 `true`），在 `SidebarTaskFilter` 新增 `showDelegated?: boolean`。
   - 筛选菜单中在「显示定时任务」下方并列增加「显示协作委派」开关。关闭后，所有 Agent 节点立即隐藏协作引用行（且不再计入 `hasRunningTask`）。

### FR-3：主画布「委派执行详情视图（DelegatedRunDetailView）」（P0）

1. **导航状态独立建模，点击不瞬移**：
   - 在 Redux `coworkSlice` 新增 `activeDelegatedRun: ActiveDelegatedRunRef | null`（包含 `runId`、`parentSessionId`、`targetAgentId`、`callerAgentId`、`rootAgentId`、`parentTitle`、`label`、`task`、`status`、`createdAt`、`endedAt`、`promotedSessionId`）。
   - 点击侧边栏协作记录行时：
     - 切换 `currentAgentId` 为 `targetAgentId`；
     - 清空 `currentSession`（或切入 `activeDelegatedRun` 优先分支），设置 `activeDelegatedRun`；
     - 左侧栏高亮稳定停留在目标 Agent 下的该条协作记录。
   - 点击任何普通会话、新建任务或切换其他 Agent 的主页时，自动清除 `activeDelegatedRun`。
2. **主画布布局结构**：
   - **顶栏（Header）**：与 `CoworkSessionDetail` 顶栏高度及窗口拖拽区对齐，展示目标 Agent 头像、协作任务标题、状态徽标（运行中 / 已完成 / 执行失败）与耗时。
   - **上下文来源面包屑条（Provenance Banner）**：紧贴顶栏下方，淡底色单行横幅：
     - 左侧：`↳ 由 [发起方头像] <直接发起方名称> 在「<父任务标题>」中委派执行`（depth-2 补充 `（源自 <根 Agent>）`）；
     - 右侧操作组：
       - `前往来源对话 ↗`：调用现有会话切换逻辑打开 `parentSessionId` 并自动打开右侧子任务面板选中该 `runId`；
       - 若已存在有效 `promotedSessionId`：`查看独立对话 ↗`；
       - P1：`转为独立对话` 按钮（运行中置灰并附 tooltip「请等待当前委派任务完成」）。
   - **正文轨迹区**：全宽复用 `ConversationTurnsView`（`readOnly`）展示由 `window.electron.cowork.getSubTaskHistory({ parentSessionId, agentId: runId })` 拉取的完整执行记录（含委派 prompt、工具调用、记忆检索、最终回复与 Artifact 链接）。
     - 当 `status === 'running'` 时，复用 `SubagentPanelContent` 的定时刷新策略（并响应 `SubagentsChanged` 事件即时刷新）实时更新轨迹。
   - **底部区（P0 / P1 平滑衔接）**：
     - P0 阶段：运行中显示 `正在为「<发起方>」执行委派任务...` + `前往来源对话 ↗`；已结束显示只读提示与 `前往来源对话 ↗` 按钮。
     - P1 阶段：已结束时替换为 FR-4 的「按需接管软输入框」。

### FR-4：按需接管 — 转为独立对话与回复时自动 Lazy Fork（P1）

1. **新增 IPC 通道 `CoworkIpcChannel.SubagentPromote: 'cowork:subagent:promote'`**：
   - 请求参数：
     ```ts
     export interface PromoteSubagentRunRequest {
       parentSessionId: string;
       runId: string;
       /** 可选：用户输入的首条追问，若非空则创建后由前端直接续发 */
       initialPrompt?: string;
     }
     ```
   - 执行前置校验：
     - 校验账号归属与父会话读权限（`captureSession(parentSessionId)`）；
     - 校验 `run` 存在且 `run.parentSessionId === parentSessionId`；
     - 若 `run.status === 'running'`，拒绝并返回明确提示（避免与仍在运行的父子编排发生竞争）；
     - 校验目标 Agent 存在（若目标 Agent 已被删除，允许降级归属到 `main` 或返回明确提示，见边界情况）。
2. **后端转正流程（对齐 `DshSideChatManager.promoteSideChat` 模式）**：
   - 在独立模块 `src/main/libs/dsh/dshDelegatedRunPromoter.ts` 实现：
     1. 读取该委派子会话的完整消息轨迹 `messages = await subagentSessions.getSubTaskHistory(parentSessionId, runId)`；
     2. 解析目标 Agent 的工作目录 `cwd`（优先 `dsh_subagent_agent_bindings` 中运行时的 cwd → 目标 Agent 配置的 `workingDirectory` → 父会话 `cwd`）与标题（优先 `run.label` → 截断 `run.task` → 默认标题）；
     3. 在 `coworkStore` 创建一条真正属于 `targetAgentId` 的全新独立会话 `promoted`（`parentSessionId: null`，避免被 `isForkedSession` 误判为父会话同 Agent 分叉；在 session 元数据或首条 system 提示中记录来源说明），并按顺序落库 `messages`（重置 `isStreaming: false`，清理内部临时工具状态）；
     4. **原生 DSH 上下文无损分叉**：若该 `run` 为原生 DSH 子会话（`run.id === run.sessionKey && run.id.startsWith(DSH_SESSION_ID_PREFIX)`），尝试调用：
        - `const forked = await client.forkSession({ sessionId: childDshSessionId })`；
        - `await hostManager.bindSessionContext({ sessionId: forked.sessionId, coworkSessionId: promoted.id, agentId: targetAgentId, workspaceDir: cwd, sideChat: false })`；
        - 回写 `promoted.claudeSessionId = DSH_SESSION_ID_PREFIX + forked.sessionId` 并同步本地绑定与会话标题。
        - **优雅降级**：若 DSH `session/fork` 因历史已清理或宿主异常失败，不阻断转正流程——记录 warn 日志，保留已落库的本地消息历史，新会话仍可通过本地历史重建上下文正常继续对话。
     5. 更新 `subagent_runs.child_cowork_session_id = promoted.id`（标记最近一次转正关联）并广播 `SubagentsChanged` 与 `SessionsChanged`。
3. **前端 Lazy Fork 交互体验**：
   - 委派详情视图底部（当 `status !== 'running'`）渲染轻量化的软输入区：
     - 占位文案：`向「<目标 Agent 名>」继续提问（发送后将自动转为独立对话，不影响原任务）…`
     - **触发路径 A（隐式 Lazy Fork）**：用户在软输入框输入消息并回车 → 展示短暂提交态 → 调用 `promoteSubagentRun` 创建独立会话 → 清除 `activeDelegatedRun` 并选中该新会话 → 立即调用 `coworkService.continueSession` 发出用户的追问 → 在会话顶部展示一条可关闭的轻量微提示：`已基于来自「<发起方>」的协作记录创建独立对话，后续修改不会影响原会话`。
     - **触发路径 B（显式转正）**：点击顶栏「转为独立对话」或侧边栏菜单「转为独立对话」→ 调用 `promoteSubagentRun` → 直接进入新独立会话并自动聚焦输入框等待用户输入。

### FR-5：跨 Agent 委派完成自动留痕至目标 Agent 每日记忆（P1）

1. **触发条件（严格克制，零噪声）**：
   - 仅当满足以下全部条件时触发写入：
     1. 全局记忆开关已开启（`memoryEnabled === true`）；
     2. 属于**跨 Agent 专家委派**（`targetAgentId !== callerAgentId` 且 `targetAgentId !== parentAgentId`）；
     3. 委派最终状态为 **`done`**（运行中与失败/取消不写入，避免污染记忆）；
     4. 该 `runId` 尚未记录过每日记忆（通过 `subagent_runs.daily_memory_recorded` 标志位实现严格幂等，防止重启重放或反复 `syncCatalog` 重复写入）。
2. **零额外 LLM 调用的确定性摘要生成（`src/main/libs/dsh/dshDelegatedMemoryRecorder.ts`）**：
   - 从 `getSubTaskHistory(parentSessionId, runId)` 提取该子会话最后一条非空 `assistant` 回复文本，去除代码块与多余换行后截取核心结论（最多 240 字，优先保留 URL、文件路径等关键交付信息）。
   - 调用现有 `LobsterMemoryService.appendDailyNote(targetAgentId, line, new Date(endedAt || Date.now()))` 写入 `<userData>/workspaces/<targetAgentId>/memory/YYYY-MM-DD.md`：
     ```markdown
     - [14:20] [协作委派] 受「翻译 Agent」委派完成「发布《DSH 架构解析》到博客」：已成功发布，地址 https://blog.example.com/posts/dsh-arch
     ```
   - `appendDailyNote` 会自动刷新本地 SQLite FTS5 索引，目标 Agent 后续任意新会话均可直接通过 `lobster_memory_search` 检索召回。
   - **零常驻 Token 膨胀**：不改动 `assembleWorkspacePersona` 的 System Prompt 组装规则，每日笔记绝不自动拼入 System Prompt；仅在 `MEMORY_WRITE_POLICY_PROMPT` 或协作检索指引中保持现有的 `lobster_memory_search` 按需查询提示即可。
3. **存储迁移**：
   - `subagent_runs` 表新增列 `daily_memory_recorded INTEGER NOT NULL DEFAULT 0`（在 `sqliteStore.ts` / `DshSubagentSessions` 启动迁移中按 `table_info` 幂等 `ALTER TABLE` 添加）。

### FR-6：输入框 `@专家 Agent` 显式点名协作与双向卡片（P2）

1. **扩展 `CoworkPromptInput` 的 `@` 提及选择器**：
   - 现有 `CoworkPromptInput.tsx` 已有 `MediaMentionPicker` 的 `@` 触发与光标定位基础设施。
   - 升级为支持分组候选的提及面板：除已有媒体引用（`@图片1` 等）外，当当前 Agent 协作模式不为 `disabled` 且存在可用协作专家时，列出可委派专家列表（展示头像、名称、简述，排除自身）。
   - 选中后在输入区插入结构化提及令牌（如 `@博客发布 Agent `）并记录显式目标列表 `mentionedAgentIds: string[]`（随本次用户消息提交）。
2. **确定性路由提示与双向跳转卡片**：
   - 提交包含 `mentionedAgentIds` 的消息时，由 DSH 宿主插件通过 KV-cache 安全的单轮运行时上下文（类似 `lobsterai:media-turn`）注入紧凑提示：`用户本轮显式点名协作专家：<name> (agent_id: "<id>")，请优先通过 subagent(agent_id: "<id>") 委派处理。`
   - 父会话消息流中针对跨 Agent `subagent` 工具调用，渲染紧凑的协作状态卡片（展示目标专家头像、任务简述、实时状态、耗时），点击可打开右侧子任务详情或跳转目标 Agent 侧边栏记录。

### FR-7：侧边栏全局搜索纳入跨 Agent 委派记录（P2）

- `CoworkSearchModal.tsx`（及后端搜索接口）在检索会话标题/内容之外，增加对 `subagent_runs`（`crossAgentOnly: true`）的 `label`、`task` 及发起方/目标方名称匹配，结果分组或带 `↳ 协作委派` 徽标展示；点击命中项直接以 `activeDelegatedRun` 模式在目标 Agent 下全宽打开。

---

## 4. 实现方案

### 4.1 总体交互时序（P0 + P1）

```mermaid
sequenceDiagram
  participant User as 用户
  participant Sidebar as 左侧栏 (AgentTreeNode / useAgentSidebarState)
  participant Canvas as 主画布 (CoworkView / DelegatedRunDetailView)
  participant Main as Electron Main (DshSubagentSessions / Promoter / MemoryRecorder)
  participant DSH as DSH Host (@lobsterai/dsh-bundle)

  Note over User,DSH: 阶段 A：翻译 Agent 委派博客发布 Agent（实时双向投影 + 记忆留痕）
  User->>DSH: 在「翻译 Agent」发起任务并触发委派「博客发布 Agent」
  DSH-->>Main: session/follow 推送 subagent/catalog & tool/result (meta.agentId)
  Main->>Main: DshSubagentSessions 写入 subagent_runs (agent_id = blog-publisher)
  Main-->>Sidebar: IPC 广播 cowork:subagents:changed { agentIds: [blog-publisher], status: running }
  Sidebar->>Sidebar: 「博客发布 Agent」显示运行中动效，展开可见 ↳ 委派行（无未读红点）
  DSH-->>Main: 委派完成，推送 subagent-settled (completed)
  Main->>Main: 更新 subagent_runs.status = done
  Main->>Main: DshDelegatedMemoryRecorder 幂等写入 workspaces/blog-publisher/memory/YYYY-MM-DD.md + FTS5
  Main-->>Sidebar: IPC 广播 cowork:subagents:changed { agentIds: [blog-publisher], status: done }

  Note over User,DSH: 阶段 B：从目标 Agent 反向查看与按需接管（Lazy Fork）
  User->>Sidebar: 展开「博客发布 Agent」，点击 ↳ 委派行
  Sidebar->>Canvas: 设 currentAgentId = blog-publisher，设 activeDelegatedRun（不跳回翻译 Agent）
  Canvas->>Main: IPC cowork:subTask:history 拉取完整轨迹并全宽只读渲染
  User->>Canvas: 在底部软输入框输入追问并回车（触发 Lazy Fork）
  Canvas->>Main: IPC cowork:subagent:promote { parentSessionId, runId }
  Main->>DSH: client.forkSession({ sessionId: childDshSessionId }) + bindSessionContext
  Main->>Main: 创建独立 cowork_sessions (agent_id = blog-publisher) 并落库前序消息
  Main-->>Canvas: 返回新独立会话 promotedSession
  Canvas->>Canvas: 清除 activeDelegatedRun，切入 promotedSession 并立即续发用户追问
```

### 4.2 共享常量与契约层

1. `src/shared/cowork/constants.ts`：
   - `CoworkIpcChannel` 新增：
     - `SubagentsChanged: 'cowork:subagents:changed'`
     - `SubagentPromote: 'cowork:subagent:promote'`
   - 新增共享载荷类型 `CoworkSubagentsChangedPayload`、`PromoteSubagentRunRequest`、`PromoteSubagentRunResult`。
2. `src/shared/cowork/subagent.ts`：
   - 新增常量与类型 `DelegatedRunVisibilityKey = 'sidebar.showDelegated'`（或放 `src/renderer/components/agentSidebar/taskFilter.ts`，对齐现有 `ScheduledVisibilityKey = 'sidebar.showScheduled'`）。

### 4.3 存储层与主进程服务（模块化抽离，避免大文件膨胀）

遵循仓库「Large Files」规则，**不把转正与记忆摘要逻辑塞进 `main.ts`、`dshRuntimeAdapter.ts` 或 `dshSubagentSessions.ts`**，而是抽离两个单一职责模块：

1. **SQLite 与 `SubagentRunStore`（`src/main/subagentRunStore.ts`、`src/main/sqliteStore.ts`）**：
   - `subagent_runs` 增加 `daily_memory_recorded INTEGER NOT NULL DEFAULT 0`（增量迁移）。
   - `listSubagentRunsByAgent` / `countSubagentRunsByAgent` 增加 `options?: { crossAgentOnly?: boolean }`：
     - 通过 `LEFT JOIN dsh_subagent_agent_bindings b ON sr.id = ('dsh:' || b.child_session_id)` 与 `LEFT JOIN dsh_subagent_agent_bindings pb ON pb.child_session_id = b.parent_dsh_session_id` 解析 depth-2 的直接发起方 `caller_agent_id = COALESCE(pb.target_agent_id, cs.agent_id, 'main')`；
     - `LEFT JOIN cowork_sessions promoted ON promoted.id = sr.child_cowork_session_id` 校验已转正会话是否仍然存活（未删除才返回 `promotedSessionId`）；
     - `crossAgentOnly` 过滤 `COALESCE(NULLIF(TRIM(sr.agent_id), ''), 'main') != COALESCE(NULLIF(TRIM(cs.agent_id), ''), 'main')` 且 `COALESCE(NULLIF(TRIM(sr.agent_id), ''), 'main') != COALESCE(NULLIF(TRIM(pb.target_agent_id), ''), COALESCE(NULLIF(TRIM(cs.agent_id), ''), 'main'))`；
     - 排序统一使用 `COALESCE(sr.ended_at, sr.created_at) DESC`。
   - 新增 `markDailyMemoryRecorded(id: string): boolean`（原子 `UPDATE subagent_runs SET daily_memory_recorded = 1 WHERE id = ? AND daily_memory_recorded = 0`，通过 `changes > 0` 保证并发幂等）。
2. **变更事件回调（`src/main/libs/dsh/dshSubagentSessions.ts` & `src/main/libs/dsh/dshBootstrap.ts`）**：
   - `DshSubagentSessions` 接收可选回调 `onSubagentsChanged?: (payload: CoworkSubagentsChangedPayload) => void` 及 `onDelegatedRunCompleted?: (event: DelegatedRunCompletedEvent) => void`。
   - 在 `recordAgentBinding`、`setDelegatedAgent`、`observeCatalog`、`observeNotice`、`deleteSubagentSession` 及 `syncCatalog` 检测到状态变化时触发回调；`dshBootstrap` 负责防抖广播 IPC `CoworkIpcChannel.SubagentsChanged` 到所有活跃窗口。
3. **新增：`src/main/libs/dsh/dshDelegatedRunPromoter.ts`（P1）**：
   - 单一职责：将一条已完成的委派记录安全 Fork/转正为独立 `cowork_sessions`。
   - 依赖通过端口接口注入：`coworkStore`、`subagentSessions`、`hostManager`、`getAgentName`、`recordLocalBinding`、`syncSessionTitleToDsh`、`emitSessionsChanged`、`emitSubagentsChanged`。
   - 完整处理：权限复检 → 运行态拦截 → 历史拉取 → 独立会话与消息落库 → DSH `client.forkSession` + `bindSessionContext`（失败优雅降级为本地历史）→ 更新 `child_cowork_session_id` → 事件广播。
4. **新增：`src/main/libs/dsh/dshDelegatedMemoryRecorder.ts`（P1）**：
   - 单一职责：将跨 Agent 委派完成结果提炼为单行摘要并幂等写入目标 Agent 每日记忆。
   - 纯函数 `formatDelegatedDailyMemoryLine(input)` 单独导出便于 Vitest 单元测试（处理换行清洗、代码块剔除、长度截断、保留 URL 与文件路径）。
   - 异步触发不阻塞主事件流，捕获所有异常仅记 warn 日志。
5. **IPC 注册与 Preload（`src/main/ipcHandlers/coworkSubagent/handlers.ts`、`src/main/preload.ts`、`src/renderer/types/electron.d.ts`）**：
   - `SubagentListByAgent` 透传 `crossAgentOnly`；
   - 新增 `SubagentPromote` handler；
   - `preload.ts` 暴露 `promoteSubagentRun` 与 `onSubagentsChanged` 监听退订器。

### 4.4 渲染层状态与 UI 组件（模块化抽离）

1. **状态层（`src/renderer/store/slices/coworkSlice.ts`、`src/renderer/types/cowork.ts`）**：
   - `SubagentSessionSummary` 补充可选字段 `callerAgentId`、`rootAgentId`、`promotedSessionId`、`updatedAt`。
   - `coworkSlice` 新增 `activeDelegatedRun: SubagentSessionSummary | null` 及 reducer `setActiveDelegatedRun`；`setCurrentSession` 设为非空会话时自动置空 `activeDelegatedRun`。
2. **侧边栏状态抽离 — 新增 `src/renderer/components/agentSidebar/useAgentDelegatedRuns.ts`**：
   - 避免直接往 1200+ 行的 `useAgentSidebarState.ts` 堆砌大量代码：把各 Agent 跨专家委派列表的按需加载、分页、`onSubagentsChanged` 增量刷新与 `showDelegated` 过滤封装在该独立 Hook 中；
   - `useAgentSidebarState.ts` 仅做轻量合并：将 `sessions` 与 `delegatedRuns` 归一化为 `AgentSidebarRowItem[]`，按 `updatedAt` 排序截取预览数，并计算 `hasRunningTask`（不触碰 `completedUnreadSessionIds`）。
3. **侧边栏组件（`AgentTreeNode.tsx`、`AgentTaskRow.tsx`、`AgentTaskHoverCard.tsx`、`SidebarTaskFilterButton.tsx`）**：
   - `AgentTaskRow.tsx` 识别 `itemKind === AgentSidebarItemKind.DelegatedRun`：渲染协作微标、裁剪右键菜单、禁用批量勾选、传入来源信息给 HoverCard；
   - `SidebarTaskFilterButton.tsx` 复用「显示定时任务」交互新增「显示协作委派」切换项。
4. **主画布委派详情 — 新增 `src/renderer/components/cowork/DelegatedRunDetailView.tsx`**：
   - 在 `CoworkView.tsx` 主内容区切换逻辑调整为三态：
     `currentSession ? <CoworkSessionDetail ... /> : activeDelegatedRun ? <DelegatedRunDetailView ... /> : <HomeView ... />`
   - 内部复用 `ConversationTurnsView`（`readOnly`）与 `SubagentPanelContent` 的历史轮询逻辑；
   - P0 渲染顶栏、来源面包屑条（含「前往来源对话 ↗」）、全宽对话轨迹与底部状态提示；
   - P1 接入「转为独立对话」与底部软输入区（Lazy Fork），发送后调用 `coworkService.promoteSubagentRun` 并无缝进入新会话触发 `continueSession`。
5. **P2 组件 — 新增 `src/renderer/components/cowork/AgentMentionPicker.tsx`**：
   - 与现有 `MediaMentionPicker.tsx` 协同或在 `CoworkPromptInput.tsx` 统一由 `@` 触发器驱动；选中协作专家后将 `mentionedAgentIds` 透传到 `startSession` / `continueSession`。
6. **国际化（`src/renderer/services/i18n.ts`、`src/main/i18n.ts`）**：
   - 所有新增用户可见文案（如 `myAgentSidebarShowDelegated`、`myAgentSidebarDelegatedFrom`、`delegatedRunBannerFrom`、`delegatedRunBannerChainFrom`、`delegatedRunOpenSource`、`delegatedRunPromoteAction`、`delegatedRunViewPromoted`、`delegatedRunLazyForkPlaceholder`、`delegatedRunPromotedNotice`、`delegatedRunDeleteConfirm` 等）同步补齐 `zh` 与 `en` 词条。

---

## 5. 边界情况

| 场景 | 处理方式 |
|---|---|
| 同一 Agent 内部调用普通 `subagent` / `subagent_fork` | SQL 层 `crossAgentOnly: true` 严格排除 `targetAgentId === parentAgentId` 及 `targetAgentId === callerAgentId`，绝不投影到侧边栏、不写入每日记忆。 |
| 2 层链式委派（`A → B → C`） | 在 `C` 侧边栏与详情顶栏准确展示直接发起方为 `B`，并附带根任务来源 `源自 A · <父任务标题>`；点击「前往来源对话 ↗」回到根会话并打开右侧子任务面板定位到 `C` 的运行记录。 |
| 委派任务仍在运行中时，用户点击「转为独立对话」或在底部输入 | 运行态禁用转正按钮、隐藏软输入框并显示「正在为 `<发起方>` 执行委派任务」，仅提供「前往来源对话 ↗」避免与正在运行的 DSH 父子编排发生竞争；后端 `SubagentPromote` 二次校验拒绝 `running` 状态。 |
| DSH 原生 `session/fork` 失败（如旧版非 DSH 子会话、DSH 历史文件缺失或宿主瞬态异常） | `dshDelegatedRunPromoter` 捕获异常记 warn 日志并优雅降级：已创建的独立 `cowork_sessions` 与完整前序消息历史保留，用户继续对话时自动从本地消息历史续接上下文，不中断转正体验。 |
| 用户删除「翻译 Agent」的父会话 | 未转正的协作引用记录随 `subagent_runs` 级联删除，从「博客发布 Agent」侧边栏干净消失；**已经 Fork 转正的独立 `cowork_sessions` 独立存活**，不受父会话删除影响。 |
| 用户在目标 Agent 侧边栏点击删除某条协作引用 | 弹窗明确告知「删除后将同时移除来源会话中的对应子任务记录」，确认后复用 `deleteSubagentSession` 双向清理，同时若正在浏览该记录则清空 `activeDelegatedRun` 回到目标 Agent 主页。 |
| 用户基于同一条协作记录多次点击「转为独立对话」 | 若已有存活的 `promotedSessionId`，顶栏优先展示「查看独立对话 ↗」引导直接前往，避免误点反复分叉；菜单里仍允许用户显式再次创建新分叉，更新指向最新会话。 |
| 目标 Agent 已被禁用或删除 | 已禁用/删除的 Agent 不再出现在左侧栏；若在父会话右侧面板查看其历史并点击转正，当目标 Agent 已不存在时明确提示不可转正或安全回退至默认 `main` Agent。 |
| 重启应用 / 多次触发 `syncCatalog` / `observeNotice` 重复到达 | 每日记忆写入通过 `subagent_runs.daily_memory_recorded` 原子条件更新保证严格幂等，每条委派最多写入一次。 |
| 全局记忆开关关闭（`memoryEnabled === false`） | `dshDelegatedMemoryRecorder` 直接跳过写入，严格遵守用户隐私/记忆偏好设置。 |
| 同一父会话高频委派同一专家（如 10 次） | 侧边栏默认仅预览最新 6 条（复用 `AgentSidebarPageSize.Preview` 与「展开显示」），且顶部筛选器提供「显示协作委派」一键隐藏开关，避免淹没直聊任务。 |
| 远端 / 多账号场景权限边界 | `listSubagentRunsByAgent` 复用 `scopedSessionVisibilitySql` 与 `canViewAgent`，`SubagentPromote` 复用 `captureSession`，确保跨账号零越权泄漏。 |

---

## 6. 涉及文件

### P0：单源双向投影与全宽只读溯源
1. `src/shared/cowork/constants.ts`（新增 `CoworkIpcChannel.SubagentsChanged` 与载荷类型）
2. `src/main/subagentRunStore.ts`（`listSubagentRunsByAgent` / `countSubagentRunsByAgent` 支持 `crossAgentOnly`、解析 `callerAgentId` / `promotedSessionId` / `updatedAt`）
3. `src/main/libs/dsh/dshSubagentSessions.ts`（透传 `crossAgentOnly`、补充变更回调通知）
4. `src/main/libs/dsh/dshBootstrap.ts`（接入 `onSubagentsChanged` 广播至渲染窗口）
5. `src/main/ipcHandlers/coworkSubagent/handlers.ts`（`SubagentListByAgent` 支持 `crossAgentOnly`）
6. `src/main/preload.ts`、`src/renderer/types/electron.d.ts`（暴露 `crossAgentOnly` 与 `onSubagentsChanged`）
7. `src/renderer/types/cowork.ts`、`src/renderer/store/slices/coworkSlice.ts`（扩展 `SubagentSessionSummary`、新增 `activeDelegatedRun`）
8. `src/renderer/components/agentSidebar/constants.ts`、`types.ts`、`taskFilter.ts`、`taskFilterLabels.ts`（新增 `AgentSidebarItemKind` 与 `DelegatedVisibilityKey`）
9. `src/renderer/components/agentSidebar/useAgentDelegatedRuns.ts`（**新增**：独立管理跨 Agent 委派加载与增量同步）
10. `src/renderer/components/agentSidebar/useAgentSidebarState.ts`、`AgentTreeNode.tsx`、`AgentTaskRow.tsx`、`AgentTaskHoverCard.tsx`、`SidebarTaskFilterButton.tsx`、`MyAgentSidebarTree.tsx`
11. `src/renderer/components/cowork/DelegatedRunDetailView.tsx`（**新增**：全宽委派详情视图与来源面包屑跳转）
12. `src/renderer/components/cowork/CoworkView.tsx`（接入 `activeDelegatedRun` 视图切换与「前往来源对话」定位联动）
13. `src/renderer/services/i18n.ts`（中英文词条）

### P1：按需接管（Lazy Fork）与每日记忆留痕
14. `src/shared/cowork/constants.ts`（新增 `CoworkIpcChannel.SubagentPromote` 与请求/响应类型）
15. `src/main/sqliteStore.ts`、`src/main/subagentRunStore.ts`（新增 `subagent_runs.daily_memory_recorded` 列与原子标记方法）
16. `src/main/libs/dsh/dshDelegatedRunPromoter.ts`（**新增**：委派记录 Fork 转正服务与单测 `dshDelegatedRunPromoter.test.ts`）
17. `src/main/libs/dsh/dshDelegatedMemoryRecorder.ts`（**新增**：跨专家委派每日记忆摘要写入服务与单测 `dshDelegatedMemoryRecorder.test.ts`）
18. `src/main/libs/dsh/dshBootstrap.ts`、`src/main/ipcHandlers/coworkSubagent/handlers.ts`、`src/main/preload.ts`、`src/renderer/types/electron.d.ts`、`src/renderer/services/cowork.ts`（串联 `SubagentPromote` IPC 与完成回调）
19. `src/renderer/components/cowork/DelegatedRunDetailView.tsx`、`src/renderer/components/agentSidebar/AgentTaskRow.tsx`（接入「转为独立对话」与底部 Lazy Fork 软输入框）
20. `src/renderer/services/i18n.ts`（补充转正与提示中英文词条）

### P2：显式 `@专家 Agent` 召唤与全局搜索闭环
21. `src/renderer/components/cowork/AgentMentionPicker.tsx`（**新增**：协作专家 `@` 提及选择器）
22. `src/renderer/components/cowork/CoworkPromptInput.tsx`、`src/renderer/services/cowork.ts`（接入 `@` 专家提及与 `mentionedAgentIds` 透传）
23. `dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs`、`shared-state.mjs`（消费单轮 `mentionedAgentIds` 注入运行时提示）
24. `src/renderer/components/cowork/CoworkSearchModal.tsx`（纳入跨 Agent 委派记录检索）

---

## 7. 验收标准

### P0 验收标准
1. **跨专家双向可见**：在「翻译 Agent」中委派「博客发布 Agent」后，左侧栏「博客发布 Agent」即时显示运行中状态与对应 `↳` 委派记录，即使此前无直聊记录也不再显示 `暂无任务`。
2. **同人设分身隔离**：「主 Agent」调用普通 `subagent` / `subagent_fork` 时，侧边栏不新增任何协作引用行。
3. **通知卫生**：跨专家委派完成后，目标 Agent 侧边栏的协作记录变为已完成态，**不触发**目标 Agent 下的绿色未读红点。
4. **全宽溯源不瞬移**：点击目标 Agent 下的协作记录，左侧选中态保持在目标 Agent，主画布全宽展示完整轨迹与来源面包屑；点击「前往来源对话 ↗」准确切换回父会话并定位到该子任务详情。
5. **2 层链式准确溯源**：「主 Agent → 翻译 Agent → 博客发布 Agent」场景下，目标端准确显示直接发起方为「翻译 Agent」及根任务归属。
6. **筛选开关生效**：侧边栏顶部筛选器关闭「显示协作委派」后隐藏所有协作引用行，重启应用后偏好保持。

### P1 验收标准
7. **Lazy Fork 无缝接管**：在已完成的委派详情页底部直接发送追问（或点击「转为独立对话」），立即创建归属目标 Agent 的独立 `cowork_sessions`、携带完整前序上下文继续回答，且原父会话不受影响；删除原父会话后，该转正会话仍完整保留。
8. **DSH Fork 优雅降级**：当底层 DSH `session/fork` 不可用时，转正流程仍成功落地独立会话并可基于本地历史继续对话。
9. **每日记忆幂等留痕与召回**：跨专家委派成功完成且开启记忆开关时，目标 Agent 的 `memory/YYYY-MM-DD.md` 幂等追加一条紧凑摘要；次日直接向目标 Agent 新开空白对话询问昨日工作时，可通过 `lobster_memory_search` 准确召回；关闭记忆开关时不写入。

### P2 验收标准
10. **显式 `@` 召唤**：在输入框敲 `@` 可选择当前允许协作的专家 Agent，发送后精准触发对应 `subagent(agent_id)` 委派。
11. **全局搜索**：侧边栏搜索框可按标题或专家检索命中跨 Agent 委派记录并直达全宽详情。

### 质量门禁
12. 新增核心纯逻辑与服务均有对应 Vitest 单测覆盖（`subagentRunStore`、`useAgentDelegatedRuns`、`dshDelegatedRunPromoter`、`dshDelegatedMemoryRecorder`）；
13. `npm run compile:electron`、`npx tsc` 与改动文件 CI ESLint（`--max-warnings 0`）全部通过；P2 涉及 `dsh-bundles/` 时通过 `npm run dsh:upgrade-check`。
