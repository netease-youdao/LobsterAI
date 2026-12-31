# LobsterAI 渐进式 Rust 化架构重构设计文档

> **状态**：草案（待评审）  
> **创建日期**：2026-12-31  
> **分类**：架构演进 / 重构（`specs/refactors/`）

---

## 1. 概述

### 1.1 问题/动机

近期行业内出现了一批以 Rust 重写桌面端或核心工具链的 AI Agent 产品（如 OpenCode Rune 放弃 Electron 改用 Rust 原生渲染、部分 CLI Agent 将核心循环迁至 Rust）。结合 LobsterAI 的实际代码结构与产品定位，需要回答两个现实问题：

1. **LobsterAI 应不应该全面转向 Rust（包括替换 Electron 渲染层）？**
2. **基于当前架构，哪些真实存在的工程痛点适合用 Rust 解决，应该按什么顺序推进、如何验证收益与控制风险？**

LobsterAI 与纯终端/代码 Diff 类 Agent 的产品形态存在本质差异：

- **渲染层强依赖 Web 富媒体生态**：当前 `src/renderer/` 深度集成了 `@univerjs/*`（就地 Excel 表格编辑）、`@docx-editor.dev/core` + ProseMirror（就地 Word 编辑）、`pptx-preview`、`pdfjs-dist`、ECharts、Mermaid、KaTeX、CodeMirror 6、`xterm.js` 以及 HTML/SVG Artifact 预览；同时内置了基于 Electron `BrowserWindow` + `playwright-core` + Preload 注入的浏览器自动化、凭证登录（`browserCredentials`）与 Passkey（`browserPasskeys`）能力。完全抛弃 Electron 重写原生 Rust UI 成本极高且短期不可行。
- **主进程、后台 Worker 与 OS 原生边界存在明确痛点**：
  - `src/main/remote/` 为隔离同步 SQLite、文件哈希/打包、网络 I/O 和子进程管理，拆出了 **12 个独立 Node Worker 入口**（`worker_threads` / `child_process`），二进制上传跨 Node IPC 需经过 Base64 编码膨胀与额外拷贝；
  - `src/main/desktopCompanion/` 依赖 `koffi` Win32 FFI 轮询、macOS JXA（`osascript`）子进程轮询拖拽剪贴板，以及需单独编译维护的 C++ 模块 `selection-hook`；
  - `src/main/sqliteStore.ts` / `coworkStore.ts` 在主进程同步调用 C++ 插件 `better-sqlite3`，存在长查询与 WAL checkpoint 阻塞主事件循环的风险；
  - `src/main/office/core/officeZip.ts` 在主进程同步解包与校验 OOXML ZIP；`src/main/libs/skillSecurity/skillSecurityScanner.ts` 依赖单线程 JS 静态分析（`@nodesecure/js-x-ray`）；
  - `vendor/dsh-runtime/` 解压体积庞大（mac-arm64 约 318 MB，含大量 `node_modules` 小文件），与 Electron 主进程构成双 V8 架构。

因此，合理的方向不是“推倒重写 UI”，而是：**保留 Electron + React 的富媒体产品壳，在基线数据驱动下，用 Rust 渐进式替换高并发、长生命周期、重计算和操作系统边界模块**。

### 1.2 目标

1. **先观测、后迁移**：建立覆盖 Electron 主进程、DSH、Remote Workers、SQLite 与桌面伴侣的统一性能/资源基线，所有优化收益以实测数据为准，不将未验证的经验估算作为立项承诺。
2. **打通可复用的 Rust 工程链路**：建立仓库内 Rust Workspace、跨平台（macOS arm64/x64、Windows x64）构建、签名、公证、打包与双实现一致性对照测试流水线。
3. **分阶段落地高确定性边界**：
   - 在**不破坏现有进程权限与故障隔离边界**的前提下，将 Remote 网络传输、文件快照/哈希和进程监督迁移至 Rust sidecar；
   - 独立并行推进桌面伴侣（Desktop Companion）边界清晰的 OS 原生感知能力（前台窗口、光标、拖拽）；
   - 依据基线数据决定本地文件索引、记忆检索和 SQLite 写队列的迁移时机。
4. **全程可回滚**：每一阶段保留原有 TypeScript 实现作为降级回退路径（Feature Flag / Kill-Switch），确保生产环境低风险切流。

### 1.3 非目标与边界约束

- **不重写渲染层 UI**：`src/renderer/` 保持 React + TypeScript + Tailwind 及现有 Office/Artifact Web 生态；本期不评估将 Electron 壳整体替换为 Tauri。
- **不提前迁移 DSH 托管模块**：当前 Terminal/PTY 与 MCP 实际连接运行在 DSH runtime 内部（主进程仅做代理或配置同步）。在 DSH 长期替换或共存策略明确前，**不立项独立迁移 Terminal/PTY 或 MCP 进程网关**，避免重复实现或增加额外跨进程转发。
- **不迁移高迭代业务胶水与第三方私有 SDK**：如 `pptCreation`、`imageCreation`、账号/权益/运营逻辑、仅提供官方 Node SDK 的 IM 渠道适配层，继续使用 TypeScript。
- **不迁移一次性历史兼容代码**：`src/main/migration/legacyOpenClawMigrator.ts` 仅用于老版本升级，不改写为 Rust。
- **不将新产品能力混同为迁移收益**：例如为记忆引入 `sqlite-vec` 向量混合检索属于独立产品需求，不作为 Rust 迁移的默认承诺。

---

## 2. 现状分析

### 2.1 运行时与模块边界全景

