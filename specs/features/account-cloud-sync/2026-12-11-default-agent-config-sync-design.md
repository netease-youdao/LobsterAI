# 云端同步默认同步 Agent 配置设计文档

> 日期：2026-12-11  
> 状态：已确认  
> 基线分支：`release/2026.12.10`  
> 关联文档：[账号数据云端同步与历史任务批量同步设计文档](./2026-12-01-account-cloud-sync-and-legacy-batch-design.md) · [历史同步准入性能优化与云同步范围收口设计文档](./2026-12-11-admission-performance-and-sync-scope-design.md)

**核心设计决策基线**：

1. **将「Agent 配置同步」与「历史对话同步」解耦**：历史对话体量大、隐私敏感，由用户决定同步最近时间窗或保留本机；Agent 配置（自定义助手与已安装预置专家）数量少、体积小，且是今后所有新对话与多端协作的基础设施，开启云端同步时**默认至少同步本机可同步的 Agent 配置（不拖带旧任务）**。
2. **个人空间 vs 企业空间严格隔离（已确认产品边界）**：
   - **`local-only owned` Agent**（`owner_kind = 'owned'`、归属当前 `(userId, scopeKey)`、`cloud_sync_enabled = 0`，如关闭云同步期间新建的助手）：不涉及归属变更、零跨空间隐私风险，**在个人空间与企业空间均默认自动同步**；
   - **`anonymous` Agent**（`owner_kind = 'anonymous'`，老版本无主遗留）：归属变更后会在其他空间隐藏，**个人空间默认同步，企业空间默认不吞并**（仅自动同步企业空间自有 Agent；企业空间弹窗提供显式可选勾选，默认不勾选）。
3. **全路径闭环覆盖**：不仅修复首次开启弹窗「仅同步今后新建任务」，同步补齐「近 7 天 / 近 30 天」遗漏无近期会话 Agent、桌面端用未同步 Agent 新建对话自动补同步，以及关闭后重开云同步自动恢复自有 Agent 四个盲区。
4. **部分跳过与能力降级均不阻断开关开启**：个别 Agent 忙碌、存在异主会话或服务端暂不支持 `agent_ownership_claim_v1` 时自动部分跳过/降级，不影响云端同步开启与其余健康 Agent/任务同步。

---

## 1. 概述

### 1.1 问题/背景

当前实现中，内置主助手 `main`（`owner_kind = 'default', cloud_sync_enabled = 1`）始终可发布至云端；但所有**自定义助手与已安装的预置专家**（`agent_id !== 'main'`）要进入云端 Agent 目录（`RemoteAgentCatalog`）与 Agent 设置同步（`RemoteAgentSettingsProtocol`），均强依赖 `agentOwnership.canPublish(agentId, owner) === true`（要求 `owner_kind = 'owned'` 且 `cloud_sync_enabled = 1`）。

排查源码发现当前存在 **4 个关联盲区**：

1. **首次开启云同步点击「开启，仅同步今后新建任务」时，所有已有 Agent 配置均未同步**：
   - `LegacyHistorySyncModal.tsx` 次按钮调用 `ownershipBatchService.enableWithoutHistory()`（`src/renderer/services/ownershipBatch.ts`），该方法仅保存 `cloudSyncEnabled = true` 并调用 `dismissLegacyPrompt()`，完全未对任何未同步自定义 Agent 执行归属或开启云同步。
   - 结果：老版本遗留的 `anonymous` Agent 与关闭同步期间新建的 `local-only owned` Agent 均不可发布，手机/云端看不到这些助手、无法选用它们新建任务，也无法查看/同步其配置。
2. **选择「近 7 天（推荐）」或「近 30 天」开启同步时，近期无对话的 Agent 同样漏同步**：
   - `OwnershipBatchAssociationService.previewBatch()`（`src/main/ownershipBatchAssociation.ts`）对 `Recent7Days` / `Recent30Days` 仅通过 `deriveUnsyncedCustomAgentIds(candidateSessions)` 从窗口内会话反推 Agent。
   - 刚配好但尚无会话（0 任务）的 Agent，或超过 7/30 天未使用的 Agent 均会被遗漏。
   - 当近 7/30 天无未同步会话但存在未同步 Agent 时，`resolveDefaultBatchScope()` 回退到 `AllLegacy + customizing: true`，而默认 `selectedAgentIds` 为空 `[]`，导致用户看到一个未勾选任何项的自定义列表。
