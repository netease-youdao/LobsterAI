# 工作台统一右侧栏（DSH Sidebar Right + 受信任槽位投影）设计文档

2026-12-29 · 方案设计 · 基线 `release/2026.12.28` · DSH `0.4.0-rc.1` · 承接 [整窗 DSH 工作台设计文档](2026-12-24-full-window-workbench-design.md)

**以 DSH 原生 `sidebarRight`（DockKit）作为工作台唯一的右侧栏壳层，按信任边界与复用成本分层承载龙虾现有 Artifact 能力与第三方插件，彻底消除「两套右栏互斥切换」的割裂体验。**

---

## 2026-12-29 实现与验证说明

- 首页和历史会话共用 `ArtifactNewTabContent`。文档、演示文稿、文件、浏览器的位置固定，下方显示新建终端和 Shell 选择器。首页常用区和「更多工具」均隐藏依赖会话的插件。进入已绑定且允许使用插件的会话后，展示 DSH 实际注册的右栏插件。点击后在当前会话打开，保留草稿，不创建任务或发送消息。
- 展开首页面板、查看可选 Shell 和调整固定项都不创建历史任务。查看 Shell 时可复用首页的 DSH 空白草稿。用户主动启动终端时，主进程核对账号、智能体、工作目录和草稿归属，绑定一个本地任务。保留未发送的草稿，不调用模型。首条消息沿用这个任务。
- 普通首页在首条消息发送成功后交接。先打开终端时，在绑定任务后交接。`adoptHomeTabs` 保留文件、浏览器和选中状态。账号切换、发送失败和已关闭的首页面板不交接。
- 绑定后由 DSH 管理标签、分栏和全屏。主窗口保留会话动作和草稿，旧面板不再同时显示。复用 `ArtifactTabBody` 和原有编辑器。
- 「更多工具」中的图钉可将工具移到常用区，点击常用区的图钉可移回菜单。插件默认显示前两个。手动调整插件后按插件 ID 记住选择，暂不可用的入口不显示，恢复后沿用原选择。固定偏好按账号保存在本机，首页、会话和分屏共享。
- Git 探测只更新底部的分支与变更文件数，点击目录打开系统文件夹，点击变更查看当前会话的工作区差异。首页未绑定会话时只展示状态。
- 普通模式复用桌面栏宽。首次进入工作台用桌面当前宽度初始化 DSH 的布局，拖动分隔线结束后把最终宽度传回首页。切换动画和全屏宽度不覆盖用户偏好。DSH 0.4 的布局控制器通过 `panels.setRightbar` 调整列宽，升级时需要跑首次发送和拖动回归，确认该方法仍可用。
- 工作台插件位于 `dsh-bundles/lobsterai-host/plugins/right-sidebar/client.js`。引导页由桌面受信任视图渲染。目录、文档模型、回调和搜索结果留在桌面侧。DSH 使用不含路径的令牌定位标签，原生插件继续在 DSH 渲染。首次交接先打开当前标签，再后台注册其余标签。恢复已有布局时只更新回调和显示数据。
- `ArtifactPanel.tsx` 导出共享内容组件 `ArtifactTabBody`，尺寸和拖拽外壳在 `ArtifactPanelShell.tsx`。受信任页面入口为 `src/renderer/artifactSurface.tsx`。保留 `LOBSTERAI_UNIFIED_RIGHTBAR_DISABLE=1` 应急开关，关闭投影时也使用同一内容组件。
- 历史任务确认会话后只预热一个空的受信任视图，等待实际可见的槽位获得授权再展示内容。编辑器和文档状态按需加载。引导页在主窗口按文件身份去重，传递名称、路径和本地服务 URL 等必要信息，不携带文档正文和内嵌媒体。搜索结果的文件 ID 保持指向原始会话。新回复更新同一文件时重新绑定已有标签。
- 预热导航禁止主动获取焦点。引导页在会话注册乱序时有限次重试。分别监控 preload 就绪和组件挂载，失效时仅对当前可见、账号和会话仍匹配的槽位自动重建一次。30 秒内再次失败时由用户手动重试。过期卸载事件不影响新实例。
- 工作台的语言、主题和输入区实际颜色传入内容视图，覆盖自定义皮肤。非工作台会话和按格式停用工作台时沿用同一内容组件。关闭工作台前后都要验证文件持久化与撤销链。
- 恢复含浏览器标签的历史时，子框架也会触发 Electron 的 `did-start-loading`。工作台仅在主框架更换文档、宿主进程退出或窗口关闭时释放。切换阶段不在主窗口重复创建网页和编辑器。应急停用工作台时，桌面只可重新显示同一账号、同一会话、同一标签和路径的在用表格或演示文稿编辑器。重新挂载或切换账号时解除绑定。
- 本地媒体通过 `localfile://local` 展示，新增来源限于图片和媒体。图片编辑操作仅接受主窗口或已授权会话中正在编辑图片的视图主框架。网页、DSH 插件和其他任务不能借用图片编辑权限。图片编辑请求和使用统计沿用主窗口的会话检查、授权设置与发送路径。浏览器注释区分尚在回传的新增批次和已从草稿中删除的批次。
- 专项测试见 [统一右栏 Electron 回归](../../../scripts/dsh-workbench/unified-artifact.cjs) 和 [运行说明](../../../scripts/dsh-workbench/README.md)。`unified-artifact` 检查首次发送和历史恢复，`unified-artifact-history` 从无预览记录的历史任务开始，可设置应急开关验证降级。[`artifact-history`](../../../scripts/dsh-workbench/artifact-history.cjs) 记录首页返回历史后的展开、热切换、崩溃恢复和应用重启。可用两条各八轮的长对话验证空闲视图回收。[`artifact-formats`](../../../scripts/dsh-workbench/artifact-formats.cjs) 测试各类内容交互和跨任务隔离。下文的 U1–U8 为放行标准，不能从单次专项测试推断全平台、全部插件和性能达标。第三阶段的只读预览原生化、G2 输入区布局和删除应急开关仍按各自放行条件评估。

---

## 1. 概述

### 1.1 问题与背景

当前工作台模式下，右侧区域存在两套互相竞争的面板体系：

1. **龙虾主窗口 `ArtifactPanel`**（Electron 主渲染进程，React 18 + Redux，[ArtifactPanel.tsx](../../../src/renderer/components/artifacts/ArtifactPanel.tsx)）：承载 Word/Excel/PPT 原位编辑、Markdown WYSIWYG、PDF 阅读、HTML 本地预览与站点部署分享、图片编辑、内嵌浏览器与页面标注、AgentBrowser（凭证/Passkey）、终端、侧边聊天（SideChat）、子智能体、工作区文件树与 Git Diff，以及新标签页（OmniBar 搜索与快捷新建）。
2. **DSH 原生 `sidebarRight`**（DSH 沙箱 `WebContentsView`，React 19 + DockKit，[@deepseek-ai/dsh-client-ui-sidebar-right](../../../vendor/dsh-runtime/current/node_modules/@deepseek-ai/dsh-client-ui-sidebar-right/README.zh.md)）：承载所有第三方与生态插件的右栏页面（如 `dsh-context` 上下文、Game Studio、OpenPencil、Better Sidebar、Darkline PDF 等）。

当前通过「互斥切换」衔接两套系统：用户在龙虾新标签页点击 [WorkbenchArtifactTools.tsx](../../../src/renderer/components/dsh/WorkbenchArtifactTools.tsx) → [workbench/client.js](../../../dsh-bundles/lobsterai-host/plugins/workbench/client.js) 打开 `ctx.sidebarRight.openTab(...)` → [product-shell/client.js](../../../dsh-bundles/lobsterai-host/plugins/product-shell/client.js) 监听到 `data-sidebar-right-open` 后发送 `pluginPanelOpen: true` → [WorkbenchPreview.tsx](../../../src/renderer/components/dsh/WorkbenchPreview.tsx) 调用 `dispatch(closePanel)` 关闭龙虾 `ArtifactPanel`。这一过渡实现暴露出四个结构性问题：

