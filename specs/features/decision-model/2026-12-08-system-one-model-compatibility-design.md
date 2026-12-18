# 通用 System One 决策模型设计文档

## 1. 概述

### 1.1 问题/背景

原有实验功能「Jev 判断模型」已支持 TypeSafe、OpenRouter 和自定义兼容地址，但请求体中的 `model` 字段在主进程客户端中被固定为 `jev-latest` 或 `typesafe/jev-1.13`。因此即使用户将接口地址修改为 Radeon Cloud 的 `/radeon/api/v1/systemone`，实际请求仍发送 `jev-latest`，无法调用 `Clef` 或 OpenRouter 上其他 System One 决策模型。

### 1.2 目标

- 将模型 ID 纳入按渠道保存的连接配置，复用现有 `state + questions -> answers` 协议，兼容 Jev、Clef 及后续相同协议模型，不建立厂商或模型白名单。
- 支持各渠道在线拉取模型列表、使用未保存草稿测试连接，并在设置页提供可搜索且可手填的自定义 Combobox，避免预填值过滤隐藏候选模型。
- 完整兼容旧版配置迁移，并改进测试报错细节、拉取前置校验及并发请求状态处理。

协议依据：

- [Radeon Cloud Clef](https://amd-aim.github.io/radeon-cloud-docs/zh-cn/models/clef/)
- [OpenRouter Decisions API](https://openrouter.ai/docs/guides/features/decisions)
- [TypeSafe 模型列表](https://docs.typesafe.ai/api/list-models)

## 2. 用户场景

### 场景一：使用 Radeon Cloud Clef

**Given** 用户在设置 → 实验功能中启用决策模型并切换到「自定义兼容地址」  
**When** 填写 `https://developer.amd.com.cn/radeon/api/v1/systemone` 和 API Key，点击「拉取模型」并从自动展开的候选列表中选择 `Clef`（或手动输入 `Clef`），点击「测试连接」并保存  
**Then** 测试直接验证当前未保存草稿并返回耗时与解析模型名；保存后下一次 `decision_evaluate` 调用即时发送 `model: "Clef"`，无需重启 DSH。

### 场景二：在 OpenRouter 切换决策模型

**Given** 用户选择 OpenRouter 渠道  
**When** 点击「拉取模型」（无需预先填写 API Key）  
**Then** 仅拉取 `output_modalities=decisions` 且支持 `/api/alpha/decisions` 端点的模型（过滤仅支持 `/api/alpha/extractions` 的模型）；展开下拉列表时直接显示完整候选列表而不被默认值过滤，输入关键字时按 ID/名称实时筛选。

### 场景三：升级已有 Jev 配置

**Given** 用户从旧版本升级，本地存储的 `decision_model_config` 不含 `model` 与 `modelIds`  
**When** 主进程读取配置  
**Then** TypeSafe 继续使用 `jev-latest`，OpenRouter 继续使用 `typesafe/jev-1.13`，已配置过自定义兼容地址的旧记录迁移保留 `jev-latest`；全新切换到自定义兼容地址的新用户模型框为空并提示 `Clef`。

## 3. 实现方案

### 3.1 配置与调用

- 在 `decision_model_config` 存储项新增 `model`（当前渠道镜像）和 `modelIds`（按渠道持久化，结构与 `apiKeys` 对称）。
- 模型 ID 去除首尾空白并保留大小写；显式清空后保持为空字符串，启用状态下不允许保存空模型。
- 请求体、响应缺少 `model` 字段时的回退值以及连接测试均使用当前配置的模型 ID。
- 测试连接失败时，从上游 JSON/FastAPI 校验错误提取脱敏后的简短 `detail`，随本地化提示一并内联展示，便于快速分辨地址错误与模型名拼写/大小写错误。

### 3.2 模型发现

新增 `decisionModel:discoverModels` IPC，主进程通过 `session.defaultSession.fetch` 复用 `discoverProviderModels` 的代理、超时、4MB 响应上限、解析与去重能力，并记录脱敏日志：

| 渠道 | 模型列表请求 | 特殊处理 |
| --- | --- | --- |
| TypeSafe | `GET https://api.typesafe.ai/v1/models` | 需要 API Key；`readErrorDetail` 兼容 `{ detail: { message } }` 错误体 |
| OpenRouter | `GET https://openrouter.ai/api/v1/models?output_modalities=decisions` | 允许无 Key 公开拉取；通过 `filterEntry` 过滤 `endpoints` 不含 `/api/alpha/decisions` 的模型 |
| 自定义兼容地址 | 去除末尾 `/systemone` 或 `/decisions`，保留路径前缀并请求 `/models` | 返回列表仅作为候选，由连接测试验证决策协议兼容性 |

### 3.3 设置交互

- 使用自定义单选 Combobox（`DecisionModelCombobox`）替代原生 `<datalist>`：
  - 支持自由输入、一键清空、展开/收起按钮和键盘上下选择 / Escape 关闭。
  - 聚焦、点击展开或「拉取模型」成功后自动展示完整列表，不被当前已填模型值过滤；仅在用户输入文字时触发筛选。
- 草稿变更或放弃修改时同步重置 `testing` / `fetchingModels` 状态，并在 `finally` 校验 `requestId` 防止旧请求覆盖新状态或锁死按钮。
- 校验当前渠道有效地址与保存地址解耦；从自定义兼容地址切回 TypeSafe/OpenRouter 时自动还原未保存的无效地址草稿，避免隐藏字段阻塞其他渠道操作。
- 统一设置与工具说明为「决策模型」，闲置清理展示本地化名称并保留历史 `jev` ID。

## 4. 边界情况

| 场景 | 处理方式 |
| --- | --- |
| 服务无 `/models` 接口或返回空列表 | 提示可手动填写模型 ID 后测试 |
| 模型 ID 拼写或大小写错误返回 404/400/422 | 内联展示脱敏后的上游错误详情，避免误导为纯地址错误 |
| 返回普通聊天响应或缺少有效答案 | 连接测试返回 `invalid_response` 失败 |
| `output_tokens: 0` | 正常记为 0 |
| 请求进行中切换渠道或编辑草稿 | 立即复位加载态并忽略过时响应，可立刻发起新请求 |
| 上游错误包含 API Key | 主进程脱敏为 `***` 后再返回渲染进程 |

## 5. 涉及文件

- `src/shared/decisionModel/constants.ts`、`src/shared/decisionModel/endpoint.ts`
- `src/main/libs/decisionModelConfig.ts`、`src/main/libs/decisionModelClient.ts`、`src/main/libs/decisionModelDiscovery.ts`、`src/main/libs/providerModelDiscovery.ts`
- `src/main/ipcHandlers/decisionModel/handlers.ts`、`src/main/preload.ts`、`src/main/libs/decisionModelTool.ts`、`src/main/libs/dsh/dshDecisionTool.ts`、`src/main/contextCleanup/contextCleanupService.ts`、`src/main/i18n.ts`
- `src/renderer/services/decisionModel.ts`、`src/renderer/components/settings/DecisionModelCombobox.tsx`、`src/renderer/components/DecisionModelExperimentalSettings.tsx`、`src/renderer/services/i18n.ts`、`src/renderer/types/electron.d.ts`

## 6. 验收标准

- 旧版 TypeSafe / OpenRouter / Compatible 配置迁移行为正确，新用户切换 Compatible 不强填 `jev-latest`。
- Clef 三类问题响应、`output_tokens: 0`、响应缺 `model` 回退及错误 `detail` 脱敏解析全部通过测试。
- OpenRouter 模型拉取自动排除仅支持 `/api/alpha/extractions` 的模型，Radeon 路径保留 `/radeon/api/v1` 前缀。
- Combobox 打开时展示全部候选、键入时实时过滤，草稿变更不锁死按钮，跨渠道切换不受隐藏无效地址阻塞。
- 相关 Vitest、`npm run compile:electron`、`npx tsc` 以及变更文件 CI ESLint 零告警通过。
