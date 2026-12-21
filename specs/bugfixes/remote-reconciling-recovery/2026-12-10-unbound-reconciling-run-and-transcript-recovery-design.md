# 无绑定 reconciling 回合永久锁死与停滞回合漏回放修复设计文档

> 关联问题：[netease-youdao/LobsterAI#3358](https://github.com/netease-youdao/LobsterAI/issues/3358)（及关联上下文 #3346、#3349、#3364、#3367）
> 基线分支：`release/2026.12.10`（`8b0e34533`）

## 1. 概述

### 1.1 问题

在 DSH 运行时环境下，桌面端会话在发生连接抖动（例如 `[DSH] Mux disconnected (closeCode=1006)`）、宿主短暂未就绪、派发前异常中断或客户端异常退出后，可能出现以下两类严重故障：

1. **会话被 `pending recovery` 永久锁死，重启客户端也无法恢复**：
   - 用户在该会话继续发送任何消息或修改模型配置时，均被主进程拒绝，界面提示「这次任务的执行或模型设置尚未确认，请稍后重试或新建任务继续」（`remoteSessionRecoveryRequired`）；
   - 主进程日志反复打印：
     ```text
     [SessionCommand] Blocked by pending recovery {
       sessionId: '...', action: 'submit',
       hasInputFence: false, fenceBootId: null, fencePhase: null,
       hasSyncTarget: false, runStatus: 'reconciling', gatewayBootId: null
     }
     ```
   - `lobsterai.sqlite` 的 `remote_state` 中 `run:<sid>` 与 `runHistory:<sid>:<runId>` 停留在 `status: "reconciling"`、`finishedAt: null`，但没有对应的 `gatewayRun:<sid>` 绑定记录；`cowork_sessions.status` 已为 `idle`，DSH 侧也无活跃回合；
   - 重启客户端、等待启动恢复、甚至尝试删除该会话均无法摆脱锁死（删除会因无法确认停止而报 `sessionDeletionStopUnconfirmed`），只能手动改库或放弃原会话。
2. **实时流停滞后由恢复机制强行结算终态时，已生成的助手回复从 `cowork_messages` 丢失**：
   - DSH 侧实际已完成 `turn/end`（`reason.kind === 'completed'`）并将助手回复持久化在 DSH 原生会话日志中；
   - 因高负载或 Mux 断连导致桌面端实时 `followSession` 流停滞，后续由 `reconcileSession` 触发停滞活跃回合结算并把 `run` 落成 `succeeded`，但漏掉的助手回复未被补回放进 `cowork_messages`，且 `run` 进入终态后再无机会补拉，造成回复永久丢失。

### 1.2 根因

结合 `release/2026.12.10` 源码逐行排查，问题由以下 4 个相互作用的缺陷构成：

1. **上游漏写 `gatewayRun` 绑定：桌面提交把“本地证据钩子”错误绑定到瞬时 `hostManager.isReady()`**：
   - `DshHostManager.isReady()`（`src/main/libs/dsh/dshHostManager.ts`）要求 `this.client.isConnected()`；Mux 1006 断连重连期间或宿主刚启动时为 `false`。
   - `DshRuntimeAdapter.supportsRemoteTurns()`（`src/main/libs/agentEngine/dshRuntimeAdapter.ts`）返回 `this.turnEvidenceCapable && this.hostManager.isReady()`，且每次 `ensureClientWaterfallHandlers` 重连都会把 `turnEvidenceCapable` 重置为 `false` 等待异步探活。
   - `src/main/main.ts` 的 `startCoworkSession`、`continueCoworkSession` 与 `editMessage` 均将 `runtime.supportsRemoteTurns()` 作为 `hostSupportsEvidence` 传给 `reservation.prepare(...)`。
   - 一旦此时为 `false`，`prepareCoworkSubmission`（`src/main/libs/cowork/coworkSubmissionService.ts`）会立刻调用 `markExecutionDispatch` + `markRunDispatched`，并把 `localTurnEvidence` 置为 `undefined`——导致：
     - `beforeDispatch` 永不执行，`gatewayRun:<sid>` 永不写入；
     - `notDispatched` 永不挂载；
     - 随后 `runTurn` 在 `waitingForOwner` 或开始流监听时发出 `sessionStatus('running')`，经 `refreshApprovalRunState` 将 run 从 `starting (v1)` 推到 `running (v2)`；
     - 只要准备/提交阶段因传输失败（`waitingForOwner || isDshTransportError`）、`DshAdmissionUnconfirmedError` 或停止发出 `sessionStopped`，`SessionCommandService` 监听 `sessionStopped` 调用 `observeRun(id, 'reconciling')`，立即把 run 推进到 **`reconciling (v3)`、`error: null`、无 `gatewayRun`、`cowork_sessions.status = 'idle'`**（与 #3358 现场持久化字段完全一致）。
     - 若在 `waitingForOwner` 阶段遇到非传输错误抛出（#3367 新增路径），则会只把 `cowork_sessions.status` 置为 `error`，`run` 停在无 `gatewayRun` 的 `running`，重启后经 `recoverRunRows` 同样变成无 `gatewayRun` 的 `reconciling`。

2. **即便 `localTurnEvidence` 已挂载，派发前仍存在两处漏结算窗口**：
   - `dshRuntimeAdapter.ts` 的 `runTurn` 在 `submitDshPromptWithStagedAttachments` / `admitDshPrompt` 调用 `beforeDispatch` 之前就执行了 `clearStartingAbort()`。若用户在附件异步上传期间点击停止，或该阶段在 `beforeDispatch` 之前抛错进入内层 `catch`，`starting.notDispatched()` 不会被触发，`finishStoppedTurn` / 内层 `catch` 发出的 `sessionStopped` 会生成无 `gatewayRun` 的 `reconciling`。
   - 若客户端在 `beginRun`（写入 `local_execution_dispatch` 为 `origin='local', phase='prepared', version=1`）之后、`beforeDispatch` 之前崩溃重启：`RemoteStore.settleUndispatchedRun` 限定同一进程 `boot_id`，而 `DshRemoteTurnEvidence.query` 的 `confirmNotReceived` 分支又强依赖已有 `gatewayRun`（`transportStarted: false`），导致跨进程重启后同样无人能清。

3. **无 `gatewayRun` 绑定的 `reconciling` 回合在恢复、提交与删除链路全线死路**：
   - `DshRemoteTurnEvidence.query()` 强依赖 `gatewayRun:<sid>` 映射，无绑定时固定返回 `null`。
   - `SessionCommandService.reconcileSessionOnce()` 在 `!snapshot` 时仅调用 `classifyPersistedRunBinding` 打一条 debug 日志即返回 `false`；即使有 snapshot，结算条件也要求 `gatewayRunId && snapshot.runId === gatewayRunId`。
   - #3346 引入的 `LegacyRunClassification.MissingGatewayBinding` 目前仅接入了 `ownershipScopeResolver.ts`（归属与占用展示层），未接入 `SessionCommandService`、`RemoteRunRecovery` 与 `SessionDeletionService`（后两者仅豁免了 `RetiredOpenClawBinding`）。
   - `RemoteStore.recoverRunRows()` 重启时将所有非终态 run 保持为 `reconciling`，而 `legacySessionContinuation.ts` 也要求存在 `gatewayRun:<sid>`，因此原会话既无法自动恢复，也不展示“原地继续”入口。

4. **停滞活跃回合被 `reconcileTerminalActiveTurn` 结算前跳过了 DSH journal 回放**：
   - `DshRuntimeAdapter.querySessionRecovery()` 在 `this.activeTurns.has(sessionId)` 为 `true` 时故意把 `beforeApply` 置为 `undefined`，使 `DshRemoteTurnEvidence.query()` 跳过 `applyDshTranscriptPage` 历史补拉（原本是为了避免与实时流并发写重复消息）。
   - 但当实时流真正卡死、#3349 引入的 `reconcileTerminalActiveTurn` → `releaseSettledActiveTurn` 等待 500ms 宽限期后调用 `settleStalledActiveTurn` 时，直接把 `run` 置为终态（如 `succeeded`）并中止流，**期间从未补拉漏掉的 DSH journal 记录**；此后 `run` 已终态，缺失的助手回复永久无法补回。
   - *注：#3358 中提到的 `runPublished:<runId> === true` 并非“助手消息已发布落库”，桌面端 `beginRun`（`commandId === null`）一开始就会写入 `runPublished = true` 表示对远端同步可见；真正造成回复丢失的时序缺口是上述停滞流结算缺少 transcript 补回放。*

### 1.3 目标与非目标

#### 目标

- **根治上游漏绑**：桌面端发起/续聊/编辑无论宿主是否瞬时就绪，均稳定携带 `localTurnEvidence`；消除 `beforeDispatch` 之前所有停止、报错与跨进程崩溃窗口。
- **Fail-closed 证据化自愈**：为存量及偶发产生的无 `gatewayRun` 绑定非手机 `reconciling` 回合提供严格证据化的自动/按需结算路径（覆盖开机恢复、提交前对账、改配置前对账与删除前核验），不引入盲目时间超时、不破坏手机远控与旧版 OpenClaw 保护契约。
- **不丢助手回复**：停滞活跃回合在写入终态前先中止失活流并按游标回放缺失的 DSH journal 记录，且不覆盖已回放正文、不产生重复气泡。
- **零上游运行时补丁**：全部落地于 `src/shared/`、`src/main/` 与 `dsh-bundles/lobsterai-host/`，不新增 `scripts/dsh-patches/`，不修改 `vendor/dsh-runtime/`。

#### 非目标

- **不采用纯时间阈值超时结算或绕过 `SessionCommandService` 闸门放行**（详见 4.1 节对比分析）。
- **不放宽 `inspectRemoteTurn` 对未认证第三方插件注入上下文的安全约束**（#3306 / #3307 为独立议题；未认证 `ActiveDshBinding` 返回 `unknown` 时仍保持保守阻塞，用户可通过现有“从历史新建任务”逃生通道继续）。
- **不改动主进程内存监控与 Mux 重连层策略**（#3364 另案跟进），本设计确保在连接层失稳时状态机与消息持久化层保持自洽不锁死、不丢消息。
- **不改变 `RetiredOpenClawBinding` 与手机命令（`runCommand !== null`）的既有对账语义**（不伪造终态）。

---

## 2. 用户场景

### 场景 1：DSH 宿主启动中或 Mux 1006 瞬时断连时，用户在桌面端发送消息

- **Given** DSH Host 正在启动，或因高负载刚发生 `[DSH] Mux disconnected (closeCode=1006)` 导致 `hostManager.isReady()` 瞬时为 `false`。
- **When** 用户在桌面端新建任务、续发消息或编辑消息：
  - 分支 A：Host 随后恢复就绪并正常接单；
  - 分支 B：`ensureReadyClient` 失败（传输错误或非传输错误），或用户在等待期间/附件上传期间点击停止。
- **Then**
  - 分支 A：提交照常在 `beforeDispatch` 事务内写入 `gatewayRun:<sid>`（`dsh-v1`）与 `phase='dispatching'`，具备完整恢复证据；
  - 分支 B：`notDispatched()` 原子将 `run:<sid>` 结算为 `interrupted` 并将 `local_execution_dispatch` 置为 `known_not_dispatched`，不会落入无 `gatewayRun` 的 `reconciling`；用户可立即重发。

### 场景 2：升级后修复存量已锁死会话（#3358 现场）

- **Given** 用户从 2026.12.9 升级而来，本地 SQLite 中已存在卡死会话：`run:<sid>` 与 `runHistory:<sid>:<runId>` 为 `reconciling`，无 `gatewayRun:<sid>`，`runCommand:<sid>` 为 `null`，无 `inputFence`/`pendingRunStop`，`cowork_sessions.status` 为 `idle`（或 `completed`/`error`/`running`），DSH 侧该原生会话当前已空闲。
- **When** 客户端启动完成 DSH Host 就绪（触发 `RemoteRunRecovery`），或用户在启动恢复完成前直接向该会话发送新消息/切换模型。
- **Then** `reconcileSession` 向 DSH Host 请求只读空闲取证（`InspectSessionIdle`），确认原生会话无运行中 agent、无排队 inbox、无未闭回合、无未结算后台任务、无活跃子代理且无其他宿主持有写锁后，在同一事务内将 `run:<sid>` 与 `runHistory` 结算为 `interrupted`（仅当 `cowork_sessions.status === 'running'` 时归位为 `idle`），清除阻塞；用户无需重启或改库即可正常继续对话。

### 场景 3：桌面提交在 `beginRun` 之后、`beforeDispatch` 之前进程崩溃

- **Given** 桌面端执行了 `reserveCoworkInput`（写入 `local_execution_dispatch`：`origin='local', phase='prepared', version=1`），尚未到达 `beforeDispatch`，客户端崩溃或被强杀。
- **When** 客户端重启。
- **Then** `RemoteStore.recoverRunRows` 先将未终态 run 标记为 `reconciling`；随后 `reconcileSession`（由 `RemoteRunRecovery` 或用户续发触发）识别到前次启动遗留的 `phase='prepared', version=1` 桌面预留（无 `gatewayRun`、无 `runCommand`、无 `inputFence`、执行账本完整），无需依赖 DSH 日志即可直接原子结算为 `interrupted`（`phase='known_not_dispatched'`），会话立即可用。

### 场景 4：实时流卡死，DSH 侧已 `completed`，恢复结算时保留助手回复

- **Given** 会话有活跃 `activeTurns` 且绑定了 `dsh-v1` 的 `gatewayRun:<sid>`，DSH 侧已写入 `assistant/message` 与 `turn/end (completed)`，但桌面端实时 `followSession` 流因断连或高负载未能收到这些帧（可能还残留一段无 `seq` 的流式半成品气泡）。
- **When** `reconcileSession` 或 `stopDesktopSession` 触发 `reconcileTerminalActiveTurn` / `releaseSettledActiveTurn`，且 500ms 宽限期内实时流仍未结束。
- **Then** 适配器先中止失活流并将回合移出 `activeTurns`（转入 `settlingTurns` 保持会话忙碌互斥），调用 `remoteEvidence.query` 通过 `applyDshTranscriptPage` 将缺失的助手消息与工具结果按游标原子补写入 `cowork_messages`（若存在无 `seq` 的流式半成品气泡则原地升级，不产生重复，且后续不以旧内存缓冲覆盖），全部补齐后再提交 `run = succeeded` 与 `status = completed`；若补拉遇瞬时网络异常则暂不提交终态，待下次恢复重试补全。

### 场景 5：删除卡死在无绑定 `reconciling` 的非活跃会话

- **Given** 某桌面会话因历史异常停留在无 `gatewayRun` 的 `reconciling` 且未在本地运行，用户选择删除该会话。
- **When** 调用 `SessionDeletionService.deleteLocal(sessionId)`。
- **Then** 若 `cancelSessionConfirmed` 返回 `false`，对于非手机（`runCommand === null`）且 `MissingGatewayBinding` 的非活跃会话，先通过受信任的对账/宿主空闲取证确认无在途执行；确认空闲并结算后允许正常删除，不再被 `sessionDeletionStopUnconfirmed` 永久阻止。

### 场景 6：安全底线——真正活跃、手机来源或已退役 OpenClaw 的会话绝不误结算

- **Given** 存在以下任一情况的 `reconciling` 会话：
  1. DSH Host 侧该原生会话仍在运行、inbox 有排队消息、存在未闭回合（同 boot）或活跃子代理，或另一宿主进程持有写锁；
  2. 该 run 为手机远控命令（`runCommand:<sid> !== null`）；
  3. 该会话存在未决 `inputFence:<sid>`、`pendingRunStop:<sid>` 或 `desktopStop:<sid>`；
  4. 该 run 属于 `RetiredOpenClawBinding` 或 `ActiveDshBinding`（但 `inspectRemoteTurn` 返回 `unknown`）；
  5. 执行账本不完整（`hasCompleteExecutionHistory() === false`）或对账期间发生账号切换 / run 替换 / 删除守卫推进。
- **Then** 自动空闲结算逻辑严格拒绝介入，保持既有 fail-closed 保护语义不变。

---

## 3. 功能需求

### FR-1：解耦桌面本地证据钩子与瞬时宿主就绪态

- 在 `CoworkRuntime` / `CoworkEngineRouter` / `DshRuntimeAdapter` 上区分两类能力查询：
  - `supportsRemoteTurns(): boolean`：保持现有严格语义 `this.turnEvidenceCapable === true && this.hostManager.isReady()`，继续用于手机远控命令准入（`supportsMobileCommand`）与能力公告；
  - `supportsLocalTurnEvidence(): boolean`：用于桌面提交（`startCoworkSession`、`continueCoworkSession`、`editMessage`），在 `DshRuntimeAdapter` 中返回 `this.turnEvidenceCapable !== false`。
- 将 `DshRuntimeAdapter.turnEvidenceCapable` 改为三态 `boolean | undefined`（初始 `undefined`，切换 client 时重置为 `undefined`）：
  - `Health` RPC 成功且 `remoteTurnEvidenceVersion === 1` → `true`；
  - `Health` RPC 成功且 `remoteTurnEvidenceVersion !== 1` → `false`；
  - `Health` RPC 尚未完成或失败（瞬时断连/超时）→ 保持 `undefined`。
- `main.ts` 的三处桌面提交（`startCoworkSession`、`continueCoworkSession`、`editMessage`）改为向 `reservation.prepare(...)` 传入 `runtime.supportsLocalTurnEvidence()`。
- 在 `runTurn` 调用 `admitDshPrompt` 传入 `confirmAcceptance` 时，若 `submissionEvidence` 存在且 `this.turnEvidenceCapable === undefined`，先有界等待当前 `capabilityProbe`（或已就绪 client 直接允许 `InspectRemoteTurn` 校验），避免探活竞态跳过验收确认。

### FR-2：封闭 `beforeDispatch` 之前的所有 `notDispatched` 窗口

- 在 `ActiveTurnState` 上保存可选的 `notDispatched?: () => void`（来自 `params.localTurnEvidence?.notDispatched`，该函数内部已有 `if (sent) return;` 幂等守卫，且底层 `settleUndispatchedRun` 有 `phase='prepared' AND version=1` CAS 守卫）。
- 在以下路径、**发出 `sessionStopped` 或 `error` 事件之前**，统一调用 `turn.notDispatched?.()`：
  - `finishStoppedTurn(turn)`（覆盖 `clearStartingAbort()` 之后、附件上传等 `beforeDispatch` 前阶段的用户停止）；
  - `runTurn` 内层 `catch` 块（覆盖 `submitDshPromptWithStagedAttachments` / `checkAccount` / 写保护校验等在 `beforeDispatch` 前抛出的异常）。
- `runTurn` 外层 `catch` 块保留 `starting.notDispatched?.()`；由于 FR-1 已保证 `waitingForOwner` 时同样挂载 `localTurnEvidence`，#3367 的 `markedRunningBeforeTurn` 非传输报错路径也将同步安全结算 `run:<sid>` 为 `interrupted`。

### FR-3：跨进程未派发桌面预留的纯 SQLite 结算（Tier 1）

- 在 `RemoteStore` 新增 `settlePriorUndispatchedLocalRun(sessionId: string, runId: string): boolean`：
  - 全部校验与写入在单一 SQLite 事务内原子完成；
  - 必须同时满足：
    1. `this.hasCompleteExecutionHistory() === true`；
    2. `run?.runId === runId && run.status === RemoteRunStatus.Reconciling`；
    3. `this.get(\`runCommand:${sessionId}\`) === null`；
    4. `this.get(\`inputFence:${sessionId}\`) === null`、`this.get(\`pendingRunStop:${sessionId}\`) === null`、`this.get(\`desktopStop:${sessionId}\`) === null`；
    5. `classifyPersistedRunBinding(gatewayRun, runId) === LegacyRunClassification.MissingGatewayBinding`；
    6. `UPDATE local_execution_dispatch SET phase = 'known_not_dispatched', version = version + 1 WHERE session_id = ? AND run_id = ? AND boot_id <> ? AND origin = 'local' AND phase = 'prepared' AND version = 1 AND owner_hash = ?` 影响行数严格等于 `1`。
  - 满足后调用 `this.updateRun(sessionId, RemoteRunStatus.Interrupted)` 并返回 `true`。
- 在 `SessionCommandService.reconcileSessionOnce()` 进入宿主查询前调用该逻辑（在 `actor`、`generation`、`configurationLane` 与 `!isSessionActive(sessionId)` 保护下）；若结算成功且 `cowork_sessions.status === 'running'`，在同一事务将其更新为 `idle` 并触发 `onRecovered`。

### FR-4：DSH Host 只读空闲取证与无绑定 `reconciling` 结算（Tier 2）

- 在 `src/shared/dshEngine/hostConstants.ts` 的 `DshOpsAction` 新增 `InspectSessionIdle: 'inspectSessionIdle'`，并在共享或主进程模块定义 `DshSessionIdleReason` 常量对象（`as const`）。
- 在 `dsh-bundles/lobsterai-host/plugins/remote-turn.mjs` 新增 `inspectSessionIdle(ctx, payload)`，并在 `ops-rpc.mjs` 注册 `case 'inspectSessionIdle':`：
  - **严格只读、绝不激活 agent、绝不修改 journal**；
  - **活态路径**（`ctx.get('agents')?.get(sessionId)` 存在）：
    - 若 `agent.status === 'running' || agent.inbox?.hasPending` → `{ idle: false, reason: 'agent_active' }`；
    - 否则检查 `agent.session.snapshotEvents(0)`：校验序号完整、无未闭回合、双队列均空、无未结算 job、无活跃或外部未结算子代理（复用 `allChildrenEnded`）→ 全部通过返回 `{ idle: true, reason: 'journal_idle', lastTurnEndAt }`，任一不满足返回 `{ idle: false, reason }`。
  - **冷态路径**（无活跃 agent）：
    - 调用 `persistence.open(sessionId, 'write')` 做独占锁探活（不写数据，`finally` 立即 `close()`）：
      - `SessionPersistenceNotFoundError` → `{ idle: true, reason: 'session_missing', lastTurnEndAt: null }`；
      - `SessionAlreadyOwnedError` → `{ idle: false, reason: 'owned_elsewhere' }`；
    - 读取全部事件 `writer.read(0)`：
      - 序号不连续或事件非法 → `{ idle: false, reason: 'journal_invalid' }`；
      - inbox 双队列非空 → `{ idle: false, reason: 'inbox_pending' }`；
      - 存在未结算 `job/registered` → `{ idle: false, reason: 'job_pending' }`；
      - 存在未结算外部子代理或内部子代理未全部结束（复用 `allChildrenEnded`）→ `{ idle: false, reason: 'children_active' }`；
      - 若存在未闭 `turn/start`（`openTurn !== null`）：
        - 仅当请求显式传入 `allowOrphanedOpenTurn: true`（调用方已证明为跨进程 `priorBoot`）时返回 `{ idle: true, reason: 'cold_orphaned_turn', lastTurnEndAt }`；否则返回 `{ idle: false, reason: 'open_turn' }`；
      - 其余情况返回 `{ idle: true, reason: 'journal_idle', lastTurnEndAt }`。
- 在 `CoworkRuntime`（可选方法）及 `DshRuntimeAdapter` / `CoworkEngineRouter` 新增 `querySessionIdle?(sessionId: string, options?: { allowOrphanedOpenTurn?: boolean }, beforeApply?: () => void): Promise<CoworkSessionIdleProof | null>`：
  - 若 `this.isSessionActive(sessionId)` 为 `true` → 立即返回 `{ idle: false, reason: 'local_active' }`；
  - 若 `claudeSessionId` 为空或非 DSH 前缀（`!isDshBackedSessionId(claudeSessionId)`）：
    - 当宿主就绪（`this.hostManager.isReady()`）且 `!this.isSessionActive(sessionId)` 且（`cowork_sessions.status !== 'running'` 或 `allowOrphanedOpenTurn === true`）时返回 `{ idle: true, reason: 'no_native_session', lastTurnEndAt: null }`；否则返回 `null`；
  - 否则调用 `client.callOps(DshOpsAction.InspectSessionIdle, { sessionId: nativeId, allowOrphanedOpenTurn }, AbortSignal.timeout(4_000))`，返回前执行 `beforeApply?.()`。
- 在 `SessionCommandService.reconcileSessionOnce()` 中，当 `querySessionRecovery` 返回 `null` 后增加 Tier 2 分支：
  - 仅在同时满足以下全部条件时触发：
    1. `!fence && run?.status === RemoteRunStatus.Reconciling`；
    2. `this.store.remote.get(\`runCommand:${sessionId}\`) === null`；
    3. `this.store.remote.get(\`pendingRunStop:${sessionId}\`) === null && this.store.remote.get(\`desktopStop:${sessionId}\`) === null`；
    4. `this.store.remote.hasCompleteExecutionHistory() === true`；
    5. `this.runtime.isSessionActive?.(sessionId) !== true`；
    6. `classifyPersistedRunBinding(mapping, run.runId, sessionNativeId, typeof sessionNativeId === 'string') === LegacyRunClassification.MissingGatewayBinding`；
    7. `typeof this.runtime.querySessionIdle === 'function'`。
  - 计算 `isPriorBoot = this.store.remote.isPriorBootRun(sessionId, run.runId)`（`local_execution_dispatch` 行不存在或 `boot_id !== currentBootId`），调用 `querySessionIdle(sessionId, { allowOrphanedOpenTurn: isPriorBoot }, assertQueryCurrent)`（含 4.5s 超时竞态保护）。
  - 仅当返回 `proof?.idle === true` 时，在 `runSessionTransaction` 内重新校验 `assertQueryCurrent()`、`!isSessionActive(sessionId)`、`payloadHash(run)` 与 `MissingGatewayBinding` 及无 `runCommand`/`inputFence`/`pendingRunStop`/`desktopStop`，随后：
    - 调用 `this.store.remote.updateRun(sessionId, RemoteRunStatus.Interrupted)`；
    - 仅当 `cowork_sessions.status === CoworkSessionStatusValue.Running` 时将其更新为 `CoworkSessionStatusValue.Idle`（保留 `completed`/`error`/`idle`）；
    - 触发 `onRecovered?.(sessionId)` 并输出结构化 `desktop.run.terminal` / `info` 诊断日志（含 `reason`、`lastTurnEndAt`、`isPriorBoot`）。

### FR-5：停滞活跃回合结算前按游标补回放 DSH Transcript

- 在 `DshRuntimeAdapter` 新增 `private readonly settlingTurns = new Map<string, ActiveTurnState>()`：
  - `isSessionActive(sessionId)` 改为 `this.activeTurns.has(sessionId) || this.startingTurns.has(sessionId) || this.settlingTurns.has(sessionId)`。
- 改造 `releaseSettledActiveTurn(turn, status, options)`：
  - 500ms 宽限期内实时流自然结束的快速路径保持不变；
  - 宽限期满实时流仍停滞时：
    1. 执行 `runChecks()` 并确认 `this.activeTurns.get(sessionId) === turn`；
    2. 将 `turn` 从 `this.activeTurns` 迁入 `this.settlingTurns`，立即 `turn.abortController.abort(...)`、`turn.resolveStreamFinished()`、`this.streamUpdateThrottler.clearSession(sessionId)`；**此时暂不调用 `finalizeActiveAssistantMessage(turn)`**，保留无 `seq` 的流式半成品气泡 `isStreaming: true` 供 `applyDshTranscriptPage` 原地升级；
    3. 若 `turn.hasSubmissionEvidence && turn.requestId && this.remoteEvidence.binding(sessionId, turn.requestId)`：
       - 记录 `const partialAssistantId = turn.currentAssistantMessageId`，调用 `await this.remoteEvidence.query(sessionId, turn.requestId, runChecks, false)`（此时 `activeTurns.has(sessionId)` 为 `false`，`applyDshTranscriptPage` 得以执行）；
       - 若回放将 `partialAssistantId` 原地更新（已带 `seq`），清空 `turn.currentAssistantMessageId = null; turn.currentAssistantText = '';`，防止后续 `finalizeActiveAssistantMessage` 用旧内存文本回盖；
       - 若回放抛出**瞬时错误**（`isDshTransportError`、超时/中止、或网络错误）且当前 `run` 仍为非终态（`reconcileTerminalActiveTurn` 路径）：**不提交终态**，清理 `turn` 的交互/决定态并移出 `settlingTurns` 返回 `false`（由于已摘除卡死的 `activeTurns`，下次 `reconcileSession` 将直接走离线回放通道补全消息并提交终态）；
       - 若回放抛出**确定性非瞬时错误**（例如原用户消息缺失、或测试桩未返回 `records` 数组）或 `run` 已被 `stopDesktopSession` 提前置为终态：记录 `console.warn` 并继续执行 `settleStalledActiveTurn`，确保不死锁；
    4. 调用 `settleStalledActiveTurn(turn, status, ...)` 完成终态写入、状态广播与 `settlingTurns` 清理。

### FR-6：删除链路联动与结构化诊断增强

- 在 `SessionDeletionService`（`src/main/remote/sessionDeletionService.ts`）的 `deleteLocalBatch()` 中，当 `cancelSessionConfirmed` 返回 `false` 且 `!retiredOpenClaw` 时：
  - 若注入了可选回调 `reconcileSession?: (sessionId: string) => Promise<boolean>`，且当前满足 `!isSessionActive(sessionId)`、`currentRun?.status === RemoteRunStatus.Reconciling`、`runCommand === null`、`classifyPersistedRunBinding === MissingGatewayBinding`，先调用 `await this.reconcileSession(sessionId)` 并重新执行 `assertCurrentTargets()`（注意：仅当目标 `runId` 未变且已被结算为终态时才放行删除；注意 `reconcileSession` 的 `updateRun` 不会推进 `deletionGuard.version`，因此 `assertCurrentTargets()` 保持成立）。
  - 仅在结算后 `this.store.remote.run(sessionId)` 确实已为终态时允许继续删除；否则仍按原样抛出 `sessionDeletionStopUnconfirmed`（保持无 `reconcileSession` 或 Host 拒绝空闲时的严格拦截语义）。
- 增强 `SessionCommandService.logRecoveryBlocked` 与 `reconcileSessionOnce` 诊断字段：
  - 补充 `runId`、`runStartedAt`、`bindingKind`（`LegacyRunClassification`）、`hasRunCommand`、`dispatchOrigin`、`dispatchPhase`，便于线上从主进程日志一眼区分“无绑定遗留”、“活跃 DSH 回合”、“退役 OpenClaw”与“未认证插件上下文”。

---

## 4. 实现方案

### 4.1 方案选型对比：为何不采用“纯时间超时兜底”或“闸门直接放行”

| 方案 | 优点 | 致命缺陷 | 结论 |
|---|---|---|---|
| **A. 纯时间阈值超时**（如 `startedAt` 超过 10~15 分钟自动置 `failed`/`interrupted`） | 实现简单，无需 Host 参与 | 1) 无法区分“真正在跑的 20 分钟长任务/子代理树”与“已死僵尸 run”，存在误杀活跃回合、并发双写同一原生会话的风险；<br>2) 无法覆盖 10 分钟内的即时卡死（用户发完第一轮立刻卡死，要干等 15 分钟）；<br>3) 对手机命令（`runCommand !== null`）擅自伪造终态会破坏服务端 inbox 对账契约。 | **不采用** |
| **B. 仅在 `SessionCommandService.submit()` 对 `MissingGatewayBinding` 放行** | 改动面极小 | **实际上走不通**：`submit()` 放行后，`reserveCoworkInput` → `RemoteStore.beginRun(id)`（`remoteStore.ts`）会立刻检查 `if (previous && !terminal.has(previous.status)) throw new Error('REMOTE_SESSION_BUSY')`，依然报错；且会遗留未关停的 `run` 与脏 `approval`。 | **不采用** |
| **C. 上游防漏 + 两级证据化自愈 + 停滞流补回放（本方案）** | 1) 从源头消灭新发无绑定 `reconciling`；<br>2) Tier 1（纯 SQLite `phase='prepared'`）与 Tier 2（DSH Host `InspectSessionIdle` 独占/活态证明）均 0 秒生效，无需盲等超时，且 100% 保证不误杀在途回合或手机命令；<br>3) 同步修复停滞流结算丢消息问题；<br>4) 零上游 DSH 运行时补丁。 | 需新增一个只读 `InspectSessionIdle` ops action 并补齐多模块单测。 | **采用（最佳方案）** |

