# 统一显式产物交付与手机同步设计文档

> 2026-12-17 · **P0 + P1 已按确认决策实施并通过自动化验证（待真机端到端确认）**。基于 `release/2026.12.14` 提交 `7de30281e`、本机只读日志与 SQLite 记录，以及本机 Cursor `3.35.4`（`cursor-agent 2026.12.15-99da7c2`）只读对照。本文为 [2026-12-15-remote-result-delivery-design.md](2026-12-15-remote-result-delivery-design.md)、[2026-12-15-desktop-artifact-sync-design.md](2026-12-15-desktop-artifact-sync-design.md) 与 [2026-12-15-run-scoped-file-delivery-design.md](2026-12-15-run-scoped-file-delivery-design.md) 的后续迭代版本；已确认决策为 **A = 否（P0 不加任意脚本 `birthtimeMs` 兜底）、B = P0 + P1 合并实施（P2 仅保留协议约定）、C = 允许落盘但标 `needs_confirmation` 不自动上传**。未查询线上服务端数据库。

---

## 1. 概述

### 1.1 问题现场

2026-12-17 12:32–12:36（北京时间），用户在手机端向桌面端发起会话 `33a3df84-b391-45ef-a723-deabdf02ed8f`（「给我创建一个关于这个叮当猫的 ppt 吧，35页就行。」），取消首轮后于第二轮（`e0cea9b1-26fe-4378-9cfd-b924c10dcb58`，「3-5页」）成功生成 5 页 PPTX。会话正文正常同步到手机，但 PPTX 未创建任何上传作业，手机端仅收到无原因的 `desktop_only` 占位。

本机只读证据（`~/Library/Logs/LobsterAI/remote.log` 与 `~/Library/Application Support/LobsterAI/lobsterai.sqlite`）：

| 时间（UTC+8） | 事实 | 说明 |
|---|---|---|
| `12:33:00.174` | `prepare_started`（`rootCount: 2`） | 传入工作目录 `/Users/wangning/Documents/Obsidian Vault` 与 `~/Desktop` |
| `12:33:00.203` | `baseline_rejected`（`BASELINE_ENTRY_LIMIT`） | 工作目录一级条目 293 项，超过 `256`；`~/Desktop` 为 30 项 |
| `12:33:00.204` | `baseline_finished`（`directoryCount: 1`） | 仅保留系统桌面完整清单，工作目录仅剩 `DeliveryRoot` 身份 |
| `12:35:43.452` | PPTX 落盘 | 652,962 字节，普通文件 `nlink=1`，SHA-256 与 `presentation.cjs deliver --sha256` 一致 |
| `12:35:47.152` | 运行结束（`succeeded`） | `local_execution_origin` 记录两轮均为 `origin = 'mobile'` |
| `12:35:47.168` | `delivery_scan` | `declarationCount: 1`、`produced: true`、`toolOutputCount: 0` |
| `12:35:47.171` | `delivery_skipped` | `fileKey: "8684550c9dfa2215"`（匹配该 PPTX 路径摘要前 16 位），`reason: "FILE_OUTSIDE_CAPTURED_BASELINE"` |
| `12:35:47.175` | `delivery_scan_finished` | `capturedCount: 0`、`retry: false` |
| `12:35:58.457` | 资料库登记 | 晚于交付扫描约 11 秒，`relation_kind = 'referenced'`，后台发现默认仅同步 `created`/`modified` |
| `12:36:02.243` | 批次确认 | `remote_sync` 为 `source_seq=290 / ack_seq=290 / server_seq=288`，`remote_outbox = 0`，`fileOutput` 作业为 0 |

注：`12:32:47` 的 `/sync/state` 404（新会话首次查询）与 `12:36:56` 的一次 `command_poll` 网络超时与本次漏传无关；由于在 `remoteFileRule` 之前已跳过，本机日志未记录服务端实时策略中 `.pptx` 的明细。

### 1.2 为什么 `256` 上限还在

经 `git log --all`、`reflog`、`stash` 及同机三个副本（`~/Dev/test{,2,3}/LobsterAI`）核查，`src/main/remote/remoteDeliveredFiles.ts:11` 的 `MAX_DIRECTORY_ENTRIES = 256` **从未被调大或回退**：

- `69a657e49`（2026-09-22）首次引入即为 `256`；`1ed6bdd87`（2026-11-26）迁移至 DSH 仍为 `256`。
- `10c39b6d1` / `#3327`（2026-12-08）仅改为分批 `lstat`（`BASELINE_BATCH_SIZE = 16`），未改 `256`。
- `7f5745c80` / `#3423` 与 `9ff1aaaf2` / `#3436`（2026-12-15）均**刻意保留 `256`**，通过 `DeliveryRoot`、`PartialDeliveryProof` 和 `DesktopDeliveryEvidence` 绕过基线（单测覆盖 `256 / 257 / 10000`）。

**结论：不应单纯调大 `256`。** 在大型 Obsidian 库、代码仓、iCloud Drive 或网络盘上，启动前全量 `readdir + lstat` 会拖慢派发、触发 1 秒超时预算（`REMOTE_DELIVERY_BASELINE_BUDGET_MS`），且当前仅扫一级目录，对子目录与万级目录仍会失效。问题不在 `256` 这个数字，而在“把扫用户目录当作产物发现主机制”。

### 1.3 根因与安全前提

当前交付链路依赖 5 层事后启发式推断，维护成本高且存在明显缺口：

1. **256 项基线扫描**（`remoteDeliveredFiles.ts:49`）：大目录直接丢失清单。
2. **回扫最近 160 条消息中的 `write`**（`remoteDeliveredFileSync.ts:234-316`）：不覆盖 `edit`、`apply_patch`、Office 宿主工具（`mcp__lobster-word/excel/ppt__*`）与脚本输出。
3. **硬编码 `deliveredToolOutputs`**（`remoteDeliveredToolOutputs.ts:40`）：仅识别生图、生视频与 `lobsterai_render_html_to_image`。
4. **正则解析 `bash` 原始命令行**（`desktopDeliveryEvidence.ts:52-85`）：仅覆盖 `presentation.cjs deliver`、`ffmpeg`、以及带 `-o/--output` 的 `node/python`；对无 `-o` 参数的 `docx/xlsx/pdf`/画图脚本、shell 变量、`cp/mv`、heredoc、原位覆盖、含 `$` 等特殊字符的路径均会失效。
5. **`local` / `mobile` 双轨分裂**（`desktopDeliveryEvidence.ts:35-42`、`remoteDeliveredFileSync.ts:75-78, 402-414`）：`desktopRun()` 仅放行 `LocalDispatchOrigin.Local`，导致**最需要同步到手机的手机发起轮次**既无法使用 `DesktopDeliveryEvidence`，也无法在资料库晚到时保留拒绝原因等待重试。

**必须明确的威胁模型拆分：**

- 当会话处于 `workspace-write` / `danger-full-access` 且允许执行 `bash` 时，仅靠“256 项基线 + `bash` 命令字符串正则”**无法阻止**恶意 prompt injection 窃取文件（例如将内容输出到回复、`write` 新文件或 `cp` 绕过基线），却持续误杀正常用户交付。
- 因此两类风险应由不同层负责：
  - **防恶意越权**：由 `approval-guard` 审批、DSH 沙箱（`read-only` / `workspace-write` / `danger-full-access`）、账号/空间/设备归属隔离、工作区边界、`.env`/凭据拦截与符号链接拒绝负责。
  - **防误传旧文件与模板**：由**显式交付工具 + 宿主写前/写后见证 + 仅自动上传本轮新产/见证变更且被声明的成品**负责，不因回复里顺手引用旧笔记而自动上传。

### 1.4 外部对照：本地 Cursor 做法与差异

只读检查本机 Cursor `3.35.4`（`workbench.desktop.main.js`、`daemon.cjs`）及 `cursor-agent 2026.12.15-99da7c2`（`7276.index.js`），Cursor **完全不做“任务前扫描工作目录做 diff”**：