- **界面割裂与双开关**：点击插件后右侧突然切换成风格、控件与逻辑迥异的 DSH 原生右栏；会话顶栏仍露出龙虾的 `lob-preview` 展开按钮，与 DSH 原生折叠按钮并存。
- **无法同栏共存与分屏**：龙虾已打开的 Word、HTML 预览、浏览器、SideChat 等标签页与第三方插件标签页分属两套体系，无法在同一个标签栏内切换、拖拽重排或左右分屏。
- **两套新标签页**：在龙虾右栏点 `+` 进入 `ArtifactNewTabContent`，在 DSH 右栏点 `+` 进入 DSH 默认引导页，入口重复且不一致。
- **底部几何截断与对齐错位**：主窗口底部的 `CoworkPromptInput` 占满会话区域底部，[WorkbenchPreview.tsx](../../../src/renderer/components/dsh/WorkbenchPreview.tsx) 将 `WebContentsView` 底边裁至 `bottom = edge - column.top`。当 DSH 原生右栏展开时，右栏底部被输入框截断，且下方输入框依然全宽居中，与被右栏挤窄的对话区错位。

### 1.2 架构决策与方案对比

| 方案 | 核心思路 | 安全边界 | 插件生态兼容性 | 研发与维护成本 | 结论 |
| --- | --- | --- | --- | --- | --- |
| **方案 A：反向吞并** | 保留龙虾 `ArtifactPanel` 为唯一右栏，另开独立 DSH 子视图嵌入插件 Tab | 维持现状 | **差**：主对话工具卡调用 `ctx.sidebarRight.openTab/openResource`、画布内存态与浮窗强绑定同一 DSH 客户端实例，双实例导致联动断裂且内存翻倍 | 中高（持续适配插件联动） | 否决 |
| **方案 B：全量重写** | 弃用旧 `ArtifactPanel`，将所有现有渲染器/编辑器重写为 DSH React 19 前端插件 | **严重破坏**：DSH 客户端与第三方插件同源同上下文，不能暴露完整 `window.electron`、任意文件写、账号/部署鉴权与 Passkey | 好 | **极高**：350KB+ React 18 业务代码全量重写，且降级会话仍需保留老实现，长期双份维护 | 否决 |
| **方案 C：统一壳层 + 受信任槽位投影（本方案）** | **以 DSH `sidebarRight` 作为唯一右栏壳层**；第三方插件原生直跑，高权限/重度 React 18 能力复用 `WordPanelHost` 模式通过主进程受信任 `WebContentsView` 投影至 DSH 占位槽 | **严格保持**：第三方插件与受信任编辑器/部署/凭证物理进程隔离，DSH 仅传递几何与生命周期 | **最优**：所有未适配 DSH 插件零改动共存于同一标签栏，原生支持 DockKit 分栏、浮窗与持久化 | **低~中、渐进可控**：95% 现有业务代码通过拆壳直接复用，非工作台降级会话共用同一内容组件 | **采纳** |

本方案直接落实 [整窗 DSH 工作台设计文档](2026-12-24-full-window-workbench-design.md) FR-05（“文件、终端、浏览器、插件画布和 Office 共享右栏，支持标签切换、分屏与窗口内浮动；布局归 DSH，编辑状态和文件授权归龙虾”）与 §4.4 的架构约束。

### 1.3 设计目标与非目标

**目标：**
1. 工作台会话中**只存在一套右侧栏**（DSH `sidebarRight`），消除两套右栏互斥切换与重复开关。
2. 龙虾交付物/编辑器（Word、Excel、PPT、HTML、Markdown、PDF、Browser、AgentBrowser、SideChat、文件树等）与所有 DSH 第三方插件（上下文、游戏工坊、OpenPencil、Darkline PDF 及未知插件）**在同一标签栏共存，支持切换、拖拽、左右双分屏与全屏**。
3. 统一 `+` 新标签页，同时承载龙虾 OmniBar/新建文档/常用入口与动态发现的 DSH 插件入口。
4. 零安全退化：严格维持 [dshWorkbenchPreload.ts](../../../src/main/dshWorkbenchPreload.ts) 的最小权限面，不向 DSH 页面暴露 `window.electron`、本地文件写入、账号密钥、部署分享鉴权或浏览器凭证。
5. 业务代码零分叉：非工作台会话（远程托管、历史恢复、审批回退、`LOBSTERAI_WORKBENCH_DISABLE=1`）继续使用现有外框，但与工作台复用同一套内容组件。

**非目标：**
- 本期不把 `CoworkPromptInput` 的全套业务控件（模型/权限/技能/语音/审批）重写迁移进 DSH 客户端（底部全高协同见 §4.7 的两阶段策略）。
- 本期不对 `@deepseek-ai/dsh-client-ui-sidebar-right` 或 `dockkit` 引入大范围私有分叉，优先使用现有公开插槽与控制器接口。

---

## 2. 用户场景

### 场景 1：交付物与第三方插件同栏共存与分屏

- **Given** 用户在工作台会话中打开了一份 Word 文档（或 HTML 本地服务预览）。
- **When** 用户点击标签栏 `+` 号打开「上下文（Context）」或「游戏工坊」插件，随后点击分栏按钮或拖拽标签进行左右分屏。
- **Then** Word 文档与插件页共存在同一条标签栏中，不关闭原有文档、不触发界面跳变；左右分屏时左侧保持 Word 可编辑状态，右侧实时展示插件画布；切换标签或收起再展开后，文档编辑态与撤销栈完整保留。

### 场景 2：统一新标签页（引导页）发起搜索、新建或打开插件

- **Given** 右侧栏收起或处于空白状态。
- **When** 用户点击右上角唯一的右栏展开按钮（或按快捷键 / 在右栏点 `+`）。
- **Then** 右栏打开统一的龙虾新标签页，提供 OmniBar（检索当前会话文件、知识库或输入 URL）、新建 Word/PPT/Excel/Markdown、文件、浏览器、侧聊入口，以及下方按 DSH 注册顺序动态展示的插件入口；点击任意入口都在当前格内原位替换新标签页。

### 场景 3：未保存编辑关闭拦截与异常恢复

- **Given** 用户在统一右栏中修改了 Word/Excel/PPT/Markdown 文档且尚未保存。
- **When** 用户点击该标签关闭按钮、中键关闭标签、点击菜单「关闭其他」或关闭应用窗口。
- **Then** 标签不会静默销毁；系统保留该标签并弹出受信任的「保存 / 放弃 / 取消」确认对话框。选择取消则保持原状继续编辑；选择保存或放弃后完成落盘/清理并关闭标签。若进程异常退出，重开时仍可通过 `OfficeFileStore` 草稿恢复。

### 场景 4：对话中点击工具卡、文件链接或触发自动预览

- **Given** Agent 在对话中生成了 `.docx`/`.xlsx`/`.pptx`/`.html`/`.md`/`.pdf` 文件或调用了第三方插件（如 OpenPencil/Game Studio）生成工具卡。
- **When** 用户点击对话中的文件链接/交付卡，或触发自动预览，或点击插件工具卡。
- **Then** 所有目标均在当前唯一的右侧栏中打开或聚焦已有标签；受信任文档由龙虾对应编辑器接管，第三方插件资源由插件自身接管，均无需切换面板系统。

### 场景 5：右键菜单、分屏拖拽、浮窗与全屏交互

