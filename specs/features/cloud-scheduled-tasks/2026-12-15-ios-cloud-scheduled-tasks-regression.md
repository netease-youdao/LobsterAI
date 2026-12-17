# iOS 云端定时任务自动化回归

对应 [iOS 云端定时任务设计](2026-12-15-ios-cloud-scheduled-tasks-design.md)。本轮聚焦用户能否正确设置时间、管理计划、理解失败原因，以及网络或权限异常时是否会重复提交或显示过期内容。

## 2026-12-17 生产环境真机回归

使用手机上已安装的 iOS 1.0.1，保留线上环境和「快速」模型。时间均为北京时间。仅通过 App 操作，未直接读写数据库。以会话回执和计划列表交叉核对创建结果，工具调用中的提示不计作创建成功。

| 时间 | 操作 | 观察结果 |
| --- | --- | --- |
| 17:32 | 回看用户报告的带标签会话「每天早上九点，发我北京天气」 | 会话标题保留「请创建云端定时任务」前缀，回答引导手动设置。无可见的定时工具调用和创建回执，随后核对列表未见北京天气计划 |
| 17:37 | 进入定时任务页 | 出现一次「请求过于频繁，请稍后刷新」。重试后显示 1 条原有计划，已启用，每天 10:00 |
| 17:38–17:44 | 从定时任务页新开带标签会话，原文重发一次 | 标题不再带前缀，读取文件后调用 `schedule_create`，进入「正在核对结果」。最终失败，耗时 5 分 22 秒，显示 1.82 积分和「任务中断后，未能确认工具操作的最终结果」。无确认卡，列表始终未出现天气计划 |
| 17:46–17:47 | 新建带标签会话发送 `2026-12-17 17:54 reply OK` | 24 秒后完成，出现 `schedule_create` 和已创建卡。打开详情核对标题「回复 OK」、指令 `reply OK`、快速、仅一次、17:54、Asia/Shanghai。创建会话显示 `deepseek-flash`、1.59 积分 |
| 17:47–17:49 | 暂停，改名为 `QA1217-OK`，保存后恢复 | 编辑保存后仍暂停。确认恢复和恢复后下次时间均为原定 17:54，无模型或价格更新提示 |
| 17:49:50–17:50 | 立即运行一次，打开进度、结果与左侧抽屉 | 会话曾提示「请求过于频繁，请稍后重试」，未再次提交，自行完成并返回 `OK`。会话显示 `deepseek-flash`、0.71 积分。详情和结果各有一条手动记录，抽屉有定时图标和「手动」，下次时间仍为 17:54 |
| 17:52–17:55 | 退到手机主屏幕后等待服务器触发，回到 App | 详情显示 17:54:00 计划、17:54:00 已受理，计划已结束。会话返回 `OK`，显示 `deepseek-flash`、0.70 积分。自动和手动各一条已完成记录，结果页按时间倒序，抽屉中只有手动执行带「手动」后缀 |
| 17:55–17:56 | 复制已结束的计划，在草稿中切换每周、周末及每月 31 日 | 保留指令和模型，时间待选，不能直接创建。选择每月 31 日 09:00 后提示跳过短月，预览为 12 月 31 日、次年 1 月 31 日、3 月 31 日。放弃草稿后列表仍为两条，「已结束」只显示测试计划 |
| 17:55–17:57 | 从执行会话返回详情、从历史创建回执再进详情 | 创建卡保留创建时标题，点详情可打开改名后的计划。两次进入详情均出现过限流提示，已有内容保留，一次自动恢复，一次点重试恢复 |
| 17:57 | 从详情删除本次临时计划，重新进入并检查两个页签 | 剩余 1 条原计划，启用状态和每天 10:00 不变。结果页只剩原有记录，抽屉保留两条测试执行会话，没有天气计划 |

本轮只触发一次立即运行和一次自动执行，App 显示合计 1.41 积分。加上天气复测和 OK 任务创建，两轮对话与两次运行共显示 4.82 积分。不含用户原有会话，未用账单或数据库复核。重复规则只验证了表单和云端时间预览。未验证天气确认卡的提交、模型下架回退、重复扣费保护或多节点故障恢复。

