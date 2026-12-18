# 附件系统对齐 DSH 原生架构与 macOS 沙盒粘贴修复设计文档

> **文档状态**: 待评审
> **创建日期**: 2026-11-29
> **前序文档**: [2026-04-07-attachment-design.md](./2026-04-07-attachment-design.md)、[2026-04-07-clipboard-image-persistence-design.md](../../bugfixes/clipboard-image-persistence/2026-04-07-clipboard-image-persistence-design.md)

---

## 1. 概述

### 1.1 背景与问题

LobsterAI 现行附件系统沿袭自早期 OpenClaw 时代的设计，在迁入 DeepSeek Harness（`DSH`）后出现两类核心问题：

1. **macOS 微信等沙盒应用复制图片粘贴失效（直接触发点）**
   - 在 macOS 上从微信（`com.tencent.xinWeChat`）复制图片后粘贴到 LobsterAI 输入框，微信往系统剪贴板 `NSPasteboard` 同时写入了**文件路径引用**（`public.file-url`，指向微信沙盒缓存 `~/Library/Containers/com.tencent.xinWeChat/Data/.../RWTemp/...png`）与**内存图像位图**（`public.tiff` / `public.png`）。
   - Electron 的 `webUtils.getPathForFile(file)` 将微信容器路径暴露给渲染进程；`CoworkPromptInput.tsx` 与 `SideChatPanelContent.tsx` 看到 `nativePath` 非空后，绕过剪贴板位图直接调用 `dialog:readFileAsDataUrl(nativePath)`，主进程执行 `fs.promises.readFile()` 时被 macOS 系统级 TCC 隐私保护拦截并抛出 `EPERM: operation not permitted`（注：前置的 `fs.promises.stat()` 在 macOS TCC 下仍可能成功，真正报错的是 `open()`）。
   - `readFileAsDataUrl` 失败后，渲染进程**未回退**到浏览器 `File`/Electron 剪贴板内存位图，而是静默执行 `addAttachment(nativePath)` 降级为“无 `isImage`、无 `dataUrl` 的纯路径普通文件”。结果 UI 退化为文件卡片，提交时 `imageAttachments = 0`，Prompt 被拼入 `输入文件: /Users/.../Library/Containers/com.tencent.xinWeChat/...`，导致即便切换为「完全权限（`danger-full-access`）」也无法读取（DSH 权限预设不能绕过 macOS 内核 TCC），白白消耗整轮调用与积分。

2. **附件系统与 DSH 原生架构割裂，存在四套重叠存储与冗余处理**
   - **四套并行存储**：
     1. `<cwd>/.cowork-temp/attachments/manual/`（`dialog:saveInlineFile`）：仅服务无 `nativePath` 的剪贴板/网页拖入文件，污染用户工作区且需单独维护 `.gitignore`。
     2. `userData/cowork-image-originals/<sha256(sessionId)>/`（`CoworkImageOriginalStore`）：仅服务大尺寸无路径图片的重新编辑原图保留。
     3. SQLite `cowork_messages.metadata`（`imageAttachmentPreviews` / 历史 `imageAttachments`）：存放缩略图或整张图片 base64。
     4. `userData/dsh-profile/profiles/lobsterai/attachments/v1/`（DSH `LocalAttachmentStore`）：DSH 在 `admitPromptContent()` 时**已经**把所有图片按 `sha256` 归一化并持久化存了一份。
   - **前端重复造轮子**：渲染进程 `coworkPromptPayload.ts` 仍用 Canvas 将图片压到 OpenClaw 时代的 6 MB 阈值，再转 base64 经 Electron IPC → Typert JSON RPC 发送；而 DSH 侧本身已具备原生 sharp 归一化、50 MB 接收上限、按模型路由动态派生缓存（`readImageRequest`）与多图 offload。
   - **模型能力判断前置耦合**：粘贴瞬间就根据当时选中的 `modelSupportsImage` 决定是读图片还是退化为纯路径，导致在纯文本模型下粘贴图片时丢失图片载荷，中途切换为视觉模型也无法自动恢复。
   - **双端重复实现**：主对话 `CoworkPromptInput.tsx` 与侧边对话 `SideChatPanelContent.tsx` 复制了几乎相同的 `handleIncomingFiles` / `handlePaste` 逻辑，且都存在静默降级 bug。

### 1.2 目标与非目标

**目标：**
1. **彻底根治 macOS 沙盒 App 粘贴图片失效问题**：主对话、侧边对话从微信、钉钉、QQ、飞书等沙盒应用复制粘贴图片时，在任意权限模式（`read-only` / `workspace-write` / `danger-full-access`）与任意模型（视觉 / 纯文本）下均可可靠读取并分析，不触发无意义的 macOS TCC 弹窗。
2. **对齐 DSH 原生附件架构（方案 B）**：将附件的持久化存储、图片归一化、纯文本模型文件降级、多轮工具访问路径收敛至 DSH 原生 `fileUploads`（`POST /api/session/uploadFileBinary`）+ `LocalAttachmentStore`（`attachments/v1/`）+ `receiptId` 协议，消除 `.cowork-temp/attachments/manual/` 双写和前端 6 MB Canvas 强压。
3. **不可读外部文件快速失败（Fail-Fast）**：对无法读取且无内存字节兜底的文件（如直接粘贴/拖入微信沙盒内的 `.pdf` / `.xlsx`），在接入瞬间明确提示用户，杜绝静默塞入坏路径空耗轮次。
4. **保持 100% 向后兼容**：历史 SQLite 消息、外部会话同步、消息重新编辑（`prepareMessageEdit`）、浏览器标注截图、媒体生图/图编辑（`@图1` `mediaReferences`）、IM 入站、`/goal` 命令及工作区本地大文件引用均平滑衔接。

**非目标：**
- 不在本次改造中重写 IM 通道入站下载逻辑（`dshImInboundHandler.ts` 保持原链路，可作为后续增量项接入 DSH `fileUploads`）。
- 不修改 DSH 上游源码或新增 `scripts/dsh-patches/` 补丁——完全复用 `vendor/dsh-runtime/current` 中已验证存在的标准接口。
- 不改变用户工作区本地非图片大文件（如代码仓库、大型视频/数据集）按路径引用的交互语义（与 DSH 桌面端 `@path` 行为一致）。

---

## 2. 现状分析与 DSH 原生能力对照

