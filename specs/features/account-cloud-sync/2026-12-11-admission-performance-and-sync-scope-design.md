# 历史同步准入性能优化与云同步范围收口设计文档

> 日期：2026-12-11  
> 状态：已确认（待实现）  
> 基线分支：`release/2026.12.10`  
> 关联文档：[账号数据云端同步与历史任务批量同步设计文档](./2026-12-01-account-cloud-sync-and-legacy-batch-design.md) · [桌面端加固方案](../mobile-remote-control/2026-11-28-dsh-desktop-hardening-design.md)

**核心设计决策基线**：

1. **根治准入慢路径性能退化（P0）**：消除增量准入（Admission）阶段 `validating` 的 `O(S × M)` 全表扫描与 `archiving` 的 `O(N² / 32)` 临时 B-Tree 排序，改为索引查找 + 15–20 ms 时间片批处理；修正 `budget()` 计数模型、`RemoteBridge` 调度抖动与完成路径收尾一致性，将重度用户首次准入耗时从数十分钟压降至秒级且不再卡顿主线程。
2. **默认阻断 IM 机器人与定时任务云同步（P1）**：IM 机器人对话（POPO/微信/飞书/钉钉/企微/QQ/Telegram/Discord）与定时任务会话默认不纳入云端同步（`syncEnabled = false`），**同时保留本地账号归属隔离（`cowork_session_ownership`）与跨环境自动化执行边界（`remote_publication_origins`）**；存量未上云记录安全脱钩，存量已上云记录**停止推送新消息、保留删除同步、不主动清空手机端已可见旧记录**。
3. **历史批量同步默认收口至近 7 天、去掉「全部历史」选项，且旧桌面会话续聊自动上云（P1）**：
   - 历史批量同步确认弹窗默认选中「**近 7 天（推荐）**」（新增 `OwnershipBatchScope.Recent7Days`），保留「**近 30 天**」与「**自定义选择**」切换项，**移除「全部历史」单选项**；近 7 天无待同步历史时自动回退至「近 30 天」或「自定义选择」；
   - 普通桌面端未同步老会话（含已归属 `local-only owned` 与可安全关联的匿名历史会话，排除 IM / 定时任务）在云同步开启态下**于电脑端继续发消息时，自动纳入云同步**。
4. **准入状态精细化呈现（P2）**：区分「后台正在分批整理（`in_progress`）」与「异常受阻暂停（`paused`）」，整理进行中不再误报“已暂停自动整理”，并隐藏无效的「重新连接」按钮。

---

## 1. 概述

### 1.1 问题与背景

在 `2026.12.9` 线上反馈中，重度桌面端用户在「设置 → 设备管理」页面持续停留在在线态下的异常提示：

- 界面显示橙色文案：**「历史同步数据较多，已暂停自动整理；电脑端可继续使用。」**，下方提供「**重新连接**」按钮；
- 用户连续点击「重新连接」无法恢复；
- 根据现场日志包（Windows x64，从 `2026.12.3` 升级至 `2026.12.9`，3.5 天内产生 117 个活跃会话、15,384 条持久化消息，单会话最高 1,157 条消息，主进程 RSS 415.4 MB）：
  - `02:35:16Z` 首次激活同步目标时触发 `RemoteSyncAdmissionBudgetError`，进入 `admissionDeferred = true`；
  - **Phase 1（`archiving`，`02:35:17Z–02:37:12Z`，约 2 分钟）**：`remote_loop` 执行 `383 + 650 = 1,033` 个分页 tick；
  - **Phase 2（`validating`，`02:37:12Z–02:47:49Z`，持续 10.5+ 分钟仍未完成）**：`remote_loop` 速率骤降至 `58–160` 次/分钟，每分钟最大单次耗时 `spanMaxMs` 稳定在 **`563–776 ms`**，主进程出现 **49 次 `event_loop_lag`（`207–564 ms`）**；
  - 全过程无 `command_recovery` / `command_claim` / `history_sync` 执行，也无 `remote.admission.deferred` 报错；用户连点 3 次「重新连接」均立即重新命中未完成准入任务。

与此同时，排查日志与源码还暴露出**同步范围过宽**的结构性放大效应：

- **IM 机器人与定时任务目前实际都在同步上云**：日志中消息量排名第 2 的超大对话（`1,032` 条消息）即为 POPO IM 机器人会话；定时任务新建会话同样默认写入 `remote_sync`。这两类会话既不支持交互式提问 UI，又极易持续膨胀成超长对话，IM 群聊/他人私聊还存在第三方内容上云的隐私风险。
- **历史批量同步默认“全部历史”过重**：[2026-12-01 设计文档](./2026-12-01-account-cloud-sync-and-legacy-batch-design.md) 将历史批量同步弹窗默认选项定为「全部历史任务（`AllLegacy`）」，老用户一键确认后容易把数月前的大量低价值历史会话全部拉入云同步队列。

### 1.2 根因分析

结合 `release/2026.12.10` 源码与 `better-sqlite3` `EXPLAIN QUERY PLAN` 实测，问题由以下 4 个叠加缺陷导致：

#### 1. `validating` 阶段按单会话循环，却反复全表扫描 `cowork_messages` 与 `remote_state`（`O(S × M)`）

`RemoteSyncTargetStore.resumeAdmission()`（`src/main/remote/remoteSyncTargetStore.ts:380-405`）每次 tick 仅处理 **1 个会话**（`ORDER BY local_id LIMIT 1`），对每个未上云的本地会话（`isPristine === true`）依次调用 `isPristine()` → `validateAssociated()` → `claim(..., new Set([row.local_id]))` → `history(..., selected)`：

- **`tagExecution()` 未下推 `selected` 且全表加载 `remote_state`**（`remoteSyncTargetStore.ts:171-197`）：
  - L192–196 查询 `cowork_messages` 使用 `WHERE session_id IN (${ownSessions}) AND json_valid(metadata) AND json_type(metadata,'$.remoteRunId')='text'`，忽略 `selected` 参数，扫描该账号**全部历史消息**并逐行解析 JSON，最后才在 JS 中过滤 `if (selected && !selected.has(row.session_id)) continue;`——完全浪费了已有的 `idx_cowork_messages_session_id` 索引（`src/main/sqliteStore.ts:206`）。
  - L174 调用 `this.state()`（`SELECT key, value FROM remote_state`），每校验 1 个会话都全表加载一次 `remote_state`；存在 `previousId` 时 `claim()` L338、L349 还会再全表扫两次 `remote_state`。
- **`history()` 索引失效 + 重复扫描**（`remoteSyncTargetStore.ts:267-285`）：
  - L268 先调用 `this.rows(owner)` 拉出全部 `remote_sync` 行再在 JS 过滤；
  - L271 `WHERE key=? OR key LIKE ?` 因 `OR` + SQLite 默认大小写不敏感 `LIKE`，`EXPLAIN QUERY PLAN` 实测退化为 **`SCAN remote_state`**；
  - L276 再次读取该会话全部 `cowork_messages` 并逐条 `JSON.parse(metadata)`。
- **同一会话的重复读取与无早退扫描**：
  - `isPristine()` 与 `validateAssociated()`（`remoteSyncTargetStore.ts:391-392`）连续两次对同一会话调用 `readRemoteAdmissionAssociatedStates()`（`src/main/remote/remoteDisplayHealthAdmission.ts:53-99`）；
  - `migrateVerifiedRemoteTargetFileRouting()`（`src/main/remote/remoteEnvironmentMigration.ts:98-113`）当 `aliases.size > 0` 但 `byId` 为空（pristine 会话 `device_id = ''`）时未早退，仍全量扫描 `fileOutput:` / `desktopAsset:` / `fileTerminalBoundary:` 前缀。

#### 2. `archivePage()` SQLite 执行计划退化（`O(N² / 32)`）与分页上限过小

- `RemoteSyncAdmissionStore.archivePage()`（`src/main/remote/remoteSyncAdmission.ts:67-76`）执行：
  ```sql
  SELECT rowid AS evidence_rowid, ... FROM <table>
  WHERE rowid > ? AND <column> IN (<owned>)
  ORDER BY rowid LIMIT 32
  ```
- 对复合主键表（`remote_outbox`、`remote_projection`、`remote_object_state`、`remote_reply_contents`、`remote_reply_chunks`），`EXPLAIN QUERY PLAN` 实测 SQLite 选中了 `sqlite_autoindex_... (session_id=?)` + **`USE TEMP B-TREE FOR ORDER BY`**，即每翻 32 行都要重扫该账号全部行并重算 `octet_length`；同样问题也存在于 `archive()`（`remoteSyncAdmission.ts:185`、`remoteSyncTargetStore.ts:214`）。
- 归档 `remote_state` 时（`remoteSyncAdmission.ts:95-97`），每条记录都执行一次针对 `remote_sync` 的 `instr`/`substr` 相关子查询。
- 单页硬编码上限 32 行 / 256 KiB，导致归档本身就需要上千次 tick。