- **Given** 右侧栏正在展示受信任编辑器（如 Word 或 Excel）。
- **When** 用户右键点击标签打开上下文菜单、拖动标签准备分屏、将另一个 DSH 插件页拖成浮窗覆盖在上方，或点击全屏按钮展开右栏。
- **Then** 菜单、拖拽落区预览与浮窗均不被原生子视图遮挡（编辑器自动以静帧占位，手势结束后毫秒级恢复可编辑态）；进入全屏时底部输入框自动收起，右栏贯通窗口全高，同时提供随时展开输入框的控件。

### 场景 6：切换账号、插件卸载与回退降级

- **Given** 用户切换登录账号、停用某个第三方插件，或打开不支持工作台的旧会话/远程托管会话。
- **When** 账号状态变更或进入降级会话。
- **Then** 切账号前先检查未保存编辑，随后立即撤销所有旧 `slotToken`、释放受信任视图与文件句柄，禁止跨账号泄露画面或静帧；插件停用后其余龙虾标签正常使用；降级会话平滑使用现有 `ArtifactPanel` 外框，不丢失已有预览标签。

---

## 3. 功能需求

| 编号 | 需求 | 实现边界 |
| --- | --- | --- |
| FR-01 唯一右栏壳层 | 工作台会话只保留 DSH `sidebarRight` 一套右栏，右上角只保留一个展开/收起按钮，视觉风格与龙虾浅色/深色/皮肤保持一致 | 取消工作台下主窗口 `ArtifactPanel` 弹出及 `pluginPanelOpen → closePanel` 互斥逻辑；在 `product-shell` 对齐 DSH 右栏样式 token |
| FR-02 统一新标签页 | `+` 号与空展开默认进入统一的新标签页，包含龙虾 OmniBar/新建文档/核心工具及全部动态注册的 DSH 插件入口 | 通过 `sidebar.right.tab.guide`（chain 席位）替换默认引导页；插件列表直读 `ctx.sidebarRightTabs.guide()`，废弃 `WorkbenchArtifactTools` 的跨进程搬运 |
| FR-03 三层内容承载 | 第三方插件原生运行；高权限/React 18 龙虾能力通过受信任槽位承载；文档级操作（分享/部署/保存到桌面）在受信任层完成 | DSH 占位壳仅持有展示元信息与几何同步，绝不触碰本地文件写入、账号 Token 或 `window.electron` |
| FR-04 同栏共存与双分屏 | 龙虾标签与第三方插件标签可在同一格切换、拖拽排序，并支持左右两格任意组合分屏（含双受信任槽位并排） | 利用 DockKit 最多 2 格约束，主进程最多并行投影 2 个受信任视图槽位（复用 `WordPanelHost`、`AgentBrowserHost` 与最多 2 个 `ArtifactSurfaceHost`） |
| FR-05 z-order 防遮挡 | 任何 DSH 菜单、弹窗、分屏拖拽落区、浮窗或主窗口全局弹层出现时，不得被受信任 `WebContentsView` 遮挡 | 泛化 `observeWordPanelBounds` 5 点命中检测 + `capturePage({ stayHidden: true })` 静帧占位，手势/遮挡解除后自动恢复 |
| FR-06 未保存关闭拦截 | 含未保存编辑的受信任标签关闭、替换或批量关闭时必须先经用户确认 | 注册 `ctx.sidebarRight.registerCloseHandler`，脏态同步抛错保留标签，由主进程弹出受信任确认框后再驱动 `ctx.sidebarRight.close(tabId)` |
| FR-07 底部输入区协同 | 右栏普通展开时底部 `CoworkPromptInput` 对齐左侧对话列宽度；全屏态自动隐藏输入区使右栏贯通全高并可随时唤回 | 阶段 1–2 采用左列对齐 + 全屏全高（G1）；终局随输入区接入 DSH 槽位后默认态亦贯通全高（G2） |
| FR-08 降级与安全回退 | 降级会话保留原版 `ArtifactPanel`；提供环境变量开关一键回退至双右栏旧逻辑 | `ArtifactPanel` 拆壳后外框与内容分离，降级与工作台共用内容层；支持 `LOBSTERAI_UNIFIED_RIGHTBAR_DISABLE=1` 回退 |

---

## 4. 实现方案

### 4.1 总体分层架构与进程拓扑

```mermaid
flowchart TB
  subgraph MainWindow["Electron 主窗口 (BrowserWindow · React 18 · 受信任)"]
    LeftNav["左侧智能体/会话导航"]
    PromptInput["底部 CoworkPromptInput / 审批 / 模型权限弹层"]
    Dialogs["全局受信任弹窗 (分享/部署/未保存确认/设置)"]
  end

  subgraph DshView["DSH 工作台子视图 (WebContentsView · React 19 · 沙箱不可信)"]
    Chat["DSH 主对话流 & 工具卡"]
    RightShell["DSH sidebarRight (DockKit 唯一右栏壳层)"]
    Guide["统一引导页 (sidebar.right.tab.guide)"]
    L1Tabs["L1: 第三方插件 Tab (上下文/游戏工坊/OpenPencil/PDF)"]
    L2Placeholders["L2: 龙虾占位 Tab (仅占位 div + 几何/遮挡监测 + 静帧 img)"]
    RightShell --> Guide
    RightShell --> L1Tabs
    RightShell --> L2Placeholders
  end

  subgraph MainProcess["Electron 主进程 (唯一信任根 & 坐标编排器)"]
    DshBench["DshWorkbench (dshView 边界与会话绑定)"]
    Coordinator["RightSidebarSlotCoordinator (slotToken 签发 / 坐标换算与夹紧 / 静帧调度)"]
    AuthPolicy["AccountEpoch + LibraryFileAccessPolicy + OfficeFileStore"]
    Coordinator --> AuthPolicy
    Coordinator --> DshBench
  end

  subgraph TrustedHosts["受信任内容宿主池 (独立 WebContentsView · 按需贴合占位矩形)"]
    WordHost["WordPanelHost (已有, .docx)"]
    AgentBrowser["AgentBrowserHost (已有, Agent 浏览器/Passkey)"]
    SurfaceHost["ArtifactSurfaceHost x1~2 (新增, Excel/PPT/HTML/MD/Browser/SideChat/Files)"]
  end

  L2Placeholders -- "窄 IPC: slotToken + 视口内 bounds / visible / occluded" --> Coordinator
  RightShell -- "窄 IPC: rightbarWidth / expanded / fullscreen" --> DshBench
  DshBench -- "对齐左列宽度 / 全屏收起输入" --> PromptInput
  Coordinator -- "windowBounds = clamp(dshView + slotRect)" --> TrustedHosts
  Coordinator -- "遮挡/拖动时 capturePage 静帧 JPEG" --> L2Placeholders
  TrustedHosts -- "AddToChat / 分享部署 / 未保存确认 / 快捷键" --> MainWindow
```

**关键原则**：
1. **单信任根**：所有文件路径、会话归属、账号有效期、编辑授权只由 Electron 主进程校验并签发给受信任宿主，DSH 页面永不持有文件读写或业务鉴权能力。
2. **坐标单一来源**：DSH 占位节点只上报相对于自身视口的矩形；主进程叠加 `dshView` 当前 bounds 并夹紧在当前可见右栏区域内，彻底阻断越界遮盖主窗口导航或系统标题栏的可能。
3. **不重复造轮子**：直接复用生产环境已验证的 `WordPanelHost`（[wordPanel/handlers.ts](../../../src/main/ipcHandlers/wordPanel/handlers.ts)）、`AgentBrowserHost`（[agentBrowserHost.ts](../../../src/main/libs/agentBrowserHost.ts)）、`observeWordPanelBounds`（[wordPanelBounds.ts](../../../src/renderer/services/office/word/wordPanelBounds.ts)）与 `coverPreview` 静帧占位模式。