### 4.2 整体状态与恢复流程

```mermaid
flowchart TD
  Start["桌面提交 start / continue / edit"] --> Prepare["reservation.prepare (supportsLocalTurnEvidence)"]
  Prepare --> Hook{"携带 localTurnEvidence?"}
  Hook -->|是| RunTurn["runTurn: ensureReadyClient -> bind -> upload -> admitDshPrompt"]
  RunTurn --> PreErr{"beforeDispatch 前停止/报错?"}
  PreErr -->|是| NotDisp["turn/starting.notDispatched -> settleUndispatchedRun (interrupted)"]
  PreErr -->|进程崩溃| Reboot["重启: recoverRunRows -> reconciling"]
  PreErr -->|正常到达| BeforeDisp["beforeDispatch 事务: 写 gatewayRun + phase=dispatching"]
  BeforeDisp --> Stream["followSession 消费流"]
  Stream --> Stalled{"实时流卡死且 Host 已终态?"}
  Stalled -->|是| Replay["reconcileTerminalActiveTurn: 移入 settlingTurns -> applyDshTranscriptPage 补回放"]
  Replay --> SettleLive["settleStalledActiveTurn -> 落终态 (不丢助手回复)"]

  Reboot --> Reconcile["reconcileSessionOnce (开机恢复 / submit / patch / delete)"]
  Legacy["存量 2026.12.9 无绑定 reconciling"] --> Reconcile
  Reconcile --> T1{"Tier 1: priorBoot 且 local/prepared/v1?"}
  T1 -->|是| SettleT1["settlePriorUndispatchedLocalRun -> interrupted"]
  T1 -->|否| QRec["querySessionRecovery (有 gatewayRun 时)"]
  QRec -->|拿到终态| SettleBound["回放并结算终态"]
  QRec -->|返回 null| T2Check{"Tier 2 准入: MissingGatewayBinding 且 runCommand=null 且无 fence/stop?"}
  T2Check -->|否| KeepFence["保持 reconciling (fail-closed)"]
  T2Check -->|是| QIdle["DshOpsAction.InspectSessionIdle (只读/独占探活)"]
  QIdle -->|idle=true| SettleT2["复检权威 -> updateRun(interrupted)"]
  QIdle -->|idle=false 或失败| KeepFence
```