1. **隔离工作区与产物目录（`artifactsDir`）**：本地 worker 使用独立 `dataDir/artifacts`（隔离任务用 `claimDir/artifacts`），通过环境字段 `artifactsFolder` 与提示词告知 Agent 将产物写入该目录。
2. **工作区文件走显式路径（`extra_paths`）**：`ListArtifactsRequest { extra_paths }` 只遍历很小的 `artifactsDir`（store-backed 模式下支持 `skipRootWalkWhenStoreBacked` 直接跳过遍历），并对每个 `extra_paths` 定向 `lstat`（逐段检查、不跟随符号链接）；持久化前使用单路径互斥锁（`pathMutexes`）、取消过期在途上传（`cancelInFlightUpload`）并采用 `stageAndRename` 原子落盘。
3. **每文件独立状态机与逐路径错误**：`ArtifactUploadManager` 持久化 `NOT_STARTED / IN_PROGRESS / COMPLETED`、`bytesUploaded`、`lastError`、`uploadAttempts`、`uploadedFileMtimeMs`、`uploadedFileSizeBytes`，文件 `size/mtime` 变化后自动重置重传；`ListArtifactsResponse.path_errors` 返回 `INVALID_PATH / MISSING / PERMISSION / NOT_A_FILE / UNKNOWN`，避免静默丢失。
4. **控制面与数据面、清单与字节分离**：`LifecycleService` 拆分 `ListArtifacts`、`UploadArtifacts`、`PersistArtifactsToAgentStore`、`RestoreArtifacts`、`ExportFile`；客户端 `ArtifactCacheService` 分离 `listArtifactsCached`（带去重与 generation fence）与 `fetchArtifactBytes`（内存 + IndexedDB 缓存）。

**与 LobsterAI 的两处关键差异（不可照搬）：**

- **用户落盘预期不同**：Cursor 接受产物留在独立 `artifacts/`；LobsterAI 桌面用户期望 PPT/文档直接落在自己选择的 `cwd`（如 `Obsidian Vault/哆啦A梦.pptx`）或系统桌面。
- **信任边界不同**：Cursor 信任服务端/Agent 指定的 `extra_paths`；LobsterAI 必须避免将回复中引用的用户既有旧文件自动上传。

### 1.5 目标与非目标

**目标：**
- **O(成品数) 交付**：无论工作目录有 10 项还是 100,000 项，都不因目录条目数漏传或阻塞任务启动。
- **双端统一**：PC 发起（`local`）与手机发起（`mobile`）使用同一套留证、封存、发布与拒因记录规则。
- **保留用户可见路径**：成品仍落盘到用户指定的工作目录或桌面路径，同时由宿主原子留证。
- **无哑巴占位**：最终回复声明的每个候选文件都落地明确状态或原因，不再受资料库晚到或 160 条消息回看窗口丢失。
- **平滑演进与可控回退**：复用现有 `fileOutput` 队列、快照 worker、服务端接口与手机端清单协议，按 P0 → P1 → P2 分阶段交付。

**非目标（本次不做）：**
- 不调大 `MAX_DIRECTORY_ENTRIES` 作为主方案，不遍历全盘或重新启用 `@deepseek-ai/dsh-workspace-changes`（`cordis.patch.yml:52-59` 已因全量 `git add` 卡顿禁用）。
- 不把回复中的所有 `referenced` 普通链接自动转为上传任务。
- 不在本阶段放开 IM、定时任务（`cron`）或来源不明（`unknown`）轮次的自动取证（仍仅限 `local` 与 `mobile`）。
- 不修改现有云同步开关布局（「设置 → 数据与隐私 → 账号数据云端同步」保持单一开关）。
- P0/P1 不修改服务端接口或手机端强依赖的新协议字段（沿用 `remoteArtifactReasons` 白名单）；P2 的“手机主动请求补发”需服务端与 iOS/Android 协同，单独在本文约定接口边界。

---

## 2. 用户场景

### 场景 1：手机在大型工作目录发起 PPT / 文档任务
- **Given** 用户的 `cwd`（如 Obsidian Vault）含 293 项或 10,000 项，已开启云同步与远控，桌面端未打开该会话详情。
- **When** 用户在手机端发送指令生成 PPT（或 Word / Excel / PDF / 图表脚本）。
- **Then** 成品落盘到用户指定的 `cwd` 路径，任务完成后自动进入 `fileOutput` 队列并发布；手机端可直接打开下载，且原件与手机下载字节 SHA-256 一致，中间草稿不上传。

### 场景 2：PC 与手机交替续聊、改写已有成品
- **Given** 会话第 1 轮由手机生成 PPT，第 2 轮由 PC 用 `mcp__lobster-ppt__ppt_edit` 或 `edit` 修改该 PPT（或第 2 轮由手机续聊改写）。
- **When** 第 2 轮完成。
- **Then** 宿主凭写前/写后证据识别该文件在本轮被修改，发布新版本；第 1 轮已发布的 `pinned` 版本不被覆盖或降级；若第 1 轮仍在上传旧版本，旧在途上传被取消或按版本顺序推进，不串轮、不重复发版。

### 场景 3：回复中引用用户既有旧笔记或模板
- **Given** 用户 `cwd` 中已有旧文件 `预算模板.xlsx` 与 `历史笔记.md`，本轮未修改它们，仅在回复中给出链接供参考。
- **When** 本轮完成。
- **Then** 这两份旧文件**不会**被自动上传到云端；桌面端保留本地链接与引用，手机端仅展示 `desktop_only`（不误报为“上传失败”），用户如有需要可在电脑端通过云朵图标手动补同步（P2 可从手机发起请求）。

### 场景 4：资料库晚到或文件触发策略限制
- **Given** 桌面端未打开会话详情，导致 `library_artifact_sessions` 晚 10 秒甚至数小时才登记；或成品触发类型不支持 / 超大小限制 / 源文件缺失。
- **When** 本轮完成并向手机投影消息。
- **Then** 即使资料库尚未登记，手机端也能收到带明确允许原因（如 `FILE_TOO_LARGE`、`FILE_TYPE_NOT_ALLOWED`、`FINAL_SNAPSHOT_UNAVAILABLE`）的文件块；资料库稍后登记时自动去重关联，不出现重复卡片；后续手动补发成功后清除旧拒因。

### 场景 5：通过任意脚本（未适配 `deliver`）生成成品
- **Given** 某第三方 skill 或 Python 脚本通过 `bash` 生成 `chart.png` 并调用 `lobster_deliver_file`（P1）或遵循既有 `presentation.cjs deliver` / `-o` 约定（P0）。
- **When** 本轮完成。
- **Then** P1 下只要写入 `$DSH_ARTIFACTS_DIR` 后经 `lobster_deliver_file` 交付，无需任何命令正则即可自动同步；即使模型未调用 `lobster_deliver_file`，也不会静默丢弃：手机端可见明确状态，电脑端可一键补发。

### 场景 6：桌面端离线或权限为 `read-only`
- **Given** 桌面端在任务结束瞬间断网，或会话权限为 `read-only`。
- **When** 断网恢复或工具尝试调用 `lobster_deliver_file`。
- **Then** 断网时已持久化的检查点与交付回执在重连后（24 小时窗口内）复验并继续发布；`read-only` 模式下 `lobster_deliver_file` 被拒绝写入，不产生任何文件变更或上传。

---

## 3. 功能需求

- **FR-1（双端统一准入）**：`local`（PC 发起）与 `mobile`（手机发起）轮次共享同一套宿主交付取证与晚到拒因重试能力；`im`、`cron`、`unknown` 轮次保持排除。
- **FR-2（P0 立即止血）**：在不大改架构的前提下，先让 `mobile` 发起轮次命中现有 `DesktopDeliveryEvidence` 并保留拒绝原因，同时保留 `LOBSTERAI_DESKTOP_DELIVERY` 环境变量的 `off` / `observe` 回退开关（并支持按 `mobile` 单独关闭，避免回归影响既有流程）。
- **FR-3（宿主显式交付工具 `lobster_deliver_file`）**：在 Electron 主进程实现 `HostToolProvider`，经 DSH `host-tools.mjs` 暴露，负责将源成品原子写入/复制到用户指定的合法目标路径，并在同一调用内记录不可伪造的宿主交付回执（绑定 `owner`、`sessionId`、`runId`、`callId`、`identity`、`sha256`）。
- **FR-4（本轮独占暂存目录）**：为每次运行提供惰性创建的空暂存目录 `<cwd>/.cowork-temp/run-artifacts/<runId>/`，通过 DSH 内置 `ctx.shellEnv` 注入 `DSH_ARTIFACTS_DIR` 给 `bash` / `pwsh`，并遵循现有 `.cowork-temp` 与 `.gitignore` 规范，不污染用户资料库与 Git 状态。
- **FR-5（原生写入工具统一留证）**：在 DSH `tools/pre-execute` 与 `tools/post-execute` 钩子中对 `write`、`edit`、`apply_patch` 及 Office 宿主工具（`mcp__lobster-word/excel/ppt__*`）记录写前/写后文件身份与摘要，覆盖新建与原位改写，且不依赖回扫 `cowork_messages` 最后 160 条记录。
- **FR-6（独立交付状态机与拒因持久化）**：将每条最终回复候选文件的交付结果（排队、待确认、拒绝原因）从 `library_artifact_sessions` 解耦持久化，同步接入所有投影、GC、迁移与健康检查路径，并对同路径新版本实现单路径互斥与过期在途上传取消。
- **FR-7（P2 手机主动请求补发，协议预留）**：手机端可针对已绑定的 `(sessionId, messageId, artifactId)` 发起幂等补发请求，请求中不得携带本机绝对路径；电脑在线时按证据自动上传或提示桌面确认，离线时等待上线。

