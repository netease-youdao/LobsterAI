# IM 发起定时任务默认回推原渠道设计文档

2026-12-22 · Electron Main、DSH Host Bundle（`@lobsterai/dsh-bundle`）、Renderer（定时任务表单与详情）

## 1. 概述

### 1.1 问题与背景

用户通过已连接的 IM 渠道（微信、飞书、钉钉、企业微信、QQ、Telegram、Discord、POPO）向 LobsterAI 对话发起定时任务时（例如在飞书私聊或群聊里说“每天早上 9 点帮我整理 AI 新闻”），当前定时任务触发后仅在桌面客户端的 `[定时]` 会话中产出结果，**不会主动推送回发起该任务的 IM 对话**。

根因分布在四处：

1. **工具协议与执行器默认落库为 `none`**：
   - `dsh-bundles/lobsterai-host/plugins/host-tools.mjs` 中的 `lobster_schedule` 工具仅声明了 `popoGroup` / `popoAtUids`，没有通用的 IM 投递目标参数。
   - `src/main/libs/dsh/dshHostBridgeWiring.ts` 创建任务时硬编码 `delivery: readPopoScheduleDelivery(args, resolvePopoGroup) ?? { mode: DeliveryMode.None }`。除 POPO 群聊显式传 `popoGroup` 外，其余全部 7 个保留 IM 平台（私聊与群聊）以及 POPO 私聊均落库为 `{ mode: 'none' }`。
2. **调度执行层按 `delivery.mode` 决定是否主动推送**：
   - `src/main/libs/dsh/dshScheduledTurn.ts` 仅当 `task.delivery.mode === 'announce'` 且 `channel` / `to` 有效时调用 `channelsBridge.sendProactiveMessage()`，因此 `mode: 'none'` 任务只会停留在桌面客户端。
3. **缺少通用 IM 提示词与回执透明化**：
   - 入站提示词（`dshImInboundHandler.ts`）和定时执行提示词（`dshScheduledTurn.ts`）目前只对 POPO 做了特判；其他平台在定时执行时模型容易产生“无法主动发消息给 IM”的误判。
   - `formatScheduledTaskLine` 未输出投递渠道信息，模型和用户在创建完成时无法核对结果究竟推送到哪里。
4. **多实例回显与平台目标格式存在隐性断点**：
   - QQ 群主动推送无 `replyContext` 时依赖 `group:` 前缀区分群与私聊（`qq.mjs`），若目标规范化剥离前缀会导致错发到私聊接口。
   - 桌面端 `TaskForm` 对非 POPO 多实例渠道使用 8 位短 `accountId`，而入站事件携带完整 `instanceId`，需保证编辑回显一致。

### 1.2 参考产品做法

| 参考产品 | 核心机制 | 本文采纳的原则 | 显式规避的陷阱 |
| --- | --- | --- | --- |
| **DSH**（`@deepseek-ai/dsh-schedule` / `@deepseek-ai/dsh-tool-schedule`） | 调度归属 Host，模型仅传递语义枚举（`this_session` / `new_once` / `new`），由宿主根据调用方上下文解析真实目标；`edit` 省略目标字段保留原值；禁止委派子 Agent 操作定时任务 | 语义化参数、宿主权威解析来源路由、编辑省略不覆盖、禁止 subagent 越权 | DSH 内置 schedule 仅面向 Session 收件箱，不承担外部 IM 推送，须在 LobsterAI 宿主层完成来源到 IM 路由的映射 |
| **OpenAI Codex**（Automations / Scheduled Tasks） | 后台独立执行（隔离会话/工作区），客户端统一收件箱留痕，外部入口（如 Slack）任务将结果回传原渠道 | **执行与投递解耦**：保持独立 `[定时]` 会话不污染日常 IM 对话历史，同时把最终结果回推 IM，桌面端完整可查、可追问 | 不应因推送 IM 而放弃桌面 `[定时]` 留痕，也不应把冗长工具调用过程直接塞进日常 IM 对话 |
| **OpenClaw & 业界 IM Bot** | 遵循 Return to Origin（私聊回私聊，群聊/话题回原群原话题） | **创建期静态固化**：创建任务瞬间由宿主快照 `{ mode: 'announce', channel, accountId, to }` | 规避 OpenClaw 早期 `delivery.channel: "last"` 运行期动态猜测带来的多渠道串台与 `isolated` 任务投递失败问题 |

### 1.3 目标与范围

**核心目标**：实现**“执行隔离（桌面可查） + 来源默认固化（IM 自动回推） + 宿主权威解析（防模型编造与越权）”**。

