# LobsterAI Rust Sidecar 架构加固与收口重构设计文档

> **状态**：草案（已完成两轮源码审计与实测复现修订，待最终评审）  
> **创建日期**：2026-12-31  
> **分类**：架构演进 / 重构（`specs/refactors/`）  
> **前序文档**：`specs/refactors/rust-incremental-adoption/2026-12-31-rust-incremental-adoption-design.md`

---

## 1. 概述

### 1.1 问题/动机

在前序渐进式 Rust 化实施中，仓库已落地 4 个 Cargo Crate（`lobster-ipc`、`lobster-file-snapshot`、`lobster-remote-net`、`lobster-companion-native`）、主进程统一监管层 `src/main/libs/rustBridge/`、打包脚本 `scripts/build-rust-sidecars.cjs` / `scripts/rust-sidecar-package.cjs` 以及性能基线框架 `src/main/libs/perfBaseline/`。

保留 Electron 主进程编排、Rust Sidecar 按职责隔离、暂缓 SQLite 侧车迁移这三个顶层决策已经得到 `darwin/arm64` 实测数据支撑（如 `lobster-remote-net` 常驻 RSS 从 Node Worker 约 `150 MiB` 降至 `~18 MiB`、`lobster-companion-native` 替代 macOS JXA 降低约 75% RSS）。

但结合对当前未提交实现的全量源码走查与跨模块实测复现，当前方案在**协议容量、跨平台兼容、打包签名、进程监督和故障恢复状态机**上存在多个必须先解决的阻断缺陷与架构缺口：

1. **IPC 帧容量与 HTTP 业务协议冲突，正常业务请求即可导致网络进程退出（P0，已复现）**：HTTP JSON 请求/响应业务上限为 `2 MiB`，但 `lobster-ipc` Header 上限仅 `1 MiB`；普通 JSON 请求放在 Header 中，且响应在 Header 内双份携带 `body` 原文与解析后的 `json`（实测 `1,200 KiB` 请求 5 ms 后 `WORKER_EXIT`，`600 KiB` 响应触发 `HeaderTooLarge` 使写线程直接 `break`，挂死约 8.8s 后被 Watchdog 判 `WORKER_EXIT`）。
2. **macOS 原地覆写 inode 导致“静态验签通过、启动即 `SIGKILL`” + Universal 合并失败 + 平台门禁漏检（P0，已复现）**：
   - `build-rust-sidecars.cjs` 使用 `fs.copyFileSync` 原地覆写 `vendor/rust-sidecars/mac-arm64/` 下曾被执行过的旧 inode，污染 Apple Silicon XNU 内核 vnode 签名页缓存，导致静态 SHA-256 与 `codesign --verify` 全过、实际启动 100% 触发 `SIGKILL (Code Signature Invalid)`；
   - `@electron/universal@1.5.1` 先校验双架构 `.app` 文件路径集合完全一致再处理 `x64ArchFiles`，且拒绝内容不同的非二进制 `manifest.json`；
   - `LOBSTERAI_RUST_SIDECARS_REQUIRED=1` 仅检查 `attached === 0`，存在 Mac 产物时打 Windows 包仍能误放行；且 `afterPack` 早于签名、`entitlementsInherit` 向 Sidecar 赋予了过多 V8 JIT / `DYLD` 权限。
3. **Windows Named Pipe 同步句柄死锁 + 主进程直接 `spawn`/`kill` 重新引入卡顿风险（P0）**：
   - `lobster-ipc` 在 Windows 上未启用 `FILE_FLAG_OVERLAPPED` 却跨线程并发读写同一管道克隆句柄，必然触发内核同步句柄 I/O 串行化死锁；
   - `RustSidecarClient` 直接在 Electron 主线程调用 `spawn()` 和 `child.kill()`，丢掉了原架构 `SupervisedProcess`（Worker Thread）隔离 Windows 杀软扫描期间 `CreateProcess` / `kill()` 同步阻塞的保护。
4. **Windows 文件快照身份（`file_identity`）跨语言不兼容（P0）**：主进程 `desktopInputMetadata.ts` 与 `remoteHtmlPreview.ts` 直接将 Node `fs.stat` 的 `${dev}:${ino}:${size}:${mtimeMs}:${ctimeMs}` 与 Sidecar 返回值全等比较，而 Rust Windows 侧硬写 `0:0:size:lastWriteTime:creationTime`（缺 `dev`/`ino`、把 `CreationTime` 错当 NTFS `ChangeTime`、浮点格式不同），在 Windows 上必然误判 `FILE_SOURCE_CHANGED`。
5. **`RemoteNetworkTransport` 生命周期竞态、熔断失效、崩溃误清队列与网络/环境边界过宽（P1，已复现）**：
   - 每次 `ensure()` 新建 `RustSidecarClient` 导致 3 次失败熔断计数归零；
   - `await rustChild.start()` 期间若调用 `dispose()`，启动完成后未二次校验 `epoch`，导致旧进程重新挂回 Transport 并重启 Watchdog；
   - `failed()` 无条件取消全部未派发排队请求（`this.queue`），无法实现“未发送队列平滑切回 Node Worker 续传”；
   - macOS RSS 上报历史峰值 `ru_maxrss`、Windows 恒返回 `0`；Rust `reqwest` 默认读环境代理（与原 TS `undici` 默认直连相反）且 `ws_client` 漏接自定义 CA；子进程继承全量 `process.env` 且打包态未锁定可信二进制路径。
6. **并发模型、双写漂移与验收口径缺口（P1/P2）**：`file-snapshot` 单线程队列使大文件写阻塞只读 `verify`；`IpcFrameDecoder` 存在 $O(N^2)$ `Buffer.concat` 拷贝；`companion-native` Windows `capability` 仍绑死 `koffi` 且 macOS 手写 `unsafe transmute(objc_msgSend)`；缺少跨语言共享契约夹具与按角色心跳/熔断遥测口径。

### 1.2 目标

