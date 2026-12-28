# App 查看与配置电脑定时任务设计

2026-12-26 · 设计稿，待实施。客户端基线 `87c83fba5`。配套服务端协议见 lobsterai-server 仓库 `docs/specs/mobile-remote-control/feature-2026-12-26-desktop-scheduled-tasks.md`。以下新增入口、权限及接口均为拟议行为。

## 1. 目标与现状

用户在外出途中把办公室电脑上的工作日早报从 08:30 改到 09:00，在手机确认这台电脑已经保存。次日可查本轮是否完成、有没有可读结果，必要时基于结果追问。**任务属于用户选中的电脑，手机负责设置与查看，电脑负责保存、计时和运行。** 手机退出不影响已保存的任务。电脑关机或应用退出期间无法代跑。

| 已有入口 | 本次衔接 |
| --- | --- |
| iOS、Android 抽屉的[云端定时任务](../cloud-scheduled-tasks/2026-12-15-ios-cloud-scheduled-tasks-design.md) | 沿用「任务 / 结果」分段，按能力增加执行位置。原云创建、对话卡、返回路径、模型和用量行为保留 |
| 远控页的[电脑定时任务和 IM 历史](../account-cloud-sync/2026-12-16-scheduled-and-im-history-design.md) | 原「电脑定时任务」直达该电脑的「结果」。仍可只读、按原资格追问。无管理能力时不要求升级才能看旧结果。IM 入口不变 |
| 桌面[定时任务页](../../../src/renderer/components/scheduledTasks/ScheduledTasksView.tsx) | 本机和手机操作同一份定义，桌面收到提交后的变更事件。手机无需从会话列表寻找任务 |
| HarmonyOS 现有[远控抽屉](../../../apps/harmony/entry/src/main/ets/components/SessionDrawer.ets)及电脑管理 | 按电脑入口接入相同的计划和结果页面。该端需新增历史读取与追问接入，先核实设备登记兼容性 |

不把计划导入云端或另一台电脑，不改变云端 `/api/cloud/v1/schedules`、普通远控会话命令、文件授权和 IM 投递。首版以用户明确操作的表单为入口，远控聊天模型不能代用户提交。

## 2. 用户路径

| 场景 | 用户操作 | 完成标志 |
| --- | --- | --- |
| 首次使用 | 在电脑「连接手机」选中手机，授权查看或管理。手机进入「定时任务」选择该电脑 | 显示可用的操作，未获授权时给出电脑端路径，无需重复绑定普通远控 |
| 新建早报 | 选办公室 Mac，点「＋」，输入指令，选工作日 09:00，查看预览并确认 | 电脑回执生效，手机打开详情。桌面任务页立即出现一条记录，云端和家用电脑没有新增 |
| 修改暂停中的任务 | 修改时间和指令，保存后离开 | 保持暂停。只有点「恢复」并核对时间后才生效 |
| 临时运行一次 | 从暂停任务的详情点「立即运行」 | 看到本次运行及真实状态，计划仍暂停。试跑可能消耗积分 |
| 回看与追问 | 从某电脑「结果」或任务详情点某次已同步记录 | 阅读该次正文，首次提问创建普通会话，再次打开可以回到同一会话，不改变计划 |
| 电脑失联 | 在手机上查看昨天的结果或核对刚才的保存 | 已同步结果仍按原授权可读。保存结果未知时查原操作，不让用户通过重复创建来试探 |

## 3. 页面与交互

### 3.1 导航和多设备

- 抽屉保留一个「定时任务」入口。新入口可见性按云计划能力、电脑计划能力、可读电脑历史三者取并集。只有云端时保持旧页面。只有一个可用位置时直接进入。多位置首次从抽屉进入时优先延续原云位置，无云端时让用户明确选择电脑。从电脑或云端的专属入口进入时定位原目标。
- 顶部位置菜单逐台显示设备名、实例标记和在线状态。两个同名设备用平台、实例标记区分，内部按 deviceId 选取。切换不影响首页默认目标、远控会话筛选或云对话草稿。设备被移除、授权变化或服务异常时不自动选另一台。
- 位置固定在新建、编辑、预览和删除确认页上方。中途切换须明确放弃当前编辑，不能把指令带入另一位置。返回保留原分段、筛选、展开项和滚动锚点。若当前计划在电脑上被删，关闭编辑并刷新列表，保留提示。
- 「任务」取在线电脑的计划。「结果」取当前电脑已同步的授权历史。只有结果权限时直接进入「结果」并保留连接或授权指引。不能由结果倒推计划总数、运行中数量或设置开关。