### 生产故障定位

原会话的标题和回复与 `CloudTaskService` 中本轮未获定时工具权限时的引导语一致。应对照两轮请求的 `scheduleTimeZone`、实际运行时发布版本、模型工具能力及解析后的 `manifest.tools`。本地配置不能证明某次线上请求命中了哪个节点。按 `CloudScheduleAgentIntent.explicit`，原句含「发」，正常调用应先给出确认卡，用户确认前不应启用计划。

生产 Elastic 的 `lobsterai-server` 日志中，17:31–17:44 仅见一条与复测时段和耗时吻合的 `TOOL_OUTCOME_UNKNOWN`。17:43:54.915 的 `CloudInterruptedRunRecovery` 记录了 `checkingSeconds=301` 和 `retries=8`。运行标识后八位为 `d404d46e`，尝试标识后八位为 `a308f18b`。重试次数指恢复核查次数。App 未展示该标识，关联依据为时间、终态和耗时。该次尝试能查到的慢请求为附件上传完成接口，HTTP 200，未见定时工具接口的具体响应。

17:38:52.839 有一条 `operation=step` 的 HTTP 503，耗时 21 毫秒，诊断号后八位为 `dfd141cc`。按核对时长反推，约 17:38:54 进入中断核查。时间接近，但 `CloudIngressMetricsFilter` 把含 `/steps` 的多个接口归为一类，未记录运行标识，不能确认 503 来自本次定时工具。建议按同一尝试核对运行端的步骤分发、`schedule.tool` 回执及完成事件，补充脱敏的步骤类型、错误原因和诊断号，避免在结果不明时新开一轮重复写入。

17:31:00–17:57:30 共查到 6 条 `operation=schedule` 的 HTTP 429。17:37:30、17:37:31、17:55:08、17:57:00 与本机列表和详情提示时间吻合。计数覆盖服务全量，不能按账号归属。建议读请求遵循服务端重试间隔，保留已加载内容并合并同时发起的刷新。

17:31:00–17:44:59，`CloudBackgroundJobs` 的 `schedule_due`、`schedule_retry`、`schedule_results` 和 `schedule_terminal` 共命中 102 条延期日志。另有 32 条含 `CLOUD_DATABASE_BUSY` 的记录。该错误可由云端和远控共用的 JDBC 并发保护触发。两组日志不能相加推算失败任务数，也不足以证明这次中断来自数据库负载或轮询周期。

## 2026-12-17 测试服真机回归

iPhone 16 Pro、iOS 27.3，覆盖安装本地最新源码构建的 1.0.1（17）测试包。核对安装回执、登录状态及「关于我们 → 测试模式」。以下为北京时间，均在手机 App 内操作，模型选择「快速」。**创建、修改、追问、取消、暂停和恢复通过。普通新会话出现过一次沙箱版本不一致，重试成功，原因待查。**

| 时间 | 真机操作 | 观察结果 |
| --- | --- | --- |
| 11:45–11:46 | 从定时任务页选择对话创建，移除标签，再从首页加号重新添加 | 标签位于输入框左上角，移除后回到普通输入区。点示例只填入文字，保留模型与语音入口 |
| 11:46–11:47 | 带标签发送 `2027-05-20 10:23 summarize QA1217 news` | 会话显示 `schedule_create` 和已创建卡。列表由 3 条增至 4 条。编辑页核对为仅一次、2027-05-20 10:23、Asia/Shanghai、快速，重开会话可见卡片 |
| 11:48–11:49 | 在原会话要求仅将 QA1217 时间改到 10:26 | `schedule_update` 返回确认卡。保存前列表仍为 10:23。重开会话后确认卡保留，保存后卡片、详情、列表均为 10:26，仍为 4 条 |
| 11:49–11:50 | 不加标签，在普通云端新会话发送 `Create a one-time cloud schedule for 2027-05-21 to reply only QA1217B.` | 先排队，随后提示「沙箱的运行版本与本轮任务绑定的版本不一致。」该轮显示 0.00，无成功卡，列表仍为 4 条 |
| 11:51–11:52 | 新建普通会话，以相同模型重发同一句，追问后仅回复 `11:38 Asia/Shanghai` | Agent 先问具体时刻。补充后保留 2027-05-21 单次语义，出现「创建并启用」卡。点取消后显示「操作已取消」，列表没有 QA1217B |
| 11:52–11:54 | 暂停 QA1217，按已暂停筛选，再确认恢复，最后删除本次临时计划 | 暂停数从 0 变 1 再回到 0，恢复时间仍为 10:26，无模型价格提示。详情无执行记录，清理后原 3 条计划均启用，执行时间不变，结果页没有新增测试记录 |