1. **清零全部 P0 协议与跨平台阻断项**：将 HTTP JSON/文本请求与响应体纳入 16 MiB 二进制 Payload 段并消除双份 JSON 膨胀；实现零运行时膨胀的 Windows `OVERLAPPED` 全双工 IPC、跨语言一致的 Windows `file_identity`、基于 `SupervisedProcess` 的主线程非阻塞进程监督、原子 inode 归集以及通过真实启动握手验证的单架构/Universal 签名打包链路。
2. **完备化生命周期状态机与安全/网络语义**：修复 `RemoteNetworkTransport` `epoch` 竞态、跨实例共享熔断、未派发队列保留接管与双层内存预算；修复双平台实时 RSS、直连/证书对齐、环境变量白名单与打包态可信路径锁定；在 Phase 1 前置落地跨语言共享契约测试。
3. **低复杂度实现性能优化与职责收口**：`file-snapshot` 采用“主进程统一写互斥（含旧进程退出栅栏）+ Rust 1 写 2 读线程”；`IpcFrameDecoder` 降至 $O(N)$ 线性拷贝；理顺 `companion-native` 边界并切换 macOS `objc2` 安全绑定。
4. **建立严谨的分角色灰度门禁**：补齐分平台、分角色的熔断遥测口径与按角色心跳策略，保留 TS Worker 作为长期熔断与 Kill-Switch 降级兜底。

### 1.3 非目标与边界约束

- **不改变整体分层决策**：继续保留 Electron + React 富媒体/Office 渲染层与 DSH 运行时；不将 SQLite / `CoworkStore` 迁入 Rust Sidecar。
- **实事求是界定安全隔离等级**：本期 `lobster-remote-net` 保证的是**进程职责隔离与敏感凭据最小化**（不持有 SQLite 数据库句柄、不暴露本地工具桥、不传入登录 `refreshToken`、仅透传白名单环境变量、打包态锁定可信二进制路径、macOS 剥离 JIT/DYLD entitlements），**不宣称具备 OS 内核级文件系统沙箱**；若未来需要 OS 级强沙箱（macOS Seatbelt / Windows AppContainer & Job Object），须单独立项设计。
- **不将高风险退场/合并塞入本期承诺**：**本期保留 TS Worker 作为 `Auto` 熔断和 Kill-Switch 的降级目标**；TS Worker 彻底删除（含 `HtmlReferences` 迁移及无 TS 兜底后的故障恢复方案）、桌面伴侣模块内二期 `napi-rs` 合并 `selection-hook` + 同步光标查询（注：仓库内 Office MCP、`win32AppStartingGuard`、`remoteHistoryGuardWorker` 仍独立使用 `koffi`，不在移除范围内）、`remote-local` 职责合并均列为**后续独立评审项**。

---

## 2. 现状分析

### 2.1 代码级与实测复现问题清单

| 优先级 | 问题分类 | 关键代码位置 | 根因与复现结果 |
|---|---|---|---|
| **P0** | IPC 帧容量与 HTTP 2 MiB JSON 协议冲突 | `src/main/remote/remoteNetworkProtocol.ts`、`rust/crates/lobster-ipc/src/frame.rs`、`rust/crates/lobster-remote-net/src/http_client.rs` | 业务允许 `2 MiB` JSON 请求/响应，但 IPC Header 上限 `1 MiB`。请求 JSON 放 Header，`1,200 KiB` 请求 5 ms 报 `WORKER_EXIT`；响应在 Header 内双份塞入 `body` + `json`，`600 KiB` 响应即超 `1 MiB` 导致写线程 `write_frame` 报错 `break` 退出，约 8.8s Watchdog 超时报 `WORKER_EXIT` |
| **P0** | macOS 原地覆写 inode 致启动 `SIGKILL` | `scripts/build-rust-sidecars.cjs` | `fs.copyFileSync(builtBinary, stagedBinary)` 原地覆写 `mac-arm64/` 下旧 inode，使 XNU 内核 vnode 缓存的 ad-hoc 签名页哈希失效（`CS_KILLED`）；相同字节新建 inode 的 `current/` 与 `target/release/` 正常启动，`mac-arm64/` 静态验签通过却 100% 启动 `SIGKILL (Code Signature Invalid)` |
| **P0** | Universal 合并冲突、平台门禁漏检与签名时机/权限错配 | `scripts/rust-sidecar-package.cjs`、`scripts/electron-builder-hooks.cjs`、`electron-builder.json`、`scripts/notarize.js` | ① `@electron/universal@1.5.1` 先检查双端文件集合完全一致，分架构子目录或内容不同的 `manifest.json` 直接合并失败；② `LOBSTERAI_RUST_SIDECARS_REQUIRED=1` 仅判 `attached === 0`，跨平台误放行；③ `afterPack` 早于 `@electron/osx-sign` 签名；④ `entitlementsInherit` 向 Sidecar 泄漏 JIT / `DYLD` 权限 |
| **P0** | Windows Named Pipe 同步句柄死锁 | `rust/crates/lobster-ipc/src/transport.rs`、`crates/*/src/main.rs` | Windows `OpenOptions` 未设 `FILE_FLAG_OVERLAPPED`，`try_clone()` 后读写线程并发阻塞在同一同步内核文件对象上，必然发生跨线程读写互斥死锁 |
| **P0** | Windows 主线程直接 `spawn`/`kill` 阻塞风险 | `src/main/libs/rustBridge/sidecarClient.ts`、`src/main/libs/supervisedProcess.ts` | `RustSidecarClient` 直接在 Electron 主进程执行 `spawn()` 与 `child.kill()`，未复用 `SupervisedProcess` Worker Thread，Windows 杀软扫描首次拉起二进制时可同步冻结 UI 主线程 |
| **P0** | Windows `file_identity` 跨语言格式不兼容 | `rust/crates/lobster-file-snapshot/src/fs_ops.rs`、`src/main/remote/desktopInputMetadata.ts`、`remoteHtmlPreview.ts` | 主进程用 Node `fs.stat` 拼 `dev:ino:size:mtimeMs:ctimeMs`（Windows 下为卷号、FileIndex、NTFS `ChangeTime`）做字符串全等校验；Rust Windows 硬写 `0:0:size:lastWriteTime:creationTime`（误用 `CreationTime` 且缺 `dev`/`ino`），必触发 `FILE_SOURCE_CHANGED` |
| **P1** | `RemoteNetworkTransport` 熔断归零、`epoch` 竞态与崩溃清空队列 | `src/main/remote/remoteNetworkTransport.ts`、`src/main/libs/rustBridge/remoteNetBridge.ts` | ① 每次 `ensure()` 新建 `RustSidecarClient` 导致失败计数归零；② `await rustChild.start()` 期间执行 `dispose()`，完成后未重检 `epoch`，旧实例重新挂回并启动 Watchdog；③ `failed()` 无差别 `cancel()` 清空未派发的 `this.queue` |
| **P1** | RSS 看门狗失真、代理默认倒挂、CA 漏接与环境/路径过宽 | `rust/crates/lobster-remote-net/src/main.rs`、`http_client.rs`、`ws_client.rs`、`sidecarClient.ts`、`binaryPath.ts` | ① macOS `ru_maxrss` 为历史峰值、Windows 返回 `0`；② 原 TS `undici` 默认忽略环境代理直连，Rust `reqwest` 默认读环境代理（坏代理环境变量下断连），`ws_client` 漏接自定义 CA；③ 子进程继承全量 `process.env`、直接读磁盘 CA 路径，且打包态仍允许 env 覆写与 `cwd` 查找二进制 |
| **P2** | 文件快照串行阻塞、IPC 解码拷贝、Companion 裸 FFI 与按角色心跳 | `src/main/libs/rustBridge/ipcFrame.ts`、`remoteFileSnapshots.ts`、`macos.rs` | `IpcFrameDecoder` 反复 `Buffer.concat`；`file-snapshot` 单线程使大文件写阻塞只读 `verify`；Windows 伴侣 `capability` 硬绑 `koffi`，macOS 手写 `transmute(objc_msgSend)`；`companion-native` 未响应 `Heartbeat` |