#### 3. `budget()` 阈值模型过严，普通老用户首启必中慢路径

- `admissionBudget`（`remoteDisplayHealthAdmission.ts:13`）固定为 `rows: 2000`，而 `budget()`（`remoteSyncAdmission.ts:123-133`）将整张 `cowork_messages` 计入这 2,000 行上限。
- `cowork_messages` 本身并不会被归档进 `remote_sync_admission_evidence`，且绝大多数本地消息并不含 `remoteRunId`；只要老用户有 2–3 个长对话，首启必然超限降级。

#### 4. 调度抖动、收尾遗漏、空转与 UI 误导

- **无意义随机抖动**：`RemoteBridge.tick()` 在 `admissionDeferred` 分支设 `backoff = 100`（`remoteBridge.ts:1308`），但 `finally` 统一叠加 `+ Math.floor(Math.random() * 1000)`（`remoteBridge.ts:1403`），空闲时每步白等约 600 ms。
- **阻塞期空转与收尾遗漏**：
  - `availability.context`（`remoteBridge.ts:409-410`）未判断 `!this.admissionDeferred`，导致准入未完成期间高频空转；
  - `RemoteBridge.resumeAdmission()` 完成路径（`remoteBridge.ts:1969-1998`）遗漏了正常激活路径（`remoteBridge.ts:1904-1905`）中的 `publicationOrigins.confirm(..., this.targetId)` 与 `agentOwnership?.flushChanges()`；
  - `RemoteSyncTargetStore.resumeAdmission()` 完成路径（`remoteSyncTargetStore.ts:406-409`）未对齐 `activatePartial()` 的 `restoreScheduling`、`retentionFence`、`migrateVerifiedRemoteTargetCatalogRouting` 与 `materializeRemotePreparedInputSources` 收尾动作；
  - `resumeAdmission()` 缺少 `remotePerformance` 阶段埋点，线上只能看到 `event_loop_lag` 却在 `recentSlow` 中看不到具体阶段。
- **UI 文案与按钮误导**：`RemoteSyncHealth` 仅暴露布尔值 `admissionDeferred`，`RemoteDeviceSettings.tsx:419-449` 将正常后台增量准入一律展示为「已暂停自动整理」并显示「重新连接」按钮。

### 1.3 目标与非目标

#### 目标

1. **准入性能提升 2 个数量级**：消除所有 `O(S × M)` / `O(N²)` 全表扫描，按 15–20 ms 时间片推进增量准入；单次同步事务耗时控制在 20 ms 级别，1,000 会话 / 100,000 消息规模在数秒内完成准入，不再触发主线程明显卡顿。
2. **严格维持既有安全与数据不变量**：原始证据表只读归档、绝不截断超限（> 1 MiB）记录、保持跨账号/跨空间严格隔离、保持 `remote_sync_admission_evidence` 与 `remote_sync_session_admissions` 完整性契约。
3. **默认阻断 IM 机器人与定时任务云同步**：新建、续聊、子代理/fork 及历史批量同步均不将 IM 机器人或定时任务会话纳入云端同步，同时 100% 保持本地账号隔离与自动化执行防串号机制；对存量未上云/已上云记录提供确定性安全收敛。
4. **历史批量同步默认近 7 天 + 移除“全部历史” + 续聊自动上云**：降低首次批量同步对本地与云端的冲击，只保留「近 7 天（推荐）」「近 30 天」「自定义选择」三个范围；同时当用户在电脑端续聊超过 7 天的普通未同步老会话时自动将其纳入云同步，兼顾轻量默认与活跃任务不丢失。
5. **UI 状态准确、无误导操作**：明确区分「后台正在整理」与「受阻暂停」，消除无效的「重新连接」引导。

#### 非目标

- 不改变既有云同步协议格式、服务端 API 契约或 DSH 上游运行时（不新增 `scripts/dsh-patches/`）。
- 不对「已上云的普通桌面端历史会话」按 7 天自动清理云端数据（7 天默认范围仅作用于历史批量同步的默认选择，不删除用户已同步的历史）。
- 本期不新增“单条定时任务或单个 IM 会话手动开启云同步”的 UI 开关（待后续如有明确手机端查看需求时再按独立能力演进）。
- 不绕过或削弱 `RemoteSyncAdmissionStore` 对损坏 JSON、超 1 MiB 记录、跨设备/跨 epoch 冲突的隔离保护。

---

## 2. 用户场景

### 场景 1：重度老用户升级或首次启用云同步，秒级无卡顿完成准入

- **Given** 用户本地 SQLite 存在 1,000+ 会话、100,000+ 条 `cowork_messages`（其中含普通桌面会话、IM 机器人会话和定时任务会话），此前未绑定当前 `syncTarget`。
- **When** 用户升级并开启云同步 / 连接设备触发 `targets.activate()`。
- **Then**
  - 若需归档的远端同步表及含 `remoteRunId` 的消息量在预算内，直接一次性完成激活，不触发 `admissionDeferred`；
  - 若远端历史表确实超预算进入增量准入，后台按时间片（≤ 20 ms/tick，无随机 1s 抖动）在数秒内自动完成 `archiving` → `validating` → `complete`，期间界面操作流畅、无 200 ms+ 事件循环卡顿，完成后自动恢复正常同步与在线控制。

### 场景 2：已卡在 `admissionDeferred` 的存量用户升级后自动断点续传完成

- **Given** 用户在 `2026.12.9` 上已生成未完成的 `remote_sync_admission_jobs`（停留在 `archiving` 或 `validating` 中途）。
- **When** 用户升级到修复版本并启动应用。
- **Then** 系统从持久化的 `table_index`/`row_cursor`/`task_cursor` 自动续传，借助优化后的索引查询与时间片批处理在数秒内完成剩余任务并原子提交 `remote_sync_target_active`，无需重装、清库或手动点击「重新连接」。

### 场景 3：IM 机器人收到消息新建会话，保留本地账号隔离但不上云

- **Given** 用户已登录账号 A 且开启了「账号数据云端同步」与「手机远程访问」。
- **When** 飞书 / POPO / 微信等 IM 机器人收到私聊或群聊消息，创建新会话并执行回复。
- **Then**
  - 会话写入 `cowork_session_ownership`（`owner = A`, `confirmed`, `source = 'bound_automation'`）与 `remote_publication_origins`，多账号切换时严格隔离（切到账号 B 看不到账号 A 的 IM 记录），`prepareAutomationTurn` 与 `automationSessionFilter` 正常工作；
  - **不写入 `remote_sync`**，不产生云端 projection/快照/附件上传；
  - 「设置 → 数据与隐私」的历史同步统计与批量同步弹窗中**不出现**该 IM 会话，也不会将其计为“未同步本地历史”。

### 场景 4：定时任务执行创建会话，保留本地隔离但不上云；存量任务平滑收敛

- **Given** 用户配置了定时任务并处于云同步开启态；同时老用户库中可能存在旧版本遗留的定时任务/IM `remote_sync` 行（部分从未上云，部分曾同步上云）。
- **When** 定时任务触发执行，或客户端升级启动完成迁移/同步调度。
- **Then**
  - 新建定时任务会话及由其派生的子代理会话均不写入 `remote_sync`，仅保留本地账号归属；
  - 存量**从未上云（pristine）**的定时任务 / IM `remote_sync` 行安全脱钩退出云同步，不再参与同步与计数；
  - 存量**曾上云（`ack_seq > 0` 或已绑定 `device_id`）**的定时任务 / IM 会话不再向云端推送新的消息/内容增量，但保留删除墓碑同步能力，用户在桌面端删除该会话时云端仍可干净删除。

### 场景 5：老用户开启云同步，历史批量同步弹窗默认推荐「近 7 天」（无「全部历史」选项）

- **Given** 老用户有 120 个未同步历史会话，其中近 7 天普通桌面会话 12 个、近 30 天 35 个、更早 50 个，以及 IM 机器人和定时任务会话 23 个。
- **When** 用户在「设置 → 数据与隐私」开启云同步或点击「同步历史」。
- **Then**
  - IM 机器人与定时任务 23 个会话被自动排除在可同步历史之外，展示总待同步数为 97 个；
  - 弹窗仅提供「**近 7 天（推荐）**」「**近 30 天**」「**自定义选择**」三个范围（**不显示「全部历史」单选项**），默认选中「近 7 天（推荐）」（12 个会话），用户可一键确认快速同步，或切换至「近 30 天（35 个）」/「自定义选择」精准勾选更早的历史会话；
  - 若另一位老用户近 7 天无待同步桌面会话（0 个），弹窗自动回退默认选中「近 30 天」；若近 30 天也为 0 但存在更早历史，则自动进入「自定义选择」视图，避免默认展示空列表。