3. **开启云同步后用未同步 Agent 在电脑端新建对话，Agent 配置仍不自动同步**：
   - 续聊旧会话已通过 `ensureContinuedSessionCloudSync()` 自动纳入依赖 Agent，但新建桌面会话（`startCoworkSession` → `coworkStore.createSession`）没有对应提升逻辑。
   - 导致新会话写入 `remote_sync` 被同步上云，而其所属 Agent 仍未进入云端目录；若该 Agent 为 `local-only owned`（创建时 `syncEnabled = false` 未写 `remote_publication_origins`），`RemoteAgentCatalog.agentSummary()` 还会因 `canPublishHere === false` 返回 `null`，连新任务的 Agent 摘要都会丢失。
   - 此外，排查中同步发现 `continueCoworkSession` 内调用 `ensureContinuedSessionCloudSync` 提升 Agent 会使 `agent_ownership.version` 自增，但 `SessionCommandService.submit()` 已在调用前快照了 `versions`，随后 `assertAgentBinding()` 可能误报 `VERSION_CHANGED`。
4. **关闭云同步期间新建的 `local-only owned` Agent，重开云同步开关时不会自动恢复**：
   - 已有弹窗决策（`decision !== null`）的用户关闭云同步后新建自定义 Agent，会以 `owner_kind = 'owned', cloud_sync_enabled = 0` 落库；之后重新打开云同步开关时不弹历史弹窗，这些本就归属当前账号空间的 Agent 会一直停在仅本地态。

### 1.2 目标与非目标

**目标**：

1. **首次开启云同步（含“仅同步今后新任务”与 `AutoPrompt`）默认同步 Agent 配置**：
   - 个人空间默认同步全部可同步的自定义/预置 Agent 配置（`local-only owned` + `anonymous`），不拖带旧任务；
   - 企业空间默认仅自动同步本企业空间自有的 `local-only owned` Agent，绝不静默吞并本机无主 `anonymous` Agent，同时提供显式可选勾选供用户按需并入。
2. **「近 7 天」/「近 30 天」同步默认带上全部符合空间策略的 Agent 配置**，无窗口内会话的 Agent 仅同步配置本身，不拉取窗口外旧对话。
3. **桌面端用未同步 Agent 新建普通会话时，自动将该 Agent 纳入云同步**（个人空间覆盖 `local-only owned` + `anonymous`，企业空间仅覆盖 `local-only owned`），且 fail-open 不阻塞发消息，并同步修复续聊路径的 `VERSION_CHANGED` 风险。
4. **每次 `cloudSyncEnabled` 从 `false → true` 时（排除换机只读恢复态），自动恢复当前账号空间的 `local-only owned` Agent 云同步**。
5. **修复非选中旧会话上的非活跃历史 `reconciling` 僵尸记录误拦纯 Agent 配置同步的问题**。

**非目标**：

- 不改变既有云同步协议格式、服务端 API 契约或 `RemoteConfigureRequest` 外部 IPC 契约。
- 不将 IM 机器人或定时任务会话纳入云同步（保持 2026-12-11 排除规则不变）。
- 不绕过换机只读恢复态（`recoveryNewTasksOnly`）保护与跨账号/异主会话隔离保护。
- 不在无用户确认的情况下将本机 `anonymous` Agent 静默归属至企业空间。

---

## 2. 用户场景

### 场景 1：老用户在个人空间首次开启云同步，选择「开启，同步助手与今后新任务」

**Given** 用户在个人空间，本机存在 40 个未关联旧任务、2 个老版本 `anonymous` 自定义助手和 1 个关闭同步期间创建的 `local-only owned` 预置专家。  
**When** 用户点击开启「账号数据云端同步」，在弹窗中点击「开启，同步助手与今后新任务」。  
**Then** 云端同步开启，3 个自定义/预置助手配置立即纳入云同步并发布至云端目录；40 个旧任务保留在本机不同步；记录本次弹窗决策不再重复打扰；Toast 明确提示助手配置已同步、历史任务保留在本机。

### 场景 2：老用户在企业空间首次开启云同步，防私人匿名助手被误吞