### 3.2 手机示例

```text
☰         定时任务          ＋       ‹          工作日早报        ⋯
        办公室 Mac ▾                         办公室 Mac
       [任务]    结果                      下次  周一 09:00 上海时间

工作日早报                已启用         周一至周五 09:00
周一至周五 09:00 · 上海时间             主助手 · 跟随默认模型
下次 周一 09:00    上次 成功             汇总昨天的公开行业动态，列出来源。
                                       编辑     暂停     立即运行
项目回顾                  已暂停
每月 1 日 10:00                        运行记录
上次 12 月 1 日 · 执行失败              12 月 25 日 09:00   成功       ›
                                     12 月 24 日 09:00   执行失败    ›
```

1. **列表**按创建时间倒序。每项展示名称、规则、时区、下次时间和最近一次状态。启用、暂停、单次已结束与当前是否运行分别显示。暂停中的试跑可同时显示「已暂停」和「正在运行」。只有读取成功且没有下一页及可见记录时才显示「这台电脑还没有可查看的定时任务」。
2. **详情**按权限展示完整指令、Agent、模型、工作区名称、计划规则、最近运行和投递状态。执行失败与执行成功但未送达使用不同提示。旧规则和特殊来源显示具体只读原因。超长、无法无损编辑的配置只读，不把截断文字送回电脑。
3. **运行记录**按开始时间倒序。日期、运行耗时、状态和投递状态来自电脑。只有存在授权历史引用才可阅读该次正文。分别显示「结果同步中」「仅有运行状态」「暂无可读结果」和「结果已删除」，不能把没有同步正文解释为执行失败。无法证明具体原因时用「暂无可读结果」。
4. **确认与反馈**。暂停只影响后续。运行中允许「停止本次」，收到请求回执先显示「正在停止」，终态以原 runId 为准。不得自动停止下一轮。删除入口置于更多菜单，运行中禁用。二次确认展示电脑和任务名，并说明「将删除这台电脑上的计划和运行记录，相关已同步结果也会按同步规则移除。会话和文件会保留。」执行完毕后的自动清理按原桌面规则处理。
5. **冲突**。编辑期间变更仅提示，不覆盖输入。用户可对比「电脑当前设置」与「我的修改」，重新选择要提交的字段，再次预览。新版本不能自动替换旧版本静默保存。执行、停止和删除发生冲突时直接刷新状态，不重放危险动作。

### 3.3 新建与编辑

| 字段 | 表单行为与映射 |
| --- | --- |
| 任务名称、指令 | 名称去首尾空白后 1–100 个 Unicode 码点，指令非空、最多 16 KiB UTF-8。多行编辑。指令不作为列表摘要、埋点或通知内容 |
| 执行位置和 Agent | 锁定选中电脑，从该电脑的 `/agents` 读取启用且默认工作区可用的项。提交 `agentId,version,defaultWorkspaceId`，默认选可用主助手。现有计划不换 Agent |
| 模型与目录 | 默认跟随电脑上的 Agent，或从同机 `/models` 选 `modelRef,expectedVersion`。展示名称和倍率仅供参考。工作区仅展示默认目录名称，不允许手机提交本机路径或浏览目录 |
| 执行一次 | 在明确时区中选未来时间，将用户选定瞬间转为 UTC `at`。不存在的本地时间要求改选，重复小时展示偏移供用户确认。新建禁止 deleteAfterRun |
| 日历周期 | 每小时、每天、每周多选、每月 1–31 日和自定义五段 cron。工作日 09:00 为 `0 9 * * 1-5`。提示每月 31 日在短月跳过。默认时区来自电脑，新规则附 IANA tz，手机时区不同则并列本地对照 |
| 固定间隔 | 1 分钟至 365 天的整分钟，明确首个时点，用 `everyMs,anchorMs` 持久化。与每天固定钟点区分，编辑无关字段不漂移 |
| 生效方式 | 新建可选「保存并启用」或「保存为暂停」。编辑保持启停状态，启用、恢复、立即运行是独立意图。暂不提供 IM、Webhook、收件人、会话绑定、自动删除或附件配置 |

