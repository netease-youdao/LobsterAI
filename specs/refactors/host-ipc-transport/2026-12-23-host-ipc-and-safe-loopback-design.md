# 宿主本地通信去 TCP 端口化与安全回环重构设计文档

## 1. 概述

### 1.1 问题/动机

#### 线上故障复盘（`5061 bad port`）

2026 年 12 月 18 日，Windows 用户反馈升级 `2026.12.17` 后所有 `lobsterai-server/*` 积分版模型均无法使用，报错：

```text
[DSH] Turn failed for session ...: code=TRANSPORT model=lobsterai-server/deepseek-flash message=Connection error.: bad port
```

而用户改用自备 DeepSeek API Key 可正常对话，直连服务端接口也返回 200 且 SSE 正常，清理缓存并重启客户端仍持续复现。排查用户日志（`main-2026-12-16.log` ~ `main-2026-12-18.log`）定位到完整根因链路：

1. **低端口段撞上 WHATWG 受限端口**：该用户 Windows 机器的动态/临时端口分配落在低端口段（日志中 `dsh web` 的 `listen(0)` 多次拿到 `1616`、`3091`、`5398`、`5873`、`6819`、`8790`）。在更早的一次启动中，`OpenClawTokenProxy` 通过 `server.listen(0, '127.0.0.1')` 恰好分配到端口 **`5061`**（`CopilotProxy` 为 `5062`，`McpBridgeServer` 为 `5063`）。
2. **OpenClaw 遗留持久化把坏端口永久锁死**：`OpenClawLoopbackState` 将 `ports.tokenProxy = 5061` 持久化在 `userData/dsh-profile/loopback-state.json` 中；跨重启与跨版本升级时只轮换密钥、始终保留旧 `ports`，导致每次启动都打印 `started on 127.0.0.1:5061 (reused port)`，无法自愈。
3. **Node 24 `undici` 按 WHATWG 标准拦截 `5061`**：`5061`（SIPS）属于 WHATWG Fetch Standard §2.9（Port blocking）与 Chromium `kRestrictedPorts` 明确禁用的 **bad port**。所有 `lobsterai-server/*` 模型在 `dshProviderSync.ts` 中被路由到 `http://127.0.0.1:5061/v1/lobsterai-server`，DSH 进程内的 `@earendil-works/pi-ai` → OpenAI/Anthropic SDK 调用 Node.js 原生 `fetch`（`undici`）时，在发出任何网络包前就被拦截并抛出 `TypeError: fetch failed`（`cause: Error: bad port`），最终被 SDK 包装为 `Connection error.: bad port`。
4. **同源风险遍布全仓**：当前 `loopbackListen.ts` 仅校验 `1024 <= port <= 65535`，未排除受限端口；且 `DshHostManager.bridgeServer`、`dsh web`（`--port 0`）、HTML 预览服务和 OAuth 回调服务均裸调 `listen(0)`。实测 Node 24 `globalThis.WebSocket`（底层同为 `undici`）连接 `ws://127.0.0.1:5061/` 也会握手失败，Chromium WebView 加载受限端口也会报 `ERR_UNSAFE_PORT`。

#### 更深层的架构问题

本次故障只是表象，背后暴露的是 **OpenClaw 时代遗留的本地 TCP 代理与端口持久化包袱** 尚未在迁入 DSH（DeepSeek Harness）后完成清理：

- Electron 主进程与 DSH 之间同时维护着 **5 个本地 TCP Loopback 端口**（`OpenClawTokenProxy`、`CopilotLoopbackProxy`、`McpBridgeServer`、`DshHostManager.bridgeServer`、`dsh web`）；
- 存在明显的架构冗余与历史遗留：例如 `CopilotLoopbackProxy` 仅被同进程的 `modelAuthProxy.ts` 调用，形成荒诞的**同机双跳 TCP 代理**；主进程内的 `QuickAnswer` 和 `generateAgentDraft` 也绕本地 TCP 调回主进程自身；`loopback-state.json` 原本仅为命中 OpenClaw 的 `openclaw.json` startup-migration checkpoint 而存在，迁入 DSH 后已毫无必要；
- 相比之下，**DSH 自身**和 **OpenAI Codex** 对本地跨进程通信的处理更加克制：
  - DSH 的跨进程通道（`dsh-app-cast/src/host/companion.ts`）直接使用 **Windows Named Pipe（`\\.\pipe\...`）/ POSIX Unix Domain Socket（`*.sock`）**，宿主能力通过 Cordis 原生插件工具（`defineTool` / `HostToolProvider`）直接暴露；
  - Codex 的 `app-server` 优先采用 **stdio / Unix Domain Socket（`unix://`）**，不依赖随机 TCP 端口，不存在端口冲突、Windows 防火墙拦截 loopback、Hyper-V 保留段 `EACCES`、DNS Rebinding 或 WHATWG `bad port` 问题。

### 1.2 目标

1. **彻底消除内部跨进程通信对 TCP Loopback 端口的依赖**：在 Electron 主进程建立单一的本地 IPC 服务端 `LobsterHostIpcServer`（Windows Named Pipe / POSIX Unix Domain Socket），承接全部模型鉴权网关（`/llm/v1/*`）与 DSH 宿主回调（`/dsh-bridge/*`），使内部代理与桥接达到 **0 TCP 端口**。
2. **甩掉 OpenClaw 时代遗留包袱**：
   - 合并并删除 `CopilotLoopbackProxy`；
   - 下线 `OpenClawLoopbackState` 及落盘文件 `loopback-state.json`，改用每次启动内存生成的一次性随机密钥；
   - 主进程内消费者（`oneShotModelClient`：`QuickAnswer`、`generateAgentDraft`）改为进程内直调，不再自走本地回环；
   - 将剩余外部 stdio MCP 桥接（`LobsterBrowserMcp`、`computerUseMcpServer`）迁为 DSH 原生 `HostToolProvider`，最终下线 `McpBridgeServer`。
3. **面向浏览器的 HTTP 服务统一无状态安全端口守门**：对必须由 Chromium/系统浏览器访问的本地 HTTP 服务（`dsh web`、`HtmlPreviewServer`、各 OAuth 回调），统一采用无状态 `safeLoopbackListen` 屏蔽全部 WHATWG/Chromium 受限端口，并对 `dsh web` 启动端口增加合法性校验与重试。
4. **老用户零干预自动自愈**：已经持久化了 `5061` 等坏端口的存量用户在升级后自动恢复，无需手动删文件或重装；分阶段交付，每阶段可独立发布、独立验证与回滚。