| 子系统 | 核心代码路径 | 当前实现方式 | 观察到的架构痛点 | 与 DSH 耦合度 | Rust 迁移定位 |
|---|---|---|---|---|---|
| 富媒体渲染与办公编辑 | `src/renderer/`、`@univerjs/*`、`@docx-editor.dev/core` | Electron Renderer + React | 非本次痛点；强依赖 Web 生态 | 无 | **不迁移** |
| 浏览器自动化与凭证 | `src/main/libs/agentBrowserHost.ts`、`browserCredentials/`、`browserPasskeys/` | Electron `BrowserWindow` + Playwright + Preload | 强依赖 Chromium 窗口与 WebAuthn 桥接 | 低 | **不迁移**（仅 Passkey 原生桥可远期评估） |
| Remote 后台与云同步 | `src/main/remote/`（12 个 Worker 入口） | 按需/常驻 Node `worker_threads` 与 `child_process` | V8 启动与内存开销、二进制上传 Base64 膨胀 33%、跨线程克隆、unpacked `.cjs` 维护复杂 | 无 | **高优先（Step 3，保留安全域隔离）** |
| 桌面伴侣 OS 感知 | `src/main/desktopCompanion/windowsNative.ts`、`fileDragMonitor.ts`、`companionSelection.ts` | Win32 `koffi` 轮询 + macOS JXA 子进程轮询 + `selection-hook` C++ 插件 | 轮询唤醒耗电、子进程/ABI 维护重、取词兼容链路长 | 无 | **并行支线（Step 4，先做窗口/光标/拖拽，取词后置）** |
| Office 包安全解包 | `src/main/office/core/officeZip.ts` | Electron 主进程同步解析 ZIP + `inflateRawSync` + XML 校验 | 大文档同步解包占用主线程 | 无 | **Step 2 工具链试点候选 A** |
| 本地存储与记忆/知识库 | `src/main/sqliteStore.ts`、`coworkStore.ts`、`memory/lobsterMemoryService.ts`、`library/libraryIndexService.ts` | 同步 `better-sqlite3`（含 FTS5 trigram）+ Node `fs.FSWatcher` | 主进程同步阻塞风险、`CoworkStore` 强耦合、原生插件打包限制、`FSWatcher` 跨平台不一致 | 低 | **Step 5（由 Step 0 基线决定是否启动）** |
| Skill 安全扫描 | `src/main/libs/skillSecurity/skillSecurityScanner.ts` | 单线程 `@nodesecure/js-x-ray`（5s 超时截断） | 大目录受单线程/超时限制，但规则含深层 JS 语义启发式 | 无 | **Step 5（仅允许先走 shadow-mode 对照）** |
| Terminal / PTY | `src/main/ipcHandlers/terminal/handlers.ts`、`src/main/libs/dsh/userTerminal.ts` | Electron 主进程薄代理 → DSH RPC → `node-pty` | 进程归属在 DSH 内部 | **强耦合** | **绑定 Step 6（随 DSH 策略决策）** |
| MCP 进程网关 | `src/main/mcp/mcpRuntime.ts`、`dsh-bundles/lobsterai-host/plugins/mcp-sse-bridge.mjs` | 主进程管配置/OAuth/解析；DSH `@deepseek-ai/dsh-mcp-manager` 管 live 连接 | 实际运行态在 DSH 内部 | **强耦合** | **绑定 Step 6（随 DSH 策略决策）** |
| Agent Core / DSH 运行时 | `src/main/libs/dsh/dshHostManager.ts`、`libs/agentEngine/dshRuntimeAdapter.ts`、`vendor/dsh-runtime/` | Electron-as-Node 启动独立 DSH + Cordis + 2 个自研 Bundle | 双 V8 运行时、解压 ~318 MB（含 23 MB `pnpm`）、补丁与状态重放链路复杂 | **核心** | **Step 6 远期战略评估** |

### 2.2 关键代码证据盘点

1. **Remote 12 个 Worker 的按需生命周期与刻意安全隔离**
   - `src/main/remote/remoteWorkerPath.ts` 定义了 12 个打包至 `app.asar.unpacked` 的 Worker 入口：`FileSnapshot`、`WorkbookPreview`、`Projection`、`LiveProjection`、`Network`、`DisplayHealth`、`DisplaySupervisor`、`ProcessSupervisor`、`SecurityJournal`、`OsCryptKeyBackup`、`ImportSnapshot`、`HistoryGuard`。
   - 这些 Worker **并非全部常驻**：例如 `src/main/remote/remoteNetworkTransport.ts` 采用每个桌面 Profile 懒启动单个受限子进程，其他多数 Worker 按任务启动；且网络子进程被刻意限制为**无主数据库、无工具、无 token 刷新权限**。
   - 同一文件 `remoteNetworkTransport.ts` 中，`admitBody()` 为跨 Node IPC 传递二进制分片（`artifact-uploads` / `input-assets`），必须执行 `Buffer.toString('base64')` 造成约 33% 体积膨胀与额外内存拷贝。
   - `remoteFileSnapshotWorker.cjs` 已实现严格的本地文件安全语义（`O_NOFOLLOW`、`realpath`、硬链接校验 `nlink === 1`、`fsync`、流式 SHA-256、UTF-8 强校验与确定性 ZIP 打包）；`remoteProcessSupervisorWorker.cjs` 则为了隔离 `CreateProcess` / `kill()` 阻塞和 Windows 管道句柄继承问题而单独起线程。

2. **桌面伴侣的跨平台原生现状**
   - Windows：`windowsNative.ts` 通过 `koffi` 绑定 `user32.dll` / `kernel32.dll` / `shell32.dll` 定时轮询前台进程名（1s）、拖拽状态（140ms）、光标形态和系统忙状态。
   - macOS：`fileDragMonitor.ts` 通过 `child_process.spawn` 启动 JXA 脚本轮询 `NSPasteboardNameDrag`（80~300ms）；`foregroundAppMonitor.ts` 通过 Electron 订阅 `NSWorkspaceDidActivateApplicationNotification` 并正则解析对象描述字符串。
   - 划词取词：`companionSelection.ts` 依赖 `selection-hook`（需 `npm run build:selection-hook`），并叠加了大量针对 Chromium/Electron 应用延迟开启 Accessibility 树、手势容差与剪贴板回退的复杂恢复逻辑。

3. **已有 Rust 集成先例的准确边界**
   - `dsh-plugins/dsh-darkline-pdf/plugins/darkline-cli.mjs` 通过 `execFile` 调用外部 Rust 二进制 `darkline` 完成 PDF 解析/OCR/编辑。它**仅验证了外部 CLI sidecar 的下载、SHA-256 校验与分发模式**，尚未验证仓库内自建 Rust 代码的 `napi-rs` 绑定、长生命周期二进制 IPC 守护进程以及主安装包内嵌签名流程。

4. **现有可复用的基础设施**
   - **本地 IPC 传输与认证**：`src/main/libs/hostIpcServer.ts` 已稳定处理 macOS UDS 路径长度上限（≤ 96 字节，避开 104 字节 `sun_path` 限制）、Windows Named Pipe（`\\.\pipe\lobsterai-host-...`）、权限与启动期随机密钥认证（`timingSafeEqual`）。
   - **性能埋点框架**：`src/main/remote/remotePerformanceLog.ts` 已具备 `MainLoop`、`NetworkWorker`、`ProjectionWorker`、`CoreWrite` 等阶段定义以及 `EventLoopLag`、`rssBytes`、`lagMs`、`queueWaitMs`、`transportMs`、`bytes` 等结构化字段，可直接作为 Step 0 基线观测的扩展起点。
   - **打包签名钩子**：`scripts/electron-builder-config.cjs` 通过 `scripts/win-sign.cjs` 对 Windows 内部全部可执行产物签名，以规避杀软首次执行冻结；`scripts/mac-webauthn-entitlements.cjs` 与 `afterPack` 负责 macOS 签名兼容性。

---

## 3. 方案设计

### 3.1 总体架构原则