点「下一步」才向电脑发起 preview，不在每次输入时联网。确认页给出位置、Agent、工作区、模型、规则、至多三个候选时间和启停状态。暂停计划显示「恢复后预计」，不显示虚假的下次执行。提示电脑需开机并运行应用、任务可能使用完整权限自动调用工具和消耗积分。跨过首个候选时间、目录或规则改变、预览过期后需重新确认。保存期间禁用重复提交。

## 4. 实现方案

### 4.1 设备授权与数据隔离

[连接手机面板](../../../src/renderer/components/remote/RemoteControlPopover.tsx)新增已连接手机及授权详情。用户在本机按手机选择「关闭 / 查看 / 管理」。未授权时默认关闭。「查看」明确包含合格个人计划的指令。「管理」在读、控制授权之外单独确认，展示手机名、当前电脑与账号空间。

> 允许这台手机管理个人定时任务？它可以创建、修改、立即运行和删除任务。任务能以本机完整权限访问文件、调用工具并消耗积分，执行时不会逐次询问。

现有 [DSH 定时执行](../../../src/main/libs/dsh/dshScheduledTurn.ts)会自动批准并使用完整权限。此次选择代表用户信任指定手机进行无人值守操作。不能通过同账号自动连接、授权查看历史、设置 Agent、同意普通会话或默认开启功能开关取得这项权限。撤销后本机立即停止接受新操作，并向服务端同步。授权页说明已保存的计划仍按原配置运行，允许用户进入任务页查看和暂停。若客户端无法安全保存本机授权证据，禁用管理。

| 本机证据 | App 可见内容和动作 |
| --- | --- |
| 当前 owner、发布目标、Agent 和已有会话均通过校验的个人 agentTurn，无会话绑定、外部投递、特殊目录或无法保真的配置 | 「查看」可读指令与状态。「管理」可按 allowedActions 操作。模型或目录暂不可用时，允许暂停与停止，拒绝启动 |
| 同属当前用户且可披露的 IM、Webhook、系统事件、会话绑定、特殊目录、自动删除、复杂旧规则 | 仅展示安全摘要及原因。隐藏指令、会话、收件人、路由和路径，回电脑处理 |
| 无主、待核对、跨账号、跨空间或环境、隔离、内部维护、归属损坏 | 无列表项、无数量、不可通过直接传 ID 查询 |

[来源归属](../../../src/main/remote/remoteStore.ts)必须存在真实的 `sourceOwner('cron:'+taskId)`，并通过 [发布来源](../../../src/main/remote/remotePublicationOrigins.ts)校验。只调用 canUseSource 会放过部分本机无主记录。creation_guard_version 仅用于区分旧任务来源。每次读取、处理异步结果、获取许可、提交与执行时检查相应身份。切账号、换环境或授权失效丢弃旧响应并清除敏感视图。

[Host Bridge](../../../src/main/libs/dsh/dshHostBridgeWiring.ts)保留审批与实际工具入口的双重只读检查。带 remoteRequestId 的 list 参照 [Agent 设置工具](../../../src/main/libs/dsh/dshRemoteAgentSettingsTool.ts)核对当前轮次，用可信 commandId 和 runId 调用本机对应的 `POST /api/remote/v1/devices/{deviceId}/desktop-schedules/tool-access`。由服务端根据原命令复核发起手机的查看资格，只返回裁剪后的安全摘要。原始 tasks 与 formatScheduledTaskLine 都会暴露敏感信息，两处都要替换为安全投影。缺失可信来源时不透露内容。远控轮次及其子代理不能调用表单的管理协议。

### 4.2 客户端协议

