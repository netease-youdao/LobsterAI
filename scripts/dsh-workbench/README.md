# 工作台本机端到端测试

从仓库根目录运行。Node、npm、Electron 和 DSH 版本按根目录约定准备，Playwright 使用项目内的 `playwright-core`。每套用例启动独立 Electron、SQLite、Host 和回环模型。临时配置关闭系统全局划词，桌面伴侣使用任务输入和结果卡。会话、插件配置、草稿和临时项目随测试目录清理。切勿把日常用户目录传给 `LOBSTERAI_DEV_USER_DATA_DIR` 做测试。

本机和 CI 共用网络隔离。启动器为每次启动和重启设置 `LOBSTERAI_WORKBENCH_E2E=1` 和 `KEYFROM=dsh_e2e`，在独立配置中开启测试模式。主进程跳过正式更新和灰度更新检查。Electron 在启动应用前加载 `isolate.cjs`，把允许的测试目录请求发到回环服务。访问生产 Overmind 或未登记的测试路径会被阻断并使本组失败。增加资源接口时，请在 `catalogs.cjs` 中补充本地响应。

## 运行

用 `npm run dsh:workbench:e2e -- native-chat` 检查默认桌面会话和 DSH 原版轨迹。无插件时，旧设置中固定的「上下文」「统计」都不应出现。切回对话后保留播放器和草稿。轨迹和上下文各保留 30 秒，短期复开、互切时检查页面复用和请求范围，编队与上下文共用同一页面。

提供 `WORKBENCH_PLUGIN_SOURCE`（dsh-context、Game Studio、OpenPencil）可验证首次进入会话时的插件注册、上下文和编队原页、插件停用与恢复、画布保存和全局入口。另提供 `WORKBENCH_SAMPLES`（Deep View、中文斜线）可追加表单和命令测试。首页常用区和「更多工具」都应隐藏会话插件。回到原会话打开右栏上下文和游戏墙后保留草稿，不增加任务、消息或模型调用。右栏插件面板从加载到关闭都不应挂载会话正文或输入框。

用 `npm run dsh:workbench:e2e -- todos` 检查任务清单。回环模型分别模拟漏更新、全量勾选、手动停止和模型报错。两轮各读取 64 个临时文件，核对 DSH 原生提醒只在当前轮有未完成清单时送达，并检查重启后的历史展示。

用 `npm run dsh:workbench:e2e -- schedule` 检查对话管理定时任务。核对模型实际收到的工具和内容，确保仅暴露纯 `schedule_*` 工具（不再注册 `lobster_schedule`），且只有原定时任务未删除时的运行会话追问带任务提示，普通聊天、手动运行、到点执行及任务删除后的追问均不携带。手动运行一条暂停的桌面 Cron 后重启，核对 `system_prompt` 落库，在历史会话中从两条同名任务里定位原任务，修改指令并回读。检查版本冲突、`schedule_edit` 传入空 POPO / 定时占位参数和 `update_prompt` 忽略模型补齐无关字段时的行为，核对工作目录、时区、暂停状态及投递方式。再次手动运行时只执行新指令。另从对话创建一次性任务并修改指令，等待调度器到点执行，核对执行次数、自动停用及过期任务携带空占位参数修订文案。全程使用回环模型，关闭外部投递。

统一右栏专项回归使用 `npm run dsh:workbench:e2e -- unified-artifact`。按下方第一步准备运行时和本机 Vite。测试用独立临时目录创建任务、写入文档并从磁盘读回，检查首页多标签交接、历史恢复、浏览器、侧聊、全屏与分栏，以及保存前关闭确认。可用 `WORKBENCH_ARTIFACT_OUTPUT` 指定截图目录。设置 `WORKBENCH_PLUGIN_SOURCE` 并提供已安装的 `dsh-context` 时，还会检查在同一分栏打开插件。测试结束后删除本轮临时用户目录。

用 `npm run dsh:workbench:e2e -- artifact-history` 单测历史任务展开耗时。先完成两条会话，再从首页返回历史。以点击到可见的原生视图中引导页输入框可用为终点，每次实际输入、回读、清空。分别记录首次展开、六次重开、双任务切换（默认八次，可设 `WORKBENCH_SWITCHES=24`）、独立渲染进程崩溃后的自动重建和重启应用后的展开。每次都核对单栏只有一个预览渲染进程。设置 `WORKBENCH_ARTIFACT_LONG=1` 使用两条各八轮的长对话，先回到首页等空闲视图回收，再从历史重新打开。首次样本同时记录资源数和解码体积，开发服务器的脚本体积不能等同于安装包大小。

用 `npm run dsh:workbench:e2e -- artifact-formats` 检查同一历史任务里的文本、代码、JSON、HTML、SVG、PDF、CSV、视频、图片标记、浏览器标注和 Markdown 草稿恢复。同时验证 AgentBrowser 导航、前进后退、刷新与跨任务隔离。使用项目自带图标及本地生成的样例和测试网页。用实际浏览器视图的输入事件验证注释进入会话，确认测试网页无法调用桌面 API。恢复测试仅终止本轮独立的编辑器渲染进程。

