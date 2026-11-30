# DSH 上下文窗口一致性与超限压缩恢复设计文档

## 1. 概述

### 1.1 问题

用户在使用 LobsterAI 套餐模型（如 `deepseek-flash`，对应 DeepSeek V4.1 Flash，套餐目录默认上下文窗口 400K、可选滑块最高 1M）进行长对话或提交较大材料时，出现以下异常体验：

1. 对话耗时数分钟并消耗积分后，界面直接弹出裸英文报错：`pi-ai detected context overflow for model "deepseek-flash"`；
2. 用户在原会话继续追问简短问题（如“出了什么问题”），依然耗时超过 1 分钟、消耗数积分，并再次报完全相同的错误，会话进入死循环；
3. 界面中未直接看到自动压缩过程或失败原因（自动压缩记录折叠在“耗时”栏内），用户误以为未触发自动压缩，也无法判断下一步应如何恢复；
4. 切到更大上下文模型后立刻执行手动 `/compact` 时，摘要请求仍沿用旧模型而继续失败。

### 1.2 根因

基于 `dsh-bundles/lobsterai-host` 与内嵌 DSH 运行时（`0.2.2-rc.5` / `@earendil-works/pi-ai@1.7.0`）的源码排查与本地实机复现，问题由以下 5 个相互作用的缺陷导致：

1. **会话级动态窗口在适配器内部分裂**：
   - `dsh-bundles/lobsterai-host/plugins/model-bridge.mjs` 仅在 `piProvider.streamSimple` 内部按会话覆盖 `effectiveModel.contextWindow`；
   - `PiAiAdapter.resolveModel`、`PiAiAdapter.prepareCall` 与 `PiAiAdapter.streamWithSnapshot` 中传给 `toStreamChunks(events, model.contextWindow, ...)` 的窗口均读取静态目录值（如 400K）；
   - 结果：当会话通过滑块选择了 1M（或大于目录默认值的档位）时，上游正常返回 HTTP 200 `stop` 与完整正文（例如 410K 输入），客户端仍按 400K 触发 `pi-ai` 的 `isContextOverflow` 静默溢出判定，将已扣费的完整回复直接丢弃，随后的自动压缩摘要也被同一规则判死；反之，会话切小窗口时，步前压缩也无法按更小窗口及时触发。
2. **`agent/pre-step` 无法看到完整待发请求，且整包超窗缺乏发送前拦截至损**：
   - DSH 的 `agent/pre-step` 执行于新消息写入 `session` 与首轮 `request/header` 记录之前，首轮看不到工具定义与完整组装后的消息；
   - 当本轮单次加入超大材料（或工具结果累计/中文 token 被 `dsh-token-meter` 的 4 字符/token 低估、或工具表变更导致 `tokenMeter` 丢弃 `anchor.usage` 退回纯估算）使整包超窗时，请求仍被发往模型；
   - 对 400K 默认窗口而言，`pi-ai` 的 `clampMaxTokensToContext` 还会将超窗请求的 `max_tokens` 静默压成 `1`，导致模型返回 `finish_reason: "length"` 与零输出，触发溢出并白白消耗费用。
3. **自动恢复与手动 `/compact` 缺少统一摘要入口，且超窗摘要存在死锁**：
   - 自动恢复走 `agent/request-error`，手动 `/compact` 走 `compactNow()`（位于 `runMaintenance` 中，既不触发 `agent/pre-step` / `agent/request-error`，也没有 `ctx.agents.currentInitiator()`）；
   - `dsh-compaction-basic` 的 `context-overflow` 恢复与 `/compact` 均调用 `selectCompactableRange(session, measurement, 0)`，将几乎全部超窗历史原样叠加 `COMPACTION_INSTRUCTION` 发给同一模型，导致摘要请求本身再次超窗死锁；
   - 当旧历史压完后剩余单轮输入仍超窗（例如第 1 轮 9K 压成 108 token，第 2 轮单条消息仍 426K）时，`replaceGeneration` 前进即触发重试，白白再次发送超长请求；
   - 切到更大窗口模型后立刻手动 `/compact`，原生 `summarizeWithLlm` 优先读 `session.requestHeader()?.config`（旧模型）而非 `agent.model.current()`（新模型），导致仍然失败。
4. **摘要调用未按模型能力降思考档位**：
   - `summarizeWithLlm` 未传 `reasoningEffort`，在 `lobster-model-bridge` 中会回落到服务端 `thinkingConfig.defaultLevel`（如 `high`）。实测主对话显式 `thinking: "off"` 时，摘要实际发出 `thinking: "high"`；叠加 `cordis.patch.yml` 中 `headroomTokens: 8192` 隐式锁定的 `maxTokens: 8192`，既拖慢耗时、增加积分，也易因思考 token 耗尽 8192 导致截断失败。