- 沿用登录身份、手机或电脑自身设备凭据和成对数据目标头。新端在 `GET /api/remote/v1/capabilities` 和原连接票据请求中自愿携带 `X-Remote-Desktop-Schedules: desktop_schedules_v1`。不修改原设备注册能力数组。原历史读与追问能力分别协商。新桌面按当前 connectionGeneration 发布定时能力，重连重发。
- 使用前缀 `/api/remote/v1/devices/{deviceId}/desktop-schedules`。手机 GET `/capabilities` 获取 timeZone、serverTime、binding、actions 与限制，POST `/operations` 提交 list、get、runs、preview、create、update、setEnabled、runNow、stopRun 或 delete。查看和管理分开判断。pause、resume 是 setEnabled 两个方向的权限值。电脑经 `/presence`、`/access`、`/operations/claim`、`/changed` 声明、维护授权、领取和通知。
- 手机保存操作 ID 后发送。请求携带 schemaVersion=1、operationId、type、bindingId、bindingVersion、accountEpoch、issuedAt、expiresAt 和动作参数。计数版本和账号代次用十进制字符串，两个修订值均作不透明字符串处理。新建、编辑、恢复、立即运行带 previewId，编辑仅发送 patch。操作既有任务带 scheduleId 与 expectedRevision，试跑和删除还带 expectedActivityRevision，停止带 expectedRunId，删除带 confirmDelete=true。
- `GET /api/remote/v1/desktop-schedule-operations/{operationId}` 只查原 ID。读到 accepted 或 claimed 显示「等待电脑」，applying 显示「正在处理」，reconciling 显示「结果待核对」。succeeded 为读取完成，applied 为本机变更已提交，rejected、expired 保留原因。试跑的 applied 仅表示已登记启动，结束状态来自 runs。HTTP 成功不能直接关闭编辑页。
- `desktop-schedule.operation.updated` 到达后查原回执，`desktop-schedule.changed` 合并刷新当前前台页。服务端 `retryAfterMs` 优先，前台操作查询按 1、2、4、8 秒退避，后台停止轮询。只读取当前设备，恢复连接先查原 ID 或 `GET /operations?unresolved=true`。只读操作至多 30 秒，修改至多 60 秒，预览最多 2 分钟。新页面不反复触发上一页请求。
- 以服务来源、用户、scope、dataSpaceId、dataGeneration、手机、电脑、授权版本划分页面和待核对标识。配置、预览、草稿与原始正文仅在前台内存。只持久化必要的非正文操作标识。列表游标按设备及页面类型隔离。失效回首页。修改回执丢失先读原 ID，在有效期内只能重送相同 ID 和原始请求。内容已丢失就只查，不根据表单重建。

### 4.3 Electron 保存和调度

1. 仿照 [Agent 设置独立协议](../../../src/main/remote/remoteAgentSettingsProtocol.ts)在主进程新增定时管理模块，通过 [remoteBridge](../../../src/main/remote/remoteBridge.ts)注册、领取和恢复。由 [DSH 初始化](../../../src/main/libs/dsh/dshBootstrap.ts)注入现有单例 [LobsterScheduler](../../../src/main/scheduledTask/lobsterScheduler.ts)。渲染端只通过 preload 和受控 IPC 授权，不能把网络 JSON 直接转发到 IPC 或模型工具。
2. 新增本机授权、公开 scheduleId 与真实 taskId 映射、配置修订、活动修订、短时预览及操作回执。配置修订覆盖规则、启停和所有执行配置。运行状态推进活动修订，自动停用同时推进配置修订。IPC、桌面表单、工具、本机清理与远控共享修订规则。现有 updated_at 随运行变化，不能作保存条件。分页查询按权限过滤与键集游标分批读取，避免直接全量 listTasks。
3. 复用 [Schedule 类型](../../../src/scheduledTask/types.ts)以及 parseCronExpression 和 computeNextRunAtMs。执行前在本机解析 Agent 对应的默认目录、目录可用性与模型。创建用 `isolated / now / agentTurn / sessionKey=null / delivery.mode=none`。编辑必须保留不可见字段，未改时间和启停时保留下次时间。对齐 [TaskForm](../../../src/renderer/components/scheduledTasks/TaskForm.tsx) 对旧规则的保留逻辑，避免把表单里的启用默认值带回暂停任务。
4. claim 后先落原领取凭据和未开工证据，再申请 permit。未过期的唯一许可和本地授权都有效才执行。SQLite 同一事务复验身份、版本、受影响运行，提交来源绑定、定义或运行事实、预览消费和原操作回执，之后广播 Refresh、StatusUpdate、RunUpdate 等相应事件。对 `/desktop-schedule-operations/{operationId}/result` 上报失败，只补发同一结果。重连用 settle 结算原证据，不重新执行已发许可的请求。许可响应丢失时先核原许可，确认不能再开工且有完整未执行证明时才报拒绝。
5. 立即运行沿用 startRunNow，把本次 runId 和操作绑定到启动事务，提交后启动 DSH。启动与本地 tick 及其他手动触发互斥。stopTask 之前原子校验运行标识。删除前再次校验无运行或未确认启动。按显式删除路径清计划、运行和通知，让 [历史账本](../../../src/main/remote/automationHistoryLedger.ts)登记删除，禁止传 deleteSessions 或假借本地空间清理跳过同步删除。
6. 电脑默认每 15 秒检查。启动与唤醒按既有策略跳过超过一个检查周期的旧时点，已过期单次关闭。周期任务在完成后计算后续时点，提前手动运行不消耗仍未到期的单次时点。不能补造未记录的运行。电脑网络离线仅说明手机无法控制，不能推导应用是否正在本机运行。

