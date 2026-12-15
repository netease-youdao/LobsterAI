# iOS 云端定时任务自动化回归

对应 [iOS 云端定时任务设计](2026-12-15-ios-cloud-scheduled-tasks-design.md)。本轮聚焦用户能否正确设置时间、管理计划、理解失败原因，以及网络或权限异常时是否会重复提交或显示过期内容。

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
| `testDialogCreatesReviewableDraft` | 选择每周示例，检查指令与周期，返回后确认放弃，不生成计划 |
| `testChineseMinutesInPrefilledDraft` | 从已有中文输入生成草稿，“每天八点三十分整理新闻”必须得到 08:30 和“整理新闻” |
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