---

## 4. 实现方案

### 4.1 整体架构与阶段划分

```mermaid
flowchart LR
  subgraph "Agent 执行层 (DSH 进程)"
    T1["write / edit / apply_patch / Office"]
    T2["bash / pwsh (DSH_ARTIFACTS_DIR)"]
    T3["lobster_deliver_file 工具"]
    H["tools/pre-execute & post-execute 钩子"]
    T1 --> H
  end

  subgraph "Electron 主进程 (权威留证与同步)"
    B["/dsh-bridge/* 本地回调桥"]
    E["RunDeliveryLedger (按 run 持久留证)"]
    C["RemoteDeliveredFileSync (终态核对与封存)"]
    O["fileDeliveryOutcome:* (独立结果状态)"]
    Q["RemoteFileSync / fileOutput:* (快照与上传队列)"]
    P["Projection (Store / Live / Worker)"]
  end

  subgraph "跨端与存储"
    FS["用户目录 cwd / Desktop (可见成品)"]
    S["服务端 Artifact API (沿用现有协议)"]
    M["iOS / Android 手机端 (清单 + 按需下载)"]
  end

  H --> B
  T3 --> B
  T2 -. "旧脚本过渡兜底" .-> C
  T3 -->|"原子落盘"| FS
  B --> E
  E --> C
  C -->|"通过校验 + 封存快照"| Q
  C -->|"拒因 / 证据不足"| O
  Q --> P
  O --> P
  Q --> S
  P --> S
  S --> M
```

单个候选文件在 `(sessionId, runId, messageId, pathHash)` 下的状态迁移（P1 完整状态机）：

```mermaid
stateDiagram-v2
  [*] --> Discovered: "终态声明命中 (链接 / present / deliver)"
  Discovered --> Queued: "有可信证据 + 通过策略与快照校验"
  Discovered --> NeedsConfirm: "旧文件或证据不足 (内部态)"
  Discovered --> Blocked: "类型/大小/越界/缺失/配额被拒"
  Queued --> Uploading: "fileOutput 队列调度 (同路径互斥)"
  Uploading --> Published: "服务端 publish + reference 确认"
  Uploading --> Queued: "瞬时错误退避 或 文件变更重置"
  Uploading --> Blocked: "永久错误/隔离"
  NeedsConfirm --> Queued: "用户在桌面云朵图标(或P2手机请求)确认"
  Published --> Queued: "后续轮次改写后生成新版本"
```

> 协议映射说明：在服务端与手机端未升级前，`NeedsConfirm` 投影为 `availability: "desktop_only"`，内部原因保留在 `fileDeliveryOutcome:*`；对于本轮失败/缺快照/受限的文件，投影为 `availability: "desktop_only"` 且 `reason` 取自 `remoteArtifactReasons` 白名单（`src/main/remote/remoteArtifactProjection.ts:13-15`），**不向旧版消息块新增自定义字段或 `reason` 枚举**。

| 阶段 | 范围 | 依赖 | 预计范围 |
|---|---|---|---|
| **P0** | 放开 `mobile` 的 `DesktopDeliveryEvidence` + 晚到拒因重试 + 独立回退开关（+ 可选决策 A） | 无（纯桌面端） | 小（可独立合入验证） |
| **P1** | `lobster_deliver_file` + `DSH_ARTIFACTS_DIR` + `pre/post-execute` 留证 + `fileDeliveryOutcome:*` + 首批接入 `SKILLs/pptx` | DSH `0.3` 现有能力（无需改 DSH 内核） | 中（桌面端 + `dsh-bundles` + `SKILLs`） |
| **P2** | 手机主动「从电脑同步」补发指令与 UI 状态区分 | 服务端 + iOS + Android 协同 | 中（另立接口验收） |

---

### 4.2 P0：统一 `mobile` 发起轮次与拒因保留

#### 4.2.1 时序确认（已核对源码）
在 `src/main/remote/remoteBridge.ts:4111-4119` 中，手机命令执行前会先 `await this.deps.security.commit(..., { phase: 'executing', ... })`，该事务内部调用 `store.recordCommittedExecution()`（`src/main/remote/remoteStore.ts:1611-1624`）向 `local_execution_origin` 写入 `LocalDispatchOrigin.Mobile` 与安全日志证据；随后才调用 `this.deps.execute()` 进而触发 `prepareRemoteFileRun`（`src/main/main.ts:11682, 12008`）。因此 `prepare()` 执行时，`local_execution_origin` 已落库。

#### 4.2.2 改动细节
1. **扩展 `desktopRun()`（`src/main/remote/desktopDeliveryEvidence.ts:35-42`）**：
   - 将允许的 `origin` 集合从 `[LocalDispatchOrigin.Local]` 扩展为 `[LocalDispatchOrigin.Local, LocalDispatchOrigin.Mobile]`（继续使用 `LocalDispatchOrigin` 常量对象，不写裸字符串）。
   - 仍强制校验 `owner_hash = payloadHash(owner)`、`!isCloudSyncExcludedSession(store.db, sessionId)`、以及 `!target || store.get('syncRunTarget:' + runId) === target.targetId`。
   - 若 `this.deps.security` 未启用导致 `local_execution_origin` 无记录，则保守返回 `false`（不退化为信任 `local_execution_dispatch` 未提交行）。
   - 新增细粒度回退开关 `LOBSTERAI_MOBILE_DELIVERY_EVIDENCE`（默认开启；设为 `off` 时仅关闭 `mobile` 轮次的现场取证，设为 `observe` 时仅记录 `desktop_write_observed` 诊断但不用于发布）；原有 `LOBSTERAI_DESKTOP_DELIVERY` 继续作为总开关生效。
   - **同时修正 `desktopOutputTargets` 的两个小盲区**（`desktopDeliveryEvidence.ts:55-60`）：
     - 在 `command.split(/(?:&&|\|\||[;\n])/u)` 中补充管道 `|` 或确认 `presentation.cjs deliver ... | python3 ...`（本次实际命令已命中，但若 `deliver` 位于管道右侧仍会漏掉）；保留 `argv[0]` 为 `node` 且禁止任何 shell 展开。
     - 将 `remoteFileDiagnostic('desktop_write_observed', ...)` 补充 `origin`（`local` / `mobile`）字段，便于放量期分端统计，**不记录任何路径或正文**。
2. **统一 `remoteDeliveredFileSync.ts` 中的 `desktopAllowed` 语义**：
   - `desktopAllowed(entry)` 改为复用扩展后的 `eligibleLiveEvidenceRun`（或沿用命名并在注释中明确覆盖 `local` 与 `mobile` 交互轮次）。
   - `unavailable()`（`remoteDeliveredFileSync.ts:402-405`）与 `waiting` 重试（`353-363`）在 `mobile` 轮次同样生效：当资料库晚到（在终态后 `MAX_FINAL_AGE_MS = 10 分钟` 内）时，重试写入 `job.rejectedMessages[messageId]`。
   - 保留 `remoteDeliveredFileSync.ts:410-414` 对 `SUCCESSFUL_PRODUCER_MISSING` 的拒绝逻辑；注意当 `library_artifact_sessions` 在终态后超过 10 分钟仍未登记时，在 P0 下仍可能丢失拒因（由 P1-D 彻底解决）。
3. **可选增强（见第 8 节待确认决策 A）**：
   - `remoteDeliveredFiles.ts:174-181` 已有 `stat.birthtimeMs <= finishedAt && Math.floor(stat.birthtimeMs) > start` 的严格新建校验；仅因第 144 行在 `inventory` 缺失且 `proof` 为空时提前返回 `FILE_OUTSIDE_CAPTURED_BASELINE`。
   - 若决策 A 通过：新增 `PartialDeliveryProof.CreatedNamed`——当 `inventory` 缺失（超 256）但 `baseline.roots` 存在、本轮有成功的文件生成工具（`produced`）、该文件是本轮 `tool_use` 参数或 `tool_result` 中明确出现过的文件名（复用 `producerNamedDeck` 抽出的通用 `producerNamedFile`）、非隐藏/非 `.env`/非软链接/`nlink === 1`/未跨任务认领，且在 macOS/Windows 上 `Math.floor(stat.birthtimeMs) > start && stat.birthtimeMs <= finishedAt`（`birthtimeMs > 0` 且不等于 `0`/epoch 兜底）时放行。Linux 无可靠 `birthtime` 时不走该兜底。
   - **默认建议**：P0 **先只做第 1、2 项**（零安全面回退、改动最小），将任意脚本覆盖交给 P1 的 `lobster_deliver_file` 与 `DSH_ARTIFACTS_DIR`；如希望在 P1 前立刻覆盖 `docx/xlsx/pdf`/画图脚本，再开启决策 A。