### 4.3 模块级详细设计

#### 4.3.1 上游防漏：`DshRuntimeAdapter`、`CoworkEngineRouter`、`main.ts`

1. **`src/main/libs/agentEngine/types.ts`**：
   - 在 `CoworkRuntime` 新增：
     - `supportsLocalTurnEvidence?(): boolean;`
     - `querySessionIdle?(sessionId: string, options?: { allowOrphanedOpenTurn?: boolean }, beforeApply?: () => void): Promise<CoworkSessionIdleProof | null>;`
   - 导出 `CoworkSessionIdleProof` 接口与 `CoworkSessionIdleReason` 常量对象（`as const`）。
2. **`src/main/libs/agentEngine/dshRuntimeAdapter.ts`**：
   - `private turnEvidenceCapable: boolean | undefined = undefined;`
   - `supportsRemoteTurns(): boolean` 改为 `return this.turnEvidenceCapable === true && this.hostManager.isReady();`（行为对外完全等价）。
   - 新增 `supportsLocalTurnEvidence(): boolean { return this.turnEvidenceCapable !== false; }`。
   - `probeClientCapabilities` 中：
     - `health.status === 'fulfilled'` 时才将 `turns = health.value?.remoteTurnEvidenceVersion === 1` 写入 `this.turnEvidenceCapable`；
     - `health.status === 'rejected'` 时保持 `this.turnEvidenceCapable` 为 `undefined`（不误降级为 `false`），继续按原有退避重试。
   - `ensureClientWaterfallHandlers` 切换新 client 时将 `this.turnEvidenceCapable = undefined`。
   - `ActiveTurnState` 增加 `notDispatched?: () => void`；在 `createActiveTurnState` 传入 `params.localTurnEvidence?.notDispatched`。
   - 在 `finishStoppedTurn(turn)` 和 `runTurn` 内层 `catch` 中，于 `emit('sessionStopped' / 'error')` 之前调用 `turn.notDispatched?.()`。
   - 在 `runTurn` 的 `admitDshPrompt` 参数中，若 `submissionEvidence` 存在且 `this.turnEvidenceCapable === undefined`，先有界等待 `this.capabilityProbe`（例如 `Promise.race([this.capabilityProbe, timeout(1500)])`），再决定是否启用 `InspectRemoteTurn` 验收回调；若 `turnEvidenceCapable !== false` 则仍可启用 `InspectRemoteTurn` 验收，并在收到 `unknown action` 时降级回 `getSessionEvents`。