视频用例通过 `localfile://` 播放固定的 15 帧 VP8 样片，避免窗口被遮挡时录制出只有文件头的 WebM。测试无需安装 FFmpeg。如需重新生成样片，在仓库根目录运行

```sh
ffmpeg -f lavfi -i 'color=c=0x197445:s=160x90:r=12:d=1.25' -vf fade=in:0:12 -c:v libvpx -threads 1 -bitexact -an scripts/dsh-workbench/fixtures/preview-vp8.webm
```

`panels-original` 和 `panels` 对照四个入口的原始 RGBA 像素。截图时临时为每张卡片单独分层，核实位置和尺寸不变，避免面板在窗口中的位置影响抗锯齿。每个场景在同一帧中取出全部入口，由 Playwright 解码原始 PNG，避免 macOS 截图的 ICC 颜色转换导致误报。完整运行还会比较两个布局与装有插件的布局。

用 `npm run dsh:workbench:e2e -- home-tools` 从未发送消息的新建任务开始，检查首页隐藏会话插件、查看 Shell 列表不写历史、实际终端在所选目录执行命令、草稿保留、首次发送复用会话并更新标题。设置含 `dsh-context` 的 `WORKBENCH_PLUGIN_SOURCE` 后还会在该会话打开上下文并核对会话 ID。再从首页用快捷键打开新终端，通过退出码确认键盘输入送达新任务的终端。

用 `npm run dsh:workbench:e2e -- artifact-guide` 比较普通目录、空 Git 仓库和有改动仓库中四个常用入口与终端的位置，验证固定工具、重启、历史任务切换及查看文件差异。提供含 `dsh-context` 的 `WORKBENCH_PLUGIN_SOURCE` 时还会验证插件取消固定和重新固定。

用 `npm run dsh:workbench:e2e -- unified-artifact-history` 验证没有打开过预览的历史任务、Shell 选择器和地址栏打开本地测试页。用 `LOBSTERAI_UNIFIED_RIGHTBAR_DISABLE=1 npm run dsh:workbench:e2e -- unified-artifact-history` 检查停用投影后的引导页和笔记编辑器。两种模式都检查终端输入、正常状态无底栏、退出码、新建后直接关闭，以及关闭运行中终端时无需确认且前台进程结束。

1. 使用 `npm run dsh:runtime:host` 构建当前固定版本，执行 `npm run compile:electron` 生成主进程模块和共享测试目录。在一个终端执行 `npm run dev -- --host 127.0.0.1 --port 5175 --strictPort`。等到 Vite 完成主进程、preload 和渲染进程构建。
2. 在另一个终端执行 `npm run dsh:workbench:e2e -- sessions` 做本机冒烟检查。单独复测时可将 `sessions` 改为下表中的组名。
3. 配齐可选样本后，执行 `npm run dsh:workbench:e2e -- full`。联合回归按顺序运行，使用 `output/playwright/workbench-full-<时间戳>/summary.json` 中的 `evidence` 定位同级子目录中的 `report.json`、原图和按 Electron 实际视图位置合成的 `*-window.png`。每项都保留耗时。性能组另存原始样本与各进程内存。退出码 0 表示所选用例通过，1 表示断言或运行失败，2 表示存在跳过或环境阻塞，3 表示两轮对照出现连续性能退化。