### 1.3 非目标

- **不把账号 `refreshToken` / 登录态下沉到 DSH 子进程**：仍保持“Electron 主进程统一持有登录态凭证并通过 `electron.net.fetch` 出站”的安全边界与系统代理/企业证书能力，不为了去代理而削弱凭证隔离。
- **本期不强行改造上游 DSH 的 `dsh-host-webserver` 传输协议**：因为 `DshWorkbench` 通过 Electron `WebContentsView.loadURL()` 直接渲染 DSH 插件前端，需保留 HTTP origin；`dsh web` 本期通过安全端口校验兜底，其 UDS/自定义协议化列为远期演进方向。
- **不改动固定注册的 OAuth 回调端口**：例如 OpenAI Codex OAuth 要求字面量匹配 `http://localhost:1455/auth/callback`（`1455` 非受限端口），保持原样。

---

## 2. 现状分析

### 2.1 当前本地 TCP 服务与端口持久化清单

| 服务 | 代码位置 | 端口策略 | 调用方 | 问题与去留 |
|---|---|---|---|---|
| `OpenClawTokenProxy`（经 `modelAuthProxy.ts` 包装） | `src/main/libs/openclawTokenProxy.ts` | `listenOnLoopback` + `loopback-state.json` 持久化（`tokenProxy`） | DSH `model-bridge.mjs`（`lobsterai-server` / `github-copilot` / `openai-codex` / `xai-oauth`）；主进程 `oneShotModelClient.ts` | **本次命中 `5061`**；核心网关逻辑保留并重命名，传输层迁至 `LobsterHostIpcServer`（0 TCP 端口） |
| `CopilotLoopbackProxy` | `src/main/libs/copilotLoopbackProxy.ts` | `listenOnLoopback` + `loopback-state.json` 持久化（`compatProxy`） | 仅同进程 `modelAuthProxy.ts`（`resolveDefaultOAuthProviderUpstream`） | **纯 OpenClaw 遗留**；并入 `ModelGatewayService` 后**删除** |
| `McpBridgeServer` | `src/main/libs/mcpBridgeServer.ts` | `listenOnLoopback` + `loopback-state.json` 持久化（`mcpBridge`） | `LobsterBrowserMcp`、`computerUseMcpServer`（Office 已迁为 DSH 原生工具） | 过渡期先接入 `LobsterHostIpcServer`，剩余工具迁为 DSH 原生 `HostToolProvider` 后**删除** |
| `DshHostManager.bridgeServer` | `src/main/libs/dsh/dshHostManager.ts` (`ensureBridgeServer`) | 裸 `server.listen(0, '127.0.0.1')` | `dsh-bundles/lobsterai-host/plugins/shared-state.mjs`、`dsh-bundles/lobsterai-channels/plugins/channels-service.mjs` | 合并入 `LobsterHostIpcServer`（`/dsh-bridge/*`），**删除独立 TCP server** |
| `dsh web` | `src/main/libs/dsh/dshHostManager.ts` (`--port 0`) | DSH 进程内裸 `listen(0)` | 主进程 `DshTypertClient`（HTTP + `globalThis.WebSocket`）、`DshWorkbench`（`WebContentsView.loadURL`） | 保留 TCP（因 Chromium WebView），增加安全端口校验与重试 |
| `HtmlPreviewServer` | `src/main/libs/htmlPreviewServer.ts` | 裸 `server.listen(0, '127.0.0.1')` | Electron WebView 预览 HTML 产物 | 保留 TCP，统一改用 `safeLoopbackListen` |
| OAuth 动态回调服务 | `authLocalCallbackServer.ts`、`qichachaAuthWindow.ts`、`ipcHandlers/mcp/handlers.ts` | 裸 `server.listen(0, '127.0.0.1')` | 系统浏览器 / Electron `BrowserWindow` | 保留 TCP，统一改用 `safeLoopbackListen` |

### 2.2 OpenClaw 时代遗留包袱盘点

1. **`OpenClawLoopbackState`（`src/main/libs/openclawLoopbackState.ts`）**：
   - 引入于 commit `2d7750924`（`fix(openclaw): start the gateway once on app launch`），目的是让 `openclaw.json` 在重启前后内容一致，从而命中 OpenClaw 启动迁移 checkpoint。
   - 当前 DSH 通过运行时 RPC（`syncProviders` / `syncMcpServers`）与子进程环境变量动态获取端点，不再渲染 `openclaw.json`，端口持久化与落盘密钥文件已失去存在前提。
2. **`CopilotLoopbackProxy`（`src/main/libs/copilotLoopbackProxy.ts`）**：
   - 引入原因同上（避免 Copilot 30 分钟短期 token 刷新导致重写 `openclaw.json` 和重启网关）。
   - 当前 `OpenClawTokenProxy` 已经支持 `resolveOAuthProviderUpstream` 动态注入 token 与 headers，再多起一层本地 TCP 代理纯属冗余，且徒增一跳序列化、连接管理和端口暴露面。
3. **`claudeSettings.ts` 中的遗留回退判断**：
   - `src/main/libs/claudeSettings.ts:911` 仍用 `const shouldInjectServerToken = !getOpenClawTokenProxyPort()` 判断代理是否就绪；需要随网关抽象替换为语义明确的 `isModelGatewayReady()`，不再依赖端口号是否存在。
4. **`DshHostBundleEnvVar.ProxyUrl`（`LOBSTERAI_DSH_PROXY_URL`）**：
   - 定义在 `src/shared/dshEngine/hostConstants.ts:117` 并被 `shared-state.mjs` 读取，但主进程已改由 `syncProviders` 下发 `planProxyOrigin` / `baseURL`，该环境变量处于半废弃状态，可借本次重构清理统一。

### 2.3 现有调用方与隐含安全校验盘点

迁移到 IPC 传输时，以下几处显式假设“代理地址是 `http://127.0.0.1:<port>`”的代码必须同步演进，不能遗漏：