---

### 4.3 P1-A：宿主一等公民工具 `lobster_deliver_file`

#### 4.3.1 工具定义与注册
- 在 `src/shared/dshEngine/hostConstants.ts` 新增常量 `DSH_DELIVER_FILE_TOOL = 'lobster_deliver_file' as const`（遵循仓库 `lobster_*` / `DSH_*_TOOL` 命名规范）。
- 在 `src/main/libs/dsh/dshDeliverFileTool.ts`（参照 `dshHtmlRenderTool.ts`）实现 `HostToolProvider`，通过 `dshBootstrap.ts` 接入 `syncHostTools`。
- **渐进式披露**（`dsh-bundles/lobsterai-host/plugins/tool-disclosure-helpers.mjs`）：
  - 不放入 `localOnly`（`remote-tool-scope.mjs:4-9`），确保 PC 与手机会话均可用。
  - 作为轻量核心工具直接暴露（schema 仅 3–4 个字段，token 极低），或挂入 `pptx`/`docx`/`xlsx`/`pdf` 等技能；推荐**核心暴露**，以便任何生成文件的通用脚本（数据分析画图、转码等）无需先加载重型 MCP 组即可调用。
- **权限校验**（`dshHostBridgeWiring.ts`）：
  - `DshPermissionPreset.ReadOnly`：一律 `deny`。
  - `DshPermissionPreset.WorkspaceWrite` / `FullAccess`：当 `destination` 严格位于 `cwd` 内（或 `overwrite === false` 且在 `Desktop` 内——`Desktop` 需按现有规则走审批或 `workspace-write` 限制，见下）时执行；若 `destination` 在 `cwd` 外（如 `Desktop`）且为 `workspace-write`，返回 `ask` 走现有审批流。

#### 4.3.2 接口契约
```ts
// 入参（严禁信任模型传入的 runId / sessionId / owner）
export interface DeliverFileArgs {
  /** 本轮产出的源文件路径（可相对 cwd），例如 $DSH_ARTIFACTS_DIR 内的草稿或刚生成的成品 */
  source: string;
  /** 用户可见的最终目标路径（可相对 cwd，如 "哆啦A梦_来自22世纪的蓝胖子.pptx"）；省略且 source 已在 cwd 可见位置时表示“就地登记交付” */
  destination?: string;
  /** 可选，调用方期望的 SHA-256（64 位十六进制），宿主在复制后强制核对，不匹配则原子回滚并报错 */
  expectedSha256?: string;
  /** 是否允许覆盖已存在的 destination，默认 false（使用 O_EXCL / wx 防止静默覆盖用户旧文件） */
  overwrite?: boolean;
}

// 出参
export interface DeliverFileResult {
  ok: true;
  /** 落盘后的规范绝对路径 */
  destination: string;
  sizeBytes: number;
  sha256: string;
  /** 本轮是否已获得自动云同步资格；若 source 为本轮未修改的既有旧文件，则为 needs_confirmation */
  syncEligibility: 'eligible' | 'needs_confirmation' | 'disabled';
  /** 与本地 RunDeliveryLedger 关联的回执 ID */
  receiptId: string;
}
```

#### 4.3.3 执行与安全校验步骤（全部在 Electron 主进程完成）
1. **上下文绑定**：从 `HostToolProvider.execute` 的 `context` 读取 `coworkSessionId`、`callId`（`dshHostBridgeWiring.ts:87`），由 `remoteStore.run(coworkSessionId)` 取出当前非终态 `runId` 与 `owner`；若 `exec.host !== undefined`（远端执行主机，见 `approval-guard.mjs:80`），直接拒绝。
2. **路径规范化与越界检查**（复用 `dshHtmlRenderTool.ts` 路径规范化逻辑）：
   - `source` 必须为本地普通文件，非符号链接，`nlink === 1`，无控制字符，非 `.env` / 凭据文件（`isWorkspaceEnvFileName`），且位于允许根（`cwd`、`Desktop` 或本轮暂存目录 `<cwd>/.cowork-temp/run-artifacts/<runId>/`）内。
   - `destination` 必须位于允许交付根（`cwd` 或经审批的 `Desktop`）内，且**不能**包含隐藏段（如 `.cowork-temp`、`.git`）或 `..`、符号链接祖先，不能是 `.env`。
3. **来源可信度判定（区分“本轮产出”与“既有旧文件”）**：
   - `source` 满足以下任一条件则判为 `eligible`：
     - 位于本轮独占暂存目录 `<cwd>/.cowork-temp/run-artifacts/<runId>/` 内；
     - 在本轮 `RunDeliveryLedger` 中已有宿主见证的新建/修改记录（来自 `pre/post-execute` 钩子或此前 `lobster_deliver_file`），且 `identity` + `sha256` 一致；
     - 在本轮暂存目录之外、但在 `cwd` 内（如 `SKILLs/pptx` 的 `.ppt-work-*`）且 `stat.birthtimeMs > 0 && Math.floor(stat.birthtimeMs) > runStartedAt` 且未被 `library_local_artifacts` 中其他任务认领（注：仅传入 `expectedSha256` 不会单独授予 `eligible`，防止对旧文件计算哈希后绕过）。
   - 否则（例如模型把用户既有的 `合同原件.docx` 或 `模板.pptx` 传给 `lobster_deliver_file`）：
     - 若用户明确要求另存副本，仍可按 `destination` 复制落盘（前提是权限允许），但 `syncEligibility` 标记为 `needs_confirmation`，**不自动加入 `fileOutput` 上传队列**（见待确认决策 C）。
4. **原子落盘与摘要核对**：
   - 若 `destination` 与 `source` 不同：
     - `overwrite === false` 时：先在 `destination` 同目录创建随机临时文件写入（`O_CREAT | O_EXCL`）并流式计算 `sha256`；校验 `expectedSha256`（如有）与 `source` 读后 `identity` 未漂移；macOS/Linux 使用 `link` + `unlink`（或 `fs.constants.COPYFILE_EXCL`）保证目标已存在时原子失败返回 `EEXIST`，绝不静默覆盖；失败时清理临时文件。
     - `overwrite === true` 时：记录 `destination` 覆盖前 `identity`，通过同目录临时文件 + `rename` 原子替换。
   - 若 `destination` 与 `source` 相同（就地交付）：不移动文件，仅校验 `lstat`、`realpath`、`sha256` 与 `expectedSha256`。
5. **写入持久化回执**：
   - 将 `{ receiptId, sessionId, runId, callId, origin, owner, filePath: destination, identity, sha256, sizeBytes, sourceKind, syncEligibility, createdAt }` 写入 `RunDeliveryLedger`（SQLite 或 `remote_state` 独立表，见 4.6）。
   - **暂不提前上传字节**（与 Cursor 的“先留证/清单，后发布”及现有“最终回复决定交付集合”保持一致）：只有当本轮成功结束（`succeeded`）且该文件被最终回复显式链接、或通过 DSH `present` 声明、或 `lobster_deliver_file` 成功调用且未被后续回复撤回时，才在终态由 `RemoteDeliveredFileSync.collect` 封存不可变快照并推入 `fileOutput` 队列。

#### 4.3.4 内置 Skill 接入顺序
- **第一批（随 P1 上线）**：`SKILLs/pptx/SKILL.md` 第 4 步（将 `node presentation.cjs deliver ...` 改为优先调用 `lobster_deliver_file(source, destination, expectedSha256)`；保留 `presentation.cjs deliver` 兼容与 `DesktopDeliveryEvidence` 兜底，防止旧 prompt/模型回退调用 `bash`）。
- **第二批（P1 后续按 skill 渐进）**：`SKILLs/docx`、`SKILLs/xlsx`、`SKILLs/pdf`、`SKILLs/lobsterai-image-processing` 在交付章节补充使用 `lobster_deliver_file` 的指引；同时在系统提示词中对“通过脚本生成需交付给用户的独立文件”追加一句简短指引：先写到 `$DSH_ARTIFACTS_DIR`，完成后调用 `lobster_deliver_file` 落到目标位置并在回复中链接。