**Phase 1（本期实现范围）**：
- 在全部 8 个保留 IM 平台（`feishu`、`weixin`、`dingtalk`、`wecom`、`qq`、`telegram`、`discord`、`popo`）的私聊、群聊及话题群中通过对话创建定时任务时，**默认自动绑定回当前发起会话**。
- 支持用户在 IM 对话中显式要求“只在桌面客户端显示/不要推送到群里或 IM”，由工具显式切换为仅桌面留存（`mode: 'none'`）。
- 桌面端直接创建（包括在桌面窗口打开历史 IM 会话发起对话）保持默认仅桌面留存，避免误推打扰。
- 泛化入站与定时执行提示词、在工具回执中清晰展示投递去向、修复多实例 UI 回显与 QQ 群前缀保留、补齐 subagent 守卫与全链路单测。

**Phase 2（后续迭代预留，不在本期实现）**：
- IM 群聊定时推送消息头（如 `⏰ 定时任务 · <任务名>`）。
- 通用 IM 投递失败重发（将现有微信专属重发泛化为全平台）。
- 条件静默推送（借鉴 Codex Triage：无异常/无变化时不打扰 IM，仅桌面归档）。

---

## 2. 用户场景

### 场景 1：IM 私聊发起定时任务（默认回推本人）
- **Given** 用户在微信 / 飞书 / 钉钉 / 企业微信 / QQ / Telegram / Discord / POPO 中与已绑定的机器人私聊。
- **When** 用户发送“每天早上 9 点给我整理 3 条 AI 新闻”。
- **Then** 模型调用 `lobster_schedule(action="create", ...)`（省略 `deliveryTarget`）；宿主自动捕获当前活跃 IM 入站上下文并写入 `delivery = { mode: 'announce', channel, accountId, to }`；工具回执包含投递目标摘要；模型向用户确认“已创建，将于每天 09:00 推送至当前对话”；到点执行完成后，桌面 `[定时]` 会话保留完整过程，同时结果自动推送到该私聊。

### 场景 2：IM 普通群聊 / 话题群发起定时任务（默认回推原群 / 原话题）
- **Given** 用户在飞书群、飞书话题群、Telegram Forum Topic、钉钉群、企微群、QQ 群、Discord 频道或 POPO 群中 `@` 机器人。
- **When** 用户发送“每周五下午 5 点提醒大家写周报”。
- **Then** 任务默认绑定回当前群或当前话题（飞书话题保留 `replyToMessageId` 与 `threadId`，Telegram 保留 `:topic:<threadId>`，QQ 保留 `group:` 前缀）；到点后精准推送回原群/原话题，不掉回主群，也不串到私聊。

### 场景 3：IM 中显式要求仅保留在桌面客户端
- **Given** 用户在 IM 群聊或私聊中与机器人对话。
- **When** 用户发送“每天晚上 10 点帮我汇总今天的日志，结果留在电脑客户端就行，不用发到群里”。
- **Then** 模型调用 `lobster_schedule(action="create", ..., deliveryTarget="desktop")`；宿主落库 `delivery = { mode: 'none' }`；到点仅写入桌面 `[定时]` 会话，不向 IM 发送消息。

### 场景 4：桌面端打开历史 IM 会话并创建定时任务
- **Given** 用户在 LobsterAI 桌面端侧栏点开了一个之前由飞书群同步过来的历史会话，在桌面输入框发消息。
- **When** 用户发送“每小时检查一次构建状态”。
- **Then** 当前轮次并非由 IM 通道入站触发（无活跃 `ActiveImRun`），默认落库 `delivery = { mode: 'none' }`，不会在用户无感知的情况下把调试任务推送到飞书群。若用户希望推送到飞书群，可在定时任务管理页手动选择渠道和会话。

### 场景 5：在 IM 或桌面端修改已有定时任务的时间或指令
- **Given** 某定时任务已配置推送到飞书群（或微信私聊）。
- **When** 用户说“把早报改成每天 8 点半”，模型调用 `lobster_schedule(action="update", taskId, cronExpr="30 8 * * *")` 且省略 `deliveryTarget`。
- **Then** 原任务的 `delivery` 配置（含 `channel`、`accountId`、`to`、`popoAtUids`）保持不变；仅当用户明确说“以后改成只放桌面客户端”或“以后推回当前这个群”时才变更投递目标。

### 场景 6：POPO 群原生 `@` 成员与私聊指定已知群（向下兼容）
- **Given** 用户在 POPO 群里要求“每天 9 点提醒 @张三 巡检”，或在 POPO 私聊要求“每天 9 点往群 8054099 发早报并 @张三”。
- **When** 模型调用 `lobster_schedule` 传入 `popoAtUids` 或 `popoGroup`。
- **Then** 完全保留既有 `popoScheduleGroupRoute` 校验逻辑（群内仅允许本群，私聊仅允许该机器人已知群号，校验 UID 合法性），并自动带出原生 `@` 通知。若 POPO 群内无需 `@` 人且未传 `popoGroup`，也通过默认 `current_chat` 自动回推本群。