| 位置 | 当前校验/逻辑 | 改造要求 |
|---|---|---|
| `dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs:2333-2348`（`prepareLobsterRouteHeaders`） | 校验 `/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)`，防止 `x-lobsterai-*` 与 `traceparent` 泄漏到非本机代理地址 | 改为校验逻辑 IPC origin（`origin === LOBSTER_HOST_IPC_ORIGIN`，即 `http://lobsterai.ipc`）且已绑定 `ipcFetch`；过渡期兼容 `127.0.0.1:<port>` |
| `src/main/libs/dshObservationPlugin.ts:12-16`（`buildDshObservationPluginSource`） | 校验 `target.hostname === '127.0.0.1'` 且 `Boolean(target.port)` 才注入 `DSH_INSTANCE_HEADER` | 与 `dshUsageTelemetry.ts` 同步支持 `http://lobsterai.ipc` origin |
| `src/main/libs/openclawTokenProxy.ts:616-682` | 校验 `Host` 头为 loopback 主机名（防 DNS Rebinding）与 Bearer / API-Key token | IPC 通道下接受 `lobsterai.ipc`（以及过渡期 loopback host），并继续执行恒定时间对比（`timingSafeEqual`）的内存 secret 校验 |
| `src/main/libs/oneShotModelClient.ts:179-188` | 通过 `getProxyBaseUrl()` 拿 `http://127.0.0.1:<port>` 后发起本地 HTTP `fetch` | `QuickAnswer` 与 `generateAgentDraft` 均在主进程内，改为注入进程内 `dispatchGatewayRequest` 直调函数 |

### 2.4 与 DSH / Codex 架构的差异对比

| 维度 | DSH 自身做法 | OpenAI Codex 做法 | LobsterAI 现状 | LobsterAI 目标态 |
|---|---|---|---|---|
| 跨进程本地通道 | Named Pipe（Win）/ UDS（POSIX），如 `dsh-app-cast` | stdio / UDS（`unix://`），避免随机 TCP 端口 | 4 个主进程 TCP Loopback 端口 + 1 个 DSH Web 端口 | **1 个统一 Named Pipe / UDS 端点**承接全部主进程↔DSH 内部通信 |
| 模型凭证隔离与出站 | 进程内凭证存储直连上游 HTTPS | Rust `reqwest` 直连（不受 `undici badPorts` 影响） | 主进程 TCP 代理 + DSH `undici fetch`（易撞 `bad port`） | 主进程持有凭证 + `electron.net.fetch` 出站；DSH 经 **`pi-ai options.fetch` + IPC socket** 调用主进程网关 |
| 宿主工具扩展 | Cordis 原生插件 `defineTool` | 原生工具 / MCP over stdio | Office 已原生化，Browser/CUA 仍走 stdio MCP → `McpBridgeServer` TCP | 全部内置宿主能力统一为 DSH 原生 `HostToolProvider` 走 IPC 回调 |
| 端口持久化 | 无持久化，Web 模式默认 `3080` | 固定端口或动态分配，无坏端口持久化 | `loopback-state.json` 永久缓存首次随机端口 | **彻底废弃端口持久化**；仅浏览器/WebView 端口按需无状态分配并过滤 19 个受限端口 |

---

## 3. 方案设计

### 3.1 总体目标架构

```mermaid
flowchart LR
  subgraph Main["Electron 主进程"]
    direction TB
    MG["ModelGatewayService\n(Plan / Copilot / Codex / xAI)\nelectron.net.fetch 出站"]
    HB["HostBridgeService\n(Tools / Approval / Search / IM)"]
    IPC["LobsterHostIpcServer\nhttp.Server over Named Pipe / UDS\n(内存一次性 256-bit Secret)"]
    OneShot["oneShotModelClient\n(QuickAnswer / AgentDraft)"] -->|进程内直调| MG
    IPC -->|"/llm/v1/*"| MG
    IPC -->|"/dsh-bridge/*"| HB
  end

  subgraph DSH["DSH 子进程 (@lobsterai/dsh-bundle & channels)"]
    direction TB
    IpcFetch["ipcFetch (模块级单例)\nundici.Agent(connect: socketPath)"]
    MB["model-bridge.mjs\npi-ai options.fetch = ipcFetch\nbaseURL = http://lobsterai.ipc/llm/v1/..."]
    SS["shared-state.mjs / channels-service.mjs\ncallLobsterBridge = ipcFetch"]
    HT["host-tools.mjs\n原生 HostToolProvider\n(Memory/Schedule/Office/Browser/CUA)"]
    MB --> IpcFetch
    HT --> SS --> IpcFetch
  end

  IpcFetch -->|"HTTP/1.1 + SSE over IPC\n(0 TCP 端口, 无 bad port)"| IPC

  subgraph BrowserHTTP["仅面向浏览器的无状态 HTTP 服务"]
    direction TB
    SL["safeLoopbackListen\n(屏蔽 19 个受限端口, 无持久化)"]
    DshWeb["dsh web (DshWorkbench + Typert)"]
    Preview["HtmlPreviewServer"]
    OAuth["OAuth 动态回调"]
    SL --- DshWeb
    SL --- Preview
    SL --- OAuth
  end
```

改造前后主进程端口占用对比：

- **改造前**：5 个本地 TCP 端口（`5061` TokenProxy + `5062` CopilotProxy + `5063` McpBridge + `bridgeServer` + `dsh web`）+ 1 个落盘持久化文件 `loopback-state.json`；
- **改造后**：主进程内部代理/桥接 **0 个 TCP 端口**、**0 个落盘端口状态文件**；全应用仅剩面向 Chromium/浏览器的无状态安全端口。

---

### 3.2 统一宿主本地 IPC 服务：`LobsterHostIpcServer`

新建主进程基础设施模块 `src/main/libs/hostIpcServer.ts`，替代原先分散的 `OpenClawTokenProxy` 监听层、`DshHostManager.bridgeServer` 与（过渡期）`McpBridgeServer` 监听层。

#### 3.2.1 跨平台 Socket 寻址与生命周期

在 `src/shared/dshEngine/hostConstants.ts` 中新增共享常量：

```ts
export const LOBSTER_HOST_IPC_ORIGIN = 'http://lobsterai.ipc' as const;

export const DshHostIpcRoutePrefix = {
  Llm: '/llm',
  DshBridge: '/dsh-bridge',
  McpBridge: '/mcp-bridge', // Phase 3 全部迁为原生 HostToolProvider 后移除
} as const;
```

Socket 路径生成规则（与 DSH `companionSocketPath` 对齐，并处理 macOS 路径长度约束）：

- **Windows（`win32`）**：`\\.\pipe\lobsterai-host-${process.pid}-${randomHex}`
  - 无需在文件系统创建文件，不占 TCP 端口，**完全绕过 Windows 防火墙 loopback 规则和 Hyper-V 排除端口段**；
  - 默认继承当前登录用户会话安全描述符，跨用户不可访问。