5. **错误透出丢弃结构化错误码与恢复上下文**：
   - `dshRuntimeAdapter.ts` 的 `extractTurnEndError` 仅提取 `reason.error.message`，丢弃了 `code: 'CONTEXT_WINDOW_EXCEEDED'`，且未关联本轮自动压缩的失败/已压缩状态；
   - `src/common/coworkErrorClassify.ts` 未匹配 `context overflow` 文案，导致裸英文 `pi-ai detected context overflow for model "..."` 直接展示给用户，而自动压缩记录被折叠在“耗时”栏中。

### 1.3 目标与非目标

#### 目标

- **零 DSH 运行时补丁**：首版全部通过 DSH 原生 Cordis 扩展点落地于 `dsh-bundles/lobsterai-host/`、主进程与渲染层，不新增 `scripts/dsh-patches/`，保持 DSH 升级低成本；
- **窗口单一事实来源**：以“服务端授权的路由能力 + 当前会话有效选择”为准，统一驱动请求发送、步前压缩、溢出恢复、手动 `/compact` 与界面进度展示；
- **发送前整包预检与防死锁恢复**：在发出上游 HTTP 前核算完整请求，阻断必败请求与无效重试；通过继承 `BasicCompactionEngine` 统一自动/手动摘要入口并支持分段摘要；
- **摘要降思考提速控费**：按模型声明的思考能力为 `purpose: 'compaction'` 选择最低可用思考档位；
- **错误卡清晰可操作**：保留 `CONTEXT_WINDOW_EXCEEDED` 结构化错误码，在错误卡上直接展示可读中文原因（区分“摘要失败”与“已压缩，但本次输入仍超窗”）与建议操作。

#### 非目标

- 首版**不修改** `vendor/dsh-runtime/` 或新增 `dsh-token-meter` / `dsh-llm-pi-ai` 补丁；
- 首版**不全局上调** `compaction-basic` 的 `maxTokens`（维持 8192）与 `maxOverflowRetries`（维持 1），待摘要降思考后基于真实长中文、工具结果与小窗口模型数据再评估是否调整；
- 不对未知第三方代理放宽 `pi-ai` 溢出检查，绝不将未经确认完整处理的响应或可疑摘要写回会话历史。

---

## 2. 用户场景

### 场景 1：套餐模型滑块调大到 1M，会话上下文越过目录默认 400K

- **Given** 用户使用套餐模型 `deepseek-flash`（目录默认 400K，服务端授权可选档位 `[400K, 600K, 800K, 1M]`），并在当前会话将上下文长度调至 1M。
- **When** 对话累计输入达到 410K，上游模型正常返回 HTTP 200、`stop` 与完整正文。
- **Then** 客户端不触发 400K 步前压缩，不误判为 `CONTEXT_WINDOW_EXCEEDED`，正常保留并展示本轮回复；继续追问与手动 `/compact` 均按 1M 窗口运行。

### 场景 2：保持默认 400K，单轮粘贴或展开超大材料（如 426K）

- **Given** 用户使用默认 400K 窗口，旧历史约 9K，本轮一次性提交约 426K 材料。
- **When** 请求组装完成准备发送。
- **Then** 发送前整包预检在本地拦下超窗请求（不发出必然失败的上游 HTTP、不压成 `max_tokens: 1`），自动压缩旧历史后重新核算整包；确认本轮材料自身仍超 400K 时不再盲目重试，直接展示中文错误卡说明“已压缩历史，但本轮输入仍超出当前窗口”，提示调大上下文长度、拆分材料或改由助手分段读取文件。

### 场景 3：长对话在默认 400K 附近累计超窗，触发自动恢复或手动 `/compact`

- **Given** 多轮长中文对话或工具结果累计超过 400K（含因工具表变化导致 `tokenMeter` 退回估算后触发上游或预检超限），或用户点击“压缩上下文”触发手动 `/compact`。
- **When** 自动溢出恢复或手动 `/compact` 执行摘要。
- **Then** 两者进入统一的 `BasicCompactionEngine` 子类 `summarize()`，使用显式 `agent.session.id` 解析窗口；当待摘要历史超出单次摘要安全预算时自动分段（Map-Reduce）生成最终检查点，不再触发摘要死锁；压缩时思考档位自动按模型能力降至最低支持档位。

### 场景 4：切到更大上下文模型后立刻执行手动 `/compact`

- **Given** 会话在 400K 模型上接近或超出上限，用户在界面切换到 1M 模型，尚未发送新消息。
- **When** 用户立即执行手动 `/compact`。
- **Then** 共享摘要入口识别当前已选新模型窗口大于旧模型且处于手动压缩场景，使用新模型执行摘要并成功提交检查点。

### 场景 5：默认 400K 套餐会话因估算误差轻微擦线（如 406K），上游正常返回完整答案