### 场景 7：桌面端打开由 IM 创建的定时任务进行查看或编辑
- **Given** 任务由飞书多实例机器人（或 QQ 群、微信、钉钉）对话创建。
- **When** 用户打开桌面端「定时任务」详情页或编辑表单。
- **Then** 表单正确回显对应的 IM 渠道、具体的多实例机器人、以及目标会话名称；修改名称或时间后点击保存，不会丢失 `accountId`、`group:` 前缀或飞书话题锚点。

---

## 3. 功能需求

### FR-1：默认来源绑定（Create 语义）
- 定义跨调用语义常量 `LobsterScheduleDeliveryTarget = { CurrentChat: 'current_chat', Desktop: 'desktop' } as const`。
- `lobster_schedule` 的 `action="create"` 投递解析优先级：
  1. 若传入 `popoGroup` 或 `popoAtUids`：走 POPO 群专用解析逻辑 `readPopoScheduleDelivery()`；若与 `deliveryTarget="desktop"` 同时传入，返回明确参数冲突错误，避免静默丢弃用户意图。
  2. 否则若 `deliveryTarget === 'desktop'`：落库 `{ mode: DeliveryMode.None }`。
  3. 否则若 `deliveryTarget === 'current_chat'`：调用宿主解析器获取当前活跃 IM 路由；若当前不是活跃 IM 入站轮次（如桌面会话调用），返回明确错误提示（“当前会话未关联活跃 IM 对话，请使用桌面端定时任务表单选择推送渠道或设为仅桌面留存”）。
  4. 否则（省略 `deliveryTarget`）：若当前存在活跃 IM 入站路由，自动绑定该路由（`mode: DeliveryMode.Announce`）；否则落库 `{ mode: DeliveryMode.None }`。

### FR-2：编辑保留原投递（Update 语义）
- `lobster_schedule` 的 `action="update"`：
  1. 省略 `deliveryTarget`、`popoGroup`、`popoAtUids` 时，**完全保留原任务的 `delivery` 字段**。
  2. 显式传入 `deliveryTarget="desktop"` 时，将 `delivery` 更新为 `{ mode: DeliveryMode.None }`（并清除旧的 IM 目标字段与 `popoAtUids`）。
  3. 显式传入 `deliveryTarget="current_chat"` 时，替换为当前活跃 IM 路由（无活跃 IM 上下文时报错）；若新旧路由指向同一 POPO 群且未传 `popoAtUids`，沿用原 `popoAtUids`。
  4. 传入 `popoGroup` / `popoAtUids` 时，沿用既有 POPO 更新与保留 `popoAtUids` 规则；与 `deliveryTarget="desktop"` 冲突时报错。

### FR-3：宿主权威路由解析覆盖全部 8 大 IM 平台
- 宿主仅从 `DshImInboundHandler` 当前活跃且未中断、已派发到运行时的 `ActiveImRun` 提取来源信息，不接受模型传入任意 `channel` / `accountId` / `to`。
- 必须按平台规则准确生成 `ScheduledTaskDelivery`（详见 4.2 节平台矩阵），保持目标 ID 大小写敏感性、话题路由锚点、群前缀及多实例 `instanceId`。
- 必须在解析时复核账号归属 `canUseAutomationSource(coworkStore, imAutomationSourceId(platform, instanceId))`，防止切号或无权源越权创建。

### FR-4：工具回执与双向 Prompt 同步
- `formatScheduledTaskLine` 增加投递目标摘要字段（如 `| 投递: 飞书 (当前群)`、`| 投递: 微信`、`| 投递: 仅桌面客户端`），同时对微信 / QQ 主动推送可在创建回执末尾附带简短平台限制说明（如微信依赖会话上下文 token，久未互动可能推送失败，结果仍会保留在客户端）。
- IM 入站轮次统一注入通用 `imScheduleInstruction`（所有 8 个保留平台生效），POPO 场景追加 `popoGroup` / `popoAtUids` 说明。
- 定时任务触发执行时（`dshScheduledTurn.ts`），对所有 `delivery.mode === 'announce'` 且有目标渠道的任务统一注入通用 `scheduledImDeliveryInstruction`（复用文件/图片 `MEDIA:./...` 规范），POPO 群额外追加原生 `@` 说明。