1. **Web 壳与系统底层分层**：Electron 负责富媒体 UI 渲染、窗口管理、嵌入式浏览器与凭证隔离；Rust 仅承接高并发网络/文件 I/O、重计算、长生命周期后台任务和 OS 原生事件边界。
2. **保留最小权限与故障隔离**：不为了“合并进程”而打破现有安全域。高风险外部网络/不受信任输入处理与本地文件系统/数据库访问保持独立进程边界。
3. **禁止在 Electron 主线程执行同步 Rust 重计算**：即使采用 `napi-rs`，凡涉及文件 I/O、解压、哈希、解析、系统阻塞调用的能力，必须使用异步 `napi::Task`（libuv / tokio 后台线程）或独立 sidecar，严禁把 JS 同步阻塞平替成 Rust 同步阻塞。
4. **数据驱动准入（Stage-Gate）**：任何中重度模块（如 SQLite 写队列、本地索引、Agent Core）必须由 Step 0 实测数据证明其为主瓶颈，或由上层 DSH 战略明确后再立项迁移。
5. **默认内置降级回退（Kill-Switch）**：每个迁移模块保留 TS 回退实现至少一个完整发布周期，支持配置开关与连续崩溃熔断自动降级。

### 3.2 集成形态决策：`napi-rs` vs 独立 Rust Sidecar

不强求单一形态，按模块的**生命周期、崩溃风险与权限需求**二选一：

| 维度 | `napi-rs`（进程内异步 N-API 插件） | 独立 Rust Sidecar（子进程 + 本地 IPC） |
|---|---|---|
| 适用场景 | 纯输入输出计算（异步 `Task`）、小型高频 OS 原生查询/事件桥接 | 长生命周期网络/队列、不受信任外部流量、重内存任务、需要独立进程权限与崩溃隔离的能力 |
| 崩溃隔离 | 差（Rust panic/FFI 段错误会直接拖垮 Electron 主进程，必须严格禁用 `unwrap` 并隔离 unsafe） | **强**（子进程崩溃/OOM 不影响主进程，可由 watchdog 按 epoch 重启恢复） |
| 权限隔离 | 与主进程同权限 | **可降权**（不传主 DB 路径、不传登录 refreshToken） |
| 通信开销 | 极低（直接共享内存 / Buffer，无 IPC 序列化） | 低（UDS / Named Pipe 长度前缀二进制帧或受控临时文件引用） |
| 典型落点 | `officeZip`（异步 Task）、`desktopCompanion` 轻量原生感知（注：若涉复杂 OS Hook 且崩溃风险高，亦可升级为 helper sidecar） | `remote-net`（网络传输）、`remote-fs`（文件快照/哈希/投影）、`process-supervisor`、远期 `lobsterd` |

### 3.3 Rust Workspace 与跨平台打包签名设计

#### 目录规划（提案）

```text
rust/
├── Cargo.toml                        # Workspace 根配置（pin rust-toolchain.toml）
├── rust-toolchain.toml               # 锁定稳定版 Rust 工具链
├── crates/
│   ├── lobster-ipc/                  # 最小 IPC 信封、长度前缀二进制帧、UDS/Named Pipe 传输与密钥认证
│   ├── lobster-office-zip/           # 纯 I/O：OOXML ZIP 校验/解压/XML 安全检查（试点候选 A）
│   ├── lobster-file-snapshot/        # 本地文件安全快照、TOCTOU 校验、流式 SHA-256、UTF-8、确定性 ZIP（试点候选 B）
│   ├── lobster-remote-net/           # 无特权网络传输 sidecar（HTTP 流式 + WebSocket + 队列/背压/限流）
│   ├── lobster-companion-native/     # 桌面伴侣原生感知（Win32 foreground/cursor/drag + macOS drag/workspace）
│   ├── lobster-napi/                 # N-API 导出层（napi-rs，异步 Task + ThreadsafeFunction）
│   └── lobster-sidecar-bin/          # 按安全域编译的独立二进制入口（或按域拆分为独立 bin）
```

#### 构建与打包规范

- **目标平台**：`aarch64-apple-darwin`、`x86_64-apple-darwin`、`x86_64-pc-windows-msvc`（与当前 `package.json` 打包目标对齐；若保留 `dist:mac:universal`，`.node` 与 helper 二进制需通过 `lipo` 或架构目录隔离处理）。
- **产物落位**：
  - `.node` 插件打包至 `app.asar.unpacked`（Node 原生加载要求真实文件系统路径）；
  - Sidecar 二进制放入 `extraResources` 或 `app.asar.unpacked`，由统一路径解析模块定位（兼容 dev 与 packaged 环境）。
- **签名与杀软门禁**：
  - **Windows**：纳入 `scripts/win-sign.cjs` 签名范围，确保所有新增 `.exe` 与 `.node` 在打入 NSIS 前已完成代码签名，规避安全软件首次运行拦截或冻结；
  - **macOS**：验证 Hardened Runtime、`codesign` 深度校验与 Apple Notarization 通过，不破坏 `afterPack` 既有逻辑。

### 3.4 最小 Sidecar IPC 协议（复用 `hostIpcServer` 连接模型）

不提前设计重型通用 RPC 框架，先定义面向二进制与流式场景的**最小协议信封**，直接复用 `src/main/libs/hostIpcServer.ts` 已验证的 OS 通道与安全模型：

1. **传输与认证**：
   - macOS/Linux：短路径 Unix Domain Socket（`<tmpdir>/lai-<uid>/...sock`，长度 ≤ 96 字节，权限 `0o600`）；
   - Windows：Named Pipe（`\\.\pipe\lobsterai-sidecar-<role>-<pid>-<rand>`）；
   - 握手阶段必须校验启动期通过环境变量/匿名管道注入的一次性随机 secret（恒定时间比对，不落盘）。
2. **帧格式**：
   - 4 字节大端长度前缀 + 头部元信息（JSON/CBOR）+ 可选裸二进制 Payload 段（消除 Base64 编码的 33% 膨胀）；
   - 大文件上传/快照优先采用**受控临时文件引用（已校验归属、canonical path 与大小上限）**，避免大块数据在 IPC 内存反复拷贝。
3. **最小消息信封字段**：
   - `protocolVersion` & `capabilities`（启动握手能力协商）；
   - `epoch`（进程代次号，隔离重启前后的迟到响应与旧状态）；
   - `requestId`（全链路关联与多路复用）；
   - `op` / `kind`（`request` | `response` | `stream_chunk` | `stream_pull` | `cancel` | `heartbeat`）；
   - `timeoutMs`（单请求硬超时）；
   - `errorCode`（与现有 TS 域错误码 1:1 映射，如 `RemoteNetworkFailure`、`OfficeFileError`）。
4. **边界保留**：严格延续 `src/main/remote/remoteNetworkProtocol.ts` 中的所有配额与安全约束（并发上限、单包/队列字节上限、URL 路由白名单、JSON 深度/节点数限制、心跳 watchdog）。

### 3.5 各子系统迁移设计与边界拆分

#### 3.5.1 Step 0：基线观测方案

基于现有 `src/main/remote/remotePerformanceLog.ts` 与主进程诊断日志，补齐以下 5 类观测指标（默认采样低开销、可按开关导出汇总报告）：