| 组名 | 验证内容 |
| --- | --- |
| `advanced-settings` | 在插件高级设置里搜索并切换子智能体、Agent 循环和终端。验证 DSH 表单校验、保存、重启回读、普通子任务的模型和深度限制，以及专家按协作白名单链式委派时的独立身份和模型。 |
| `plugins` 和 `views` | 原生插件交互、历史重开、输入草稿后在隔离进程触发紧急停用。拦截一次嵌入插件的页面就绪通知，核对面板恢复和草稿合并。使用游戏工坊样本时，从已展开的预览面板自动切到新项目，再从游戏墙重开试玩。`views` 还要求安装样本，运行画布和双文档对照。 |
| `plugin-catalog` | 从 `WORKBENCH_PLUGIN_SOURCE` 复制 DSH-Grind、Context、Game Studio 和 OpenPencil。检查原生注册的入口、详情、热停用和启用，再重启检查全局面板与会话交互。 |
| `better-sidebar` | 单独检查 Better Sidebar 只读文件树、Markdown 与原文切换、超长行文件分页、原有文件入口和草稿。验证越界路径、切换前的旧会话、直接下载、写入和 Git 请求都被拒绝。 |
| `lifecycle` | 使用临时本地插件源，验证安装、升级、带附件和选区的指令、停用、恢复、卸载与旧指令拦截。 |
| `sessions`、`business`、`recovery` | 两个智能体、同目录外部会话归属确认、组合输入事件、拖放、审批、主子任务、分支、重试、独立客户端、定时任务、Host 重启及删除。 |
| `plan`、`byok` | 使用两个回环地址路径和独立测试凭据，通过真实模型菜单选档。分别执行排队、侧聊、子任务、失败重试、取消、重复回执、分支与应用重启。对照出站渠道、请求头、思考参数、SQLite 消息、用量查询与余额。测试按每笔成功套餐请求 2 个模拟积分计算。 |
| `accounts` | 在一个窗口用登录回调切换 A → B → A，核对额度迟到的回复、会话读权限、文件编辑器、草稿、原生子视图、新账号默认工作台和重启后列表。切到 B 和切回 A 后均用旧 Excel 授权尝试读取、暂存和保存，核对三项拒绝和文件原始字节。 |
| `conversation-original`、`conversation` | 用两条八轮长对话对照原版与工作台。检查轮次跳转、消息复制、草稿反向选区、正文和输入框的会话查找、高亮与导出。工作台查找框出现后让标题栏额外禁用四帧，验证解除后可直接键入查询，关闭后用快捷键回到原草稿。复制测试采集写入剪贴板的内容。导出对话框固定选择临时目录，分别等 Markdown、JSON 和长图的保存成功事件再读取，核对原文、PNG 结束块和解码尺寸。仅在临时页面为每轮首尾加入色块，按像素检查 16 个标记的顺序和完整性，确认截图期间隐藏上一条导出提示并在结束后显示成功提示。工作台组额外连续两次返回上一张真实截图，现版组保留正常截图结果。联合回归比较三种查找方式的查找框边界和分享菜单内部像素。导出后返回第三轮，检查拖放提示未被原生子窗口遮挡、按 Esc 取消后位置和草稿不变，拖入正文只添加一份附件。主动发送后核对一次请求、一条回复、回复在可见区域内且处于底部。正文显示一张有文件类型的附件卡片。模拟脚本点击不得从工作台发起定位，真实点击仅定位原文件一次。替换 Electron 最后一步系统定位，保留原文件校验。 |
| `first-send` | 单独验证首开立即发送。准备两条八轮对话，重启后交替打开，目标会话的输入框可用就输入中文并按回车。检查原历史、会话隔离、只发一次、双方各入库一次和输入框清空。默认重启两次，可用 `WORKBENCH_ROUNDS` 指定 1 到 30 次。 |
| `history-recovery` | 在隔离账号重开已保存的部分账单，验证 1,000 条的摘要上限触发同一账本快照的完整汇总，1,260 条入账后不再显示下限。检查无显式交付事件的 Markdown 回复，验证重复链接只列一次、展开文件、正文链接和卡片打开右栏预览且不重发模型请求。 |
| `history-pages` | 先用现版写入 32 轮已核对的问答。重启时沿用工作目录，首页可用即点历史，在目标会话的输入框可用时键入中文并反向选中一段。冷启动逐帧记录本地正文首次可读时刻，正文出现后到 DSH 接管之间不能再变空白。已显示过正文的工作台在会话间切换时不闪现本地正文。记录键入是否早于接管，核对接管后的焦点、选区和草稿。检查工作台首页短暂停留保留预览、空闲 30 秒回收预览、悬停历史项重新预热，并在重进后检查本地正文未被加载页遮挡、草稿正确恢复。首开和重进的预览分区均须为非持久化，HTTP 缓存字节数须为零。八轮长对话先显示末两轮，验证左侧轮次刻度能获取焦点、缩放过渡遵守系统减少动态效果的设置，再跳到第一轮。分别在文首和段落中间切走并返回，核对文首边界和阅读锚点（误差小于 3 像素），最后回到底部。另测普通分页和十六轮短答。末两轮不足一屏时无需点按，自动补足一页并保持跟随末尾。继续点按「加载更早」，核对 2、8、14、16 轮的顺序、不重复和零新增调用。手动补页后用真实滚轮验证阅读位置能移动。 |
| `daily` | 隔离库生成历史记录。连续创建三条任务，验证中文合成事件、短文和长文各 16 次轻微上滑、向下回底、搜索最早记录、快捷键焦点和连点切换后的草稿。追加一条分段回复，在首段完成时上滑，再传入余下内容，核对阅读位置和回底。 |
| `stability` | 在临时子视图中触发两次渲染进程崩溃，随后拦截一次挂载回执，等实际的 15 秒超时。检查回退时历史可读、草稿完整，核实在途请求的调用数和恢复后落库条数，核对主进程诊断计数。随后整窗重启，沿用已设置的工作目录，立即打开历史。在本地输入框保留中文拼音直至预览挂载，再确认并续写，核对事件顺序与零误发。 |
| `companion`、`boundaries` | 桌面伴侣接续、读取范围、拒绝未授权操作、旧记录与停用插件后的恢复。 |
| `word`、`office-original`、`office`、`office-recovery` | 真实三种 Office 文件、选区、编辑、另一个进程修改文件、恢复与重开。安装上下文插件时，`word` 还在保存前切到插件，返回后核对文档内容、草稿和模型请求数。 |
| `documents` | 含 240 段正文、中英字体、题注和表格的 Word，5,000 行含冻结、合并、筛选和跨表公式的双工作表 Excel，跨任务切换、编辑、撤销、重做、存盘和宏标志只读保护。 |
| `appearance` | 14 个内置主题和一个本地构造的沉浸式皮肤，逐项切换中英文和 90%、120%、100% 缩放，核对 DSH 原生标签、会话配色、草稿和焦点。内置主题以 100% 缩放逐个核对独立引导页，沉浸式皮肤另测三档缩放。 |
| `delivery` | 本地 MCP 文档授权、检索、引用和撤销。PPT 技能制稿，检查脚本触发链接时两个预览面板均保持关闭。实际点击打开并修改，按回车重开，检查 12 页的表格、标题、字体和重开结果，逐字节核对图片、内嵌工作簿、图表和备注。套件安装、即时调用和卸载。专家技能与任务归属。 |
| `media` | 隔离账号和回环服务模拟默认生图额度与报价。验收追加确认、取消后重试、成功回执和图片落盘，使用仓库图标作为服务端测试图。按每张 23 个模拟积分核对媒体任务归属、幂等键、SQLite 用量、底栏明细和额度接口。首轮暂时拒绝用量查询，点击失败标记恢复，检查刷新未触发额外模型调用或生图。点击末轮答复的朗读按钮，回环语音服务发送静音 WAV，核对朗读文本、停止时取消请求、重新播放和自然结束。语音输入用合成音轨驱动真实录音器，校验本地识别服务收到的 16 kHz 单声道 WAV、分段文本替换、停止、切换任务时取消、草稿隔离和音轨释放。整个过程不申请物理麦克风。 |
| `panels-original`、`panels` | 现版和工作台的高频面板、设置和快捷键。按屏幕坐标点击右上角，等面板展开后抓图。`full` 在提供插件样本时追加 `panels-plugins` 组，从快捷入口打开上下文和游戏墙，并确认已外显的插件不重复出现在「更多工具」中。 |
| `rollback` | 验证全新配置及旧试用开关已关闭的配置都默认进入工作台，侧栏与设置中无版本切换入口。另测 Office 格式偏好、保留编辑与审批、丢失回执、紧急关闭与恢复。 |
| `cua` | 官方 Computer Use 的本地 CountLab 试验。先核对首条消息已有绑定，用户消息、模型请求和助手回复各一次。若在首次授权前失败，报告单列首条消息的绑定和计数。原生会话核对小窗放大、恢复、折叠、展开、插件同时打开时持续收帧，以及切走后返回同一任务。兼容会话模拟预览进程崩溃后重试。核对投屏恢复、八次实际操作、一次用户入库、两次模型调用和帧释放。最后以仅关闭投屏的配置重启，核对设置提示和权限入口。另在执行中重启 Host，核对停止点和用户明确续作后的计数。续作仍只点击两次。因回合结束即停止投屏，仅在这两次点击之间留出观察时间。首次授权和重启后均要求从看到首次计数增加起 8 秒内收到至少 5 帧，重启后还必须在第二次点击前收到，回合结束后核对帧全部释放且不再增加。 |
| `soak` | 在一个窗口重复打开画布、创建并保存两份 Word、交替切换文档与长对话、滚动，逐轮核对焦点、草稿、模型调用和 WebContents 数量。依赖 `WORKBENCH_PLUGIN_SOURCE`。连续 48 轮起，将每轮收起后 15 秒的样本分成四段。若某一视图的 DOM 节点数或事件监听数的段内最低值连续上升，测试失败。 |
| `performance` | 相同两条长对话，交替启动现版与工作台，各三次，每次 24 次热切换，每八次记录内存。联合运行分别测无插件及安装样本两组。 |

