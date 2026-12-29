# 低积分优惠输入框浮窗设计文档

状态：Draft（设计已定，客户端实现中；服务端无改动）  
日期：2026-12-25  
分类：功能  
参考：Codex 输入框上方的轻量浮窗；现有侧边栏 `LowCreditPurchaseOfferCard`、会话内 `CreditQuotaExhaustedBanner`  
适用范围：桌面端 Cowork 首页输入区与会话详情输入区；不含桌面悬浮球（Companion）与委派任务详情页

## 1. 概述

### 1.1 问题/背景

低积分购买 offer（服务端 `LowCreditPurchaseOfferService`）在余额 ≤ 阈值（首充 100 / 老用户 500）时由客户端调用 `activate` 创建，
但用户在主界面看到它只有两条路径，都很弱：

1. **侧边栏卡片** `LowCreditPurchaseOfferCard`：只在侧边栏展开、且该槽位没有被更新提示占用时出现。会话进行中用户很少看侧边栏底部。
2. **会话内耗尽横幅** `CreditQuotaExhaustedBanner`：只在任务因积分耗尽失败（系统消息 errorKey 为 `QuotaExhausted` / `FreeQuotaExhausted`）时出现。

数据（`low_credit_purchase_offers`，campaign `low_credit_purchase_2026_09`）：

| 事实 | 数值 |
|---|---|
| first_purchase：余额 1~100 时发的 offer 转化率 | 7.2% |
| first_purchase：余额 0 时发的 offer 转化率 | 2.6% |
| first_purchase active 持有者后来按原价付款 | 2,300 人（订阅 2,528 单 / 65,197 元；加油包 972 单 / 29,403 元） |
| returning_purchase：30 分钟窗口过期 | 77% |

也就是说：**折扣已经发到用户账户里了，但大部分人是在任务失败之后才第一次看到它，或者根本没看到。**
余额还有 1~100 时发出去的 offer 转化率是耗尽后的 2.8 倍，而这一段目前只有侧边栏一个曝光位。

用户在主会话区加横幅的方案被否决：横幅插在消息流里会打断阅读、占据视觉重心，属于"产品想说话"而不是"用户需要知道"。
本设计改为参考 Codex 的做法：在输入框正上方放一个**不占布局的单行浮窗**，用户抬眼就能看到，忽略也不碍事。

### 1.2 目标

1. 当用户账户里存在**有效且有折扣**的 offer、且余额 ≤ 阈值时，在输入框上沿展示一行浮窗，用户无需等任务失败。
2. 浮窗不改变输入区布局、不挤压对话区、不遮挡输入框及其弹出层。
3. 不打断正在进行的任务：任务运行中不新弹出，等本轮结束再出现。
4. 用户可以一键关闭；关闭后同一 offer 窗口内不再出现，不重复打扰。
5. 点击主按钮直接带 `offerToken` 打开收银台对应标签页，折扣可直接使用。
6. 全程客户端实现，服务端接口与配置零改动。

### 1.3 非目标

- 不改服务端：阈值（100 / 500）、折扣率、returning 的 30 分钟窗口、`activate` 接口行为都不动。
- 不改"轻量余额刷新也激活 offer"（原建议 #1）：数据不支持，见 §8。
- 不替换侧边栏卡片与耗尽横幅，二者保持现状；本浮窗是额外交付位。
- 不在桌面悬浮球、委派任务详情页展示。
- 不做"无折扣"的余额提醒（那是 `EnterpriseQuotaPrompt` / 耗尽横幅的职责）。
- 不做 A/B 实验框架；靠新增埋点事件在 7 天复盘中对比。

## 2. 用户场景

### 场景 1: 任务进行到一半，余额掉到阈值以下

**Given** 用户从未付费，账户有 300 免费积分，本轮任务已用掉 210  
**When** 本轮任务结束，客户端收到 `QuotaChanged` 并完成额度刷新，服务端返回 active 的 first_purchase offer（余额 90 ≤ 100）  
**Then** 输入框上沿浮出单行浮窗：「首充福利 · 剩余 90 积分 · 5 折升级套餐 [升级] ✕」；对话区高度不变，输入框位置不变