### 场景 6：用户在电脑端续聊超过 7 天的普通未同步老会话，自动纳入云同步

- **Given** 用户已开启「账号数据云端同步」，此前批量同步仅勾选了「近 7 天」，本地仍有一条 20 天前的普通桌面端历史会话 S（`local-only owned` 或未关联的匿名旧会话，非 IM 机器人、非定时任务）。
- **When** 用户在电脑端打开会话 S 并继续发送新消息（或编辑重发消息）。
- **Then**
  - 在本次发送预留回合之前，系统自动在事务内将会话 S（及其同属合法连通分量的父/子任务与依赖的未同步自定义 Agent）纳入当前账号的云同步（`enableCloudSyncForOwned` 或 `associateHistorical`）；
  - 本次新消息与会话历史随后正常同步上云，手机端可见；
  - 若会话 S 因特殊异常（例如子会话归属其他账号、依赖 Agent 不可用等）无法自动关联上云，则记录诊断日志并**不阻塞用户在电脑端本地继续对话**。

### 场景 7：设备管理页准确反馈“整理进行中”与“异常暂停”

- **Given** 用户打开「设置 → 设备管理」。
- **When**
  - 分支 A：后台正在正常执行增量准入（`admissionStatus = 'in_progress'`）；
  - 分支 B：增量准入因存储异常/冲突抛出错误进入退避暂停（`admissionStatus = 'paused'`）。
- **Then**
  - 分支 A：展示温和提示「正在后台整理历史同步数据，电脑端可继续使用。」（可选附进度，如 `正在整理历史同步数据（320 / 1200）`），**不显示「重新连接」按钮**；整理完成后提示自动消失；
  - 分支 B：展示异常提示「历史同步数据整理暂时受阻，稍后将自动重试；电脑端可继续使用。」并提供「重试」按钮。

---

## 3. 功能需求

### FR-1：准入核心 SQL 与时间片批处理优化

1. `RemoteSyncTargetStore.tagExecution()` 在传入 `selected` 时必须将 `session_id` 下推至 SQL，并仅读取选中会话相关的 `remote_state` 键；禁止在单会话/批会话准入路径中调用 `this.state()` 全表加载 `remote_state` 或全表扫描无 `remoteRunId` 的 `cowork_messages`。
2. `RemoteSyncTargetStore.history()` 在传入 `selected` 时必须按选中会话查询，将 `remote_state` 的 `OR key LIKE` 改为走主键索引的范围查询，并对 `cowork_messages` 过滤非 `remoteRunId` 行。
3. `RemoteSyncTargetStore.claim()` 与 `migrateVerifiedRemoteTargetFileRouting()` 在传入 `selected` 时禁止全表扫 `remote_state` 和 `remote_sync`，并在无匹配会话时早退。
4. `RemoteSyncTargetStore.resumeAdmission()` 在 `validating` 阶段合并 `isPristine()` 与 `validateAssociated()` 对关联状态的重复扫描，并改用**时间片批处理**（每 tick 最多处理 `25` 个会话且单步时间预算不超过 `15 ms`，至少处理 `1` 个会话保证推进）。
5. `RemoteSyncAdmissionStore.archivePage()`（以及同步归档路径 `archive()`）必须强制走 `INTEGER PRIMARY KEY (rowid > ?)` 顺序扫描消除 `USE TEMP B-TREE FOR ORDER BY`，归档 `remote_state` 时在事务内预加载当前 owner 的会话 ID 集合替代每行相关子查询，并将分页改为时间片 + 合理批次上限（最多 `256` 行、`1 MiB`、`15 ms`）。

### FR-2：准入预算修正、调度优化、收尾一致性与性能埋点

1. `RemoteSyncAdmissionStore.budget()` 不再将不含 `remoteRunId` 的纯本地 `cowork_messages` 计入 `2,000` 行同步准入预算；仅统计实际待归档的远端表（10 张 `remote_*` 表 + `remote_state`）以及真正含 `remoteRunId` 的 `cowork_messages` 行（并对 `cowork_messages` 使用时间预算兜底，避免检查本身阻塞主线程）。
2. `RemoteBridge.tick()` 在 `admissionDeferred` 且处于正常增量推进态时，使用固定短让步延迟（`25 ms`）让出事件循环，**禁止叠加 `Math.random() * 1000` 随机抖动**；仅在 `resumeAdmission()` 报错退避时走 30s 退避。
3. `RemoteBridge` 的 `availability.context` 在 `this.admissionDeferred === true` 时返回 `null`，避免阻塞期空转。
4. `RemoteBridge.resumeAdmission()` 与 `RemoteSyncTargetStore.resumeAdmission()` 完成路径必须与 `ensureRegistration()` / `activatePartial()` 保持收尾一致：补齐 `publicationOrigins.confirm(..., this.targetId)`、`agentOwnership?.flushChanges()`、已校验会话的 `restoreScheduling()`、以及全量校验通过且无控制屏障时的 `retentionFence`、`migrateVerifiedRemoteTargetCatalogRouting()` 与 `materializeRemotePreparedInputSources()`。
5. 新增 `RemotePerformanceStage.AdmissionResume` 埋点记录每次增量准入的同步耗时与处理条数，消除性能诊断盲区。

### FR-3：阻断 IM 机器人与定时任务会话进入云同步

1. 定义统一的云同步排除判定规则（**自动化/非云同步会话**）：
   - 定时任务会话：`cowork_sessions.scheduled_task_id IS NOT NULL AND TRIM(scheduled_task_id) <> ''`；
   - IM 机器人会话：在 `im_session_mappings` 中存在 `cowork_session_id = session.id` 映射，或 `cowork_session_ownership.ownership_source = 'bound_automation'` 且来源为 `im:` / `cron:`，或创建参数明确携带 `ownershipSource === 'bound_automation'`。
2. 所有新建定时任务会话与新建 IM 机器人会话默认以 `syncEnabled: false` 创建：
   - 保持写入 `cowork_session_ownership`（`confirmed`）和 `remote_publication_origins`（`inheritAutomationSession`）；
   - 不写入 `remote_sync`，不进入 projection / live / history / file 同步通道；
   - 由其派生的子会话/fork（`inheritNew`）自动继承 `syncEnabled = false`。
3. 所有历史归属与云同步 opt-in 入口（`RemoteStore.isLocalOnlyOwned`、`RemoteStore.enableCloudSyncForOwned`、`OwnershipAssociationService`、`OwnershipBatchAssociationService`、`ownershipScopeResolver`）必须排除 IM 机器人与定时任务会话，既不在 UI 中提示其“未同步”，也拒绝将其重新加入 `remote_sync`。

### FR-4：存量 IM 机器人与定时任务会话收敛

1. **未上云存量（Pristine）**：对于老版本已写入 `remote_sync` 但从未绑定远端服务（`device_id = '' AND ack_seq = 0 AND server_seq = '0' AND stream_epoch IS NULL`，且无 `import:`/`inbox:`/`localGcDeleted:`/`deletionClosed:` 远端状态、且无未完成准入归档引用）的 IM / 定时任务会话，在启动迁移/清理事务中安全移除其 `remote_sync` 及对应未发送的派生队列行（`remote_dirty`、`remote_content_dirty`、`remote_projection*`、`remote_outbox`、`remote_object_state`、`remote_reply_*`），完整保留 `cowork_sessions`、`cowork_messages`、`cowork_session_ownership` 与 `remote_publication_origins`。
2. **已上云存量（Published）**：对于老版本已同步到云端（`ack_seq > 0` 或 `device_id <> ''`）的 IM / 定时任务会话，**不强行删除 `remote_sync` 记录**；在同步候选门禁（`RemoteTaskSyncState`、`RemoteAvailabilityPublisher`、`RemoteStore.nextProjectionWork`）中禁止其发起新的内容/消息上行同步，仅保留删除墓碑同步（`localGcDeleted`）使其在桌面端被删除时仍能正确收敛云端记录。

### FR-5：历史批量同步默认近 7 天、移除「全部历史」UI 选项与续聊自动上云