- **Given** 用户停留在 `deepseek-flash` 默认 400K 预算，实际请求经上游 1M 能力正常处理并返回 HTTP 200 `stop` 与完整正文（例如 406K）。
- **When** 响应结束。
- **Then** 因 406K 仍在服务端明确授权的 1M 能力上限内，客户端保留本轮已扣费的有效回复并记录真实用量，在下一步前按 400K 预算触发自动压缩。

### 场景 6：未知第三方代理发生静默超窗

- **Given** 用户配置了无服务端 `contextWindows` 授权档位的自定义第三方代理，配置窗口为 200K。
- **When** 响应报告输入超过 200K。
- **Then** 保持原有严格溢出判定，不放大窗口上限，不盲目接受可能被截断的响应或摘要写入历史。

---

## 3. 功能需求

### FR-1：统一窗口解析与授权上限边界

- 在 `lobster-model-bridge` 中建立单一窗口解析逻辑，严格区分两个语义值：
  - **`sessionWindow`（会话有效预算）**：按 `contextWindowOverride > contextWindowSelection(服务端 contextWindows 匹配或 user-context 解析) > 模型默认 contextWindow` 解析，决定步前压缩阈值、整包发送前预检、`request/context` 投影和界面展示；
  - **`authorizedCeiling`（服务端授权能力上限）**：仅取 `max(model.contextWindow, ...(model.contextWindows 中服务端显式下发的有效档位))`。无 `contextWindows` 的普通模型/自定义代理严格满足 `authorizedCeiling === model.contextWindow`，**绝不**从外部官方规格或无授权目录放大。
- `adapter.resolveModel` 与 `adapter.prepareCall` 必须返回当前会话的 `sessionWindow`（优先显式会话上下文，其次活跃 `currentInitiator()`，无会话上下文时回退模型默认窗口），使 `compaction-basic` 的压力检查与 `agent-loop` 写入的 `request/context` 保持一致。
- 传递给底层 `PiAiAdapter` 的模型 `contextWindow` 使用 `authorizedCeiling`，确保：
  - 已获准 1M 的会话不会在 `toStreamChunks` 被目录默认 400K 误杀；
  - 400K 套餐会话略微擦线（`sessionWindow < 实测 <= authorizedCeiling`）时不会被 `pi-ai` 的 `clampMaxTokensToContext` 压成 `max_tokens: 1`，也不会丢弃服务端正常 `stop` 返回的完整正文；
  - 未知代理（`authorizedCeiling === model.contextWindow`）保持严格校验。

### FR-2：`llm/stream` 整包发送前预检与零无效重试

- 在 `lobster-model-bridge` 的 `llm/stream` 中间件中，于真正发起上游 HTTP 请求前核算整包估算 token：
  - 计入全部 `options.messages`（系统提示词、历史、本轮新消息与展开的附件文本）、`options.tools` schema，以及当前请求预留输出预算；
  - 估算函数采用 CJK/ASCII 区分的校准密度，同时交叉参考会话最近观测到的真实 `prompt_tokens`（在工具表变更或 `requestHeader` 重置导致 `tokenMeter` 丢锚点时提供保护），并保持写实下界口径避免误杀正常未超窗请求。
- 当 `purpose !== 'compaction'` 且整包明显超过 `sessionWindow` 时，本地直接产出结构化 `CONTEXT_WINDOW_EXCEEDED` 失败（0 次上游 HTTP），交由压缩引擎恢复；
- 压缩完成后重试再次进入预检，若整包仍超过 `sessionWindow`（例如单条用户材料本身已超窗），本地直接失败并携带明确的结构化原因标识，不再发送注定失败的 HTTP 请求。

### FR-3：继承 `BasicCompactionEngine` 统一自动与手动摘要入口

- 在 `dsh-bundles/lobsterai-host/` 中实现 `LobsterCompactionEngine extends BasicCompactionEngine`，替换 `preset-lobsterai` 隔离 `compaction` 组内的 `@deepseek-ai/dsh-compaction-basic`。
- 在统一入口中使用显式 `agent.session.id`（不依赖手动 `/compact` 时为空的 `currentInitiator()`）解析当前会话的 `sessionWindow` 与模型上下文。
- 覆写 `summarize(input, agent, signal)`：
  - **分段摘要（Map-Reduce）**：当待摘要 `input`（含 system + tools + 选中历史 + 压缩指令）估算超过单次摘要安全输入预算（如 `sessionWindow` 扣除摘要输出与安全余量）时，自动按工具配对边界将消息切分为多个安全片段（若单条文本消息本身超长，则在保留首尾关键上下文的前提下按段落/字符块切分），逐段滚动生成合并检查点，并返回符合 `SummaryResult` 契约的最终摘要（多步合并时省略 `llmStreamCall: true`）；
  - **模型切换摘要路由**：
    - `agent/request` 切到**更小窗口**模型时的切换压缩：保持 DSH 原约定，用旧路由模型摘要；
    - 手动 `/compact` 或溢出恢复且 `agent.model.current()` 已切换到**更大窗口**（或新选择）模型时：使用当前已选模型执行摘要，避免继续向旧 400K 模型发送超窗摘要请求；
  - **保留 DSH 原生事务与取消**：继续复用 `BasicCompactionEngine` 的 `compaction/start`、`compaction/summary`、`compaction/end`、表层稳定性校验、缩减校验与 `AbortSignal` 取消语义。