### FR-5：安全与权限边界
- 延续 `remoteRequestId` 手机远控只读守卫（远控场景仅允许 `action="list"`）。
- 借鉴 DSH `dsh-tool-schedule`，在 `@lobsterai/dsh-bundle` 的 `host-tools.mjs` 中拦截委派子 Agent（`delegationDepthOf(exec.agent) > 0`）调用 `lobster_schedule`，返回明确拒绝信息，禁止子代理私自创建、修改或删除定时任务。
- 保留群内禁止跨群绑定原则：除 POPO 私聊允许指向该机器人已验证的 `knowsGroup` 外，任何 IM 会话都不允许向第三方群或陌生用户创建推送。

### FR-6：桌面端编辑回显与保存一致性
- 修复桌面端 `channelOptionMatchesSelection`，使非 POPO 多实例平台（飞书、钉钉、企微、QQ、Telegram、Discord）在保存完整 `instanceId` 后，能够与 `listScheduledTaskChannels` 生成的选项正确匹配回显。
- 修复 `normalizeImAnnounceDeliveryTo` 对 QQ 群聊目标的处理：当平台为 `qq` 且 `parsed.peerKind === ImPeerKind.Group` 时，保留 `group:${peerId}` 前缀，防止桌面端编辑保存后破坏 QQ 群主动推送路由。

---

## 4. 实现方案

### 4.1 总体数据流

```mermaid
flowchart TD
    A["IM 入站消息 (8 大平台私聊/群聊/话题)"] --> B["DshImInboundHandler 建立 ActiveImRun"]
    B --> C["注入通用 imDeliveryInstruction (含默认回推当前会话提示)"]
    C --> D["DSH Agent 调用 lobster_schedule(action=create)"]
    D --> E{"delegationDepthOf > 0 ?"}
    E -- "是" --> E1["拒绝子代理操作定时任务"]
    E -- "否" --> F["Bridge 转发至 Electron Main executeLobsterScheduleTool"]
    F --> G["resolveActiveImScheduleDelivery(coworkSessionId)"]
    G --> H["校验 ActiveImRun + 账号归属 + 按平台规范化 delivery"]
    H --> I["LobsterScheduler 写入 SQLite (delivery_json 静态固化)"]
    I --> J["回执返回含投递目标摘要 -> 模型向用户确认"]

    I -. "定时到期触发" .-> K["dshScheduledTurn.executeDshScheduledTask"]
    K --> L["在隔离的 [定时] 会话运行 Turn (注入通用 scheduledImDeliveryInstruction)"]
    L --> M["提取最终摘要与 MEDIA 文件"]
    M --> N{"delivery.mode === announce ?"}
    N -- "是" --> O["校验账号归属 -> DshChannelsBridge.sendProactiveMessage"]
    O --> P["推送至原 IM 对话/话题 + 记录 deliveryStatus"]
    N -- "否" --> Q["仅保留在桌面 [定时] 会话与运行历史"]
```

### 4.2 全 8 大 IM 平台投递路由规范化矩阵

新增独立纯逻辑模块 `src/main/im/imScheduledDelivery.ts`（与 `popoScheduledDelivery.ts` 协作，避免继续膨胀 `dshHostBridgeWiring.ts` 和 `dshImInboundHandler.ts`）。

给定活跃入站事件 `event: DshImInboundEvent`（其中 `instanceId = inboundBot(event)`），`buildImOriginScheduleDelivery(event)` 按下表生成 `ScheduledTaskDelivery`：