1. 在 `src/shared/ownership/constants.ts` 的 `OwnershipBatchScope` 中新增 `Recent7Days: 'recent_7d'`。
2. `LegacyOwnershipSummary` 新增 `recent7DaysSessionCount: number`（排除 IM / 定时任务后的近 7 天可同步会话数）。
3. `OwnershipBatchAssociationService` 支持 `OwnershipBatchScope.Recent7Days` 预览与提交（时间窗口 `7 * 24 * 60 * 60 * 1000` ms，按连通分量解析并仅提升范围内涉及的自定义 Agent），并在提交完成时写入一次性提示决策 `completed`；后端保留 `AllLegacy` 仅作为「自定义选择」拉取全量可选历史列表的数据支撑与既有契约兼容。
4. 渲染层历史批量同步弹窗（`LegacyHistorySyncModal`、`ownershipBatchService`、`CloudSyncSettingsCard`、`App.tsx`）仅展示「**近 7 天（推荐）**」「**近 30 天**」「**自定义选择**」三个范围选项，**移除「全部历史」选项**；初始默认选中规则为：`recent7DaysSessionCount > 0` → `Recent7Days`，否则 `recent30DaysSessionCount > 0` → `Recent30Days`，否则直接进入「自定义选择」。
5. **未同步普通桌面老会话续聊自动纳入云同步**：当登录账号开启了云同步（`remoteCloudSyncEnabled(owner) === true`），用户在桌面端向非 IM、非定时任务的普通会话发起续聊或编辑重发（`continueCoworkSession`）且该会话尚未写入 `remote_sync` 时，在 `reserveCoworkInput` 之前自动将其纳入云同步（见 4.4.4 节），且任何边缘冲突均 fail-open 不阻塞本地对话。

### FR-6：准入状态模型与 UI 提示修正

1. `src/shared/remote/constants.ts` 新增 `RemoteAdmissionStatus` 常量对象与类型（`Idle` / `InProgress` / `Paused`），并在 `RemoteSyncHealth` 中增加 `admissionStatus?: RemoteAdmissionStatus` 与可选只读进度 `admissionProgress?: { phase: string; processed: number; total: number | null }`（内容无关、不含任何 ID），同时保留 `admissionDeferred?: boolean` 向后兼容。
2. `RemoteDeviceSettings.tsx` 与 `CloudSyncSettingsCard.tsx` 根据 `admissionStatus` 渲染准确文案与操作：
   - `InProgress`：展示“正在后台整理历史同步数据，电脑端可继续使用”（含可选进度），**不显示「重新连接」按钮**；
   - `Paused`：展示“历史同步数据整理暂时受阻，稍后将自动重试；电脑端可继续使用”，显示「重试」按钮。

---

## 4. 实现方案

### 4.1 准入查询执行计划修复与时间片批处理

#### 整体执行流对比

```mermaid
flowchart LR
  A["targets.activate()"] --> B["budget() 仅计入远端表 + 含 remoteRunId 消息"]
  B -->|预算内| C["activatePartial() 直接完成激活"]
  B -->|超预算| D["admissionDeferred = true, status = in_progress"]
  D --> E["tick() 固定 25ms 让步（无 1s 随机抖动）"]
  E --> F["archiving: +col IN(owned) 走 rowid 扫描<br/>每片 ≤15ms / ≤256行 / ≤1MiB"]
  F -->|全部表完成| G["validating: 单会话一次读关联状态<br/>SQL 下推 selected + 主键范围查询<br/>每片 ≤15ms / ≤25会话"]
  G -->|全部会话完成| H["统一收尾: restoreScheduling + catalog/fence +<br/>publicationOrigins.confirm + agentOwnership.flushChanges"]
  H --> I["admissionDeferred = false, 恢复正常同步"]
```

#### 1. `archivePage()` 与 `archive()` 消除 `TEMP B-TREE`

修改 `src/main/remote/remoteSyncAdmission.ts`（L67–116、L185）及 `src/main/remote/remoteSyncTargetStore.ts`（L214）：

- **强制走 `rowid` 顺序扫描**：
  ```sql
  SELECT rowid AS evidence_rowid, ${bytesSql} AS bytes, ${column || 'key'} AS source_key
  FROM ${table}
  WHERE rowid > ? ${column ? `AND +${column} IN (${owned})` : ''}
  ORDER BY rowid
  LIMIT ?
  ```
  *已通过 `better-sqlite3` `EXPLAIN QUERY PLAN` 验证*：在 SQLite 中，对 TEXT 列使用一元 `+` 保持精确值等价（包括 `"00123"` 类前导零字符串），同时禁止优化器选择 `session_id` 二级索引，执行计划由：
  - 修复前：`SEARCH remote_outbox USING COVERING INDEX ... (session_id=?)` + `USE TEMP B-TREE FOR ORDER BY`
  - 修复后：`SEARCH remote_outbox USING INTEGER PRIMARY KEY (rowid>?)` + `CREATE BLOOM FILTER`
- **消除 `remote_state` 归档每行相关子查询**：
  - 当 `table === 'remote_state'` 时，在单页事务开头一次性加载该 owner 的 `remote_sync` 映射（`localIds: Set<string>`、`sessionIds: Set<string>`），替代原 L82–83、L95–97、L106–109 每次循环对 `remote_sync` 的重复 `instr`/`substr` SQL 子查询。
  - 对 `key` 提取分隔段（按 `:` 分割，或复用 `key.includes(':' + id + ':') || key.endsWith(':' + id)`），在内存中以 `O(segments)` 完成精确匹配（因为 key 最多 3–5 段，将各段直接查 `Set.has(segment)`，从 `O(sessions)` 降为 `O(1)`，只需特别保留 `key.startsWith('run:')` 与最后一段 `:id`、中间段 `:id:` 的完全等价语义）。
- **时间片与批次上限**：
  - `archivePage()` 单次拉取上限调整为 `LIMIT 256`，单页字节预算 `1 MiB`，事务内循环检查 `performance.now() - started >= 15`（至少处理 1 条保证推进，避免大单条死循环），到达时间片即更新 `row_cursor` 并提交。

#### 2. `tagExecution()` 下推 `selected` 并消除 `this.state()` 全表扫描

修改 `src/main/remote/remoteSyncTargetStore.ts`（L171–197）：

- 若 `selected && selected.size === 0`，直接 `return`。
- **查 `cowork_messages`**：
  - 当 `selected` 存在时，SQL 改为：
    ```sql
    SELECT DISTINCT session_id, json_extract(metadata, '$.remoteRunId') AS run_id
    FROM cowork_messages
    WHERE session_id IN (SELECT value FROM json_each(?))
      AND instr(metadata, 'remoteRunId') > 0
      AND json_valid(metadata)
      AND json_type(metadata, '$.remoteRunId') = 'text'
    ```
    *已通过 `EXPLAIN QUERY PLAN` 验证*：直接命中 `idx_cowork_messages_session_id (session_id=?)`，且 `instr(metadata, 'remoteRunId') > 0` 在 SQLite C 层字节扫描即过滤掉绝大多数无 `remoteRunId` 的消息，不再调用 `json_valid`/`json_type`。
  - 当 `selected` 未传入（全量切换 target 场景）时，同样加上 `AND instr(metadata, 'remoteRunId') > 0` 加速。
- **查 `remote_state`（`inbox:` / `run:` / `runHistory:`）**：
  - 当 `selected` 存在时，不再调用 `this.state()`：
    1. 对每个 `id ∈ selected`，直接走主键点查 `key = 'run:' || ?` 与主键范围查 `key >= 'runHistory:' || ? || ':' AND key < 'runHistory:' || ? || ';'`，提取 `runId` 并写入 `syncRunTarget:<runId>`；
    2. 对 `inbox:` 记录，通过已有表达式索引 `idx_remote_admission_localSessionId` 查询：
       ```sql
       SELECT key, value FROM remote_state
       WHERE ${stateIdentitySql('localSessionId')} IN (SELECT value FROM json_each(?))
         AND key >= 'inbox:' AND key < 'inbox;'
       ```
       仅处理命中的 `inbox:` 行（由于 `idx_remote_admission_localSessionId` 只匹配 `json_valid(value)=1` 且 `localSessionId` 合法的行，天然跳过无关损坏记录，严格保持 `if (selected) continue` 的既有语义）。
  - 仅在 `selected === undefined`（整库迁移路径）时，改用范围扫描 `key >= 'inbox:' AND key < 'inbox;'` + `key >= 'run:' AND key < 'run;'` + `key >= 'runHistory:' AND key < 'runHistory;'`，同样不再扫 `remote_state` 无关前缀。

#### 3. `history()` 索引化与去重

修改 `src/main/remote/remoteSyncTargetStore.ts`（L267–285）：

- 当 `selected` 存在时：若 `selected.size === 0` 直接 `return`；否则按 `local_id IN (SELECT value FROM json_each(?))` 精确读取 `remote_sync`，不再调 `this.rows(owner)`。
- 将 L271 的 `WHERE key=? OR key LIKE ?` 改为两次走主键索引的查询：
  1. `SELECT value FROM remote_state WHERE key = ?`（`run:${id}`）；
  2. `SELECT value FROM remote_state WHERE key >= ? AND key < ?`（`runHistory:${id}:` 到 `runHistory:${id};`）。