### 场景 2: 任务正在运行

**Given** 用户正在会话里执行任务（`isSessionBusy`）  
**When** 余额在此期间跌破阈值  
**Then** 浮窗不出现；本轮结束后才出现，不在用户盯着输出时抢注意力

### 场景 3: 用户觉得不需要

**Given** 浮窗可见  
**When** 用户点击 ✕  
**Then** 浮窗立即消失；同一 offer 窗口（campaign + token + windowCount）内不再出现；该 offer 的第 2 个窗口或余额回升后再次跌破阈值时，可再出现一次

### 场景 4: 用户想用折扣

**Given** 浮窗可见  
**When** 用户点击主按钮  
**Then** 用系统浏览器打开收银台 `…/pricing?offerToken=…&tab=subscription|boost`，折扣自动带上；上报点击埋点

### 场景 5: returning 用户的 30 分钟限时折扣

**Given** 付过费的用户余额 ≤ 500，服务端返回 active 的 returning_purchase offer（9 折，30 分钟过期）  
**When** 浮窗展示  
**Then** 文案为「限时 9 折 · 剩余 N 积分 [立即购买]」，并带倒计时；倒计时归零后浮窗自动消失（offer 已过期）

### 场景 6: 只有老用户、无折扣

**Given** 付过费的用户余额 ≤ 500，但服务端没有返回有效折扣（offer 不存在 / 已过期）  
**When** 任何时刻  
**Then** 浮窗不出现（不展示无折扣的充值提醒，避免变成骚扰）

### 场景 7: 输入框上方已有其它提示

**Given** 输入框上方已有引擎恢复提示 `ComposerEngineDock`、企业额度提示、审批 / 提问停靠栏、目标状态栏之一  
**When** 浮窗本应出现  
**Then** 浮窗不出现；等这些提示消失后的下一轮再判断

## 3. 功能需求

### FR-1: 展示条件（全部满足才展示）

1. 已登录个人账号（非企业账号）。
2. `auth.purchaseOffer` 存在，`isPurchaseOfferActive(offer)` 为 true。
3. offer 至少有一个可购商品有折扣：`getPurchaseOfferDiscountRate(offer, 'subscription')` 或 `…('boost_pack')` 非空。
4. `offer.creditsRemaining` 是数字且 ≤ `offer.thresholdCredits`。
5. 该 offer 窗口未被用户关闭（持久化记录）。
6. 当前没有"占住用户注意力"的事（任务运行中、等待审批 / 提问、恢复提示、引擎故障）——**且浮窗此前尚未出现**；已经出现的浮窗不因这些事消失（见 FR-4）。
7. 当前输入区可用：非只读历史 / 远程托管会话、非导出图片中、处于对话视图、输入区未被隐藏。

### FR-2: 形态与布局

- 单行胶囊，贴输入区上沿、位于输入框与对话区之间，**绝对定位、不占文档流**（对话区高度与输入框位置不变）。
- 挂在输入区容器的顶部（`absolute inset-x-0 bottom-full`），水平居中；输入区内的审批栏、提问栏、引擎提示都在它下方，天然不会重叠。
- 高度 32px，圆角 `rounded-full`，背景 `bg-background/95` + `backdrop-blur-sm`，细边框，阴影与 `ConversationScrollToBottomButton` 同级（轻）。
- 层级 z-10（输入区内部），低于输入框弹出层（z-40 及以上）与模态层；不遮挡输入框。
- 内容从左到右：`[徽标] 余额文案 · 折扣文案 [主按钮] [✕]`，窄宽度下折扣文案可截断，余额与按钮不截断。
- 出现动画 `animate-fade-in`（200ms），不使用 `message-in`（避免产生层叠上下文）。

### FR-3: 文案