**Given** 用户登录在「XX 公司（企业空间）」，本机存在 2 个个人时期的 `anonymous` 助手和 1 个此前在该企业空间下新建的 `local-only owned` 企业助手，以及 20 个匿名历史任务。  
**When** 用户开启云端同步并点击次按钮（未勾选“同时同步未归属自定义助手”）。  
**Then** 云端同步开启，仅 1 个企业空间自有助手自动恢复云同步；2 个 `anonymous` 助手**保持匿名不被吞并**，用户切回个人空间后仍完整可见；20 个旧任务保留在本机。若用户在企业空间显式勾选了可选框，则 2 个 `anonymous` 助手也会按确认归属至该企业空间。

### 场景 3：用户选择「近 7 天（推荐）」同步历史，近期未使用的 Agent 配置不遗漏

**Given** 个人空间老用户有 3 个未同步自定义助手：助手 A 近 7 天有 2 个任务、助手 B 仅 60 天前有 5 个任务、助手 C 为刚配置好的 0 任务助手。  
**When** 用户在弹窗中保留默认「近 7 天（推荐）」并点击「开启并一键同步历史」。  
**Then** 预览显示「本次将同步 2 个历史任务和 3 个自定义助手」；提交后仅同步助手 A 的 2 个近 7 天任务，同时 **A、B、C 三个助手的配置全部同步上云**，助手 B 的 5 个 60 天前旧任务保持在本地不动。

### 场景 4：仅存在未同步自定义助手、近 7/30 天无未同步任务

**Given** 个人空间用户近 30 天无未同步会话（0 个），但有 2 个未同步自定义助手。  
**When** 用户打开同步弹窗（首次开启或从「设置 → 数据与隐私」手动打开）。  
**Then** 弹窗默认停留在「近 7 天（推荐）」且 `eligible = true`，直接展示「本次将同步 2 个自定义助手」，用户可一键同步，不再误落入全空的「自定义选择」视图。

### 场景 5：电脑端使用未同步自定义助手新建对话，自动补齐助手配置同步

**Given** 用户已开启云端同步，某自定义助手此前因正在运行被跳过（或处于未同步态），尚为 `local-only owned`（任意空间）或 `anonymous`（个人空间）。  
**When** 用户在电脑端选中该助手发送消息新建一个普通桌面会话。  
**Then** 在创建会话并进入执行前，系统自动以不拖带旧任务的方式将该助手配置纳入云同步并刷新云端目录，不报 `VERSION_CHANGED`；若该助手当下被其他正在运行的会话占用或处于企业空间的 `anonymous` 态，则 fail-open 跳过提升，绝不阻塞本地新建对话。

### 场景 6：关闭云同步期间新建助手，重新打开云同步后自动恢复同步

**Given** 用户此前已完成首次同步决策，后来手动关闭云端同步，期间新建了 2 个自定义助手（写入 `owner_kind = 'owned', cloud_sync_enabled = 0`）。  
**When** 用户重新打开「账号数据云端同步」（或联动开启「手机远程访问」）。  
**Then** 系统在开关开启时自动将当前账号空间名下这 2 个自有助手恢复为 `cloud_sync_enabled = 1` 并触发云端目录发布，无需用户手动补同步。

---

## 3. 功能需求

### FR-1：批量归属范围扩展与空间感知的 Agent 候选策略

1. 在 `src/shared/ownership/constants.ts` 的 `OwnershipBatchScope` 中新增 `AgentsOnly: 'agents_only'`。
2. 在 `src/shared/ownership/types.ts` 中：
   - `OwnershipBatchPreviewRequest` 新增可选字段 `includeAnonymousAgents?: boolean`；
   - `LegacyOwnershipSummary` 新增可选字段 `syncableLocalOnlyOwnedAgentCount?: number` 与 `syncableAnonymousAgentCount?: number`。
3. `OwnershipBatchAssociationService.previewBatch()` 按下表解析候选集：