服务端排查可按 11:49–11:50 的失败轮次与 11:51 同一输入的成功轮次对照。核对 `RUNTIME_RELEASE_MISMATCH` 的实际抛出分支、消费节点构建版本、绑定发布与恢复协议。旧版 Java 节点不识别新增的 `schedule_*` 工具，可能在分配沙箱前的兼容性检查中拒绝任务。仅凭 App 无法确认是否存在新旧节点混用。重试成功不代表该问题已修复。

未直接访问数据库，未触发立即运行，未等到远期计划执行。保留测试会话供追溯。本轮没有验证到点调度、实际执行计费或并发复用。

## 2026-12-16 云端 Agent 与输入框标签回归

以[云端会话的定时任务标签与 Agent 工具设计](2026-12-16-agent-schedule-tools-design.md)为准。本次 UI 验证使用随工程构建的真实 SwiftUI 页面、独立模拟器应用与 URLProtocol 隔离响应，未连接测试库、真实模型或 Worker。

| 检查 | 结果 |
| --- | --- |
| iPhone 17 模拟器，AppNavigationStateTests、CloudScheduleTests、CloudScheduleStoreTests | 109 项通过。包括草稿与身份、时区、单次日期、过期、错误工具名、未知回执及版本不匹配 |
| testConversationScheduleTagCanBeRemoved | 从列表进入，核对标签在输入框左上方，选择示例不发送，移除标签和重新添加均保留示例文字 |
| testConversationScheduleTagCreatesInCloud | 深色、键盘、模型、语音和标签，首轮 POST tasks 验证时区、提示和模型，收到真实结构的模拟回执后展示计划 |
| testConversationCreatesScheduleInPlace | 原文 POST 续聊，创建卡可进入任务详情，返回列表 |
| testConversationReferencesLastExchangeAndReviewsRewrite | 先展示完整独立指令，提交原卡片版本和确认决定后显示创建成功 |
| testConversationCancelsScheduleReview | 取消只留下已取消状态，原会话可继续输入 |
| 原有 4 项交互 | 底部时间面板取消与确认、兼容入口缺时间追问、创建后暂停、外发前核对均通过 |
| 工程检查 | LobsterAI 正式工程 Debug 模拟器构建成功，9 项 UI 用例全部通过。开源审计及中英文 2507 个本地化键校验通过 |
| Java 与 Worker | 离线编译 Java 主源码和测试源码，跳过测试。变更的 mjs 通过 node --check，两个 MyBatis 映射文件通过 XML 语法检查。未执行服务端测试 |

测试服发布后，在真实云端核对新旧镜像的能力位、受控工具调用与事件回放。重点验证只执行一次没有变成周期任务，旧版本卡片无法覆盖列表修改，重复决定不产生第二个计划，创建已提交但 Worker 断开时能恢复回执。真实任务的调度、计费、沙箱复用和断线恢复仍待联调。

## 2026-12-16 会话创建回归（上一版）

上一版以[会话中管理云端定时任务](2026-12-16-conversational-schedules-design.md)为准。专用入口发送明确的简单指令会直接创建并启用，真实账号验收时不能沿用旧版“生成草稿后放弃”的步骤。以下写入用例使用模拟器内的隔离网络桩。