- 将 L276 查询 `cowork_messages` 改为：
  ```sql
  SELECT DISTINCT json_extract(metadata, '$.remoteRunId') AS run_id
  FROM cowork_messages
  WHERE session_id = ?
    AND instr(metadata, 'remoteRunId') > 0
    AND json_valid(metadata)
    AND json_type(metadata, '$.remoteRunId') = 'text'
  ```
  跳过无 `remoteRunId` 的本地消息，避免在 JS 中对成千上万条普通消息逐条 `JSON.parse`。

#### 4. `claim()` 与 `migrateVerifiedRemoteTargetFileRouting()` 定向化

- `claim()`（`remoteSyncTargetStore.ts:286-358`）：
  - 当 `selected` 存在时，精确加载选中的 `remote_sync` 行；`selected.size === 0` 时直接跳过 `claimedRows` 循环与 `migrateVerifiedRemoteTargetFileRouting()`。
  - 在 `previousId` 分支（L324–355），将 `run:` / `runHistory:` 查询同样改为索引范围查询；当 `selected` 存在时：
    - `inbox:` 通过 `idx_remote_admission_localSessionId` 按 `selected` 精确查找；
    - `syncRunTarget:` 直接按 `selectedRuns` 点查 `key = 'syncRunTarget:' || runId`；
    - `inputOperation:` 直接按 `selectedCommands` 点查 `key = 'inputOperation:' || previousId || ':' || cmdId`；
    - `inputFence:` 直接按 `selected` 点查 `key = 'inputFence:' || localId`。
    彻底消除 `previousId` 分支里的两次 `this.state()` 全表扫描。
- `migrateVerifiedRemoteTargetFileRouting()`（`remoteEnvironmentMigration.ts:108`）：
  - 在构建 `byId` 之后立刻增加 `if (!byId.size) return;`，避免无匹配会话（如全部 pristine 会话）时扫描 `fileOutput:` / `desktopAsset:` / `fileTerminalBoundary:`。

#### 5. `validating` 合并关联读取与时间片批处理

- 在 `src/main/remote/remoteDisplayHealthAdmission.ts` 中抽取 `inspectRemoteSessionAdmission(db, row, targetId)`（或让 `readRemoteSessionPristine` 支持接收已读取的 `associatedStates: StateRow[]`），使得 `resumeAdmission()` 与 `activatePartial()` 对单个会话只调用一次 `readRemoteAdmissionAssociatedStates()`，避免双倍 25+ 次 SQLite 查询。
- 在 `RemoteSyncTargetStore.resumeAdmission()`（`remoteSyncTargetStore.ts:380-410`）的 `validating` 阶段：
  - 单次事务内引入时间片循环：`const started = performance.now(); const maxSessions = 25; const budgetMs = 15;`
  - 每次从 `remote_sync` 取最多 `25` 个待校验会话（`ORDER BY local_id LIMIT 25`），逐个使用 savepoint（嵌套 `this.store.db.transaction()`）执行校验与入账，确保单个损坏会话的异常回滚隔离不影响同批次健康会话；
  - 处理满 `1` 个后，若 `performance.now() - started >= budgetMs` 即提前跳出循环提交事务并更新 `task_cursor`；
  - 当待校验列表为空时，执行与 `activatePartial()` 对齐的收尾逻辑：
    1. 执行 `this.claim(input.owner, targetId, [], job.previous_target || undefined, new Set())`（迁移账号级协议键）；
    2. 为已通过校验（`Verified`）的会话调用 `this.restoreScheduling(localId, { owner: input.owner, targetId, deviceId: input.deviceId })`；
    3. 若所有 owner 的 `remote_sync` 行均已 `Verified` 且 `!this.admissions.controlBlocked(targetId)`，迁移 `retentionFence:`、调用 `migrateVerifiedRemoteTargetCatalogRouting()` 与 `materializeRemotePreparedInputSources()`；
    4. 原子写入 `remote_sync_target_active` 并将 `remote_sync_admission_jobs.phase` 更新为 `'complete'`。
- 同时新增 `RemoteSyncTargetStore.admissionProgress(owner, targetId)` 只读方法，读取 `remote_sync_admission_jobs.phase` 及已处理/总数（`COUNT(*)` 仅统计 `remote_sync_session_admissions` 与该 owner 的 `remote_sync` 行数，耗时 < 1 ms）供 UI 与性能日志使用。

---

### 4.2 `budget()` 计数模型、`RemoteBridge` 调度与埋点

1. **调整 `budget()`（`src/main/remote/remoteSyncAdmission.ts:119-137`）**：
   - 保持 10 张 `remote_*` 表 + `remote_state` 的全量行/字节预算检查不变（`rows: 2000, bytes: 8 MiB, recordBytes: 1 MiB, durationMs: 100`）；
   - 对 `cowork_messages`：仅统计**含 `remoteRunId` 的消息**（`WHERE session_id IN (${owned}) AND instr(metadata, 'remoteRunId') > 0`），并加上 `LIMIT ?`，避免把数万条纯本地普通消息误算为“海量历史同步数据”。
   - 若该 owner 的全部 `remote_sync` 均为 `pristine` 且 10 张远端表 + `remote_state` + 含 `remoteRunId` 的消息总量在预算内，首启直接走快速激活，不会进入 `admissionDeferred`。
2. **修复 `RemoteBridge` 调度、门禁与收尾（`src/main/remote/remoteBridge.ts`）**：
   - 新增状态字段 `private admissionStatus: RemoteAdmissionStatus = RemoteAdmissionStatus.Idle;`：
     - 捕获 `RemoteSyncAdmissionBudgetError` 进入增量准入时设 `this.admissionDeferred = true; this.admissionStatus = RemoteAdmissionStatus.InProgress;`；
     - `resumeAdmission()` 正常推进返回 `null` 时设 `this.admissionStatus = RemoteAdmissionStatus.InProgress; this.admissionRetryAt = Date.now() + 25;`；
     - `resumeAdmission()` 抛出异常进入 30s 退避时设 `this.admissionStatus = RemoteAdmissionStatus.Paused; this.admissionRetryAt = Date.now() + 30_000;`；
     - 完成准入或切号重置时设 `this.admissionDeferred = false; this.admissionStatus = RemoteAdmissionStatus.Idle;`。
   - 在 `tick()`（L1305–1309、L1403）中：当 `this.admissionDeferred && this.admissionStatus === RemoteAdmissionStatus.InProgress` 时，直接按 `Math.max(25, this.admissionRetryAt - Date.now())` 调度，**不叠加 `Math.floor(Math.random() * 1000)`**。
   - 在 `availability.context`（L409）中补充 `&& !this.admissionDeferred`。
   - 在 `resumeAdmission()` 完成激活后（L1970 附近）补齐：
     ```ts
     this.deps.store.publicationOrigins.confirm(owner, this.accountRoute, registration.syncTarget || null, activated.targetId);
     this.deps.agentOwnership?.flushChanges();
     ```
   - 在 `src/main/remote/remotePerformanceLog.ts` 新增 `RemotePerformanceStage.AdmissionResume = 'admission_resume'`，在 `RemoteBridge.resumeAdmission()` 中通过 `remotePerformance.sync(RemotePerformanceStage.AdmissionResume, ...)` 记录单步耗时与处理项数。

---

### 4.3 阻断 IM 机器人与定时任务云同步

#### 1. 统一判定规则

在 `src/main/remote/`（例如新建小模块 `src/main/remote/remoteCloudSyncPolicy.ts` 或放在 `automationOwnership.ts`）沉淀单一真相源，禁止散落硬编码判断：

```ts
export const CLOUD_SYNC_EXCLUDED_OWNERSHIP_SOURCES = new Set<string>(['bound_automation']);
```

对数据库中任意会话 `sessionId` 的排除判定 `isCloudSyncExcludedSession(db, sessionId)`（及对应的 SQL 过滤片段 `cloudSyncEligibleSessionSql(db, sessionAlias)`）：

1. **定时任务**：`cowork_sessions.scheduled_task_id IS NOT NULL AND TRIM(cowork_sessions.scheduled_task_id) <> ''`；
2. **IM 机器人**：当 `im_session_mappings` 表存在时，`EXISTS (SELECT 1 FROM im_session_mappings m WHERE m.cowork_session_id = s.id)`；
3. **自动化归属来源**：`EXISTS (SELECT 1 FROM cowork_session_ownership o WHERE o.session_id = s.id AND o.ownership_source = 'bound_automation')`；
4. **运行执行来源兜底**：`EXISTS (SELECT 1 FROM remote_state rs WHERE rs.key = 'executionSource:' || s.id)`（兼容旧版未打 `bound_automation` 的自动化会话）。

> **兼容检查**：单测环境中的轻量 SQLite fixture 可能未创建 `im_session_mappings` 表或 `scheduled_task_id` 列；SQL 构造器必须先检查 `sqlite_master` / `PRAGMA table_info(cowork_sessions)`，缺表/缺列时自动降级跳过对应子句，确保不破坏既有精简单测。