| Scope | 个人空间（`!isEnterpriseScope`） | 企业空间（`isEnterpriseScope`） |
| --- | --- | --- |
| `AgentsOnly` | 0 会话（`EMPTY_SESSION_SET`）+ 全部 `local-only owned` 与 `anonymous` 自定义 Agent | 0 会话（`EMPTY_SESSION_SET`）+ 全部本空间 `local-only owned` Agent；仅当 `includeAnonymousAgents === true` 时包含 `anonymous` Agent |
| `Recent7Days` / `Recent30Days` | 窗口内会话 + 全部 `local-only owned` 与 `anonymous` 自定义 Agent（无窗口内会话的 Agent 仅同步配置本身，不拖带窗口外旧任务） | 窗口内会话 + 全部本空间 `local-only owned` Agent + 窗口内会话引用的 `anonymous` Agent（仅当 `includeAnonymousAgents === true` 时扩展到全部 `anonymous` Agent） |
| `AllLegacy` | 全部未关联会话 + 全部 `local-only owned` 与 `anonymous` 自定义 Agent | 同左（用于「自定义选择」完整展示，由用户逐项勾选） |
| `Selected` | 保持既有按显式 `sessionIds` / `agentIds` 解析 | 保持既有按显式 `sessionIds` / `agentIds` 解析 |

4. 当 `Recent7Days` / `Recent30Days` 包含无窗口内会话的自定义 Agent 时，不再因 `requirePlannedSessionForPartialFallback = true` 丢弃纯 Agent 单元：对于无窗口内会话、仅同步配置的 Agent，允许在部分历史会话损坏时通过 `EMPTY_SESSION_SET` 回退仅同步 Agent 配置本身。
5. `commitBatch()` 幂等兼容：若某个原计划为 `local-only owned` 的 `Agent` 单元在 `preview` 之后、`commitBatch` 之前已被同一账号空间开启 `cloud_sync_enabled = 1`（例如 `submitEnableSettings` 刚自动恢复），`commitBatch` 仍继续提交该单元下的 `associatedSessionIds`，并将该 Agent 计入本次 `committedAgentIds`（仅当 `updatedAt >= plan.createdAt` 且同属当前 `owner`），避免漏提交会话或 Toast 计数为 0。

### FR-2：首次开启弹窗与 `enableWithoutHistory` 升级

1. `ownershipBatchService.enableWithoutHistory()`：
   - 开启云同步开关成功后（且非 `recoveryNewTasksOnly` 态）：
     - 若存在按当前空间策略（及企业空间可选勾选状态）需要同步的自定义 Agent，自动执行 `previewBatch({ scope: OwnershipBatchScope.AgentsOnly, includeAnonymousAgents, includeItems: false })` → 若 `eligible` 则 `commitBatch(...)`；
     - 若 `preview` 发现所有候选 Agent 均忙碌或被服务端 `agent_ownership_claim_v1` 暂缓，**不阻断开关开启**，继续调用 `dismissLegacyPrompt()` 关闭弹窗并给出温和提示。
2. `AutoPrompt` 弹窗区分语义：
   - 点击次按钮（`保留旧任务（仅同步助手配置）` / `仅保留在本机`）走 `enableWithoutHistory()`（按空间策略同步 Agent 配置 + 记 `dismissed`）；
   - 点击关闭 / `Esc`（`dismissOrClose()`）仅调用 `dismissLegacyPrompt()` 关闭弹窗，不意外修改任何 Agent 归属。
3. 弹窗文案与企业空间可选勾选：
   - 个人空间存在可同步自定义助手时，次按钮展示「**开启，同步助手与今后新任务**」（`AutoPrompt` 展示「**保留旧任务，仅同步助手**」）；无未同步自定义助手时保持「开启，仅同步今后新建任务」/「仅保留在本机」；
   - 企业空间存在本空间自有 `local-only owned` 助手时，次按钮展示「**开启，同步本空间助手与新任务**」；若同时存在本机无主 `anonymous` 助手（且未处于自定义选择视图），在企业警示区下方展示默认**不勾选**的复选框：「同时将本机 {count} 个未归属自定义助手同步至此企业空间（切回个人空间后将隐藏）」。
4. `resolveDefaultBatchScope(summary)` 优化：
   - `recent7DaysSessionCount > 0` → `Recent7Days`；
   - 否则 `recent30DaysSessionCount > 0` → `Recent30Days`；
   - 否则若当前空间默认可同步 Agent 数 > 0（个人空间 `syncableAgentCount > 0`，企业空间 `syncableLocalOnlyOwnedAgentCount > 0`）→ `Recent7Days`（直接呈现可一键同步的自定义助手数量，不再落入空自定义列表）；
   - 否则 → `AllLegacy` + `customizing: true`。