经过核查当前绑定的 `@deepseek-ai/dsh@0.2.2-rc.5` 运行时源码，以下 DSH 原生附件能力**已经完备就绪**，仅需在 LobsterAI 客户端/适配层接通：

| DSH 能力模块 | 源码位置 / 协议 | 实际行为与约束（已源码核实） |
| --- | --- | --- |
| **二进制流上传** | `POST /api/session/uploadFileBinary?sessionId=...&name=...[&mediaType=...]`（`dsh-client-file-upload`） | `content-type: application/octet-stream`，携带 `cookie`（Peer 会话 Cookie）；带 `mediaType` 时走 `uploadImageStream` 返回 `{ receiptId, image: ImageAttachmentRef }`，不带 `mediaType` 时走 `uploadStream` 返回 `{ receiptId, file: FileAttachmentRef }`。 |
| **内容寻址存储** | `LocalAttachmentStore`（`dsh-attachment-local`） | 落盘在 `DSH_HOME/attachments/v1/`，按 `sha256` 不可变去重。图片支持 `image/png`、`image/jpeg`、`image/webp`、`image/gif`，默认单图上限 50 MiB / 64M 像素，sharp 归一化后约 ≤ 4 MiB；通用文件原样保存至 `files/<sha256[0:2]>/<sha256>/<name>`。 |
| **Prompt 收据准入** | `session/prompt` 支持 `{ type: 'file', receiptId }`（`dsh-api-session-controller/src/commands.ts`） | Host 将 `receiptId` 还原为 `ImageAttachmentRef` 或 `FileAttachmentRef`，写入会话日志并退休收据。**关键约束 1**：收据按 `WeakMap<Session, Map<receiptId, ...>>` 存在内存，依赖已存在的普通 `sessionId`（`subagent` 会抛出 `SUBAGENT_FILE_UNSUPPORTED`），Host 重启或 Session 销毁后收据失效（抛出 `FILE_NOT_STAGED`）。**关键约束 2**：若当前模型不含 `image` 输入模态，提交 `ImageAttachmentRef` 收据会在 `session/prompt` 被拒（`MODEL_DOES_NOT_SUPPORT_IMAGES`）；而提交无 `mediaType` 的 `FileAttachmentRef` 收据会被任意文本模型接受。 |
| **模型与工具视图** | `dsh-llm/src/content.ts` + `dsh-bundles/lobsterai-host/plugins/model-bridge.mjs` | `model-bridge.mjs` **已接通** `resolveAttachments` 与 `resolveImageAccess`。视觉模型收到图片块时，DSH 自动附带 `requestImageHandleText`（指向只读托管路径）；通用文件由 `fileHandleText` 自动注入 `[File "name" (...): verbatim read-only copy saved at "<path>"...]`。DSH 的 macOS Seatbelt / Linux Landlock 沙箱默认允许只读访问 `DSH_HOME/attachments/v1/`，在 `read-only` 与 `workspace-write` 下工具均可直接读取。 |
| **持久化图片读取** | `session/attachment` RPC（`DshTypertClient.readSessionAttachment` **已实现**） | 传入 `{ sessionId, attachment: ImageAttachmentRef }` 返回 `{ attachment, data: base64 }`，`dshExternalSessionSync.ts` 已在生产路径调用。 |
| **Slash / Goal 命令** | `commands/execute`（`dsh-commands`） | 命令只接受通用文件收据 `{ type: 'file', receiptId }`，图片需传内联 `{ type: 'image', mediaType, data }`（与 DSH `service.ts:473` 保持一致）。 |

---

## 3. 用户场景

### 场景 1: macOS 微信复制图片粘贴到主对话（视觉模型，工作区权限 / 完全权限）
- **Given** 用户在 macOS 微信中右键复制他人发送的图片，LobsterAI 当前处于「工作区权限」或「完全权限」，未授予系统「完全磁盘访问权限」，当前模型支持视觉（如 `yd-fast`）。
- **When** 用户在主输入框按 `Cmd+V` 粘贴并发送“帮我分析一下这个数据”。
- **Then** 粘贴过程不触发 macOS TCC 权限弹窗也不报 `EPERM`；输入框立即显示图片缩略图卡片；发送后图片以 DSH 原生附件收据送达，模型直接通过视觉理解图片内容，同时后续轮次工具可通过 DSH 托管只读路径读取该图，会话标题保持干净（不出现 `输入文` 截断）。

### 场景 2: 微信复制图片粘贴到纯文本模型，或粘贴后中途切换模型
- **Given** 用户当前选中不支持视觉的模型（如 `deepseek-v4-flash` / `glm-5`），从微信复制图片并粘贴到输入框。
- **When** 用户直接发送，或发送前手动切换为视觉模型后再发送。
- **Then** 无论是否切换模型，图片字节均在粘贴瞬间被安全捕获至主进程草稿暂存区，输入框始终显示图片缩略图；若最终以视觉模型发送，则按 `uploadImageStream` 上传并走多模态识别；若最终以纯文本模型发送，则按 `uploadStream`（verbatim 文件）上传，DSH 自动向模型注入只读托管文件路径供 OCR/Python 工具分析，并显示温和的视觉能力提示，不因 `MODEL_DOES_NOT_SUPPORT_IMAGES` 失败。

### 场景 3: 首页新建会话（尚无 `dshSessionId`）粘贴/拖入图片
- **Given** 用户位于首页新建任务页（`draftKey = '__home__'`），此时尚未创建 DSH Session。
- **When** 用户粘贴微信图片或拖入多张图片，可能还切去看了历史会话再切回首页，最后点击发送。
- **Then** 粘贴时主进程完成字节采集与缩略图生成（暂存 `stageId`）；切换页面草稿不丢失；点击发送创建 `dshSessionId` 后，主进程在 `session/prompt` 前自动完成 `uploadFileBinary` 上传换取 `receiptId` 并提交，随后自动清理临时草稿文件。

### 场景 4: 侧边对话（SideChat）粘贴微信图片
- **Given** 用户在 Artifact 面板的侧边对话中，从微信复制图片并粘贴。
- **When** 用户发送提问。
- **Then** 复用与主对话完全一致的取数与托管链路，正确显示缩略图并送达模型，不再降级为微信容器路径文本。