---

## 3. 方案设计

### 3.1 P0-1：IPC 帧容量协议升级与零膨胀跨平台全双工传输

#### 3.1.1 HTTP 请求/响应体统一走二进制 Payload 段 + 消除双份 JSON + 超限软错误

保留 `lobster-ipc` 的 `[4B header_len][4B payload_len][JSON Envelope (<= 1 MiB)][Binary Payload (<= 16 MiB)]` 基础帧头不变，调整 `remote-net` 消息承载协议：

1. **请求与响应 Body 一律移入 `payload` 段**：
   - 主进程发往 `lobster-remote-net` 的 `fetch` 消息：无论是分片上传的裸二进制，还是普通 POST/PUT/PATCH 的 JSON/文本字符串（上限 `2 MiB`），一律转为 `Buffer` 放入 `payload` 段（`bodyKind: 'utf8' | 'binary' | 'none'`），Envelope Header 仅携带 `id`、`url`、`method`、`headers`（受 `Limit.HeaderBytes = 16 KiB` 约束）；
   - `lobster-remote-net` 回传的 `result` 消息：标准响应体（上限 `2 MiB`）以原始字节放入 `payload` 段，**不再把 `body` 字符串或第二份解析后的 `json: Value` 塞入 Envelope Header**；
   - **保留子进程 JSON 安全边界校验**：Rust 侧照常执行 UTF-8 解码、`serde_json::from_slice` 语法校验与 `is_bounded_json`（深度 `<= 32`、节点数 `<= 20,000`）防炸弹检查：
     - 若合法 JSON 但超深度/节点预算，直接返回 `error: "REMOTE_NETWORK_RESPONSE_BUDGET"`；
     - 若校验通过，仅在 Envelope Header 标记 `jsonValid: true`（非法 JSON 标记 `jsonValid: false`）；主进程 `responseFromWorker` 基于 `payload` 构造响应，在首次调用 `response.json()` 时若 `jsonValid === false` 直接抛 `ResponseInvalid`，若为 `true` 则对已通过安全边界校验的文本执行一次原生 `JSON.parse`。
2. **禁止单帧编码错误杀死整个 Sidecar 进程**：
   - 所有 Sidecar 的出站写循环在调用 `write_frame` 遇到 `FrameError::HeaderTooLarge` 或 `FrameError::PayloadTooLarge` 时，**严禁 `break` 退出写循环**；必须捕获该帧错误，改为构造一条仅含 `requestId` / `id` 与对应预算错误码（如 `REMOTE_NETWORK_RESPONSE_BUDGET` / `FILE_TOO_LARGE`）的紧凑错误帧回写，仅在底层 I/O 管道真正断开（`FrameError::Io` / `Eof`）时才退出进程。

#### 3.1.2 `lobster-ipc` 双层跨平台全双工传输（Windows `FILE_FLAG_OVERLAPPED`）

为避免给 `~500 KiB` 的轻量 Sidecar（`file-snapshot`、`companion-native`）强行塞入 Tokio 运行时，采用**默认零异步运行时 + 可选 `tokio` feature**：

1. **默认同步全双工层（`connect_ipc(addr) -> io::Result<(IpcReader, IpcWriter)>`）**：
   - **Unix**：`UnixStream::connect` 后 `try_clone()` 拆为带缓冲的独立 `IpcReader` / `IpcWriter`；
   - **Windows**：通过 `windows-sys` 调用 `CreateFileW` 以 `GENERIC_READ | GENERIC_WRITE` + **`FILE_FLAG_OVERLAPPED`** 打开 Named Pipe（遇 `ERROR_PIPE_BUSY` 使用 `WaitNamedPipeW` 有界退避重试）。`IpcReader` 与 `IpcWriter` 共享 `Arc<OwnedHandle>`，但**各自持有独立的手动重置 `Event`（`CreateEventW`）与局部 `OVERLAPPED` 结构体**：读调用 `ReadFile` + `GetOverlappedResult` 等待读专属 Event，写调用 `WriteFile` + `GetOverlappedResult` 等待写专属 Event，内核并发处理两个独立 IRP，彻底消除同步句柄跨线程死锁。
2. **可选 Tokio 无锁异步层（`features = ["tokio"]`，仅 `lobster-remote-net` 启用）**：
   - **Unix**：`tokio::net::UnixStream::connect` + `into_split()`；
   - **Windows**：`tokio::net::windows::named_pipe::ClientOptions::new().open()`，共享 `Arc<NamedPipeClient>`，直接使用其 `&self` 原生无锁 `readable().await` + `try_read()` 与 `writable().await` + `try_write()`（避免 `tokio::io::split` 的共享 `Mutex`），出站队列改用有界 `tokio::sync::mpsc::channel(128)`。