### FR-3：桌面端新建会话自动同步目标 Agent（及续聊版本刷新修复）

1. 在 `src/main/libs/cowork/` 新增 `agentCloudSyncOptIn.ts`，导出 `ensureNewSessionAgentCloudSync()`：
   - 仅在已登录、`remoteCloudSyncEnabled(owner) === true`、非远端指令、非 `main`、非自动化（非 IM / 非定时任务）的桌面端新建会话路径调用；
   - 快速路径：若目标 Agent 已 `cloudSyncEnabled === true` 或不存在/已删除，O(1) 直接返回 `Skipped`；
   - 空间策略：`local-only owned` 在任意空间均自动开启云同步；`anonymous` 仅在 `!isEnterpriseScope` 且服务端支持 `agent_ownership_claim_v1` 时自动提升（以 `scopedSessionIds = EMPTY_SESSION_SET` 仅提升 Agent 本身，不拖带旧任务，并写入 `ownership_association_operations` 回执）；企业空间下的 `anonymous` Agent 直接 `Skipped`；
   - 并发与安全：通过 `resolveOwnershipComponent` + `assertOwnershipResourcesIdle` + `ownershipOperationGate.tryAcquire` 保证原子与空闲；任意忙碌或冲突均 **fail-open** 返回 `BlockedFailOpen`，绝不阻塞本地新建会话。
2. 调用时机：在 `submitStart` 进入 `remoteSessionCommands.submit()` 之前（校验 `!isAuthGateBlocked()` 与 `!currentRemoteExecution()?.commandId` 之后）调用 `ensureNewSessionAgentCloudSync()`，从而在 `submit()` 快照 `versions` 之前完成提升并释放写锁，彻底避免与自身锁冲突或触发 `VERSION_CHANGED`。
3. 同步修复 `continueCoworkSession` 既有隐患：在 `SessionCommandService` 的 `ExecutionContext` 上提供仅限本地执行使用的 `refreshAgentVersions?(agentIds: string[])`，当 `ensureContinuedSessionCloudSync` 在 `continueCoworkSession` 内成功提升自定义 Agent 后刷新当前上下文的 `versions` 快照，消除续聊触发 `VERSION_CHANGED` 的风险。

### FR-4：开关重开自动恢复自有 `local-only owned` Agent

1. 在 `src/main/libs/cowork/agentCloudSyncOptIn.ts` 导出 `enableLocalOnlyOwnedAgentsForCloudSync()`：
   - 查询当前 `(owner.userId, owner.scopeKey)` 下全部 `owner_kind = 'owned' AND deleted_at IS NULL AND agent_id != 'main' AND cloud_sync_enabled = 0` 的 Agent（**绝不触碰 `anonymous` Agent**）；
   - 逐个执行 `resolveOwnershipComponent(..., { scopedSessionIds: EMPTY_SESSION_SET })` + `assertOwnershipResourcesIdle` + `ownershipOperationGate.tryAcquire`，对健康空闲的 Agent 在事务内调用 `agentOwnership.enableCloudSyncForOwned(agentId, owner, now)`，完成后 `flushChanges()` 并触发远端目录刷新与 `OwnershipIpc.Changed` 广播；
   - 单个 Agent 忙碌或异常时 fail-open 跳过，不影响开关开启和其余 Agent。
2. 在 `src/main/ipcHandlers/remote/handlers.ts` 的 `RemoteIpc.Configure` 路径中，当 `cloudSyncEnabled` 由 `false → true` 且当前账号代次未变且 `!nextState.recoveryNewTasksOnly` 时调用 `deps.onCloudSyncEnabled?.(owner)`，统一覆盖设置页开关、手机远控前置确认与 `ConfirmEnableBoth` 全部入口。

### FR-5：纯 Agent 同步时非选中旧会话的僵尸态豁免

