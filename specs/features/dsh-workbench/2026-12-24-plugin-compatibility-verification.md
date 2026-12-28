# DSH 工作台第一阶段多插件兼容性实测

2026-12-24 · 对应 [工作台设计 §7](./2026-12-24-full-window-workbench-design.md#L189) 的 A2、A6 及部分回退场景

**12 月 24 日首次结果**　原生消息卡片和右栏已能复用。部分编辑、草稿和授权流程中断，A2、A6 当时均未通过。

12 月 25 日已补测画布重开、插件输入、待答表单、Office 混排和原生授权。当前结论见[四阶段本机验收](2026-12-25-local-acceptance.md)。

## 1. 环境与证据范围

- macOS 27.3 arm64，Electron 43.9.2，DSH 0.3.0-rc.5。使用 `release/2026.12.23` 上基于 `540c5cce2` 的本地原型，含未提交改动。开发环境在测试期间有重编译，关键界面对照使用同一个运行中的 Host 和同一条历史。
- Vite 和真实 Electron 主窗口，独立的临时数据目录、DSH 配置与本地会话。分别验证新插件、四插件共存和官方 Computer Use。未改日常账号、插件或系统授权。未测签名安装包、旧版升级、Windows 或套餐计费。
- 本地可控模型从实际注册列表中选择工具，按预设参数返回调用。DSH Host、插件代码、工具结果、原生子视图及点击均实际运行。以工具返回、文件、请求与可见画面判定结果。模型回复和会话的“已完成”状态不能说明工具执行成功。
- 从 npm 包或本机包缓存装入临时 profile，使用原始插件代码和标准 bundle 声明。检索基线和工作区的 `src`、`dsh-bundles`、`scripts`、`tests`、`specs`，未找到 `deep-view`、`show_view` 或 `dsh-zh-slash` 的专项适配。未验证市场下载安装流程。

## 2. A2 插件实测

| 样本 | 实际操作与结果 | 结论 |
| --- | --- | --- |
| Deep View 0.1.2 | 在龙虾原输入框发送任务，DSH 调用 `show_view`。卡片显示预算和横向柱图，人数从 20 调到 30，合计从 1,500 变为 2,100 元，未新增模型请求。 | 消息内本地交互通过 |
| Deep View 0.1.2 | 让用户选择上午场或下午场。工具在生成待答卡片前返回 `agents.roots is not a function`。该版本插件调用了当前 DSH AgentRegistry 没有的接口。 | 待答流程失败，尚未到提交请求 |
| 中文顿号指令 dsh-zh-slash 0.1.1 | 同一会话在完整 DSH 输入框键入「、」后转为 `/` 并弹出菜单。工作台的龙虾输入框保留「、」，直接输入 `/` 正常。原生 `conversation.input.overlay` 已挂载，其所属编辑器高度为 0。 | 原生输入扩展未接入 |
| Context 0.97.0 | 会话内打开「上下文」，全局入口打开「上下文洞察」。两处均显示测试会话的 1 轮、240 token。 | 两个入口及数据展示通过 |
| Game Studio 0.1.0-rc.9 | 原输入框列出 `/game-studio`，同一会话右栏打开游戏墙，显示空工作区。 | 本轮只验入口和空状态 |
| 歸藏设计 0.1.4 | 从作品库点「网页 PPT」，生成 `/guizang-ppt-skill` 草稿，没有发送。草稿出现在 DSH 首页，返回龙虾新任务后原输入框为空。 | 草稿交接失败 |
| OpenPencil 0.1.0-rc.16 | 启用工具组，实际创建 4,977 字节的 `studio-test.op`，渲染 390 × 844 PNG。自动打开和历史卡片「编辑画布」均显示 `Failed to fetch`。同一 Host 的完整 DSH 页面能打开同一历史画布、显示图层和画布内容。 | 创建、渲染通过，工作台编辑失败 |

### 2.1 陌生插件的复测路径

用 `deep-view@0.1.2` 的 `conversation.chat.turnTail` 展示卡片。设置人数滑块范围 10–50，步长 5，初值 20。预算按人数乘 60 再加 300 计算。重启后从历史重开，卡片仍可交互，人数恢复为 20，临时调整值未持久化。停用插件并重启后，工具和卡片消失，原对话仍可续聊。重新启用并重启，原卡片重新出现，调到 25 人后得到 1,800 元，未重新执行任务。

Deep View 的回答控件依赖根智能体检查。解决版本问题后，还须验证插件的 `/api/deep-view` 回答接口、请求去重和会话归属。此次失败发生在 Host 检查阶段，不能归因于网络拦截。

### 2.2 OpenPencil 对照

临时目录最初缺少同版本的 `@zseven-w/dsh-openpencil-darwin-arm64`。补齐原包并重启 Host 后，`openpencil_new` 和 `openpencil_render` 均成功。之后对同一份文件按工作台、完整 DSH、工作台的顺序打开，三次结果依次为拦截、HTTP 200、拦截。

工作台拒绝了同源的 `POST /_dsh/dsh-openpencil/editor/<签名参数>/launch`。[请求策略](../../../src/main/libs/dsh/previewPolicy.ts)限制了 POST 路径。建议验证插件身份、请求用途、当前账号和会话、目标文件权限及有效期之后再转发。复测还需覆盖修改、保存、撤销、跨会话拒绝和失效链接。

## 3. A6 官方 Computer Use

仅在隔离的开发 profile 覆盖 `ui-cua` 开关，保持 `blockSystemInput` 开启。原有 [产品配置](../../../dsh-bundles/lobsterai-host/cordis.patch.yml#L80) 和升级校验保持不变。

| 环节 | 结果 |
| --- | --- |
| 执行器 | 模型工具列表出现 `cua_run_code`。实际调用 `cua.getCapabilities()` 返回 macOS、25 种方法、系统输入关闭。调用 `cua.findApps('Calculator')` 找到计算器。开发目录内官方应用、执行程序和投屏助手的系统签名校验通过。 |
| 首次引导与审批 | 请求选择计算器时，DSH 子视图生成了中文引导和授权卡。[会话视图](../../../src/renderer/components/cowork/CoworkSessionDetail.tsx#L2545)在待审批时卸载子视图，实际窗口显示龙虾的英文通用问答。点一次 Deny 后工具返回 `APP_ACCESS_DENIED`，会话恢复。未允许控制应用。 |
| 设置 | 工作台拒绝了 `cuaAccess/systemStatus`、`applications`、`applicationIcons`、`previewAvailable` 等请求，需区分读取状态和修改授权。 |
| 实时画面 | 另一次启动通过临时只读诊断插件查询实际 Host。辅助功能、屏幕录制状态均为真，`appCast` 已加载，`previewAvailable()` 为真。但 `frameForwarding.capabilities()` 返回 `supported: false`，原因为 `desktop-shared-texture-unavailable`。Host 缺少 `sharedTexture` 和 `desktopFrameReceiver`。未建立投屏，未验停止、重连。 |
| 发布 | 官方 macOS 原生程序在打包后从 `app.asar.unpacked` 加载。需核对 [打包配置](../../../electron-builder.json#L337)、完整应用包解包、签名和升级。开发目录执行成功仅覆盖当前机器。 |

## 4. 下一步建议

1. 先用 OpenPencil 复测插件文件操作的受限转发，用歸藏设计复测草稿交接。两个样本均要求留在原会话，浏览时不自动发送。
2. 保留龙虾输入框。将插件提供的指令与草稿接入原输入框，单独处理依赖原生编辑器的键盘扩展。用 Deep View 区分版本不兼容与宿主限制。
3. 官方 Computer Use 保持独立试验。先让原生授权卡成为该类请求唯一的交互入口，复用龙虾账号和审批归属校验。接通设置状态，再验证共享纹理接收。新旧执行器保持互斥，拒绝后不自动换执行器。
4. 在 macOS 和 Windows 签名安装包分别验证允许、拒绝、撤销、操作、实时画面、停止和断线重连。通过前保留现有 Computer Use 实现。