- **macOS / Linux（POSIX）**：`${shortRuntimeDir}/lai-${process.pid}-${randomHex}.sock`
  - **严格控制路径总长 ≤ 96 字节**（macOS `sockaddr_un.sun_path` 硬上限 104 字节，绝不能直接拼在长路径 `~/Library/Application Support/LobsterAI/dsh-profile/...` 下）；
  - `shortRuntimeDir` 优先取 `os.tmpdir()` 下按 uid 隔离的子目录（例如 `path.join(os.tmpdir(), 'lai-' + uid)`，`mode: 0o700`），启动监听成功后立即对 socket 文件执行 `fs.chmodSync(socketPath, 0o600)`；
  - 启动时清理同目录下已失效的陈旧 `.sock`（检测对应 PID 已退出）；主进程 `stop()` / `before-quit` 时关闭 server 并 `fs.rmSync(socketPath, { force: true })`。

#### 3.2.2 认证与安全模型（废除落盘 `loopback-state.json`）

- 每次 `LobsterHostIpcServer.start()` 在内存中生成独立随机密钥：
  - `ipcSecret = crypto.randomBytes(32).toString('hex')`（256-bit，绝不写入任何磁盘文件）；
- 通过 `buildIsolatedDshChildEnv` 将两项信息注入本次启动的 DSH 子进程环境变量：
  - `LOBSTERAI_HOST_IPC_SOCKET`：Socket / Named Pipe 路径；
  - `LOBSTERAI_HOST_IPC_SECRET`：本次进程生命周期内的内存密钥（同时可按路由划分或与 `modelAuthProxySecret` 统一）。
- 服务端对所有入站请求强制校验：
  1. `Host` 头仅允许 `lobsterai.ipc`（防意外代理/重绑定）；
  2. `Authorization: Bearer <secret>`（或 `/llm/*` 允许 `x-api-key` / `x-goog-api-key` / `api-key`，适配 OpenAI / Anthropic / Google SDK 的默认鉴权头）必须通过 `crypto.timingSafeEqual` 校验；
  3. 仅挂接注册路由前缀，未匹配路由统一返回 `404`。

#### 3.2.3 统一路由分发

`LobsterHostIpcServer` 内部复用标准 Node.js `http.createServer`，挂载可插拔的路由处理器：

- **`/llm/v1/:provider/*`（及 `/llm/v1/messages`、`/llm/v1beta/*` 等）**：交给 `ModelGatewayService`（由 `openclawTokenProxy.ts` 重构演进而来）：
  - `lobsterai-server`：注入账号 accessToken、账号上下文头、W3C `traceparent`、客户端能力头；401 时单飞刷新 token 并重试；SSE 流式扫描配额错误与 `serverTraceId`；通过 `electron.net.fetch` 出站；
  - `github-copilot` / `lobsterai-copilot`：直接内联原 `copilotLoopbackProxy.ts` 的短期 Copilot token 获取/401 刷新重试与 IDE 请求头注入，**直接 `electron.net.fetch` 出站到 GitHub Copilot 上游，消灭双跳转发**；
  - `openai-codex`：读取 Codex OAuth token + `chatgpt-account-id`，`electron.net.fetch` 出站；
  - `xai-oauth`：读取 xAI OAuth token，`electron.net.fetch` 出站。
- **`/dsh-bridge/*`**：交给 `DshHostManager` 注册的宿主回调路由（`tools/execute`、`tools/pre-execute`、`web-search`、`subagent-binding`、`delivery-witness`、`channel-event` 等），保持请求/响应 JSON 契约与 `AbortSignal` 取消语义完全不变。
- **`/mcp-bridge/*`（过渡期，Phase 3 下线）**：在 `LobsterBrowserMcp` / `computerUseMcpServer` 迁完原生工具之前，复用同一 IPC 服务端，立即释放 TCP `5063`。

---

### 3.3 DSH 侧 IPC 客户端接入

#### 3.3.1 统一 IPC `fetch` 工厂（`dsh-bundles/lobsterai-host/plugins/host-ipc-client.mjs`）

在 `@lobsterai/dsh-bundle` 中新增轻量公共模块（同时供 `@lobsterai/dsh-channels` 复用）：

- 使用 DSH 运行时已内置的 `undici`（`import { Agent, fetch as undiciFetch } from 'undici'`）：
  ```js
  const agent = new Agent({
    connect: { socketPath },
    // 禁用长流式 LLM 请求的默认 5 分钟 headersTimeout/bodyTimeout 误杀，与模型流空闲超时对齐
    headersTimeout: 0,
    bodyTimeout: 0,
  });

  export function createHostIpcFetch(socketPath) {
    // 返回稳定引用，确保 pi-ai 内部按 fetch 引用缓存 SDK client 时命中缓存
    const ipcFetch = (input, init) => undiciFetch(input, { ...init, dispatcher: agent });
    return { fetch: ipcFetch, close: () => agent.close() };
  }
  ```
- **为什么用 `undici.Agent({ connect: { socketPath } })` + 虚拟域名 `http://lobsterai.ipc`**：
  1. **100% 标准 WHATWG `Response`**：完整兼容 `openai`、`@anthropic-ai/sdk`、`@google/genai` 对 `Request` / `Headers` / `ReadableStream` / `AbortSignal` / SSE 流式读取的全部期望；
  2. **彻底免疫 `bad port`**：URL 为 `http://lobsterai.ipc/llm/v1/lobsterai-server`，端口为默认 `80`，永远不命中 WHATWG `badPorts`；
  3. **彻底免疫全局代理劫持**：因为显式传入了专属 `dispatcher: agent`，即便用户配置了 `HTTP_PROXY` / `HTTPS_PROXY` 或 DSH 挂载了 `@deepseek-ai/dsh-http-proxy` 全局 dispatcher，IPC 请求也绝不会被错误路由到外部代理；
  4. **单连接池复用**：在 `getHostState(ctx)` 维度缓存单一 `ipcFetch` 实例并在 Cordis `ctx.effect` 清理阶段调用 `agent.close()`，避免破坏 `pi-ai` 中 `anthropic-messages.js` 与 `google-generative-ai.js` 按 `fetch` 引用缓存客户端的逻辑。

> **备选兜底验证项**：若在 Windows 特定环境下 `undici` 对 Named Pipe 存在任何边界问题，可无缝降级为 ~50 行的纯 `node:http.request({ socketPath })` → `new Response(Readable.toWeb(res), ...)` 封装（同样零外部依赖、免疫 `badPorts` 与代理）。Phase 2 落地前将在 Windows CI 上先行跑通 `undici.Agent` Named Pipe 流式 SSE + 中断单测，验证通过即作为首选实现。