| 平台 (`RetainedImPlatform`) | `delivery.channel` | `delivery.accountId` | `delivery.to` 规范化规则 | 对应 Driver 主动推送机制与注意事项 |
| --- | --- | --- | --- | --- |
| `feishu` | `feishu` | `instanceId` | 若 `readFeishuThread(event)` 存在且有 `replyToMessageId`，格式化为 `formatFeishuReplyRoute({ chatId, threadId, replyToMessageId })`；否则为 `event.chatId`（私聊/普通群原生 `oc_...` 或 `ou_...`） | `dshChannelsBridge.ts` 解析话题锚点为 `replyToMessageId` + `replyInThread`，`feishu.mjs` 调 `/reply` 或 `?receive_id_type=...` 推送；若飞书话题事件罕见缺少 `replyToMessageId`，回退到 `imStore.getConversationReplyRoute` 查找缓存锚点，仍缺失则降级为群主频道 `event.chatId` 并记录 warn 日志 |
| `weixin` | `openclaw-weixin` | `legacyWeixinAccountId(instanceId)`（仅当 `instanceId !== 'default'` 时设置，避免单实例冗余） | 保留原始大小写 `event.chatId` | `weixin.mjs` 通过 `DirectRecipientStore` 读取最近缓存的 `context_token` 推送；若 token 失效返回错误，沿用 `hasRunDeliveryFailure` + 桌面重发恢复 |
| `dingtalk` | `dingtalk-connector` | `instanceId` | 保留原始大小写 `event.chatId`（`cid...` 群/私聊会话 ID 或 `staffId`） | 定时触发无 `sessionWebhook`，`dingtalk.mjs` 的 `cardRoute` 通过 `DirectRecipientStore` 将私聊 `cid` 还原为 `senderStaffId` 走 `oToMessages/batchSend`，群聊走 `groupMessages/send` |
| `wecom` | `wecom` | `instanceId` | 保留原始大小写 `event.chatId` | AI Bot WS 模式在 `req_id` 过期后自动降级到 `aibot_send_msg`；自建应用走 `cgi-bin/message/send`；Webhook 模式走配置地址 |
| `qq` | `qqbot` | `instanceId` | **群聊必须带前缀**：`event.chatType === 'group'` 时为 `group:${event.chatId}`；私聊为 `event.chatId` | `qq.mjs` 无 `replyContext` 时依据 `/^group:/i` 决定 `/v2/groups/` 或 `/v2/users/`；无 `msg_id` 主动消息受官方配额/权限约束 |
| `telegram` | `telegram` | `instanceId` | `event.chatId`（Forum Topic 入站时 driver 已拼好 `${chatId}:topic:${topicId}`） | `telegram.mjs` 的 `telegramTarget()` 原生解析 `:topic:` 并附带 `message_thread_id` 推送回原话题 |
| `discord` | `discord` | `instanceId` | `event.chatId`（DM channelId / 频道 ID / Thread ID） | `discord.mjs` 统一投递到 `/channels/{chatId}/messages` |
| `popo` | `moltbot-popo` | `instanceId`（完整 ID，防多实例 8 位前缀冲突） | `event.chatId`（群聊为纯数字群号，私聊为用户账号） | `popo.mjs` 的 `popoReceiver()` 统一解析接收方；群内原生 `@` 继续走 `popoAtUids` + `scheduledPopoMessage` |

> **单实例 vs 多实例 `accountId` 原则**：
> - 对多实例平台（非 `weixin`），若 `instanceId && instanceId !== 'default'`，写入完整 `instanceId`；若为 `'default'`，省略 `accountId`（与现有单实例行为一致，避免旧配置不匹配）。
> - `channel-registry.mjs` 的 `resolveChannelInstanceEntry` 已原生支持“完整 ID 精确匹配 -> 前缀匹配 -> 唯一运行实例兜底”。

### 4.3 `lobster_schedule` 工具 Schema 与执行器改动

#### 1) 工具 Schema（`dsh-bundles/lobsterai-host/plugins/host-tools.mjs`）
在 `BUILTIN_HOST_TOOL_SPECS` 的 `lobster_schedule.inputSchema.properties` 中新增：

```js
deliveryTarget: {
  type: 'string',
  enum: ['current_chat', 'desktop'],
  description: '结果投递位置（可选）。在 IM 对话中创建任务省略时默认 current_chat（自动推送回当前 IM 对话/群）；若用户要求仅留在客户端不推送 IM，传 desktop。修改任务省略时保留原投递设置。',
},
```

同步在 `createBridgeTool` 的 `execute()` 中为 `lobster_schedule` 增加委派子 Agent 守卫：

```js
if (toolName === 'lobster_schedule' && exec.agent && delegationDepthOf(exec.agent) > 0) {
  throw new Error('Delegated subagents cannot create, modify, or list scheduled tasks.');
}
```

#### 2) 桥接端口与解析逻辑（`src/main/libs/dsh/dshHostBridgeWiring.ts` & `dshBootstrap.ts`）
- 在 `src/main/im/imScheduledDelivery.ts` 中定义：
  - `LobsterScheduleDeliveryTarget`（`as const` 对象 + 同名类型）；
  - `ResolveActiveImScheduleDelivery = (sessionId: string) => ActiveImScheduleDelivery | undefined`，其中返回 `{ delivery: ScheduledTaskDelivery; platform: RetainedImPlatform; chatType: 'direct' | 'group'; isTopic?: boolean }`；
  - `resolveScheduleToolDelivery(params)`：集中处理 `action`（`create` / `update`）、`args.deliveryTarget`、`args.popoGroup`、`args.popoAtUids`、活跃 IM 路由、以及 `existing?.delivery` 之间的完整状态转移，保证纯函数可单测；
  - `formatScheduleDeliverySummary(delivery)`：供 `formatScheduledTaskLine` 输出可读投递去向（同时在 `create` 命中微信 / QQ 主动推送时可附带简短可靠性提示）。