### 4.2 三层内容归属与 Tab Kind 映射表

将现有 [ArtifactPanel.tsx](../../../src/renderer/components/artifacts/ArtifactPanel.tsx) 与 DSH 插件的所有能力按三层划分如下：

| 层级 | 功能/内容类型 | DSH `kind` / 注册 `id` | `priority` / `patterns` | `multiple` / `keepMounted` | 实际承载宿主 |
| --- | --- | --- | --- | --- | --- |
| **引导页** | 统一新标签页（OmniBar + 新建文档 + 快捷工具 + 全部插件入口） | `sidebar.right.tab.guide`（chain 替换） | 链首生效 | 单格单例（沿用 DSH 规则） | DSH `product-shell` + 主进程受限检索/新建动作桥接 |
| **L1（DSH 原生）** | 第三方与生态插件（上下文、Game Studio、OpenPencil、Darkline PDF 等） | 插件自身注册 | 插件自身声明 | 插件自身声明 | DSH `sidebarRight` 原生直跑 |
| **L1（阶段 3 可选原生化）** | 纯只读代码、纯文本、静态图片、基础终端 | DSH 内置 `text` / `terminal` | `fallback` / `builtin` | 沿用 DSH 默认 | 阶段 1–2 先走 L2 保持分享/划词一致；阶段 3 按需评估切原生 |
| **L2（受信任槽位）** | Word 原位编辑（`.docx`） | `lobster-word` / `@lobsterai/tab-word` | `extension` / `['*.docx']` | `multiple: false`, `keepMounted: true` | **直接复用 `WordPanelHost`** |
| **L2（受信任槽位）** | Excel / PPT 原位编辑（`.xlsx`, `.pptx`） | `lobster-office` / `@lobsterai/tab-office` | `extension` / `['*.xlsx', '*.pptx']` | `multiple: false`, `keepMounted: true` | `ArtifactSurfaceHost`（保留 `OfficeFileStore` 锁与 Agent MCP 协作） |
| **L2（受信任槽位）** | AgentBrowser（含 Passkey & 凭证登录） | `lobster-agent-browser` | 页类型（按 kind 打开） | `multiple: false`, `keepMounted: true` | **直接复用 `AgentBrowserHost`** |
| **L2（受信任槽位）** | 通用交付物预览与编辑（HTML/本地服务+部署、Markdown WYSIWYG、PDF、SVG、Mermaid、图片编辑、视频、代码、Git Diff） | `lobster-artifact` / `@lobsterai/tab-artifact` | 资源/内容打开（由主进程签发 `slotToken`） | `multiple: true`, `keepMounted: false`（编辑态动态保活） | `ArtifactSurfaceHost` |
| **L2（受信任槽位）** | 龙虾内嵌浏览器（`<webview>` + 多标注 Batch + 划词加入对话） | `lobster-browser` | 页类型（可多标签） | `multiple: true`, `keepMounted: true` | `ArtifactSurfaceHost` |
| **L2（受信任槽位）** | 工作区文件浏览器、侧边聊天（SideChat）、子智能体（Subagents）、用户附件、龙虾终端 | `lobster-files` / `lobster-sidechat` / `lobster-subagents` / `lobster-attachment` / `lobster-terminal` | 页类型 | `multiple: false`, `keepMounted: true`（SideChat/Terminal） | `ArtifactSurfaceHost` |

> **关于 `dsh-client-ui-sidebar-documentpreview` 与 `dsh-client-ui-sidebar-files` 的冲突处理**：
> 龙虾在 `product-shell` 中用 `priority: 'extension'` 注册 `.docx`/`.xlsx`/`.pptx`（及需要龙虾分享/部署能力的资源），依据 DSH `tab-registry.ts` 的既定优先级规则（`extension > builtin > fallback`），会自动接管对话或插件文件树中点击的对应文件链接，无需修改 DSH 核心代码；若用户主动安装了更高特异性的第三方渲染器（如 `dsh-darkline-pdf`），可按配置或默认扩展顺序协同工作。

### 4.3 DSH 右栏扩展接线（`product-shell`）

新增独立子模块 `dsh-bundles/lobsterai-host/plugins/product-shell/right-sidebar.js`（避免继续膨胀 [product-shell/client.js](../../../dsh-bundles/lobsterai-host/plugins/product-shell/client.js)），由 `product-shell` 在统一右栏启用时加载：

1. **移除双右栏互斥逻辑**：
   - 不再在 `conversation.session.header.corner` 覆盖 DSH 原生展开按钮（或将其样式覆写为龙虾 `ArtifactPanelIcon`，直接调用 `ctx.sidebarRight.toggleExpanded()`），确保右上角**永远只有一个右栏开关**。
   - 不再在 `MutationObserver` 中因为 `data-sidebar-right-open` 发送 `pluginPanelOpen: true` 去关闭主窗口面板；改为上报结构化布局状态 `{ expanded, fullscreen, rightbarWidth }`。
   - 保留 `CoworkUiEvent.ShortcutToggleArtifacts`（如 `Cmd/Ctrl+Shift+B` 等快捷键）通过主进程桥接直接调用 `ctx.sidebarRight.toggleExpanded()`。

2. **统一引导页（`sidebar.right.tab.guide`）**：
   - 注册 `sidebar.right.tab.guide` chain 入口，接管默认指南针引导页：
     - **受限搜索与新建动作**：引导页内的 OmniBar 输入文本通过受限通道发给主进程做会话交付物 / 本地知识库模糊检索，主进程仅返回脱敏展示项 `{ itemToken, kind, title, subtitle, iconKind }`（**不回传原始本地绝对路径**）；用户点击某项或点击「新建 Word/PPT/Excel/MD」「打开文件/浏览器/侧聊」时，向主进程发送带 `itemToken` 的打开请求，由主进程校验权限后签发 `slotToken` 并驱动 `ctx.sidebarRight.openTab` / `openContent` 原位替换引导页（`replaceTab: true`）。
     - **插件入口区**：直接订阅 `ctx.sidebarRightTabs.guide()`（排除龙虾自身注册的重复条目，保留第三方与生态插件如上下文、游戏工坊、Better Sidebar 等），点击直接调用 `tab.actions.openTab(entry.kind, { replaceTab: true }); tab.actions.close()`。
     - **视觉对齐**：所有项目共用 `artifactNewTabModel.ts` 的常用入口布局，支持浅色、深色与 AI 皮肤变量。

3. **占位 Tab 组件（`TrustedSlotBody`）与实时标题（`sidebar.right.pane.tab.title`）**：
   - 每个 L2 类型在 `sidebar.right.pane.tab` 注册共用组件 `TrustedSlotBody`：
     - 从 `useTabInfo()` 读取 `{ sidebar, panel, tab }`，提取 `tab.id`、`tab.visible`、`panel.id`、`panel.isFloating`、`tab.navigation.params.slotToken` 与 `tab.signal`。
     - 挂载与 `observeWordPanelBounds` 同源的 `observeSlotBounds(el, callback)`：
       - `ResizeObserver` + `MutationObserver` + 动画帧追踪；
       - 扣除 DockKit 垂直分隔条热区（`[data-dockkit-divider]` / `[role="separator"]`）；
       - 检测所有可能遮挡的浮层（`[role="menu"]`、`[role="dialog"]`、`[aria-modal="true"]`、DockKit 拖拽落区 `[data-dockkit-dropzone]`、以及其他比当前面板更高 z-index 的 `[data-dockkit-float]`）；
       - 执行四角 + 中心 5 点 `document.elementFromPoint` 命中验证；任一点被遮挡或 `tab.visible === false` 即立即上报 `bounds: null`。
     - 收到主进程下发的静帧 `snapshotDataUrl` 时，渲染 `<img src={snapshot} aria-hidden="true" />` 铺满占位容器，避免遮挡/拖动期间出现白块闪烁。
     - 通过 `tab.actions.bindCommands({ refresh })` 把 DSH 刷新快捷键转发给受信任槽位，执行内容刷新而非重载页面。
     - 通过 `sidebar.right.pane.tab.title` 订阅主进程推送的只读元信息 `{ title, dirty, iconKind }`，在标签胶囊上实时显示文件名变更与未保存圆点。