### 场景 5: 从微信复制/拖入不可读的非图片文件（如 `.pdf` / `.xlsx`）
- **Given** 用户在 macOS 微信中复制一个位于 `~/Library/Containers/com.tencent.xinWeChat/...` 的 `.xlsx` 文件，粘贴或拖入 LobsterAI，当前进程无 TCC 权限。
- **When** 附件接入层检测文件真实可读性（`open('r')`）返回 `EPERM`。
- **Then** 立即拒绝添加该附件并弹出明确 Toast 提示（说明受 macOS 应用沙盒限制无法读取，建议另存为后拖入或开启系统权限），既不会误把 Finder/系统图标当图片塞入，也不会静默塞入坏路径消耗模型调用。

### 场景 6: 历史消息重新编辑（含已删除原文件或微信粘贴的图片）
- **Given** 用户此前通过新架构粘贴了一张微信图片（或随后删除了桌面原图），现在点击该用户消息的“编辑”按钮修改文字并重新发送。
- **When** `checkMessageEdit` 与 `editMessage` 执行。
- **Then** `prepareMessageEdit` 通过持久化在消息元数据中的 `dshAttachments`（`ImageAttachmentRef` / `FileAttachmentRef`）直接从 DSH 附件存储读取字节并重新上传到分叉后的新会话，不再报 `coworkEditMissingAttachment`（原附件无法读取）。

### 场景 7: 旧历史会话兼容性
- **Given** 升级前 SQLite 中已存在仅含 `imageAttachmentPreviews`（`localPath` / `retainedOriginalPath`）或旧版 `imageAttachments` base64 的历史消息。
- **When** 用户浏览历史、放大预览、复制消息或编辑旧消息。
- **Then** 渲染与编辑完全保持兼容，零迁移成本、零数据损坏。

---

## 4. 总体架构设计

本方案采用**「两层解耦」**架构：
- **Layer 1 — Electron 桌面取数层（平台适配）**：专门解决 Electron/macOS 环境下“如何安全拿到字节、避开 TCC 拦截与弹窗、区分图片与本地路径文件、不可读即刻 Fail-Fast”的问题。
- **Layer 2 — 主进程草稿桥接 + DSH 原生托管层（架构对齐）**：以 DSH `fileUploads` + `LocalAttachmentStore`（`attachments/v1/`）作为唯一持久化真相源，前端不再持有大段 base64、不再用 Canvas 压图、不再按 `modelSupportsImage` 破坏性降级。

```mermaid
flowchart TD
    subgraph Renderer["Renderer (CoworkPromptInput / SideChatPanelContent)"]
        E1["粘贴 / 拖拽 / 选择文件"] --> Intake["attachmentIntake.ts (统一接入服务)"]
        Intake --> Redux["DraftAttachment (仅持 stageId / previewUrl / path)"]
    end

    subgraph Main["Main Process (Electron)"]
        Intake -- "IPC: attachment:intakeFromClipboard / intakeFromPath / intakeFromBytes" --> Stage["CoworkAttachmentStageService"]
        Stage --> Probe["容器路径识别 + open('r') 可读性探测"]
        Probe -- "macOS 沙盒容器粘贴图" --> Clip["clipboard.readBuffer / readImage (NSPasteboard 内存)"]
        Probe -- "常规可读图片" --> DiskRead["fs.createReadStream / readFile"]
        Probe -- "不可读非图片 EPERM/EACCES" --> FailFast["返回 structured error -> 前端 Toast Fail-Fast"]
        Clip --> DraftStore["Transient Draft Staging (userData/attachment-drafts)"]
        DiskRead --> DraftStore
        Stage -- "已有普通 dshSessionId 时可选预上传" --> UploadClient["DshTypertClient.uploadAttachment"]
        DraftStore -- "发送时确保 receiptId (支持首页新建/重传/按模型选 mode)" --> UploadClient
    end

    subgraph DSH["DSH Host Runtime"]
        UploadClient -- "POST /api/session/uploadFileBinary" --> FileUploads["ctx.fileUploads (receiptId)"]
        FileUploads --> LocalStore["LocalAttachmentStore (DSH_HOME/attachments/v1)"]
        UploadClient -- "session/prompt ({ type: 'file', receiptId })" --> SessionCtrl["SessionController.prompt"]
        SessionCtrl --> LocalStore
        LocalStore -- "视觉: ImageBlock + requestImageHandleText\n纯文本/文件: fileHandleText" --> ModelBridge["model-bridge.mjs -> LLM & Tools"]
    end
```

### 端到端发送时序

```mermaid
sequenceDiagram
    participant U as 用户
    participant R as Renderer (attachmentIntake)
    participant M as Main (AttachmentStageService + DshRuntimeAdapter)
    participant D as DSH Host (fileUploads + session)

    U->>R: Cmd+V 粘贴微信图片
    R->>M: IPC attachment:stageIncoming (source=paste, nativePath=~/Library/Containers/com.tencent.xinWeChat/..., fileMeta)
    Note over M: 命中 macOS 沙盒容器路径 -> 跳过 fs.readFile<br/>直接读 NSPasteboard 内存位图 (无 TCC 弹窗/无 EPERM)
    M->>M: 写入 userData/attachment-drafts/<stageId> + 生成 <=512px 预览缩略图
    opt 已有活跃普通 dshSessionId 且已知目标模态
        M-->>D: POST /api/session/uploadFileBinary (后台预上传)
        D-->>M: { receiptId, image / file Ref }
    end
    M-->>R: { ok: true, stageId, previewDataUrl, kind: 'image', mimeType, byteSize }
    R->>R: Redux 记录轻量 DraftAttachment，渲染图片缩略图

    U->>R: 点击发送
    R->>M: cowork:session:start / continue (stagedAttachments: [{ stageId, ... }])
    M->>D: 确保 dshSessionId 就绪 + 解析最终模型 supportsImage
    M->>D: 若无有效 receiptId 或模态变化 -> POST /api/session/uploadFileBinary (mediaType 仅视觉模型携带)
    D-->>M: { receiptId, image / file Ref }
    M->>D: session/prompt (content: [text, { type: 'file', receiptId }])
    alt 偶发 FILE_NOT_STAGED (DSH 重启)
        M->>D: 用 draft 文件自动重传一次换新 receiptId 并重试 prompt
    end
    D-->>M: { accepted: true }
    M->>M: 持久化轻量 metadata (dshAttachments + 缩略图)，异步清理 transient draft 文件
```

---

### 4.1 Layer 1：Electron 桌面取数层设计