#### 3.3.2 `model-bridge.mjs` 与 `pi-ai` 集成

经源码核实，`vendor/dsh-runtime/current/node_modules/@earendil-works/pi-ai/dist/api/` 全部 5 个协议实现均原生支持 `options.fetch`：

- `openai-completions.js` → `new OpenAI({ ..., fetch: options?.fetch })`
- `openai-responses.js` → `new OpenAI({ ..., fetch: options?.fetch })`
- `openai-codex-responses.js` → `(options?.fetch ?? globalThis.fetch)(...)`
- `anthropic-messages.js` → `new Anthropic({ ..., fetch: options?.fetch })`
- `google-generative-ai.js` → `new GoogleGenAI({ ..., httpOptions: { fetch: options?.fetch ?? globalThis.fetch } })`

因此集成改动极小且不碰上游 DSH：

1. `dshProviderSync.ts` 在同步走主进程网关的 provider（`lobsterai-server` / `github-copilot` / `openai-codex` / `xai-oauth`）时：
   - `proxyUrl` 从 `http://127.0.0.1:<port>` 改为 `${LOBSTER_HOST_IPC_ORIGIN}/llm`（OpenAI 类 provider `baseURL` 为 `http://lobsterai.ipc/llm/v1/<segment>`；Anthropic 格式模型 `baseURL` 为 `http://lobsterai.ipc/llm`，SDK 自动拼接 `/v1/messages`）；
   - `providerSpec` 标记 `usesHostIpc: true`（替代或演进 `planProxyOrigin`）。
2. `model-bridge.mjs` 在 `invokeStream` 中：
   - 当 `spec.usesHostIpc === true` 时，向 `observedOptions` 注入 `fetch: state.hostIpc.fetch`；
   - 其他直连 provider（自备 DeepSeek / OpenAI / LM Studio 等）**不注入** `ipcFetch`，继续走默认 `globalThis.fetch` 和用户的系统代理策略。
3. 同步更新两处安全守门逻辑：
   - `model-bridge-helpers.mjs` 的 `prepareLobsterRouteHeaders`：验证 `origin === LOBSTER_HOST_IPC_ORIGIN`、路径前缀 `/llm/v1...` 且仅在 IPC 路由上注入 `x-lobsterai-*` / `traceparent`；
   - `src/main/libs/dshObservationPlugin.ts`：允许匹配 `http://lobsterai.ipc/llm/v1` 以继续上报 `DSH_INSTANCE_HEADER`。

#### 3.3.3 `shared-state.mjs` 与 `channels-service.mjs` 桥接切换

- `callLobsterBridge(state, pathname, payload, signal)` 优先读取 `state.hostIpc`（来自 `LOBSTERAI_HOST_IPC_SOCKET`），通过 `ipcFetch(`${LOBSTER_HOST_IPC_ORIGIN}${normalizedPath}`, ...)` 发送 POST 请求；
- `@lobsterai/dsh-channels` 的 `channels-service.mjs` 同样改用 `LOBSTERAI_HOST_IPC_SOCKET` 投递 `/dsh-bridge/channel-event`；
- 在无 IPC 环境变量的独立运行场景（如 `npm run dsh:upgrade-check`、CLI 模式），依然保持 `{ available: false }` 的优雅降级行为。

---

### 3.4 消除 OpenClaw 遗留模块与自调用

1. **删除 `CopilotLoopbackProxy`**：
   - 将 `copilotLoopbackProxy.ts` 中的 `COPILOT_IDE_HEADERS`、`buildCopilotChatCompletionsUrl`、短期 token 获取与 401/403 刷新重试逻辑，封装为纯函数/处理器并入 `ModelGatewayService` 的 `github-copilot` 分支；
   - 从 `main.ts` 移除 `startCopilotLoopbackProxy` / `stopCopilotLoopbackProxy` 启动与退出钩子；删除 `copilotLoopbackProxy.ts` 及相关死配置。
2. **主进程内消费者改为进程内直调（消除自回环）**：
   - 将 `ModelGatewayService` 核心请求转发能力抽象为独立的进程内方法 `executeGatewayRequest(request, signal)`（直接返回 WHATWG `Response`）；
   - `src/main/libs/oneShotModelClient.ts`（同时服务 `CompanionQuickAnswerService` 和 `agentDraftGenerator.ts`）改为直接调用进程内 `executeGatewayRequest`，不再依赖 `getProxyBaseUrl()` 和 `proxyToken`。
3. **淘汰 `OpenClawLoopbackState` 与 `loopback-state.json`**：
   - Phase 1 先禁止持久化与复用端口（仅保留过渡期内存密钥，或停止写回 `ports`）；
   - Phase 3 在 `McpBridgeServer` 下线后彻底删除 `src/main/libs/openclawLoopbackState.ts`；升级迁移时不再读取 `userData/dsh-profile/loopback-state.json`（可选清理旧文件）。
4. **收口并最终下线 `McpBridgeServer`**：
   - 沿用 Office 编辑器（`createDshOfficeToolProvider`）已验证的模式，在 Phase 3 将 `LobsterBrowserMcp`（含 `AgentBrowserMcpServerName`）与 `computerUseMcpServer` 迁移为 DSH 原生 `HostToolProvider`，经 `/dsh-bridge/tools/execute` 直接调用主进程 `AgentBrowserHost` / `ComputerUse` 服务；
   - 同步迁移 `AskUser`、`media`、`decision` 等仍在 `McpBridgeServer` 暴露但已有主进程服务的回调入口后，删除 `mcpBridgeServer.ts` 及两个常驻 stdio MCP 包装进程。

---

### 3.5 面向浏览器的无状态安全回环守门（`SafeLoopbackListen`）

对于因为浏览器/WebView 限制**必须保留本地 HTTP TCP 监听**的服务，统一收敛到升级后的 `src/main/libs/loopbackListen.ts`（彻底去掉 `preferredPort` 持久化导向，定位为纯无状态安全回环绑定工具）：

#### 3.5.1 受限端口黑名单

内置 WHATWG Fetch Standard §2.9 Port blocking / Chromium `net/base/port_util.cc` 中全部 `>= 1024` 的 **19 个受限端口**（`< 1024` 已被 `MIN_LOOPBACK_PORT = 1024` 全部排除）：