在 `src/main/ownershipScopeResolver.ts` 中，当 `targetKind === OwnershipTargetKind.Agent` 执行空闲检查时，原逻辑用 `retainedSessionIds?.has(id)` 判断“该会话本次不关联”以豁免非活跃历史 `reconciling` 僵尸记录与停滞未知 `inbox` 记录；在 `scopedSessionIds` 存在（如 `AgentsOnly` / `Recent7Days`）时，未选中的旧会话既不在 `associated` 也不在 `retained`，导致误拦截。改为基于 `nonAssociatedSessionIds`（`resources.sessionIds` 中不在 `associated` 的会话）进行豁免，仍严格拦截所有真正 `running` / `waiting_approval` / 活跃 run / 活跃指令。

---

## 4. 实现方案

### 4.1 整体流转图

```mermaid
flowchart TD
  subgraph FirstEnable["首次开启云同步（存在未决策历史）"]
    Modal["LegacyHistorySyncModal"] --> Choice{"用户选择"}
    Choice -- "近 7 天 / 近 30 天" --> CommitWindow["submitEnableSettings(true)<br/>+ commitBatch(Recent7d/30d)<br/>含全部空间允许的 Agent 配置"]
    Choice -- "开启，同步助手与新任务" --> EnableOnly["submitEnableSettings(true)<br/>→ 自动恢复本空间 local-only Agent"]
    EnableOnly --> AgentsOnly{"个人空间或企业已勾选<br/>同步匿名助手？"}
    AgentsOnly -- 是 --> CommitAgents["commitBatch(AgentsOnly)<br/>仅同步 Agent 配置，0 旧任务"]
    AgentsOnly -- 否 --> DismissOnly["dismissLegacyPrompt()<br/>企业空间不吞并匿名 Agent"]
    CommitAgents --> DismissOnly
  end

  subgraph ReEnable["直接开启 / 重开云同步（无弹窗）"]
    ToggleOn["RemoteIpc.Configure: cloudSync false→true"] --> RestoreOwned["enableLocalOnlyOwnedAgentsForCloudSync()<br/>仅恢复本账号空间 local-only owned Agent"]
  end

  subgraph NewChat["桌面端用未同步 Agent 新建对话"]
    Start["submitStart (桌面本地)"] --> PreOptIn["ensureNewSessionAgentCloudSync()<br/>个人: local-only + anonymous<br/>企业: 仅 local-only<br/>EMPTY_SESSION_SET, fail-open"]
    PreOptIn --> Submit["remoteSessionCommands.submit()<br/>快照最新 agent version 并创建会话"]
  end
```

### 4.2 关键模块与改动清单