- 在 `compactIfNeeded` 的溢出恢复路径中，确认表层确实取得有效缩减且预期可放进 `sessionWindow` 才允许重试；若压完后单轮不可分材料仍超窗，记录清晰状态并终止重试。

### FR-4：摘要请求按模型能力自动降思考档位

- 在 `lobster-model-bridge`（`model-bridge-helpers.mjs`）和/或 `LobsterCompactionEngine.summarize()` 中，针对 `purpose === 'compaction'`：
  - 若模型声明了 `thinkingConfig.options` 或 `thinkingLevelMap`，从低到高选取首个**被该模型明确支持**的档位：`off > minimal > low`（对强制思考模型如仅支持 `high`/`max` 的模型，回落到其最低支持档位，绝不发送非法档位）；
  - 不继承主对话的 `high`/`max`，也不因 `summarizeWithLlm` 省略 `reasoningEffort` 而隐式落回服务端默认的 `high`；
  - 保持主对话的思考强度设置完全不受影响。

### FR-5：步前压缩补强与估算回退覆盖

- 在 `LobsterCompactionEngine` 中，使步前压力检查（`agent/pre-step`）同时计入当前待入队 `messages` 的估算值（含 CJK 密度校正），在多轮会话即将因本轮大输入超窗前主动压缩旧历史，减少进入 `llm/stream` 预检拦截或溢出恢复的概率；
- 当 `requestHeader`（如 `lobster-tool-disclosure` 解锁工具）变化导致 `tokenMeter` 丢弃 `anchor.usage` 退回估算时，步前检查与发送前预检均使用 CJK 感知估算并参考 `contextPressure` 最近样本，防止中文长会话因 4 字符/token 低估而漏压。

### FR-6：错误卡直接展示结构化恢复结果（中英文 i18n）

- 主进程 `dshRuntimeAdapter.ts` 保留 `turn/end` 的结构化错误码 `CONTEXT_WINDOW_EXCEEDED`，并结合本轮观察到的 `compaction/start`、`compaction/summary`、`compaction/end` 事件与预检标识，区分至少三种用户可见结论：
  1. **已压缩旧历史，但本轮输入材料仍超出上下文上限**（`compaction_completed_still_oversized` / 预检单轮超窗）：直接告知旧历史已压缩（或无法进一步压缩），本轮单条内容/附件仍超当前窗口，建议调大上下文长度（若模型支持）、拆分内容或让助手分段读取文件；
  2. **自动压缩摘要失败**（`compaction_summary_failed`）：直接告知已尝试自动压缩但生成摘要失败，建议重试手动压缩、切换到更大上下文模型或开启新会话；
  3. **通用上下文超限**（未触发或无具体子因的 `CONTEXT_WINDOW_EXCEEDED` / `pi-ai detected context overflow`）：展示友好中文/英文文案，不再裸露 `pi-ai detected context overflow for model "..."`。
- 原生英文报错与错误码保留在 `CoworkErrorDetail`（技术详情折叠区），供排障复制使用；主错误卡文案直接面向用户展示，无需展开“耗时”猜测压缩是否执行。

---

## 4. 实现方案

### 4.1 统一会话窗口与授权上限解析（`model-bridge`）

涉及文件：`dsh-bundles/lobsterai-host/plugins/model-bridge.mjs`、`dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs`。

1. **新增纯辅助函数 `resolveAuthorizedContextCeiling(rawModel, defaultContextWindow)`**：
   - 计算模型默认窗口 `baseContextWindow`（同现有逻辑，缺省回退 `DEFAULT_CONTEXT_WINDOW`）；
   - 若 `rawModel.contextWindows` 非空，取所有合法项（正整数 `contextWindow`）与 `baseContextWindow` 的最大值作为 `authorizedCeiling`；否则 `authorizedCeiling = baseContextWindow`；
   - 在 `buildResolvedProfile` 中保留：
     - `modelDefaultContextWindows: Map<string, number>`（记录每个模型的默认 `baseContextWindow`）；
     - `modelContextWindows: Map<string, Array<{ id, label?, contextWindow }>>`（已有）；
     - `modelAuthorizedCeilings: Map<string, number>`；
     - 构造传给 `PiAiAdapter` 的 `Model` 对象时，`contextWindow` 填入 `authorizedCeiling`，`maxTokens` 仍按 `baseContextWindow` 合理限制（并在运行时按会话窗口 clamp）。