### 3.2 P0-2：复用 `SupervisedProcess` 隔离主进程阻塞 + Windows `file_identity` 跨语言对齐

1. **生命周期控制面复用 `SupervisedProcess`（消除 Windows 主线程卡顿风险）**：
   - `src/main/libs/supervisedProcess.ts` 已原生支持 `{ executable, args, options }` Worker Thread 启动模式；
   - 改造 `RustSidecarClient.launch()` 与 `disposeInternal()`：不再在 Electron 主进程直接调 `child_process.spawn` 和 `child.kill`，改为在默认路径下通过 `SupervisedProcess` 在独立 Worker Thread 执行 OS `CreateProcess`、信号发送/终止与 `exit` 确认；
   - **控制面与数据面分离**：UDS / Named Pipe Server 仍由主进程 `RustSidecarClient` 直接监听并收发二进制帧（数据面不经过 Worker Thread，零额外序列化拷贝），仅把易受 Windows Defender / 杀软同步阻塞的进程创建与销毁隔离出主事件循环；同时微调 `remoteProcessSupervisorWorker.cjs` 支持对 `executable` 配置 `stdout: 'ignore'` 并转发有界 `stderr` 诊断尾部。
2. **Windows `file_identity` 与 Node/libuv 100% 同源对齐**：
   - 核对 libuv Windows `fs__stat_handle` 实现后，统一 `dev:ino:size:mtimeMs:ctimeMs` 五元组语义：
     - Rust Windows 侧在已打开的文件句柄上调用 `GetFileInformationByHandle` 获取 `dwVolumeSerialNumber`（`dev`）、`((nFileIndexHigh as u64) << 32) | (nFileIndexLow as u64)`（`ino`）与 64 位文件大小（`size`）；
     - 同时调用 `GetFileInformationByHandleEx(..., FileBasicInfo, ...)` 读取 `LastWriteTime`（转换 Unix ms 为 `mtimeMs`）与 **`ChangeTime`（NTFS 元数据变更时间，转换 Unix ms 为 `ctimeMs`，严禁误用 `CreationTime`）**；
     - 时间戳浮点转字符串逻辑严格对齐 Node/V8 `stat.mtimeMs` / `stat.ctimeMs` 的精度与格式（100ns tick 转毫秒 `ticks as f64 / 10_000.0 - 11_644_473_600_000.0`，通过与 V8 DTOA 一致的格式化测试验证），确保主进程 `desktopInputMetadata.ts`、`remoteHtmlPreview.ts` 及 TS 回退 Worker 与 Rust Sidecar 交叉校验 100% 相等。

### 3.3 P0-3：原子 inode 归集、对称路径 Universal 合并、平台精确门禁与 `afterSign` 最小权限验签

1. **原子替换根治 macOS Apple Silicon `SIGKILL (Code Signature Invalid)`**：
   - 在 `scripts/build-rust-sidecars.cjs` 及所有打包拷贝辅助函数中，**全面禁止对已有二进制路径直接 `fs.copyFileSync` 原地覆写**；
   - 统一封装 `atomicInstallExecutable(src, dest)`：先复制到同目录临时文件 `${dest}.tmp-${process.pid}-${nonce}` → `chmod 0o755` → macOS 下执行 `codesign --force --sign -` 刷新 ad-hoc 签名 → `fs.renameSync(tmp, dest)` 原子替换（强制内核分配全新 inode，彻底规避旧 vnode UBC 签名页缓存污染）；
   - 构建归集结束时，脚本自动对暂存目录中的 3 个二进制逐一执行**真实子进程启动 + `Hello / HelloAck` 握手冒烟校验**，启动被杀或握手失败直接判定构建失败。
2. **对称扁平路径兼容 `@electron/universal@1.5.1` + 精确平台必选门禁**：
   - 打包路径保持对称扁平结构 `Resources/rust-sidecars/<exe>`，**不将非二进制文本 `manifest.json` 放入 `extraResources`**（而是将各 target 的预期哈希表写入打包校验配置 / `extraMetadata`）；
   - 废除 `configureRustSidecarsPackage` 在配置加载期盲扫候选目录与 `attached === 0` 的脆弱逻辑，改在 `electron-builder-hooks.cjs` 的生命周期钩子中按**当前实际打包目标（`context.electronPlatformName` + `resolveTargetArch(context)`）**精确处理：
     - 单架构构建（`win-x64`、`mac-x64`、`mac-arm64`）及 Universal 的两个子架构阶段：`beforePack` 精确校验并原子拷入对应 `vendor/rust-sidecars/<exactTarget>/<exe>`；若 `LOBSTERAI_RUST_SIDECARS_REQUIRED=1` 且**当前目标架构**缺失或 SHA-256 不匹配，立即报错阻断（杜绝仅有 Mac 产物却放行 Win 构建）；
     - `dist:mac:universal` 合并流程：由于 `x64` 与 `arm64` 临时 `.app` 内的 `Contents/Resources/rust-sidecars/<exe>` 路径完全对称且均为 Mach-O，`@electron/universal@1.5.1` 会自动调用 `lipo -create` 合成为单个 Universal Fat Binary；随后在 Universal 合并完成、签名前触发的最终 `afterPack`（`arch === Arch.universal`）中校验 `lipo -archs` 同时包含 `x86_64` 与 `arm64`（注：完整 `dist:mac:universal` 启用前需同步确认 `dsh-runtime` 的双架构准备状态，防止单测外全量命令因 DSH 单架构产物失败）。
3. **macOS 最小 Entitlements 签名与 `afterSign` 验签 + 启动冒烟**：
   - 新增空权限文件 `build/entitlements.rust-sidecar.mac.plist`（不含 `allow-jit`、`allow-unsigned-executable-memory`、`allow-dyld-environment-variables`、`disable-library-validation`），在 macOS 签名配置中为 `Contents/Resources/rust-sidecars/*` 单独应用该最小 entitlements；
   - 在签名完成后的 **`afterSign`（`scripts/notarize.js` 上传公证前）** 对包内 3 个 Rust 二进制执行三重门禁：
     1. `codesign --verify --strict -R="anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"`（有证书构建时）；
     2. `codesign --display --verbose=4` 确认 `flags=0x10000(runtime)`，且 `codesign -d --entitlements :-` 不含 JIT / `DYLD` 权限；
     3. **包内二进制真实 `spawn` + `Hello/HelloAck` 握手测试**，确保签名后的最终产物在当前 macOS 内核可真实拉起。