```ts
export const RESTRICTED_HTTP_PORTS: ReadonlySet<number> = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190,
  5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697,
  10080,
]);

const SAFE_EPHEMERAL_MIN_PORT = 10_081; // 高于最大受限端口 10080，区间内 0 个受限端口
const MAX_PORT = 65_535;
```

`isUsableLoopbackPort(port)` 必须同时满足：
`typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535 && !RESTRICTED_HTTP_PORTS.has(port)`。

#### 3.5.2 安全分配策略（防低端口段连续撞墙）

1. 若未指定 `preferredPort`（默认无状态路径）或 `preferredPort` 未通过 `isUsableLoopbackPort`：
   - 首次调用 `listenOnce(server, host, 0)`，保持正常操作系统上的零额外开销；
   - 若 OS 返回的端口满足 `isUsableLoopbackPort(port)`，直接返回；
   - 若 OS 返回了受限端口（例如在动态端口范围从 `1025` 起的 Windows 机器上抽中 `5060`/`5061`/`6665`）：
     1. 关闭当前 `server` 监听（打印一条 `warn` 日志记录被跳过的受限端口）；
     2. **不盲目循环 `listen(0)`**（避免顺序分配器在 `6665..6669` 连续撞墙或内核复发刚释放的同一端口），而是从 **`10081..65535`** 安全高位区间使用 `crypto.randomInt(SAFE_EPHEMERAL_MIN_PORT, MAX_PORT + 1)` 随机试探绑定；
     3. 遇 `EADDRINUSE` / `EACCES` / `EADDRNOTAVAIL` 换一个随机端口继续，最多重试 32 次，超限抛出明确错误。
2. 全仓面向浏览器的本地监听全部统一接入 `listenOnLoopback`：
   - `src/main/libs/htmlPreviewServer.ts`
   - `src/main/libs/authLocalCallbackServer.ts`
   - `src/main/mcp/qichachaAuthWindow.ts`
   - `src/main/ipcHandlers/mcp/handlers.ts`

#### 3.5.3 `dsh web` 启动端口校验与兜底

- 在 `src/main/libs/dsh/dshHostManager.ts` 的 `start()` 流程中，拿到 DSH stdout 打印的 `launchUrl` 后，立即解析端口并检查 `isUsableLoopbackPort(port)`；
- 若极小概率命中受限端口（约 `19 / 64511 ≈ 0.03%`）：
  1. 记 `warn` 日志并终止本次子进程；
  2. 通过临时探测得到一个 `10081..65535` 安全区间内的空闲端口，以 `--port <safePort>` 重试启动（最多重试 3 次，若端口恰被抢占则换新安全端口重试）。
- **远期演进**：若上游 DSH 后续支持 `dsh-host-webserver` 监听 Named Pipe / UDS（或 `dsh-client-connection` 支持 Electron IPC）且 `DshWorkbench` 改走 Electron `protocol.handle` 转发，则可连同 `dsh web` 和 `windowsLoopbackFirewall.ts` 一并完成 0 TCP 端口化。

---

### 3.6 安全边界与兼容性保障

1. **凭证安全不退化**：账号 `accessToken` / `refreshToken`、Copilot/Codex/xAI OAuth 凭据始终留在 Electron 主进程内存/加密存储内，DSH 子进程仅持有本次启动有效的一次性 `LOBSTERAI_HOST_IPC_SECRET`。
2. **老用户自动自愈**：
   - Phase 1 上线后，`isUsableLoopbackPort(5061)` 返回 `false`，`OpenClawLoopbackState.sanitizePorts()` 在读取旧 `loopback-state.json` 时自动丢弃 `5061`；同时停止写回旧端口；
   - Phase 2 上线后，LLM 与 DSH 回调彻底切走 Named Pipe / UDS，完全脱离 TCP 端口。
3. **测试与独立模式兼容**：
   - `dsh:upgrade-check`、CLI 独立启动、未启动主进程 IPC 服务的单测，保持与当前一致的降级策略；
   - `LobsterHostIpcServer` 对外暴露清晰接口，单元测试可直接起真实临时 UDS/Named Pipe 跑完整流式回归。

---

## 4. 分阶段实施步骤

### Phase 1：立刻止血 + 清理纯 OpenClaw 端口包袱（可优先独立发版）

1. **升级 `src/main/libs/loopbackListen.ts`**：
   - 加入 `RESTRICTED_HTTP_PORTS`（19 个受限端口），更新 `isUsableLoopbackPort()`；
   - 在 `listenOnLoopback()` 的 `port = 0` 分支加入“命中受限端口 → 回退 `10081..65535` 随机试探”逻辑；
   - 补齐 `loopbackListen.test.ts` 与 `openclawLoopbackState.test.ts` 单测（含老配置 `5061` 清洗用例）。
2. **全仓裸 `listen(0)` 收敛与 `dsh web` 兜底**：
   - `dshHostManager.ts` (`ensureBridgeServer`)、`htmlPreviewServer.ts`、`authLocalCallbackServer.ts`、`qichachaAuthWindow.ts`、`ipcHandlers/mcp/handlers.ts` 全部改用 `listenOnLoopback`；
   - `dshHostManager.ts` 在解析 `launchUrl` 后校验 `isUsableLoopbackPort(port)`，命中受限端口时用安全端口重试启动。
3. **砍掉 `CopilotLoopbackProxy` 与端口持久化**：
   - 将 Copilot token 注入与 401/403 刷新重试直接内联进 `modelAuthProxy.ts` / `openclawTokenProxy.ts`，移除 `copilotLoopbackProxy.ts` 及 `main.ts` 启停钩子；
   - `OpenClawLoopbackState` 不再持久化/复用端口（或仅在 Phase 1~2 过渡期间保持内存态 secrets，彻底停止向 `loopback-state.json` 写 `ports`）。

### Phase 2：核心架构对齐（统一 `LobsterHostIpcServer` over Named Pipe / UDS）

1. **实现 `LobsterHostIpcServer`**：
   - 新建 `src/main/libs/hostIpcServer.ts`（跨平台 Named Pipe / 短路径 UDS 创建、权限收口、陈旧 socket 清理、一次性内存 secret 校验、路由注册与优雅关闭）；
   - 将 `openclawTokenProxy.ts` 重构拆分为纯请求处理核心 `ModelGatewayService`（同时提供 HTTP 路由处理器与进程内 `executeGatewayRequest` 直调接口）；
   - 在 `main.ts` 统一启动单一 `LobsterHostIpcServer`，挂载 `/llm/*` 与 `/dsh-bridge/*`（移除 `DshHostManager` 内部独立的 `bridgeServer`）。