| 元素 | 首充（first_purchase） | 老用户限时（returning_purchase） |
|---|---|---|
| 徽标 | `首充福利` | `限时 {discount} 折` |
| 余额 | `剩余额度 {credits} 积分` | `剩余额度 {credits} 积分` |
| 主按钮 | 有订阅折扣：`{discount} 折升级套餐`；仅加油包折扣：`{discount} 折充值积分` | `立即购买` |
| 关闭 | `关闭付费引导`（aria-label） | 同左 |

新增 i18n key（zh + en）：`lowCreditFloatUpgrade`（`{discount} 折升级套餐` / `Upgrade at {discount}0% price`）、`lowCreditFloatBuy`（`立即购买` / `Buy now`）。徽标、余额、关闭复用现有 key。

### FR-4: 交互

- 主按钮：打开 `getPortalPricingUrl(undefined, { offerToken, tab })`；`tab` 取候选里的 `portalTab`（订阅折扣可用时为 `subscription`，否则 `boost`）。
- ✕：关闭并持久化，见 FR-5。
- 出现时机：首次出现要等"占住注意力"的事结束；一旦出现，任务开始、审批弹出都不让它消失（它是常驻提醒而不是通知，闪烁的代价大于收益）。
- 整条浮窗可点击区域仅限主按钮与 ✕，其余区域不拦截滚动与点击（`pointer-events-none` 容器 + 按钮 `pointer-events-auto`）。
- 键盘可达：两个按钮均可 Tab 聚焦，`focus-visible` 描边。

### FR-5: 关闭与再出现

- 关闭状态按账号持久化：`localStore` key `low_credit_composer_float.v1.<ownerAccountKey>`，值为已关闭的 offer 窗口 key 数组。
- 窗口 key：`offer:<campaignCode>:<offerToken>:<windowCount>`（与侧边栏卡片同一套语义，但独立存储，互不影响）。
- 浮窗出现时顺带清理：已不存在于当前 offer 上的旧 key（最多保留 20 条）。

### FR-6: 埋点

新增 3 个 action（`src/shared/analytics/constants.ts`）：

| action | 触发 |
|---|---|
| `LowCreditComposerFloatExposure` = `lobsterai_low_credit_composer_float_exposure` | 浮窗真实进入视口（每个窗口 key 一次） |
| `LowCreditComposerFloatPurchaseClick` = `lobsterai_low_credit_composer_float_purchase_click` | 点击主按钮 |
| `LowCreditComposerFloatCloseClick` = `lobsterai_low_credit_composer_float_close_click` | 点击 ✕ |

复用 `reportLowCreditPurchaseEvent`，附带 `offerVariant`、`creditStage`、`creditsRemaining`、`campaignCode`、`windowCount`、折扣率、`offerTokenAttached`、`portalTab`、`surface`（`home` / `conversation`，取自 `PromptAnalyticsSurface`）。

### FR-7: 与"回到底部"按钮共处

两者都在对话区底部居中。浮窗出现时给"回到底部"按钮传 `raised`，把它的底边距从 `bottom-3` 抬到 `bottom-12`（浮窗 32px + 下方间距 8px + 0.5rem 留白），200ms 过渡；浮窗消失后回到原位。

## 4. 实现方案

### 4.1 模块划分

| 文件 | 职责 |
|---|---|
| `src/renderer/components/cowork/lowCreditComposerFloatState.ts`（新增） | 纯函数：展示条件判定、窗口 key、关闭列表规范化、倒计时格式化 |
| `src/renderer/components/cowork/useLowCreditComposerFloat.ts`（新增） | Hook：订阅 `auth`、读取 / 写入关闭状态、到期重渲染、延后出现 |
| `src/renderer/components/cowork/LowCreditComposerFloat.tsx`（新增） | 容器：定位锚点、延后 / 禁止出现、可见性回调 |
| `src/renderer/components/cowork/LowCreditComposerFloatPill.tsx`（新增） | 胶囊：文案、按钮、倒计时、埋点、曝光 |
| `src/renderer/components/cowork/CoworkSessionDetail.tsx` | 在输入区挂载浮窗；把偏移量传给 `ConversationScrollToBottomButton` |
| `src/renderer/components/cowork/CoworkView.tsx` | 首页输入区挂载浮窗 |
| `src/renderer/components/cowork/ConversationScrollToBottomButton.tsx` | 新增可选 `raised` prop |
| `src/shared/analytics/constants.ts` | 3 个 action 常量 |
| `src/renderer/services/i18n.ts` | 2 个新 key（zh + en） |
| `src/renderer/components/cowork/lowCreditComposerFloatState.test.ts`（新增） | 纯函数单测 |