3. **`src/main/libs/agentEngine/coworkEngineRouter.ts` & `src/main/main.ts`**：
   - `CoworkEngineRouter` 透传 `supportsLocalTurnEvidence()`（回退 `this.runtime.supportsLocalTurnEvidence?.() ?? this.supportsRemoteTurns()`）与 `querySessionIdle(...)`。
   - `main.ts` 中 `startCoworkSession`、`continueCoworkSession`、`editMessage` 三处调用 `reservation.prepare(...)` 时改用 `runtime.supportsLocalTurnEvidence()`。

#### 4.3.2 跨进程未派发预留与启动代次查询：`RemoteStore`

涉及文件：`src/main/remote/remoteStore.ts`（不改表结构，完全复用现有 `local_execution_dispatch` 表）。

1. 新增 `isPriorBootRun(sessionId: string, runId: string): boolean`：
   - 查询 `SELECT run_id, boot_id, owner_hash FROM local_execution_dispatch WHERE session_id = ?`。
   - 若无记录（更早期版本遗留 run）返回 `true`；若 `row.run_id === runId && row.owner_hash === payloadHash(this.owner(sessionId))` 返回 `row.boot_id !== this.dispatchBootId`；其余不匹配情况保守返回 `false`。
2. 新增 `settlePriorUndispatchedLocalRun(sessionId: string, runId: string): boolean`：
   - 在 `this.transaction(() => { ... })` 内校验：
     - `this.hasCompleteExecutionHistory()`；
     - `run?.runId === runId && run.status === RemoteRunStatus.Reconciling`；
     - `this.get(\`runCommand:${sessionId}\`) === null`；
     - `this.get(\`inputFence:${sessionId}\`) === null`、`this.get(\`pendingRunStop:${sessionId}\`) === null`、`this.get(\`desktopStop:${sessionId}\`) === null`；
     - `classifyPersistedRunBinding(this.get(\`gatewayRun:${sessionId}\`), runId) === LegacyRunClassification.MissingGatewayBinding`；
   - 执行原子 CAS：
     ```sql
     UPDATE local_execution_dispatch
     SET phase = ?, version = version + 1
     WHERE session_id = ? AND run_id = ? AND boot_id <> ?
       AND origin = ? AND phase = ? AND version = 1 AND owner_hash = ?
     ```
     参数：`LocalDispatchPhase.NotDispatched, sessionId, runId, this.dispatchBootId, LocalDispatchOrigin.Local, LocalDispatchPhase.Prepared, payloadHash(this.owner(sessionId))`。
   - 若 `changes !== 1` 返回 `false`；否则 `this.updateRun(sessionId, RemoteRunStatus.Interrupted)` 并返回 `true`。