#### 2. 创建路径阻断（保留本地账号归属与自动化边界）

- **`automationSessionOptions()`（`src/main/remote/automationOwnership.ts:41-48`）**：
  ```ts
  return {
    owner: store.remote?.sourceOwner(sourceId) ?? null,
    ownershipSource: 'bound_automation',
    publicationSourceId: sourceId,
    syncEnabled: false,
  };
  ```
  - 同时覆盖定时任务（`CoworkStore.prepareScheduledTaskSession`、`dshScheduledTurn.ts`）和 IM 机器人（`imConversationRoute.ts` 的 `createAndBindImSession`）。
  - 在 `CoworkStore.createSession()`（`src/main/coworkStore.ts:1231`）增加二次防线：若 `Boolean(scheduledTaskId)` 或 `options.ownershipSource === 'bound_automation'`，强制 `syncEnabled = false`。
  - **已核实依赖兼容性**：
    - `RemoteStore.assignNew()`（`remoteStore.ts:1278`）在 `source === 'bound_automation'` 时无条件调用 `this.publicationOrigins.inheritAutomationSession(sessionId, publicationSourceId, owner)`，随后写入 `cowork_session_ownership`，仅跳过 `INSERT INTO remote_sync`；
    - `prepareAutomationTurn()`（`automationOwnership.ts:51-95`）仅依赖 `cowork_session_ownership`、`remote_source_owner`、`run:`/`gatewayRun:`/`executionSource:` 与 `local_execution_dispatch`，**完全不依赖 `remote_sync` 行**；
    - `beginRun()`（`remoteStore.ts:1496`）在无 `remote_sync` 行时自动跳过写入 `syncRunTarget:`；
    - `inheritNew()`（`remoteStore.ts:1292-1296`）自动把父会话的 `parentSynced = false` 继承给所有子代理和 fork 会话。
- **IM 映射后绑定兜底**：对于先创建会话再写入 `im_session_mappings` 的路径（如有），绑定映射时若该会话尚为未上云的 pristine 行，一并清理其 `remote_sync` 行。

#### 3. 历史归属与云同步 opt-in 入口拦截

- `RemoteStore.isLocalOnlyOwned(sessionId, actor)`（`remoteStore.ts:1218`）：若 `isCloudSyncExcludedSession(this.db, sessionId)` 为 `true`，返回 `false`（自动化会话属于“设计上仅本地”，不是“等待 opt-in 云同步的本地会话”）。
- `RemoteStore.enableCloudSyncForOwned(sessionId, owner)`（`remoteStore.ts:1230`）：若为云同步排除会话，直接抛错拒绝。
- `OwnershipBatchAssociationService.listVisibleUnownedSessions()`（`src/main/ownershipBatchAssociation.ts:256-314`）与 `ownershipScopeResolver.ts`：
  - 在候选用 SQL 中附加 `AND NOT (<cloudSyncExcludedSql>)`，保证 IM 机器人与定时任务既不出现在 `getLegacySummary` 统计数字中，也不出现在「同步历史任务到云端」弹窗的任意范围（近 7 天 / 近 30 天 / 全部 / 自定义）中。
- `OwnershipAssociationService.resolve()`（`src/main/ownershipAssociation.ts`）：对单会话手动关联/同步同样校验，命中排除会话时标记为不可同步（`OwnershipAssociationBlockReason` 新增 `CloudSyncExcluded` 或归类为不可同步），不写入 `remote_sync`。

#### 4. 存量 IM / 定时任务 `remote_sync` 行安全收敛

针对从旧版本升级而来的老用户数据库中已经存在的 IM / 定时任务 `remote_sync` 行，分两类严格处理：

1. **未上云存量（Pristine）**：
   - 判定条件：命中 `isCloudSyncExcludedSession(db, local_id)`，且满足 `device_id = '' AND ack_seq = 0 AND server_seq = '0' AND sync_protocol_version = 1 AND stream_epoch IS NULL`，且在 `remote_state` 中不存在 `import:<id>` / `localGcDeleted:<id>` / `deletionClosed:<id>` / 关联 `inbox:`，且不存在进行中的 `remote_sync_admission_jobs`（或不在 `remote_sync_admission_evidence` 中）。
   - 处理方式：在 `RemoteStore` 初始化后的幂等清理步骤（或准入开始前，仅对未建立 admission evidence 的 pristine 行）事务内删除其在 `remote_sync`、`remote_dirty`、`remote_content_dirty`、`remote_projection`、`remote_projection_failures`、`remote_projection_publications`、`remote_outbox`、`remote_object_state`、`remote_reply_contents`、`remote_reply_chunks` 中的未发送草稿行；**严禁触碰 `cowork_sessions`、`cowork_messages`、`cowork_session_ownership`、`remote_publication_origins`、`im_session_mappings` 与 `lobster_scheduled_task_runs`**。
2. **已上云存量（Published）**：
   - 判定条件：命中 `isCloudSyncExcludedSession(db, local_id)`，但 `device_id <> ''` 或 `ack_seq > 0` 或 `server_seq <> '0'` 或存在远端导入/删除状态。
   - 处理方式：**保留 `remote_sync` 绑定行不变**，但在上行调度门禁中屏蔽非删除类同步：
     - `RemoteStore.nextProjectionWork()`、`RemoteTaskSyncState.candidates()`、`RemoteAvailabilityPublisher` 候选读取：对命中 `isCloudSyncExcludedSession` 的已上云会话，**仅允许删除同步（`localGcDeleted:<id>` 存在或 `cowork_sessions` 已删）继续推进**，禁止普通新消息/内容 projection 与历史增量上传；
     - 当用户在桌面端删除该旧会话时，既有双向删除协议仍能正常把云端旧会话删除干净。

---

### 4.4 历史批量同步默认近 7 天、移除「全部历史」选项与续聊自动上云

1. **共享常量与类型**：
   - `src/shared/ownership/constants.ts`：`OwnershipBatchScope` 新增 `Recent7Days: 'recent_7d'`。
   - `src/shared/ownership/types.ts`：`LegacyOwnershipSummary` 新增 `recent7DaysSessionCount: number`（保持 `recent30DaysSessionCount` 兼容）。
2. **主进程批量服务（`src/main/ownershipBatchAssociation.ts`）**：
   - 新增常量 `const RECENT_7_DAYS_MS = 7 * 24 * 60 * 60 * 1000;`；
   - `getLegacySummary()` 同时统计 `recent7DaysSessionCount` 与 `recent30DaysSessionCount`（基于已排除 IM / 定时任务的可见候选集）；
   - `previewBatch()` 支持 `OwnershipBatchScope.Recent7Days`：`minUpdatedAt: this.now() - RECENT_7_DAYS_MS`，且遵循现有“仅提升范围内涉及的自定义 Agent、不拉入范围外旧任务”的隔离逻辑；
   - `commitBatch()` 完成后，当 `scope` 为 `Recent7Days`、`Recent30Days` 或 `AllLegacy` 时，将一次性提示决策记为 `OwnershipLegacyPromptDecision.Completed`；`AllLegacy` 在后端继续作为「自定义选择」拉取全量可选历史项的预览数据源。
3. **渲染层默认范围、去掉「全部历史」选项与智能回退**：
   - `src/renderer/services/ownershipBatch.ts`、`src/renderer/App.tsx`、`src/renderer/components/settings/CloudSyncSettingsCard.tsx`：
     - 打开批量同步弹窗时根据 `summary` 自动确定初始视图：
       - `summary.recent7DaysSessionCount > 0` → `scope = OwnershipBatchScope.Recent7Days, customizing = false`；
       - 否则若 `summary.recent30DaysSessionCount > 0` → `scope = OwnershipBatchScope.Recent30Days, customizing = false`；
       - 否则（仅存在超过 30 天的未同步历史）→ 直接进入自定义选择态（`scope = OwnershipBatchScope.AllLegacy, customizing = true`，拉取可选明细列表，默认不整库全选而交由用户按需勾选）。
   - `src/renderer/components/ownership/LegacyHistorySyncModal.tsx`：
     - 范围单选组**移除「全部历史」按钮**，仅展示：**「近 7 天（推荐）」「近 30 天」「自定义选择」**；
     - 补齐 `src/renderer/services/i18n.ts` 的中英文 key（`cloudSyncBatchScopeRecent7d` 等）。