### 3.4 P1-1：`RemoteNetworkTransport` 状态机加固、共享熔断、双预算与网络/环境收紧

1. **修复启动与销毁竞态、崩溃保留未派发队列、跨实例共享熔断**：
   - **角色级共享熔断器**：抽离 `RustSidecarCircuitBreaker` 单例（按 `RustSidecarRole` 记录 5 分钟窗口内非主动销毁的异常退出/握手失败，满 3 次打开熔断），`RemoteNetworkTransport` 重建 `RustRemoteNetProcess` 时共享同一熔断状态；
   - **启动完成重检 `epoch`**：在 `RemoteNetworkTransport.ensure()` 中，`await rustChild.start()` 返回后立即强制检查 `if (epoch !== this.epoch || this.retiring)`；若启动期间已被 `dispose()` 或代次推进，立刻 `rustChild.kill('SIGKILL')` 并抛出 `Cancelled`，严禁将过期实例挂回 `this.child` 或启动 `this.watchdog`；
   - **未派发队列保留与接管状态机**：区分 `failed(child, reason)` 与 `dispose()`：
     - `dispose()` 递增 `epoch` 并主动 `cancel()` 清空 `this.queue`；
     - 非 `dispose` 的运行期崩溃（`WORKER_EXIT` / `WORKER_WATCHDOG` / `WORKER_IPC_FAILURE`）：仅对**已派发（`this.pending`）**的在途请求以 `REMOTE_NETWORK_WORKER_EXIT` 拒绝（交由上层业务按请求幂等性决定是否重试），**保留 `this.queue` 中尚未派发的排队请求不取消**，待退役子进程完成 fencing 后自动触发 `drain()` 由新拉起的后端（新 Rust 实例或熔断回退后的 Node Worker）无缝接管发送；
   - **逻辑配额与 IPC 线内存双预算分离**：`queuedFetch` 同时检查两项独立配额——① **逻辑业务预算**（统一按原始请求体字节计入 `BackgroundQueueBytes` / `QueueBytes`，保证 Rust 与 Node 后端准入行为完全一致）；② **实际 IPC 驻留内存上限**（若回退 Node Worker 需转 Base64，发送侧限制同时编码驻留字节数，杜绝切换瞬间内存越界）。
2. **双平台实时常驻 RSS、默认直连对齐与受控 CA 注入**：
   - **实时 RSS**：macOS 改用 Mach `task_info(..., MACH_TASK_BASIC_INFO, ...)` 读取当前 `resident_size`；Windows 改用 `GetProcessMemoryInfo` 读取当前 `WorkingSetSize`；
   - **默认直连对齐**：`reqwest::Client::builder()` 显式调用 `.no_proxy()`，与现有 TS `remoteNetworkWorker`（未开环境代理的 `undici`）严格对齐，消除残留坏代理环境变量导致的切流断连；
   - **受控 CA 内容下发（零磁盘路径依赖）**：由主进程在启动期按需读取受信 CA PEM 内容（兼容 `NODE_EXTRA_CA_CERTS` 或测试注入），在握手/初始化控制消息中将 PEM 文本传给 `lobster-remote-net` 构建共享 `rustls::ClientConfig`（同时用于 `reqwest` 与 `tokio_tungstenite::connect_async_tls_with_config`），使 `lobster-remote-net` 无需直接读取任何业务磁盘文件路径。
3. **环境变量白名单与打包态可信二进制目录锁定**：
   - `binaryPath.ts`：当 Electron `app.isPackaged === true` 时，**仅允许解析 `<resourcesPath>/rust-sidecars/<exe>`**，强制忽略 `LOBSTERAI_RUST_*_BIN` 环境变量覆写、`vendor/`、`rust/target/` 及 `process.cwd()` 候选路径；
   - `RustSidecarClient`：移除 `...process.env` 全量透传，改为按平台与角色构造**最小环境变量白名单**（如 `PATH`、`SYSTEMROOT`、`SystemRoot`、`WINDIR`、`TMPDIR`/`TEMP`/`TMP`、`SystemDrive`，外加一次性 `LOBSTERAI_RUST_IPC_SOCKET`/`SECRET`/`EPOCH`，且 Rust 读取 `SECRET` 后立即清除）。

### 3.5 P1-2：跨语言共享契约夹具前置（Phase 1）与 CI 显式构建测试链

在大规模调整 Rust 网络与文件快照实现之前，先把行为基准焊死：

1. **共享契约夹具（`src/shared/rustContracts/`）**：
   - 建立 `remoteNetworkPolicy.json`（覆盖全部配额常量、v1~v4 路由白名单/黑名单、三车道分类、上传/下载路由判定、Base64 规范性、JSON 深度与节点超限、WS 关闭原因映射）与 `fileSnapshotContract.json`（覆盖符号链接/硬链接拒绝、非法 UTF-8 控制字符、文件大小/配额错误码、确定性 ZIP 时间戳与权限位）；
   - Vitest（测 TS 实现）与 `cargo test`（测 Rust 实现）加载同一份 JSON 夹具逐条断言。
2. **CI 显式构建二进制后再跑集成测试**：
   - 更新 `.github/workflows/ci.yml`：由于 Vitest 中的 `fileSnapshotBridge.test.ts` 与 `step2Sidecars.test.ts` 依赖真实编译出的 Rust Sidecar 二进制，CI 流水线显式按顺序执行：`cargo test --manifest-path rust/Cargo.toml --workspace` → `npm run rust:build:host`（含启动握手冒烟）→ Vitest 契约与集成测试。

### 3.6 P2：`file-snapshot` 主进程写互斥 + “1 写 2 读”、IPC 线性解码与 Companion 收口