## 升级回归

[工作台工作流](../../.github/workflows/dsh-workbench.yml) 使用 Node 24。[分级脚本](ci-plan.cjs) 比较 PR 的合并结果与目标提交，同时检查重命名前后的路径。多类变更取最高级别。主 CI 和安全扫描独立运行。

| 变更或事件 | 工作台任务 |
| --- | --- |
| 普通 PR，未涉及 DSH 或原生平台 | 只在 Linux 上判定范围，`desktop` 确认按计划跳过工作台矩阵 |
| DSH 通用逻辑、Host 和通道插件 | Linux 运行时检查、`dsh:e2e`、子任务恢复、工作区隔离，以及账号、审批、用量和导出等专项测试 |
| 工作台、桌面交互、平台专属代码或核心改动的普通 PR | Linux 和两台 Windows 并行。一台运行 `dsh:e2e` 和会话，另一台验证运行时、升级、进程、控制台、取消和 ACL，再测会话恢复、隔离边界与 Office 恢复 |
| 核心改动推送到 `release/**` 或 `main`、手动 `regression`、无法确认完整变更范围 | Linux 专项和运行时检查，4 台 Windows 并行跑完 27 组桌面回归 |
| `release/**` 到 `main` 的 PR、`v*` 标签、夜间回归、手动 `full` | Linux 和 Windows 完整回归，另起独立 Windows 机器并行验证安装与覆盖升级 |