| 观测域 | 核心指标 | 采集位置 / 参考模块 | 用于决策的后续步骤 |
|---|---|---|---|
| 主进程响应性 | Electron 主线程 Event-Loop Lag（`p50` / `p95` / `p99`、超过 50ms/200ms 卡顿次数） | `main.ts` 启动期 `monitorEventLoopDelay` + `remotePerformanceLog.ts` | Step 2 / Step 5（判断主线程阻塞首要来源） |
| 进程资源画像 | Main、DSH、各 Remote Worker 的 RSS、峰值 RSS、CPU 占用与实际存活时长 | 主进程定时采样 `app.getAppMetrics()` + 子进程生命周期钩子 | Step 3 / Step 6（验证常驻与峰值内存真实构成） |
| SQLite 热点 | 读写操作耗时分布、慢查询 Top-N、WAL 文件体积与 `wal_checkpoint` 主线程阻塞时长 | `sqliteStore.ts` / `coworkStore.ts` / `lobsterMemoryService.ts` | Step 5（决定是否迁移 SQLite 写队列与记忆索引） |
| Remote 负载 | 12 类 Worker 启动频次、队列等待时长、传输总字节、Base64 编码耗时与拷贝量 | `remoteNetworkTransport.ts`、`remoteFileSnapshots.ts`、`remotePerformanceLog.ts` | Step 3（量化 Remote Rust 改造前后收益） |
| 桌面伴侣开销 | 空闲态 CPU 占比、每秒唤醒次数、JXA 子进程重启次数、前台/拖拽事件端到端延迟 | `foregroundAppMonitor.ts`、`fileDragMonitor.ts`、`companionSelection.ts` | Step 4（验证事件驱动替换轮询的真实节电与延迟收益） |

#### 3.5.2 Step 2：工具链试点二选一决策标准

试点目标首先是**验证 Rust 工程链路（编译、签名、打包、崩溃恢复、结果一致性）**，而非追求一步到位的用户体验跃升。按团队下一步最先落地的集成形态二选一：

- **方案 A：`officeZip`（适合优先打通 `napi-rs` 异步 Task 链路）**
  - 对应 `src/main/office/core/officeZip.ts`；纯字节输入输出，零文件系统副作用，极易用现有 fixture 和模糊测试做 100% 行为比对。
  - **强制要求**：必须通过异步 `napi::Task` 或独立 helper 执行，严禁同步阻塞主线程；严格对齐所有错误码（`InvalidFile`、`Unsupported`、`TooLarge`）以及加密文档、ZIP64、多卷、CRC32、解压上限（防 ZIP bomb）、XML DTD/实体拒绝规则。
- **方案 B：`remoteFileSnapshot`（适合优先打通 Sidecar + 二进制 IPC 链路）**
  - 对应 `src/main/remote/remoteFileSnapshotWorker.cjs`；本身已运行在独立 Worker，且涵盖 `O_NOFOLLOW`、TOCTOU 校验、磁盘配额、流式 SHA-256、严格 UTF-8 校验和确定性 HTML ZIP 打包。
  - 试点完成后直接成为 Step 3 Remote 迁移的第一个生产能力，避免一次性过渡代码。

#### 3.5.3 Step 3：Remote 后台迁移（保持安全域隔离）

不将 12 个 Worker 合并为单一进程，而是收敛为 **2 个边界清晰、权限最小化的 Rust Sidecar 角色**：

1. **`remote-net`（无特权网络传输 Sidecar）**
   - 承接原 `remoteNetworkWorker.js`：HTTP/HTTPS 请求队列与车道隔离（Control vs Background）、流式响应背压（`stream_pull`）、WebSocket 长连接保活、重试与取消、长度前缀二进制分片上传（淘汰 Base64 IPC）。
   - **安全不变量**：继续与主 SQLite 数据库、工具执行和登录 refreshToken 完全隔离；保留全部 URL 路由白名单与字节/深度限制。
2. **`remote-local`（本地文件与监督 Worker / Sidecar）**
   - 按任务或受限池承接 `remoteFileSnapshotWorker`（文件安全快照、流式哈希、ZIP 封装）、`remoteProcessSupervisorWorker`（子进程启动/超时/信号终止/管道回收）以及后续按需迁入的重计算安全日志/导入快照任务。
   - 保留任务级资源上限（磁盘余量、单次字节上限、超时与原子取消）和独立崩溃恢复能力。

#### 3.5.4 Step 4：桌面伴侣原生感知（独立并行线）

与 DSH 和 `CoworkStore` 零耦合，拆为两期推进：

- **一期（低风险、明确去轮询）**：迁移 Windows 前台窗口（`SetWinEventHook`）、光标形态、Shell 拖拽感知与系统忙状态，以及 macOS 拖拽剪贴板与前台应用监控，**移除 `koffi` 轮询与 macOS JXA 子进程**。
- **二期（谨慎推进）**：`companionSelection.ts` 与 `selection-hook` 涉及多平台 Accessibility API、剪贴板保护、Electron/Chromium 延迟激活 AX 树、坐标恢复与大量第三方应用白黑名单兼容，必须在完成跨应用差异测试集后再决定是否替换。
- **形态选择**：轻量查询/事件桥优先 `napi-rs`（后台原生线程 + `ThreadsafeFunction` 推送事件）；若涉及可能触发 OS 崩溃或第三方 Hook 冲突的模块，降级为独立 helper sidecar 实现崩溃隔离。

#### 3.5.5 Step 5：数据层、索引与安全扫描（基线门禁触发）

仅在 Step 0 数据确认其构成主线程阻塞或资源瓶颈时启动：

- **文件索引（`libraryIndexService.ts`）**：用 Rust `notify` + `ignore` 替代 `fs.FSWatcher` 与目录递归扫描。
- **SQLite 写队列与记忆检索（`sqliteStore.ts` / `coworkStore.ts` / `lobsterMemoryService.ts`）**：必须严格保持现有表结构、事务边界、迁移幂等性与损坏隔离（`backups/sqlite/quarantine`）行为不变；优先把重查询与后台投影/FTS 索引移出主线程，而不是一次性重写整个 `CoworkStore` 业务层。
- **Skill 安全扫描（`skillSecurityScanner.ts`）**：先以 shadow-mode（旁路运行记录差异，不拦截用户）与现有 `js-x-ray` 跑全量样本对照，确认关键风险维度（代码混淆、数据外泄、危险命令、原型污染等）的漏报率与误报率达标后再切换。

#### 3.5.6 Step 6：Agent Core / DSH 长期演进（战略决策点）

Terminal/PTY、MCP 进程网关、`LobsterScheduler`、IM 网关保活、LLM Streaming/Compaction 与 OS 级硬沙箱（macOS Seatbelt / Linux Landlock+seccomp / Windows Job Object & Restricted Token）均与 `@deepseek-ai/dsh` 强关联：