### 4.4 运行与结果

电脑的 runs 按 `startedAt,runId` 倒序，默认每页 20 条。可返回 running、success、error、stopped、skipped 及独立投递状态。整机结果继续 `GET /api/remote/v1/automation-history?deviceId=…&kind=scheduled&actions=1`，每页至多 8 条，只有原四种终态。

本机按当前来源、授权代次和 `automation_objects.local_id=runId` 查找已发布、未删除的唯一对象，附 `historyRef={id,sourceId,revision}`。id 是历史对象，sourceId 是历史授权标识，均与 taskId 和 runId 不同。点某次结果走新增 `GET /api/remote/v1/automation-history/{id}?deviceId=…&sourceId=…&actions=1`。无引用时可看整机已同步结果，不按名称或共享会话的最后一条回复匹配。不能通过任务详情绕过[历史发布规则](../../../src/main/remote/automationHistory.ts)。

成功、有正文、服务端允许追问且电脑可控制时按原 follow-up 发送。已有 sessionId 时按普通会话授权打开，其含义是关联的追问会话。不能把该 ID 当作定时执行的原会话。结果的 partial、deliveryFailed 和正文是否存在分别展示，不重新投递。

## 5. 边界情况

| 状态 | 界面与恢复 |
| --- | --- |
| 已连接但未授权、电脑不支持管理、旧服务端 | 分别展示授权路径、升级提示或原入口。管理不可用不会阻断云计划、历史、IM 或远控会话 |
| 电脑失联、手机断网、历史同步暂停 | 当前前台最多保留 120 秒已授权计划摘要并标注采集时间，清除指令和预览。无摘要提示连接。电脑离线但手机可联网时可按历史授权读已同步结果。禁止离线提交和自动补发 |
| 无权限、换号、换团队、换服务、移除电脑 | 清页面、草稿和引用，停止轮询。待核对 ID 按原范围隔离，迟到数据不能进入其他账号或设备 |
| 目录或模型已更改、一次性计划过期 | 刷新可选项并重新预览。不能自动切换为另一模型或把一次任务改成每日重复 |
| 保存期间退到后台、App 被杀、WS 提示丢失 | 恢复时核对原操作，不恢复敏感正文，不自动创建第二份计划。完成信号可重复或乱序，按 statusVersion 前进 |
| 版本冲突、运行刚结束、历史页被删 | 显示最新事实，仅在用户重新确认后发新意图。任务不存在与权限不足不泄露他人资源。历史不可访问时关闭已过期正文 |
| 服务端限流、远程调度模块故障 | 合并请求、遵从 retryAfterMs，不新建 WS 或密集轮询。不阻塞桌面本地启动、普通会话、审批和原定时任务 |