3. 新增只读诊断查询 `getDispatchSummary(sessionId: string, runId: string): { origin: string; phase: string; isPriorBoot: boolean } | null`，供 `logRecoveryBlocked` 输出诊断上下文。

#### 4.3.3 DSH Host 只读空闲取证：`remote-turn.mjs` & `ops-rpc.mjs`

涉及文件：`src/shared/dshEngine/hostConstants.ts`、`dsh-bundles/lobsterai-host/plugins/remote-turn.mjs`、`dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs`。

1. 在 `remote-turn.mjs` 实现纯扫描函数 `analyzeSessionEventsIdle(events)`：
   - 校验每条事件的 `seq === index`（若 `events.length > 0`），否则返回 `{ valid: false, reason: 'journal_invalid' }`；
   - 模拟 `queues = { 'next-turn': [], 'next-step': [] }` 维护 `agent/inbox/spliced`（含越界检查）；
   - 跟踪 `openTurn`（`turn/start` 置 `data.turn`，匹配 `turn/end` 清 `null`，失配返回 `journal_invalid`）、`lastTurnEndAt`（取最后一条 `turn/end` 的时间戳 `event.time`）；
   - 跟踪 `jobs`（`job/registered` 加入，`job/settled` 移除）；
   - 跟踪子代理集合：
     - `subagent/catalog` 写入 `catalogChildren`（若 `mode === 'external'` 记入 `externalChildren`）并标记为活跃；
     - `user/message` 或 `agent/inbox/spliced` 消费 `subagent-settled`（`rpcId === undefined`）时移出活跃集合；
     - `tool/call` (`send_message`) 且对应 `tool/result` 成功时将该 child 重新加入活跃集合；
     - 若存在尚未结算的 `externalChildren` → 不可证空闲（`external_child`）；
   - 汇总返回 `{ valid: true, openTurn, hasQueued, hasUnsettledJobs, activeInternalChildren, hasActiveExternalChildren, lastTurnEndAt }`。
