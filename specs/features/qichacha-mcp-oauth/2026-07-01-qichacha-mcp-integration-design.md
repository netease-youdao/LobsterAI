# 企查查 MCP 集成设计文档

## 1. 概述

企查查提供多个按业务领域拆分的 MCP server。LobsterAI 需要让用户在企查查官网授权后完成配置，同时在管理界面将这些 server 作为一个产品管理，而不是展示为多个互不相关的 MCP。

新连接在同一应用内窗口完成企查查官网授权，自动配置六项服务，兼容已有的 API Key。

## 2. 用户场景

### 场景 1：授权企查查

**Given** 用户尚未配置企查查 MCP  
**When** 用户在测试环境的连接器市场打开企查查，点击“连接”，在应用内的企查查官网页面登录并授权
**Then** 客户端自动接收授权回调并保存六项服务的 MCP 配置。

### 场景 2：查看授权状态

**Given** 企查查 MCP 已配置  
**When** 用户查看 MCP 市场  
**Then** 所有服务已启用且已授权时，企查查卡片提供“去试试”入口。

### 场景 3：管理企查查服务

**Given** 企查查包含多个已安装 server  
**When** 用户进入已安装页  
**Then** 页面只显示一张企查查卡片，并支持统一启停和卸载。

### 场景 4：兼容多 server 产品

**Given** 其他 registry 条目声明为 bundle，或历史数据中多条 server 共享同一 `registryId`  
**When** 用户进入已安装页  
**Then** 这些 server 复用相同的聚合和批量管理逻辑。

## 3. 功能需求

### FR-1：市场展示

- 企查查作为本地托管条目加入测试环境的精选名单。
- 企查查排在市场第四位。
- 在线条目不足时追加到末尾；远端同 ID 条目由本地定义覆盖并去重。
- 连接页复用连接器弹窗，提供连接按钮和示例问题。

### FR-2：授权与配置

- 一次连接只打开一个应用内窗口，直接展示企查查官方授权页。
- 客户端接收官网通过子页面或主页面返回的授权结果。授权成功后显示完成页，3 秒后关闭。
- 下列服务共用本次登录会话，每项 OAuth 凭据对应其授权资源。
  - `qcc-company`
  - `qcc-risk`
  - `qcc-ipr`
  - `qcc-operation`
  - `qcc-executive`
  - `qcc-history`
- 重复执行授权时更新相同名称的既有 server，不创建重复记录。

### FR-3：套件展示

- `McpRegistryEntry.kind=bundle` 表示该 registry 应作为套件展示。
- 缺少 `kind` 的既有在线条目继续按单 server 处理。
- 同一 `registryId` 存在多条历史记录时，即使 registry 元数据暂时不可用，也推断为套件。
- 套件卡片的名称和描述优先使用 registry 元数据，协议、数量和摘要根据实际成员计算。

### FR-4：批量管理

- `mcp:setEnabledByRegistryId` 统一启停套件下的全部 server。
- `mcp:deleteByRegistryId` 统一删除套件下的全部 server 和 launch resolution。
- 每次批量操作只触发一次 DSH 配置同步。
- 已安装页的卸载和连接页的解绑共用确认流程。

## 4. 实现方案

### 4.1 数据与运行层

企查查的每个 MCP server 继续作为独立记录存储，共享 `registryId=qichacha`。DSH 仍接收独立的 `mcp.servers` 配置，不新增套件表或数据库迁移。

### 4.2 授权流程

主进程为一次连接分配一个本机回调地址，为每个待授权的资源独立注册 OAuth 客户端。在同一个隔离窗口中依次请求缺少授权的资源，每次使用独立的 state 和 PKCE 校验。仅接收本次回调地址与 state 匹配的授权结果。已有有效凭据的服务跳过授权。

六项授权齐备后，在 SQLite 事务中更新配置，并同步 DSH。收到最后一个回调后，关闭窗口仍会继续换取令牌并保存配置。仍有资源待授权时关闭窗口、取消、拒绝授权或超时，会结束本次尝试并保留已有配置。

### 4.3 通用套件模型

Renderer 的纯逻辑模块负责：

- 合并在线市场条目和本地托管条目；
- 根据 `kind=bundle` 或相同 `registryId` 的多条记录构造已安装套件；
- 保留首个成员在原 server 列表中的位置，避免改变已安装页整体顺序。

企查查专属判断仅保留在授权入口，已安装页的聚合、启停和卸载均使用通用套件逻辑。

## 5. 边界与取舍

| 场景 | 处理方式 |
|------|---------|
| 在线市场不可用 | 使用本地 registry 定义，企查查仍可展示 |
| 在线条目少于目标位置 | 将企查查追加到末尾 |
| 用户在客户端取消授权 | 返回失败，不写入 MCP 配置 |
| 企查查只剩部分 server | 仍按 bundle 展示，并显示实际数量 |
| 套件包含多种协议 | 不显示误导性的单一协议标签 |
| registry 元数据不可用 | 相同 `registryId` 多记录仍聚合展示 |

新授权由 MCP OAuth 凭据管理器保存。解绑会删除本地配置和对应令牌，并同步 DSH。

## 6. 涉及文件

- `src/main/mcp/qichachaMcpAuth.ts`
- `src/main/mcp/qichachaAuthWindow.ts`
- `src/main/ipcHandlers/mcp/handlers.ts`
- `src/main/preload.ts`
- `src/shared/mcp/constants.ts`
- `src/renderer/data/mcpRegistry.ts`
- `src/renderer/services/mcp.ts`
- `src/renderer/services/mcpRegistryPresentation.ts`
- `src/renderer/components/mcp/McpManager.tsx`
- `src/renderer/services/i18n.ts`
- `src/renderer/types/mcp.ts`
- `src/renderer/types/electron.d.ts`

## 7. 验收标准

- 用户可从 MCP 市场完成企查查授权和自动配置。
- DSH 配置包含六个带 Authorization header 的企查查 server。
- 已授权后可从市场使用示例问题进入对话。
- 已安装页将企查查显示为一张套件卡片。
- 套件可统一启停和卸载，且只同步一次 DSH 配置。
- 单 server 市场条目的安装和管理行为保持不变。
- 历史同 `registryId` 多 server 数据可复用套件展示逻辑。