- `wireDshHostBridge` 与 `DshBootstrap` 新增 `resolveActiveImScheduleDelivery` 回调（由 `main.ts` 委托给 `imInboundHandler?.resolveActiveImScheduleDelivery(sessionId)`），保留 `resolvePopoScheduleGroup` 供 POPO 跨群/群内 `@` 场景复用。

#### 3) `DshImInboundHandler` 活跃路由解析（`src/main/im/dshImInboundHandler.ts`）
- 新增 `resolveActiveImScheduleDelivery(sessionId: string)`：
  - 遍历 `this.conversations.values()`，匹配 `activeRun?.sessionId === sessionId && !activeRun.interrupted && activeRun.dispatchedToRuntime`；
  - 取 `event = activeRun.events[activeRun.events.length - 1]`，`instanceId = inboundBot(event)`；
  - 复核账号归属 `canUseAutomationSource(this.deps.coworkStore, imAutomationSourceId(platform, instanceId))`；
  - 对飞书话题群，若 `readFeishuThread(event)` 缺少 `replyToMessageId`，尝试从 `imStore.getConversationReplyRoute` 补全已缓存的 `replyToMessageId`；
  - 调用 `buildImOriginScheduleDelivery({ ...event, instanceId })` 返回标准路由。

### 4.4 Prompt 指导泛化（入站创建期 + 定时触发期）

1. **IM 入站创建期（`src/main/im/imScheduledDelivery.ts` + `dshImInboundHandler.ts`）**：
   - 在 `dshImInboundHandler.ts` L1097-1098 中，对所有保留 IM 平台追加简短的 `imScheduleInstruction(latestEvent)`：
     - 告知模型：当用户在该对话请求创建定时提醒或周期任务时，调用 `lobster_schedule`，结果会**默认自动推送回当前对话**（无需配置 webhook 或额外发送工具）；只有用户明确要求“仅留在桌面客户端/不要发到这里”时才传 `deliveryTarget="desktop"`；`prompt` 字段只写到期后要执行的任务内容本身。
     - 当 `platform === RetainedImPlatform.Popo` 时，继续拼接原有的 `popoScheduleInstruction(latestEvent)`（支持 `popoGroup` 和 `popoAtUids`）。
2. **定时任务触发执行期（`src/main/im/imScheduledDelivery.ts` + `src/main/libs/dsh/dshScheduledTurn.ts`）**：
   - 将 `dshScheduledTurn.ts` L335-336 从“仅 `popoGroup` 注入 `imDeliveryInstruction`”扩展为：
     - 当 `task.delivery.mode === DeliveryMode.Announce && task.delivery.channel && task.delivery.to` 时，解析 `platform = PlatformRegistry.platformOfChannel(task.delivery.channel)`；
     - 注入 `scheduledImDeliveryInstruction(platform, task.delivery)`：
       - 说明最终回复将由 LobsterAI 自动推送到对应的 IM 渠道，直接写出结果正文即可，无需寻找发消息工具；
       - 若该平台支持文件/图片投递（`canDeliverImFiles(platform)`），简短说明可使用 Markdown 相对路径链接或 `MEDIA:./path` 附带交付文件；
       - 若命中 `popoGroup`，拼接现有的 `scheduledPopoInstruction(task.delivery)` 规则。

### 4.5 桌面端编辑态与规范化修复

1. **多实例渠道回显（`src/renderer/components/scheduledTasks/utils.ts`）**：
   - 在 `channelOptionMatchesSelection(option, channelValue, accountId)` 中，当 `option.accountId` 与 `accountId` 不完全相等时，除现有 POPO `filterAccountId` 匹配外，补充唯一前缀兼容：
     - 支持 `accountId.startsWith(option.accountId)`（例如表单选项是 8 位短 ID，任务里存的是完整 UUID）或 `option.filterAccountId === accountId`；
     - 为避免 8 位前缀极端撞车，建议顺手核查 `listScheduledTaskChannels` 对非 POPO 多实例也可检查是否存在前缀碰撞（与 `helpers.ts` L112-113 对 POPO 的处理保持一致，存在碰撞时使用完整 `instanceId`）。
2. **QQ 群目标规范化保留前缀（`src/main/ipcHandlers/scheduledTask/handlers.ts`）**：
   - 在 `normalizeImAnnounceDeliveryTo` 中增加 QQ 群特判：
     ```ts
     if (platform === RetainedImPlatform.QQ && parsed.peerKind === ImPeerKind.Group) {
       return `${ImPeerKind.Group}:${parsed.peerId.trim()}`;
     }
     ```
   - 同步确认 `conversationOptionMatchesValue`（`src/renderer/components/scheduledTasks/utils.ts`）能正确匹配 `group:<openId>` 与下拉选项（现有逻辑已比较 `optionId === value` 及 `parseImConversationId(optionId).peerId === value`，需补充针对 `group:<openId>` 的单测）。