### 4.2 展示条件判定（纯函数）

```ts
export interface LowCreditComposerFloatCandidate {
  key: string;
  offer: LowCreditPurchaseOffer;
  variant: LowCreditOfferVariant;      // first_purchase | limited_discount
  creditsRemaining: number;
  subscriptionRate: number | null;
  boostRate: number | null;
  portalTab: 'subscription' | 'boost';
}

export const getLowCreditComposerFloatWindowKey = (offer): string;
export const getLowCreditComposerFloatCandidate = (
  offer: LowCreditPurchaseOffer | null,
  dismissedKeys: readonly string[],
  now = Date.now(),
): LowCreditComposerFloatCandidate | null;
```

判定顺序：`offer` 为空 → null；`isPurchaseOfferActive` 为假 → null；余额非数字或 > 阈值 → null；两个折扣率都为空 → null；窗口 key 在关闭列表中 → null；否则返回候选。`portalTab` 在订阅折扣可用时取 `subscription`，否则取 `boost`——没有订阅折扣说明账号已有订阅（服务端 `eligibleProducts` 只剩加油包），唯一能兑现折扣的标签页就是加油包。

### 4.3 挂载位置

两处都挂在**输入区容器**（`relative shrink-0`，会话详情为 `promptInputAreaRef`，首页为 `homePanel.promptInputAreaRef`）里，作为它的第一个子元素：
`pointer-events-none absolute inset-x-0 bottom-full z-10 flex justify-center pb-2`，胶囊本身 `pointer-events-auto`。

- 位置：贴输入区上沿外侧，与输入区顶边留 8px；水平居中，不受 `COWORK_DETAIL_CONTENT_CLASS` 宽度限制。
- 不占布局：输入区高度不变，对话区高度不变，输入框位置不变。
- 不与输入区内的提示重叠：审批 / 提问停靠栏、恢复提示、引擎提示、企业额度提示都在输入区内部、位于浮窗下方。

### 4.4 延后出现与禁止出现

由挂载方传入两个布尔值（都来自视图已有的状态，不需要定时器）：

| 传入 | 会话详情 | 首页 |
|---|---|---|
| `deferred`（延后首次出现） | `isSessionBusy`、`recoveryPresentation.primaryNoticeKey`、`minimizedPermission`、`hasDockedInteraction`、`isEngineBlockingError(engineStatus)` | `isStreaming`、`!isEngineReady` |
| `blocked`（不展示） | `remoteManaged`（含只读历史）、`exportImageProgress`、非 Chat 视图、产物面板展开且输入区隐藏 | 产物面板展开且输入区隐藏 |

`deferred` 只拦"还没出现"的浮窗：hook 记住当前已展示的窗口 key，`deferred` 为 true 且 key 不同（或没有已展示的）时返回 null；key 相同则继续展示。
`blocked` 一律不展示。

### 4.5 到期与倒计时

- returning offer：浮窗内自带 `mm:ss` 倒计时，每秒更新一次（侧边栏卡片的 `PurchaseOfferCountdown` 是 100ms 跳秒，对一行轻提醒太吵）；`useLowCreditComposerFloat` 另设一个 `remaining + 1` 的 `setTimeout` 触发重渲染，使到期后候选变为 null、浮窗消失（与 `useSidebarPurchaseGuide` 相同）。
- 浮窗出现时如果 offer 距过期不足 5 秒，仍正常展示（用户可能正要点）。

### 4.6 与"回到底部"按钮的偏移