#### 4.1.1 分类决策规则（对齐 DSH `apply.ts:522`）

所有入口（`handlePaste`、`handleDrop`、`handleAddFile`）统一进入 `src/renderer/services/attachmentIntake.ts`，按以下确定性规则分类，**不再受 `modelSupportsImage` 影响**：

| 输入类型 | `nativePath` 状态 | 处理策略 |
| --- | --- | --- |
| **目录** | 有且 `isDirectory === true` | 保持路径引用（`isDirectory: true`），不上传。 |
| **图片**（`isImageMimeType(file.type)` 或 `isImagePath(name/path)`） | 无论有无 `nativePath` | **一律按字节接入主进程暂存 → DSH `fileUploads` 托管**，绝不降级为外部原始路径文本。 |
| **非图片文件** | 有 `nativePath` 且 `open('r')` 可读，且不在外部易失/沙盒容器 | 保持本地路径引用（对齐 DSH 桌面端 `@path`，避免大文件无谓拷贝）。 |
| **非图片文件** | 无 `nativePath`（如网页拖入） | 读取 `File` 字节接入主进程暂存 → DSH `uploadStream`（`FileAttachmentRef`）。 |
| **非图片文件** | 有 `nativePath` 但 `open('r')` 返回 `EPERM` / `EACCES` | **立即 Fail-Fast**，拒绝加入草稿并弹明确 Toast 提示，不静默降级。 |

#### 4.1.2 macOS 沙盒容器路径识别与 `NSPasteboard` 内存读图

1. **受保护容器路径判定**（纯函数，放 `src/main/libs/attachments/pathAccess.ts`）：
   - macOS 下识别以下路径为受 TCC 保护或易失沙盒路径：
     - `/Users/<user>/Library/Containers/<bundleId>/...`（排除 LobsterAI 自身容器）
     - `/Users/<user>/Library/Group Containers/<groupId>/...`
   - 当 `source === 'paste'` 且附件判定为**图片**且 `nativePath` 命中上述路径时，**主动跳过 `fs.promises.readFile(nativePath)`**，直接进入剪贴板内存读图，同时规避 `EPERM` 错误与 macOS 的「想访问来自其他 App 的数据」系统弹窗。

2. **主进程剪贴板内存读图优先级**（`src/main/libs/attachments/clipboardImageReader.ts`）：
   - **前提守卫**：仅在 `source === 'paste' && isSingleImagePaste`（即本次粘贴仅含 1 个图片项）时启用，**严禁**对非图片文件或多文件粘贴调用 `clipboard.readImage()`，防止把 macOS Finder 为普通文件附加的图标 `public.tiff` 误读成图片。
   - **读取顺序**：
     1. 尝试原格式无损 buffer（保留 GIF 动图与原编码，用 `sniffImageMimeType` 校验魔数）：
        - macOS：`com.compuserve.gif` → `public.png` / `image/png` → `public.jpeg` / `image/jpeg` → `org.webmproject.webp` / `image/webp`；
        - Windows / Linux：`image/gif` → `image/png` → `image/jpeg` → `image/webp`。
     2. 兜底调用 `electron.clipboard.readImage()`（底层自动解码 macOS 微信写入的 `public.tiff` / `NSImage`），若 `!image.isEmpty()`，转 `image.toPNG()`。
   - **兜底顺序**：
     - 命中沙盒容器的粘贴图：`NSPasteboard` 内存读图 → 失败再试渲染进程 `file.arrayBuffer()` → 全失败则 Fail-Fast。
     - 普通路径图片（如桌面/下载目录复制或拖入）：主进程 `fs` 读取（保留原格式）→ 失败（如 `EPERM`/`ENOENT`）试渲染进程 `file.arrayBuffer()` → 仍失败且满足单图粘贴守卫时回退 `NSPasteboard` 内存读图 → 全失败则 Fail-Fast。

3. **真实可读性探测（修复 `stat()` 假阳性）**：
   - 在 `src/main/libs/attachments/pathAccess.ts` 中提供 `probeNativePath(filePath)`：
     - 先 `fs.promises.stat(resolved)` 判断文件/目录与大小；
     - 若为文件，再执行 `const fh = await fs.promises.open(resolved, 'r'); await fh.close();` 验证真实读权限；
     - 捕获错误并返回结构化 `errorCode`（`EPERM` / `EACCES` / `ENOENT`），供前端精准展示权限提示或文件不存在提示。

---

### 4.2 Layer 2：主进程草稿暂存 + DSH 原生托管层设计

#### 4.2.1 `CoworkAttachmentStageService`（主进程新增模块）

路径：`src/main/libs/attachments/coworkAttachmentStageService.ts`（零 Electron 强耦合，路径与缩略图编码器通过依赖注入，支持 Vitest 纯 Node 单测）。

**核心职责：**
1. **暂存目录管理**：
   - 存放于 `userData/attachment-drafts/<stageId>.bin` + 内存索引（加轻量 JSON 元数据，支持 App 异常退出重启后启动清理 TTL > 24h 的孤儿文件）。
   - **不再写入 `<cwd>/.cowork-temp/attachments/manual/`**，彻底避免污染用户项目工作区。
2. **预览生成（主进程一次性完成）**：
   - 图片接入时在主进程生成轻量缩略图（长边 ≤ 512px JPEG/PNG，复用 Electron `nativeImage` 或降级小图原样返回），仅把轻量 `previewDataUrl` 与 `stageId` 返回给渲染进程。
   - 渲染进程 Redux `draftAttachments` 不再存储几 MB～几十 MB 的原始 base64。
3. **非 DSH 原生图片格式兼容**：
   - DSH `LocalAttachmentStore` 的 `uploadImageStream` 接受 `image/png`、`image/jpeg`、`image/webp`、`image/gif` 四种格式。
   - 对 `.bmp`、`.tiff`、`.tif`、`.ico`、`image/avif` 等格式：在发送给视觉模型前，主进程通过 `nativeImage.createFromBuffer` 转为 `image/png` 后走 `uploadImageStream`；若解码不支持（如 `.svg` 文本矢量图或特殊格式），自动以 `uploadStream`（`FileAttachmentRef`）原样托管给 DSH，由模型通过文件工具读取，绝不因 `UNSUPPORTED_IMAGE_TYPE` 崩溃。