---

### 4.4 P1-B：本轮独占暂存目录与 `DSH_ARTIFACTS_DIR`

#### 4.4.1 目录位置选型（基于 DSH 0.3 沙箱约束）
实查 `vendor/dsh-runtime/current/node_modules/@deepseek-ai/dsh-sandbox/README.zh.md:108` 与 `src/roots.ts:87-106`：
- `workspace-write` 下，**Windows 子进程会忽略 `additionalWritableRoots`**，仅允许写入 `workspaceRoot` 与平台临时目录。
- `workspace-write` 下，**Linux bwrap 使用独立的临时 `/tmp` 挂载**，子进程写入 `/tmp` 的文件对宿主机不可见。
- 因此不能直接放在 `userData/run-artifacts/`（Windows 沙箱子进程写不进去）或 `os.tmpdir()`（Linux bwrap 宿主读不到）。

**最终选型**：`<cwd>/.cowork-temp/run-artifacts/<runId>/`（复用 `COWORK_TEMP_DIR_NAME = '.cowork-temp'`）：
- 位于 `workspaceRoot` 内 → macOS Seatbelt、Linux bwrap/Landlock、Windows `workspace-write` 三端完全一致可写。
- 复用 `.cowork-temp/.gitignore` 标记 → 不污染 Git 仓库状态。
- 复用现有忽略规则 → `libraryIndexService.ts:382`、`artifactParser.ts:96`、`artifactDetection.ts:30`、`htmlSharePackager.ts:31`、`nodeServiceProjectAnalyzer.ts:37` 均已自动忽略 `.cowork-temp`，中间草稿绝不会泄露为资料库卡片或分享包内容。
- **定位明确**：它只是**暂存/草稿区**（与 Cursor 区分），不要求用户去隐藏目录找文件；成品通过 `lobster_deliver_file` 晋升到用户可见的 `destination`。
- **惰性创建与清理**：
  - 仅在 `ctx.shellEnv` 首次为某轮 `bash`/`pwsh` 解析且目录不存在、且权限非 `read-only` 时才 `mkdir(..., { recursive: true, mode: 0o700 })`（纯文本对话不创建任何目录）。
  - 复用 `coworkTempJanitor.ts` 的安全模型：在 `CoworkTempDirKind` 中登记该子目录；本轮进入终态且空目录时立即 `rmdir`，非空目录按既有 `.cowork-temp` 保留与手动清理策略处理（或待所有快照封存完成后由 janitor 纳入清理预览，绝不静默删除用户原件）。

#### 4.4.2 环境变量注入
- 复用 DSH `dsh-base` 已加载的 `@deepseek-ai/dsh-shell-env`（`vendor/dsh-runtime/current/node_modules/@deepseek-ai/dsh-shell-env/src/index.ts:122-135`）。
- 因 `ctx.shellEnv.register()` 强制要求变量名以 `DSH_`（`DSH_ENV_PREFIX`）开头，注册变量 **`DSH_ARTIFACTS_DIR`**（而非 `LOBSTERAI_*`）。
- 在 `resolve(exec)` 中根据 `exec` 解析当前 `coworkSessionId` 与 `runId`（由 `ops-rpc` / `sessionContexts` 透传活跃 `runId`），仅在存在合法 `runId` 且权限非 `read-only` 时返回规范物理路径；对跨轮、子 Agent 独立运行严格隔离。

#### 4.4.3 与 DSH 内置 `present` 工具的关系
- DSH 0.3 原生 `dsh-web-app` 预设包含 `@deepseek-ai/dsh-tool-present`（`present`），用于声明已有文件为最终交付物（写入 `deliverables/presented`），但它**不复制文件、也不证明文件是本轮创建的**。注：当前 LobsterAI 的 `preset-lobsterai`（`dsh-bundles/lobsterai-host/cordis.patch.yml`）**并未挂载** `tool-present`，`RemoteDeliveredFileSync.presentDeclarations()` 仍保留对其的只读声明解析，以便后续预设启用时直接生效。
- 因此 `present` 仅作为**声明信号**（与最终回复中的 Markdown 文件链接等价）：
  - 在 `RemoteDeliveredFileSync.collect` 中，若本轮有 `present` 声明的文件，可并入候选声明集合 `declarations`（即使模型没在正文重复写 `file://` 链接）；
  - 但 `present` **本身不授予上传证据**，仍须通过 `RunDeliveryLedger` 见证回执、现有基线或用户手动确认。

---

### 4.5 P1-C：DSH `tools/pre-execute` / `tools/post-execute` 原生写入留证

在 `dsh-bundles/lobsterai-host/plugins/` 新增轻量插件 `delivery-witness.mjs`（参照 `approval-guard.mjs:77-99` 与 `edit-progress.mjs:11`），并在 `cordis.patch.yml` 挂载：

1. **观察范围**（只关注确定目标路径的变更工具，不触碰 `bash` 正则）：
   - DSH 内置文件写入工具：`write`、`edit`、`apply_patch`（复用 `FS_MUTATION_TOOLS` 概念）。
   - Office 宿主/MCP 写入工具：`mcp__lobster-word__*`、`mcp__lobster-excel__*`、`mcp__lobster-ppt__*` 中的写操作（如 `ppt_edit`、`word_edit`、`excel_edit` 等，按确切工具名白名单过滤，避免对 `*_read` 触发额外 I/O）。
   - 原生媒体与 HTML 渲染工具：继续沿用 `deliveredToolOutputs`（已有结构化 `toolResultDetails`），无需重复上报。
2. **写前 / 写后钩子**：
   - `tools/pre-execute`：若 `exec.host !== undefined` 直接跳过；从 `exec.arguments` 提取目标路径（`file_path` / `path`；`apply_patch` 解析 patch 头中的目标路径），做一次 `lstat`（不存在记 `existed: false`，存在记写前 `beforeIdentity`）暂存于 `WeakMap<ToolExecution, ...>`。**不阻塞、不修改审批决策**。
   - `tools/post-execute`：仅当 `!result.isError && !exec.signal?.aborted` 时，再次 `lstat` 目标路径；若从无到有或 `afterIdentity !== beforeIdentity`，且为普通文件、`nlink === 1`、非符号链接、大小 `<= REMOTE_ARTIFACT_MAX_BYTES`，通过主进程 loopback 回调 `/dsh-bridge/delivery-witness`（沿用 `dshHostManager.ts:1811` 的 `bridgeSecret` 鉴权与 `remoteRequestId` 透传）异步上报元数据。
   - **主进程复验**：Electron 主进程收到 `/dsh-bridge/delivery-witness` 后，**不轻信 DSH 进程传入的哈希**，而是由主进程校验 `coworkSessionId`、`callId`、当前非终态 `runId`、`owner`、`origin ∈ {local, mobile}`、路径在 `cwd`/`Desktop` 内，并复用现有 `verifyRemoteFileSnapshot`（`remoteFileSnapshots.ts`）计算 `sha256` 后写入 `RunDeliveryLedger`（大文件计算受 `AbortSignal` 与单轮上限 20 条约束，且不阻塞主线程事件循环）。
   - **为什么不直接依赖 `coworkStore.addMessage`？**
     - `coworkStore` 在 `addMessage` 时只保存 `write` 的入参文本，不保存 `edit`/`apply_patch` 写后完整字节，也不保存 Office MCP 工具的落盘快照；且 `RemoteDeliveredFileSync.messages()` 受 `LIMIT 160` 限制。在 `pre/post-execute` 留证并落库后，长对话（> 160 条消息）和原位改写均可稳定取证。
3. **Office 工具补充说明**：
   - 若 `mcp__lobster-ppt__*` 是在用户点击或后台自动保存时通过 Electron 主进程 `src/main/office/` 写入，需在实现前核对写盘是否在工具返回前同步完成；若在工具返回前已完成，上述 `post-execute` 即可直接捕获，无需额外改 Office 模块；若存在异步延迟刷盘，则由 `src/main/office/` 在 `HostToolProvider.execute` 完成落盘的回调点直接写入 `RunDeliveryLedger`。

---

### 4.6 P1-D：交付状态机、单路径互斥与资料库解耦

#### 4.6.1 `RunDeliveryLedger`（SQLite 独立表）
在 `RemoteStore` 初始化时新增轻量表 `remote_delivery_receipts`（或 `remote_state` 独立前缀；推荐独立表以便按 `(session_id, run_id)` 索引查询与随会话删除原子级联清理，避免膨胀 `remote_state` 扫描）：