---

## 5. 边界情况

| 场景 | 处理方式 |
| --- | --- |
| IM 对话中同时传 `deliveryTarget="desktop"` 和 `popoGroup` / `popoAtUids` | 工具层直接报错（参数冲突），不静默忽略任意一方，引导模型修正参数 |
| 桌面端会话中模型误传 `deliveryTarget="current_chat"` | 因无活跃 `ActiveImRun`，返回明确错误，提示当前不是 IM 对话，应改传 `desktop` 或在桌面表单手动指定渠道 |
| 用户在桌面客户端打开历史 IM 同步会话并让 Agent 创建定时任务（省略 `deliveryTarget`） | 无活跃 `ActiveImRun`，默认落库 `{ mode: 'none' }`，避免在电脑上调试意外向 IM 群刷屏 |
| 群里多个成员先后发消息、或同一会话刚被新消息打断（`activeRun.interrupted === true`） | `resolveActiveImScheduleDelivery` 严格要求 `!activeRun.interrupted && activeRun.dispatchedToRuntime`，已中断轮次返回 `undefined`，不会把路由串给旧事件 |
| 飞书话题群消息缺少 `replyToMessageId` | 优先从 `imStore.getConversationReplyRoute` 回读缓存锚点；仍缺失时降级为普通群 `chatId` 并记录 `console.warn`，不阻塞创建 |
| 微信 `context_token` 过期或用户长时间未与机器人互动导致定时推送失败 | `dshScheduledTurn` 记录 `deliveryStatus = 'not-delivered'` 与 `deliveryError`，桌面端 `[定时]` 会话保留完整结果并触发既有微信投递失败提示与一键重发 |
| 钉钉实例仅配置了群 Webhook 未配置 OpenAPI 凭证，或私聊用户尚未存入 `DirectRecipientStore` | 沿用 `dingtalk.mjs` 既有逻辑：群 Webhook 自动走 `this.config.webhookUrl`；私聊入站时已自动写入 `DirectRecipientStore`，若仍发送失败则标记 `not-delivered` 并在桌面留痕 |
| QQ 机器人无主动消息权限或触达月度/日度主动消息配额上限 | `qq.mjs` 返回 HTTP 错误，`dshScheduledTurn` 标记 `deliveryStatus = 'not-delivered'` 并记录错误，桌面端保留完整执行结果 |
| 多账号切换后原账号创建的 IM 定时任务触发 | `dshScheduledTurn.ts` L365 已有 `canUseAutomationSource(store, imAutomationSourceId(...))` 校验，拒绝跨账号推送并记录 `not-delivered` |
| IM 机器人实例被禁用或删除后定时任务触发 | `channel-registry.mjs` 抛出 `IM channel instance ... is not running`，`dshScheduledTurn` 捕获并记为 `not-delivered`，任务本身执行结果仍完整留在桌面端 |
| 委派子 Agent（subagent）尝试调用 `lobster_schedule` | 在 `host-tools.mjs` 通过 `delegationDepthOf(exec.agent) > 0` 直接拒绝，保护任务列表不被后台子代理意外篡改 |
| 手机远控（`remoteRequestId`）触发 `lobster_schedule` | 维持现有 `evaluateDshToolApproval` 与桥接层只读限制，仅允许 `list`，拒绝所有写操作 |
| 已存在旧任务（此前在 IM 创建但 `delivery.mode === 'none'`） | **不做自动回填迁移**（避免旧任务突然开始给群发消息造成惊吓），用户可在桌面端表单或对话中显式 `update` 开启推送 |

---

## 6. 涉及文件