`ConversationScrollToBottomButton` 的 overlay 原本是 `absolute inset-x-0 bottom-3`。新增可选 prop `raised?: boolean`（默认 false），为 true 时改用 `bottom-12`，并加 `transition-[bottom] duration-200`。
会话详情在浮窗可见（`onVisibleChange`）时传入 `raised={isLowCreditFloatVisible}`。

## 5. 边界情况

| 场景 | 处理方式 |
|---|---|
| 余额在阈值上下抖动（如任务间充值、扣费） | 以服务端返回的 `creditsRemaining` 与 `thresholdCredits` 为准；> 阈值即隐藏 |
| offer 到期（returning 30 分钟） | 倒计时归零后自动隐藏；再次出现需服务端给出新窗口（windowCount 变化 → 新 key） |
| 用户关闭后又充值、余额回升再跌破 | 关闭列表只记 offer 窗口 key；新窗口 key 不在列表中，会再出现 |
| 切换账号 | 关闭状态按 `ownerAccountKey` 分开存储；切换时重新加载，未加载完不展示 |
| 退出登录 / 企业账号 | 不展示 |
| 窗口很窄（< 480px） | 折扣文案 `truncate`，余额与按钮保持完整 |
| 深色模式 | 使用 `bg-background/95`、`border-border`、语义色，不写死白底 |
| 输入框弹出层（模型选择、技能面板）向上展开 | 浮窗 z-10，弹出层 z-40/50 盖在浮窗之上 |
| 会话处于统计 / 工作台等非对话视图 | 不展示（`blocked`） |
| 产物面板展开、输入区隐藏 | 不展示（`blocked`） |
| 正在导出图片（`exportImageProgress`） | 不展示（与"回到底部"按钮一致） |
| 浮窗可见时用户开始新任务 | 保持显示（不闪烁）；用户点 ✕ 才消失 |
| 浮窗可见时弹出审批 / 提问 | 保持显示；它挂在输入区顶部，审批栏在其下方，不会重叠 |
| 任务运行中 offer 才刚产生 | 不出现；本轮结束后出现 |
| 关闭状态存储损坏 / 读取失败 | 规范化为空数组，按未关闭处理；写入失败只记日志 |
| 埋点关闭（`usageAnalyticsEnabled === false`） | `reportYdAnalyzer` 自身跳过，无需额外处理 |

## 6. 涉及文件

新增：

- `src/renderer/components/cowork/lowCreditComposerFloatState.ts`
- `src/renderer/components/cowork/lowCreditComposerFloatState.test.ts`
- `src/renderer/components/cowork/useLowCreditComposerFloat.ts`
- `src/renderer/components/cowork/LowCreditComposerFloat.tsx`
- `src/renderer/components/cowork/LowCreditComposerFloatPill.tsx`
- `src/renderer/components/cowork/LowCreditComposerFloatPill.test.ts`

修改：

- `src/renderer/components/cowork/CoworkSessionDetail.tsx`
- `src/renderer/components/cowork/CoworkView.tsx`
- `src/renderer/components/cowork/ConversationScrollToBottomButton.tsx`
- `src/shared/analytics/constants.ts`
- `src/renderer/services/i18n.ts`
- `specs/features/low-credit-composer-offer/2026-12-25-low-credit-composer-offer-design.md`（本文）

## 7. 验收标准

1. 首充用户余额降到 1~100：本轮任务结束后，输入框上沿出现浮窗；对话区高度、输入框位置不变。
2. 任务运行中不新出现；任务结束后出现；已出现的浮窗在任务开始后不闪烁消失。
3. 点击 ✕ 后消失；重启客户端后同一 offer 窗口不再出现。
4. 点击主按钮打开收银台，URL 带 `offerToken` 与正确 `tab`。
5. returning 用户看到倒计时；归零后浮窗消失。
6. 无折扣（老用户余额低但无 offer）时不出现。
7. 有引擎故障 / 审批 / 提问 / 恢复提示时，浮窗不新出现；这些提示都在输入区内部，不会与浮窗重叠。
8. 浮窗与"回到底部"按钮不重叠。
9. 深色模式与窄窗口下显示正常；无硬编码中英文案。
10. `npx vitest run src/renderer/components/cowork/lowCreditComposerFloatState.test.ts src/renderer/components/cowork/LowCreditComposerFloatPill.test.ts` 通过（展示条件 12 项 + 胶囊静态渲染 5 项）；`npx tsc` 无新增错误；改动文件 ESLint 零警告。
11. 7 天复盘：对比 `lobsterai_low_credit_composer_float_exposure` 与 `…_purchase_click` 的转化，以及同期 first_purchase `low_balance` 阶段兑换率（基线 7.2%）。