## 6. 实施落点

| 端 | 入口和拆分 |
| --- | --- |
| Electron | `src/shared/remote` 放稳定常量和类型，`src/main/remote` 独立协议与访问校验，`src/main/scheduledTask` 维护调度提交与本机证据。桌面授权 UI 通过独立 IPC handler、preload、renderer service 与主进程通信。保持本地表单与手机冲突提示一致 |
| iOS | [AppRootView](../../../apps/ios/LobsterAI/App/AppRootView.swift) 和 [AppDrawerShell](../../../apps/ios/LobsterAI/App/AppDrawerShell.swift) 拆开云能力与页面路由。在 Remote 下新增独立视图、状态与协议，复用 [RemoteSessionService](../../../apps/ios/LobsterAI/Remote/RemoteSessionService.swift) 和 [历史页](../../../apps/ios/LobsterAI/Remote/RemoteSessionsView.swift)。补 API 路径脱敏、工程引用、双语、iOS 15 回退、分屏、大字号和 VoiceOver |
| Android | [MainActivity](../../../apps/android/app/src/main/java/com/youdao/lobsterai/MainActivity.kt) 只路由。新增 Compose 页面与独立状态，沿用 [RemoteDevices](../../../apps/android/app/src/main/java/com/youdao/lobsterai/RemoteDevices.kt) 的设备与网络栈、RemoteLogPath 脱敏，复用 [AutomationHistory](../../../apps/android/app/src/main/java/com/youdao/lobsterai/AutomationHistory.kt)。处理配置变化、进程恢复、TalkBack 与中英文资源 |
| HarmonyOS | [Index](../../../apps/harmony/entry/src/main/ets/pages/Index.ets) 和 SessionDrawer 增加电脑入口。沿用 [DesktopCatalog](../../../apps/harmony/entry/src/main/ets/model/DesktopCatalog.ts)、[RemoteJsonRequest](../../../apps/harmony/entry/src/main/ets/model/RemoteJsonRequest.ets)，补齐协商头、历史与本功能模型。不得把写请求加入通用自动重放列表。当前服务端手机登记仅接受 ios、android，先用实际账号服务核对 mobile 设备身份与数据目标头。若需新平台值，先完成单独兼容升级，不冒报平台 |
| 共同 | 可复用云端页面控件，不共用云计划 ID、持久化队列、日历计算、云会话标签或请求地址。公开构建只包含公共协议和 UI，沿用既有登录与环境抽象 |

## 7. 验收标准（待执行）

先接入 iOS、Android，HarmonyOS 在设备登记兼容性完成核实后独立放量。

1. 对 iOS、Android、HarmonyOS 使用相同契约样例，分别连接 macOS、Windows。覆盖仅云端、仅电脑、两者皆有、历史只读、多台同名电脑、旧 App 和旧桌面。切换无错路由，远控老入口仍可用。
2. 在手机新建、编辑、暂停、恢复、立即运行、停止与删除，核对电脑页面、SQLite、实际 DSH 启动次数和重启后状态。反向从电脑改动并在手机刷新，双端同时保存只有匹配版本的一方成功。
3. 对比电脑与手机显示的跨时区、31 日、夏令时跳时和回拨、间隔锚点、提前试跑一次性计划、长时间休眠的结果。预览与浏览产生零次执行。
4. 测试无主任务、特殊投递、跨账号和环境、仅有普通远控权限、管理授权撤销、旧许可、模型及子代理请求。确认无提升权限、无目录或指令从旧工具输出泄露。
5. 在受理、领取、许可、提交、回执各阶段断网并重启，模拟快速连点、双手机并发、停止旧轮、撤权后结算。原操作最多一次本地变更或启动，结果无法证明时保留待核对。
6. 同一会话连续运行两次、两项同名计划、未同步、正文截断、投递失败、删除与清理、追问已关联分别验收。确认正文精确对应所选运行，不自动发消息或改变计划。
7. 页面进后台、设备切换、手机无网、服务端限流和降级期间核对日志与磁盘不含指令或私密目标。对照关闭该能力时本机启动、定时触发、前台审批与普通远控延迟，验证无空轮询。