4. **预上传 + 发送时确保收据（解耦首页与热重启）**：
   - **已有普通 `dshSessionId` 时**：可异步触发后台预上传（提前写入 `DSH_HOME/attachments/v1/`），提升发送瞬间响应速度，并在 UI 卡片上反映上传中/就绪状态（类似 DSH `DraftFileUpload`）。
   - **发送提交时（`resolveForSessionPrompt`）**：
     - 依据最终确定的 `(dshSessionId, modelSupportsImage, isSubagentContinuation)`：
       - **普通会话 + 图片 + `modelSupportsImage === true`**：若预上传的 `ImageUploadValue` 收据匹配当前 `dshSessionId` 则直接复用；否则流式上传 `POST /api/session/uploadFileBinary?sessionId=...&name=...&mediaType=...`，产出 `{ type: 'file', receiptId }` + 持久化元数据 `ImageAttachmentRef`。
       - **普通会话 + 图片 + `modelSupportsImage === false`**（或非视觉通用上传文件）：流式上传 `POST /api/session/uploadFileBinary?sessionId=...&name=...`（**不带 `mediaType`**），产出 `{ type: 'file', receiptId }` + 持久化元数据 `FileAttachmentRef`。DSH 自动向纯文本模型注入 `fileHandleText` 与只读托管路径，避免 `MODEL_DOES_NOT_SUPPORT_IMAGES`。
       - **Subagent continuation / `/goal` 命令**：DSH 不允许 subagent 或命令图片走 `fileUploads` 收据，此时从 `stageId` 直接读取字节编码为内联 `{ type: 'image', mediaType, data, name }`（文件仍走 `receiptId`）。
   - **收据失效自愈**：若 `session/prompt` 返回 `session/attachment-invalid` 且 `details.reason === 'FILE_NOT_STAGED'`（如 DSH 刚重启导致内存 `WeakMap` 清空），`dshRuntimeAdapter` 自动使缓存收据失效，调用 `resolveForSessionPrompt(..., { forceReupload: true })` 重传一次并重提 `session/prompt`。
   - **清理时机**：`session/prompt` 返回 `accepted: true` 后，删除对应的 `userData/attachment-drafts/<stageId>.bin`；用户从草稿区点 × 删除附件时，同步调 IPC `attachment:discardStaged(stageId)` 立即释放磁盘与内存。

#### 4.2.2 `DshTypertClient` 扩展

在 `src/main/libs/dsh/dshTypertClient.ts` 中补齐与 DSH 原生对齐的三个接口（不破坏任何现有方法）：

1. **支持二进制请求体的 `postBinaryWithPeer`**：
   - 复用现有 `getPeerCookie()` + `401` 自动续期逻辑，向 `${this.origin}/api/session/uploadFileBinary?...` 发送 `content-type: application/octet-stream` 的 `Buffer` / `Readable` 流。
2. **新增上传方法**：
   ```ts
   uploadSessionImage(params: {
     sessionId: string;
     bytes: Buffer;
     mediaType: DshImageMediaType; // 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
     name?: string;
     signal?: AbortSignal;
   }): Promise<{ receiptId: string; image: DshImageAttachmentRef }>;

   uploadSessionFile(params: {
     sessionId: string;
     bytes: Buffer;
     name?: string;
     signal?: AbortSignal;
   }): Promise<{ receiptId: string; file: DshFileAttachmentRef }>;
   ```
3. **扩展 `DshPromptPart` 联合类型**：
   ```ts
   export interface DshSessionPromptFileReceiptPart {
     type: 'file';
     receiptId: string;
   }
   export type DshPromptPart =
     | DshSessionPromptContentPart
     | DshSessionPromptImagePart
     | DshSessionPromptFileReceiptPart;
   ```