| 用例 | 检查内容 |
| --- | --- |
| `testDialogAsksForTimeBeforeCreating` | 缺时间不提交，点选 09:00 后才出现卡片 |
| `testDialogExternalActionRequiresConfirmation` | 外发指令先展示内容和时间，取消没有写入 |
| `testConversationCreatesScheduleInPlace` | 已有会话输入框直接发送，创建后保持原会话，卡片可进入任务详情 |
| `testConversationReferencesLastExchangeAndReviewsRewrite` | 原会话直接续聊，先核对改写后的独立指令，确认后创建 |
| `testChatChangesTheListedPlanUsingFullInstructionsAndCurrentVersion` | 查看后改成工作日 9 点，详情正文、原模型与预期版本均正确 |
| `testChatLostReceiptOnlyResolvesOriginalRequestInPlace` | 模拟丢回执，重发不再创建，原请求核对成功后在原位显示卡片 |
| `testChatLeavingBeforePreviewReturnsCannotCreate` | 离开时取消授权，迟到的有效预览无法提交 |
| `testChatCommandParsesWithoutRewritingInstructionsOrDefaultingTime` | “周末除外”“节假日跳过”等限制不能被当成正文，从而误建每天执行的任务 |
| `testChatTimeReplyCreatesOnceAndPausesTheReturnedCard` | 正确补时、暂停，持有任务卡时“改成表格”仍交给普通聊天 |

### 本轮执行记录

- iPhone 17 模拟器（iOS 27.2）通过 103 条 XCTest，含导航 38 条、计划状态 26 条、规则与请求 39 条。
- 两轮 XCUITest 分别通过 9 条和 5 条，去重后共 11 个场景。第二轮新增已有会话直接创建和引用上文后确认，复测了缺时间追问、创建后暂停恢复和外发取消。测试使用隔离的网络响应和固定服务端时钟。第二轮完成后 Xcode 收集模拟器诊断时找不到 `simctl`，用例结果和截图已导出。
- 中英文各 2494 个本地化键，两项开源审计和真机测试包构建通过。服务端已编译主代码与测试代码，未运行服务端测试。新增解析接口尚未与实际模型联调，未操作测试库或真实计划。
- 测试服安装包 1.0.1（17）已校验环境、签名和包完整性。安装时 iPhone 16 Pro 连接中断，CoreDevice 返回 1011。本轮未完成真机安装和真机界面验收。

## 2026-12-15 执行记录

| 验证项 | 实测结果 |
| --- | --- |
| 修复前对照 | 76 条中有 7 个方法失败，覆盖时间误填、规则校验、删除乱序和权限恢复 |
| 修复后 XCTest | 80 条通过，包括 31 条规则及请求测试、9 条状态测试、38 条导航测试、2 条接口及会话列表回归。覆盖了对照组的全部方法 |
| iPhone 17 模拟器，iOS 27.2 | 原 13 条 XCUITest 通过。真机发现问题后新增 5 条，修复后整组 18 条连续运行全部通过，用时 331.9 秒。此前出现过动画等待超时的管理用例本轮耗时 33.9 秒 |
| 真机与构建检查 | 测试包 1.0.1（17）签名、安装通过。中英文本地化各 2473 个键，全量公开代码审计通过。发布后真机已复测空筛选的“查看全部”。断网后的“重试”仍仅在模拟器验证 |

合计 98 条独立测试方法通过，其中 40 条定时任务专项 XCTest、40 条导航和接口回归、18 条页面用例。导航用例包含原有抽屉、会话及首页的回归。同一方法内多组输入和重跑结果不重复计数。

## 运行方式

在 `apps/ios` 下按 [公开构建说明](../../../apps/ios/AGENTS.md) 安装依赖。使用 Xcode 27.2 和已安装的 iPhone 17 模拟器。先运行单元和状态测试，再运行页面自动化。共用网络桩的用例串行执行。

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
xcrun simctl list devices available
export SIMULATOR_ID="<上一步列出的 iPhone 模拟器 UUID>"
xcrun simctl bootstatus "$SIMULATOR_ID" -b

xcodebuild test -workspace LobsterAI.xcworkspace -scheme LobsterAITests \
  -destination "platform=iOS Simulator,id=$SIMULATOR_ID" \
  -parallel-testing-enabled NO -jobs 2 \
  -only-testing:LobsterAITests/CloudScheduleTests \
  -only-testing:LobsterAITests/CloudScheduleStoreTests \
  -only-testing:LobsterAITests/AppNavigationStateTests \
  -only-testing:LobsterAITests/RemoteAPIClientTests/testScheduleRateLimitKeepsFieldAndVersion \
  -only-testing:LobsterAITests/RemoteConversationListBridgeTests/testScheduleEntryKeepsHistoryPositionUntilExplicitReturn