- **分支 A（继续绑定上游 DSH）**：维持 DSH 运行时，仅保留 Step 2~5 产出的独立 Rust 能力，不重复建设 PTY/MCP 网关；重点是控制 DSH 补丁面与包体裁剪。
- **分支 B（演进为自研无头 Rust Daemon `lobsterd`）**：当插件生态明确向跨语言标准（MCP + Skill）收敛、不再强依赖进程内 Cordis JS 插件时，整体立项将 Agent Core + Terminal/PTY + MCP 网关 + Scheduler + OS 沙箱收敛为独立 `lobsterd`，使 Electron 彻底退化为富媒体 UI + 浏览器宿主。

### 3.6 降级回退与故障隔离策略

1. **运行时 Kill-Switch**：每个 Rust 模块对应独立的开关（环境变量 + 本地配置/远程开关），默认可秒级切回原有 TypeScript 实现。
2. **连续崩溃熔断**：若某个 Rust sidecar 在窗口期内（如 5 分钟内超过 3 次）非正常退出、加载失败（含 Windows 杀软隔离导致文件缺失）或握手超时，自动切换至 TS 回退链路，并上报结构化诊断事件（含平台、退出码、错误阶段）。
3. **协议版本不匹配降级**：握手时若 `protocolVersion` 或必需 `capabilities` 不满足，直接安全退回 TS 路径而不阻塞应用启动。

---

## 4. 实施步骤

```mermaid
flowchart TD
    S0["Step 0: 基线观测与埋点（数据采集）"] --> S1["Step 1: 建立 Rust Workspace 与工具链试点（officeZip 或 remoteFileSnapshot）"]
    S1 --> G1{"门禁 1: 跨平台构建/签名/公证/一致性和回退全部通过?"}
    G1 -- "通过" --> S2A["Step 2A: Remote 迁移（remote-net + remote-local 隔离式 sidecar）"]
    G1 -- "通过" --> S2B["Step 2B: Desktop Companion 一期（窗口/光标/拖拽原生化）"]
    S2A --> G2{"门禁 2: 结合 Step 0 基线评估数据层瓶颈?"}
    S2B --> G2
    G2 -- "存在明显瓶颈" --> S3["Step 3: 文件索引 / 记忆检索 / SQLite 写队列 / Skill Shadow 对比"]
    G2 -- "瓶颈不显著" --> S4["Step 4: 等待 DSH 长期战略明确"]
    S3 --> S4
    S4 --> S5["Step 5: 整体评估 Rust Agent Core（含 Terminal/MCP/Scheduler/OS 沙箱）"]
```

| 阶段 | 核心交付物 | 准入条件 | 退出 / 验收门禁 |
|---|---|---|---|
| **Step 0：基线观测** | 主进程 Lag、多进程 RSS、SQLite 耗时、Remote 负载、桌面伴侣唤醒基线报告 | 无 | 覆盖 macOS arm64 + Windows x64 典型工作负载，产出实测瓶颈排序 |
| **Step 1：工具链与试点** | `rust/` Workspace、CI 交叉编译、签名打包配置、试点模块（`officeZip` 异步 Task 或 `remoteFileSnapshot` sidecar）+ Kill-Switch | Step 0 完成 | 真实 DMG 公证与 Windows 签名安装包冷启动通过；fixture 与异常安全测试 100% 对齐；熔断回退演练通过 |
| **Step 2A：Remote 迁移** | `remote-net`（二进制帧）+ `remote-local`（文件快照/哈希/进程监督） | Step 1 门禁通过 | 权限隔离不变量验证通过；大文件同步/断网重连/取消/背压全量集成测试通过；实测对比 Base64 消除与内存/吞吐变化 |
| **Step 2B：桌面伴侣一期** | 前台窗口、光标、拖拽原生模块（移除 `koffi` 轮询与 macOS JXA） | Step 1 门禁通过（与 2A 并行） | macOS 权限流程、Windows Hook、签名安装及空闲唤醒/事件延迟对比达标；取词逻辑暂不动 |
| **Step 3：数据与索引（按需）** | 文件索引、记忆检索、SQLite 后台化、Skill 扫描 shadow-mode 对照 | Step 0/2 实测确认存在明确瓶颈 | 保持现有 schema/事务/恢复兼容；主线程 p99 lag 改善可量化；Skill 扫描误报/漏报对照达标 |
| **Step 4：战略评估（DSH）** | `lobsterd` 架构 RFC（统筹 Agent Core、Terminal/PTY、MCP 网关、Scheduler、OS 沙箱） | DSH 绑定与插件生态策略明确 | 完成包体积、常驻内存、安全沙箱与插件兼容性的专项技术评审 |

---

## 5. 涉及文件

### 5.1 现有需扩展或对照的核心文件

- **基线观测与 Remote 协议**：
  - `src/main/remote/remotePerformanceLog.ts`
  - `src/main/remote/remoteWorkerPath.ts`
  - `src/main/remote/remoteNetworkTransport.ts`
  - `src/main/remote/remoteNetworkProtocol.ts`
  - `src/main/remote/remoteFileSnapshotWorker.cjs`
  - `src/main/remote/remoteProcessSupervisorWorker.cjs`
- **本地 IPC 与宿主模型参考**：
  - `src/main/libs/hostIpcServer.ts`
- **试点与原生边界**：
  - `src/main/office/core/officeZip.ts`
  - `src/main/desktopCompanion/windowsNative.ts`
  - `src/main/desktopCompanion/foregroundAppMonitor.ts`
  - `src/main/desktopCompanion/fileDragMonitor.ts`
  - `src/main/desktopCompanion/companionSelection.ts`
- **数据层与安全扫描（Step 3 按需涉及）**：
  - `src/main/sqliteStore.ts`
  - `src/main/coworkStore.ts`
  - `src/main/memory/lobsterMemoryService.ts`
  - `src/main/library/libraryIndexService.ts`
  - `src/main/libs/skillSecurity/skillSecurityScanner.ts`
- **DSH 边界（仅在 Step 4 评估，前期不改动）**：
  - `src/main/libs/dsh/dshHostManager.ts`
  - `src/main/libs/dsh/userTerminal.ts`
  - `src/main/ipcHandlers/terminal/handlers.ts`
  - `src/main/mcp/mcpRuntime.ts`
  - `dsh-bundles/lobsterai-host/plugins/mcp-sse-bridge.mjs`
- **构建与打包配置**：
  - `package.json`
  - `electron-builder.json`
  - `scripts/electron-builder-config.cjs`
  - `scripts/win-sign.cjs`
  - `tests/electronBuilderAppFiles.test.ts`

### 5.2 预计新增目录与脚本（Step 1 起逐步引入）

- `rust/Cargo.toml`、`rust/rust-toolchain.toml` 及 `rust/crates/*`
- `scripts/build-rust-native.cjs`（跨平台构建与产物归集脚本）
- `src/main/libs/rustBridge/`（sidecar 进程管理、最小 IPC 客户端、Kill-Switch 与自动降级封装）
- `tests/rustPackaging.test.ts`（打包产物存在性、unpacked 路径与回退路径契约测试）