```sql
CREATE TABLE IF NOT EXISTS remote_delivery_receipts (
  receipt_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  owner_hash TEXT NOT NULL,
  origin TEXT NOT NULL,              -- 'local' | 'mobile'
  file_path TEXT NOT NULL,           -- 仅存本机，绝不进入云端投影或日志
  path_hash TEXT NOT NULL,           -- sha256(normalizedPath) 前 32 位
  file_identity TEXT NOT NULL,       -- dev:ino:size:mtimeMs:ctimeMs
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  source_kind TEXT NOT NULL,         -- 'deliver_tool' | 'hook_create' | 'hook_edit' | 'shell_witness'
  sync_eligibility TEXT NOT NULL,    -- 'eligible' | 'needs_confirmation'
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_delivery_receipts_run
  ON remote_delivery_receipts(session_id, run_id);
```
- **配额与保留**：单 `(session_id, run_id)` 最多保留 32 条（按 `path_hash` 覆盖更新为最新写后版本）；终态收集完成并封存快照后清理，未收集记录随 24 小时检查点过期或会话删除清理。

#### 4.6.2 独立每文件交付结果 `fileDeliveryOutcome:`
解决“资料库晚到 → 拒绝回调找不到 `source` → 手机端收到无原因 `desktop_only`”的问题：

- 在 `remote_state` 中新增键前缀 `fileDeliveryOutcome:<scopeHash>:<sessionId>:<messageId>`（其中 `scopeHash` 与 `fileOutput:` 保持完全一致：`sha256(JSON.stringify([environment, owner, deviceId]))`），单消息最多 20 条：
  ```ts
  export interface DeliveryOutcomeRecord {
    owner: RemoteOwner;
    environment: string;
    deviceId: string;
    localSessionId: string;
    messageId: string;
    runId: string;
    items: Record<string, {          // key = pathHash
      name: string;                  // 仅 basename，<= 128 字符
      sizeBytes: string | null;
      state: 'needs_confirmation' | 'blocked';
      reason: string;                // 内部原因；投影时仅透传 remoteArtifactReasons 白名单
      updatedAt: number;
    }>;
  }
  ```
- **不污染 `library_local_artifacts`**：被拒绝或缺失的文件不写入资料库表。
- **去重与合并（必须覆盖全部 3 个投影点）**：
  - `src/main/remote/remoteFileSync.ts:1685`（`projection()`）
  - `src/main/remote/remoteLiveProjection.ts:329`（`liveArtifactBlocks()`）
  - `src/main/remote/remoteProjectionWorker.ts:91, 109`（离线/快照物化 worker）
  - 合并顺序（优先级从高到低）：
    1. `fileOutput:` 中该 `messageId` 已 `published` 的引用（最高优先级，且自动清除同 `pathHash` 的旧 `fileDeliveryOutcome`）。
    2. `fileOutput:` 中已排队或已有 `rejectedMessages[messageId]` 的记录。
    3. `fileDeliveryOutcome:` 中的记录（`state === 'blocked'` 或 `reason === FINAL_SNAPSHOT_UNAVAILABLE` 时投影为 `availability: 'desktop_only'` + `reason`；`state === 'needs_confirmation'` 投影为 `availability: 'desktop_only'`，不附加失败 `reason`）。当 `library_local_artifacts` 同一 `(sessionId, last_message_id)` 存在同 `pathHash` 的行时，用其 `localArtifactId` 作为 `artifactId` 并抑制 `remoteStore.ts:2077` / `remoteLiveProjection.ts:346` 再次生成重复块。
    4. `library_local_artifacts` 其余未匹配的普通 `referenced` 行。
  - **同步接入全生命周期前缀列表**（避免孤儿数据或迁移遗漏）：
    - `remoteLocalGc.ts:306, 403`（会话删除清理）
    - `remoteEnvironmentMigration.ts:18`（环境迁移）
    - `remoteSyncTargetStore.ts:240`（同步目标切换/归档）
    - `remoteDisplayHealthAdmission.ts:24`（只读健康准入）

#### 4.6.3 终态收集与单路径互斥（借鉴 Cursor `ArtifactUploadManager`）
- `RemoteDeliveredFileSync.collect` 的证据优先级调整为：
  1. `RunDeliveryLedger` 中的 `deliver_tool`（`sync_eligibility === 'eligible'`）——最高优先级；
  2. `RunDeliveryLedger` 中的 `hook_create` / `hook_edit`；
  3. 现有 `deliveredToolOutputs`（生图/生视频/HTML 渲染）；
  4. 现有 `PartialDeliveryProof`（`write` 摘要、报告附件）与 256 项完整基线（小目录 legacy 兜底）；
  5. `DesktopDeliveryEvidence`（`bash` 正则，过渡期兜底，待主流 skill 迁完 `lobster_deliver_file` 后可移除）。
- **单路径互斥与过期上传取消**（`RemoteFileSync`）：
  - 若同一逻辑文件 `job` 在前一轮或手动补发中仍有未完成上传，而新一轮生成了新版本（`size` 或 `sha256` 变化），对同一 `job.localArtifactId` 串行化处理，并允许为同一 `messageId` 的旧队列项中止过期在途上传，保留已完成的 `pinned` 历史版本。
- **保留现有 `recordArtifact` 与不可变快照校验**：
  - 命中证据后，仍先经过 `access(filePath)` 租约、`remoteFileRule`（服务端策略）、`captureRemoteFileSnapshot` 不可变快照封存与 `sha256` 二次复核，再调用 `recordArtifact` 写入 `library_local_artifacts`（`relationKind = Modified`）并入队 `fileOutput:`。

---

### 4.7 P2：手机端主动「从电脑同步」（协议预留）

> P2 需要服务端与 iOS/Android 客户端协同升级，本节仅约定契约与安全边界，不在 P0/P1 PR 中实现。

- **能力协商**：桌面端、服务端、手机端协商新能力标识（例如 `artifact_pull_request_v1`），旧端不展示入口。
- **请求契约**：手机端点击 `desktop_only` 卡片的「从电脑同步」→ 发送控制命令：
  ```json
  {
    "type": "request_artifact_sync",
    "requestId": "<uuid>",
    "sessionId": "<remoteSessionId>",
    "messageId": "<messageId>",
    "artifactId": "<artifactId>"
  }
  ```
  **严禁携带任何本机文件路径**；服务端校验调用者对 `sessionId`、`messageId` 的归属，并按 `requestId` 去重、设置 TTL（如 24 小时）。
- **桌面端处理**：
  - 复用 `DesktopDeliveryHistory` 的精确 ID 查询（`desktopDeliveryHistory.ts:25-35`）与 `remoteFileSync.desktopDelivery` 发布路径。
  - 若 `RunDeliveryLedger` 中存在该 `(sessionId, runId, messageId)` 的 `eligible` 有效回执且文件 `sha256` 未变（例如当时断网错过了自动上传），直接封存并入队发布。
  - 若仅为普通旧引用（`needs_confirmation`）或文件已被修改，桌面端在会话内展示轻量确认提示（用户确认后复用现有 `DesktopDeliveryAction.Send` 发送当前版本），不静默外发旧文件。
  - 若电脑离线，手机端展示「等待电脑上线」；若原件丢失/被策略拒绝/换账号，回传对应明确原因。

---

### 4.8 兼容性、回退与隐私/安全

- **回退开关**：
  - `LOBSTERAI_DESKTOP_DELIVERY=off|observe`：既有总开关。
  - `LOBSTERAI_MOBILE_DELIVERY_EVIDENCE=off|observe`（P0 新增）：独立关闭/仅观测手机发起轮次。
  - `LOBSTERAI_EXPLICIT_DELIVERY=off`（P1 新增）：紧急停用 `lobster_deliver_file` 与 `delivery-witness.mjs` 自动入队（不影响已发布版本、既有队列与手动补发）。
- **隐私与日志**：
  - `remote.log` 与遥测事件仅记录 `fileKey`（路径 SHA-256 前 16 位）、`origin`、`sourceKind`、`reason`、`sizeBytes` 与计数，**不输出本机绝对路径、文件内容或回复正文**。
  - `remote_delivery_receipts.file_path` 仅存本地 SQLite，不进入任何同步投影或远端请求。