2. **新增纯辅助函数 `resolveSessionEffectiveContextWindow(spec, modelId, bound)`**：
   - 以 `{ contextWindow: baseContextWindow, contextWindows }` 调用现有 `resolveEffectiveContextWindow`，得到该会话精确的 `sessionWindow`；
   - 无 `bound` 或未设置覆盖时返回 `baseContextWindow`（例如 400K）。
3. **统一 `resolveModel` / `prepareCall` / `stream` 的窗口语义**：
   - 抽取 `resolveSessionIdForMetadata(explicitSessionId)`：优先使用调用方显式传入的 `sessionId`，否则读取 `ctx.get('agents')?.currentInitiator()?.id`；
   - `adapter.resolveModel` 与 `adapter.prepareCall` 拿到 `info` 后，用 `sessionWindow` 覆写 `info.context.contextWindow`，并将 `info.defaultMaxTokens` clamp 至 `<= sessionWindow`；
   - `applySessionContextWindow`（`piProvider.streamSimple` 内部）：
     - 将传给底层 `pi-ai` 协议实现的 `effectiveModel.contextWindow` 设为 `Math.max(sessionWindow, authorizedCeiling)`（对无 `contextWindows` 模型等于 `sessionWindow`，对套餐 1M 可滑档模型等于 `1M`），同时把 `options.maxTokens` 限制在 `sessionWindow` 以内，避免 `clampMaxTokensToContext` 在 400K 擦线时把 `max_tokens` 压成 `1`。

### 4.2 `llm/stream` 整包发送前预检（0 HTTP 止损）

涉及文件：`dsh-bundles/lobsterai-host/plugins/model-bridge.mjs`、`dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs`。

1. **新增纯估算与预检模块（`model-bridge-helpers.mjs` 或独立 `context-preflight-helpers.mjs`）**：
   - **Token 估算 `estimateRequestTokens(options, mode)`**：
     - 遍历 `options.messages`（所有 `text`、`reasoning`、`tool-call`、非文本块 JSON 与文件句柄文本）及 `options.tools`；
     - 区分 ASCII（`Math.ceil(asciiChars / 4)`）与非 ASCII/CJK（写实下界用于 `preflight`：约 `0.65` token/字符；保守值用于 `pre-step`：约 `1.0` token/字符）并叠加消息/块结构开销；
     - 若存在该会话最新 `contextPressure`（从 `ctx.get('tokenMeter')?.contextPressure(session)` 读取，不随 `requestHeader` 变更重置），当会话表层未缩减且估算显著低于 `projectedTokens` 时取更合理下界校正，防范工具表变化后的估算断崖。
   - **输出余量 `reservedOutput`**：
     - 取 `Math.min(requestedMaxTokens ?? modelDefaultMaxTokens ?? 8192, Math.floor(sessionWindow * 0.25))`（上限不吞噬过大输入空间，且保证小窗口模型安全）。
   - **判定规则 `evaluatePreflightBudget({ estimatedInput, reservedOutput, sessionWindow, purpose })`**：
     - 对普通对话请求（`purpose !== 'compaction'`）：当 `estimatedInput + reservedOutput > sessionWindow` 时拦截，直接 yield 一个 `finish` 错误 chunk（`code: 'CONTEXT_WINDOW_EXCEEDED'`，消息携带可识别的本地预检原因标记），**不调用 `next()`，HTTP 请求数为 0**；
     - 对摘要请求（`purpose === 'compaction'`）：仅当 `estimatedInput + Math.min(requestedMaxTokens ?? 8192, 8192) > sessionWindow` 且未在分段内时拦截，避免发出必败的超长摘要请求。
2. **与现有 `empty-stop-guard.mjs` 协同**：
   - 预检通过后才进入 `guardEmptyStopStream(next(), options, ctx.logger)`；
   - **绝不**对未知代理的 `CONTEXT_WINDOW_EXCEEDED` 做“按 `stop + replayState` 强行改成功”的兜底，严格遵循 FR-1 授权上限边界。

### 4.3 共享压缩引擎子类（`compaction-engine.mjs`）

涉及文件：
- 新增 `dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs`（Cordis 插件，导出 `LobsterCompactionEngine extends BasicCompactionEngine`）；
- 新增 `dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs`（零 DSH peer 导入的纯逻辑模块，便于 Vitest 直接单测）；
- 修改 `dsh-bundles/lobsterai-host/package.json`：在 `peerDependencies` 中声明 `"@deepseek-ai/dsh-compaction": "*"` 与 `"@deepseek-ai/dsh-compaction-basic": "*"`；
- 修改 `dsh-bundles/lobsterai-host/cordis.patch.yml`：将 `preset-lobsterai` 隔离 `compaction` 组内的 `compaction-basic` 替换为 `./plugins/compaction-engine.mjs`（保留 `headroomTokens: 8192`，暂不改全局 `maxTokens` 与 `maxOverflowRetries`）。

关键设计：

