# 会话顶栏插件扩展与视图入口重构设计文档

> **2026-12-30 更新**　内置视图范围以[桌面原生会话设计第 4.4 节](../dsh-workbench/2026-12-30-native-chat-and-cast.md#44-会话轨迹和上下文)为准。默认保留对话、轨迹，取消独立统计页。上下文与编队由 `dsh-context` 按需注册。

2026-12-15 · 设计提案 · 基线 `release/2026.12.14` / `ab06ce642` · 固定 DSH `0.3.0-rc.2`

> **2026-12-15 交互修订**：为避免对话页顶栏入口过多、与「插件」重复，顶栏下拉菜单收窄为**仅保留「会话视图」切换与图钉固定**（尾部触发器改为纯向下箭头 `▾`，仅在存在溢出视图时显示）；「插件面板与工具」「在 DSH 完整视图中打开」及「会话扩展视图」设置统一收口在「设置 → 插件」（及右上角 `···` 菜单），不再在对话顶栏下拉中重复展示，并移除配置弹窗中的「始终显示 DSH 完整工作台入口」开关。

## 1. 概述

### 1.1 问题/背景

当前 Cowork 会话详情页顶部右上角（紧邻会话上下文按钮与产物面板开关左侧）存在一组视觉与交互均较为割裂的 DSH 入口控件（见 [CoworkSessionDetail.tsx](../../../src/renderer/components/cowork/CoworkSessionDetail.tsx#L7484-L7515)）：

1. **拼图按钮**（[DshWorkbenchButton.tsx](../../../src/renderer/components/dsh/DshWorkbenchButton.tsx#L220-L233)）：只要当前会话存在已持久化的 DSH 会话 ID（`extractDshSessionId`）且未处于远程托管、图片导出、历史恢复或待审批状态，即**无条件常驻显示**（不检查是否安装了任何第三方插件，也不受开关控制）。点击后以全屏覆层挂载 `WebContentsView`，打开完整 DSH 界面。
2. **「对话 | 轨迹 | 统计」三段式切换条**（[sessionObservability.ts](../../../src/renderer/components/cowork/sessionObservability.ts#L5-L15)、[DshSessionObservabilityView.tsx](../../../src/renderer/components/cowork/DshSessionObservabilityView.tsx)）：受「设置 → 通用 → 开发者模式」（`developerModeEnabled`）门控，点击后在对话消息区原地挂载 `<webview>` 展示裁剪后的 DSH 视图。

结合用户反馈与源码排查，现有实现存在四类核心问题：

- **设置归口错位**：在 LobsterAI 现有信息架构中，DSH 底层与插件生态的高级开关已收口在「设置 → 插件 → 右上角 `···` 菜单」（如「高级运行模式」，见 [DshPluginEcosystemView.tsx](../../../src/renderer/components/dsh/DshPluginEcosystemView.tsx#L560-L643) 与 [DshAdvancedRuntimeModeModal.tsx](../../../src/renderer/components/dsh/DshAdvancedRuntimeModeModal.tsx)）。而「轨迹」（来自 `@deepseek-ai/dsh-client-ui-trajectory`）和「统计」（来自 [cordis.patch.yml](../../../dsh-bundles/lobsterai-host/cordis.patch.yml#L258-L259) 挂载的 `@deepseek-ai/dsh-experimental-client-ui-stats`）本质上也是 DSH 会话视图扩展，将其放在「设置 → 通用 → 开发者模式」（[GeneralSettingsSection.tsx](../../../src/renderer/components/settings/GeneralSettingsSection.tsx#L99-L106)）既污染面向普通用户的通用设置，又与插件管理割裂。
- **未装插件仍有入口噪音**：普通用户既未开启观测视图、也未安装任何会话级第三方插件时，顶栏依然常驻拼图按钮；开启「开发者模式」后，拼图按钮与三段式 Tab 并排出现，形成 4 个风格与显隐规则不统一的按钮。
- **扩展视图与插件能力硬编码**：
  - [embed-shell/client.js](../../../dsh-bundles/lobsterai-host/plugins/embed-shell/client.js#L15) 写死了 `ALLOWED_SESSION_VIEWS = new Set(['trajectory', 'stats'])`，任何第三方插件注册到 `conversation.view` 的视图（如 `dsh-context` 的 `context` / `fleet`）都会被过滤为空字符串；且超时判定（第 486 行）对 `session-view` 直接标记 `ready = 'true'`，无法识别视图缺失。
  - [sessionObservability.ts](../../../src/renderer/components/cowork/sessionObservability.ts#L5-L15) 与 `CoworkSessionDetail.tsx` 写死了 `Chat | Trajectory | Stats` 三项枚举。
  - [pluginClassification.ts](../../../src/main/ipcHandlers/dshHost/pluginClassification.ts#L301-L419) 静态扫描仅提取全局级 `main`、`sidebar.panellist`、`plugins.tab`、`settings.section`，完全忽略会话级 Slot（`conversation.view`、`sidebar.right.pane.tab`、`conversation.session.header.actions` / `.utilities`）。
  - [dshWorkbench.ts](../../../src/main/libs/dsh/dshWorkbench.ts#L136) 在冷启动（尚未挂载或 `this.tabs` 未确认）时直接拒绝携带 `tabId` 的请求，导致用户无法从对话顶栏一步直达指定插件右栏标签（如 Game Studio 游戏墙）。
- **双容器割裂与资源开销**：观测视图走 `<webview>` + `hash` 路由 + `executeJavaScript` 轮询，工作台走主进程 `WebContentsView` + `dshWorkbenchPreload.ts` + `postMessage` 协议。两者相互独立，既重复占用 Chromium 渲染进程，也无法共享已发现的 Slot 快照与视图状态。

### 1.2 目标

1. **统一设置归口**：移除「设置 → 通用 → 开发者模式」，将 DSH 内置会话视图（轨迹、统计）与顶栏插件扩展入口配置迁入「设置 → 插件 → 右上角 `···` 菜单」，并对已开启 `developerModeEnabled` 的老用户做一次性无感迁移。
2. **默认零干扰，按需自动呈现**：未开启内置观测视图且未安装已启用的会话级插件时，对话页顶栏右上角不渲染任何多余按钮；用户安装并启用提供会话级扩展的第三方插件后，对应入口自动出现，无需手动开启隐藏开关。
3. **动态适配所有 DSH 会话级扩展**：消除 `trajectory` / `stats` 硬编码，通过「静态预扫描 + Host 活性过滤 + 运行时 Slot 快照校准」三层机制发现并展示 `conversation.view`、`sidebar.right.pane.tab` 与 `conversation.session.header.*`，同时保证普通聊天冷启动不拉起隐藏 DSH 页面。
4. **统一的自适应顶栏交互**：将拼图按钮与分段视图切换条合并为单一的「自适应会话扩展条」，支持外显槽位预算、窄屏折叠、结构化溢出菜单、图钉置顶（Pin）与冷启动一步直达右栏标签。
5. **清晰的安全与容器演进路径**：一期优先保证零 Electron Z-order 遮挡回归，二期收敛为单一 `WebContentsView`；全程保持 `sandbox`、`contextIsolation`、`webSecurity` 隔离，绝不向带 LobsterAI preload 的渲染进程注入第三方插件代码。

### 1.3 非目标 / 暂缓范围

- 不改变上游 DSH 核心代码或发布新的插件包格式；所有适配基于 DSH `0.3.0-rc.2` 公开的 Slot 与客户端服务 API。
- 不在 LobsterAI 原生 React 树中重写第三方插件的 `conversation.view`、`sidebar.right.pane.tab` 或 `conversation.session.header.actions` 组件。
- 不改变 `dsh-bundles/lobsterai-host/cordis.patch.yml` 中的隐私、遥测与冗余功能禁用守卫（`DSH_REQUIRED_DISABLED_TELEMETRY_IDS` 等）。
- 不在本期修改左侧栏全局插件面板（`main` / `plugins.tab` / `settings.section`）的 2 槽位展示逻辑，仅复用其「槽位预算 + 溢出菜单」的交互心智。
- 单 `WebContentsView` 容器收敛（含帧冻结浮层避让）作为二期目标在本方案中给出架构约定，不阻塞一期交付。

---

## 2. 用户场景

### 场景 1：普通用户默认使用（零干扰）
**Given** 用户从未开启过旧版「开发者模式」，也未安装任何启用中的会话级 DSH 插件（仅启用了纯工具类、技能类、主题类或无插件）  
**When** 用户打开任意一个 Cowork 对话页  
**Then** 顶栏右上角仅保留现有的「会话上下文」按钮与「产物面板」开关，不显示拼图图标或「对话 | 轨迹 | 统计」切换条。

### 场景 2：开启/关闭轨迹与统计视图
**Given** 用户需要排查 Agent 执行过程或查看会话统计  
**When** 用户进入「设置 → 插件 → 右上角 `···` → 会话扩展视图」，打开「执行轨迹」和「会话统计」开关后回到对话页  
**Then** 对话页顶栏右上角立即出现统一的视图切换条（默认展示 `对话 | 轨迹 | 统计`）；无需重启 DSH 引擎，点击可原地切换并保留左侧栏、顶栏与底部输入框。

### 场景 3：老版本用户升级迁移
**Given** 用户在旧版本中已开启 `config.developerModeEnabled = true`，且尚无新的 `dsh.plugins.sessionExtensionSettings` 记录  
**When** 用户升级并启动新版本应用  
**Then** 系统自动将设置迁移为 `{ enabled: true, builtinViews: { trajectory: true, stats: true }, pinnedViewIds: ['trajectory', 'stats'], alwaysShowWorkbench: false }`；「设置 → 通用」中不再显示「开发者模式」，而对话顶栏的「轨迹」「统计」仍保持可见，且可在「插件 → `···`」中关闭。

### 场景 4：安装带会话级扩展的第三方插件
**Given** 用户未开启「轨迹」「统计」，但安装并启用了提供会话视图（如 `dsh-context` 注册 `context` / `fleet`）与右栏面板（如 `@zseven-w/dsh-game-studio` 注册「游戏墙」）的插件  
**When** 用户在已绑定 DSH 会话的对话页查看顶栏（尚未启动任何 DSH 页面）  
**Then** 顶栏自动出现自适应会话扩展条，直接展示预扫描得到的插件会话视图，并在尾部扩展菜单 `🧩▾` 中列出其余视图与「游戏墙」直达项；此时后台不预先拉起隐藏 DSH 浏览器进程。

### 场景 5：多插件扩展下的顶栏管理与一步直达
**Given** 当前会话同时存在 4 个 `conversation.view`（`轨迹`、`统计`、`Context`、`Fleet`）和 2 个右栏面板（`游戏墙`、`上下文面板`）  
**When** 用户点击顶栏扩展条尾部的 `🧩▾` 按钮  
**Then** 弹出结构化分组菜单（会话视图、插件面板与工具、底部操作）；用户可点击图钉图标将高频视图（最多 2 个）固定到顶栏，也可直接点击「游戏墙」一步打开该会话并自动定位到游戏墙右栏标签（即使工作台此前尚未启动）。

### 场景 6：插件注册了自定义顶栏按钮（`conversation.session.header.actions`）
**Given** 某已启用插件向 `conversation.session.header.actions` 或 `.utilities` 注册了自定义 React 按钮  
**When** 用户打开当前会话的顶栏扩展菜单  
**Then** 菜单中明确展示「`{插件名}` · 会话操作（在工作台打开）」条目（并支持运行时确认），点击进入当前会话的完整 DSH 工作台以操作该控件，不会静默消失。

### 场景 7：窄屏或打开右侧产物面板
**Given** 对话页顶栏当前展示多个扩展视图，用户打开右侧产物面板或缩小窗口导致对话列宽低于折叠阈值（`< 560px`）  
**When** 布局宽度发生变化  
**Then** 分段视图切换条平滑收拢为单个紧凑下拉触发器（如 `对话 ▾` 或当前活跃视图名 `轨迹 ▾`），不挤压会话标题或触发换行；点击下拉仍可切换全部视图与插件入口。

---

## 3. 功能需求

### FR-1：设置入口迁移与配置弹窗
- 从 `GeneralSettingsSection` 与 `Settings.tsx` 移除「开发者模式」设置行与 `onToggleDeveloperMode` 交互。
- 在 `DshPluginEcosystemView.tsx` 右上角 `···` 菜单底部分组中，紧挨「高级运行模式」新增菜单项「会话扩展视图」（当 `builtinViews.trajectory`、`builtinViews.stats` 或 `alwaysShowWorkbench` 任一为 `true` 时，在行尾显示与「高级运行模式」一致的 `bg-primary` 状态圆点）。
- 点击菜单项打开 `DshSessionExtensionsModal`（复用 `Modal` 与 `SettingsSwitch` 样式规范），包含：
  - 总开关：**在对话顶部显示会话扩展入口**（`enabled`，默认 `true`；文案说明“仅在开启下方内置视图或存在已启用的会话级插件时自动显示”）。
  - **执行轨迹视图（Trajectory）**（`builtinViews.trajectory`，默认 `false`）。
  - **会话统计视图（Stats）**（`builtinViews.stats`，默认 `false`）。
  - **始终显示 DSH 完整工作台入口**（`alwaysShowWorkbench`，默认 `false`；便于调试未声明会话 Slot 或本地开发中的插件）。
  - 文案提示：可在对话顶栏扩展菜单中通过图钉图标调整常驻视图。
- 保留 `SessionLiveTelemetryPill` 的 `onOpenStats`（「查看详细统计 →」）：当 `settings.enabled && settings.builtinViews.stats && Boolean(dshSessionId)` 时显示，点击直接切至 `stats` 视图。

### FR-2：旧配置兼容与一次性迁移
- 新配置持久化键为 `dsh.plugins.sessionExtensionSettings`（沿用 [dshHost.ts](../../../src/renderer/services/dshHost.ts#L36) 中 `dsh.plugins.agentPresetSettings` 的 `window.electron.store` 模式）。
- 首次读取时，若存储键不存在（`undefined` / `null`）且 `configService.getConfig().developerModeEnabled === true`，自动生成 migrated 默认值并立即持久化写回（同时保留 `AppConfig.developerModeEnabled` 类型字段为可选兼容字段，避免跨版本回滚读取异常）。
- 若存储键已存在，不再读取 `developerModeEnabled` 覆盖用户新选择。

### FR-3：统一自适应会话扩展条（替代拼图按钮与静态三段 Tab）
- 在 `CoworkSessionDetail` 顶栏原 [L7484-L7515](../../../src/renderer/components/cowork/CoworkSessionDetail.tsx#L7484-L7515) 位置渲染单一组件 `SessionHeaderExtensionBar`。
- **可见性判定**：同时满足以下条件才渲染：
  1. `!isArtifactPanelExpanded && !isExportingImage`；
  2. `settings.enabled === true`；
  3. 存在可用 `dshSessionId`（来自 `resolveObservabilitySessionId(currentSession)`）；
  4. 至少存在一项可展示内容：开启的内置视图、已启用的第三方会话扩展项（视图/右栏标签/顶栏动作/工作台特性），或 `settings.alwaysShowWorkbench === true`（且若仅有工作台相关项，需同时满足 `canOpenWorkbench`）。
- **宽/中/窄三档自适应布局**（通过 `ResizeObserver` 监听 `[data-session-header-left="true"]` 容器宽度，同步避免每帧强制同步回流）：
  - **宽列（`>= 720px`）**：Segmented Pill 展示 `对话` + 最多 **2 个**扩展视图槽位 + 尾部触发器（有溢出项、插件面板/顶栏动作或工作台入口时显示）。
  - **中列（`560px <= width < 720px`）**：Segmented Pill 展示 `对话` + 最多 **1 个**扩展视图槽位 + 尾部触发器。
  - **窄列（`< 560px`）**：折叠为单个紧凑下拉按钮 `[<当前视图名> ▾]`（若无额外 `conversation.view`、仅有插件面板/工作台入口时，显示 `[🧩 ▾]`）。
- **槽位填充与临时激活规则**：
  - `对话`（`chat`）始终固定在第 0 位。
  - 优先按 `settings.pinnedViewIds` 顺序填充当前可用的非 `chat` 视图；若仍有空位且 `pinnedViewIds` 为空/不足，按 `(order, label)` 顺序自动补足剩余可用视图（例如仅开启轨迹与统计时自动呈现 `对话 | 轨迹 | 统计`，仅装了 1 个插件视图时自动呈现 `对话 | Context`）。
  - 若当前激活的视图 `activeViewId` 不在外显槽位内，则临时替换最后一个外显槽位进行高亮展示（或在窄列触发按钮上直接显示该视图名与高亮态），切回 `chat` 后恢复原固定顺序。
  - 若仅有 1~2 个外显视图、**且**无任何溢出视图、无插件面板/顶栏动作、无 `hasWorkbenchFeatures`、且 `alwaysShowWorkbench === false`，可隐藏尾部 `🧩▾` 触发器，仅保留纯净的 `[对话 | 轨迹 | 统计]`（用户仍可通过「插件 → `···`」调整，或待存在溢出/插件项时出现菜单）。

### FR-4：统一扩展 Popover 菜单
- 使用 `createPortal(..., document.body)` + 现有 [popoverPlacement.ts](../../../src/renderer/components/cowork/popoverPlacement.ts) 的 `resolveFixedPopoverPlacement` 渲染，支持外部点击与 `Escape` 关闭，切换 `sessionId` 自动收起。
- 分组结构（空分组不渲染）：
  1. **会话视图**：列出全部可用 `conversation.view`（窄列模式下含首位 `对话`；宽/中列模式下若 `对话` 已外显，可仅列非 `chat` 视图或列出全部并在当前项右侧标勾）。每个非 `chat` 项支持点击切换与右侧 `PushPinIcon` 固定/取消固定（更新 `pinnedViewIds` 并持久化；允许最多固定 2 项，超限时按 FIFO 移出最早固定项或提示已达上限）。
  2. **插件面板与工具**：列出 `right-sidebar-tab` 与 `header-action-group` 项，副标题标注归属插件名（如有）。点击 `right-sidebar-tab` 一步打开工作台并定位该 `tabId`；点击 `header-action-group` 打开该会话的完整工作台。
  3. **底部操作**：
     - 「在完整 DSH 工作台打开」（当 `canOpenWorkbench` 且存在 `hasWorkbenchFeatures`、插件面板/顶栏动作或 `alwaysShowWorkbench` 时显示）。
     - 「扩展视图设置」（点击打开设置弹窗并直接切到 `SettingsTabId.Plugins`，或在 `DshPluginEcosystemView` 中自动展开 `DshSessionExtensionsModal`）。
- 若 `canOpenWorkbench === false`（例如首轮回复尚未完成双向持久化绑定、远程托管、存在待审批权限或历史恢复态），涉及工作台的条目保持禁用并附原因 tooltip，不影响仅查看 `conversation.view`（注：图片导出和搜索打开时仍自动切回 `chat`）。

### FR-5：动态发现四类 DSH 会话级扩展
- 完整覆盖 DSH `0.3.0-rc.2` 的 4 类会话扩展（对应下表）：

| 扩展类别 | DSH 来源（Slot / Registry） | 静态识别 | 运行时校准 | 呈现与打开方式 |
|---|---|---|---|---|
| `conversation-view` | `conversation.view`（排除 `chat`） | 提取 `id`、`label`、`order` | `ctx.slots.entries('conversation.view')` + `resolveSlotLabel` | 顶栏 Tab / 菜单「会话视图」；内容区原地内嵌渲染 |
| `right-sidebar-tab` | `sidebar.right.pane.tab` + `sidebarRightTabs.guide()`（排除 `!patterns && !multiple` 之外的资源页与 `@deepseek-ai/*` 内置项） | 提取 `id`、`kind`、`label` | 复用 `workbench/client.js` 的 `pages(ctx)` | 菜单「插件面板与工具」；冷/热启动均一步直达对应右栏 Tab |
| `header-action-group` | `conversation.session.header.actions` / `.utilities` | 标记 `hasHeaderActions` | `ctx.slots.entriesOfSlot(...)` 计数（排除内置 `@deepseek-ai/*`） | 菜单「插件面板与工具」按插件聚合为入口；点击进入完整工作台 |
| 工作台交互特性标记 | `tool.call.toolview` / `conversation.input.*` | 标记 `hasWorkbenchFeatures` | 结合 Host `commands/list`（仅打开工作台时按需拉取） | 触发菜单中保留「在完整 DSH 工作台打开」入口 |

### FR-6：冷启动一步直达右栏标签
- 扩展 `DshWorkbench.open` 与 `workbenchHandlers.ts`：允许在工作台尚未挂载或未确认的**冷启动请求**中携带 `tabId`，前提是该 `tabId` 经过 `ID_PATTERN` 校验且存在于主进程 `SessionExtensionRegistry` 当前允许的 `right-sidebar-tab` 集合中（已静态/运行时发现，且所属插件处于启用状态）。
- `workbench/client.js` 打开目标会话后，若 `pages(ctx)` 中存在该 `tabId` 则立即激活；若运行时不存在则返回 `tabMatched: false`，`DshWorkbenchButton` / `DshWorkbenchOverlay` 展示现有 `dshWorkbenchTabMissing` 提示，绝不静默误切其他标签或会话。

### FR-7：国际化与文案
- 所有新增用户可见文案（菜单项、弹窗标题/开关/说明、顶栏 `aria-label`、空/错误/缺失提示、tooltip）必须同时写入 [i18n.ts](../../../src/renderer/services/i18n.ts) 的 `zh` 与 `en` 区块。
- 更新旧文案 `dshWorkbenchHint`（不再指导用户“点击对话顶部的拼图图标”，改为引导点击“对话顶部的插件扩展入口”）。

---

## 4. 实现方案

### 4.1 整体架构与数据流

```mermaid
flowchart LR
  subgraph Main["主进程 (Node)"]
    PC["pluginClassification.ts 静态扫描"]
    HM["DshHostManager / listBundles"]
    REG["SessionExtensionRegistry"]
    CACHE["SQLite kv 展示元数据缓存"]
    IPC["dshHost IPC handlers"]
    WB["DshWorkbench WebContentsView"]
  end

  subgraph DSH["DSH Web 客户端 (隔离分区 persist:dsh-ecosystem)"]
    ES["embed-shell client.js"]
    WBC["workbench client.js"]
    PL["受限沙箱 Preload"]
  end

  subgraph Renderer["主渲染进程 (React)"]
    SVC["services/dshHost.ts 与设置存储"]
    VM["sessionExtensionViewModel.ts"]
    BAR["SessionHeaderExtensionBar"]
    HOST["DshSessionViewHost (一期 webview)"]
    MOD["DshSessionExtensionsModal"]
  end

  PC --> REG
  HM --> REG
  CACHE <--> REG
  REG --> IPC
  IPC -->|"list / changed"| SVC
  SVC --> VM
  VM --> BAR
  BAR -->|"切换 conversation-view"| HOST
  BAR -->|"打开 tabId / 完整工作台"| WB
  MOD -->|"读写配置"| SVC
  HOST -.->|"一期隔离 webview"| ES
  WB --> WBC
  ES --> PL
  WBC --> PL
  PL -->|"仅回传 mainFrame 同源快照"| REG
```

### 4.2 UI 交互层布局示意

```text
宽列（>= 720px），例如开启轨迹/统计 + 安装 dsh-context + game-studio：
┌──────────────────────────────────────────────────────────────────────────────┐
│ 有道词典介绍演示文稿制作          [ 对话 | Context | 轨迹 | 🧩▾ ]  [⚙]  [◧] │
└──────────────────────────────────────────────────────────────────────────────┘
                                                               │
                                                               ▼
                                          ┌─────────────────────────────────┐
                                          │ 会话视图                         │
                                          │   Context                📌     │
                                          │   轨迹                   📌     │
                                          │ ✓ 统计                   ○      │
                                          │   Fleet  · dsh-context   ○      │
                                          ├─────────────────────────────────┤
                                          │ 插件面板与工具                   │
                                          │ ◫ 游戏墙 · game-studio      ↗  │
                                          │ ◫ 上下文面板 · dsh-context  ↗  │
                                          │ ✦ 会话操作 · xxx-plugin     ↗  │
                                          ├─────────────────────────────────┤
                                          │ ↗ 在完整 DSH 工作台打开          │
                                          │ ⚙ 扩展视图设置                   │
                                          └─────────────────────────────────┘

窄列（< 560px）或产物面板展开导致宽度不足：
┌─────────────────────────────────────────────────────────┐
│ 有道词典介绍演示...               [ 统计 ▾ ]  [⚙]  [◧] │
└─────────────────────────────────────────────────────────┘

默认零干扰态（未开轨迹/统计且无会话级第三方插件）：
┌──────────────────────────────────────────────────────────────────────────────┐
│ 有道词典介绍演示文稿制作                                           [⚙]  [◧] │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 4.3 跨进程常量与类型契约

新增 `src/shared/dshEngine/sessionExtensions.ts`（所有判别字段、状态值、内置 ID 均使用 `as const`）：

```ts
export const SessionExtensionKind = {
  ConversationView: 'conversation-view',
  RightSidebarTab: 'right-sidebar-tab',
  HeaderActionGroup: 'header-action-group',
} as const;
export type SessionExtensionKind =
  typeof SessionExtensionKind[keyof typeof SessionExtensionKind];

export const BuiltinSessionViewId = {
  Chat: 'chat',
  Trajectory: 'trajectory',
  Stats: 'stats',
} as const;
export type BuiltinSessionViewId =
  typeof BuiltinSessionViewId[keyof typeof BuiltinSessionViewId];

export const SessionExtensionIpc = {
  List: 'dshHost:sessionExtensions:list',
  Changed: 'dshHost:sessionExtensions:changed',
  RuntimeCatalog: 'dshHost:sessionExtensions:runtimeCatalog',
} as const;
export type SessionExtensionIpc =
  typeof SessionExtensionIpc[keyof typeof SessionExtensionIpc];

export const SessionViewReadyState = {
  Loading: 'loading',
  Ready: 'ready',
  Missing: 'missing',
  Error: 'error',
} as const;
export type SessionViewReadyState =
  typeof SessionViewReadyState[keyof typeof SessionViewReadyState];

export interface LocalizedLabelMap {
  zh?: string;
  en?: string;
}

export interface SessionExtensionItem {
  id: string;
  kind: SessionExtensionKind;
  label: string;
  localizedLabel?: LocalizedLabelMap;
  pluginName?: string;
  builtin: boolean;
  order: number;
  targetKey?: string;
  verifiedAtRuntime: boolean;
}

export interface SessionExtensionCatalogSnapshot {
  version: number;
  runtimeVersion: string;
  pluginsFingerprint: string;
  items: SessionExtensionItem[];
  hasWorkbenchFeatures: boolean;
  runtimeCalibrated: boolean;
}

export interface DshSessionExtensionSettings {
  enabled: boolean;
  builtinViews: {
    trajectory: boolean;
    stats: boolean;
  };
  pinnedViewIds: string[];
  alwaysShowWorkbench: boolean;
}

export const DEFAULT_DSH_SESSION_EXTENSION_SETTINGS: DshSessionExtensionSettings = {
  enabled: true,
  builtinViews: {
    trajectory: false,
    stats: false,
  },
  pinnedViewIds: [],
  alwaysShowWorkbench: false,
};

export const MAX_PINNED_SESSION_VIEWS = 2;
```

### 4.4 三层发现与 `SessionExtensionRegistry`

1. **静态预扫描（[pluginClassification.ts](../../../src/main/ipcHandlers/dshHost/pluginClassification.ts) 配套纯模块 `sessionExtensionScanner.ts`）**：
   - 为避免继续膨胀已超 1100 行的 `pluginClassification.ts`，将扫描逻辑抽到独立纯 Node 文件 `src/main/ipcHandlers/dshHost/sessionExtensionScanner.ts`（零 Electron 依赖，直接由 Vitest 覆盖）。
   - 解析 `clientSource`（复用 `MAX_CLIENT_BUNDLE_INSPECT_BYTES = 4 MiB` 与字符串解码/标识符解析工具）：
     - 扫描所有 `slots.register({ ... name: 'conversation.view' ... })` 块（支持单引号、双引号与反引号，循环匹配支持同一包注册多个视图），过滤 `id === 'chat'`。
     - 扫描 `sidebar.right.pane.tab` 与 `sidebarRightTabs.register`（跳过包含 `patterns:` 或 `multiple: true` 的资源页），提取 `id`、`kind`、`title` / `label`。
     - 检测 `conversation.session.header.actions` / `conversation.session.header.utilities` 出现，记录 `hasHeaderActions`。
     - 检测 `tool.call.toolview` / `conversation.input.` 出现，记录 `hasWorkbenchFeatures`。
   - 同时保留对 `manifest.dsh?.client?.slots` 声明式字段的优先读取（如果插件显式声明了视图与标签，优先采用声明值，降低压缩代码误判）。
   - 将结果作为可选字段 `sessionCapabilities?: DshPluginSessionCapabilities` 挂到 `DshEnrichedPluginEntry`。

2. **主进程 `SessionExtensionRegistry`（`src/main/libs/dsh/sessionExtensionRegistry.ts`）**：
   - 计算 `pluginsFingerprint`：对当前所有 `enabled && !managed` 插件的 `(name, version, activeRowCount)` 排序后做 SHA-256 短哈希，拼上 `runtimeVersion`。
   - **合并规则**（优先级从高到低）：
     1. **内置观测视图**：始终在目录中注入 `trajectory`（`order: 20`）与 `stats`（`order: 40`），`builtin: true`（最终是否展示由渲染层根据 `DshSessionExtensionSettings.builtinViews` 控制）。
     2. **运行时校准快照（当且仅当指纹匹配当前 `runtimeVersion + pluginsFingerprint`）**：保留所有通过白名单清洗的 `conversation.view`（排除 `chat` 与重复的内置 `trajectory` / `stats`）与 `right-sidebar-tab`（排除 `@deepseek-ai/*`）；若有 `headerActionCount > 0`，按已静态检测到 `hasHeaderActions` 的插件逐一确认，未能归属的聚合为一条 `source-unattributed` 的 `header-action-group`（文案标明“插件会话操作 · 在工作台查看”，遵守 [2026-12-12 兼容文档](./2026-12-12-dsh-plugin-compatibility-design.md#L122) 的“不猜归属”原则）。
     3. **静态预扫描条目**：补全尚未经过运行时校准的启用插件项（`verifiedAtRuntime: false`）；若运行时快照已就绪且指纹一致，则以运行时快照为准（移除静态误报项，保留运行时动态注册项，但保留静态扫描确认的 `pluginName` 归属标注）。
   - **持久化纯展示缓存**：在 `sqliteStore` `kv` 表中以键 `dsh.plugins.sessionExtensionRuntimeCache` 仅缓存最近一份 `{ runtimeVersion, pluginsFingerprint, updatedAt, byLocale: { zh?: RuntimeCatalog, en?: RuntimeCatalog } }`（只存 `id`、`kind`、`label`、`order`、`targetKey`、`headerActionCount`，不存 URL、令牌、权限或执行结论）。指纹变化或 Host 升级时自动作废。
   - **失效触发**：在 `plugin-manager/changed`、插件安装/卸载/启停、Host 重启或安全模式切换时重建目录，递增 `version` 并向主窗口广播 `SessionExtensionIpc.Changed`。

3. **安全清洗（复用 `src/main/libs/dsh/workbenchPolicy.ts`）**：
   - 新增 `sanitizeRuntimeSessionCatalog(raw)`：
     - `views` 最多 24 条，`tabs` 最多 24 条；
     - `id` / `targetKey` 必须匹配 `ID_PATTERN = /^[\w@][\w@./-]{0,159}$/`；
     - `label` 剔除控制字符 `[\p{Cc}\p{Cf}]`、trim、截断至 80 字符；
     - `order` 为有限数字，否则默认 `100`；
     - `headerActionCount` 为 `[0, 64]` 整数。

### 4.5 配置存储与纯视图模型

- 在 `src/renderer/services/dshHost.ts`（或拆分到 `src/renderer/services/dshSessionExtensions.ts` 并由 `dshHost.ts` re-export）中实现：
  - `DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY = 'dsh.plugins.sessionExtensionSettings'`
  - `DSH_SESSION_EXTENSION_SETTINGS_CHANGED_EVENT = 'dsh:sessionExtensionSettingsChanged'`
  - `sanitizeDshSessionExtensionSettings(raw)`（校验布尔值、去重并清洗 `pinnedViewIds` 且限制长度为 `MAX_PINNED_SESSION_VIEWS`）
  - `loadDshSessionExtensionSettings()`（含从 `configService.getConfig().developerModeEnabled` 的一次性无感迁移）
  - `saveDshSessionExtensionSettings(patch)`（合并、清洗、持久化并派发 `CustomEvent`）
- 新增纯函数模块 `src/renderer/components/cowork/sessionExtensionViewModel.ts`（替代旧 `sessionObservability.ts` 中的静态枚举，同时保留 `extractDshSessionId`、`resolveObservabilitySessionId` 与 `buildDshSessionViewUrl` 供复用）：
  - `computeSessionHeaderExtensionLayout({ catalog, settings, activeViewId, headerWidthPx, canOpenWorkbench, hasDshSession, language })`：
    - 产出 `shouldRender`、`layoutMode`（`'wide' | 'medium' | 'compact'`）、`visibleViews`、`overflowViews`、`panelActions`、`showWorkbenchAction`、`showOverflowTrigger`、`activeInOverflow`、`effectiveViewId`。
  - `togglePinnedSessionView(currentPinnedIds, targetId, maxPinned = MAX_PINNED_SESSION_VIEWS)`：返回新的 `pinnedViewIds`。
  - `resolveEffectiveSessionViewId(requestedViewId, availableViewIds)`：若 `requestedViewId` 不在当前可用列表（例如插件刚被停用或用户在设置中关闭了 `stats`），自动回退到 `BuiltinSessionViewId.Chat`。

### 4.6 DSH 客户端协议改造

1. **解除 [embed-shell/client.js](../../../dsh-bundles/lobsterai-host/plugins/embed-shell/client.js) 硬编码**：
   - 删除第 15 行 `ALLOWED_SESSION_VIEWS = new Set(['trajectory', 'stats'])`。
   - `normalizeSessionView(value)` 改为仅校验非空、不等于 `'chat'`、且匹配 `/^[\w@][\w@./-]{0,159}$/`（保留原始大小写以兼容插件自定义 ID）。
   - `ensureDeveloperToolsEnabledForTrajectory()` 仅在 `state.view === 'trajectory'` 时触发（经核实，DSH `0.3.0-rc.2` 的 `dsh-client-ui-conversation` 中只有 `entry.options.id === 'trajectory'` 受 `configForms.developerTools.enabled` 门控）。
   - 修正第 486 行 `armReadyFallback`：`session-view` 超时未命中目标时写入 `dataset.lobsterEmbedReady = 'missing'`（而非 `'true'`），同时在 `dataset.lobsterEmbedTarget` 记录 `session-view:${state.sessionId}:${state.view}`，方便外层精确校验。
   - **运行时快照上报**：增加轻量 `publishRuntimeCatalog(ctx)` 助手（与 `workbench/client.js` 保持一致逻辑），读取：
     - `ctx.slots.entries('conversation.view')`（调用 `entry.options.label` 若为函数则 `try/catch` 解析；`locale` 变更时重新解析）
     - 若注入了 `sidebarRightTabs`，读取 `pages(ctx)`
     - `ctx.slots.entriesOfSlot('conversation.session.header.actions')` 与 `.utilities` 中非内置项数量
     - 通过 `window.postMessage({ type: SessionExtensionIpc.RuntimeCatalog, locale, views, tabs, headerActionCount }, window.location.origin)` 发出（50ms 防抖，内容未变化不重复发送）。

2. **增强 [workbench/client.js](../../../dsh-bundles/lobsterai-host/plugins/workbench/client.js) 与 [dshWorkbenchPreload.ts](../../../src/main/dshWorkbenchPreload.ts)**：
   - 在 `workbench/client.js` 中同样调用 `publishRuntimeCatalog(ctx)`（订阅 `conversation.view`、`sidebar.right.pane.tab`、`conversation.session.header.actions`、`conversation.session.header.utilities` 与 `locale`）。
   - `dshWorkbenchPreload.ts` 在 `process.isMainFrame` 且 `event.source === window && event.origin === window.location.origin` 校验下，转发 `SessionExtensionIpc.RuntimeCatalog`（做浅层字段截断）到 `ipcRenderer.send`。
   - 一期为 `<webview>` 新增极简只读 preload `src/main/dshEmbedCatalogPreload.ts`（约 25 行，仅转发 `SessionExtensionIpc.RuntimeCatalog`，**不暴露**任何导航控制或 `window.electron` API），在 [main.ts](../../../src/main/main.ts#L16438-L16441) 的 `will-attach-webview` 中**仅当 `isDshEmbedWebview === true`** 时挂载；在 `did-attach-webview` 中通过 `guestWebContents.ipc.on(SessionExtensionIpc.RuntimeCatalog, ...)` 校验 `event.sender === guestWebContents && event.senderFrame === guestWebContents.mainFrame && workbenchOriginMatches(guestWebContents.getURL(), dshOrigin)` 后转发给 `SessionExtensionRegistry.updateRuntimeCatalog(...)`。

3. **冷启动 `tabId` 直达（[dshWorkbench.ts](../../../src/main/libs/dsh/dshWorkbench.ts) 与 [workbenchHandlers.ts](../../../src/main/ipcHandlers/dshHost/workbenchHandlers.ts)）**：
   - `workbenchHandlers.ts` 在收到 `WorkbenchIpc.Open` 且携带 `tabId` 时，校验 `registry.hasKnownRightSidebarTab(tabId)`（或当前热工作台 `this.tabs` 已包含该 `tabId`）。
   - `DshWorkbench.open` 第 136 行改为允许已通过主进程鉴权的 `tabId` 参与冷启动导航（`allowInitialTab: boolean`），在 `Reply` 回执中仍以 `workbench/client.js` 返回的实时 `this.tabs` 和 `reply.tabMatched` 为准。

### 4.7 渲染容器两阶段演进（Electron Z-order 约束）

| 维度 | 一期方案（推荐首期落地） | 二期方案（终态收敛，可选） |
|---|---|---|
| `conversation-view` 容器 | 复用并通用化 `<webview>`（`DshSessionViewHost`，原 `DshSessionObservabilityView`），接受任意动态 `viewId: string` | 合并入单一 `DshSessionSurface`（主进程 `WebContentsView`），按内容区 `ResizeObserver` 矩形调用 `setBounds` |
| `right-sidebar-tab` / 完整工作台 | 复用 `DshWorkbench`（`WebContentsView`），支持冷启动直达 `tabId` 与独立窗口分离 | 复用同一个 `WebContentsView` 实例热切换显示模式（`session-view` ↔ `full` ↔ `detached`） |
| 原生 DOM 浮层叠放（Z-order） | **天然无遮挡**：扩展 Popover、`SessionContextPopover`、设置 Modal、搜索框均可直接叠在 `<webview>` 上方，零回归风险 | 需引入 `OverlaySuspensionController`：当任意 Modal / Popover 覆盖内容区时，先调用 `webContents.capturePage()` 渲染静态占位图垫底并 `setVisible(false)`，关闭后立即恢复 |
| 进程内存 | 普通聊天 0 个；仅看视图 1 个；同时开过视图与工作台最多 2 个 | 任意时刻最多 1 个 DSH 渲染进程，且视图与工作台热切换无文档重载 |

**一期 `DshSessionViewHost` 关键改动**：
- `view` prop 从 `DshSessionObservabilityViewId`（`'trajectory' | 'stats'`）放宽为 `string`。
- 当 `embed-shell` 上报 `lobsterEmbedReady === 'missing'` 或超时（4500ms）时，隐藏未就绪页面并展示明确失败态（文案说明“该插件视图当前不可用”，提供「重试」「在完整工作台打开」「返回对话」三个按钮）。
- 当 `dshSessionId` 或 `view` 切换时校验 `lobsterEmbedTarget === 'session-view:' + dshSessionId + ':' + view`，防止快速切换时闪现上一个视图残影。

### 4.8 大文件拆分与最小改动方案（待确认）

按仓库 `AGENTS.md` 对大文件的规范，以下文件只做最小接线，新增逻辑全部下沉到独立模块：

1. **`src/renderer/components/cowork/CoworkSessionDetail.tsx`（约 8,500 行）**
   - **抽离职责**：会话扩展设置加载、扩展目录订阅、顶栏宽度响应式分段与 Popover 交互、工作台直达打开弹窗协调。
   - **新模块边界**：
     - `src/renderer/components/cowork/useSessionExtensions.ts`：封装设置读取/订阅、IPC 目录订阅、`effectiveViewId` 回退与 `togglePin` / `openWorkbench(tabId?)`。
     - `src/renderer/components/cowork/SessionHeaderExtensionBar.tsx`：顶栏 Segmented Pill、窄列下拉触发器与分组 Popover（复用 `PushPinIcon`、`resolveFixedPopoverPlacement`、`DshWorkbenchOverlay`）。
     - `src/renderer/components/cowork/sessionExtensionViewModel.ts`：纯布局与状态推导函数（单测覆盖）。
   - **`CoworkSessionDetail.tsx` 内仅保留**：用 `useSessionExtensions` 替换原 `developerModeEnabled` 与 `sessionViewMode` 状态；原 [L7484-L7515](../../../src/renderer/components/cowork/CoworkSessionDetail.tsx#L7484-L7515) 替换为 `<SessionHeaderExtensionBar ... />`；`DshSessionObservabilityView` 替换为 `DshSessionViewHost`；`SessionLiveTelemetryPill` 的 `onOpenStats` 接入 `canOpenStatsView`。
   - **不可变行为**：会话切换、打开会话搜索（`isConversationSearchOpen`）、导出图片（`exportImageProgress`）时仍自动切回 `chat`；切到非 `chat` 视图时仍隐藏消息滚动区、轮次导航条与悬浮遥测胶囊，保持底部输入框挂载；`DshWorkbenchHistoryButton` 历史工具卡入口保持可用。

2. **`src/renderer/components/dsh/DshPluginEcosystemView.tsx`（约 1,200 行）**
   - **抽离职责**：「会话扩展视图」配置弹窗。
   - **新模块边界**：`src/renderer/components/dsh/DshSessionExtensionsModal.tsx`（镜像 `DshAdvancedRuntimeModeModal.tsx` 结构）。
   - **原文件仅保留**：在 `···` 菜单新增一个 `menuitem` 与状态圆点，以及挂载 `<DshSessionExtensionsModal />`（并支持外部传入 `initialOpenModal` 或自定义事件以从会话顶栏菜单直达）。

3. **`src/renderer/components/Settings.tsx`（约 5,600 行）与 `GeneralSettingsSection.tsx`**
   - 仅删除 `developerModeEnabled` 的 state、`handleToggleDeveloperMode`、`reportGeneralSettingChanged('developerModeEnabled', ...)` 与 props 传递，不新增复杂度，不改动其他设置项。

4. **`src/main/ipcHandlers/dshHost/pluginClassification.ts`（约 1,170 行）**
   - **抽离职责**：会话级 Slot 静态扫描。
   - **新模块边界**：`src/main/ipcHandlers/dshHost/sessionExtensionScanner.ts`（导出 `extractSessionCapabilitiesFromClientSource` 与 `DshPluginSessionCapabilities`）。
   - **原文件仅保留**：在 `inspectPackageManifestSurface` / `classifyBundleSurface` 中调用并合并到 `DshEnrichedPluginEntry.sessionCapabilities`。

5. **`src/main/main.ts`（约 17,900 行）**
   - 仅在 `will-attach-webview`（`isDshEmbedWebview` 分支）挂载只读 `DSH_EMBED_CATALOG_PRELOAD_PATH`，在 `did-attach-webview` 将同源主框架 `SessionExtensionIpc.RuntimeCatalog` 转发给 `dshBootstrap.sessionExtensionRegistry`；不把聚合或缓存逻辑写入 `main.ts`。

### 4.9 安全与隐私边界

1. **渲染隔离**：`DshSessionViewHost` 与 `DshWorkbench` 均运行在 `DSH_ECOSYSTEM_PARTITION`、`sandbox: true`、`contextIsolation: true`、`webSecurity: true`、`nodeIntegration: false`、`nodeIntegrationInSubFrames: false` 下，绝不注入主应用 preload。
2. **最小权限 Preload**：一期 `<webview>` 的 `dshEmbedCatalogPreload.ts` 仅允许从 `process.isMainFrame` + 同源 `window` 单向发送只读 `RuntimeCatalog` 快照，不能发起导航、读写文件、调用 IPC 或获取鉴权 URL。
3. **主进程唯一仲裁**：渲染进程请求打开扩展或 `tabId` 时只传不透明 ID；主进程校验窗口归属、账号会话、双向绑定、插件启用状态与 `ID_PATTERN`。
4. **不可信文本清洗**：第三方插件的 `label` / `title` 均视为不可信纯文本，经控制字符剥离与长度截断后仅作为 React 文本节点渲染，禁止 `dangerouslySetInnerHTML`。
5. **缓存脱敏**：`kv` 中的运行时展示缓存仅存规范化 ID、本地化标签、顺序与计数，不包含会话 ID、鉴权 token、路径或模型数据。

---

## 5. 边界情况

| 场景 | 处理方式 |
|---|---|
| 空白会话（尚未发送首轮消息，无 `dshSessionId`） | 顶栏隐藏 `SessionHeaderExtensionBar`，不渲染任何扩展入口；待首轮产生 `dshSessionId` 后按规则出现。 |
| 首轮刚完成但 `claudeSessionId` 尚未持久化写回 | `resolveObservabilitySessionId` 可拿到 `dshSessionId`，允许切换 `conversation-view`；但 `canOpenWorkbench` 为 `false`，右栏标签与完整工作台条目显示禁用并附提示，待持久绑定落盘后自动解锁。 |
| 用户正在查看某第三方插件视图时，在设置中停用或卸载了该插件 | 主进程广播新 `SessionExtensionCatalogSnapshot`，`resolveEffectiveSessionViewId` 立即将 `effectiveViewId` 回退到 `chat`，避免停留在已失效视图。 |
| 用户正在查看「轨迹」或「统计」时，在弹窗关闭了对应开关 | 立即自动切回 `chat`；若用户关掉了全部内置视图且无其他扩展，顶栏扩展条随之隐藏。 |
| 静态扫描误报某视图 ID，或插件客户端加载崩溃导致视图未注册 | 首次点击切换时，`embed-shell` 超时返回 `missing`；前端展示明确错误态（重试 / 完整工作台打开 / 返回对话），同时运行时快照回传后将该误报项从目录移除。 |
| 静态扫描因代码高度压缩或动态拼接未能发现某插件的 `conversation.view` | 用户打开一次任意视图或完整工作台后，运行时校准会立即发现并写入持久化展示缓存；下次启动无需再打开工作台即可直接看到该视图。对于尚未被发现且无其他扩展的插件，用户可开启「始终显示 DSH 完整工作台入口」进入一次触发校准。 |
| 插件 `label()` 回调在运行时抛出异常或返回空字符串 | 客户端用 `try/catch` 隔离单个条目异常，回退到插件 `entry.options.id` 或跳过异常右栏引导项，不阻塞其他扩展发现。 |
| 两个不同插件注册了相同的 `conversation.view` `id` | 以 DSH 运行时 `slots.entries` 的 `priority` 胜出者为准（与 DSH 原生行为一致），主进程按 `id` 去重，避免顶栏出现重复 Tab。 |
| 切换应用语言（`zh` ↔ `en`） | 内置视图使用 LobsterAI 自身 i18n 字典立即切换；第三方插件优先取对应语言的 `localizedLabel` 或缓存的 `byLocale[lang]`；若尚无该语言缓存，先保留可用标签，待下一次 DSH 容器同步 `lang` 后由运行时快照自动刷新。 |
| 存在未归属的 `conversation.session.header.actions`（无法匹配到具体 npm 包） | 聚合为单条「插件会话操作 · 在工作台查看」，绝不靠类名或包名前缀猜测归属，也不给专属品牌文案。 |
| 用户固定（Pin）的视图超过 2 个 | 按 FIFO 自动取消最早固定项的置顶状态并保留在菜单中，确保外显预算恒定。 |
| 打开会话内搜索、开始导出图片、或切换到另一条会话 | 自动重置 `requestedViewId` 为 `chat`，并关闭扩展 Popover。 |
| 远程托管会话、旧历史恢复态或当前会话存在待审批权限 | 遵循既有安全护栏：`canOpenWorkbench` 为 `false`，禁用工作台与右栏插件直达项；待审批处理完毕后恢复可用。 |
| 进入 DSH 安全恢复模式（Base Mode）或 Host 重启 | `SessionExtensionRegistry` 清空第三方扩展项（仅保留内置视图），并随 Host 恢复后重新同步；`DshWorkbench` 按既有逻辑释放旧页面。 |
| 第三方插件安装了 `dsh-experimental-client-ui-stats` 冲突版本或 `cordis.patch.yml` 停用了 `stats` | 运行时校准若发现 `stats` 未注册，点击时明确报 `missing` 并允许回退；目录按真实注册状态更新。 |

---

## 6. 涉及文件

### 新增文件

| 文件路径 | 职责说明 |
|---|---|
| `src/shared/dshEngine/sessionExtensions.ts` | 跨进程 `as const` 常量（`SessionExtensionKind`、`BuiltinSessionViewId`、`SessionExtensionIpc`、`SessionViewReadyState`）、类型与默认配置 |
| `src/main/dshEmbedCatalogPreload.ts` | 一期 `<webview>` 专用的极简只读沙箱 preload，仅转发 `RuntimeCatalog` |
| `src/main/ipcHandlers/dshHost/sessionExtensionScanner.ts` | 零 Electron 依赖的静态扫描器，提取 `conversation.view`、`sidebar.right.pane.tab`、`header.actions`、`workbenchFeatures` |
| `src/main/ipcHandlers/dshHost/sessionExtensionScanner.test.ts` | 静态扫描器单测（覆盖多视图、引号变体、资源页排除、声明字段优先等） |
| `src/main/libs/dsh/sessionExtensionRegistry.ts` | 主进程三层目录合并、指纹计算、纯展示 `kv` 缓存与变更广播 |
| `src/main/libs/dsh/sessionExtensionRegistry.test.ts` | 注册表合并优先级、指纹失效、去重、未归属顶栏动作聚合单测 |
| `src/renderer/services/dshSessionExtensions.ts` | 设置持久化、从 `developerModeEnabled` 无感迁移、IPC 订阅封装 |
| `src/renderer/services/dshSessionExtensions.test.ts` | 设置清洗、一次性迁移、幂等性单测 |
| `src/renderer/components/dsh/DshSessionExtensionsModal.tsx` | 「插件 → `···` → 会话扩展视图」配置弹窗 |
| `src/renderer/components/cowork/sessionExtensionViewModel.ts` | 顶栏宽/中/窄三档布局计算、槽位预算、临时激活态、Pin 切换与视图回退纯函数 |
| `src/renderer/components/cowork/sessionExtensionViewModel.test.ts` | 布局状态机、Pin FIFO、回退与零干扰条件单测 |
| `src/renderer/components/cowork/useSessionExtensions.ts` | 渲染层 Hook，收敛设置/目录订阅与视图/工作台打开逻辑 |
| `src/renderer/components/cowork/SessionHeaderExtensionBar.tsx` | 统一的自适应会话扩展条与分组溢出 Popover |

### 修改文件

| 文件路径 | 改动摘要 |
|---|---|
| `src/main/ipcHandlers/dshHost/pluginClassification.ts` | 在 `DshEnrichedPluginEntry` 增加 `sessionCapabilities`，调用 `sessionExtensionScanner` |
| `src/main/ipcHandlers/dshHost/handlers.ts` | 注册 `SessionExtensionIpc.List`，并在插件变更时触发 `SessionExtensionRegistry` 刷新 |
| `src/main/ipcHandlers/dshHost/workbenchHandlers.ts` | 支持校验冷启动 `tabId`（对照 `SessionExtensionRegistry` 与当前启用状态） |
| `src/main/libs/dsh/dshWorkbench.ts` | 允许已鉴权 `tabId` 参与冷启动导航；监听 `SessionExtensionIpc.RuntimeCatalog` 回传给注册表 |
| `src/main/libs/dsh/workbenchPolicy.ts` | 新增 `sanitizeRuntimeSessionCatalog` 清洗与数量/长度/正则校验（补单测） |
| `src/main/libs/dsh/dshBootstrap.ts` | 实例化并管理 `SessionExtensionRegistry` 生命周期与 Host 变更订阅 |
| `src/main/dshWorkbenchPreload.ts` | 在同源 `isMainFrame` 校验下转发 `SessionExtensionIpc.RuntimeCatalog` |
| `src/main/main.ts` | 在 `will-attach-webview`（仅 `isDshEmbedWebview`）挂载 `dshEmbedCatalogPreload`；在 `did-attach-webview` 校验并转发快照 |
| `src/main/preload.ts` 与 `src/renderer/types/electron.d.ts` | 在 `window.electron.dshHost` 下暴露 `listSessionExtensions` 与 `onSessionExtensionsChanged` |
| `vite.config.ts` | 注册 `src/main/dshEmbedCatalogPreload.ts` 构建入口（紧邻 `dshWorkbenchPreload.ts`） |
| `dsh-bundles/lobsterai-host/plugins/embed-shell/client.js` | 移除 `ALLOWED_SESSION_VIEWS` 硬编码，支持任意已注册非 `chat` 视图；修正超时 `missing` 状态；上报 `RuntimeCatalog` |
| `dsh-bundles/lobsterai-host/plugins/workbench/client.js` | 订阅相关 Slot 与 `locale`，上报 `RuntimeCatalog` |
| `src/renderer/components/dsh/DshPluginEcosystemView.tsx` | `···` 菜单新增「会话扩展视图」入口与状态圆点，挂载 `DshSessionExtensionsModal` |
| `src/renderer/components/dsh/DshWorkbenchButton.tsx` | 导出可复用的 `DshWorkbenchOverlay` 并支持传入 `initialTabId`，保留 `DshWorkbenchHistoryButton` |
| `src/renderer/components/cowork/DshSessionObservabilityView.tsx` | 通用化为支持任意 `view: string` 的 `DshSessionViewHost`，增加 `missing` 状态与「在完整工作台打开」回退按钮 |
| `src/renderer/components/cowork/sessionObservability.ts` | 保留 `extractDshSessionId`、`resolveObservabilitySessionId`、`buildDshSessionViewUrl`，将 `view` 类型放宽为 `string`（同步更新 `sessionObservability.test.ts`） |
| `src/renderer/components/cowork/CoworkSessionDetail.tsx` | 接入 `useSessionExtensions`、`SessionHeaderExtensionBar` 与 `DshSessionViewHost`；移除旧 `developerModeEnabled` 与静态三段 Tab |
| `src/renderer/components/Settings.tsx` 与 `src/renderer/components/settings/GeneralSettingsSection.tsx` | 移除「通用 → 开发者模式」UI 行与状态接线 |
| `src/renderer/services/i18n.ts` | 新增中英文文案并更新 `dshWorkbenchHint` |
| `src/renderer/config.ts` | 标注 `developerModeEnabled` 为已废弃兼容字段（保留读取用于迁移） |

> 注：二期单容器收敛（`WebContentsView` + 帧冻结避让）将在一期验收稳定后另起独立变更，不混入上述改动范围。

---

## 7. 验收标准

### 7.1 分阶段实施与回退

| 阶段 | 交付内容 | 回退方式 |
|---|---|---|
| **Step 1 · 开关迁移与顶栏统一** | 新配置模型与迁移、移除通用设置「开发者模式」、「插件 → `···`」弹窗、`SessionHeaderExtensionBar`（先接内置视图与现有工作台） | 恢复 `developerModeEnabled` 入口与旧按钮渲染，不影响用户会话与插件数据 |
| **Step 2 · 静态扫描与动态 `conversation.view`** | `sessionExtensionScanner`、`SessionExtensionRegistry`（L1+L2）、解除 `embed-shell` 白名单与 `missing` 修正、`DshSessionViewHost` 通用化 | 保留 `DEFAULT_DSH_SESSION_EXTENSION_SETTINGS` 与内置视图通路；静态扫描异常时退回仅内置视图 |
| **Step 3 · 运行时校准与冷启动直达** | `dshEmbedCatalogPreload`、`RuntimeCatalog` 回传与 `kv` 展示缓存、冷启动 `tabId` 直达、图钉 Pin 持久化 | 清空 `kv` 缓存并忽略 `RuntimeCatalog` 回执，退回静态预扫描 + 手动选择工作台标签 |
| **Step 4 · 单容器收敛（二期，可选）** | 合并 `<webview>` 与 `WebContentsView`，引入 `capturePage` 帧冻结浮层避让 | 保持一期 `<webview>` 内嵌模式作为配置开关回退 |

### 7.2 功能验收清单

- [ ] 新用户/未装会话级插件且未开轨迹统计时，对话顶栏右上角无拼图图标和视图切换条，且不产生任何 DSH `<webview>` 或 `WebContentsView` 进程。
- [ ] 「设置 → 通用」中不再出现「开发者模式」；旧版 `developerModeEnabled: true` 升级后自动开启轨迹与统计且仅迁移一次（手动关闭后重启不再被重新打开）。
- [ ] 「设置 → 插件 → `···` → 会话扩展视图」开关切换后立即生效，无需重启 DSH 引擎，菜单项状态圆点同步更新。
- [ ] 在仅开启轨迹/统计时，顶栏显示 `[对话 | 轨迹 | 统计]`，不出现多余空触发器；`SessionLiveTelemetryPill` 的「查看详细统计 →」在开启统计时可正常跳转。
- [ ] 安装并启用注册了 `conversation.view`（如 `dsh-context`）的插件后，冷启动即可在顶栏看到对应视图，点击可在对话内容区原地渲染；切换语言或触发运行时校准后显示正确的本地化名称。
- [ ] 安装并启用注册了 `sidebar.right.pane.tab`（如 Game Studio 游戏墙）的插件后，在未启动过工作台的冷状态下点击顶栏菜单对应条目，可直接打开当前会话并自动定位到目标右栏标签；目标标签不存在时展示 `dshWorkbenchTabMissing` 提示。
- [ ] 安装并启用注册了 `conversation.session.header.actions` / `.utilities` 的插件后，顶栏扩展菜单中明确展示对应操作入口，点击进入当前会话完整工作台。
- [ ] 存在 3 个及以上扩展视图时，宽列最多直出 2 个扩展视图、中列最多 1 个、窄列（`< 560px`）折叠为单个下拉触发器；打开产物面板或缩放窗口不出现标题挤压或换行。
- [ ] 通过图钉图标固定/取消固定视图后，顶栏顺序立即更新并在重启后保持；超过 2 项时按 FIFO 替换最早固定项；点击溢出视图可临时高亮展示并在切回 `对话` 后恢复。
- [ ] 请求不存在或已加载失败的 `conversation.view` 时，不再静默展示白屏或普通聊天，而是展示可重试/打开工作台/返回对话的错误态。
- [ ] 停用/卸载正在查看的插件视图、打开会话搜索、导出图片或切换会话时，均自动安全切回 `对话`。
- [ ] 扩展 Popover、`SessionContextPopover`、设置弹窗等原生浮层在展开 `conversation.view` 时均不被遮挡。
- [ ] 恶意/异常插件标签（含控制字符、超长文本、非法 `id`）均被 `sanitizeRuntimeSessionCatalog` 清洗或丢弃；`<webview>` 无法访问 `window.electron` 或发送非白名单 IPC。

### 7.3 工程验证命令（实现完成后执行）

```bash
# 1. 相关 Vitest 单元测试
npm test -- sessionExtension workbenchPolicy workbenchHandlers pluginClassification sessionObservability dshHost

# 2. 渲染层与共享层类型检查
npx tsc

# 3. 主进程与 preload 类型检查及编译
npm run compile:electron

# 4. 变更文件 ESLint（零错误零警告）
npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored <touched-files>

# 5. DSH bundle 与升级护栏检查（涉及 dsh-bundles/lobsterai-host）
npm run dsh:upgrade-check
npm run dsh:runtime:verify
```

并在 `npm run electron:dev:dsh` 中完成真实桌面窗口手测（无插件零干扰态、旧配置迁移、轨迹/统计切换、多插件扩展与窄屏折叠、冷启动一步直达右栏标签、安全隔离与浮层叠放）。