bundle exec ruby scripts/cloud-schedule-regression/run.rb "$SIMULATOR_ID" \
  -derivedDataPath "$TMPDIR/LobsterScheduleUITests"

ruby scripts/validate_localizations.rb
./scripts/audit_open_source.sh
./scripts/audit_staged_open_source.sh
```

单测可通过 `-only-testing:LobsterAITests/类名/方法名` 缩小范围。页面测试复跑单条时，在 Ruby 命令最后追加 `-only-testing:ScheduleUITests/ScheduleUITests/方法名`。失败时检查 Xcode 输出的 `.xcresult`、页面截图与辅助功能树。

### 测试隔离

[运行脚本](../../../apps/ios/scripts/cloud-schedule-regression/run.rb) 复制公开依赖和工程到临时目录，限定模拟器平台并设置独立 App 标识。仅在副本中把启动视图替换为 [测试宿主](../../../apps/ios/scripts/cloud-schedule-regression/ScheduleUIHost.swift)，加载实际的 `CloudScheduleView`、编辑器、结果页、状态管理和网络客户端。正常 App 不编译宿主或 UI 测试代码。

使用本地凭证和 `URLProtocol` 注入固定响应，拒绝未知接口。每条页面用例重新启动独立进程，写入仅改变该进程中的计划。模拟立即运行只返回拒绝，既不调用云端模型也不消耗积分。宿主模拟侧栏遮挡，系统前后台切换由 XCUITest 实际执行。登录、完整导航抽屉和真实调度不在宿主内。

## 测试矩阵

### 规则、状态和接口

| 覆盖面 | 检查内容 |
| --- | --- |
| 时间与解析 | 设备时区、GMT 转 UTC、跨年、夏令时短日和长日、闰日、中文分钟、中英文时间前缀、全角数字、原指令保真、多时间和非法时间保留原文 |
| 规则与字段 | 一次、每天、每周、每月的必填字段、切换频率、星期取值、月日范围、单日有效期、逆序与残缺范围、标题 Unicode 和正文 UTF-8 上限 |
| 编辑与恢复 | 编辑保留原时区、复制已结束的单次任务必须重选时间、失效模型不能静默换成默认模型、缺少日期字段时禁止套用新建默认值 |
| 服务端预览 | 只发送规则，拒绝空列表、无效时钟、任意项不可解析、过去或重复时刻、不同偏移下的同一时刻、逆序和超量结果。有效重试后可继续，不产生写入 |
| 提交与核对 | 请求 ID、计划版本和回执匹配、删除标记、手动运行丢失回执后重启只核对不重发、敏感授权不落盘、账号隔离 |
| 异常与权限 | 断网只读、429 退避、停用激活后仍允许暂停、401 刷新失败、403 后重新授权、跨账号晚到详情、删除后列表乱序返回 |
| 历史与结果 | 到点刷新退避、同一任务多次运行的分页去重、滚动中保留尾游标、终态不回退、已删除结果不复现、运行拒绝和计费错误分流 |
| 导航与接口 | 计划页返回来源、历史位置恢复、限流响应字段与版本、抽屉和会话导航相关回归 |

主要入口为 [CloudScheduleTests](../../../apps/ios/LobsterAITests/CloudScheduleTests.swift) 和 [CloudScheduleStoreTests](../../../apps/ios/LobsterAITests/CloudScheduleStoreTests.swift)。后者通过暂缓一次授权回调来控制请求先后顺序，不依赖睡眠模拟乱序。

### 真实页面操作

以下用例由 [ScheduleUITests](../../../apps/ios/scripts/cloud-schedule-regression/ScheduleUITests.swift) 驱动。每行对应一个测试方法。

| 方法 | 关键步骤及断言 |
| --- | --- |
| `testSidebarAndForegroundRestoreCreate` | 打开和关闭侧栏遮挡，退后台再返回，新建可点击。未填指令不能提交，自定义新建不显示时区选项 |
| `testManualCreatePauseResumeAndDelete` | 从空态填标题和指令，保存后进入详情，暂停、预览、确认恢复、确认删除，回到空态 |
| `testEnabledScheduleShowsDispatchHint` | 已启用且有下次时间时展示排队说明，不显示复制按钮 |
| `testPausedScheduleHidesDispatchHint` | 已暂停详情不显示排队说明或复制按钮 |
| `testFinishedOneTimeScheduleCopiesToDraftWithoutReusingExecutionTime` | 已结束详情没有排队说明，点底部复制按钮打开新草稿，名称和完整指令保留，必须重新选时间。放弃后仍为已结束 |
| `testFinishedCopyExplainsLimitAndStaysDisabled` | 计划数达到上限时，已结束详情显示原因，复制不可用，更多菜单仍有删除入口 |
| `testFinishedCopyRequiresReviewBeforeOpeningDraft` | 列表返回后才标记需复核。从列表点复制须提示，取消不创建。再从详情底部复制并确认后打开未提交草稿 |
| `testDialogCreatesAndPausesInPlace` | 选择每周示例，发送后显示回执卡片，卡片可暂停、恢复、进入编辑器 |
| `testChineseMinutesInPrefilledDraft` | “每天八点三十分整理新闻”创建成功后从卡片打开编辑，检查 08:30 和“整理新闻” |
| `testEditStaysPausedAndFilterCanBeCleared` | 空筛选恢复全部，修改暂停计划名称后仍可恢复，取消删除后详情仍在 |
| `testLimitDisablesCreate` | 数量达到上限，解释原因并禁用入口 |
| `testReadOnlyExplainsDisabledCreate` | 只读策略明确解释限制，禁止新建 |
| `testRetryInitialLoad` | 保持首屏请求断网，验证错误状态，恢复模拟连接后点重试，检查新建入口 |
| `testDamagedPreviewBlocksSaveUntilRetry` | 正文已填写但预览时间损坏，保存禁用。预览重试成功后可提交 |
| `testRejectedRunKeepsTheSavedModel` | 中文界面确认模拟试跑，拒绝后说明模型或工具配置问题，进入编辑核对原模型 |
| `testEmptyResultsReturnToList` | 查看空结果并返回任务列表 |
| `testRejectedOccurrenceExplainsFailureWithoutOpeningConversation` | 拒绝记录解释原因，不提供无效会话入口，能按计划名返回详情 |
| `testExpandAndContinueReadingResult` | 展开摘要，按游标拼接第二段，到末尾不再显示继续阅读，收起后恢复摘要 |

## 缺陷复现与验收

修复前，在 76 条定向测试中有 7 个测试方法失败。下面按用户影响归类，同一测试方法可包含多组输入和多项断言。

| 复现场景 | 修复后的验收标准 |
| --- | --- |
| “每天八点三十分整理新闻”被识别为 08:00，“三十分”残留在指令里 | 时间为 08:30，只保留“整理新闻”。无法确认的分钟、时间范围或多时间不继承旧时间 |
| 不存在的日期、越界周几、残缺或反向有效期进入预览 | 仅完整有效的当前规则能预览和保存。无效输入不能复用上次成功的预览 |
| 删除回执后，之前的列表才返回，随后的刷新又断网 | 旧列表不能让已删任务重新出现，删除完成后没有待核对项 |
| 单计划历史被拒绝访问，权限恢复后仍不能管理 | 立即移除敏感数据和详情焦点，重试从列表恢复读写能力 |

另补测缺失日期字段的旧数据、损坏的预览、401 二次拒绝和预览条数，避免默认时间误填、保存无反馈或残留上一个权限范围内的结果。

页面自动化还发现空筛选的“查看全部”和首次加载失败的“重试”在辅助功能树上存在，但无法稳定点击。诊断中两个滚动区域重叠，出现了两个相同的“重试”按钮。真机直接点击“查看全部”可以返回。保留两个分页的滚动位置时，应把当前分页置于最前，向辅助功能隐藏另一页的列表内容，并把 44 pt 点击区域设置在按钮内部。

## 真机核对

2026-12-15 使用连接测试环境的 iPhone 从实际抽屉打开计划列表。两条新建路径均可进入，使用内置示例生成的每日草稿预览为 12 月 16 日 08:30。自定义创建采用设备时区，空指令不能保存。每周模式取消全部星期会清除旧预览并提示补选，单选周日后返回 12 月 20 日周日 18:00。两份表单均选择放弃，原有计划数量和启用状态不变。中文数字分钟表达由自动化用例单独检查。

## 测试服发布后真机联调

2026-12-15 使用 iPhone 测试包 1.0.1（17）连接测试服，在个人空间创建两条临时计划。两条计划都选用 DeepSeek-Flash，指令为 `Reply only OK. Do not use tools.`。下表时间为北京时间，入队及完成时刻取自测试库的云端运行记录。本轮实测与前述隔离测试分开统计。

| 触发方式 | 入队时刻 | 完成时刻 | 结果页与云会话 | 个人积分实扣 |
| --- | --- | --- | --- | ---: |
| 月度计划立即运行 | 19:26:31.943 | 19:26:52.105 | 均为 `OK`，标记为手动 | 0.309268 |
| App 在后台，单次计划原定 19:31:00 | 19:31:01.783 | 19:31:22.943 | 均为 `OK`，计划已结束 | 0.311668 |

每条计划各产生一条触发记录、一次云端运行、一次模型调用和一笔已结算的个人用量。两次运行均成功，调度重试次数均为 0，合计扣除 0.620936 积分。实际模型均为 `deepseek-flash`，执行配置未包含图片或视频生成工具，未复现“请选择可用模型”。本次定时入队距计划时刻 1.783 秒，单个样本不能推断扫描周期或延迟上限。

| 操作 | 真机观察与核对结果 |
| --- | --- |
| 自定义创建、暂停、编辑、恢复 | 新建未要求选择时区，保存为 `Asia/Shanghai`。暂停后改为每月 30 日会提示跳过缺少该日期的月份。再改为每月 2 日 20:00 后预览更新，保存后仍暂停。恢复确认和手动运行后的下次时间均为 2027-01-02 20:00 |
| 对话创建、切到后台、回到前台 | 从结果页新建，解析当天 19:31 的一次性计划。保存后回到手机主屏幕，云端独立完成。回到 App 后详情自动显示“已结束”和一条已完成记录，无需手动刷新 |
| 结果与导航 | 结果按时间倒序，手动记录有明确标记。从详情可打开对应会话再返回，点结果标题能回到正确计划 |
| 筛选、复制和取消删除 | “已结束”只显示一次性计划。复制后保留指令和模型，时间待选且无法直接保存。退出草稿没有新增计划。取消删除后原计划和计数不变 |
| 列表删除、详情删除与清理 | 先在列表删除单次计划，“已结束”变为 0，“查看全部”可点击，结果只剩手动记录。再从详情删除月度计划，结果清空。重新进入后原有计划的数量、启用状态和时间不变。测试库确认两条临时计划均已删除，下次执行和扫描时间为空，两个云会话及对应结算均保留 |

### 真机发现的问题与修复

- 一次性计划详情曾同时显示“已结束”和“到点后云端会安排执行，繁忙时可能排队”。现仅对有有效下次时间、无需处理且云端自动触发未关闭的已启用计划显示排队提示。
- 已结束详情原来只能从更多菜单复制。按[设计第 2.4 节](2026-12-15-ios-cloud-scheduled-tasks-design.md#24-计划详情)，现将复制按钮固定在详情底部，列表仍可从更多菜单复制。两个入口都从最新详情读取完整指令和复核标记，不直接运行任务。

修复后重新编译并覆盖安装了同版本号的真机测试包，已核对签名、测试环境及安装回执。上述交互在模拟器上复测，未在真机再次触发任务或扣费。

## 真实环境边界

本次只验证个人空间同一模型的手动和定时执行各一次。没有主动制造多节点竞争、服务重启、执行超时或扣费失败，不能据此判断故障接管和重复扣费防护在这些场景下的表现。另需覆盖 iOS 15 真机、辅助功能大字号、跨设备编辑冲突与跨日调度。不要用现有用户计划代替执行样本。