1. **显式会话窗口解析**：
   - 通过 `agent.session.id` 直接从共享 host state（`resolveSessionContext(ctx, state, agent.session.id)`）与 `model-bridge` 注册的窗口解析辅助获取当前会话精确的 `sessionWindow`，完全不依赖 `currentInitiator()`。
2. **模型切换后的摘要目标路由**：
   - 读取 `selected = agent.model.current()` 与 `routed = agent.session.requestHeader()?.config`；
   - 当存在显式 `summarizationProvider/Model` 配置时优先使用配置；
   - 否则：若处于模型切换压缩（`agent/request` 切向更小窗口），沿用 `routed`（旧模型）以保前缀缓存；若处于手动 `/compact` 或溢出恢复，且 `selected` 与 `routed` 不同且 `selected` 窗口大于 `routed`，使用 `selected`（新模型），彻底修复“切 1M 模型后立刻 `/compact` 仍发给旧 400K 模型”的问题。
3. **共享 `summarize(input, agent, signal)` 分段摘要（Map-Reduce）**：
   - 计算当前摘要输入估算 `estimateSummaryInputTokens(input)` 与单次摘要安全输入上限 `safeChunkBudget = Math.max(4096, Math.floor(sessionWindow * 0.7) - summaryMaxTokens)`；
   - **快速路径**：若 `estimated <= safeChunkBudget`，直接走单次摘要调用（复用会话 system prompt + tools + 历史前缀，完整保留 KV cache 与 `llmStreamCall: true`）；
   - **分段路径**（单次放不下，或单次摘要因 `CONTEXT_WINDOW_EXCEEDED` 失败时触发）：
     1. 保持首条 `system` 消息不变，将 `input.messages` 其余部分按**工具调用/结果配对完整边界**切分为多个块，使每块加上前序累计摘要与指令严格 `<= safeChunkBudget`；
     2. 若某单条纯文本 `user`/`tool` 消息自身超过 `safeChunkBudget`，将其文本按段落边界切分为若干子块分别提取要点；
     3. 按顺序滚动摘要：`chunk 1 -> S1`，`[S1, chunk 2] -> S2`，…，最终输出严格符合 DSH 8 段 Markdown 结构的统一检查点，不带 `llmStreamCall: true`（符合 DSH `SummaryResult` 多步摘要分支约定）；
     4. 每步均透传 `signal`，用户取消时立刻中止，不浪费多余调用。
4. **避免压后无解仍盲目重试**：
   - 在 `agent/request-error` 或 `compactIfNeeded('context-overflow')` 完成后，使用与 `llm/stream` 一致的整包估算重新核算“压缩后当前 surface + tools + 预留输出”；
   - 若仍超过 `sessionWindow`（说明不可分的当前单轮输入本身已超窗），不再触发无意义的二次重试，而是直接结束恢复并透出“已压缩，但本次输入仍超窗”的结构化原因。
5. **步前压缩计入本轮待入队消息**：
   - 在 `LobsterCompactionEngine` 监听 `agent/pre-step` 时，同时估算待入队 `messages`（CJK 感知估算）叠加当前会话压力（取 `tokenMeter.measure` 与 CJK 估算及 `contextPressure` 投影的合理值），若 `现有 + 本轮新输入 >= thresholdTokens` 且旧历史存在可压缩区间，先压缩旧历史再入队新消息。

### 4.4 摘要思考档位按模型降级（`model-bridge-helpers.mjs`）

- 新增纯函数 `resolveCompactionThinkingLevel(thinkingConfig, thinkingLevelMap)`：
  - 按 `['off', 'minimal', 'low']` 顺序查找模型声明允许的最低档位；
  - 若模型支持 `thinkingConfig`（`lobsterai_options` v1）：对 `purpose === 'compaction'` 使用该最低档位而非 `thinkingConfig.defaultLevel`（解决“主对话 `off`、摘要误发 `high`”的问题）；
  - 若模型走标准 `thinkingLevelMap`：对 `purpose === 'compaction'` 仅在映射表明确支持对应档位时下发最低档位；对强制思考模型（`off: null` 且仅支持 `high`/`max`）保持其最低合法档位，避免 400 拒绝。

### 4.5 错误卡直接展示结构化恢复结果

涉及文件：
- `src/shared/cowork/errorDetail.ts`（可扩展可选的 `contextRecoveryState` / `errorCode` 展示字段，保持向后兼容）；
- `src/common/coworkErrorClassify.ts` & `src/common/coworkErrorClassify.test.ts`；
- `src/main/libs/agentEngine/dshRuntimeAdapter.ts`；
- `src/main/i18n.ts`、`src/renderer/services/i18n.ts`；
- `src/renderer/components/cowork/AssistantTurnBlock.tsx`、`src/renderer/components/cowork/messageDisplayUtils.ts`。