### 4.4 主进程槽位编排器（`RightSidebarSlotCoordinator`）

新增独立模块 `src/main/libs/dsh/rightSidebarSlotCoordinator.ts`，负责统筹所有 L2 受信任槽位的生命周期、鉴权与窗口几何：

1. **零信任令牌签发（`slotToken`）**：
   - 任何受信任标签只能由受信任路径创建（主窗口发起新建/打开、对话中经主进程校验的物理点击交付链接、统一引导页经主进程校验的 `itemToken`、或 Agent 自动预览事件）。
   - 主进程生成不可预测的 UUID `slotToken`，在内存表记录：
     ```ts
     interface AuthorizedSlotRecord {
       readonly slotToken: string;
       readonly accountEpoch: number;
       readonly coworkSessionId: string;
       readonly dshSessionId: string;
       readonly kind: TrustedRightSidebarKind;
       readonly descriptor: TrustedSlotDescriptor; // 仅存主进程：文件路径/Artifact ID/浏览器 Tab ID 等
       readonly accessLease?: LibraryFileAccessLease;
       tabId?: string;
       occurrenceId?: string;
       dirty: boolean;
       hostSlotKey?: string; // 当前绑定的受信任 WebContentsView 标识
     }
     ```
   - 下发给 DSH 的 `openContent` / `openTab` 参数**仅包含 `{ slotToken, initialTitle, iconKind }`**，不携带本地绝对路径、凭据或内部 Artifact 原始内容。
   - **刷新恢复**：DSH `localStorage` 持久化布局在刷新后重挂载旧 `slotToken` 时，若主进程中该 `slotToken` 已失效或不属于当前 `accountEpoch`/`sessionId`，主进程拒绝投影并返回 `expired`，占位壳自动关闭失效标签或提供只读重建提示（不静默恢复跨账号数据）。

