# 原生新建会话支持 Git 工作树设计文档

> GitHub Issue: [#3595 原生新建会话为 Git 项目创建 worktree（兼容 dsh-experimental-forge-bundle）](https://github.com/netease-youdao/LobsterAI/issues/3595)
> 日期：2026-12-26
> 原型：[prototypes/comparison.png](prototypes/comparison.png)（已选用方案 B）

## 1. 概述

### 1.1 问题/背景

启用官方 DSH 插件 `@deepseek-ai/dsh-experimental-forge-bundle`（“变更请求与工作树”）后，其 Host 能力（`worktree` 服务、`enter_worktree` / `exit_worktree` 工具、变更请求面板）可以在 LobsterAI 中加载，但插件描述里的“在新建会话输入框旁勾选‘新建工作树’”入口只注册在 DSH Web 的 `conversation.hero.options` slot。

LobsterAI 的原生新建会话界面（`CoworkPromptInput` + `FolderSelectorPopover`）不是 DSH Web 前端，也不渲染该 slot，并且 LobsterAI 原生会话创建链路只把选中的工作目录作为 `cwd`，没有任何 worktree 创建逻辑。因此用户选择 Git 项目后，找不到可点击的“新建工作树”入口，该插件只能算“部分支持”。

### 1.2 目标

- 在 LobsterAI 原生首页/新会话输入框的 **“+” 菜单**中提供“工作树”入口，且仅在用户启用官方 `@deepseek-ai/dsh-experimental-forge-bundle` 后才显示（与原生 DSH 中该 bundle 默认关闭一致）。
- 开启后可在子弹层内选择基准分支（搜索式菜单），或在发送前关闭。
- 开启后工具栏显示状态 Chip `工作树 · <基准分支> ▾ ×`，`+` 按钮显示已启用小圆点。
- 提交首条消息时，在创建会话之前按所选基准分支创建 worktree，并把新会话的 `cwd` 指向该 worktree。
- 新分支统一自动命名（`lobsterai-<8位hex>-<4位hex>`），不提供自定义分支名称输入。
- 工作树创建失败时不创建半成品会话，并返回可读的错误信息。
- 与 DSH forge / worktree 插件的目录约定保持一致，便于后续互通。

### 1.3 非目标

- 不支持在既有会话中切换、退出或恢复工作树（`enter_worktree` / `exit_worktree` 仍由 DSH 工具提供）。
- 不提供自定义新分支名称/工作树名称（见 4.3 命名决策）。
- 选择远程基准分支时只使用本地已有的 remote-tracking 提交，不在创建时自动 fetch。
- 不在第一版实现会话归档/删除时的工作树自动清理。
- 不改造 DSH Web 的 `conversation.hero.options` 渲染，也不把该 slot 桥接到原生 UI。

## 2. 用户场景

### 场景 1: 在 “+” 菜单中启用工作树并选择基准分支
**Given** 用户在一个有提交的 Git 仓库根目录的首页
**When** 打开 “+” 菜单，悬停/点击「工作树」，打开开关并选择基准分支，然后发送首条消息
**Then** LobsterAI 在 `<repo>/.agents/worktrees/<branch>` 创建 worktree（新分支基于所选基准分支、名称为自动生成的 `lobsterai-*`），新会话的 `cwd` 指向该目录，后续工具调用和文件修改都在 worktree 中进行，原项目目录保持不变。

### 场景 2: 开启后的状态反馈
**Given** 用户已开启工作树并关闭了 “+” 菜单
**When** 回到输入框
**Then** 工具栏显示 `工作树 · main ▾ ×` 状态 Chip，`+` 按钮带小圆点；点 Chip 重新打开工作树子弹层更换基准分支，点 × 直接关闭并移除 Chip。

### 场景 3: 非 Git 目录或非仓库根目录
**Given** 工作目录不是 Git 仓库、是仓库子目录、本身是已链接 worktree，或仓库尚无提交
**When** 首页加载 / 打开 “+” 菜单
**Then** 菜单不显示「工作树」行；即使用户强制传参，主进程也会拒绝创建并返回错误。

### 场景 4: 工作树创建失败
**Given** 用户开启了工作树开关，但 `git worktree add` 失败，或基准分支不存在
**When** 提交首条消息
**Then** 不创建 Cowork 会话；渲染层在临时会话中显示本地化错误信息，用户可重新选择基准分支/关闭开关后重试。

## 3. 功能需求

### FR-1: 工作树资格探测
- 新增主进程能力 `probeWorktreeEligibility(cwd)` 与 IPC `cowork:worktree:probe`。
- 判定条件：目录存在且为 Git 工作区根目录（`rev-parse --show-toplevel` 与目录一致）、不是已链接 worktree（`--absolute-git-dir` 与 `--git-common-dir` 一致）、`HEAD^{commit}` 存在。
- 返回 `eligible`、当前分支名、仓库根目录和不可用原因（`not-git` / `not-repository-root` / `linked-worktree` / `no-commits` / `unavailable`）。

### FR-2: 基准分支列表
- 新增主进程能力 `listCoworkWorktreeBranches(cwd)` 与 IPC `cowork:worktree:branches`。
- 通过 `git for-each-ref --format=%(refname)%00%(symref) refs/heads refs/remotes` 列出本地分支与远程跟踪分支；按 `refs/remotes/<remote>/HEAD` 的 symref 标记远程默认分支；排除 `<remote>/HEAD`。
- 每条记录包含 `ref`、`name`、`scope`（`local` / `remote`）、`remote?`、`isCurrent?`、`isRemoteDefault?`；排序为当前分支 → 远程默认分支 → 本地分支 → 远程分支。
- 渲染层按分组展示：当前分支、远程默认分支、本地分支、各远程分组；支持按名称/ref 搜索过滤。

### FR-3: “+” 菜单入口与子弹层
- **插件开关门控**：`CoworkView` 通过 `useDshPluginEnabled('@deepseek-ai/dsh-experimental-forge-bundle')` 跟踪 `dshHostService.isPluginEnabled()`（读取插件列表并订阅渲染层 `DSH_PLUGINS_CHANGED_EVENT`、宿主 `onPluginsChanged`、`onConnectionChanged`）。只有插件已安装且启用时才探测目录并展示「工作树」行；插件关闭、宿主重连或插件列表变化后立即隐藏并重置工作树状态。
- 门控只决定入口是否可用，原生创建工作树仍由本地 Git 服务完成，不调用插件代码。
- `PromptFoldedTool` 新增 `Worktree`，与套件/技能/图片视频生成/Agent 预设共用同一套子菜单互斥打开逻辑。
- “+” 菜单新增「工作树」行（位于图片/视频生成与目标/计划模式之间），仅当 `showFolderSelector && !sessionId && worktreeControl.available` 时显示。
- 悬停/点击「工作树」展开右侧（或左侧）子弹层：
  - 顶部开关「在独立工作树中运行」；
  - 基准分支搜索框与分组列表。
- 点击某个分支即选中并把开关置为开启。

### FR-4: 激活态状态 Chip
- 开启后工具栏（首页上下文托盘 / 大输入框底部工具栏）显示 `工作树 · <baseLabel> ▾ ×` Chip；未开启时不显示任何工作树入口。
- 点 Chip 打开 “+” 菜单并定位到工作树子弹层；点 × 关闭工作树（Chip 消失，基准分支保留以便再次开启）。
- “+” 按钮在开启状态显示右上角小圆点。

### FR-5: 创建会话前按选项创建工作树
- `CoworkStartOptions` 新增 `worktree?: boolean`、`worktreeBaseRef?: string`；`buildCoworkStartPlan` 仅在 `worktree === true` 时透传 trim 后的 `worktreeBaseRef`。
- 主进程 `startCoworkSession` 在模型/账号检查完成、创建 Cowork 会话之前调用 `createCoworkWorktree(taskWorkingDirectory, { baseRef })`：
  - 基准分支：默认当前 `HEAD`；指定时必须匹配 `refs/heads/*` 或 `refs/remotes/*` 且 `rev-parse --verify <ref>^{commit}` 成功；
  - 分支名：自动生成 `lobsterai-<8位随机hex>-<4位随机hex>`，创建前检查 ref 与目录是否已存在，最多重试 5 次；
  - 目录：`<repoRoot>/.agents/worktrees/<branch>`（与 DSH `@deepseek-ai/dsh-experimental-worktree` 默认池一致）；
  - 首次创建池目录时写入自忽略的 `.gitignore`（内容 `*`）；
  - 使用 `git -c submodule.recurse=false worktree add -b <branch> <path> <baseRefOrHEAD>`；
  - 失败时尽力清理本次创建的目录和分支，再返回错误。
- 成功后创建的 Cowork 会话、`prepareRemoteFileRun` 与运行时 `workspaceRoot` 均使用 worktree 路径。

### FR-6: 错误处理
- 不可用原因映射为 `coworkWorktreeNotEligible`；
- 基准分支无效 `coworkWorktreeInvalidBaseRef`；自动命名碰撞 `coworkWorktreeCreateFailed` + `worktree name already exists`；Git 失败 `coworkWorktreeCreateFailed`；其余同样回退到 `coworkWorktreeCreateFailed` + `coworkWorktreeUnknownError`。
- 创建失败时 `startCoworkSession` 直接返回 `{ success: false, error }`，不创建 Cowork 会话。

## 4. 实现方案

### 4.1 模块划分

| 模块 | 职责 |
|------|------|
| `src/shared/cowork/worktree.ts` | 探测结果、分支类型、阻塞原因、失败类型、池目录与分支前缀常量 |
| `src/main/libs/coworkWorktree/worktreeService.ts` | 纯 Node 的 Git 探测、分支列表、worktree 创建（不依赖 Electron，可单测） |
| `src/main/ipcHandlers/cowork/worktree.ts` | 注册 `cowork:worktree:probe` / `cowork:worktree:branches` IPC |
| `src/main/main.ts` | `startCoworkSession` 中接入创建流程，传递 baseRef，并把 `cwd`/`workspaceRoot` 指向 worktree |
| `src/main/preload.ts`、`src/renderer/types/electron.d.ts`、`src/renderer/types/cowork.ts` | 暴露 `probeWorktree`、`listWorktreeBranches` 与 worktree 启动参数 |
| `src/renderer/services/coworkWorktree.ts` | 渲染层探测/分支列表封装 |
| `src/renderer/services/dshHost.ts` | `isPluginEnabled(packageName)`：从 DSH 插件列表判断 bundle 是否已启用 |
| `src/renderer/components/cowork/useDshPluginEnabled.ts` | 订阅插件列表/宿主连接变化，返回 bundle 是否启用 |
| `src/renderer/components/cowork/CoworkView.tsx` | 插件开关门控、探测、分支列表、开关/基准分支状态与启动参数传递 |
| `src/renderer/components/cowork/coworkWorktreeControl.ts` | 渲染层工作树控件状态接口 |
| `src/renderer/components/cowork/CoworkWorktreeMenuItem.tsx` | “+” 菜单「工作树」行与子弹层（开关、分支搜索/分组） |
| `src/renderer/components/common/promptSubmenu.ts` | `PromptFoldedTool` 新增 `Worktree` |
| `src/renderer/components/cowork/CoworkPromptInput.tsx` | 菜单项接入、`+` 状态点、激活态 Chip、外部点击范围 |
| `src/renderer/components/cowork/coworkStartRequest.ts` | 透传 `worktree` / `worktreeBaseRef` |
| `src/renderer/services/i18n.ts`、`src/main/i18n.ts` | 中英文文案与错误消息 |

### 4.2 数据流

1. 首页工作目录变化 → `CoworkView` 调用 `probeCoworkWorktree(cwd)`；可用时并行调用 `listCoworkWorktreeBranches(cwd)` 并把基准分支默认设为当前分支。
2. 用户在 “+” 菜单 →「工作树」子弹层切换开关、选择基准分支。
3. 点击发送 → `buildCoworkStartPlan` 产生 `worktree: true`、`worktreeBaseRef` → `coworkService.startSession` → IPC `cowork:session:start`。
4. `startCoworkSession` 校验工作目录 → 模型/账号检查 → 调用 `createCoworkWorktree` → 创建 Cowork 会话（`cwd` 为 worktree 路径）→ 启动 turn 时传 `workspaceRoot`。

### 4.3 命名决策（2026-12-26 调研）

调研结论：Git 本身没有 worktree “名称”概念（worktree 以路径标识，分支名另算；`git worktree add <path>` 默认用路径最后一段作分支名）。主流实现均不要求用户命名：
- OpenAI Codex 的 managed worktree：`create_worktree` 只接受基准 `ref`，目录由随机 UUID 前缀 + 仓库名自动分配，HEAD detached，没有 name 概念；
- Claude Code：`--worktree <name>` 名称可选，省略时自动生成（如 `bright-running-fox`），路径 `.claude/worktrees/<name>`、分支 `worktree-<name>`；
- DSH `@deepseek-ai/dsh-experimental-worktree`：`create({ name?, from? })` 中 `name` 可选，默认自动生成 `dsh-<session8>-<4位hex>`；`client-ui-forge` 的“指定新分支名称…”只是可选入口。

因此本实现不提供自定义分支名/工作树名输入，统一自动命名 `lobsterai-<8位hex>-<4位hex>`；基准分支选择保留。

## 5. 边界情况

| 场景 | 处理方式 |
|------|---------|
| 目录不是 Git 仓库 | 探测返回 `not-git`，不展示「工作树」行；主进程拒绝创建 |
| 选择的是仓库子目录 | 探测返回 `not-repository-root`，不展示（与 DSH forge 行为一致） |
| 工作目录本身是已链接 worktree | 探测返回 `linked-worktree`，不展示 |
| 仓库尚无提交 | 探测返回 `no-commits`，不展示 |
| 基准分支不存在或不是允许的 ref | 返回 `invalid-base-ref`，不创建任何内容 |
| 远程默认分支缺失（`<remote>/HEAD` 未设置） | 该远程分组仍列出其远程分支，仅无“远程默认分支”分组/标签 |
| 同一目录并发/连续创建 | 自动分支名带随机后缀并检查 ref/目录是否已存在，最多重试 5 次 |
| `git worktree add` 失败 | 清理本次创建的目录、分支注册与分支，返回 `git-failed` 与原始错误行 |
| 远程命令携带 `preparedSessionId` | 跳过本地 worktree 创建（远程会话由远端管理） |
| `git` 不可执行/超时 | 探测返回 `unavailable`，不展示入口；创建返回 `git-failed` |
| 会话归档/删除 | 第一版保留 worktree 与分支，不自动清理 |

## 6. 涉及文件

- 新增：`src/shared/cowork/worktree.ts`
- 新增：`src/main/libs/coworkWorktree/worktreeService.ts`、`worktreeService.test.ts`
- 新增：`src/main/ipcHandlers/cowork/worktree.ts`
- 新增：`src/renderer/services/coworkWorktree.ts`、`coworkWorktree.test.ts`
- 新增：`src/renderer/components/cowork/coworkWorktreeControl.ts`、`CoworkWorktreeMenuItem.tsx`、`useDshPluginEnabled.ts`
- 修改：`src/shared/dshEngine/hostConstants.ts`（`DSH_FORGE_BUNDLE_NAME`）、`src/shared/cowork/constants.ts`、`src/main/main.ts`、`src/main/preload.ts`、`src/main/i18n.ts`
- 修改：`src/renderer/services/dshHost.ts`、`dshHost.test.ts`
- 修改：`src/renderer/types/cowork.ts`、`src/renderer/types/electron.d.ts`、`src/renderer/components/cowork/CoworkView.tsx`
- 修改：`src/renderer/components/cowork/CoworkPromptInput.tsx`、`src/renderer/components/common/promptSubmenu.ts`
- 修改：`src/renderer/components/cowork/coworkStartRequest.ts`、`coworkStartRequest.test.ts`
- 修改：`src/renderer/services/i18n.ts`
- 原型：`specs/features/cowork-worktree/prototypes/`（comparison / variant-a / variant-b）

## 7. 验收标准

- [ ] 未启用 `@deepseek-ai/dsh-experimental-forge-bundle` 时不显示「工作树」入口；启用后（Git 仓库根目录）出现，关闭后入口消失且状态重置。
- [ ] 选择 Git 仓库根目录后，“+” 菜单出现「工作树」；非 Git 目录/子目录/已链接 worktree/无提交仓库不显示。
- [ ] 子弹层可开启/关闭工作树、搜索并选择基准分支；切换目录后状态重置。
- [ ] 开启后工具栏出现 `工作树 · <基准分支> ▾ ×` Chip，`+` 显示小圆点；点 Chip 打开菜单，点 × 关闭。
- [ ] 发送首条消息后，`<repo>/.agents/worktrees/` 下出现新 worktree，分支基于所选基准分支且自动命名以 `lobsterai-` 开头。
- [ ] 新 worktree 内的文件修改不影响原项目目录，原仓库 `git status` 不显示 `.agents/`。
- [ ] 基准分支无效、Git 失败时均不产生 Cowork 会话并显示本地化错误。
- [ ] 单测覆盖探测、分支列表、基准分支创建、失败路径与启动参数透传。
- [ ] `npx tsc`、`npm run compile:electron` 与相关 Vitest 通过；改动文件 ESLint 无告警。