具体流转：
1. `dshRuntimeAdapter.ts` 在 `ActiveTurnState` 中跟踪本轮自动压缩状态（`none` / `completed` / `failed` 及失败摘要原因），并将 `extractTurnEndError(data.reason)` 升级为返回 `{ message: string; code?: string }`；
2. 当本轮以 `code === 'CONTEXT_WINDOW_EXCEEDED'` 结束时：
   - 保留原始 `code` 与 `rawErrorMessage` 至 `errorDetail`（技术详情可折叠查看/复制）；
   - 根据本轮压缩状态与预检标记，映射到明确的错误分类键：
     - `CoworkErrorI18nKey.ContextOverflowStillTooLarge`：已自动压缩历史（或无需压缩），但本轮提交的内容/附件本身仍超出当前窗口，建议调大上下文长度、拆分输入或让助手分段读取文件；
     - `CoworkErrorI18nKey.ContextOverflowCompactionFailed`：上下文已超限，尝试自动压缩摘要失败，建议手动执行“压缩上下文”、切换至更大上下文模型或开启新会话；
     - `CoworkErrorI18nKey.InputTooLong`（补充匹配 `pi-ai detected context overflow` / `context overflow`）：兜底友好文案；
3. 主进程与渲染层同步补齐中英文 i18n 词条，错误卡直接显示清晰中文提示，用户无需展开“耗时”即可了解压缩是否执行及如何恢复。

---

## 5. 边界情况

| 场景 | 处理方式 |
| --- | --- |
| 同一模型多个并发会话选择不同上下文窗口（如会话 A 400K、会话 B 1M） | 绝不修改共享 `Model` 对象；`resolveModel`/`prepareCall`/`llm/stream` 均按各自 `sessionId` 动态解析 `sessionWindow`，并发互不干扰 |
| 手动 `/compact` 在空闲态运行（`currentInitiator()` 为 `undefined`） | `LobsterCompactionEngine` 直接通过显式 `agent.session.id` 解析会话窗口，不依赖 `currentInitiator()` |
| 切到更小窗口模型（如 1M → 400K）触发的 `agent/request` 切换压缩 | 继续使用旧 1M 模型生成摘要（沿用 DSH 原约定，避免新小模型自身放不下旧历史） |
| 切到更大窗口模型（如 400K → 1M）后立即点击 `/compact` | `summarize()` 识别手动压缩且新选模型窗口更大，改用新 1M 模型执行摘要 |
| 工具表变更（如 `lobster-tool-disclosure` 解锁工具）导致 `tokenMeter` 丢弃 `anchor.usage` | 步前检查与发送前预检均结合 CJK 感知估算与 `contextPressure` 最近真实用量，避免退回 4 字符/token 估算漏触发 |
| 强制思考模型（不支持 `thinking: "off"`，如 Kimi K3 / `deepseek-v4-pro`）做摘要 | `resolveCompactionThinkingLevel` 仅从模型声明允许的选项中选最低合法档位，不发非法 `off` |
| 单条超长用户消息或单条超大工具结果自身超过 `sessionWindow` | 发送前预检 0 HTTP 拦下；历史部分压缩后若仍超窗则直接停止重试，并在错误卡提示“本轮输入仍过长”及拆分/分段读取建议；后续追问若触发 `/compact` 或恢复，Map-Reduce 可对该单条超长消息做切片摘要 |
| 未知第三方代理（无服务端 `contextWindows` 授权档位）返回 `stop` 且 `usage > contextWindow` | `authorizedCeiling === model.contextWindow`，保持原 `pi-ai` 严格溢出判定，绝不放行可能被截断的正文或摘要 |
| 用户在分段摘要中途点击停止/取消 | 每段 LLM 调用均透传 `AbortSignal`，立即中止且不提交半成品检查点，由 `BasicCompactionEngine` 事务正常闭合 `compaction/end` |
| 小窗口或高 `maxTokens` 自定义模型（如 4K / 8K / 16K / 32K / 64K/64K / 128K/64K） | 压力预算沿用 DSH `floor(min(W * 0.8, W - O - B))` 公式，对小窗口和高 `maxTokens` 分别按 `min(headroom, max(256, floor(W * 0.1)))` 与 `min(O, floor(W * 0.15))` 比例封顶，使 4K–1M 全区间稳定在 ~75%–80% 触发压缩，既不因 `TargetPressureConfigError` 失灵，也不在 25%–45% 过早压缩 |
| 从套餐模型（带 1M 滑块或预设）切到自定义模型（如 64K） | `DshRuntimeAdapter` 在无覆盖时显式下发 `contextWindowSelection: null` / `contextWindowOverride: null` 并清理 `sessionResolvedContextTokens`，`main.ts` 仅对 `lobsterai-server` 应用 `session.contextWindowOverride`，避免旧 1M 窗口残留泄漏 |

---

## 6. 涉及文件