### 核心改动
- `src/main/im/imScheduledDelivery.ts`（**新增**）：`LobsterScheduleDeliveryTarget` 常量、全 8 平台 `buildImOriginScheduleDelivery`、`resolveScheduleToolDelivery`、投递摘要格式化、通用入站与执行期 `imDeliveryInstruction` 生成器。
- `src/main/im/popoScheduledDelivery.ts`：与 `imScheduledDelivery.ts` 协作复用，保持 POPO 群校验与原生 `@` 逻辑清晰不变。
- `src/main/im/dshImInboundHandler.ts`：新增 `resolveActiveImScheduleDelivery(sessionId)`；对所有保留 IM 平台注入通用 `imScheduleInstruction`。
- `src/main/libs/dsh/dshHostBridgeWiring.ts`：接入 `resolveActiveImScheduleDelivery`，在 `executeLobsterScheduleTool` 中调用 `resolveScheduleToolDelivery`，在 `formatScheduledTaskLine` 中输出投递摘要。
- `src/main/libs/dsh/dshBootstrap.ts`、`src/main/main.ts`：透传 `resolveActiveImScheduleDelivery` 回调。
- `dsh-bundles/lobsterai-host/plugins/host-tools.mjs`：`lobster_schedule` schema 增加 `deliveryTarget` 字段，增加 `delegationDepthOf` 子代理守卫。
- `src/main/libs/dsh/dshScheduledTurn.ts`：将定时执行期 `imDeliveryInstruction` 从仅限 `popoGroup` 泛化为所有 `announce` IM 投递任务。
- `src/main/ipcHandlers/scheduledTask/handlers.ts`：修复 `normalizeImAnnounceDeliveryTo` 保留 QQ 群 `group:` 前缀。
- `src/main/ipcHandlers/scheduledTask/helpers.ts`：对非 POPO 多实例与 POPO 对齐前缀碰撞保护（若前缀冲突则回退完整 `instanceId`）。
- `src/renderer/components/scheduledTasks/utils.ts`：扩展 `channelOptionMatchesSelection` 支持全量 `instanceId` 与 8 位短 `accountId` 匹配。
- `src/main/i18n.ts`：补充新增错误文案与投递摘要的 `zh` / `en` 词条。

### 测试文件
- `src/main/im/imScheduledDelivery.test.ts`（**新增**）：覆盖 8 大平台私聊/群聊/话题路由构造、`create`/`update` 全组合策略、参数冲突与回执摘要。
- `src/main/im/dshImInboundHandler.test.ts`：验证活跃 IM 轮次解析路由、中断后返回 `undefined`、跨账号拒绝、全平台入站 `imDeliveryInstruction` 注入。
- `src/main/libs/dsh/dshHostBridgeWiring.test.ts`：验证 IM 来源默认绑定、`deliveryTarget="desktop"` 显式关闭、`update` 省略保留原投递、无活跃 IM 时传 `current_chat` 报错、POPO 兼容。
- `src/main/libs/dsh/dshScheduledTurn.test.ts`：验证通用 `announce` 任务注入 `imDeliveryInstruction` 并调用 `sendProactiveMessage`。
- `src/main/ipcHandlers/scheduledTask/handlers.test.ts`：验证 QQ 群 `group:` 前缀在保存规范化后不被剥离。
- `src/renderer/components/scheduledTasks/utils.test.ts`：验证非 POPO 多实例完整 `instanceId` 在 `channelOptionMatchesSelection` 与 `conversationOptionMatchesValue` 中正确回显。
- `dsh-bundles/lobsterai-host/` 相关单测（或 `tests/` 下 host-tools 测试）：验证 `delegationDepthOf > 0` 拦截 `lobster_schedule`。

---

## 7. 验收标准

### 7.1 自动化测试与静态检查
- `npm test` 全部通过（重点覆盖上述 7 个测试文件及 `dshPrivateScheduledDelivery.test.ts`、`popoScheduledDelivery.test.ts`）。
- `npm run compile:electron` 与 `npx tsc` 无类型错误。
- 对改动文件执行 ESLint CI 命令（`--max-warnings 0`）无 error 与 warning。
- 涉及 `dsh-bundles/lobsterai-host/plugins/host-tools.mjs` 改动，按 `AGENTS.md` 执行 `npm run dsh:upgrade-check` 确保 DSH host bundle 守卫完好。

### 7.2 端到端功能验收
1. **私聊闭环**：在飞书 / 微信 / 钉钉 / Telegram 等至少 2 个 IM 平台私聊发送“2 分钟后提醒我喝水”，检查：
   - 工具回执及模型回复中明确告知将推送回当前对话；
   - 桌面「定时任务」页看到新任务，投递渠道、实例与目标会话均正确回显；
   - 到点后桌面 `[定时]` 会话和原 IM 私聊均收到提醒。
2. **群聊与话题闭环**：在飞书话题群或普通群、QQ 群、POPO 群发起定时任务，验证到点后精准推回原群/原话题（POPO `@` 成员照常生效）。
3. **显式仅桌面闭环**：在 IM 中说“2 分钟后帮我统计一下，结果留客户端别发这里”，验证落库 `delivery.mode === 'none'` 且到点不推 IM。
4. **桌面端编辑与修改闭环**：
   - 在 IM 中说“把刚才的任务改成 5 分钟后”，验证原 IM 投递目标未丢失；
   - 在桌面端打开该任务编辑表单，渠道/机器人实例/会话均正确选中，修改标题保存后再次触发仍能正常推回原 IM。
5. **桌面发起隔离**：在桌面客户端打开某历史 IM 会话直接发消息创建定时任务，验证默认 `delivery.mode === 'none'`，不会向该 IM 推送消息。