---

## 6. 验证计划

### 6.1 正确性与安全边界验证

- **双实现 Fixture 对照测试**：
  - `officeZip`（若选为试点）：覆盖正常 docx/xlsx/pptx、损坏 ZIP、超大文件、ZIP64/多卷、加密 OLE 复合文档、ZIP bomb（声明大小与实际解压大小不一致）、XML DTD/实体注入，要求与 TS 实现的返回结构和 `OfficeFileError` 码 100% 一致。
  - `remoteFileSnapshot`（Step 1 或 Step 2A）：覆盖符号链接拒绝、硬链接检查、并发修改（TOCTOU）、磁盘余量不足、非法 UTF-8 控制字符、取消信号中断及确定性 ZIP 摘要一致性。
  - `remote-net`：覆盖车道隔离（Control 请求不被 Background 队列饿死）、二进制分片上传、流式背压、URL 白名单拦截、心跳超时恢复与代次（`epoch`）乱序丢弃。
  - `desktopCompanion`：覆盖 macOS 权限未授予/撤销、全屏/专注模式、多显示器坐标、拖拽取消与异常恢复。

### 6.2 性能与资源基准对照（所有预期均需实测填表）

在固定测试硬件（macOS arm64、Windows x64）与固定回放场景下，对比迁移前（Step 0 基线）与迁移后数据，**禁止未经测量宣称收益**：

#### A. Step 1 / Step 2A / Step 2B 实测数据（`darwin/arm64`，Node `v24.24.0`，`npm run rust:bench`）

- **进程体积、热启动与常驻内存对比**（注：未签名新二进制首次冷启动受 macOS AMFI 扫描影响约 300 ms，签名并公证后需复测）：

| Sidecar | 二进制体积 | 热启动 + 握手（旧 vs Rust） | 常驻 RSS（旧 vs Rust） |
|---|---:|---:|---:|
| Step 1：`lobster-file-snapshot` | 532 KiB | TS Worker `108.7 ms` → Rust **`10.4 ms`** | Rust **`6.72 MiB`** |
| Step 2A：`lobster-remote-net`（独立无特权进程） | 2.72 MiB | Node Worker `70.3 ms` → Rust **`7.1 ms`** | Node **`146.6–161.1 MiB`** → Rust **`17.8–18.2 MiB`**（降约 88%） |
| Step 2B：`lobster-companion-native` | 466 KiB | macOS JXA `170.2 ms` → Rust **`9.1 ms`** | JXA `osascript` **`20.0–23.3 MiB`** → Rust **`5.1–5.7 MiB`**（降约 75%） |

- **关键实测发现**：
  1. Step 1 初版使用 `File::sync_all()`（macOS 触发 `F_FULLFSYNC`）和 `sha2 0.10` 软件实现时，10 MiB `capture` 慢于 Node（162 ms vs 50 ms）；对齐 `fsync` 语义并升级至支持 ARMv8 硬件 SHA-256 的 `sha2 0.11` + `opt-level = 3` 后恢复预期水平。
  2. Step 2A 在真实回环 HTTPS TLS（`rustls` vs Node `undici`）下，消除上传/下载双向 Base64 编码后，不仅内存从 ~150 MiB 降至 ~18 MiB，4 MiB 上传与 2 MiB 流式下载的尾延迟（p95）也显著收敛。
  3. Step 2B 在 macOS 上彻底移除了 `/usr/bin/osascript -l JavaScript` 常驻进程；Windows 侧通过 `SetWinEventHook(EVENT_SYSTEM_FOREGROUND)` 替代了 1s `koffi` 前台轮询（Windows 真机数据待补测）。

| 场景（`darwin/arm64`，双轮实测区间） | Legacy p50 / p95 (ms) | Rust Sidecar p50 / p95 (ms) | p50 变化 | 一致性校验 |
|---|---:|---:|---:|:---:|
| `[Step 1]` `capture` 1 MiB（UTF-8 校验） | 11.9–28.0 / 17.5–110.6 | 4.3–18.0 / 6.4–27.1 | **1.34x–2.77x** | SHA-256 MATCH |
| `[Step 1]` `capture` 10 MiB（纯二进制，SSD I/O 主导） | 51.3–54.8 / 54.3–60.5 | 43.0–64.8 / 46.0–75.5 | 0.85x–1.19x（受盘写缓存波动） | SHA-256 MATCH |
| `[Step 1]` `htmlBundle` ZIP 封包（`yazl` vs Rust） | 7.3–13.5 / 18.0–26.7 | 1.8–3.3 / 3.2–4.6 | **4.06x–5.09x** | 逐字节 + SHA-256 MATCH |
| `[Step 2A]` `PUT` 4 MiB HTTPS 上传（Base64 vs 二进制帧） | 99.5–207.3 / 255.7–361.8 | 24.7–145.9 / 33.6–324.6 | **1.42x–4.03x** | SHA-256 MATCH |
| `[Step 2A]` `GET` 2 MiB HTTPS 流式下载（Base64 vs 二进制帧） | 35.9–56.8 / 98.0–147.1 | 26.6–30.0 / 36.0–48.7 | **1.19x–2.14x** | SHA-256 MATCH |

#### B. 应用级端到端与主线程卡顿实测基线（`darwin/arm64`，530 MB 真实 SQLite / 2,683 会话）

2026-12-31 通过 `LOBSTERAI_PERF_BASELINE=1` + `MainStallProfiler`（`npm run perf:analyze`）在真实生产库（`lobsterai.sqlite` 530 MB、116,037 条消息、11,882 条 `remote_state`、DSH 2,740 个会话目录）上抓到了决定后续优化优先级的两项核心事实：

1. **首次发消息慢（实测 44.8 s，LLM 仅占 1.29 s）的真实构成**：
   - `34.14 s` 等待 DSH 就绪：DSH 冷启动 `39.35 s`（`tree-loaded` `34.78 s`，含用户 profile 中 7 个第三方插件及 3 次 `dsh-pi-mode` 引用旧 `@deepseek-ai/dsh-tool-office` 报错），且 `host-ready` 后 `syncAllConfig` 又耗时 **`14.8 s`**（原因：`syncAgents` 同步阻塞等待 `reconcileKnownSessions` + `persistence.list()` 全量扫描 + 30 个历史会话 `.jsonl.zstd` 预热）。
   - `9.36 s` 派发后延迟：主线程被同步 SQLite 连续冻结 `239 ms` / `2,159.6 ms` / `2,677.0 ms`。
   - 后续第 2~4 次消息派发仅 `367–398 ms`，端到端回落至 `2.8–5.6 s`。