2. 实现 `export async function inspectSessionIdle(ctx, payload)`：
   - 校验 `sessionId` 非空字符串；
   - 检查 `const agent = ctx.get('agents')?.get(sessionId)`：
     - 存在且 `agent.status === 'running' || agent.inbox?.hasPending` → `{ idle: false, reason: 'agent_active' }`；
     - 存在且空闲 → 读取 `agent.session.snapshotEvents(0)`，运行 `analyzeSessionEventsIdle`，逐项校验无未闭回合、无排队、无未结算 job、无外部活跃子代理，且若 `activeInternalChildren.length > 0` 需 `await allChildrenEnded(ctx, sessionId, activeInternalChildren)` 为 `true`，同时二次确认 `ctx.get('agents')?.get(sessionId)?.status !== 'running' && !ctx.get('agents')?.get(sessionId)?.inbox?.hasPending`；
   - 不存在活跃 agent 时读取 `persistence = ctx.get('sessionPersistence')`：
     - 无 `persistence` → `{ idle: false, reason: 'persistence_unavailable' }`；
     - `writer = await persistence.open(sessionId, 'write')`：
       - `SessionPersistenceNotFoundError` → `{ idle: true, reason: 'session_missing', lastTurnEndAt: null }`；
       - `SessionAlreadyOwnedError` → `{ idle: false, reason: 'owned_elsewhere' }`；
     - 在 `try ... finally { await writer.close(); }` 内：
       - 再次确认 `!ctx.get('agents')?.get(sessionId)`（防止 open 期间被激活）；
       - `const { events } = await writer.read(0)`，运行 `analyzeSessionEventsIdle(events)`；
       - 若 `!summary.valid` → `{ idle: false, reason: 'journal_invalid' }`；
       - 若 `summary.hasQueued` → `{ idle: false, reason: 'inbox_pending' }`；
       - 若 `summary.hasUnsettledJobs` → `{ idle: false, reason: 'job_pending' }`；
       - 若 `summary.hasActiveExternalChildren` → `{ idle: false, reason: 'external_child' }`；
       - 若 `summary.activeInternalChildren.length > 0 && !(await allChildrenEnded(ctx, sessionId, summary.activeInternalChildren))` → `{ idle: false, reason: 'children_active' }`；
       - 若 `summary.openTurn !== null`：
         - `payload.allowOrphanedOpenTurn === true` → `{ idle: true, reason: 'cold_orphaned_turn', lastTurnEndAt: summary.lastTurnEndAt }`；
         - 否则 → `{ idle: false, reason: 'open_turn' }`；
       - 全部通过 → `{ idle: true, reason: 'journal_idle', lastTurnEndAt: summary.lastTurnEndAt }`。
3. 在 `ops-rpc.mjs` 注册 `case 'inspectSessionIdle': return jsonResponse({ ok: true, result: await inspectSessionIdle(ctx, payload) });`。

#### 4.3.4 恢复编排：`SessionCommandService` & `SessionDeletionService`

涉及文件：`src/main/remote/sessionCommandService.ts`、`src/main/remote/sessionDeletionService.ts`、`src/main/main.ts`。