- **常量与代码规范**：
  - 所有新枚举/常量（`DSH_DELIVER_FILE_TOOL`、`DeliveryReceiptSource`、`DeliverySyncEligibility`、`DeliveryOutcomeState`、`MOBILE_DELIVERY_EVIDENCE_ENV`）按 `AGENTS.md` 使用 `as const` 对象并导出同名类型，不写裸字符串字面量。
  - 避免向 `src/main/main.ts`、`src/main/remote/remoteFileSync.ts`、`src/main/remote/remoteStore.ts` 塞入大块新逻辑：新功能拆分到独立模块（`dshDeliverFileTool.ts`、`remoteDeliveryLedger.ts`、`remoteDeliveryOutcome.ts`、`delivery-witness.mjs`），大文件仅做最小接线。

---

## 5. 边界情况

| 场景 | 处理方式 |
|---|---|
| 同名文件已存在（`overwrite=false`） | `lobster_deliver_file` 原子返回 `EEXIST` 错误，不覆盖用户原件；由模型换名或询问用户 |
| 用户要求改写既有 PPT/Word | `pre/post-execute` 记录写前/写后 `identity`，或 `lobster_deliver_file(overwrite=true)` 原子替换并发布新版本；旧轮次 `pinned` 引用保持不变 |
| 符号链接 / 多重硬链接（`nlink > 1`） | 在 `lobster_deliver_file`、主进程 `/dsh-bridge/delivery-witness` 与 `captureRemoteFileSnapshot` 均拒绝 |
| 隐藏文件 / `.env` / 凭据文件 | `isWorkspaceEnvFileName` 与隐藏路径段检查拒绝 `destination`；`$DSH_ARTIFACTS_DIR` 内文件仅可作为 `source` 晋升，不得直接作为可见交付路径 |
| 模型把旧文件传给 `lobster_deliver_file` | 若非本轮产出/修改，`syncEligibility` 标为 `needs_confirmation`，不自动上传（待确认决策 C） |
| `lobster_deliver_file` 调用后运行被取消/失败 | 终态检查仅对 `status === 'succeeded'` 收集；取消/失败轮次丢弃回执，不上传（已落盘文件留在本地不擅自删除） |
| 同一会话并发/快速续聊 | `RunDeliveryLedger` 与 `DeliveryCheckpoint` 严格按 `(sessionId, runId)` 隔离；下一轮开始不覆盖上一轮待封存的检查点与回执 |
| 两个不同会话并发写入同一 `cwd` | `DSH_ARTIFACTS_DIR` 按 `runId` 隔离；最终交付仍校验 `claimedByAnotherTask` 与 `callId` 绑定，防止跨任务串货 |
| 资料库晚到（10 秒或数小时） | P0 通过 10 分钟 `waiting` 重试覆盖；P1 通过 `fileDeliveryOutcome:*` 持久保存并在 3 个投影点按 `pathHash` 去重，无 10 分钟窗口限制 |
| 长会话（单轮 > 160 条消息） | P1 直接查询 `remote_delivery_receipts` 表，不依赖 `RemoteDeliveredFileSync.messages()` 的 `LIMIT 160` |
| 终态断网 / 桌面重启 | 检查点与 `remote_delivery_receipts` 均在 SQLite 持久化；24 小时内重连后 `restore()` 复核账号、设备、环境、消息摘要与文件 `sha256` 后继续发布 |
| 切换账号 / 切换同步目标 / 退出登录 | `scopeHash` 隔离不同 `(environment, owner, deviceId)`；`owner_hash` 与 `syncRunTarget` 不匹配时立即丢弃待发记录 |
| Windows `workspace-write` 沙箱 | 暂存目录位于 `<cwd>/.cowork-temp/run-artifacts/<runId>/`，在 `workspaceRoot` 内，不受 Windows 忽略 `additionalWritableRoots` 影响；路径比较统一 `path.resolve` 与大小写归一 |
| Linux `bwrap` 沙箱 / 无 `birthtimeMs` | 暂存目录在 `workspaceRoot` 内，不受 `bwrap` 独立 `/tmp` 影响；`birthtimeMs` 仅在 `> 0` 且 macOS/Windows 下作为辅助兜底 |
| `read-only` 权限模式 | 不创建 `DSH_ARTIFACTS_DIR`，`lobster_deliver_file` 被审批层 `deny` |
| 远端执行主机（`exec.host !== undefined`） | `delivery-witness.mjs` 与 `lobster_deliver_file` 均拒绝，不把远端机器路径当作本机文件 |
| 子 Agent 委派（`delegate_agent`） | 若子 Agent 拥有独立 `runId` 并在父会话汇总交付，需在 P1 明确按根会话 `coworkSessionId` 与 `runId` 归属校验；首版仅允许同会话当前 `runId` 留证 |
| iCloud / 慢盘 | 启动期不再依赖扫完大目录；仅对实际交付的单个文件执行 `lstat` 与快照读取，并保持 1 秒基线预算不变 |
| 超过 `maxTaskArtifactCount`（如 20 份） | 沿用现有 `declarations.slice(0, Math.min(20, maxTaskArtifactCount))`，优先处理 `deliver_tool` 显式交付的文件，超出部分记录拒因 `ARTIFACT_COUNT_LIMIT` |
| 服务端策略不允许某扩展名或超大小 | `remoteFileRule` 拦截后写入 `fileDeliveryOutcome:*`（`FILE_TYPE_NOT_ALLOWED` / `FILE_TOO_LARGE`），手机端可见具体原因 |

---

## 6. 涉及文件

### P0（最小改动）
| 文件 | 变更类型 | 说明 |
|---|---|---|
| `src/main/remote/desktopDeliveryEvidence.ts` | 修改 | `desktopRun` 放行 `LocalDispatchOrigin.Mobile`；新增 `LOBSTERAI_MOBILE_DELIVERY_EVIDENCE` 开关；诊断日志补充 `origin`；补齐管道分段边界（如需要） |
| `src/main/remote/remoteDeliveredFileSync.ts` | 修改 | 复用扩展后的准入条件，使 `mobile` 轮次启用现场观察与 10 分钟晚到拒因重试 |
| `src/main/remote/desktopDeliveryEvidence.test.ts` | 修改 | 补充 `mobile` 发起、开关 `off/observe`、`im/cron/unknown` 排除、管道命令解析用例 |
| `src/main/remote/remoteFileSync.test.ts` | 修改 | 更新原有 `phone: true` 断言，补充 `mobile` 发起大目录（257 / 10,000 项）PPT 与晚到拒因测试 |