核心改动包括 DSH 运行时构建、补丁、启动入口、适配器、Host 管理器、Electron 构建配置、工作台工作流及其分级脚本，以及 DSH 配置、Electron 或 electron-builder 版本变化。单独修改 `package.json` 的构建命令只跑 Linux。各平台都构建或恢复本机 DSH 运行时，验证固定版本、补丁和升级兼容性。只有 push 能保存已校验的运行时缓存。

在 Actions 的 DSH workbench 中手动运行时默认选择 `full`。工作流进入默认分支后，每日北京时间 03:37 触发完整计划。Windows 安装任务在临时机器上使用同一份源码生成版本号为 0.0.1 的测试安装包，静默安装后用当前版本覆盖，最后通过 `dsh:e2e -- --resources` 检查安装目录。此过程不发布产物，历史签名包和真实用户数据升级仍需单独验收。

[Build Platforms](../../.github/workflows/build-platforms.yml) 在 `v*` 标签的 Windows 构建和完整回归都成功后，创建只带 Windows 安装包的 GitHub 发布草稿，不自动发布。所有自动流程都无需 Mac。涉及 macOS 原生功能或权限的改动应在开发时用真机验证。双端发布时，提前从同一提交在本机打包，或手动运行 Build Platforms，勾选 `build_macos` 并取消 `build_windows`，从 `macos-build` 下载 DMG。核对提交、架构、签名和公证结果后，再将所需 DMG 附到草稿中。