### 界面截图

优化前后对照（同一状态：余额 90、持有 5 折首充 offer）：

![优化前后对照](assets/before-after.png)

老用户限时 offer（倒计时）与深色主题：

![老用户限时 offer](assets/after-returning.png)

![深色主题](assets/after-dark.png)

## 8. 附录：原建议 #1（把 offer 触发提前）经数据核实不做

原设想：让任务进行中的轻量余额刷新（`GetProfileSummary`）也激活 offer，把触发从"余额耗尽"提前。

核实结果（`api_call_logs` × `low_credit_purchase_offers`，12 月各抽 400 条）：

| 指标 | low_balance | exhausted |
|---|---|---|
| 最后一次 API 调用 → offer 创建的延迟 p50 | 0 分钟（75.1% ≤ 5 分钟） | ≈ 15.9 天 |
| 无 API 日志（无法定位） | — | 145 / 400 |

- exhausted offer 的延迟来自**免费积分 14 天到期**（`CreditCalculationService.isFreeCreditsExpired`）：YID 用户 `created_at + 14 天` 后免费余额从 >100 直接归零，用户下次打开客户端才看到 0。属于"沉默用户回来"而非"任务中跨越阈值"。
- 真正的任务中跨越只占 exhausted offer 的 7.2%（其中 87.7% 发生在多请求轮次），按当前量估算提前捕获每月约 16 单、约 600 元。
- 客户端在每轮 `runtime.on('complete')` 已会发 `QuotaChanged` → `checkQuota()` → `getQuota()`（内含 `activate`），low_balance 阶段已经基本做到实时。

结论：收益不足以支撑改动，#1 不做。

### 8.1 后续全量核实（2026-12-25 晚）：漏发不在桌面端

口径：12 月注册、`status=1`、`free_credits_used >= 300`、无订单 / 订阅 / Apple IAP / 邀请奖励 / 加油包记录，且 `credit_allocations` 只出现过 `FREE`（余额即 `300 - 已用`）。共 325 人。

| 分组 | 人数 | 拿到 offer | 没拿到 |
|---|---:|---:|---:|
| 有桌面会话（`session_id` 为 UUID） | 273 | 268（98.2%） | 5（1.8%） |
| 没有桌面会话 | 52 | 4（7.7%） | 48（92.3%） |

- 漏发的 53 人里 48 人从未在桌面会话里调用过模型：请求的 `session_id` / `trace_id` / `turn_id` 全为空，提示词是 OpenClaw 运行时上下文，登录记录里的客户端版本为空或 6–9 月旧版本。具体是哪个客户端无法从数据确定；能确定的是 offer 只在客户端调用 `activate` 时创建，这些路径不会触发它。
- 所以"轻量刷新也激活 offer"对这些人无效——他们根本不在当前桌面客户端上。要覆盖他们，只能由服务端在余额跌破阈值时直接创建 offer（`activate` 接口保留兼容）。**属于服务端改动，需审批；量级约 1~3 单/月，是否做由业务决定。**
- 本浮窗解决的是另一件事：桌面端已拿到 offer 却没看到（2,300 人持有 active first_purchase offer 仍按原价付款）。
- 另一个更大的口子（不在本次范围）：12/10–12/16 注册的 10,044 人中 5,607 人从未使用会在 14 天后过期的 300 免费积分。