### P1（正式治本）
| 文件 | 变更类型 | 说明 |
|---|---|---|
| `src/shared/dshEngine/hostConstants.ts` | 修改 | 新增 `DSH_DELIVER_FILE_TOOL` 与 bridge 路径常量 |
| `src/shared/cowork/constants.ts` | 修改 | 新增 `run-artifacts` 子目录名与 `CoworkTempDirKind`（若复用 janitor 枚举） |
| `src/main/libs/dsh/dshDeliverFileTool.ts` | 新建 | `lobster_deliver_file` `HostToolProvider` 与 `/dsh-bridge/delivery-witness` 处理器实现（配套 `dshDeliverFileTool.test.ts`） |
| `src/main/libs/dsh/dshHostBridgeWiring.ts` | 修改 | 注册 `lobster_deliver_file` 权限规则（`read-only` 拒绝、工作区内允许、越界 `ask`） |
| `src/main/libs/dsh/dshHostManager.ts` | 修改 | 透传 `activeRunId` 与 `effectiveWorkdir`，新增 `/dsh-bridge/delivery-witness` 路由与远端守卫 |
| `src/main/libs/dsh/dshBootstrap.ts` | 修改 | 接收并绑定 `deliveryWitnessHandler` |
| `src/main/libs/agentEngine/dshRuntimeAdapter.ts` | 修改 | 在 `bindTurnContext` 中透传/清理当前活跃 `activeRunId` |
| `src/main/main.ts` | 修改 | 最小接线：注册 `createDshDeliverFileProvider` 与 `createDshDeliveryWitnessHandler` |
| `src/main/i18n.ts` | 修改 | 新增 `deliverFileReadOnly` 与 `deliverFileOutsideWorkspace` 中英文文案 |
| `dsh-bundles/lobsterai-host/plugins/delivery-witness-helpers.mjs` | 新建 | 零 DSH 依赖纯函数（工具目标路径提取、`DSH_ARTIFACTS_DIR` 惰性创建与 `.gitignore`） |
| `dsh-bundles/lobsterai-host/plugins/delivery-witness.mjs` | 新建 | `tools/pre-execute` / `tools/post-execute` 钩子 + `ctx.shellEnv` 注册 `DSH_ARTIFACTS_DIR` |
| `dsh-bundles/lobsterai-host/plugins/approval-guard.mjs` | 修改 | 为 `lobster_deliver_file` 透传 `effectiveWorkdir` 供审批判定工作区边界 |
| `dsh-bundles/lobsterai-host/plugins/host-tools.mjs` | 修改 | 当 `exec.host !== undefined` 时拒绝 `lobster_deliver_file` |
| `dsh-bundles/lobsterai-host/plugins/ops-rpc-helpers.mjs` | 修改 | 在 `mergeBoundSessionContext` 中合并/清理 `activeRunId` |
| `dsh-bundles/lobsterai-host/cordis.patch.yml` | 修改 | 挂载 `delivery-witness.mjs`（保持原有禁用列表不变） |
| `src/main/remote/remoteDeliveryLedger.ts` | 新建 | `remote_delivery_receipts` 表 CRUD、配额、过期与空暂存目录清理（配套 `remoteDeliveryLedger.test.ts`） |
| `src/main/remote/remoteDeliveryOutcome.ts` | 新建 | `fileDeliveryOutcome:*` 读写、合并去重辅助（配套 `remoteDeliveryOutcome.test.ts`） |
| `src/main/remote/remoteArtifactProjection.ts` | 修改 | 补充可选 `matchName` / `matchSizeBytes` 以在资料库对账前抑制重复卡片 |
| `src/main/remote/remoteDeliveredFileSync.ts` | 修改 | 接入 `RunDeliveryLedger` 优先级、`present` 声明、`fileDeliveryOutcome:*` 写入与 `needs_confirmation` 阻断 |
| `src/main/remote/remoteFileSync.ts` | 修改 | 最小接线：过期回执清理、同 `messageId` 未启动旧队列退休、`outcome` 读写与 `reconcileDeliveryOutcomes` 对账、`projection()` 合并 |
| `src/main/remote/remoteStore.ts` | 修改 | 建表接线与投影去重（仍不查询 `file_path` / `path_key`） |
| `src/main/coworkStore.ts` | 修改 | 会话删除时调用 `deleteDeliveryReceiptsForSessions` |
| `src/main/remote/remoteLiveProjection.ts` | 修改 | `liveArtifactBlocks()` 合并 `fileDeliveryOutcome:*` 并去重 |
| `src/main/remote/remoteProjectionWorker.ts` | 修改 | 快照物化时拷贝并合并 `fileDeliveryOutcome:*` |
| `src/main/remote/remoteLocalGc.ts` / `remoteEnvironmentMigration.ts` / `remoteSyncTargetStore.ts` / `remoteDisplayHealthAdmission.ts` | 修改 | 将 `fileDeliveryOutcome:` 纳入前缀管理 |
| `SKILLs/pptx/SKILL.md` | 修改 | 交付步骤改为优先调用 `lobster_deliver_file` |

### P2（后续跨端，独立 PR）
- `src/main/remote/remoteBridge.ts`、`src/main/remote/remoteFileSync.ts`、`src/shared/remote/`（新命令与能力协商）
- 服务端 `RemoteCommand` / `RemoteArtifact` 对应接口
- `apps/ios/` 与 `apps/android/` 卡片状态展示与「从电脑同步」交互

---

## 7. 验收标准与验证计划

### P0 验收标准
1. 在一级条目数为 `257` 和 `10,000` 的目录中，由 **手机发起**（`LocalDispatchOrigin.Mobile`）执行 `presentation.cjs deliver ... --sha256` 生成 PPTX（无论资料库先到还是晚到）：
   - 日志出现 `desktop_write_observed`（含 `origin: "mobile"`），自动创建 1 条 `fileOutput` 作业并发布 1 次；
   - 手机端下载字节与桌面原件 SHA-256 一致，且无重复卡片。
2. 既有 `im` / `cron` / `unknown` 轮次不会触发 `DesktopDeliveryEvidence`；未修改的旧文件引用不会自动上传。
3. 手机发起轮次被拒绝且资料库晚到（10 分钟内）时，消息投影保留 `FINAL_SNAPSHOT_UNAVAILABLE` 或对应策略拒因，不再出现无原因 `desktop_only`。
4. 设置 `LOBSTERAI_MOBILE_DELIVERY_EVIDENCE=off` 时，手机轮次完全回退至改动前行为；设 `observe` 时仅记录诊断不触发自动发布。
5. 既有 PC 发起用例与手机财报 5 件套用例全部通过。

### P1 验收标准
1. 在含 `10,000` 项的目录中，PC 与手机发起分别覆盖：PPTX（`lobster_deliver_file`）、`write` 新建、**`edit` / `mcp__lobster-ppt__ppt_edit` 改写既有文件**、任意 Python 脚本先写 `$DSH_ARTIFACTS_DIR` 再调 `lobster_deliver_file`、单轮 `> 160` 条消息。以上均 100% 识别并发布，字节 SHA-256 一致。
2. `lobster_deliver_file` 将旧文件（本轮未修改）作为 `source` 时，`syncEligibility` 返回 `needs_confirmation`，不自动上传。
3. 资料库在终态后未登记（或晚到 1 小时）时，实时投影（`remoteLiveProjection`）、同步投影（`remoteStore`）与 worker 投影（`remoteProjectionWorker`）三者一致展示拒因或 `ready`，资料库补登记后无重复卡片。
4. macOS（Seatbelt）与 Windows（`workspace-write`）均验证 `DSH_ARTIFACTS_DIR` 可写、不进入 `library_local_artifacts`、`git status` 干净（受 `.cowork-temp/.gitignore` 忽略）。
5. 取消/失败轮次、断网重启恢复、账号切换、符号链接/硬链接、`.env`、`read-only` 全部按第 5 节边界表通过。

### 验证命令（按阶段执行）
```bash
# P0 & P1 单元测试（针对变更及关联文件）
npm test -- desktopDeliveryEvidence remoteDeliveredFile remoteFileSync remoteArtifactProjection remoteLiveProjection remoteProjectionWorker remoteLocalGc

# 主进程与渲染/共享类型检查
npm run compile:electron
npx tsc

# 变更文件 ESLint（CI 口径，0 warning）
npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored <changed-files>

# P1 涉及 dsh-bundles 时必须执行
npm run dsh:upgrade-check
```
- 并通过 `npm run electron:dev:dsh` 在真实桌面 + 手机端验证：大目录（如 Obsidian Vault）手机新建 PPT、PC 改写 PPT、引用旧文件不误传、以及 `remote.log` 确认无绝对路径泄露。

### 自动化验证记录（2026-12-17，macOS）
- **核心与 DSH 单元测试**：共 29 个相关测试文件全部通过（首次远端/工具 22 个文件 815/820 后修复 5 处并复跑受影响 7 个文件 402/402 通过；`dshRuntimeAdapter` 等 6 个文件 140/140 通过；`coworkStore.test.ts` 142/142 通过；`eslint --fix` 整理 import 后复跑 `dshDeliverFileTool.test.ts` 与 `remoteDeliveryLedger.test.ts` 13/13 通过）。
- **类型检查**：`npm run compile:electron && npx tsc` 通过（0 错误）。
- **代码规范**：变更 `.ts` 文件执行 `npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored` 通过（0 error, 0 warning）；5 个改动 `.mjs` 插件文件 `node --check` 通过。
- **DSH Bundle 升级校验**：`npm run dsh:upgrade-check` 通过（`0.3.0-rc.3`，20 条禁用项、10 个 LobsterAI 插件、实机拉起 DSH 并验证全部 RPC 校验）。
- **尚未执行**：未执行 `npm run electron:dev:dsh` 桌面+手机双端真机联调、未执行 Windows/Linux 沙箱实测、未执行 `npm run dsh:runtime:verify` / `dsh:e2e` 与全仓 `npm test`。

---

## 8. 已确认决策

用户于 2026-12-17 确认以下 3 项：

1. **决策 A（P0 范围）**：**已选「否」**——P0 只放开 `mobile` 的 `DesktopDeliveryEvidence`、晚到拒因重试、独立回退开关与引号感知管道分段，不加入超 256 项时的任意脚本 `birthtimeMs` 兜底；任意脚本覆盖交由 P1 的 `lobster_deliver_file` 与 `DSH_ARTIFACTS_DIR` 解决。
2. **决策 B（实施节奏）**：**已选「P0 + P1 合并实施」**——当前分支一次落地 P0 与 P1；P2 跨端补发仅保留第 4.7 节协议约定，另开任务推进。
3. **决策 C（`lobster_deliver_file` 遇到既有旧文件）**：**已选「允许落盘但标 `needs_confirmation` 不自动上传」**——允许按 `destination` 复制落盘（受权限与 `overwrite` 约束），但 `syncEligibility` 标记为 `needs_confirmation`，即使在 `<= 256` 的小目录也不自动上传。