4. **未同步普通桌面老会话续聊自动纳入云同步**：
   - 在桌面续聊/编辑重发链路（`src/main/main.ts` 的 `continueCoworkSession` 中、`assertActor` 通过后且 `reserveCoworkInput` 之前）调用统一辅助方法 `ensureContinuedSessionCloudSync(store, sessionId, owner)`（放在独立小模块或 `src/main/ownershipAssociation.ts` / `src/main/libs/cowork/`，避免增加 `main.ts` 复杂度）：
   - **前置守卫**（全部满足才执行）：
     1. 非手机远控命令（`!execution?.commandId`）；
     2. 当前已登录账号 `owner` 非空，且 `store.remoteCloudSyncEnabled(owner) === true`；
     3. `!isCloudSyncExcludedSession(db, sessionId)`（排除 IM 机器人与定时任务）；
     4. `!store.remote.sync(sessionId)`（尚未加入云同步）。
   - **两种情况的事务处理**（在 `store.runSessionTransaction(() => store.agentOwnership.transaction(...))` 内执行）：
     - **分支 A（`local-only owned`：已归属当前 `owner` 且 `ownership_status === 'confirmed'`）**：
       - 若所属自定义 Agent 满足 `agentOwnership.isLocalOnlyOwned(agentId, owner)`，调用 `agentOwnership.enableCloudSyncForOwned(agentId, owner, now)`；
       - 调用 `remote.enableCloudSyncForOwned(sessionId, owner)` 写入 `remote_sync` 并标记 projection dirty；
       - 随后进入 `reserveCoworkInput` → `beginRun()` 时，因 `remote.sync(sessionId)` 已存在，自动绑定 `syncRunTarget` 并推送该会话完整历史与本次新回合。
     - **分支 B（匿名历史会话：`remote.ownershipRecord(sessionId) === null`）**：
       - 通过既有的 `resolveOwnershipComponent` 对该单会话做一次只读完整性解析（验证无跨账号子会话冲突、非 `restored_readonly`/非 `quarantined`、依赖 Agent 可见且可安全关联）；
       - 若解析通过：对其中匿名/local-only 的自定义 Agent 执行 `associateHistorical` / `enableCloudSyncForOwned`，并对连通分量中的合法会话（排除自动化会话）执行 `remote.associateHistorical(id, owner, now, OWNERSHIP_AUTO_CONTINUE_SOURCE)` 或 `remote.enableCloudSyncForOwned(id, owner)`；
       - 若解析命中任何阻塞条件（如子任务属于其他账号、Agent 不可用、存在坏数据）：**fail-open**，仅打印 warn 日志、不抛出异常、不阻塞用户继续在电脑端本地对话。
   - 提交成功后触发 `notifyOwnershipChanged()` 与 `remoteBridge?.wake()`，同步刷新侧栏/设置页状态。

---

### 4.5 准入状态与 UI 反馈调整

1. **共享类型（`src/shared/remote/constants.ts`）**：
   ```ts
   export const RemoteAdmissionStatus = {
     Idle: 'idle',
     InProgress: 'in_progress',
     Paused: 'paused',
   } as const;
   export type RemoteAdmissionStatus =
     typeof RemoteAdmissionStatus[keyof typeof RemoteAdmissionStatus];
   ```
   `RemoteSyncHealth` 扩展：
   ```ts
   admissionDeferred?: boolean;
   admissionStatus?: RemoteAdmissionStatus;
   admissionProgress?: {
     phase: string;
     processed: number;
     total: number | null;
   };
   ```
2. **设备管理页（`src/renderer/components/remote/RemoteDeviceSettings.tsx`）与云同步卡片（`CloudSyncSettingsCard.tsx`）**：
   - 推导 `admissionStatus = state.syncHealth?.admissionStatus ?? (state.syncHealth?.admissionDeferred ? RemoteAdmissionStatus.Paused : RemoteAdmissionStatus.Idle)`（兼容旧快照/单测）；
   - **`InProgress`**：
     - 文案（`remoteHistoryAdmissionInProgress`）：
       - zh：`正在后台整理历史同步数据，电脑端可继续使用。`（有总数时可附带进度，如 `正在后台整理历史同步数据（{processed}/{total}），电脑端可继续使用。`）
       - en：`Organizing sync history in the background. You can continue using this computer.`
     - **不显示「重新连接」按钮**（按钮显隐条件从 `admissionDeferred` 收紧为 `admissionStatus === RemoteAdmissionStatus.Paused`）。
   - **`Paused`**：
     - 文案（`remoteHistoryAdmissionDeferred` 调整更准确）：
       - zh：`历史同步数据整理暂时受阻，稍后将自动重试；电脑端可继续使用。`
       - en：`Sync history processing is temporarily paused and will retry automatically. You can continue using this computer.`
     - 保留「重试」按钮。

---

## 5. 边界情况与安全不变量

| 场景 | 处理方式 |
| --- | --- |
| **超 1 MiB 单条记录或损坏 JSON（`remote_state` / `remote_sync`）** | 严格维持既有安全契约：`archivePage()` 不截断、不改写源表，直接隔离对应会话（`quarantined`）或写入控制屏障（`remote_sync_admission_control_barriers`）；`validating` 批处理内每个会话使用独立 savepoint，单条损坏绝不回滚或阻断同批健康会话。 |
| **增量准入中途客户端退出、断网或切换账号** | 每次时间片（≤ 15 ms）结束均提交 `row_cursor` / `task_cursor` 至 `remote_sync_admission_jobs`；重启后断点续传；切换账号时 `ownerBlocked` 仅作用于原账号，不影响其他账号。 |
| **增量准入期间新创建的本地会话（ID 小于当前 `task_cursor`）** | 保持原有查询条件 `(local_id > ? OR NOT EXISTS (SELECT 1 FROM remote_sync_session_admissions ...))`，确保任何新插入的 `remote_sync` 行在提交 `complete` 前均被覆盖。 |
| **IM 机器人与定时任务的跨账号与跨环境隔离** | `syncEnabled: false` 仅跳过 `remote_sync` 写入；`cowork_session_ownership`、`remote_source_owner` 与 `remote_publication_origins`（`inheritAutomationSession`）照常写入，账号切换隔离、自动化来源校验与跨环境会话复用边界（`automationSessionFilter`）100% 保持不变。 |
| **IM 会话或定时任务派生子代理 / fork** | `RemoteStore.inheritNew()` 自动继承父会话 `parentSynced = false`，子会话同样不写入 `remote_sync`。 |
| **存量已上云的 IM / 定时任务在电脑端被删除** | 仅阻止新内容上行同步，不阻断 `localGcDeleted` 删除墓碑同步，确保云端旧记录能够被正常删除，不在手机端遗留幽灵会话。 |
| **存量未上云 IM / 定时任务恰好处于已有 `admission_evidence` 中** | 若某会话已进入未完成准入的 `remote_sync_admission_evidence`，不绕过准入直接删库，避免触发“缺失证据”校验失败；先让极速准入完成后再收敛或由上行门禁屏蔽。 |
| **精简测试库缺少 `im_session_mappings` 表或 `scheduled_task_id` 列** | 排除 SQL 生成器先探测表/列存在性，缺失时自动降级跳过对应子句，确保不破坏既有单元测试 fixture。 |
| **老用户近 7 天无待同步历史，但 30 天或更早有待同步历史** | 弹窗自动回退默认档位：若近 30 天有数据则选中「近 30 天」，若近 30 天也为 0 则直接进入「自定义选择」明细视图，不提供一键「全部历史」按钮。 |
| **老用户所有未同步历史全部都是 IM / 定时任务** | `getLegacySummary` 排除后 `totalSessionCount === 0`，开启云同步时不再弹出无意义的历史同步确认弹窗。 |
| **普通桌面老会话续聊自动上云遇到完整性冲突（如跨账号子任务或 Agent 不可用）** | 自动上云采用 **fail-open** 策略：记录诊断 warn 日志并放弃本次自动上云，**不中断用户在电脑端本地正常发消息**。 |
| **IM 机器人或定时任务会话在电脑端被打开续聊** | 命中 `isCloudSyncExcludedSession`，绝不触发续聊自动上云，始终保持仅本机隔离。 |

---

## 6. 涉及文件