| 文件 / 模块 | 改动内容 |
| --- | --- |
| `dsh-bundles/lobsterai-host/package.json` | 补充 `@deepseek-ai/dsh-compaction`、`@deepseek-ai/dsh-compaction-basic` peerDependencies |
| `dsh-bundles/lobsterai-host/cordis.patch.yml` | `preset-lobsterai` 的 `compaction` 隔离组挂载 `./plugins/compaction-engine.mjs` 替换默认 `compaction-basic` |
| `dsh-bundles/lobsterai-host/plugins/model-bridge.mjs` | 统一会话窗口与授权上限解析、`resolveModel`/`prepareCall` 透传会话窗口、`llm/stream` 整包预检 |
| `dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs` | `resolveAuthorizedContextCeiling`、`resolveCompactionThinkingLevel`、CJK 感知估算与预检判定 |
| `dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs` | 新增：继承 `BasicCompactionEngine`，统一自动/手动摘要入口、显式 `sessionId`、分段摘要与模型切换路由 |
| `dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs` | 新增：纯函数（安全分段切分、超长单消息切片、摘要模型选择、压后重试判断） |
| `src/main/libs/agentEngine/dshRuntimeAdapter.ts` | 保留 `turn/end` 错误码 `CONTEXT_WINDOW_EXCEEDED`、关联本轮压缩结果生成结构化错误元信息 |
| `src/common/coworkErrorClassify.ts` | 新增上下文超限子分类（摘要失败 / 已压缩但本轮仍超窗）并覆盖 `context overflow` 匹配 |
| `src/shared/cowork/errorDetail.ts` | 按需扩展上下文恢复诊断字段并保持向后兼容 |
| `src/main/i18n.ts`、`src/renderer/services/i18n.ts` | 新增中英文上下文超限与恢复失败提示文案 |
| `src/renderer/components/cowork/AssistantTurnBlock.tsx` | 错误卡直接展示结构化上下文恢复结果与操作建议 |
| `tests/dshModelBridgeHelpers.test.ts`、`tests/dshCompactionEngine.test.ts`（新增）、`src/common/coworkErrorClassify.test.ts`、`src/main/libs/agentEngine/dshRuntimeAdapter.test.ts` | 单元测试与内嵌真实 DSH 运行时回归测试 |

---

## 7. 验收标准

### 7.1 自动化测试

- **单元测试（Vitest）**：
  - `resolveAuthorizedContextCeiling`：套餐模型带 `[400K, 1M]` 时返回 `1M`；未知第三方代理无 `contextWindows` 时严格等于自身 `contextWindow`，绝不查外部官方规格放大；
  - `resolveCompactionThinkingLevel`：支持 `off` 时降为 `off`（即使主对话 `off` 且目录默认 `high`）；不支持 `off` 时选最低合法档位；
  - 预检估算与分段辅助：覆盖英文、长中文（验证不因 4 字符/token 严重低估）、工具定义变化、`tools` + 附件组合、工具配对边界保持、单条超长文本切片；
  - `coworkErrorClassify` 与 `dshRuntimeAdapter`：覆盖 `pi-ai detected context overflow`、`CONTEXT_WINDOW_EXCEEDED` 配合“摘要失败”和“已压缩但仍超窗”两种状态输出正确 i18n key 与 `errorDetail`。
- **真实内嵌 DSH 运行时集成回归**：
  1. **1M 滑块 + 目录 400K**：发送 410K 输入并正常 `stop`，首轮一次成功并保留完整正文，后续追问不误报溢出；
  2. **400K 默认 + 单轮 426K 大输入**：`llm/stream` 整包预检 0 次上游 HTTP 拦截，旧历史压缩后确认整包仍超 400K 则不再盲目重试，错误卡直接显示“已压缩，但本次输入仍超窗”；
  3. **多轮累计超 400K（含工具表变更导致 `tokenMeter` 退回估算）**：自动触发分段摘要并成功完成原任务，且摘要请求按最低合法思考档位发出；
  4. **切到 1M 模型后立刻手动 `/compact`**：显式使用 `agent.session.id` 与新选 1M 模型执行摘要并成功提交；
  5. **默认 400K 轻微擦线（406K 正常 `stop`）**：保留本轮已扣费回答，下一步前按 400K 触发自动压缩；
  6. **未知第三方代理 200K 超窗**：不放大上限、不误放行截断回复或可疑摘要；
  7. **会话切小窗口（400K → 64K）**：步前压缩按 64K 及时触发，不再滞后到 400K。

### 7.2 工程与发布门禁

- 变更文件通过 CI lint 校验：`npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored <changed-files>`；
- 通过 `npm test`、`npm run compile:electron`、`npx tsc`；
- 通过 DSH 集成校验：`npm run dsh:upgrade-check`、`npm run dsh:runtime:verify`；
- 确认零新增 `scripts/dsh-patches/`，并在合入前清理本次排查生成的临时目录 `output/context-overflow-20261129/`。