1. **`file-snapshot` 确定采用“主进程写互斥 + Rust 1 写 2 读”（不引入 `QuotaReservationLedger`）**：
   - **主进程统一写栅栏**：在 `remoteFileSnapshots.ts` 保持总请求队列上限（`<= 16` 个请求、`<= 32 MiB` 排队字节），并在主进程统一维护**全局唯一写许可**（`capture`、`input`、`htmlBundle` 任一时刻仅允许 1 个在途写请求，且若发生 Sidecar 崩溃向 TS Worker 回退，**必须等待旧 Sidecar 进程确认 OS `exit` 后才放行下一个写请求**，彻底覆盖跨后端并发写配额竞态）；
   - **只读 `verify` 并发加速**：主进程允许只读 `verify` 在总上限（`<= 16`）内并发派发（如最多 4 个并发在途 `verify`），Rust `lobster-file-snapshot` 内部拆分为 **1 个专用写工作线程 + 2 个专用读工作线程**（各有界队列），既绝对保证 `admit()` 目录配额检查与写入的串行原子性，又避免大文件 `capture` 阻塞并发 `verify`；空闲 5 分钟无在途任务时自动优雅退出回收。
2. **`IpcFrameDecoder` 线性解码**：
   - `src/main/libs/rustBridge/ipcFrame.ts` 改为 `chunks: Buffer[]` + `totalBytes` + `headOffset` 队列，仅在攒够整帧时执行单次拷贝，消除大帧分片 $O(N^2)$ `Buffer.concat`。
3. **桌面伴侣边界修正与 macOS `objc2` 安全替换**：
   - **Windows 范围界定**：修改 `foregroundAppMonitor.ts` 与 `fileDragMonitor.ts`，使 Rust Sidecar 可用时独立判定 `CompanionCapability.Ready`；本期仅在 `desktopCompanion` 模块内用 Sidecar 替代高频定时轮询（`foreground` / `drag`），保留 `windowsNative.ts`（`koffi`）服务于零轮询的按需同步 `cursorKind()` / `isUserBusy()`（仓库其他模块的 `koffi` 用途不受影响）；
   - **macOS 生命周期与 `objc2`**：用 `objc2` / `objc2-foundation` / `objc2-app-kit` 替换 `macos.rs` 手写 `transmute(objc_msgSend)`；明确生命周期口径：当桌面伴侣启用并显示悬浮球期间，`desktopCompanionManager` 持续订阅 `drag`，`lobster-companion-native` 以 `< 8 MiB` 低常驻替代 ~22 MiB 的 JXA `osascript`；当伴侣关闭、休眠（snooze）或未登录阻塞导致订阅数归零时，Sidecar 立即自动退出（零常驻）。
4. **按角色定制心跳与可观测性门禁**：
   - **差异化心跳**：
     - `remote-net`：沿用现有 1s `alive`（携带实时 RSS）+ 主进程 8s `WatchdogTimeoutMs` / 8s `RecoveryMs`，**不叠加重复的 15s 主动 Heartbeat**；
     - `file-snapshot`：依赖单请求硬超时 + 1s 取消 Watchdog，空闲自动退出；
     - `companion-native`：在 Rust 侧补齐 `MessageKind::Heartbeat` 响应分支，主进程仅在存在活跃订阅时每 30s 发送一次轻量保活探测（连续 2 次超时触发重连/回退）。
   - **分平台熔断遥测口径**：在 `perfBaseline` 与 `remoteTelemetry` 中记录结构化指标：`rust_sidecar_eligible_launches`、`rust_sidecar_handshake_ok`、`rust_sidecar_circuit_opens`、`rust_sidecar_fallbacks`（带 `platform`、`arch`、`role`、`reason` 维度）。定义**角色熔断率 = `当日触发 CircuitOpen 的桌面会话数 / 当日启用 Auto 且满足二进制条件的桌面会话数`**（按 `darwin-arm64`、`darwin-x64`、`win32-x64` 与 3 个 `role` 分别统计），作为 Phase 3 放量门禁。

---

## 4. 实施步骤

```mermaid
flowchart TD
    P0["Phase 0: IPC 二进制 Body 容量协议 + Win OVERLAPPED 双工 + Win file_identity 对齐 + SupervisedProcess + 原子归集/Universal/afterSign 启动验证"] --> G0{"门禁 0: Win 真机与 macOS 打包产物真实启动握手 + 大 JSON 请求响应全通过?"}
    G0 -- "通过" --> P1["Phase 1: 跨语言共享契约夹具(前置) + Transport 状态机/共享熔断/队列保留/双预算 + 实时 RSS/直连与受控 CA/环境白名单"]
    P1 --> P2["Phase 2: file-snapshot 主进程写互斥与 1写2读 + IpcFrameDecoder O(N) + Companion objc2 与按角色心跳"]
    P2 --> G1{"门禁 1: CI 双端构建+集成测试全绿 & 故障注入演练全通过?"}
    G1 -- "通过" --> P3["Phase 3: 补齐分角色熔断率遥测 -> 按角色分阶段独立灰度 Auto（长期保留 TS 兜底）"]
    P3 --> NEXT["后续独立评审: TS Worker 退场方案 / 伴侣二期 napi-rs 取词合并 / remote-local 合并 / OS 级沙箱"]
```

