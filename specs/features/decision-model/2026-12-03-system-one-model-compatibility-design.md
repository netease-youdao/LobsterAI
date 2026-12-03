# 通用 System One 决策模型设计

## 1. 概述

原有实验功能已支持 TypeSafe、OpenRouter 和自定义地址，但请求中的模型 ID 固定为
`jev-latest` 或 `typesafe/jev-1.13`。因此即使将地址改为 Radeon Cloud 的
`/radeon/api/v1/systemone`，实际请求仍选择 Jev，不能使用该服务的 `Clef`。

本次将模型 ID 纳入连接配置，复用现有 `state + questions` 请求和 `answers`
响应解析，支持 Jev、Clef 以及其他相同协议的模型，并提供模型拉取和连接测试。

协议依据：

- [Radeon Cloud Clef](https://amd-aim.github.io/radeon-cloud-docs/zh-cn/models/clef/)
- [OpenRouter Decisions API](https://openrouter.ai/docs/guides/features/decisions)
- [TypeSafe 模型列表](https://docs.typesafe.ai/api/list-models)

## 2. 用户场景

### 场景一：使用 Radeon Cloud Clef

用户打开设置的实验功能，启用决策模型，选择「自定义兼容地址」，填写完整地址
`https://developer.amd.com.cn/radeon/api/v1/systemone` 和 API Key。用户可手动填写
`Clef`，也可先拉取模型列表后选择。测试连接使用当前草稿；保存后助手的下一次
`decision_evaluate` 调用发送 `model: "Clef"`。

### 场景二：切换 OpenRouter 决策模型

用户选择 OpenRouter 后拉取决策模型，可选择服务返回的 Clef 或其他模型 ID。
切回 TypeSafe 或自定义地址时，对应渠道之前保存的模型 ID 和密钥仍保留。

### 场景三：升级已有 Jev 配置

旧配置没有模型字段时，TypeSafe 和自定义地址继续使用 `jev-latest`，OpenRouter
继续使用 `typesafe/jev-1.13`。已启用状态、接口地址和密钥不变。

## 3. 实现方案

### 3.1 配置与调用

- 在原 `decision_model_config` 存储项增加 `model` 和按渠道保存的 `modelIds`。
- `model` 镜像当前渠道的模型 ID；未指定模型的旧配置使用历史默认值。
- ID 去除首尾空白并保留大小写，不根据厂商名称或模型名称建立白名单。
- 显式清空模型 ID 后不再回退到 Jev；启用状态下需要补全模型才能保存。
- 请求、响应回退模型名、连接测试都使用当前模型 ID。
- 保持现有三类判断能力：`boolean` 映射 `noul`，以及 `choice`、`score`。
- 模型和密钥在每次工具调用时读取；配置变更即时生效，启停工具仍采用 DSH 动态同步。

### 3.2 模型列表

通过新的 `decisionModel:discoverModels` IPC 调用主进程，复用现有
`discoverProviderModels` 的响应大小限制、超时、解析、去重与错误处理。
请求走 `session.defaultSession.fetch`，遵循应用代理配置。

| 渠道 | 模型列表请求 |
| --- | --- |
| TypeSafe | `GET https://api.typesafe.ai/v1/models` |
| OpenRouter | `GET https://openrouter.ai/api/v1/models?output_modalities=decisions` |
| 自定义兼容地址 | 将完整请求地址末尾的 `/systemone` 或 `/decisions` 替换为 `/models`，保留 API 路径前缀 |

支持 TypeSafe 的 `models` 数组与常见 OpenAI 兼容服务的 `data` 数组等已有解析格式。
自定义服务可能返回普通聊天模型，因此列表仅提供候选项，选择后应测试真实决策接口。

### 3.3 设置交互

- 设置和工具说明统一称为「决策模型」，保留 Jev、Clef 作为示例。
- 模型输入框可手动填写，也可通过原生候选列表选择拉取结果。
- 拉取和测试使用未保存草稿，不写入存储或启用工具。
- 模型修改参与原有保存、放弃和离开设置时的未保存提醒。
- 拉取和测试显示加载状态并防止重复点击。
- 请求期间修改模型会忽略旧测试结果；修改地址、渠道或密钥还会清除旧模型列表。
- 闲置能力清理显示通用名称，继续保留历史 `jev` 条目 ID，以保留已有使用记录。

## 4. 边界情况

| 场景 | 处理方式 |
| --- | --- |
| 服务没有模型列表接口或返回空列表 | 显示结果，允许手动填写模型 ID 后测试 |
| 模型 ID 不存在或不支持决策接口 | 保留上游错误与本地化错误提示，测试不认定为成功 |
| 返回聊天内容或无有效判断答案 | 连接测试失败，返回 `invalid_response` |
| 模型返回 `output_tokens: 0` | 正常记录 0，不视为缺少用量 |
| 响应缺少 `model` 字段 | 使用请求的模型 ID，避免错误显示 Jev |
| 旧配置没有模型 ID | 按渠道保留原默认模型 |
| 渠道切换或草稿变化后请求才返回 | 忽略过时结果，避免将旧模型的成功状态显示在新配置下 |
| 上游错误包含 API Key | 主进程脱敏后再返回界面 |

## 5. 验收

- 配置迁移与渠道切换保持模型、密钥和启用状态正确。
- Clef 文档示例中的三类答案均被现有解析器正确处理。
- OpenRouter 请求包含 `output_modalities=decisions`，Radeon 列表请求保留 `/radeon/api/v1` 前缀。
- 连接测试和实际 DSH 宿主工具发送所选模型，不再绑定 Jev。
- 相关 Vitest、主进程编译、渲染端类型检查和变更文件 ESLint 通过。
- 在隔离的开发用户数据目录中验证设置的模型输入、拉取、测试、保存和放弃交互。

## 6. 验证记录

- 相关 14 个 Vitest 文件、147 项测试通过，覆盖旧配置、Clef 三类答案、模型列表、IPC 和 DSH 工具同步。
- `npm run compile:electron`、渲染端 `tsc --noEmit` 与全部变更 TypeScript 文件的 ESLint 检查通过。
- `npm run electron:dev:dsh` 完成开发启动，日志确认 DSH `host-ready`；运行时 smoke 检查通过。
- 使用隔离 Electron 测试窗口、实际设置组件及主进程 IPC，检查模型拉取、未保存配置测试、保存、放弃、空模型校验和中英文深浅色布局。
- 保存后直接执行 DSH 宿主工具 provider，记录到的请求分别使用 `FutureDecider-27B` 和 `Clef`，均返回有效判断结果。
- 模型调用验证使用本地模拟接口；没有使用真实 Radeon Cloud API Key，在线服务仍需用户自行填写 Key 测试。

## 7. 设置界面

以下截图来自实际设置组件及 Electron IPC 的隔离验证窗口，使用本地模拟服务和测试密钥。

![中文浅色决策模型设置](assets/decision-model-zh-light.png)

![英文深色决策模型设置](assets/decision-model-en-dark.png)