1. 在 `SessionCommandService.reconcileSessionOnce()`：
   - **进入宿主 RPC 前（Tier 1）**：
     - 当 `!fence && run?.status === RemoteRunStatus.Reconciling && !this.runtime.isSessionActive?.(sessionId)` 且 `mapping` 不匹配 `run.runId` 时，在 `configurationLane` 内尝试 `store.runSessionTransaction` 执行 `assertQueryCurrent()` + `this.store.remote.settlePriorUndispatchedLocalRun(sessionId, run.runId)`；若成功且 `cowork_sessions.status === 'running'`，更新为 `'idle'`，调用 `onRecovered?.(sessionId)` 并返回 `true`。
   - **`querySessionRecovery` 返回 `null` 后（Tier 2）**：
     - 计算 `bindingKind = classifyPersistedRunBinding(mapping, run.runId, sessionNativeId, typeof sessionNativeId === 'string')`；
     - 满足 FR-4 全部 7 项前置条件时，调用 `this.runtime.querySessionIdle(sessionId, { allowOrphanedOpenTurn: isPriorBoot }, assertQueryCurrent)`（受同一个 4.5s 超时保护）；
     - 收到 `idleProof?.idle === true` 后，执行与 `snapshot` 分支同等严格的权威重检（`generation`、`actor`、`assertQueryCurrent()`、`payloadHash(run)`、`payloadHash(mapping)`、`!isSessionActive(sessionId)`、无 `runCommand`/`inputFence`/`pendingRunStop`/`desktopStop`），在 `runSessionTransaction` 内：
       - `this.store.remote.updateRun(sessionId, RemoteRunStatus.Interrupted)`；
       - 仅当原 `cowork_sessions.status === CoworkSessionStatusValue.Running` 时改为 `CoworkSessionStatusValue.Idle`；
     - 触发 `onRecovered?.(sessionId)`，记录 `info` 级 `[SessionCommand] Settled unbound reconciling run via host idle proof` 与 `desktop.run.terminal` 诊断事件，返回 `true`。
2. 在 `SessionDeletionService`：
   - 构造函数增加可选参数 `reconcileSession?: (sessionId: string) => Promise<boolean>`（由 `main.ts` 传入 `id => remoteSessionCommands!.reconcileSession(id)`）；
   - 当 `cancelSessionConfirmed` 返回 `false` 且 `!retiredOpenClaw` 时，若 `this.reconcileSession && !isSessionActive(sessionId) && currentRun?.status === RemoteRunStatus.Reconciling && this.store.remote.get(\`runCommand:${sessionId}\`) === null` 且 `classifyPersistedRunBinding === MissingGatewayBinding`：
     - 调用 `await this.reconcileSession(sessionId)`；
     - 调用 `assertCurrentTargets()` 校验账号、代次、删除守卫与 `runId` 未变；
     - 若此时 `this.store.remote.run(sessionId)` 已为终态则放行，否则仍抛出 `sessionDeletionStopUnconfirmed`。

#### 4.3.5 停滞活跃回合补回放：`DshRuntimeAdapter`

涉及文件：`src/main/libs/agentEngine/dshRuntimeAdapter.ts`。

- 新增 `private readonly settlingTurns = new Map<string, ActiveTurnState>()`，并纳入 `isSessionActive(sessionId)` 与 `getActiveSessionIds()`。
- 在 `releaseSettledActiveTurn(turn, status, options)` 宽限期满仍停滞的分支：
  1. `runChecks()` 并确认 `this.activeTurns.get(sessionId) === turn`；
  2. 将 `turn` 从 `this.activeTurns` 移入 `this.settlingTurns`；
  3. 立即 `turn.abortController.abort(new Error('Turn settled from durable host state'))`、`turn.resolveStreamFinished()`、`this.streamUpdateThrottler.clearSession(sessionId)`，防止失活流继续写入；
  4. 若 `turn.hasSubmissionEvidence && turn.requestId && this.remoteEvidence.binding(sessionId, turn.requestId)`：
     - 记录 `const partialId = turn.currentAssistantMessageId`；
     - 执行 `await this.remoteEvidence.query(sessionId, turn.requestId, runChecks, false)`：
       - 若成功：若 `partialId` 对应消息已具备 `metadata.seq !== undefined`（已被 `applyDshTranscriptPage` 原地升级为完整提交内容），清空 `turn.currentAssistantMessageId = null; turn.currentAssistantText = '';`；
       - 若抛错：判断是否为瞬时错误（`isDshTransportError(err)` / `err?.name === 'AbortError'` / `err?.name === 'TimeoutError'`）且当前 `run` 尚未终态：
         - 是 → 清理 `turn` 的待决交互/决定态，从 `settlingTurns` 移除并返回 `false`，交由下一次 `reconcileSession` 走离线回放通道补全后再落终态；
         - 否（确定性不匹配或 `run` 已在 `stopDesktopSession` 落终态）→ `console.warn` 后继续 `settleStalledActiveTurn`。
  5. `settleStalledActiveTurn` 内部检查 `this.activeTurns.get(sessionId) === turn || this.settlingTurns.get(sessionId) === turn`，并在 `finalize` 与 `finally` 中确保删除 `this.settlingTurns.delete(sessionId)`。

#### 4.3.6 大文件改动边界

遵循仓库大文件约定：
- `src/main/main.ts` 仅改动 4 行（3 处 `supportsLocalTurnEvidence()` + 1 处向 `SessionDeletionService` 透传 `reconcileSession`），不引入新业务逻辑；
- `src/main/libs/agentEngine/dshRuntimeAdapter.ts` 仅作定向局部修改（三态 `turnEvidenceCapable`、`notDispatched` 转发、`querySessionIdle` 转发与 `settlingTurns` 补回放），不增加新的复杂逻辑块；
- DSH 空闲分析纯逻辑集中在 `dsh-bundles/lobsterai-host/plugins/remote-turn.mjs`，便于直接在 `tests/dshRemoteTurnEvidence.test.ts` 进行纯函数与集成单测。

---

## 5. 边界情况