完整回归按 [#3620 合并前](https://github.com/netease-youdao/LobsterAI/actions/runs/52469060685)和[合并后](https://github.com/netease-youdao/LobsterAI/actions/runs/52480112826)的逐组实测时间分配。下表按原始报告加总桌面用例耗时，未计入排队、安装和准备工作。[首轮并行](https://github.com/netease-youdao/LobsterAI/actions/runs/52484960930)中，承担基础 E2E 的界面分片比服务分片晚完成 220 秒，因此将业务组调到服务分片。每台机器依次启动 Electron，避免多个窗口争抢焦点。

| `WORKBENCH_CI_SHARD` | 组数 | 合并前 / 后（秒） | 任务 |
| --- | ---: | ---: | --- |
| `windows_ui` | 6 | 164 / 186 | 会话、外观和对话、面板的两组原版对照。基础 E2E 与独立预览页构建并行 |
| `windows_history` | 5 | 242 / 272 | 长历史、稳定性、恢复和性能冒烟。另做运行时、升级、ACL 和 Windows 原生检查 |
| `windows_office` | 8 | 244 / 286 | Office、文档交付、媒体、停用与恢复 |
| `windows_services` | 8 | 256 / 306 | 插件、业务、账号、套餐、权限和桌面伴侣 |

完整回归的 Windows 机器同时安装应用依赖和准备 `vendor/dsh-runtime`，两者都成功后才继续。运行时构建脚本及补丁不能依赖根目录的 `node_modules`。普通 PR 仍使用 `windows_sessions` 和 `windows_recovery` 两个冒烟分片。各分片等待桌面模块和 Vite 构建就绪后再开始，分别上传报告和截图。`desktop` 要求每个计划分片通过且 DSH 版本、补丁哈希与 Linux 一致。Actions 摘要列出排队时间与执行时间。

增减用例组时，同步更新 [组清单](full.cjs)和[分片分配](ci-plan.cjs)中的 `windowsRegression`。按各分片 `summary.json` 的 `groups[].ms` 复核耗时。对话和面板各自的原版与工作台必须留在同一分片，先跑原版。漏分或重复分配都会导致回归失败。

本地复现时先执行 `npm run dsh:runtime:host`。Windows 另需 `npm run setup:mingit -- --required`。然后运行 `npm run dsh:runtime:verify`、`npm run dsh:upgrade-check` 和 `npm run dsh:e2e`。启动 Vite 后运行 `npm run dsh:workbench:e2e -- ci`。脚本等桌面入口的全部构建文件就绪。本机默认串行运行全部 27 组，将 `WORKBENCH_CI_SHARD` 设为上表中的分片名可单独复现，设为 `smoke` 可复现 4 组 Windows 冒烟检查，`1` 和 `2` 仍可复现旧版两分片。`full` 不受该变量影响。

`ci` 和 `full` 均使用独立 DSH 客户端核对 `session/list` 按任务筛选的返回条数。在现版和工作台之间对比 11 个控件的位置和大小，并对无插件时两种宿主的四张引导页入口卡片分别截图，解码后比较尺寸和 RGBA 摘要，差异会使对应组失败。汇总在 `output/playwright/workbench-ci-<时间戳>/summary.json`。工作流归档各组 JSON 和截图 7 天。

`panels-original`、`panels` 和 `delivery` 在临时 Electron 进程内将 PPT 和图像示例、专家清单和目录文件、连接器、套件和技能列表定向到本轮回环服务。数据来自工程内的专家测试样本、连接器注册表和内置项目。专家加载时仍会验证清单、内容摘要和版本，交付组实际加载文档技能，核对专属技能和任务归属。各组 `report.json` 的 `catalogs` 记录收到的目录请求。

CI 使用内置回环插件源和生成的历史，长会话对照各启动 1 次，热切换 8 次。`full` 配齐资源时共 31 组，含第三方样本、带插件的面板和性能对照、同窗连续办公、CountLab 原生操作。

## 选项

- `WORKBENCH_VITE_PORT` 默认 5175。使用独立端口时，同时设置 Vite 和测试端口。例如先运行 `PORT=5196 npm run dev -- --host 127.0.0.1 --port 5196 --strictPort`，再运行 `WORKBENCH_VITE_PORT=5196 npm run dsh:workbench:e2e -- sessions`。`WORKBENCH_ROUNDS` 是长会话每组的进程启动次数，默认 3。`WORKBENCH_SWITCHES` 控制每次启动后的热切换次数，默认 24，可设为 8 至 200。
- `WORKBENCH_SOAK_ROUNDS` 设置连续办公轮数，取 2 至 240，默认 2。在已准备好插件的同一机器上用 `WORKBENCH_SOAK_ROUNDS=48 npm run dsh:workbench:e2e -- soak` 做长测。每轮打开 3 次画布、切换 8 次 Word、切换 8 次长对话。关闭文档 900 毫秒后记录进程内存，收起面板后继续采集进程、DOM、JS 堆和监听器，分别记录经过至少 5 秒、15 秒时的实际时间。使用 Chromium 的自然回收结果。两份文档来自相同模板。计时和打开状态内存取样后、关闭标签前检查 `wordFonts`，同一私有字体名、字重和样式只应注册一次。报告只记录数量，不记录字体名。
- `daily` 默认生成 1,600 条历史。`WORKBENCH_HISTORY` 可传入现有 SQLite 文件的绝对路径，脚本只读统计主智能体已完成的非定时根会话数、平均标题长度和最近 1,000 条非空答复的平均长度与行数。测试库按统计值生成模拟文本，最多 10,000 条历史。Electron 和 DSH 使用独立配置。`WORKBENCH_DAILY_ROUNDS` 可设为 1 至 100，每轮连点三个任务，默认 6 轮。
- `WORKBENCH_PLUGIN_SOURCE` 指向已安装样本的 DSH 配置目录，测试只复制其 `node_modules`，随后新建测试清单。需包含 @zseven-w/dsh-openpencil 0.1.0-rc.16 和同版本平台依赖、@zseven-w/dsh-game-studio 0.1.0-rc.9、dsh-context 0.97.0、dsh-guizang-design 0.1.4。插件会在独立 Host 里执行，请使用可信的测试代码。
- `better-sidebar` 单独运行，不改变 `full` 的六个插件样本和 A9 对照条件。把 `WORKBENCH_PLUGIN_SOURCE` 指向只装了 `dsh-better-sidebar@0.36.0` 和依赖的临时目录，执行 `WORKBENCH_PLUGIN_SOURCE="$sidebar_dir" npm run dsh:workbench:e2e -- better-sidebar`。使用插件原包，无需版本豁免。工作台只开放当前会话工作目录内的只读文件面板，保留龙虾原有的文件和 Artifact 入口。
- 歸藏设计 0.1.4 声明的 DSH 版本上限为 `<0.3.0`。0.4.0-rc.2 默认拒绝加载，设置中保留失败信息。仅当已审查该测试样本并愿意在一次性目录中执行时，设置 `WORKBENCH_TEST_GUIZANG_RC2=1` 可重跑依赖该面板的原有用例。脚本只为这两个精确版本写入临时 `compatibility.json`，报告记录 `versionExemptions`。该结果不代表默认配置能运行此插件。
- `WORKBENCH_SAMPLES` 指向含 `deep-view/package` 和 `dsh-zh-slash/package` 两个已解包样本的父目录。对应 deep-view 0.1.2 和 dsh-zh-slash 0.1.1。与上一项一起使用。
- `WORKBENCH_COUNT_LAB` 指向本地测试程序 `CountLab.app`。使用已解锁的 Apple 芯片 Mac、具备辅助功能和屏幕录制权限的官方原生组件。DSH 0.4.0-rc.2 开发版优先使用下方的固定投屏组件。缺少固定副本时，也可从 `/Applications/DeepSeek Harness.app` 加载通过完整摘要校验的 0.4.0-rc.2、0.4.0-rc.1 或 0.3.0-rc.5 组件。测试不设置启用变量，直接验证默认路径。测试仅对隔离配置中的 CountLab 发起请求。锁屏时独立验证 `SESSION_LOCKED`、计数和帧数为零，后续授权、投屏、停止、续作、重连和撤销记入 `blocked`。执行中出错仍按失败处理。`report.json` 的 `counterFailure` 保留操作前后计数、目标次数、当前工具回执分类和帧接收、释放数，无原始界面文本。计数已变但投屏失败时，可据此区分原生操作和投屏的状态。脚本不会自动重发本轮动作。

可用随附的 Swift 源文件构建本地计数器。临时签名只用于开发测试。

```sh
lab_root="$(mktemp -d)"
export WORKBENCH_COUNT_LAB="$lab_root/CountLab.app"
mkdir -p "$WORKBENCH_COUNT_LAB/Contents/MacOS"
cp scripts/dsh-workbench/fixtures/Info.plist "$WORKBENCH_COUNT_LAB/Contents/Info.plist"
swiftc scripts/dsh-workbench/fixtures/CountLab.swift -o "$WORKBENCH_COUNT_LAB/Contents/MacOS/CountLab"
codesign --force --sign - "$WORKBENCH_COUNT_LAB"
npm run dsh:workbench:e2e -- cua
```

桌面会话默认使用 LobsterAI 原生界面。传统工作台用例由测试启动器显式设置 `LOBSTERAI_DSH_CHAT=webui`，用于回归兼容路径。「设置 → 插件」保留 Office 并排编辑格式。在兼容路径的对比用例中，对照组通过 `LOBSTERAI_WORKBENCH_DISABLE=1` 启动，工作台组保持启用。仅在隔离测试进程内模拟停用与恢复，检查在途操作和关闭后内存。在配有官方助手的受支持平台上，`npm run electron:dev:dsh` 默认加载官方电脑操作。旧版明确关闭的用户保持关闭。进入「设置 → 插件 → 内置插件 → 电脑操作」切换 `ui-cua.enabled`，或在「管理权限」打开官方 `plugins.item` 页面。关闭不会注册旧 MCP。回退测试可在独立进程中指定 `LOBSTERAI_DSH_CUA=0`。升级 DSH 前先跑 `dsh:runtime:verify`、`dsh:upgrade-check` 和 `dsh:e2e`，再对照同一版本插件的 `full` 报告。复核原生组件和客户端接口后更新工作台允许的运行时版本。

## 业务回归

`npm test -- workbenchRemoteContinuation remoteSessionCreation remoteSessionDeletionClient remoteOwnershipContentSync remoteHistoryBackfill remoteLiveRecovery remoteQuestionService sessionCommandService remoteBridge.test imApprovalRelay dshChannelsBridge dshImInboundHandler imCommandRouter dshWorkbenchLedger dshSideChatManager` 使用本地存储和模拟传输检查手机命令、审批与云历史。手机续作用例经过本地命令服务、工作台目录权限和实际 SQLite 文件，关闭后再打开核对消息顺序与删除标记。IM 用例覆盖群聊双方身份、迟到的确认、重复回复和桌面先行处理。对账反例覆盖丢失、重复、归属、思考强度、错扣和余额不符。

## 两轮性能对照

同机、同运行时和插件样本连续运行两次 `full`，每个界面每轮至少启动三次。第二次指定 `WORKBENCH_BASELINE=output/playwright/workbench-full-<上一次时间戳>`。脚本检查时间顺序、运行环境和样本规模，读取两轮各自的独立子报告，在最后一份 `summary.json` 的 `performance` 中列出 36 项指标。每个指标以现版两次测量的较大值为上限。工作台两次都超过上限时标记为 `regression`，退出码为 3。环境阻塞和跳过见同一报告的 `blocked` 和 `skipped`。单次运行的 `needs-pair` 表示还需第二次采样，CI 的 `smoke` 仅检查采集链路。

滚动测试直接向会话区域发送 Chromium 滚轮输入。补入历史时 DSH 会暂时固定阅读位置，单独写入 `scrollTop` 会被当成排版漂移纠正。两端各观测连续 90 个帧间隔，前后各 45 帧向上、向下滚动，每 3 帧请求 300 CSS 像素。检查目标收到可信输入，每个方向合计 4,500 像素，实际位移超过 500 像素。结果中的 `wheel` 记录两个方向的输入量和相对起点的最大位移。若第 90 个帧间隔结束时仅缺最后一次向下输入，保留原始帧和位移，最多再等两个动画帧确认送达。`wheel.delivery` 记录结束时的向下输入量和额外等待帧数。脚本不会补发输入，任一方向总量不符仍然失败。两轮的 `environment.scrollInput` 必须相同，旧脚本的结果不能和新脚本配对。

专项 `first-send` 的耗时均从点击侧栏起算。记录键入、按回车、最早观察到本地消息进入正文可视区（`localEchoMs`）、首次查到用户消息入库和核对回复完成的时刻。页面接管早于本地回显时没有 `localEchoMs`。数据库轮询有约 100 ms 采样间隔。此专项会改变会话，须独立运行，不并入 A9 计时。

首开从侧栏点击起算。可读计时允许先显示本地正文，可操作计时要求目标会话已接管、末轮正文可见并验证输入焦点。预热和打开历史期间不应发出新建会话请求。每次启动的 `openTimeline` 和 `memoryMiB` 提供以下诊断数据。

| 字段 | 口径 |
| --- | --- |
| `hostStarted`、`navigation` | Host 启动时间戳、预览页面导航起点相对点击的毫秒数，负数表示提前。 |
| `previewLeadMs`、`navigationToListMs` | 点击时预览已加载多久，以及从导航到首次会话列表响应的毫秒数。预热时首次响应可能是空列表。 |
| `firstSessionList`、`lastSessionList`、`listResponses` | 交互就绪前首次、末次会话列表响应相对点击的时间，以及响应次数。 |
| `remainingAfterListMs` | 从点击和末次列表响应中较晚的一刻，直到验证输入焦点的耗时。 |
| `createRequests` | 首开时资源计时中观察到的 `session/create` 请求次数，非零会导致验收失败。 |
| `processes[].role` | 识别主窗口、预览和两者共用的渲染进程。其他辅助进程不标角色。按进程累计工作集，另加独立 Host 的 RSS。系统共享页可能重复计算。 |

## 本机诊断

在主进程日志中搜索 `[DshWorkbench]`。`Mounted` 包含客户端加载时间 `readyMs`、每个新视图首次挂载 `firstMs` 和后续切换 `switchMs` 的最近 64 次成功样本分位数。计时从主进程接到打开请求到目标匹配，完整点击至输入框可用的时间见 `performance` 组。`Fallback` 记录原因、耗时和计数。`renderer-gone` 表示渲染进程退出，`timeout` 表示等待挂载超过 15 秒。`stale` 统计过期回执，`recovered` 统计故障后首次成功挂载。数据保留在本机，日志字段限于固定原因、计数和毫秒值。

## Computer Use 安装包输入

Apple 芯片 Mac 在 `npm run dsh:runtime:host` 时会尝试从本机官方 DeepSeek Harness 0.4.0-rc.2 准备固定副本。也可手动执行以下命令，末尾可选传入该版本的 `lib/native/darwin-arm64` 目录。

```sh
node scripts/dsh-workbench/cua-package.cjs
```

脚本按源码内的完整摘要和协议版本校验组件，在临时目录验证 Developer ID 签名，再将四个文件及清单一起放入 `vendor/dsh-cua/0.4.0-rc.2/darwin-arm64`。该目录不进 Git，开发启动会重新检查摘要。以后外部应用升级或移除不会影响已准备的副本。若校验失败，将失效目录移出后用已核实的同版本组件重新准备，重启 Electron。设置中的「电脑操作」会提示缺少组件、校验失败或启动时单独关闭预览。

开发副本默认仅供本机使用。确认有分发授权后，打包时显式指定同一份副本。

```sh
LOBSTERAI_DSH_CUA_TRANSPORT="$PWD/vendor/dsh-cua/0.4.0-rc.2/darwin-arm64" npm run dist:mac:arm64
```

构建时可将 `LOBSTERAI_DSH_CUA_TRANSPORT` 指向已获分发授权的单平台组件目录。目录包含 `frame-forwarding.json`、`frame-forwarding.node`、`shared-texture-ingress.node`、`shared-texture-hop.node` 和 `manifest.json`。清单使用以下字段。

| 字段 | 取值 |
| --- | --- |
| `version` | 与根目录 `package.json` 的 DSH 版本一致 |
| `target` | `darwin-arm64`、`darwin-x64` 或 `win32-x64`，每个架构单独构建 |
| `files` | 以上四个组件文件名到小写 SHA-256 摘要的映射 |

`frame-forwarding.json` 的 `platform` 与目标一致，`protocolVersion` 为 2。macOS 使用具有有效 Developer ID 签名的组件，打包时核对签名并保留原始字节。生成的 `app.asar` 存放文件摘要。随包助手可独立执行电脑操作，实时投屏另需上述组件。若安装包声明提供投屏组件但校验失败，或缺少官方执行器，本次启动禁用电脑操作。旧套件已移除，不提供自动回退。开发构建可用 `LOBSTERAI_DSH_CUA_TRANSPORT` 指向同一份显式输入。签名安装、升级、系统权限、跨平台投屏和退出回收需要在目标机器验收。