2. **DSH Bundle 切换至 IPC 传输**：
   - 新增 `dsh-bundles/lobsterai-host/plugins/host-ipc-client.mjs`（基于 `undici.Agent({ connect: { socketPath } })` 的稳定 `ipcFetch` 工厂与销毁钩子）；
   - `dshHostManager.ts` 通过 `LOBSTERAI_HOST_IPC_SOCKET` / `LOBSTERAI_HOST_IPC_SECRET` 注入子进程环境；
   - `dshProviderSync.ts` 与 `model-bridge.mjs` 将走主进程网关的 provider 切到 `http://lobsterai.ipc/llm/v1/<segment>` + `options.fetch = ipcFetch`；
   - `shared-state.mjs` 与 `dsh-bundles/lobsterai-channels/plugins/channels-service.mjs` 切到 IPC；
   - 更新 `model-bridge-helpers.mjs`（`prepareLobsterRouteHeaders`）与 `dshObservationPlugin.ts` 校验规则。
3. **消除主进程自回环**：
   - 改造 `oneShotModelClient.ts`，让 `CompanionQuickAnswerService` 和 `agentDraftGenerator.ts` 改为进程内直调 `ModelGatewayService`；
   - 清理 `claudeSettings.ts` 对 `getOpenClawTokenProxyPort()` 的依赖与废弃的 `LOBSTERAI_DSH_PROXY_URL`。

### Phase 3：彻底完成去 OpenClaw 化（下线 `McpBridgeServer` 与 `openclawLoopbackState`）

1. 将 `LobsterBrowserMcp` 与 `computerUseMcpServer` 参照 `createDshOfficeToolProvider` 模式迁移为 DSH 原生 `HostToolProvider`（通过 `/dsh-bridge/tools/execute` 走 `LobsterHostIpcServer`）；
2. 将 `AskUser` / `media` / `decision` 回调统一归口到主进程内部服务或 `/dsh-bridge/*`；
3. 删除 `src/main/libs/mcpBridgeServer.ts`、`src/main/libs/openclawLoopbackState.ts` 以及剩余的 `OpenClaw*Proxy` 遗留命名与死代码，升级时忽略/清理旧 `loopback-state.json`。

---

## 5. 边界情况与风险控制

| 场景 | 潜在风险 | 处理方式 |
|---|---|---|
| macOS / Linux Unix Socket 路径超长 | `sockaddr_un.sun_path` 限制 104 字节，放 `userData` 下易报 `EINVAL` | 统一放 `os.tmpdir()/lai-<uid>/` 短路径（总长 < 64 字节），目录 `0o700`、socket `0o600` |
| 主进程异常崩溃残留 `.sock` 文件 | 同名路径冲突导致下次 `listen` 报 `EADDRINUSE` | 文件名包含 `process.pid + randomHex` 确保唯一；启动时扫描并清理同目录下 PID 已不存在的陈旧 `.sock` |
| Windows Named Pipe 多并发与权限 | 多会话并发流式请求或跨会话访问风险 | Node/libuv 原生支持单 Named Pipe 多并发连接；名称带 `pid + randomHex` 且强制叠加 256-bit 内存 Bearer secret 双重校验 |
| `undici` 默认 headers/body 超时误断长推理 SSE | 推理模型首 token 思考时间超过 5 分钟可能触发 `UND_ERR_HEADERS_TIMEOUT` / `UND_ERR_BODY_TIMEOUT` | IPC 专属 `undici.Agent` 显式配置 `headersTimeout: 0`、`bodyTimeout: 0`，超时控制统一交由 DSH 自身 `idleWatchdog` 与 `AbortSignal` |
| `pi-ai` 按 `fetch` 引用缓存 SDK Client | 若每次调用新建闭包，会导致 `Anthropic`/`GoogleGenAI` client 缓存失效并泄漏连接 | 在 `getHostState(ctx)` 生命周期内缓存单一 `ipcFetch` 函数引用，Cordis dispose 时统一 `agent.close()` |
| 全局 `HTTP_PROXY` / `dsh-http-proxy` 劫持 IPC 请求 | `http://lobsterai.ipc/...` 若走全局 dispatcher 会被发往外部代理 | `ipcFetch` 显式传入本地 `dispatcher: ipcAgent`，绕过全局 dispatcher 与环境变量代理 |
| Windows Hyper-V 端口保留段导致 `EACCES` | `safeLoopbackListen` 在 `10081..65535` 随机选端口时可能撞上保留段 | 捕获 `EADDRINUSE` / `EACCES` / `EADDRNOTAVAIL` 自动换随机端口，最多重试 32 次 |
| 独立模式 / `dsh:upgrade-check` 无宿主 IPC | 未注入 `LOBSTERAI_HOST_IPC_SOCKET` 时启动报错 | `shared-state.mjs` 在未配置 socket 时返回 `{ available: false }`，`model-bridge.mjs` 仅对 `usesHostIpc` 路由要求 IPC |
| 存量用户磁盘留有 `loopback-state.json`（含 `5061`） | 升级后读取旧文件再次复用坏端口 | Phase 1 起 `isUsableLoopbackPort` 拒绝受限端口且停止持久化端口；Phase 2 起主链路彻底不读该文件 |
| 外部测试/脚本仍用历史文件名或 IPC 导出名 | 改动面过大引发构建或测试断裂 | Phase 1~2 保留门面导出（如 `modelAuthProxy.ts`）平滑过渡，Phase 3 再集中清理历史别名 |

---

## 6. 涉及文件

### Phase 1（止血 + 去 Copilot 双跳 + 停止端口持久化）

- **修改**：
  - `src/main/libs/loopbackListen.ts`（新增 `RESTRICTED_HTTP_PORTS`、受限端口检测与 `10081..65535` 安全回退）
  - `src/main/libs/loopbackListen.test.ts`
  - `src/main/libs/openclawLoopbackState.ts` & `src/main/libs/openclawLoopbackState.test.ts`（清洗受限端口、停止持久化端口）
  - `src/main/libs/openclawTokenProxy.ts` & `src/main/libs/modelAuthProxy.ts`（内联 Copilot 短期 token 刷新与 IDE 头注入）
  - `src/main/libs/dsh/dshHostManager.ts` & `src/main/libs/dsh/dshHostManager.test.ts`（`ensureBridgeServer` 接入 `listenOnLoopback`；`dsh web` 启动端口校验与重试）
  - `src/main/libs/htmlPreviewServer.ts`
  - `src/main/libs/authLocalCallbackServer.ts`
  - `src/main/mcp/qichachaAuthWindow.ts`
  - `src/main/ipcHandlers/mcp/handlers.ts`
  - `src/main/main.ts`（移除 `CopilotLoopbackProxy` 启动/退出与端口记忆）