| 阶段 | 核心交付物 | 准入条件 | 验收门禁 |
|---|---|---|---|
| **Phase 0（P0 阻断清零）** | ① `remote-net` HTTP 请求/响应 Body 全走二进制 Payload、去双份 JSON、单帧超限软错误；② `lobster-ipc` Windows `OVERLAPPED` 双工流 + `tokio` 无锁层；③ Windows `file_identity` 与 Node `fs.stat` 对齐；④ `RustSidecarClient` 接入 `SupervisedProcess`；⑤ 原子 inode 归集、扁平对称 Universal 打包、精确平台必选校验、最小 entitlements 与 `afterSign` 验签+真实握手冒烟 | 无 | `1.5 MiB` JSON 请求与 `1.5 MiB` JSON 响应稳定往返无 `WORKER_EXIT`；`vendor/rust-sidecars/mac-arm64/` 反复增量重编 5 次均 100% 正常启动握手（零 `SIGKILL`）；Windows 真机双向流压测零死锁且 `file_identity` 与 Node `fs.stat` 100% 一致；`dist:mac:arm64` / `x64` / `universal` 与 `dist:win` 打包验签通过 |
| **Phase 1（状态机、安全网络与契约基线）** | ① `src/shared/rustContracts/*.json` 共享契约夹具 + CI 先构建二进制再跑集成测试；② `RemoteNetworkTransport` 共享熔断、`start()` 后重检 `epoch`、崩溃保留未派发队列、逻辑与 IPC 双预算；③ 双平台实时 RSS、`reqwest` `.no_proxy()` 直连对齐、主进程受控下发 CA PEM、打包态锁定二进制路径、环境变量白名单、清零 `.unwrap()` | Phase 0 完成 | 复现用例验证：4 个 4 MiB 分片排队时进程崩溃，未派发分片不报 `CANCELLED` 并由回退 Node Worker 成功续传；启动期 `dispose()` 零僵尸进程回挂；坏代理环境变量下直连正常；Vitest + `cargo test` 共享契约 100% 通过 |
| **Phase 2（并发读写分离、解码与 Companion 收口）** | ① `file-snapshot` 主进程写互斥（含旧进程 `exit` 栅栏）+ Rust “1 写 2 读” + 空闲自动回收；② `IpcFrameDecoder` 线性块队列解码；③ `companion-native` Windows `capability` 解耦、macOS `objc2` 替换与 `Heartbeat` 响应、按角色差异化心跳 | Phase 1 完成 | 大文件 `capture` 期间并发 `verify` 不被阻塞，且 Rust→TS 故障回退切换期间零并发写配额超卖；伴侣休眠/关闭后 `companion-native` 自动退出 |
| **Phase 3（遥测与分角色独立灰度）** | 分平台/分角色熔断率遥测埋点与看板；按 `file-snapshot` → `remote-net` → `companion-native` 顺序独立灰度开启 `Auto`（保留 TS Worker 与 Kill-Switch 长期兜底） | Phase 2 完成 | 灰度渠道分平台、分角色会话熔断率 `< 0.1%`，Windows Defender / 常见杀软环境无主界面卡顿与误杀拦截 |
| **后续独立评审（不在本期范围）** | TS Worker 退场及无 TS 后的降级方案（含 `HtmlReferences` 迁移）、`desktopCompanion` 内 `napi-rs` 合并 `selection-hook` + 同步光标查询、`remote-local` 合并、OS 级进程沙箱 | Phase 3 全量稳定后单独提交 RFC | 独立架构评审通过 |

---

## 5. 涉及文件

### 5.1 Rust Workspace（`rust/`）
- `rust/crates/lobster-ipc/Cargo.toml`、`src/transport.rs`、`src/frame.rs`、`src/lib.rs`（Windows `FILE_FLAG_OVERLAPPED` 独立读写 Event 双工实现 + 可选 `tokio` 无锁异步 feature）
- `rust/crates/lobster-remote-net/Cargo.toml`、`src/main.rs`、`src/http_client.rs`、`src/ws_client.rs`、`src/policy.rs`、新增 `src/net_config.rs`（HTTP 请求/响应 Body 全走二进制 Payload、移除双份 `json` Header 字段、单帧超限返回业务错误不退出进程、macOS/Win 实时 RSS、`reqwest` `.no_proxy()` 直连对齐、接收主进程下发的受控 CA PEM 构建共享 `rustls::ClientConfig`、清除 `.unwrap()`）
- `rust/crates/lobster-file-snapshot/Cargo.toml`、`src/main.rs`、`src/fs_ops.rs`（Windows `file_identity` 基于 `GetFileInformationByHandle` + `FileBasicInfo.ChangeTime` 对齐 libuv、拆分为 1 写线程 + 2 读线程、清除 `.unwrap()`）
- `rust/crates/lobster-companion-native/Cargo.toml`、`src/main.rs`、`src/macos.rs`、`src/windows.rs`（`objc2` 替换手写 `transmute(objc_msgSend)`、补齐 `MessageKind::Heartbeat` 响应）

### 5.2 Electron 主进程与共享契约（`src/main/`、`src/shared/`）
- 新增 `src/shared/rustContracts/remoteNetworkPolicy.json`、`fileSnapshotContract.json`（跨语言单一事实源协议与边界夹具）
- `src/main/libs/rustBridge/sidecarClient.ts`（接入 `SupervisedProcess` 隔离 OS 进程创建与终止、角色级 `RustSidecarCircuitBreaker`、环境变量最小白名单、按角色可选心跳与空闲回收）
- `src/main/libs/rustBridge/binaryPath.ts`（`app.isPackaged` 态严格锁定 `<resourcesPath>/rust-sidecars/`，拒绝环境变量覆写与 `cwd`/开发目录回退）
- `src/main/libs/rustBridge/ipcFrame.ts`（块队列 $O(N)$ `IpcFrameDecoder`）
- `src/main/libs/rustBridge/remoteNetBridge.ts`、`src/main/remote/remoteNetworkTransport.ts`（HTTP Body 二进制帧收发与按需单次 `JSON.parse`、`start()` 后二次校验 `epoch`、崩溃保留未派发 `this.queue`、逻辑配额与 IPC 内存双预算、受控读取并下发 CA PEM）
- `src/main/libs/rustBridge/fileSnapshotBridge.ts`、`src/main/remote/remoteFileSnapshots.ts`（主进程全局写互斥锁 + 旧进程确认 `exit` 后才放行回退写、只读 `verify` 有界并发派发）
- `src/main/libs/rustBridge/companionNativeBridge.ts`、`src/main/desktopCompanion/foregroundAppMonitor.ts`、`fileDragMonitor.ts`（Windows `capability` 独立判定、活跃订阅 30s 心跳、无订阅自动销毁）
- `src/main/remote/remoteProcessSupervisorWorker.cjs`（支持 `executable` 模式按需 `stdout: 'ignore'` 与有界 `stderr` 转发）
- `src/main/libs/perfBaseline/`、`src/main/remote/remoteTelemetry.ts`（补齐分平台/分角色熔断率分子分母遥测埋点）