2. **主线程卡顿 Top 热点（43 次抓取中 `78.4%` 为 native/SQLite 同步阻塞）**：
   - `reconcileAllSessions` 同步遍历全部 DSH 会话且不让出事件循环，逐条调用 `coworkStore.getSession(id, 0)`（全量查询 + 统计消息）与 `isArchivedMessageVersionDshSession`（无缓存 `sqlite_master` + 全表 `snapshot_json LIKE` 扫描）→ 导致 `2,159–2,677 ms` 主线程卡死；
   - `readRemoteSessionAdmission`（16 次 / `849 ms`）、`pendingCandidates`（18 次 / `858 ms`）、`remoteStore.put`（5 次 `prepare` / `352 ms` + 单次 `withTrustedAgentWrite` `1,704.7 ms`）存在大量未缓存 `db.prepare()`、`sqlite_master` 重复查表及 `remoteAgentCatalog` 无变更冗余写事务；
   - `findDuplicateArchiveSessions` 在 `cowork_scheduled_session_archives` 为空时仍扫描 `cowork_messages`（单次 `968 ms`）；
   - 自检发现 `MainStallProfiler` 此前随 `LOBSTERAI_PERF_BASELINE=1` 自动开启，`Profiler.stop/start` 自身引入 `340.8 ms`（单次最高 `357 ms`）停顿并拉高主进程峰值 RSS。
3. **本轮已落地的前置治理（Step 3 前置 + 首响应加速）**：
   - **观测器去干扰**：`MainStallProfiler` 改为仅显式 `LOBSTERAI_STALL_PROFILE=1` 开启，窗口扩至 `30 s` / 最小捕获间隔 `10 s`。
   - **SQLite 热路径治理**：新增 `sqliteStmtCache.ts`（按 `schema_version` 自动失效且兼容 `vi.spyOn`）覆盖 Remote 高频查询与写入；`reconcileAllSessions` 改用 `sessionExists` 并每 32 条 / 8 ms 协作让出事件循环；`isArchivedMessageVersionDshSession` 改为基于 DB mutation token 的内存集合缓存；`remoteAgentCatalog` 跳过无变更写事务；`findDuplicateArchiveSessions` 空表短路；`sqliteStore` 缓存提升至 `32 MB`（保持 `WAL` + `synchronous=FULL` 不变）；`isAutoLaunched()` 进程级缓存。
   - **首次发消息提速**：`syncAgents` 增加 `deferWorkspaceWarmup` 开关，启动关键路径（`deferExternalSync: true`）与 host 崩溃重放仅同步注册 agent 与目录，历史会话挂载与冷 projection 预热异步下沉到后台 Phase 2（待复测 `host-ready → initial-config-synced` 与 `perf:analyze` 新基线）。

| 对比项 | 测量口径 | 优化前基线（`93333`/`192`/`21978`） | 第一轮后（PID `32638`） | Step 3 终态实测（PID `36953`，8 窗/8 分钟） | 验收目标 |
|---|---|---|---|---|---|
| Electron 主进程 Event-Loop Lag | `LOBSTERAI_PERF_BASELINE=1`（不含 V8 profiler）p95 / p99 / Max（ms） | p95 `26–96`（`21978` `206`），p99 `59–256`（`617`），Max `2,032–2,772`，`>200ms` 15–45 次 | p95 `22.9–55.8`，p99 `52.7–133.6`，Max `2,252.3`，`>200ms` 5 次（13 窗） | p95 **`22.6–46.3`**，p99 **`44.7–98.2`**，Max **`942.7`**，`>200ms` 全程 **`1 次`**（稳态 7 分钟 **`0 次`**） | 消除常规 SQLite 冻结，p99 明显收敛（**超额达标**） |
| 窗口就绪 → 引擎 `ready: true` / `initial-config-synced` | `[DshStartup]` 与 `[CoworkFirstResponseTiming]` | 窗口→ready `46.6 s`；`host-ready` `39.3 s`；`host-ready → ready` `~14,818 ms`；首消息端到端 `44.8 s` | 窗口→ready `6.77 s`；`host-ready` `17.8 s`；`initial-config-synced` `103 ms`；首消息端到端 `2.01 s` | `host-ready` **`10.3 s`**；`host-ready → ready` **`217 ms`**（`initial-config-synced` **`63 ms`**） | `< 500 ms` 配置同步（**已达标**） |
| Remote 主线程同步阻塞（`remote.log`） | 同步段次数与 Max（ms） | `bridge_dispatch` `391 ms`、`history_sync` `290 ms`、`availability` `311 ms`、`lagEvents` `85–104` | `bridge_dispatch` `292 ms`、`history_sync` `290 ms`、`availability` `110 ms`、`lagEvents` `3` | `bridge_dispatch` **`61.4 ms`**（4 次）、`history_sync` **`59.4 ms`**（1 次）、`availability` **`0 次`**、`lagEvents` **`1`**（`375.5 ms`） | 主线程 Remote 同步压到 `< 100 ms`（**已达标**） |
| 应用全进程 RSS 与 Rust Sidecar | 实时/峰值内存（MB，macOS arm64） | Main `299–341 MiB`（`21978` `518 MiB`）；Node `remote-net` `~150–214 MiB`；JXA `~23–32 MiB` | Main 峰值 `288.0 MiB` | Main 峰值 **`322.0 MiB`**（稳态 `241 MiB`）；`lobster-remote-net` **`8.3 MiB / 0% CPU`**；`lobster-companion-native` **`3.9 MiB / 0% CPU`** | 迁移域内存开销显著下降（**已达标**） |
| 桌面伴侣 Windows 端空闲开销 | 静止 10 分钟 CPU 占比、每秒唤醒次数与前台切窗延迟（`SetWinEventHook` vs `koffi` 1s 轮询） | TBD（需 Windows 真机） | TBD | TBD（需 Windows 真机） | 事件驱动显著降低空闲唤醒 |
| Windows x64 `rust:bench` 与杀软冷启动 | 签名 NSIS 安装包 + Defender 开启环境 | TBD（需 Windows 真机） | TBD | TBD（需 Windows 真机） | 无拦截冻结，吞吐持平或更优 |

#### C. Step 3 门禁 2 实测评估结论（是否引入 Rust SQLite 异步读 / 索引侧车）

基于 530 MB 真实 `lobsterai.sqlite`、`68.4 MB` `remote-control.sqlite` 与 `19 MB` `memory-fts.sqlite` 的实测数据，**门禁 2 结论为：当前阶段不强行引入独立的 Rust SQLite 异步读/写侧车，先用精准 SQL/缓存/游标修复清零主线程剩余热点；仅当后续上线高算力检索能力时再触发 Rust 数据侧车**。依据如下：