| 分层 | 文件路径 | 改动要点 |
| --- | --- | --- |
| **Shared** | `src/shared/remote/constants.ts` | 新增 `RemoteAdmissionStatus`，扩展 `RemoteSyncHealth`（`admissionStatus`、`admissionProgress`） |
| **Shared** | `src/shared/ownership/constants.ts` | `OwnershipBatchScope` 新增 `Recent7Days: 'recent_7d'` |
| **Shared** | `src/shared/ownership/types.ts` | `LegacyOwnershipSummary` 新增 `recent7DaysSessionCount` |
| **Main（准入与同步核心）** | `src/main/remote/remoteSyncTargetStore.ts` | 优化 `tagExecution()`、`history()`、`claim()`、`archive()`；`resumeAdmission()` 改为时间片批处理 + 合并关联状态读取 + 对齐完成收尾 + `admissionProgress()` |
| **Main（准入与同步核心）** | `src/main/remote/remoteSyncAdmission.ts` | 修复 `archivePage()` / `archive()` SQLite 执行计划（`+column` 走 `rowid`）、预加载 `remote_sync` 集合替代相关子查询、时间片分页；调整 `budget()` 仅计含 `remoteRunId` 消息 |
| **Main（准入与同步核心）** | `src/main/remote/remoteDisplayHealthAdmission.ts` | 支持复用的单次关联状态读取，消除 `isPristine` 与 `validateAssociated` 重复查询 |
| **Main（准入与同步核心）** | `src/main/remote/remoteEnvironmentMigration.ts` | `migrateVerifiedRemoteTargetFileRouting()` 增加 `if (!byId.size) return;` 早退 |
| **Main（准入与同步核心）** | `src/main/remote/remoteBridge.ts` | 区分 `admissionStatus`（`InProgress`/`Paused`）；移除正常增量准入时的 1s 随机抖动；`availability.context` 门禁；补齐完成态 `publicationOrigins.confirm` / `agentOwnership.flushChanges`；接入 `AdmissionResume` 埋点 |
| **Main（准入与同步核心）** | `src/main/remote/remotePerformanceLog.ts` | 新增 `RemotePerformanceStage.AdmissionResume` |
| **Main（同步范围与阻断）** | `src/main/remote/remoteCloudSyncPolicy.ts`（新建） | 沉淀 `isCloudSyncExcludedSession()` 与 `cloudSyncEligibleSessionSql()` 单一真相源 |
| **Main（同步范围与阻断）** | `src/main/remote/automationOwnership.ts` | `automationSessionOptions()` 显式返回 `syncEnabled: false` |
| **Main（同步范围与阻断）** | `src/main/coworkStore.ts` | `createSession()` 对 `scheduledTaskId` / `bound_automation` 强制 `syncEnabled = false` |
| **Main（同步范围与阻断）** | `src/main/remote/remoteStore.ts` | `isLocalOnlyOwned()` / `enableCloudSyncForOwned()` 排除自动化会话；存量 pristine 清理与已上云非删除同步门禁 |
| **Main（同步范围与阻断）** | `src/main/remote/remoteTaskSyncState.ts`、`src/main/remote/remoteAvailabilityPublisher.ts` | 存量已上云 IM / 定时任务屏蔽非删除类上行同步 |
| **Main（历史批量同步与续聊上云）** | `src/main/ownershipBatchAssociation.ts`、`src/main/ownershipAssociation.ts`、`src/main/ownershipScopeResolver.ts`、`src/main/libs/cowork/continueCloudSyncOptIn.ts`（新建）、`src/main/main.ts` | 排除 IM / 定时任务会话；支持 `OwnershipBatchScope.Recent7Days` 与 `recent7DaysSessionCount`；普通桌面老会话续聊自动纳入云同步（fail-open） |
| **Renderer** | `src/renderer/components/remote/RemoteDeviceSettings.tsx`、`src/renderer/components/settings/CloudSyncSettingsCard.tsx` | 按 `admissionStatus` 区分展示整理中与异常暂停，整理中隐藏「重新连接」；默认近 7 天与回退逻辑 |
| **Renderer** | `src/renderer/components/ownership/LegacyHistorySyncModal.tsx`、`src/renderer/services/ownershipBatch.ts`、`src/renderer/App.tsx` | 改为「近 7 天（推荐）」「近 30 天」「自定义选择」三档，移除「全部历史」按钮及对应回退逻辑 |
| **Renderer** | `src/renderer/services/i18n.ts` | 补齐准入进行中/暂停及近 7 天批量同步的 `zh`/`en` 文案 |
| **Tests** | `src/main/remote/remoteSyncTargetStore.test.ts`、`remoteAutomationOrigins.test.ts`、`remoteBridge.test.ts`、`src/main/ownershipBatchAssociation.test.ts`、`src/renderer/components/remote/RemoteDeviceSettings.test.ts`、`LegacyHistorySyncModal.test.ts` 等 | 新增性能、执行计划、安全不变量、IM/定时任务隔离、存量收敛、近 7 天默认与 UI 单测 |

---

## 7. 验收标准与测试计划

### 7.1 性能与执行计划验收

1. **执行计划回归测试**：在 Vitest 中对 `archivePage()`（多复合主键表）、`tagExecution(selected)`、`history(selected)` 执行 `EXPLAIN QUERY PLAN` 断言：
   - `archivePage()` 必须使用 `INTEGER PRIMARY KEY (rowid>?)`，**不得**出现 `USE TEMP B-TREE FOR ORDER BY`；
   - `tagExecution(selected)` 必须命中 `idx_cowork_messages_session_id`；
   - `history(selected)` 必须命中 `remote_state` 主键范围索引，**不得**出现 `SCAN remote_state`。
2. **大数据集基准回归测试**：构造 **500 个会话 + 50,000 条 `cowork_messages` + 5,000 条 `remote_state`** 的 SQLite 数据集：
   - 增量准入从 `archiving` 到 `complete` 总耗时 `< 2 秒`；
   - 单次 `resumeAdmission()` 调用同步耗时受时间片控制（正常健康行单次 `< 50 ms`）；
   - `JSON.parse` 与 SQL 扫描次数与选中会话规模呈线性关系（不随无关会话/消息数二次增长）。

### 7.2 安全性与功能正确性验收

1. **既有准入安全测试全通过**：`remoteSyncTargetStore.test.ts` 全部原有安全不变量用例（超 1 MiB 隔离、损坏 JSON 隔离、跨账号隔离、回滚原子性、A→B→A 字节级恢复）100% 通过。
2. **收尾一致性验证**：增量准入 `resumeAdmission()` 完成后，确认 `remote_sync_target_active`、`remote_publication_routes`（`publicationOrigins.confirm`）、`restoreScheduling` 与 `retentionFence` 状态与一次性 `activatePartial()` 路径完全一致。
3. **IM 机器人与定时任务云同步阻断验证**：
   - 更新并扩展 `remoteAutomationOrigins.test.ts`：新建定时任务与 IM 会话均拥有 `cowork_session_ownership`（`confirmed`）和 `remote_publication_origins`，**无 `remote_sync` 行**，`prepareAutomationTurn` 与 `automationSessionFilter` 正常通过；
   - `ownershipBatchAssociation.test.ts`：IM / 定时任务会话不计入 `getLegacySummary`，不出现在 `AllLegacy`/`Recent30Days`/`Recent7Days`/`Selected` 预览中，且 `enableCloudSyncForOwned` 明确拒绝；
   - 存量收敛测试：pristine 旧 IM/定时任务行被安全脱钩且保留本地消息与归属；已上云旧 IM/定时任务行不再产生新消息 projection，但桌面删除仍可触发 `session.deleted` 同步。
4. **近 7 天默认批量同步、续聊自动上云与 UI 验证**：
   - `Recent7Days` 预览/提交正确过滤 7 天边界并仅提升涉及的自定义 Agent；
   - `LegacyHistorySyncModal.test.ts` 验证仅呈现「近 7 天（推荐）」「近 30 天」「自定义选择」（无「全部历史」按钮），近 7 天为 0 时自动回退到「近 30 天」→「自定义选择」；
   - 新增续聊自动上云单测：验证 `local-only owned` 与合法匿名普通桌面老会话在云同步开启态续聊时自动写入 `remote_sync`（并提升依赖的未同步自定义 Agent）；云同步关闭态、IM/定时任务会话不触发；存在跨账号冲突时 fail-open 不阻塞本地发送；
   - `RemoteDeviceSettings.test.ts` 验证 `InProgress` 展示整理中文案且无「重新连接」按钮，`Paused` 展示暂停文案并显示重试按钮。

### 7.3 工程验证命令

实现完成后按 `AGENTS.md` 执行：
- `npm test -- remoteSyncTargetStore remoteAutomationOrigins remoteBridge ownershipBatchAssociation continueCloudSyncOptIn RemoteDeviceSettings LegacyHistorySyncModal`
- `npm run compile:electron`
- `npx tsc`
- `npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored <touched files>`
- 在 `npm run electron:dev` 下手动验证：大历史库升级准入过程、设备管理页状态切换、数据与隐私弹窗默认「近 7 天」（无「全部历史」）、超过 7 天老会话续聊自动上云及 IM/定时任务执行行为。

---

## 8. 已确认产品决策记录

以下 3 项已在评审中确认并合入正文设计：

1. **存量「已上云」IM / 定时任务的处理**：停止向云端推送新消息，保留删除同步，不主动清空手机端已可见旧记录。
2. **历史批量同步弹窗档位**：默认选中「**近 7 天（推荐）**」，保留「**近 30 天**」与「**自定义选择**」切换项，**移除「全部历史」选项**。
3. **超过 7 天的普通桌面端未同步老会话续聊**：云同步开启态下在电脑端继续发消息时**自动纳入云同步**（IM / 定时任务排除，且遇完整性冲突时 fail-open 不阻塞本地对话）。