| 场景 | 处理方式 |
|---|---|
| DSH Host 未启动或已断连时触发 `reconcileSession`（Tier 2） | `querySessionIdle` 返回 `null`（拿不到 client 或 RPC 失败），`reconcileSession` 保守返回 `false`，不误结算；Host 就绪后 `RemoteRunRecovery.gatewayReady()` 自动重试完成自愈。 |
| 同一会话在多实例/另一 Host 进程中被持有写锁 | `InspectSessionIdle` 冷态 `persistence.open(sessionId, 'write')` 抛出 `SessionAlreadyOwnedError`，返回 `{ idle: false, reason: 'owned_elsewhere' }`，严格保持 `reconciling`。 |
| 冷态原生会话文件不存在（`SessionPersistenceNotFoundError`） | `InspectSessionIdle` 返回 `{ idle: true, reason: 'session_missing' }`；在满足全部前置条件且非手机命令时允许结算为 `interrupted`。 |
| 冷态原生会话存在未闭 `turn/start`（前次 Host 进程崩溃） | 仅在 `isPriorBoot === true`（`allowOrphanedOpenTurn: true`）且 `inbox` 为空、无未结算 job、无活跃子代理、独占写锁成功时返回 `{ idle: true, reason: 'cold_orphaned_turn' }`；同 boot 绝不视为空闲，避免与活态竞态。 |
| 原生会话存在未结算子代理（`subagent/catalog`）或外部子代理 | 内部子代理逐层递归调用 `allChildrenEnded` 核验；任一子代理活跃或存在未结算 `mode === 'external'` 子代理时返回 `idle: false`，禁止提前结算。 |
| `reconciling` 期间用户切换账号、切换同步目标、或另一路径替换了 `run` / 推进了 `deletionGuard` | `assertQueryCurrent()`、`generation`、`actor`、`payloadHash(run)` 与 `payloadHash(mapping)` 任一失配即丢弃本次取证结果，不写 SQLite。 |
| 手机远控命令（`runCommand:<sid> !== null`）缺失 `gatewayRun` | Tier 1 与 Tier 2 均严格检查 `runCommand === null`，绝不干预手机命令，交由 `RemoteBridge` 按服务端 inbox / `runPublished` 协议对账。 |
| 已退役 OpenClaw 绑定（`RetiredOpenClawBinding`） | `classifyPersistedRunBinding` 返回 `RetiredOpenClawBinding` 而非 `MissingGatewayBinding`，不进入 Tier 1/2，完全保留现有“不伪造终态、可删除、可从历史新建”测试契约。 |
| 活跃 `ActiveDshBinding` 因未认证第三方插件注入导致 `inspectRemoteTurn` 返回 `unknown` | 分类为 `ActiveDshBinding` 而非 `MissingGatewayBinding`，不进入 Tier 2，维持安全隔离；用户仍可使用既有“从历史新建任务”。 |
| `cowork_sessions.status` 在卡死时已为 `completed` 或 `error` | Tier 2 结算 `run` 为 `interrupted` 时，仅当原 `cowork_sessions.status === 'running'` 才置回 `idle`，保留原有 `completed` / `error` 状态，不破坏会话状态语义。 |
| 停滞活跃流结算前存在一段无 `seq` 的流式半成品助手消息 | 迁入 `settlingTurns` 时先中止流但不调用 `finalizeActiveAssistantMessage`，让 `applyDshTranscriptPage` 通过 `isStreaming && seq === undefined` 原地升级为完整提交消息，并清空 `turn.currentAssistantMessageId` 避免二次覆盖。 |
| 停滞活跃流补回放遇瞬时传输超时 | 不提交终态、移除已卡死的 `activeTurns` 并返回 `false`；下次 `reconcileSession` 因 `activeTurns.has(id) === false` 自动走离线全量回放并结算，既不丢消息也不卡死。 |
| 最小化 mock runtime（单测未实现 `querySessionIdle` 或 `callOps` 未返回 `records`） | `querySessionIdle` 为可选方法，未实现时回退原有保守行为；`releaseSettledActiveTurn` 对非瞬时回放异常降级记录 warn 并继续结算，确保现有测试基线全部兼容。 |

---

## 6. 涉及文件

| 文件 | 变更内容 |
|---|---|
| `src/shared/dshEngine/hostConstants.ts` | 在 `DshOpsAction` 新增 `InspectSessionIdle: 'inspectSessionIdle'`，并导出 `DshSessionIdleReason` 常量对象 |
| `dsh-bundles/lobsterai-host/plugins/remote-turn.mjs` | 新增 `analyzeSessionEventsIdle` 与 `inspectSessionIdle(ctx, payload)` |
| `dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs` | 注册 `case 'inspectSessionIdle'` 路由到 `inspectSessionIdle` |
| `src/main/libs/agentEngine/types.ts` | 在 `CoworkRuntime` 新增 `supportsLocalTurnEvidence`、`querySessionIdle` 及 `CoworkSessionIdleProof` 类型 |
| `src/main/libs/agentEngine/dshRuntimeAdapter.ts` | 三态 `turnEvidenceCapable`、`supportsLocalTurnEvidence`、`ActiveTurnState.notDispatched`、`querySessionIdle`、`settlingTurns` 及 `releaseSettledActiveTurn` 补回放 |
| `src/main/libs/agentEngine/coworkEngineRouter.ts` | 透传 `supportsLocalTurnEvidence` 与 `querySessionIdle` |
| `src/main/main.ts` | 三处桌面提交改传 `runtime.supportsLocalTurnEvidence()`；向 `SessionDeletionService` 透传 `reconcileSession` |
| `src/main/remote/remoteStore.ts` | 新增 `isPriorBootRun`、`settlePriorUndispatchedLocalRun`、`getDispatchSummary` |
| `src/main/remote/sessionCommandService.ts` | 在 `reconcileSessionOnce` 接入 Tier 1 / Tier 2 自愈结算；增强 `logRecoveryBlocked` 诊断字段 |
| `src/main/remote/sessionDeletionService.ts` | 对非活跃、非手机且 `MissingGatewayBinding` 的 `reconciling` 会话先调用 `reconcileSession` 核验结算再允许删除 |
| `tests/dshRemoteTurnEvidence.test.ts` | 覆盖 `inspectSessionIdle` 全部活态/冷态/锁冲突/子代理/未闭回合/缺失文件用例 |
| `src/main/remote/sessionCommandService.recovery.test.ts` | 覆盖 Tier 1 跨进程未派发结算、Tier 2 宿主空闲结算、#3358 存量库自愈及全部安全底线负例 |
| `src/main/remote/sessionDeletionService.test.ts` | 覆盖无绑定 `reconciling` 会话经空闲取证后可删除、以及未确认空闲/手机命令仍拒绝删除 |
| `src/main/libs/agentEngine/dshRuntimeAdapter.test.ts` | 覆盖 `hostManager.isReady() === false` 桌面提交携带 `localTurnEvidence`、附件上传期停止结算、#3367 预热非传输报错结算、`reconcileTerminalActiveTurn` 补回放及瞬时失败重试 |

---

## 7. 验收标准与验证计划

### 7.1 自动化测试

1. **定向 Vitest**：
   - `npx vitest run tests/dshRemoteTurnEvidence.test.ts src/main/remote/sessionCommandService.recovery.test.ts src/main/remote/sessionCommandService.test.ts src/main/remote/sessionDeletionService.test.ts src/main/remote/remoteStore.test.ts src/main/libs/cowork/coworkSubmissionService.test.ts src/main/libs/agentEngine/dshRuntimeAdapter.test.ts`
2. **类型检查与构建**：
   - `npm run compile:electron`
   - `npx tsc`
   - `npm run build`
3. **DSH Bundle 与升级守卫检查**（因涉及 `dsh-bundles/lobsterai-host/`）：
   - `npm run dsh:upgrade-check`
   - `npm run dsh:runtime:verify`
4. **变更文件 CI ESLint**：
   - `npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored <changed files>`

### 7.2 端到端与手工验收项

1. **复现验证（存量锁死自愈）**：构造与 #3358 一致的 SQLite 状态（`run:<sid>` 与 `runHistory` 为 `reconciling`、`statusVersion: "3"`、`error: null`、无 `gatewayRun:<sid>`、`cowork_sessions.status = 'idle'`、DSH 原生会话已 `completed`），通过 `npm run electron:dev:dsh` 启动客户端，验证启动后自动结算为 `interrupted` 且可直接续发新消息。
2. **断连压测验证（上游防漏）**：在 DSH Host 尚未就绪或主动断开 Mux 期间从桌面端发送消息并触发取消/超时，确认 `remote_state` 结算为 `interrupted`、不会残留无 `gatewayRun` 的 `reconciling`，Host 恢复后可正常发送并带有 `gatewayRun (dsh-v1)`。
3. **停滞流补回放验证**：模拟实时 `followSession` 挂起而 DSH 原生会话已写入完整 `assistant/message` 与 `turn/end (completed)`，触发恢复结算，确认 `cowork_messages` 完整补回助手回复且无重复气泡、无半成品覆写。
4. **安全回归验证**：验证正在运行的长任务、手机远控未确认命令、存在 `inputFence` 的模型切换以及退役 OpenClaw 绑定均不会被误结算。