1. **WAL `3.94 MiB` 并非泄漏卡死**：实测解析 WAL 文件头，`lobsterai.sqlite-wal`（`ckptSeq=6, maxFrames=1003, activeFrames=809`）与 `remote-control.sqlite-wal`（`ckptSeq=4, maxFrames=1011, activeFrames=443`）均在正常自动 checkpoint 并原地复用 4 MiB 环形缓冲。已补充 `journal_size_limit = 8 MiB` 上限并将 `remote-control.sqlite` 缓存提至 `16 MB`。
2. **`annotationRepairCandidates`（历史 54 次 / `3.28 s`）根因是逻辑写放大而非 SQLite 慢**：`remote-control.sqlite` 中 86%（`23,314 / 27,102`）消息为无 `annotationDisplayVersion` 的非 user 行，导致几乎每页都落入同步 `F_FULLFSYNC` 游标写入循环；改为已校验页与稳态轮询内存推进后直接消除 ~99% 无意义写盘。
3. **`controlBindings`（46 次 / `1.47 s`）与 `history_sync`（`135–291 ms`）已通过 TS/SQL 根治**：`controlBindings` 改为按 `getDbMutationToken` 缓存整表排序页避免 16× `TEMP B-TREE` 重复排序；`remoteTaskSyncState.served/defer` 合并为单条 `UPSERT` 减半 `F_FULLFSYNC` 次数；`syncSessions` 协作让出主线程事件循环。
4. **记忆与文件索引当前远未触及性能瓶颈**：`memory-fts.sqlite`（1,166 chunks / 113 files）实测 FTS5 检索耗时仅 **`0.35–2.83 ms`**，`library_local_artifacts` 仅 `1,441` 行，`kv_*` 慢查询与 `core_write` 慢写均为 `0 次`。此时引入跨进程 Rust SQLite 侧车会破坏 `CoworkStore`/`RemoteStore` 强同步事务语义（`withTrustedAgentWrite`）并增加双份业务投影维护风险，投入产出比为负。
5. **未来触发 Step 3 Rust 数据侧车的明确条件**：引入向量混合检索（`sqlite-vec` / 本地 embedding HNSW）、万级工作区全盘增量文件索引，或 `SkillSecurityScanner` 启动 shadow-mode Rust AST 扫描对照。

### 6.3 跨平台真实安装包与签名验证

不可仅在 `npm run electron:dev` 下验收，每阶段必须验证真实构建产物：

1. **macOS**：执行 `npm run dist:mac:arm64`（及 `dist:mac:x64`），验证 `codesign --verify --deep --strict`、Hardened Runtime 与 Apple Notarization 通过；安装 `.dmg` 后冷启动验证二进制加载与权限弹窗正常。
   - **2026-12-31 `mac-arm64` 实测验收记录**：
     - 构建命令：`npm run rust:build:mac-arm64 && LOBSTERAI_RUST_SIDECARS_REQUIRED=1 npm run dist:mac:arm64`（退出码 `0`），产物 `release/LobsterAI-darwin-arm64-2026.12.25-official.dmg`（`290 MiB`）与 `release/mac-arm64/LobsterAI.app`。
     - DMG 与签名校验：
       - `hdiutil verify`：`checksum is VALID`；
       - 只读挂载 `.dmg` 后对包内 `LobsterAI.app` 及 `Contents/Resources/rust-sidecars/` 下 3 个 Mach-O `arm64` 二进制（`lobster-file-snapshot` `561,344 B`、`lobster-remote-net` `2,852,064 B`、`lobster-companion-native` `493,712 B` + `manifest.json` `589 B`）执行 `codesign --verify --deep --strict` 全部 **`valid on disk` / `satisfies its Designated Requirement`**；
       - 3 个 Rust sidecar 均由 `@electron/osx-sign` 自动完成签名：`Developer ID Application: Beijing NetEase Youdao Computer System Co.,Ltd (HUW3H8NBU9)` + **`flags=0x10000(runtime)`（Hardened Runtime）** + 安全时间戳（`Runtime Version=27.2.0`）；
       - `spctl --assess --type execute -vv` 返回 `accepted / source=Developer ID`；
       - `xcrun stapler validate` 确认本地未装订公证票据（`electron-builder.json` 默认 `notarize: false` 且本地未配置 `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD`，需在正式发版 CI 补跑 Apple Notarization 与 `stapler validate`）。
     - 签名宿主加载实测（直接以签名后的 `LobsterAI.app/Contents/MacOS/LobsterAI` 在 Hardened Runtime 下拉起 3 个签名 sidecar）：
       - 路径解析：`process.resourcesPath` 自动指向 `LobsterAI.app/Contents/Resources`，3 个 sidecar 均优先命中 `Contents/Resources/rust-sidecars/*`；
       - `lobster-file-snapshot`：首次启动 + UTF-8 `capture` `17.6–19.8 ms`（`SHA-256 MATCH`），热态 `verify` `0.22–0.30 ms`；
       - `lobster-remote-net`：首次启动 + `rustls` TLS HTTPS `GET` `213–235 ms`（含首次加载 macOS 系统证书链与 TLS 握手），零 Base64 二进制 64 KiB `PUT` `1.10–1.63 ms`（`SHA-256 MATCH`）；
       - `lobster-companion-native`：首次启动 + `drag/foreground` 订阅 `6.8–16.1 ms`，`queryState()` `1.96–3.24 ms`（正常读取前台应用 `appId` 与 `pid`）。
2. **Windows**：执行 `npm run dist:win`（含 `verify:installer-patches` 与 `win-sign.cjs`），验证每个 `.exe` 与 `.node` 均带有有效数字签名；在开启 Windows Defender / 常见安全软件的干净测试机上验证安装、首次冷启动与重负载运行无拦截冻结（**待 Windows x64 真机执行**；打包与 `win-sign.cjs` 契约单测 `tests/rustPackaging.test.ts` 已 5/5 通过）。

### 6.4 故障注入与回退演练

- 手动删除/损坏打包目录中的 Rust 二进制或 `.node` 文件，验证应用自动降级回 TS 实现，功能不中断且日志输出明确诊断信息；
- 在传输/解析中途强杀 Rust sidecar（`SIGKILL` / `TerminateProcess`），验证主进程不崩溃、未完成请求按预期报错或重试、超过熔断阈值后自动切回 TS 路径；
- 开启 Kill-Switch 开关重启应用，验证 100% 走原 TS 链路且零残留副作用。
- **2026-12-31 `mac-arm64` 签名产物演练结果（全部通过）**：
  - `SIGKILL` 恢复：强杀 `lobster-file-snapshot` 后 `5.6–6.1 ms` 内自动拉起新 PID 并完成 `verify`；强杀 `lobster-companion-native` 后立即派发 `fallback(reason=transport_failure, detail=IPC_CLOSED)` 且宿主不崩溃；
  - Kill-Switch：`Disabled` 模式下 `file-snapshot` 返回 `kill_switch`、`companion` 返回 `false`，零 sidecar 进程拉起；
  - 缺失/损坏二进制注入：缺失时降级 `binary_missing`，写入损坏非 Mach-O 文件时降级 `transport_failure (spawn ENOEXEC)`，宿主存活并输出明确诊断日志。