### 5.3 构建、打包、签名与 CI（`scripts/`、`build/`、`.github/`、`tests/`）
- `scripts/build-rust-sidecars.cjs`（`atomicInstallExecutable` 临时文件 + `codesign -f -s -` + `renameSync` 强制新 inode，以及构建后真实启动握手冒烟验证）
- 新增 `build/entitlements.rust-sidecar.mac.plist`（空权限字典，剥离 JIT / `DYLD` / `disable-library-validation`）
- `scripts/rust-sidecar-package.cjs`、`scripts/electron-builder-config.cjs`、`scripts/electron-builder-hooks.cjs`、`scripts/notarize.js`（`beforePack` 按当前精确目标架构注入扁平对称 `rust-sidecars/<exe>`、`LOBSTERAI_RUST_SIDECARS_REQUIRED` 精确平台校验、Universal `lipo` 合并后 `afterPack` 架构校验、`afterSign` 最小权限验签与真实握手冒烟）
- `.github/workflows/ci.yml`、`package.json`（CI 先跑 `cargo test` + `rust:build:host` 再跑 Vitest 集成测试；`dist:*` 接入对应目标构建）
- `tests/rustPackaging.test.ts`、`src/main/libs/rustBridge/step2Sidecars.test.ts`、`fileSnapshotBridge.test.ts`（新增 1.5 MiB 大 JSON 往返测试、原地重编防 `SIGKILL` 测试、仅存 Mac 产物时 Win `REQUIRED=1` 拒绝测试、启动期 `dispose()` 竞态测试、崩溃保留排队续传测试）

---

## 6. 验证计划

### 6.1 P0 阻断项回归与跨平台兼容性验证
1. **大 JSON 与超限软错误测试（复现回归）**：
   - 通过真实 `RemoteNetworkTransport` + `lobster-remote-net` 发送 `1.5 MiB` JSON 请求并接收 `1.5 MiB` JSON 响应（及 `600 KiB` 密集对象 JSON），验证 100% 正常返回且 `response.json()` 解析一致、Sidecar 进程零退出；
   - 发送超过 `2 MiB` 的响应或超过 32 层深度的 JSON，验证确定性返回 `REMOTE_NETWORK_RESPONSE_BUDGET`，进程保持存活并继续服务后续请求。
2. **macOS 反复覆盖重编与真实启动冒烟（复现回归）**：
   - 先启动一次 `vendor/rust-sidecars/mac-arm64/*` 让内核加载 vnode 缓存，随后连续运行 `npm run rust:build:mac-arm64` 重编归集 5 次，每次校验 inode 已更新且 3 个 Sidecar 100% 完成真实 `Hello/HelloAck` 握手（零 `SIGKILL`）。
3. **Windows x64 真机双工、进程监督与 `file_identity` 交叉验证（核心阻断门禁）**：
   - 在 Windows x64 真机上对同一批 NTFS 文件（含新建、修改内容、修改属性触发 `ChangeTime` 变化、硬链接、符号链接）分别用 Node `fs.stat` / TS Worker 与 `lobster-file-snapshot` 计算 `identity`，验证字符串 100% 逐字符一致，且经过 `desktopInputMetadata`、`remoteHtmlPreview` 及“Rust 创建快照 → 强制切 TS `verify`（反之亦然）”双向交叉校验零误报 `FILE_SOURCE_CHANGED`；
   - 双向饱和流压测 10 分钟确认 Windows `FILE_FLAG_OVERLAPPED` 零死锁，且拉起/强杀 Sidecar 期间主进程 Event-Loop Lag 无 `CreateProcess` 同步尖峰。

### 6.2 打包、Universal 合并与安全边界验证
1. **Universal 合并、平台必选门禁与 `afterSign` 验签**：
   - 验证仅存在 `vendor/rust-sidecars/mac-arm64` 时，以 `LOBSTERAI_RUST_SIDECARS_REQUIRED=1` 执行 Windows 或 `mac-x64` 打包准备钩子明确报错失败；
   - 验证 `mac-x64` 与 `mac-arm64` `.app` 经 `@electron/universal@1.5.1` 合并成功，`lipo -archs Contents/Resources/rust-sidecars/*` 输出 `x86_64 arm64`；
   - 验证签名后二进制具备 `flags=0x10000(runtime)`、无 `allow-dyld-environment-variables` / `allow-jit` entitlements，且 `afterSign` 内真实握手冒烟与 Apple Notarization 通过。
2. **环境隔离与可信路径测试**：
   - 模拟 `app.isPackaged = true` 并设置 `LOBSTERAI_RUST_REMOTE_NET_BIN=/tmp/evil` 及敏感环境变量 `AWS_SECRET_ACCESS_KEY=secret`、`HTTPS_PROXY=http://127.0.0.1:1`，验证只加载包内 `resourcesPath/rust-sidecars/` 二进制、子进程环境中不存在非白名单变量、且忽略污染代理正常直连（使用主进程下发的受控 CA PEM 通过 TLS 校验）。

### 6.3 故障恢复状态机与读写分离并发验证
1. **崩溃保留排队队列与 `dispose()` 竞态回归测试（复现回归）**：
   - 模拟 4 个 `4 MiB` 分片通过 `queuedFetch` 排队（1 个在途 + 3 个在 `this.queue`），连续强杀 `lobster-remote-net` 触发熔断：验证仅在途分片收到 `REMOTE_NETWORK_WORKER_EXIT`，**其余 3 个未派发排队分片不被 `CANCELLED`**，自动由接管的 Node Worker 转 Base64 完成上传且 IPC 内存不越界；
   - 模拟 `ensure()` 处于 `await rustChild.start()` 握手期间调用 `transport.dispose()`，验证握手返回后子进程被立即清理、`this.child === null` 且 `this.watchdog === null`。
2. **`file-snapshot` 跨后端写互斥与读写分离测试**：
   - 在固定测试条件（本地 NVMe SSD、操作系统页缓存热态、`64 KiB` 快照样本）下：在 1 个 `100 MiB` `capture` 写入期间并发发起 **8 个** `verify` 请求（总在途 `9 <= 16` 队列上限），验证 `verify` 在独立读线程提前完成、不被写任务队头阻塞；
   - 在 `capture` 写中途强杀 `lobster-file-snapshot` 触发向 TS Worker 回退，并发打入新 `capture` 请求，验证主进程严格等待旧 Sidecar OS 进程退出后才放行 TS 写操作，账户 `200 MiB` 配额零超卖。