1. **共享契约**：
   - [src/shared/ownership/constants.ts](file:///Users/wangning/Dev/test3/LobsterAI/src/shared/ownership/constants.ts)：`OwnershipBatchScope` 新增 `AgentsOnly: 'agents_only'`。
   - [src/shared/ownership/types.ts](file:///Users/wangning/Dev/test3/LobsterAI/src/shared/ownership/types.ts)：扩展 `LegacyOwnershipSummary` 与 `OwnershipBatchPreviewRequest`。
2. **归属解析与批量引擎**：
   - [src/main/ownershipScopeResolver.ts](file:///Users/wangning/Dev/test3/LobsterAI/src/main/ownershipScopeResolver.ts)：
     - `resolveOwnershipComponent` 支持 `allowSyncedOwnedAgent?: boolean`（用于 `commitBatch` 对刚恢复的同主 `local-only owned` Agent 幂等提交其会话）；
     - 修正 `assertOwnershipResourcesIdle` / `assertOwnershipResourcesIdleFromSnapshot` 在 `scopedSessionIds` 场景下对非选中旧会话的非活跃历史僵尸记录豁免。
   - [src/main/ownershipBatchAssociation.ts](file:///Users/wangning/Dev/test3/LobsterAI/src/main/ownershipBatchAssociation.ts)：
     - `getLegacySummary()` 统计并返回 `syncableLocalOnlyOwnedAgentCount` 与 `syncableAnonymousAgentCount`；
     - `previewBatch()` 支持 `OwnershipBatchScope.AgentsOnly` 与 `includeAnonymousAgents`，并按 FR-1 表格更新 `Recent7Days` / `Recent30Days` 的 `candidateAgentIds`；
     - `BatchUnit` 记录 `originallyLocalOnlyOwned`、`BatchPlan` 记录 `createdAt`，`commitBatch()` 对刚同步的同主 `local-only owned` Agent 保持幂等并正确输出 `committedAgentIds`；
     - `previewBatch()` 的 `fingerprint` 纳入 `includeAnonymousAgents` 保证计划校验严谨。
3. **Agent 自动同步领域模块（新建）**：
   - `src/main/libs/cowork/agentCloudSyncOptIn.ts`：
     - `ensureNewSessionAgentCloudSync(deps, agentId, owner)`
     - `enableLocalOnlyOwnedAgentsForCloudSync(deps, owner)`
   - [src/main/remote/sessionCommandService.ts](file:///Users/wangning/Dev/test3/LobsterAI/src/main/remote/sessionCommandService.ts)：`ExecutionContext` 增加可选 `refreshAgentVersions?(agentIds: string[])`，在 `!inherited?.commandId` 本地执行上下文内允许刷新已提升 Agent 的版本快照。
   - [src/main/ipcHandlers/remote/handlers.ts](file:///Users/wangning/Dev/test3/LobsterAI/src/main/ipcHandlers/remote/handlers.ts)：`registerRemoteHandlers` 依赖增加可选 `onCloudSyncEnabled?(owner: RemoteOwner): void`，在 `cloudSyncEnabled` 由 `false → true` 且非 `recoveryNewTasksOnly` 且账号未切换时触发。
   - [src/main/main.ts](file:///Users/wangning/Dev/test3/LobsterAI/src/main/main.ts)：仅做轻量装配——`submitStart` 前调用 `ensureNewSessionAgentCloudSync`，`continueCoworkSession` 回调调用 `execution?.refreshAgentVersions`，`registerRemoteHandlers` 传入 `onCloudSyncEnabled`。
4. **渲染层服务、弹窗与国际化**：
   - [src/renderer/services/ownershipBatch.ts](file:///Users/wangning/Dev/test3/LobsterAI/src/renderer/services/ownershipBatch.ts)：
     - `BatchOwnershipPanelState` 增加 `includeAnonymousAgents: boolean`（默认：个人空间 `true`，企业空间 `false`）及 `setIncludeAnonymousAgents(value: boolean)`；
     - 预览缓存 key 纳入 `includeAnonymousAgents`；
     - `resolveDefaultBatchScope()` 考虑当前空间默认可同步 Agent 数；
     - `enableWithoutHistory()` 在开启云同步后自动提交 `AgentsOnly` 批次（若当前空间策略有待同步 Agent）再记录 `dismissLegacyPrompt`；
     - `dismissOrClose()` 在 `AutoPrompt` 下仅调用 `dismissLegacyPrompt()`，不触碰 Agent。
   - [src/renderer/components/ownership/LegacyHistorySyncModal.tsx](file:///Users/wangning/Dev/test3/LobsterAI/src/renderer/components/ownership/LegacyHistorySyncModal.tsx)：
     - 根据空间与待同步 Agent 数量展示清晰次按钮文案；
     - 企业空间且存在可同步匿名 Agent（非自定义模式）时展示默认不勾选的显式复选框。
   - [src/renderer/services/i18n.ts](file:///Users/wangning/Dev/test3/LobsterAI/src/renderer/services/i18n.ts)：补齐中英文双语词条。

---

## 5. 边界情况

| 场景 | 处理方式 |
| --- | --- |
| 个人空间点击「开启，同步助手与今后新任务」时，某匿名助手正有任务在运行 | `AgentsOnly` 批量引擎按分量跳过该忙碌助手，其余空闲助手正常同步上云，开关保持开启，Toast 提示稍后可在「数据与隐私」补同步；待任务结束后若用户用该助手新建对话也会自动补同步。 |
| 服务端暂未支持 `agent_ownership_claim_v1` | `local-only owned` 助手不受影响直接同步；`anonymous` 助手进入 `deferredAgentIds` 暂缓，不阻断开关开启、任务同步或弹窗关闭。 |
| 换机备份恢复首次启动（`recoveryNewTasksOnly = true`） | `enableLocalOnlyOwnedAgentsForCloudSync` 与 `enableWithoutHistory` 的 `AgentsOnly` 均显式跳过，保持换机只读恢复保护。 |
| 企业空间用户点击「开启，仅同步今后新建任务」（未勾选匿名助手） | 仅同步本企业空间自有的 `local-only owned` 助手，本机 `anonymous` 助手保持匿名；切回个人空间后仍完整可见且在个人空间开启同步时默认同步。 |
| 企业空间用户在开启云同步态下，用某 `anonymous` 助手直接新建对话 | 新会话正常创建并同步（携带 `anonymous` 摘要），`ensureNewSessionAgentCloudSync` 识别企业空间跳过提升，绝不静默吞并该 `anonymous` 助手。 |
| 个人空间用户有 1 个 `local-only owned` 助手 + 3 个会话，点击「开启并一键同步历史」 | `submitEnableSettings` 恢复该助手后，`commitBatch` 通过 `allowSyncedOwnedAgent` 幂等提交 3 个会话并将刚同步的助手计入结果，不丢会话、Toast 计数准确。 |
| 并发发两条同一未同步自定义助手的新对话 | 第一条拿到 `ownershipOperationGate.tryAcquire` 写锁完成提升；第二条 `tryAcquire` 返回 `null` 后 fail-open 直接进入 `submit()` 等待第一条释放锁，读到最新 `version`，互不冲突。 |
| 用户在 `AutoPrompt` 弹窗按 `Esc` 或点关闭 | 仅记录 `dismissed` 并关闭弹窗，不修改任何 Agent 归属；点次按钮「保留旧任务，仅同步助手」才执行 `AgentsOnly` 同步。 |
| 定时任务 / IM 机器人新建会话 | 不经过 `submitStart` 桌面新建路径，且 `remoteCloudSyncEnabled` 排除自动化会话，行为不受影响。 |

---

## 6. 涉及文件

| 层级 | 文件路径 | 变更类型 |
| --- | --- | --- |
| 共享契约 | `src/shared/ownership/constants.ts`、`src/shared/ownership/types.ts` | 修改 |
| 主进程归属与批量 | `src/main/ownershipScopeResolver.ts`、`src/main/ownershipBatchAssociation.ts` | 修改 |
| 主进程 Agent 自动同步 | `src/main/libs/cowork/agentCloudSyncOptIn.ts` | 新增 |
| 主进程远控与入口装配 | `src/main/remote/sessionCommandService.ts`、`src/main/ipcHandlers/remote/handlers.ts`、`src/main/main.ts` | 修改 |
| 渲染端服务与弹窗 | `src/renderer/services/ownershipBatch.ts`、`src/renderer/components/ownership/LegacyHistorySyncModal.tsx` | 修改 |
| 国际化 | `src/renderer/services/i18n.ts` | 修改 |
| 单元测试 | `src/main/ownershipBatchAssociation.test.ts`、`src/main/libs/cowork/agentCloudSyncOptIn.test.ts`、`src/main/ipcHandlers/remote/handlers.test.ts`、`src/renderer/services/ownershipBatch.test.ts`、`src/renderer/components/ownership/LegacyHistorySyncModal.test.ts` | 新增/修改 |

---

## 7. 验收标准

1. **核心功能验证**：
   - 个人空间点击「开启，同步助手与今后新任务」后，所有空闲的 `anonymous` 与 `local-only owned` 自定义/预置 Agent 的 `cloud_sync_enabled = 1` 且发布到云端目录，旧任务保持未归属/未同步；
   - 企业空间未勾选匿名助手时，仅同步本企业空间 `local-only owned` Agent，所有 `anonymous` Agent 保持 `anonymous`；勾选后可同步；
   - 个人空间「近 7 天」/「近 30 天」同步会同步全部空闲自定义 Agent 配置（含 0 会话与窗口外旧任务所属 Agent），且不拖带窗口外旧任务；
   - 桌面端用未同步 Agent 新建普通会话时，个人空间自动同步 `local-only owned` + `anonymous`，企业空间仅自动同步 `local-only owned`，均不触发 `VERSION_CHANGED`；
   - 关闭云同步期间新建自定义 Agent 后重新打开云同步，自动恢复其云同步状态。
2. **代码质量与测试门禁**：
   - 上述新增与修改的 Vitest 单测全部通过（`npm test -- ...`）；
   - `npm run compile:electron` 与 `npx tsc` 均无类型错误；
   - 所有改动文件通过 CI ESLint 校验（`npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored <files>`）。