2. **坐标换算与安全夹紧**：
   - 设 `dshViewBounds = dshWorkbench.getContentBounds()`（主窗口 DIP 坐标），`rightbarRect` 为 DSH 上报并经主进程合理性校验的右栏可见区域，`slotRect` 为 DSH 占位 div 相对于 `dshView` 视口的矩形：
     - 换算：`raw = { x: dshViewBounds.x + slotRect.x, y: dshViewBounds.y + slotRect.y, width: slotRect.width, height: slotRect.height }`；
     - 安全夹紧：`clamped = intersect(raw, dshViewBounds)`，并且校验 `clamped.x >= dshViewBounds.x`、`clamped.y >= dshViewBounds.y`、`clamped.width >= 80 && clamped.height >= 80`；
     - 同步缩放因子：`view.webContents.setZoomFactor(owner.webContents.getZoomFactor())`，按 `Math.round(v * zoom)` 设置最终物理像素 bounds（与 [wordPanel/handlers.ts](../../../src/main/ipcHandlers/wordPanel/handlers.ts#L173) 保持一致）。
   - 当 `dshView` 被隐藏（如主窗口打开设置/搜索/模型菜单触发 `cover` 或 `hide`）时，`RightSidebarSlotCoordinator` **联动隐藏所有活跃受信任槽位**，并由 `dshWorkbench` 的静帧机制统一兜底，避免受信任子视图悬空留在屏幕上。

3. **并发槽位池与双分屏支持**：
   - DockKit 产品规范明确上限为**最多左右 2 个停靠分栏**。槽位宿主分配策略如下：
     - `lobster-word` → 复用单一 `WordPanelHost`（同屏仅允许 1 个可见 Word 视图；若用户在左右两格同时打开两个 Word 文档，非活跃格保留静帧，点击聚焦时瞬间切换投影，复用现有单 Word 进程架构，不增加 HarfBuzz/WASM 内存）。
     - `lobster-agent-browser` → 复用单一 `AgentBrowserHost`（单页类型，天然唯一）。
     - 其余 L2 类型（Excel/PPT/HTML/Markdown/PDF/Browser/SideChat/Files 等）→ 交给 `ArtifactSurfaceHostPool`（**常驻 1 个预热 `ArtifactSurfaceHost`；仅当左右两格同时出现两个不同 `ArtifactSurfaceHost` 槽位时按需懒创建第 2 个实例，退出双分屏闲置 60s 后回收第 2 个实例**）。
   - 该策略保证：
     - 常规单栏或「Word + 插件」「Word + Excel」「Excel + 上下文」等高频组合只额外占用 **0~1 个**常驻渲染视图；
     - 即便「左 Excel + 右 HTML 预览」或「左 Markdown + 右 Browser」双受信任分屏也能实时并排交互。

### 4.5 z-order 遮挡与静帧占位协议

```mermaid
sequenceDiagram
  participant User as 用户
  participant DSH as DSH sidebarRight (占位壳)
  participant Coord as 主进程 RightSidebarSlotCoordinator
  participant Host as 受信任 WebContentsView

  Note over DSH,Host: 正常可见态：Host 精准贴合占位 div，直接接收键鼠与输入法
  User->>DSH: 右键标签 / 开始拖拽分屏 / 打开模态框 / 浮窗叠放
  DSH->>DSH: observeSlotBounds 5点命中失败或检测到浮层/拖拽
  DSH->>Coord: reportBounds(slotToken, bounds=null, reason="occluded")
  Coord->>Host: capturePage({ stayHidden: true })
  Host-->>Coord: JPEG 静帧 (quality=80)
  Coord->>Host: setVisible(false)
  Coord->>DSH: pushSnapshot(slotToken, dataUrl)
  DSH->>DSH: 占位 img 渲染静帧，菜单/拖拽落区/浮窗完美绘于上方
  User->>DSH: 关闭菜单 / 松手完成分屏 / 移走浮窗
  DSH->>Coord: reportBounds(slotToken, nextRect)
  Coord->>Host: setBounds(clampedWindowRect) + setVisible(true)
  Coord->>DSH: clearSnapshot(slotToken)
```

**细节保障**：
- **防闪烁时序**：若用户快速连续操作导致前一次 `capturePage` 回调晚到，使用单调递增的 `visibilityEpoch` 丢弃过期静帧；若 `bounds` 已恢复非空，严禁晚到的静帧覆盖或隐藏视图。
- **拖拽分隔条与窗口缩放**：拖动 DockKit 分栏分隔条或主窗口边缘时，优先高频同步 `setBounds`（每动画帧一次，利用 Electron 原生合成器跟随）；仅在发生 DOM 遮挡（菜单、拖拽标签预览浮层 `dropZones`、模态弹窗、浮窗重叠）时切静帧。
- **浮窗（Float）策略**：
  - 受信任 Tab 拖出为浮窗（`panel.isFloating === true`）时，允许按浮窗正文矩形继续投影；拖动浮窗标题栏/缩放角期间 `DockKit` 会在正文上盖一层透明指针捕获层，`observeSlotBounds` 自动命中遮挡并切静帧，松手回弹结束后立刻恢复可交互视图。
  - 若另一个 DSH 浮窗叠在受信任浮窗之上，5 点检测会判定被覆盖并切静帧，确保更高层级的 DSH 浮窗不会被底层受信任视图反盖。

### 4.6 未保存编辑保护与同步关闭拦截

利用 `@deepseek-ai/dsh-client-ui-sidebar-right` 已提供的 `ctx.sidebarRight.registerCloseHandler(kind, handler)` 机制（[service.ts](../../../vendor/dsh-runtime/current/node_modules/@deepseek-ai/dsh-client-ui-sidebar-right/src/client/service.ts#L352) 保证：**`handler` 同步抛错时保留标签页，不执行关闭与替换**）：

1. **脏状态单向同步**：受信任宿主（Word/Excel/PPT/Markdown 编辑器）在脏状态变化时通知主进程 → 主进程更新 `AuthorizedSlotRecord.dirty` 并仅下发 `{ slotToken, dirty: boolean }` 给 `product-shell` 内存表。
2. **关闭拦截流程**：
   - 用户触发关闭（点 `×`、中键点击、快捷键关闭、右键「关闭其他/右侧」、或 `replaceTab: true`）→ DSH 调用注册在对应 L2 `kind` 上的同步 `closeHandler(sessionId, tab)`。
   - 若 `dirtyMap.get(slotToken) === true` 且不在主进程下发的 `approvedCloseTokens` 白名单内：
     - `closeHandler` **先向主进程发送 `requestCloseConfirm(slotToken, tab.id)`，然后同步 `throw new Error('UNSAVED_CONFIRM_REQUIRED')`**。
     - DSH 立即中止此次关闭，保留原标签及编辑状态。
   - 主进程在受信任窗口弹出「保存 / 放弃修改 / 取消」对话框（同时隐藏/静帧相关槽位避免遮挡对话框）：
     - **取消**：恢复视图显示，无事发生。
     - **保存**：调用受信任编辑器的保存操作（校验外部修改冲突；若保存失败或有冲突则中止关闭并回到编辑器处理）。
     - **放弃**：调用 `OfficeFileStore.discardDraft` / 释放编辑器会话。
   - 保存或放弃成功后，主进程将 `dirty` 置为 `false` 并向 `product-shell` 下发 `forceCloseTab(sessionId, tabId, slotToken)` → `product-shell` 将 `slotToken` 加入一次性 `approvedCloseTokens` 后调用 `ctx.sidebarRight.close(tabId)` 完成关闭。
3. **应用退出与切账号兜底**：继续沿用 [officeEditing.ts](../../../src/main/office/officeEditing.ts#L88) 的 `hasUnsafeEdits()` 与草稿持续 checkpoint 机制，不因切换右栏壳层削弱任何数据安全性。

### 4.7 底部 `CoworkPromptInput` 几何协同与全高演进

Electron 的 `WebContentsView.setBounds` 严格限制为单个轴对齐矩形，且所有子 `WebContentsView` 永远绘制在主窗口 DOM 之上。因此，只要 `CoworkPromptInput` 仍渲染在主窗口底部 DOM 且 `dshView` 同时包含对话区与右栏，二者在物理几何上存在如下演进路径：

- **阶段 1–2（路径 G1，立即可落地、零输入区重构风险）**：
  1. `product-shell` 监听 DSH `ctx.layout`（或 `[data-rightbar-col]` 的 `ResizeObserver`），实时上报 `{ expanded: boolean, fullscreen: boolean, rightbarWidth: number }` 至主窗口。
  2. **普通展开态**：主窗口给 [CoworkSessionDetail.tsx](../../../src/renderer/components/cowork/CoworkSessionDetail.tsx) 的底部 `CoworkPromptInput` 容器动态设置 `paddingRight = rightbarWidth`（与左侧对话列严格对齐，彻底消除截图底部输入框横跨右栏下方的错位感）；同时右侧底部对齐区保持简洁过渡背景（不放置冲突交互）。
  3. **全屏态 / 窄窗自动全屏态**：当 `fullscreen === true` 时，主窗口自动折叠 `CoworkPromptInput`（沿用现有 `isArtifactPanelExpanded` + 右下角展开按钮逻辑），[WorkbenchPreview.tsx](../../../src/renderer/components/dsh/WorkbenchPreview.tsx) 立即将 `dshView` 的 `bottom` 设为 `0`，**右侧栏 100% 贯通窗口全高**；用户点击唤回输入框时 `bottom` 恢复为输入框高度。
  4. **原生输入模式（`nativeInput === true`）**：`dshView` 本身即向下延伸至底部，`sidebarRight` 天然全高。
- **中长期终局（路径 G2，与输入区演进合流）**：
  - 当 `CoworkPromptInput` 的核心控件逐步以受信任桥接或 DSH `conversation.composer` / `conversation.input.*` 槽位承接后，`dshView` 在默认普通展开态亦可直接 `bottom = 0` 贯通窗口全高，右栏底部彻底零留白、零裁切。

> **为什么不在阶段 1 把 `CoworkPromptInput` 拆成独立浮层 `WebContentsView`？**
> `CoworkPromptInput` 的模型选择器、权限选择器、技能菜单、上下文用量弹层全部向上展开且深度耦合主窗口 Redux（`coworkSlice`/`agentSlice`/`modelSlice`/`authSlice`）与 `ApprovalDock`/`QuestionDock`。若硬拆到独立窄 `WebContentsView`，向上弹层会被视图上边缘裁切且需跨进程桥接数十个状态切片，性价比远低于 G1 → G2 的平滑演进。

### 4.8 `ArtifactPanel` 拆壳与 `ArtifactSurfaceHost`

为避免继续加重 [ArtifactPanel.tsx](../../../src/renderer/components/artifacts/ArtifactPanel.tsx)（~350KB）的复杂度，采用严格边界的拆壳抽取（实施前需按仓库规范单独确认抽取边界）：

1. **拆分职责**：
   - **`ArtifactPanelShell`（外框壳，仅非工作台降级会话使用）**：保留现有标签栏、拖拽调宽、展开/收起过渡动画、新标签页壳。
   - **`ArtifactTabBody`（可复用纯内容组件，工作台与降级会话共用）**：接收单个 Tab 的描述符与回调，渲染对应的内容主体与内容级工具条（Excel/PPT 编辑器、Markdown WYSIWYG、PDF 阅读器、HTML 本地预览+部署按钮、SVG/Mermaid/图片编辑/视频、CodeRenderer、WorkspaceDiffRenderer、内嵌 Browser+标注条、SideChat、Subagents、WorkspaceFileBrowser、Terminal）。
2. **新增受信任入口 `artifact-surface.html`**：
   - 在 [vite.config.ts](../../../vite.config.ts) 的 `rollupOptions.input` 中新增 `artifactSurface: path.resolve(__dirname, 'artifact-surface.html')`（完全复刻 `word-panel.html` 模式）。
   - 独立沙箱预加载脚本 `src/main/artifactSurfacePreload.ts`，仅暴露 `ArtifactSurface` 渲染所需的受信任接口（与主窗口共享 `OfficeFileHandlers` 授权检查时，将 [officeEditing.ts](../../../src/main/office/officeEditing.ts#L60) 中的 `getContents()` 扩展为支持“主窗口或已登记的受信任 `ArtifactSurfaceHost`”白名单校验，严禁包含 `dshView`）。
   - **状态同步与弹窗归属**：
     - 分享弹窗（`ArtifactFileShareDialog`）、站点部署配额/订阅弹窗、划词加入对话（`AddToChat`）、页面多标注 Batch 同步等全局/跨会话状态，沿用 `WordPanelAction` 机制由 `ArtifactSurfaceHost` 通过主进程转发给主窗口处理，避免在 `ArtifactSurfaceHost` 内复制完整主窗口 Redux 树。
     - `ArtifactSurfaceHost` 内部仅持有当前挂载槽位的轻量文档/预览状态与 `OfficeEditorSession` 实例。

### 4.9 权限边界与安全设计

| 威胁面 | 防护机制 |
| --- | --- |
| 第三方 DSH 插件伪造 `slotToken` 读取或编辑任意本地文件 | `slotToken` 由主进程随机签发并绑定 `(accountEpoch, coworkSessionId, dshSessionId, descriptor)`；DSH 页面无法构造或猜测合法 token，且所有文件读取/写入通道均位于主进程与受信任 `WebContentsView` 之间，DSH 沙箱不可访问 |
| 第三方插件伪造 `bounds` 让受信任视图覆盖主窗口导航栏/标题栏/审批按钮 | 主进程将 DSH 上报的矩形严格夹紧（clamp）在当前 `dshView` 的可见 bounds 内，且要求 `dshView` 当前处于 `confirmed && visible` 状态；若主窗口打开全局模态层（设置/搜索/审批），主进程强制隐藏所有受信任槽位 |
| 切换账号后残留前账号的静帧、编辑器会话或浏览器登录态 | 切账号时递增 `accountEpoch`：`RightSidebarSlotCoordinator` 立即销毁所有旧 `slotToken`、隐藏并重置 `WordPanelHost` / `AgentBrowserHost` / `ArtifactSurfaceHost`、通知 `product-shell` 清空所有静帧 `<img>` 与 `dirtyMap` |
| 第三方插件通过引导页 OmniBar 探测用户本地磁盘路径 | 引导页检索请求由主进程限定在当前账号可见会话产物与已授权知识库范围，仅返回脱敏展示信息与不透明 `itemToken`，不暴露本地绝对路径 |
| 第三方插件伪造关闭放行绕过未保存确认 | `approvedCloseTokens` 只能由主进程通过受信任 IPC 下发且单次消费；`OfficeFileStore` 在主进程侧独立维护 `hasUnsafeEdits()` 与恢复草稿 |

### 4.10 IPC 协议与共享常量设计

新增共享契约模块 `src/shared/dshEngine/rightSidebarSlots.ts`，遵循 `as const` 常量规范：

```ts
export const RightSidebarSlotIpc = {
  // 主进程 -> DSH 视图
  OpenSlot: 'dshHost:rightSidebar:openSlot',
  UpdateSlotMeta: 'dshHost:rightSidebar:updateSlotMeta',
  PushSnapshot: 'dshHost:rightSidebar:pushSnapshot',
  ForceCloseTab: 'dshHost:rightSidebar:forceCloseTab',
  // DSH 视图 -> 主进程（经 dshWorkbenchPreload 校验来源与结构）
  ReportLayout: 'dshHost:rightSidebar:reportLayout',
  ReportSlotBounds: 'dshHost:rightSidebar:reportSlotBounds',
  SlotLifecycle: 'dshHost:rightSidebar:slotLifecycle',
  RequestCloseConfirm: 'dshHost:rightSidebar:requestCloseConfirm',
  GuideQuery: 'dshHost:rightSidebar:guideQuery',
  GuideInvoke: 'dshHost:rightSidebar:guideInvoke',
} as const;
export type RightSidebarSlotIpc = typeof RightSidebarSlotIpc[keyof typeof RightSidebarSlotIpc];

export const TrustedRightSidebarKind = {
  Word: 'lobster-word',
  Office: 'lobster-office',
  AgentBrowser: 'lobster-agent-browser',
  Artifact: 'lobster-artifact',
  Browser: 'lobster-browser',
  Files: 'lobster-files',
  SideChat: 'lobster-sidechat',
  Subagents: 'lobster-subagents',
  Attachment: 'lobster-attachment',
  Terminal: 'lobster-terminal',
} as const;
export type TrustedRightSidebarKind = typeof TrustedRightSidebarKind[keyof typeof TrustedRightSidebarKind];
```

`dshWorkbenchPreload.ts` 仅转发上述窄通道，并对 `slotToken` 长度/格式、`bounds` 有限数值范围、`rightbarWidth` 合法区间做前端侧首道校验，主进程二次强校验。

---

## 5. 边界情况与降级回退

| 场景 | 预期行为与处理方式 |
| --- | --- |
| 快速切换会话 A → B → A | 离开 A 时 `tab.visible` 变为 `false`，主进程立即隐藏 A 的受信任槽位但对 `keepMounted` 编辑器保活（parked）；切回 A 后直接按新矩形恢复投影，保留滚动位置、选区与撤销栈。迟到的 B 会话坐标上报因 `dshSessionId` 不匹配被丢弃 |
| 双分屏同时打开两个受信任标签（如左 Word + 右 Excel，或左 Excel + 右 HTML） | `WordPanelHost` 与 `ArtifactSurfaceHost #1` 各自投影到左右矩形；若是两个 `ArtifactSurfaceHost` 类型，池按需拉起 `#2` 分别贴合左右矩形；若同时开两个 Word 文档，非焦点格显示最新静帧，点击聚焦时 `WordPanelHost` 毫秒级切换投影 |
| 窗口缩放（Zoom Factor）或高 DPI 跨屏移动 | 主进程监听 `owner` 的 `resize` 与 zoom 变化，统一重算 `dshView` 与所有活跃受信任槽位的物理像素 bounds 并同步 `setZoomFactor` |
| 主窗口打开搜索、设置、模型/权限下拉菜单 | `WorkbenchPreview` 触发 `coverPreview` / `hide` 时，`RightSidebarSlotCoordinator` 联动隐藏所有受信任槽位；菜单/弹层关闭后一并恢复 |
| 受信任 `ArtifactSurfaceHost` 或 `WordPanelHost` 渲染进程崩溃 | 主进程感知 `render-process-gone`，自动通知对应占位壳显示错误与「重试 / 外部打开」按钮；点击重试重新拉起宿主并从 `OfficeFileStore` 恢复最近草稿，不影响主对话和其他 DSH 插件标签 |
| DSH `WebContentsView` 崩溃或 DSH Host 重启 | `dshWorkbench` 触发 `dispose()` 时联动隐藏并释放受信任槽位的投影绑定（编辑器的未保存草稿仍在主进程与受信任视图保活），待 DSH 重连或退回原版 UI 时可安全继续或恢复 |
| 对话中点击文件路径但目标文件超出工作区或已被删除 | 主进程校验 `LibraryFileAccessPolicy` 拒绝签发 `slotToken`，返回安全错误提示，不打开受信任编辑器 |
| 第三方插件与龙虾都注册了同一文件扩展名（如 PDF） | 遵循 DSH `tab-registry` 优先级与顺序；对 `.docx`/`.xlsx`/`.pptx` 由龙虾以 `extension` 档接管，PDF 如用户主动安装了 `dsh-darkline-pdf` 则尊重用户安装意图，否则由龙虾 PDF 阅读器承载 |
| 紧急开关与旧会话降级 | 设置 `LOBSTERAI_UNIFIED_RIGHTBAR_DISABLE=1` 立即切回现版双右栏逻辑；`LOBSTERAI_WORKBENCH_DISABLE=1` 整体退回原版 Cowork UI。远程托管、历史恢复、旧审批会话继续走降级路径并共用 `ArtifactTabBody` |

---

## 6. 涉及文件与职责边界

遵循仓库大文件约束：对 `main.ts`、`dshWorkbench.ts`、`ArtifactPanel.tsx`、`CoworkSessionDetail.tsx`、`product-shell/client.js` 仅做最小接线，新逻辑全部沉淀到独立模块。

| 范围 | 新增模块 | 现有文件最小接线 |
| --- | --- | --- |
| 共享协议 | `src/shared/dshEngine/rightSidebarSlots.ts`（含单元测试） | [workbench.ts](../../../src/shared/dshEngine/workbench.ts) 导出关联类型 |
| DSH 右栏扩展 | `dsh-bundles/lobsterai-host/plugins/product-shell/right-sidebar.js`（引导页、占位壳、遮挡检测、关闭拦截、布局上报） | [product-shell/client.js](../../../dsh-bundles/lobsterai-host/plugins/product-shell/client.js) 移除互斥关闭并挂载子模块；[dshWorkbenchPreload.ts](../../../src/main/dshWorkbenchPreload.ts) 转发窄 IPC |
| 主进程编排 | `src/main/libs/dsh/rightSidebarSlotCoordinator.ts`、`src/main/ipcHandlers/dshHost/rightSidebarSlotHandlers.ts`（含单测） | [dshWorkbench.ts](../../../src/main/libs/dsh/dshWorkbench.ts) 暴露 bounds/visible 订阅与 hide 联动；[main.ts](../../../src/main/main.ts) 注册 handler |
| 受信任宿主 | `artifact-surface.html`、`src/main/artifactSurfacePreload.ts`、`src/main/libs/dsh/artifactSurfaceHost.ts`、`src/renderer/artifactSurface/main.tsx` | [vite.config.ts](../../../vite.config.ts) 添加多入口；[wordPanel/handlers.ts](../../../src/main/ipcHandlers/wordPanel/handlers.ts) 与 [agentBrowserHost.ts](../../../src/main/libs/agentBrowserHost.ts) 支持由协调器驱动 bounds；[officeEditing.ts](../../../src/main/office/officeEditing.ts) 扩展受信任 `WebContents` 白名单 |
| 渲染层拆壳与对齐 | `src/renderer/components/artifacts/ArtifactTabBody.tsx`（从 `ArtifactPanel.tsx` 抽取，实施前单独确认边界） | [ArtifactPanel.tsx](../../../src/renderer/components/artifacts/ArtifactPanel.tsx) 降级复用 `ArtifactTabBody`；[WorkbenchPreview.tsx](../../../src/renderer/components/dsh/WorkbenchPreview.tsx) & [CoworkSessionDetail.tsx](../../../src/renderer/components/cowork/CoworkSessionDetail.tsx) 接收 `rightbarWidth`/`fullscreen` 对齐底部输入框 |
| 国际化 | — | [src/renderer/services/i18n.ts](../../../src/renderer/services/i18n.ts) 与 [src/main/i18n.ts](../../../src/main/i18n.ts) 补齐中英文文案 |

---

## 7. 分阶段实施路线与验收标准

### 7.1 实施阶段与放行条件

| 阶段 | 核心交付 | 放行条件 |
| --- | --- | --- |
| **Phase 1：统一壳层 + 引导页 + Word & AgentBrowser 试点** | ① 上线 `RightSidebarSlotCoordinator` 与 `right-sidebar.js`；② 通过 `sidebar.right.tab.guide` 上线统一新标签页；③ 接入已为独立 `WebContentsView` 的 `WordPanelHost` 与 `AgentBrowserHost`；④ 落地底部输入区左列对齐与全屏贯通全高（G1）；⑤ 默认由 feature flag 控制，保留 `LOBSTERAI_UNIFIED_RIGHTBAR_DISABLE=1` | 通过 U1、U2、U4、U5、U7：实测 Word 与「上下文」/「游戏工坊」同栏切换、左右分屏、右键菜单/浮窗防遮挡、未保存关闭拦截、底部输入框对齐全部稳定无穿帮 |
| **Phase 2：`ArtifactPanel` 拆壳 + `ArtifactSurfaceHost` 全量接入** | ① 抽取 `ArtifactTabBody` 并新增 `artifact-surface.html` 与 `ArtifactSurfaceHostPool`（最多 2 槽位）；② 接入 Excel/PPT、Markdown WYSIWYG、HTML/本地服务与部署分享、PDF、图片编辑、内嵌浏览器+标注、SideChat、Subagents、文件树、终端；③ 工作台模式下正式停用主窗口 `ArtifactPanel` 弹出与 `WorkbenchArtifactTools` | 通过 U1–U8 全量验收；非工作台降级会话与工作台会话共用同一 `ArtifactTabBody` 回归零退化；完成 macOS 与 Windows 双平台实测 |
| **Phase 3：渐进原生化与旧逻辑清理** | ① 评估将纯只读预览（代码、纯文本、基础图片等）按需切回 DSH 原生能力；② 随输入区演进合流至底部默认态全高（G2）；③ 稳定灰度后清理废弃的双右栏互斥代码与旧开关 | A9 性能与内存对比不劣于 Phase 2 基线，无其他调用方依赖旧互斥路径 |

### 7.2 验收标准

| 编号 | 验收项 | 通过标准 |
| --- | --- | --- |
| U1 | **唯一右栏与视觉一致性** | 工作台会话展开/收起右栏全程只有一套标签栏、一套右上角开关；点击第三方插件（上下文、游戏工坊、OpenPencil 等）不发生面板切换/闪烁；浅色、深色、AI 皮肤与中英文切换正常 |
| U2 | **统一引导页** | 点 `+` 或空展开进入统一新标签页；OmniBar 可搜索会话产物/知识库/URL 且不向 DSH 泄露本地绝对路径；新建 docx/pptx/xlsx/md 与点击任意动态插件均原位替换引导页 |
| U3 | **全类型共存与双分屏** | Word、Excel、PPT、HTML、Markdown、PDF、Browser、AgentBrowser、SideChat、文件树与第三方插件可在同一标签栏自由切换，并支持「受信任 + 插件」「受信任 + 受信任」左右双分屏，切换会话后保活状态与布局正确恢复 |
| U4 | **z-order 与交互无穿帮** | 打开 Tab 右键菜单、DSH 模态窗、主窗口搜索/设置/模型菜单、拖拽标签分屏预览、以及拖动 DSH 浮窗覆盖受信任槽位时，静帧切换平滑、无原生视图压盖弹层；手势结束后恢复键鼠与中文输入法 |
| U5 | **未保存关闭与数据安全** | Word/Excel/PPT/Markdown 有未保存修改时，点击 `×`、中键、批量关闭或替换标签均同步拦截并弹出受信任确认框；取消保留内容，保存/放弃后关闭；模拟崩溃重启后可从草稿恢复 |
| U6 | **底部输入区对齐与全屏** | 普通展开时拖动右栏宽度，`CoworkPromptInput` 实时对齐左列无横向错位；进入全屏/窄窗全屏时右栏贯通窗口全高，点击唤回按钮可正常显示输入区并发送消息 |
| U7 | **权限隔离与账号边界** | 审计 `dshWorkbenchPreload.ts` 无新增高权限接口；伪造 `slotToken`、越界 `bounds`、跨账号残留 token 均被主进程拒绝；切换账号后旧视图、文件句柄与静帧零残留 |
| U8 | **性能与降级回退** | 对比现版：冷启动至可输入、会话热切换、右栏展开/分屏切换 P95 无明显退化，单栏常态下不额外创建第 2 个 `ArtifactSurfaceHost`；`LOBSTERAI_UNIFIED_RIGHTBAR_DISABLE=1` 及非工作台会话功能完整 |

### 7.3 工程验证计划

- **单元测试（Vitest）**：覆盖 `rightSidebarSlotCoordinator`（令牌签发、账号代数失效、越界坐标夹紧、双槽位分配与回收、隐藏联动）、`observeSlotBounds` 遮挡判定、`registerCloseHandler` 脏态拦截与白名单放行、`rightSidebarSlots` 协议校验。
- **类型与 lint 检查**：`npx tsc`、`npm run compile:electron`、变更文件 `npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored <files>`。
- **DSH 集成与实机验证**：`npm run dsh:upgrade-check`（确认遥测与禁用守卫未受影响）、`npm run electron:dev:dsh` 在真实主窗口实测 Phase 1/2 全部场景，并扩充 `scripts/dsh-workbench/` 端到端用例覆盖统一右栏分屏、静帧遮挡与未保存拦截。