- **删除**：
  - `src/main/libs/copilotLoopbackProxy.ts`
  - `src/main/libs/copilotLoopbackProxy.test.ts`（对应测试用例迁入 `modelAuthProxy.test.ts` / `openclawTokenProxy.test.ts`）

### Phase 2（统一 `LobsterHostIpcServer` Named Pipe / UDS）

- **新增**：
  - `src/main/libs/hostIpcServer.ts` & `src/main/libs/hostIpcServer.test.ts`
  - `src/main/libs/modelGatewayService.ts`（由 `openclawTokenProxy.ts` 抽离核心转发与进程内直调接口）
  - `dsh-bundles/lobsterai-host/plugins/host-ipc-client.mjs`
- **修改**：
  - `src/shared/dshEngine/hostConstants.ts`（新增 `LOBSTER_HOST_IPC_ORIGIN`、`DshHostIpcRoutePrefix`、`DshHostBundleEnvVar.HostIpcSocket` / `HostIpcSecret`）
  - `src/main/main.ts`（启动单一 `LobsterHostIpcServer`，接入 `oneShotModelClient` 进程内直调）
  - `src/main/libs/dsh/dshHostManager.ts` & `src/main/libs/dsh/dshBootstrap.ts` & `src/main/libs/dsh/dshProviderSync.ts`
  - `src/main/libs/oneShotModelClient.ts`、`src/main/desktopCompanion/quickAnswerService.ts`、`src/main/libs/agentDraftGenerator.ts`
  - `src/main/libs/claudeSettings.ts`
  - `src/main/libs/dshObservationPlugin.ts` & `src/main/libs/dshUsageTelemetry.ts`
  - `dsh-bundles/lobsterai-host/plugins/shared-state.mjs`
  - `dsh-bundles/lobsterai-host/plugins/model-bridge.mjs` & `dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs`
  - `dsh-bundles/lobsterai-channels/plugins/channels-service.mjs`

### Phase 3（下线 `McpBridgeServer` 与 `openclawLoopbackState`）

- **新增/迁移**：
  - DSH 原生 `HostToolProvider`（覆盖 Browser 与 Computer Use 工具，复用 `dshHostBridgeWiring.ts`）
- **删除**：
  - `src/main/libs/mcpBridgeServer.ts` & `src/main/libs/mcpBridgeServer.test.ts`
  - `src/main/libs/openclawLoopbackState.ts` & `src/main/libs/openclawLoopbackState.test.ts`
  - `src/main/libs/openclawTokenProxy.ts`（完全由 `modelGatewayService.ts` 取代）
  - `src/main/libs/lobsterBrowserMcpServer.ts` / `src/main/computerUse/computerUseMcpServer.ts`（完成原生迁移后按依赖核查清理）

---

## 7. 验证计划

### 7.1 单元测试（Vitest）

- `loopbackListen.test.ts`：
  - 验证全部 19 个 `>= 1024` 的受限端口均被 `isUsableLoopbackPort()` 拒绝；
  - 模拟 `listen(0)` 返回 `5061` / `6665` / `10080`，验证自动跳过并在 `10081..65535` 成功绑定；
  - 模拟 `EADDRINUSE` / `EACCES` 碰撞后正确重试。
- `openclawLoopbackState.test.ts`（Phase 1）：
  - 预置含 `{"ports":{"tokenProxy":5061,"compatProxy":5062,"mcpBridge":5063}}` 的旧 `loopback-state.json`，验证加载时自动丢弃 `5061`（并验证不再持久化端口）。
- `hostIpcServer.test.ts`（Phase 2）：
  - 在当前平台真实创建 UDS / Named Pipe，验证 HTTP JSON、长连接 SSE 流式响应、客户端 `AbortSignal` 中断取消、错误 secret 拒接（401）、非法 `Host` 头拒接（403）、重复启动与退出后 socket 清理；
  - 验证在设置 `HTTP_PROXY=http://127.0.0.1:9` 坏代理环境变量时，`ipcFetch` 仍能正常直通 `LobsterHostIpcServer`。
- `dshProviderSync.test.ts` / `modelAuthProxy.test.ts` / `oneShotModelClient.test.ts` / `dshHostManager.test.ts`：
  - 覆盖 Copilot 单跳直连与 401 刷新重试、`prepareLobsterRouteHeaders` 对 `http://lobsterai.ipc` 的安全拦截、`dsh web` 返回 `5061` 时的自动重试启动。

### 7.2 集成与合规校验

- `npm run compile:electron`、`npx tsc`、受影响文件 CI ESLint 零告警检查；
- `npm run dsh:upgrade-check`、`npm run dsh:runtime:verify`、`npm run dsh:e2e`（确保 `dsh-bundles` 变更符合 DSH 升级门禁与隐私禁用守卫）。

### 7.3 端到端与真机回归（重点覆盖 Windows）

1. **故障场景自愈验收（Windows）**：
   - 在 `%APPDATA%\LobsterAI\dsh-profile\loopback-state.json` 写入 `"tokenProxy": 5061`；
   - 启动新版客户端，验证 `lobsterai-server/*`（OpenAI 格式与 Anthropic 格式模型）、`github-copilot`、`openai-codex`、`xai-oauth` 均一次对话成功，无 `bad port` 报错。
2. **端口归零验收（Phase 2 完成后）**：
   - Windows `netstat -ano` / macOS `lsof -iTCP -sTCP:LISTEN` 检查 Electron 主进程：确认不再监听 `OpenClawTokenProxy`、`CopilotProxy`、`DshHostManager.bridgeServer` 任何 TCP 端口；
   - 在 Windows 开启严格出站/入站 loopback 规则场景下，验证 LLM 请求与 DSH 宿主工具（Memory / Schedule / Office / Web Search / Approval / IM 频道回调）全部正常工作；
   - 验证桌面助手 `QuickAnswer` 与智能体草稿生成 `generateAgentDraft` 正常响应且不经过本地 TCP。
3. **长流式与取消验收**：
   - 触发超过 6 分钟思考或工具循环的长会话，验证 IPC SSE 流不误超时；
   - 中途点击停止生成，验证主进程上游 `electron.net.fetch` 同步收到 `AbortSignal` 并释放连接。