4. **复用已存在的 `readSessionAttachment(sessionId, attachment)`**（[dshTypertClient.ts:925](file:///Users/wangning/Dev/test3/LobsterAI/src/main/libs/dsh/dshTypertClient.ts#L925)），用于大图预览按需拉取与消息重编辑原图恢复。

#### 4.2.3 取消前端 6 MB 强压，对齐 DSH 限额

- 删除前端 `coworkPromptPayload.ts` 中为 OpenClaw 遗留的 `fitDefaultImageDataUrl`（Canvas 压缩至 6 MB）主路径；
- 校验上限统一对齐 DSH `LocalAttachmentStore` 默认限制（单图 50 MiB、单条消息最多 20 张 / 总计 200 MiB），交由 DSH Host 侧 sharp 进行 provider 无关归一化及按模型路由动态派生缓存（`readImageRequest`）。

---

### 4.3 数据模型与 IPC 契约

#### 4.3.1 新增 IPC 频道常量（`src/shared/attachments/constants.ts`）

遵守 `src/main/AGENTS.md` 规范，全部使用 `as const` 常量并在 `src/main/ipcHandlers/attachments/handlers.ts` 注册：

```ts
export const AttachmentIpcChannel = {
  StageFromPath: 'attachment:stageFromPath',
  StageFromClipboard: 'attachment:stageFromClipboard',
  StageFromBytes: 'attachment:stageFromBytes',
  DiscardStaged: 'attachment:discardStaged',
  ReadDurableImage: 'attachment:readDurableImage',
} as const;
```

- `StageFromPath({ filePath, source, sessionId?, allowClipboardFallback? })`：探测路径可读性；若是图片（或强制托管文件）则读取字节暂存（命中 macOS 沙盒容器且 `source === 'paste'` 时自动走剪贴板内存读图）；若是普通可读非图片文件则返回 `{ kind: 'path-reference', path, isDirectory }`；若因 `EPERM`/`EACCES` 不可读则返回结构化错误 `{ ok: false, errorCode: AttachmentIntakeErrorCode.PermissionDenied }`。
- `StageFromClipboard({ sessionId?, preferredName? })`：直接从主进程 `NSPasteboard` 读取单张内存图像并暂存。
- `StageFromBytes({ bytes, fileName, mimeType, isImage, sessionId? })`：接收渲染进程通过 `FileReader`/`arrayBuffer()` 读取的字节（如网页拖拽、复制消息图片、`File` 回退），在主进程暂存并生成预览缩略图。
- `DiscardStaged({ stageId })`：移除草稿时释放暂存文件。
- `ReadDurableImage({ sessionId, attachmentRef })`：用于点击历史消息缩略图放大看原图时，按需通过 `DshTypertClient.readSessionAttachment` 加载清晰图（带短时 LRU 缓存）。

#### 4.3.2 渲染进程 `DraftAttachment` 与提交载荷扩展

- `DraftAttachment`（`src/renderer/store/slices/coworkSlice.ts`）新增可选字段：
  ```ts
  export interface DraftAttachment {
    // 既有字段保持兼容
    path: string;            // 托管附件可用 `staged:<stageId>`，本地路径引用为真实路径
    name: string;
    isImage?: boolean;
    isDirectory?: boolean;
    dataUrl?: string;        // 仅放轻量缩略图 dataUrl（<=512px），不再存 20MB 原图
    pastedText?: string;
    imageEdit?: ImageEditRequest;
    // 新增 DSH 对齐字段
    stageId?: string;        // 主进程 CoworkAttachmentStageService 的暂存 ID
    mimeType?: string;
    byteSize?: number;
    sourceLocalPath?: string; // 若来自本地可读原文件，仅用于媒体编辑/展示，不作为 DSH 必读依赖
  }
  ```
- `CoworkStartOptions` / `CoworkContinueOptions` / `SideChatSendOptions` 新增 `stagedAttachments?: CoworkStagedAttachmentInput[]`：
  - 渲染进程发送时不再把整张原图 base64 塞进 `cowork:session:start/continue` IPC，只传轻量 `stageId` 列表（既有 `imageAttachments` 字段保持可选兼容，供浏览器标注、IM、旧测试等调用方平滑过渡）。

#### 4.3.3 SQLite `cowork_messages.metadata` 向后兼容扩展

在 `src/shared/cowork/imageAttachments.ts` 与 `src/main/coworkStore.ts` 中扩展元数据，**无需 SQLite DDL 变更**（直接存于 `metadata` JSON 列）：

```ts
export type DshPersistedAttachmentRef =
  | {
      kind: 'image';
      attachmentId: string; // sha256:...
      mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
      bytes: number;
      width: number;
      height: number;
      name?: string;
    }
  | {
      kind: 'file';
      attachmentId: string; // sha256:...
      name: string;
      bytes: number;
      originalIsImage?: boolean; // 标记纯文本模型下按 file 托管的图片，便于 UI 展示与编辑识别
    };
```

- 新发送的托管图片：
  - `metadata.dshAttachments` 保存 DSH 返回的 `ImageAttachmentRef` / `FileAttachmentRef`；
  - `metadata.imageAttachmentPreviews` 保存轻量缩略图（≤ 512px JPEG）并附带可选 `dshAttachmentId` / `dshAttachmentRef`，确保列表渲染零延迟、点击大图可按需调用 `ReadDurableImage` 拉取高清归一化图；
  - 新链路图片不再写入 `userData/cowork-image-originals/`（`CoworkImageOriginalStore` 保留仅用于旧消息读兼容与 IM 入站图片）。
- 非图片托管文件（或纯文本模型下按 `file` 托管的图片）：
  - 在 `UserMessageItem.tsx` 中根据 `metadata.dshAttachments` 渲染对应的文件/图片卡片，**不再依赖往用户原文 `message.content` 末尾拼接 `输入文件: /path/...`**，顺带彻底消除自动会话标题被 `输入文` 污染的问题。

---

### 4.4 特殊路径与既有能力兼容

| 既有能力 | 对齐方案与兼容保障 |
| --- | --- |
| **侧边对话（`SideChatPanelContent` + `dshSideChatManager`）** | 接入同一个 `attachmentIntake.ts` 与 `stagedAttachments`；普通 forked 侧边会话走 `uploadSessionImage` / `uploadSessionFile` + `receiptId`，若为 `subagent` 续写自动退化为内联 `image` 块（与 DSH `service.ts` 一致）。 |
| **消息重新编辑（`prepareMessageEdit.ts`）** | 恢复附件时优先检查 `dshAttachmentRef`：通过注入的 `resolveDshAttachment(sessionId, ref)` 直接读取 DSH `LocalAttachmentStore` 持久化字节（`readSessionAttachment` 或从主机 `attachments/v1/` 读取通用文件），再流式上传到 `forkedSessionId`。仅当消息无 `dshAttachmentRef` 时回退现有 `localPath` → `retainedOriginalPath` → `storedOriginal` 链路。 |
| **媒体生图 / 图编辑 / 皮肤套件（`@图1` `mediaReferences`）** | `DraftAttachment` 若带 `stageId`，提交时主进程可直接从 `CoworkAttachmentStageService` 或 DSH `LocalAttachmentStore` 解析字节/只读路径填入 `mediaReferencesBySession`，无需渲染进程保留原始大图 `dataUrl`。 |
| **浏览器标注截图（`browserAnnotations`）** | `prepareBrowserAnnotationsForPrompt` 产出的截图在 `dshRuntimeAdapter.ts` 同样支持走 `uploadSessionImage` 收据提交，保持 `transportImageIndex` 编号逻辑不变。 |
| **`/goal` 命令（`executeCommand`）** | 图片继续从 `stageId` 组装为 `DshCommandSubmitAttachment` 的内联 `image`，通用托管文件转为 `{ type: 'file', receiptId }`，完全符合 DSH `commands` 契约。 |
| **队列续发（Queued Steer / Follow-up）** | 队列项仅存 `stageId` 与缩略图，待轮次真正派发给 DSH 时再执行 `resolveForSessionPrompt`，不阻塞排队且不怕期间模型切换。 |
| **桌面悬浮球（`CompanionComposer`）** | 剪贴板图片同样可接入 `StageFromClipboard` / `stagedAttachments`，后续平滑收敛。 |

---

### 4.5 大文件职责抽离方案（遵循 `AGENTS.md` 规范）

本次改造涉及 `src/main/main.ts`、`src/main/libs/agentEngine/dshRuntimeAdapter.ts`、`src/renderer/components/cowork/CoworkPromptInput.tsx` 三个大文件。按仓库大文件原则，**严禁向这些文件堆积新复杂度**，先通过以下新模块完成职责抽离：

| 新增 / 抽离模块 | 承担职责 | 移出/替换的原有逻辑 | 必须保持不变的行为 |
| --- | --- | --- | --- |
| `src/shared/attachments/constants.ts` & `types.ts` | 跨进程 IPC 频道、错误码常量（`AttachmentIntakeErrorCode`）、暂存与持久化附件类型 | 分散在 `main.ts`、`preload.ts`、`coworkSlice.ts` 中的字面量频道与类型 | 现有 `dialog:*` 与 `cowork:*` 旧 IPC 签名向后兼容 |
| `src/main/libs/attachments/pathAccess.ts` | macOS App Container / Group Container 路径判定、`open('r')` 真实可读性探测、结构化 `errorCode` 映射 | `main.ts` 中仅用 `stat()` 判定可读性的弱校验 | 正常本地文件/目录探测行为一致 |
| `src/main/libs/attachments/clipboardImageReader.ts` | 跨平台 `NSPasteboard`/系统剪贴板原格式（GIF/PNG/JPEG/WebP）与 `clipboard.readImage()` 读取 | 无（此前仅 `companionContextInspector.ts` 有零散用法，可后续复用） | 密码管理器标记（`CONCEALED_CLIPBOARD_FORMATS`）安全尊重策略不变 |
| `src/main/libs/attachments/coworkAttachmentStageService.ts` | 草稿字节暂存、缩略图生成、BMP/TIFF 转 PNG、孤儿文件 TTL 清理、向 DSH `fileUploads` 解析/重传 `receiptId` | 取代 `main.ts` 中 `dialog:saveInlineFile` 的图片路径与前端 `coworkPromptPayload.ts` 的 Canvas 6 MB 缩放 | 缩略图最大尺寸、尺寸校验提示、重启清理机制清晰可控 |
| `src/main/ipcHandlers/attachments/handlers.ts` | 注册 `AttachmentIpcChannel.*` IPC handler | 避免在 `main.ts` 内联新增 IPC handler | `main.ts` 仅新增一行 `registerAttachmentHandlers(...)` |
| `src/renderer/services/attachmentIntake.ts` | 统一封装粘贴/拖拽/文件选择接入状态机、多级回退与 Fail-Fast Toast 映射 | 抽离并替换 `CoworkPromptInput.tsx`（L2505-L2755）与 `SideChatPanelContent.tsx`（L402-L484）两处重复代码 | 粘贴长文本卡片、复制消息 HTML 图片、拖拽目录、拖拽非图片本地文件行为完全保持 |

---

## 5. 边界情况与降级矩阵

| 边界场景 | 预期处理方式 |
| --- | --- |
| **微信复制单张图片（macOS TCC 未授权）** | 识别 `~/Library/Containers/com.tencent.xinWeChat/` → 跳过 `fs.readFile`（无 TCC 弹窗、无 `EPERM`）→ 主进程 `clipboardImageReader` 读 `NSPasteboard` 内存图像 → 暂存并走 DSH `fileUploads`。 |
| **Finder 复制多个文件或非图片文件（如 `.pdf`）** | `files.length > 1` 或 `!fileIsImage` 时禁用 `clipboard.readImage()` 回退，防止将 macOS 文件图标 `public.tiff` 误当作图片。 |
| **微信复制/拖入非图片文件（如 `.xlsx` / `.pdf`）** | `probeNativePath` 执行 `open('r')` 返回 `EPERM` → 渲染进程立即弹 Toast 提示（“受 macOS 应用沙盒限制无法读取，请另存后拖入或在系统设置中授权”），拒绝添加。 |
| **截图粘贴 / 网页复制图片（无 `nativePath`）** | `StageFromBytes`（或单图粘贴走 `StageFromClipboard`）接入主进程暂存 → 走 DSH `fileUploads`，不再写 `.cowork-temp/attachments/manual/`。 |
| **动图 GIF 粘贴** | 主进程优先读取 `com.compuserve.gif` / `image/gif` 原始 buffer，完整保留动图帧，不退化为静态 PNG。 |
| **BMP / TIFF / ICO / SVG 等非 DSH 原生图片格式** | 视觉模型下，BMP/TIFF/ICO 转 PNG 后走 `uploadImageStream`；SVG 或无法转码的格式自动降级走 `uploadStream`（`FileAttachmentRef`）原样托管给工具读取。 |
| **图片超过 50 MiB 或像素超限** | 在暂存/上传阶段即返回 DSH/本地结构化错误码 `IMAGE_TOO_LARGE` / `IMAGE_TOO_MANY_PIXELS`，即时弹 localized Toast，不阻塞输入框。 |
| **纯文本模型发送图片 / 粘贴后切模型** | 草稿阶段始终保存原始字节；提交时按最终生效模型的 `supportsImage` 决定走 `uploadImageStream`（视觉）还是 `uploadStream`（纯文本工具文件），彻底规避 `MODEL_DOES_NOT_SUPPORT_IMAGES`。 |
| **首页新建会话 / 切换会话草稿持久化** | `stageId` 存于 Redux `draftAttachments`；若 App 重启后 `stageId` 对应暂存文件已被清理，UI 显示失效态提示用户移除或重选，防止发送空附件。 |
| **DSH Host 热重启导致预上传 `receiptId` 失效** | `session/prompt` 返回 `FILE_NOT_STAGED` 时，`dshRuntimeAdapter` 自动用 `stageId` 重传一次获取新 `receiptId` 并重试提交（最多 1 次）。 |
| **用户删除草稿附件 / 清空草稿 / 发送失败** | 删除草稿立即调 `DiscardStaged` 删文件；发送失败保留 `stageId` 以便用户重试；发送成功后异步删除暂存文件（保留 DSH `attachments/v1/` 持久化副本）。 |
| **Windows / Linux 平台** | 容器路径跳过规则仅在 `process.platform === 'darwin'` 生效；剪贴板内存读图在 Windows/Linux 同样支持（通过 `image/png` 等格式与 `clipboard.readImage()`），无平台回归。 |

---

## 6. 分阶段实施步骤

为了控制单次改动风险、每步均可独立验收测试，建议分 3 个连续阶段推进：

### Phase 1：Electron 取数层 + 主进程暂存服务 + DSH 二进制上传通路（核心闭环）
1. 新增 `src/shared/attachments/`（IPC 常量、错误码、类型）与 `src/main/libs/attachments/`（`pathAccess.ts`、`clipboardImageReader.ts`、`coworkAttachmentStageService.ts`）。
2. 在 `src/main/libs/dsh/dshTypertClient.ts` 实现 `postBinaryWithPeer`、`uploadSessionImage`、`uploadSessionFile`，扩展 `DshPromptPart` 支持 `{ type: 'file', receiptId }`。
3. 新增 `src/main/ipcHandlers/attachments/handlers.ts` 并在 `main.ts`、`preload.ts`、`electron.d.ts` 接入。
4. 在 `dshRuntimeAdapter.ts` 与 `dshSideChatManager.ts` 接入 `stagedAttachments` → DSH `fileUploads` + `receiptId` 提交与 `FILE_NOT_STAGED` 自动重传。

### Phase 2：渲染进程统一接入 + Fail-Fast + 去双写
1. 抽离 `src/renderer/services/attachmentIntake.ts`，替换 `CoworkPromptInput.tsx` 和 `SideChatPanelContent.tsx` 中的重复接入代码。
2. 简化 `coworkPromptPayload.ts`：托管附件走 `stagedAttachments` 通路，移除前端 6 MB Canvas 强压与基于 `modelSupportsImage` 的图片路径降级；新增中英文 i18n 错误提示文案（`src/renderer/services/i18n.ts`、`src/main/i18n.ts`）。
3. 补齐 `UserMessageItem.tsx` 对 `metadata.dshAttachments`（图片缩略图 + 高清按需拉取 + 托管文件卡片）的展示，不再向 `message.content` 拼入托管文件的 `输入文件: ...` 文本。

### Phase 3：消息重编辑与外围能力彻底收口
1. 升级 `src/main/libs/agentEngine/prepareMessageEdit.ts` 支持优先从 `dshAttachmentRef`（DSH `LocalAttachmentStore`）恢复原图与托管文件，彻底消除微信/临时图重编辑失败问题。
2. 接入 `browserAnnotations` 与 `@图1` `mediaReferences` 对 `stageId` / `dshAttachmentRef` 的复用。
3. 标记 `CoworkImageOriginalStore.retain`（桌面输入路径）与 `.cowork-temp/attachments/manual/` 为遗留只读兼容路径，补充启动孤儿草稿清理逻辑。

---

## 7. 涉及文件

**新增文件：**
- `src/shared/attachments/constants.ts`
- `src/shared/attachments/types.ts`
- `src/main/libs/attachments/pathAccess.ts` + `pathAccess.test.ts`
- `src/main/libs/attachments/clipboardImageReader.ts` + `clipboardImageReader.test.ts`
- `src/main/libs/attachments/coworkAttachmentStageService.ts` + `coworkAttachmentStageService.test.ts`
- `src/main/ipcHandlers/attachments/handlers.ts` + `index.ts` + `handlers.test.ts`
- `src/renderer/services/attachmentIntake.ts` + `attachmentIntake.test.ts`

**修改文件：**
- `src/main/libs/dsh/dshTypertClient.ts` + `dshTypertClient.test.ts`
- `src/main/libs/agentEngine/dshRuntimeAdapter.ts` + `dshRuntimeAdapter.test.ts`
- `src/main/libs/agentEngine/prepareMessageEdit.ts` + `prepareMessageEdit.test.ts`
- `src/main/libs/dsh/dshSideChatManager.ts` + `dshSideChatManager.test.ts`
- `src/main/main.ts`（仅注册新 IPC handler、透传 `stagedAttachments`、注入 `stageService`）
- `src/main/preload.ts`、`src/renderer/types/electron.d.ts`
- `src/main/coworkStore.ts`、`src/shared/cowork/imageAttachments.ts`
- `src/renderer/store/slices/coworkSlice.ts`
- `src/renderer/services/coworkPromptPayload.ts` + `coworkPromptPayload.test.ts`
- `src/renderer/components/cowork/CoworkPromptInput.tsx`
- `src/renderer/components/cowork/UserMessageItem.tsx`
- `src/renderer/components/artifacts/SideChatPanelContent.tsx`
- `src/renderer/services/i18n.ts`、`src/main/i18n.ts`

---

## 8. 验收标准

### 8.1 自动化测试与静态检查
- [ ] 新增及受影响模块的 Vitest 单测全部通过（`npm test`）：
  - `pathAccess.test.ts`：macOS 容器路径匹配、`stat` 成功但 `open('r')` 报 `EPERM` 时返回 `PermissionDenied`。
  - `clipboardImageReader.test.ts`：GIF/PNG/JPEG 原格式优先、`public.tiff` 走 `readImage().toPNG()`、密码管理器标记拒绝读取。
  - `coworkAttachmentStageService.test.ts`：暂存/去重/清理、BMP/TIFF 转 PNG、SVG 降级为 verbatim file、视觉 vs 纯文本模型上传模式切换、`FILE_NOT_STAGED` 重传。
  - `dshTypertClient.test.ts`：`uploadSessionImage` / `uploadSessionFile` 二进制 POST、`401` Cookie 续期重试、DSH 业务错误码透传。
  - `attachmentIntake.test.ts`：微信容器图跳过 `fs.readFile`、Finder 多文件/非图片不误触发剪贴板读图、不可读非图片 Fail-Fast。
  - `prepareMessageEdit.test.ts`：基于 `dshAttachmentRef` 恢复图片编辑与旧消息兼容回退。
- [ ] `npx tsc` 与 `npm run compile:electron` 零错误。
- [ ] 改动文件通过 `npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored <files>`。
- [ ] `npm run dsh:upgrade-check` 通过（确认未破坏 DSH 遥测禁用与运行时守卫）。

### 8.2 macOS 真机手工验收（`npm run electron:dev:dsh`）
- [ ] **主对话 + 微信复制图片**：未授予完全磁盘访问权限、分别在「工作区权限」和「完全权限」下粘贴微信图片，无系统弹窗、无 `EPERM`、输入框显示缩略图、模型正确识别图片内容、会话标题无 `输入文` 污染、工作区不产生 `.cowork-temp/attachments/manual/` 垃圾文件。
- [ ] **纯文本模型 + 微信图片**：在不支持视觉的模型下粘贴微信图片并发送，不报 `MODEL_DOES_NOT_SUPPORT_IMAGES`，Agent 能通过 DSH 托管只读路径调用工具访问图片；发送前切换为视觉模型能自动切回多模态识别。
- [ ] **侧边对话 + 微信图片**：在 SideChat 粘贴微信图片可正常识别。
- [ ] **微信复制 PDF/Excel（无 TCC 权限）**：粘贴瞬间弹出明确权限引导 Toast，不加入无效卡片，不空耗模型请求。
- [ ] **首页草稿 & 消息重编辑**：首页粘贴图片发新会话成功；发送后编辑该条含图消息可无损重发；旧版本历史消息图片展示与预览无回归。
