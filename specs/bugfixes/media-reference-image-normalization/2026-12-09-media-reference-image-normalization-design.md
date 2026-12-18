# 媒体生成与图片编辑参考图超大失败修复及自动归一化设计文档

> **文档状态**: 待评审
> **创建日期**: 2026-12-09
> **关联文档**: [2026-10-14-media-generation-experience-design.md](../../features/media-generation/2026-10-14-media-generation-experience-design.md)、[2026-11-29-dsh-native-attachment-alignment-design.md](../../features/attachment/2026-11-29-dsh-native-attachment-alignment-design.md)

---

## 1. 概述

### 1.1 问题

用户在进行图片生成、图片编辑（局部消除 / 涂画 / 批注 / 改比例 / 去背景）或携带参考图生图/生视频时，若参考图体积较大（典型如超过 8 MB 的 PNG），会出现以下异常体验：

1. **任务长时间等待后失败且报错模糊**：请求被 `/api/media/v2/tasks` 受理为 `pending`，轮询超过 3 分钟后以失败结束，界面仅提示笼统文案：`生成服务无法读取参考素材，请重新上传或更换可访问的素材链接。`
2. **对话看图与生图编辑体验割裂**：同一张 8 MB 图片，对话 LLM 可以正常看懂并准确描述细节，但紧接着调用 `lobsterai_image_generate` 提交给媒体生成服务时却失败。
3. **Agent 越权跑脚本自救，弹出困惑的权限审批窗**：Agent 拿到模糊报错后，自行检查本地文件发现原图 8 MB，试图在「仅查看 (`read-only`)」模式下运行 PowerShell 脚本读取 `AppData\Roaming\LobsterAI\image-editing\...` 私有目录并在工作区压缩出 1536px JPEG 副本，触发「确认访问工作区外的位置」弹窗；且即便用户点击允许，同轮重试仍会被客户端 `editGeneration` 参数覆盖，再次失败。

### 1.2 根因

结合 2026-12-09 线上用户日志（`main-2026-12-09.log`，客户端版本 `2026.12.3`，模型 `MiniMax-H3-Image`，会话 `1becc55c-59b2-44bf-8ca5-22c337f4401f`）与源码核查，完整事故链路与根因如下：

#### 线上事件还原

1. `10:36:07`：用户通过 `MiniMax-H3-Image` 生成小狗图（Task `1151`），落地为约 **1 MB 的 JPEG**（`generated-image-20261209-103630-1.jpg`，`base64Length=1333476`）。
2. `10:41:59`：用户对该图执行去水印，输出 `cute-puppy-no-watermark.png`——原本 1 MB 的实拍质感 JPEG 转成无损 PNG 后体积膨胀至 **~8 MB**。
3. `10:43:51`：用户在图片编辑器打开 `cute-puppy-no-watermark.png` 涂抹红项圈并提交局部消除（`ImageEditOperation.Erase`）：
   - **对话看图链路**：`src/renderer/services/coworkPromptPayload.ts` 检测到文件超过 `COWORK_IMAGE_ATTACHMENT_MODEL_MAX_BYTES`（6 MiB），自动用 Canvas 重编码为 **JPEG（~740 KB，`base64Length=987648`）**，对话模型顺利看懂选区。
   - **媒体生成链路**：`src/main/libs/imageEditing.ts` 将原图快照与裁剪图/遮罩全部以 `nativeImage.toPNG()` 落盘（`source.png`、`erase-source.png`、`erase-mask.png`）；`10:45:23` 触发 `lobsterai_image_generate`（Task `1152`，`crop=[457, 562, 1026, 1035]`），`src/main/main.ts` 的 `resolveRef` 未做任何压缩或格式转换，直接将 PNG 转为内联 `data:image/png;base64,...` 塞入 JSON 请求体发往 `POST /api/media/v2/tasks`。
4. `10:45:24 → 10:48:40`：服务端返回 HTTP 200 `pending` 后，客户端轮询 22 次、耗时 **3 分 16 秒** 后进入失败终态，返回服务端脱敏文案「生成服务无法读取参考素材，请重新上传或更换可访问的素材链接」。
5. `10:48:47`：Agent 判断原图 8 MB 过大，生成 PowerShell `System.Drawing` 压缩命令请求越权访问 `image-editing` 私有目录，触发审批弹窗 `dsh-approval-e0ddf6cc-ce03-4463-a11f-3c5ee1a625fb`。

#### 5 个叠加技术根因

1. **媒体生成链路 `resolveRef` 零压缩直传超大 Base64（主因）**
   - `src/main/main.ts`（`resolveRef`）单图校验上限硬编码为 `maxImageBytes = 20 * 1024 * 1024`（20 MB），未考虑 **Base64 编码 +33% 膨胀**（8 MB 原图 → ~10.7 MB；20 MB 原图 → ~26.7 MB），也未限制多图请求体总字节数（图编辑一次发 2 张、多图参考最多 10 张，JSON body 可达 20–50+ MB）。
   - 未按模型能力或安全传输预算对超标参考图做格式转换或缩放，直接将大文件内联进 JSON 发往服务端，极易触发网关 Body 限制、服务端转存 NOS/OSS 超时或上游生图供应商的参考图读取/大小限制。
2. **图片编辑与去水印链路存在“反向体积膨胀”**
   - `src/main/libs/imageEditing.ts` 在本地保存（`save`）、擦除裁剪图（`stage` 生成 `erase-source.png`）、局部合成落盘（`finalize`）全部硬编码 `nativeImage.toPNG()`，且向模型发请求时硬编码 `output_format: 'png'`。
   - 导致原本 1 MB 的实拍 JPEG 经过一次去水印或编辑器操作后变成 8 MB+ 无损 PNG，在下一次编辑/参考时立即放大传输失败概率。
3. **全端 6 套图片处理标准严重分裂**

   | 链路 | 源码位置 | 接纳上限 | 自动压缩 / 归一化 | 实际发往后端形态 |
   | --- | --- | --- | --- | --- |
   | DSH 对话看图（新架构） | `dsh-attachment-local`、`dsh-bundles/lobsterai-host/plugins/model-bridge.mjs` | 50 MiB / 64MP | `sharp` 落盘 `2048×2048` / ≤ 4 MiB（WebP/JPEG，85→75→60），请求再压至 ≤ 1 MiB | 归一化后的轻量图 |
   | 对话看图（旧/图编辑路径） | `src/renderer/services/coworkPromptPayload.ts`、`src/main/libs/fitImageForModel.ts` | 30 MB | 超 6 MiB 自动转 JPEG Q90 + 最多 6 轮缩放 | ≤ 6 MiB JPEG |
   | 生图首页参考图 | `src/shared/imageCreation/constants.ts`、`ImageExampleDialog.tsx` | 10 MB | 无（超限直接拒收） | 原图 |
   | 图片编辑器 | `src/shared/imageEditing/types.ts`、`src/main/libs/imageEditing.ts` | 20 MB / 20MP | 反向膨胀：全程 `.toPNG()` + `output_format: 'png'` | 原始/裁剪 PNG |
   | 固定模板去水印 | `src/main/libs/fixedImageWatermark.ts` | 32 MB | 无 | 原始 Base64（返回常为大 PNG） |
   | 媒体生图/编辑 `resolveRef` | `src/main/main.ts` | 20 MB | **无任何格式转换、压缩或总预算控制** | **原始大 PNG 内联 Base64 JSON** |

4. **失败后的隐藏死循环与 Agent 失控自救**
   - `src/main/main.ts` 在处理带 `imageEdit` 的会话轮次时执行 `if (editGeneration) params = editGeneration.params;`。当 `imageEdit` 首次提交失败后，即便用户在弹窗中放行 Agent 的 PowerShell 压图脚本，Agent 带着新生成的 1536px JPEG 再次调用 `lobsterai_image_generate`，其显式传入的 `image`/`images` 仍会被 `editGeneration.params` **静默覆盖**，重演完全相同的失败。
   - 工具错误文本未明确约束 Agent 不得通过 shell 读写 `image-editing` 私有目录或自行压图重试。
5. **可观测性盲区与本地存储膨胀**
   - `src/main/libs/sanitizeForLog.ts` 默认截断上限 `LOG_PREVIEW_MAX_CHARS = 400`，导致 `[MediaGeneration] sending generate request` 日志在 `["[data-url:image/png…` 处被截断，无法看到实际发送的 `length=` 和张数。
   - `src/main/main.ts` 在 `action === 'status'` 轮询进入 `failed` / `timeout` 终态时未打印 `status`、`error` 与 `errorMessage`。
   - `src/main/libs/mediaTaskStore.ts`（`beginIntent`）将包含数十 MB Base64 的完整 `requestBody` 直接写入 SQLite KV，放大序列化耗时与磁盘占用。

> [!IMPORTANT]
> **服务端联查待确认项**：本次日志中 Task `1152` 实际发送的是 `crop=[457, 562, 1026, 1035]` 的裁剪 PNG + mask PNG（并非完整 8 MB 原图），却在服务端耗时 3 分 16 秒后以“无法读取参考素材”失败。建议服务端同步核查 `taskId=1152`（`2026-12-09 10:45:24–10:48:40`）的原始上游错误日志，确认当前服务端网关 / NOS 转存 / MiniMax 上游对单图与总请求体的精确字节上限及超时原因。无论服务端具体瓶颈是体积阈值还是大图拉取超时，本设计的端侧归一化与协议演进均可从根源消除该类故障。

### 1.3 目标与非目标

#### 目标

- **P0（端侧独立闭环，零服务端阻塞）**：
  1. **宽进严出 + 语义感知归一化**：继续宽容接纳用户 20 MB 内原图，发送给媒体生成/编辑服务前由主进程独立模块自动完成语义感知归一化（区分 Mask、含真实 Alpha 透明图、不透明照片），在不牺牲局部编辑精度的前提下将传输体积稳定控制在安全预算内（默认单图 ≤ 4 MiB 原始字节 / ~5.33 MiB Base64、多图总预算 ≤ 12 MiB 原始字节）。
  2. **止血无谓 PNG 膨胀**：图片编辑器仅在需要透明通道时使用 PNG，不透明照片的裁剪中间图、模型输出格式与本地合成结果默认使用高质量 JPEG，消除 1 MB → 8 MB 膨胀循环。
  3. **消除 Agent 越权补救与静默覆盖陷阱**：工具失败时返回明确约束，阻止 Agent 跑 shell 访问 `image-editing` 私有目录；修复同轮 `imageEdit` 覆盖边界。
  4. **补齐端侧排障日志**：无截断记录每张参考图的原始/归一化字节数与维度，轮询失败终态显式落日志。
  5. **零新增生产依赖 & 零 DSH 运行时补丁**：完全基于 Electron 原生 `nativeImage` 与纯 TypeScript 实现，通过依赖注入保证 Vitest 纯 Node 单测覆盖。
- **P1（端云协同演进）**：
  1. 参考图改走服务端二进制上传 / 预签名对象存储 URL，彻底消除 JSON Inline Base64 的 +33% 膨胀与 `mediaTaskStore` SQLite 大对象落盘。
  2. 服务端通过 `/api/media/*/models` 的 `parameterSpec` 下发各模型参考图硬约束，并在受理阶段同步预检与细分错误码。
  3. 生图首页（`ImageExampleDialog`）接入统一归一化，放宽硬拒阈值。

#### 非目标

- P0 不修改 `vendor/dsh-runtime/` 或新增 `scripts/dsh-patches/`；不引入 `sharp` 等新原生依赖到 Electron 主进程 `package.json`。
- P0 不改变用户磁盘上的原始图片文件，也不改变图片编辑器 `compose()` / `finalize()` 使用原始高清像素做局部融合的保真策略。
- P0 不改造视频/音频二进制文件的转码压缩（视频/音频维持现有 50 MB 校验与链接提示策略）。

---

## 2. 行业参考与架构取舍

对比 **Claude Desktop / Claude Code（Anthropic）**、**OpenAI Codex（CLI / Desktop）** 以及本仓库内嵌 **DSH `dsh-attachment-local`** 的做法：

| 维度 | Claude Desktop / Claude Code | OpenAI Codex (CLI / Desktop) | DSH `dsh-attachment-local` | LobsterAI 媒体参考图（本方案） |
| --- | --- | --- | --- | --- |
| **核心策略** | 客户端宽松接纳，发送前透明降载（像素上限 1568px/2000px + PNG→JPEG + 质量阶梯），按 Base64 膨胀后 ≤ 5 MB（原文件 ≤ 3.75 MB）控流 | 本地运行时入模前统一 `ResizeToFit`（2048px 边界）与预检拦截，避免打爆 HTTP 413 或拖垮线程 | 50 MiB 准入 → `sharp` 落盘 `2048×2048` / ≤ 4 MiB（有 alpha 用 WebP，无 alpha 用 JPEG，85/75/60 阶梯） | **宽进严出 + 语义感知归一化**：按 Mask / 透明图 / 不透明照片分流；不透明照片优先保分辨率转高质量 JPEG，兜底再渐进缩放 |
| **原图保护** | 原图不动，仅派生请求副本 | 原图留磁盘，模型收降采样视图 | 原图去重存储，按路由派生缓存 | 磁盘原图与 `image-editing` 原始快照永不改写，`compose()` 始终融合到无损原图 |
| **大媒体传输** | Vision 以小图内联为主 | 推荐大媒体走 Files API / URL | 本地同机硬链接 | P0 先将内联单图压入 ≤ 4 MiB；P1 升级为二进制上传 / 预签名 URL |

**关键差异取舍（Vision LLM vs. Image Generation / Editing）**：
- 对话看图模型只需要语义理解，可以统一压到 1568px / 1 MB；
- 生图/图编辑模型对**画质细节、透明通道（Alpha）与 Mask 像素对齐**有硬要求：
  1. **不透明实拍参考图**（如 8 MB 的 2048×2048 PNG）：优先**保持原分辨率**，仅从 PNG 转为高质量 JPEG（`Q92 → Q85 → Q78`），体积直接从 8 MB 降至 ~1–1.5 MB（缩减 5–8 倍）且肉眼几乎无损；仅在质量阶梯仍超限时才渐进缩放尺寸。
  2. **二值/灰度 Mask**（`erase-mask.png`）：**禁止转有损 JPEG**（避免边缘振铃伪影污染选区），保持无损 PNG。
  3. **含有效透明通道（Alpha）的 PNG**（如抠图产出、透明 Logo）：**禁止涂白强转 JPEG**，保持 PNG 并在超限时按比例缩放到预算内。

---

## 3. 用户场景

### 场景 1：超过 8 MB 的不透明 PNG 原图用于图片编辑或 `@图1` 图生图
- **Given** 用户有一张 8 MB–20 MB 的不透明 PNG 图片（例如经去水印或高分导出得到的 2048×2048 / 4096×4096 PNG），已选择支持编辑/参考图的模型（如 `MiniMax-H3-Image`、`doubao-seedream-*`、`wan2.7-image`）。
- **When** 用户在图片编辑器点击「局部消除 / 涂画 / 局部修改 / 改比例」，或在对话中通过 `@图1` 发起图生图。
- **Then** 主进程在发送请求前自动将该不透明 PNG 归一化为 ≤ 4 MiB 的高质量 JPEG（优先保持原分辨率）；磁盘原图和编辑器历史快照保持不变；服务端稳定受理并生成结果，不报“无法读取参考素材”，也不触发 Agent 写脚本压图。

### 场景 2：带有效 Alpha 透明通道的 PNG 作为参考图
- **Given** 用户上传一张 10 MB 的带透明背景 PNG（例如主体抠图结果或透明贴纸），其中存在 `alpha < 255` 的像素。
- **When** 用户发起图生图或图片编辑。
- **Then** 归一化器检测到真实透明像素，不会将其强转成白底/黑底 JPEG，而是保持 PNG 格式并在必要时按面积渐进缩放至 ≤ 4 MiB，完整保留透明通道。

### 场景 3：图片编辑「局部消除 (`erase`)」同时发送裁剪原图与黑白 Mask
- **Given** 用户在 8 MB 照片上涂抹局部区域提交「消除」。
- **When** `imageEditing.stage()` 生成局部特写，随后 `lobsterai_image_generate` 提交请求。
- **Then** 裁剪原图若无透明像素则直接以高质量 JPEG（`erase-source.jpg`）保存并传输；黑白 Mask 保持无损 PNG（`erase-mask.png`），不经 JPEG 有损压缩；生成完成后 `imageEditing.finalize()` 仍将补丁融合回磁盘上未压缩的原图，未涂抹区域像素保持原样，且合成产物对不透明照片输出为高质量 JPEG（不再重新膨胀成 8 MB PNG）。

### 场景 4：单次请求携带多张高清参考图（如 4 张 5 MB 图片或视频首尾帧）
- **Given** 用户在一次生图或生视频请求中同时附加 4 张 5 MB 图片（合计 20 MB，原始 Base64 达 26.7 MB）。
- **When** 客户端解析 `params.images`、`firstFrame`、`lastFrame`、`referenceImages` 及 `params.media` 中的图片引用。
- **Then** 归一化器按单请求总图片预算（默认 12 MiB 原始字节）自动均摊单图目标（每张 ≤ 3 MiB），将 4 张图透明压入总预算后发送，避免单图未超限但整包撞上服务端 Body 限制。

### 场景 5：超大不可解码格式、损坏文件或压后仍超限的极端图片
- **Given** 用户提交超过 20 MB 接纳上限的文件、损坏图片，或 Electron `nativeImage` 无法解码且已超过目标字节的特殊格式（如 12 MB 动态 GIF/WebP）。
- **When** `lobsterai_image_generate` / `lobsterai_video_generate` 准备请求。
- **Then** 端侧在毫秒级 Fail-Fast，直接返回清晰的 `mediaTaskInputTooLarge`（不发出必然失败的 HTTP 请求、不空等 3 分钟、不扣分），并明确告知 Agent 不得使用 shell 脚本篡改私有目录绕路。

### 场景 6：媒体生成因参考素材或上游异常失败
- **Given** 某次图片编辑任务（例如因远端链接失效或服务端上游故障）返回失败。
- **When** `lobsterai_image_generate` 收到终态失败结果。
- **Then** 主进程日志记录完整 `taskId`、`status`、`error`、`errorMessage` 与耗时；返回给 LLM 的错误说明禁止 Agent 越权访问 `image-editing` 私有目录或跑脚本压图；用户可直接通过编辑器「重试」按钮或更换原图继续，不出现静默参数覆盖死循环。

### 场景 7：固定模板去水印未命中回退到付费编辑模型
- **Given** 用户对一张 12 MB PNG 发起去水印，固定模板接口返回 `WATERMARK_TEMPLATE_MISMATCH` 后内部转入 `ImageProcessingOperation.EraseWatermark`（`data:image/png;base64,...`）。
- **When** 二次调用 `executeMediaGeneration` 进入 `resolveRef`。
- **Then** 归一化器同样识别并压缩 `data:image/...` 内联数据，不会因为输入已是 Data URL 而跳过归一化导致再次超限。

---

## 4. 功能需求

### FR-1：媒体参考图语义感知自动归一化
- 所有通过 `lobsterai_image_generate` 与 `lobsterai_video_generate` 发往服务端的**本地图片路径**及**内联 `data:image/...` 字符串**（包括 `params.images`、`firstFrame`、`lastFrame`、`referenceImages`、`params.media[*].url` 及嵌套 `image_url.url`），均须经过统一归一化器 `normalizeMediaReferenceImage`。
- 已有 `http://` / `https://` / `oss://` 远端链接保持透传，不在端侧拉取改写。
- 严格区分 3 类角色：
  - `mask`：保持无损 PNG，绝不转 JPEG；
  - `preserve_alpha`（或自动探测到 `alpha < 255` 的图片）：保持 PNG，按需缩放，绝不丢透明通道；
  - `opaque`（不透明图）：≤ 目标字节且尺寸/格式合法时**逐字节直通**；超限时先走高质量 JPEG 质量阶梯，仍超限再渐进缩放。

### FR-2：单图预算、多图总预算与模型规格约束对齐
- 默认预算常量（均可被服务端 `modelCapability.parameterSpec` 下发的更严格上限收紧）：
  - **接纳硬上限（Admission Cap）**：`20 * 1024 * 1024`（20 MiB，保持与 `IMAGE_EDIT_MAX_BYTES` 一致；视频/音频保持 50 MiB）。
  - **单图编码目标（Single Image Target）**：`4 * 1024 * 1024`（4 MiB 原始字节，对应 Base64 ≈ 5.33 MiB，为常见 8 MB / 10 MB 网关及上游留足安全裕度）。
  - **单请求图片总预算（Total Request Image Target）**：`12 * 1024 * 1024`（12 MiB 原始字节，对应 Base64 ≈ 16 MiB）；当单次请求包含 `N` 张本地/内联图片时，单图有效目标取 `min(singleTarget, floor(totalBudget / N))`（同时对已较小的图片不浪费多余预算，先扣除小图实际字节再分配给超限大图）。
  - **分辨率上下限**：最小边沿用现有模型规则（`wan` 系列 ≥ 240px，其余 ≥ 2px），缩放时保证短边不跌破最小边；默认最大长边 `4096px`。
- 当服务端 `modelCapability.parameterSpec` 未来新增 `inputImageConstraints`（如 `maxFileBytes`、`maxBase64Bytes`、`maxDimension`、`minDimension`）时，归一化器自动取端侧默认与服务端声明中的较严值。

### FR-3：图片编辑与中间产物格式治理
- `ImageEditingService.stage()` 裁剪局部消除源图（`eraseCrop.sourcePath`）时，若源图不含透明像素，写为高质量 JPEG（`Q95`，`.jpg`），仅透明源图写 `.png`；`erase-mask.png` 始终为 `.png`。
- `ImageEditingService.generation()` 构造模型参数时：
  - `RemoveBackground` 或源图含透明像素：`output_format: 'png'`；
  - 其余编辑操作且源图不透明：`output_format: 'jpeg'`（或在模型不支持指定时省略）。
- `ImageEditingService.finalize()` 本地合成与 `save()` 本地保存：
  - `RemoveBackground`（抠图产出必带透明背景）以及透明源图：保存为 `.png`；
  - 不透明照片的 `Erase` / `Markup` / `Resize`：保存为高质量 JPEG（`Q95`，`.jpg`），避免将 1 MB JPEG 编辑后重新膨胀为 8 MB PNG。

### FR-4：错误引导收敛与 `editGeneration` 覆盖边界修复
- 当媒体工具因为参考图超限或服务端返回参考素材不可读而失败时，返回给 LLM 的工具错误内容末尾附带系统级收敛提示：明确告知客户端已自动处理参考图，**禁止通过 shell/Python/PowerShell 读取或改写 `image-editing` 私有目录或手动压图重试**，要求直接向用户说明失败原因并建议在界面重试或更换原图。
- 在 `src/main/main.ts` 中收紧 `editGeneration` 绑定策略：
  - 当会话存在当前轮次的 `imageEdit` 且工具参数未传入无关的外部图片路径时，保持现有自动挂载 `editGeneration.params` 行为；
  - 避免在同轮已因 `imageEdit` 失败后，静默把 Agent 另行传入的其他路径覆盖回旧 `editGeneration.params`；若确实仍指向同一失败编辑会话，明确返回提示由用户点击编辑器「重试」发起新请求。

### FR-5：可观测性与诊断日志增强
- 发送 `/api/media/v2/tasks` 或旧版 `/api/media/*/generate` 请求前，在独立日志行或紧凑摘要字段中记录每张参考图的：`index`、`role`、`sourceKind`（`file` / `data_url` / `remote_url`）、`originalMime`、`finalMime`、`originalBytes`、`finalBytes`、`originalSize`、`finalSize`、`action`（`passthrough` / `reencoded` / `resized`），确保不会被 `serializeForLog` 的 400 字符截断隐藏。
- `action === 'status'` 轮询（及后台 `pollPendingMediaTasks`）在任务进入非 `succeeded` 终态（`failed` / `timeout` / `cancelled`）时，明确输出 `console.warn` 日志，包含 `taskId`、`model`、`status`、`error`、`errorMessage`、`elapsedMs`。

### FR-6：P1 端云协同演进（服务端配合项）
- **二进制资产上传 / 预签名 URL**：超过 1 MiB 的参考图先通过服务端二进制上传接口（`POST /api/media/v2/assets/upload` 或 NOS/OSS 预签名直传）换取短时效 `assetId` / URL，`/api/media/v2/tasks` 与 `mediaTaskStore` 仅存轻量引用。
- **模型契约透传 + 服务端同步预检**：模型列表下发 `inputImageConstraints`；任务创建接口同步校验参考图字节与解码合法性，毫秒级返回细分错误码（`REFERENCE_TOO_LARGE` / `REFERENCE_DECODE_FAILED` / `REFERENCE_URL_UNREACHABLE` / `UPSTREAM_FETCH_TIMEOUT`）。
- **去水印输出格式保真**：服务端 `/api/media/images/watermark/erase` 对不透明 JPEG 输入优先输出高质量 JPEG 而非无条件大 PNG。
- **生图首页体验统一**：`ImageExampleDialog.tsx` 接入与主对话一致的 20 MB 接纳上限 + 归一化策略，避免在 10 MB 处硬性拒收。

---

## 5. 实现方案

### 5.1 整体处理流程

```mermaid
flowchart TD
    A["媒体生成请求 (images / firstFrame / lastFrame / referenceImages / media)"] --> B{"引用类型"}
    B -- "http(s):// 或 oss://" --> Z1["原样透传 (remote_url)"]
    B -- "非图片 (video / audio)" --> Z2["保持原 50 MiB 校验与直传"]
    B -- "本地图片或 data:image/..." --> C["读取字节 + 校验 ≤ 20 MiB 接纳上限 + 嗅探 MIME/尺寸"]
    C --> D["按单图上限(4 MiB)与总预算(12 MiB)分配本图 targetBytes"]
    D --> E{"语义角色判断"}
    E -- "Mask 遮罩图" --> F1["保持 PNG; 仅超限时缩放重编码 PNG"]
    E -- "检测到有效 Alpha (alpha < 255)" --> F2["≤ targetBytes 直通; 超限时保 PNG 渐进缩放"]
    E -- "不透明图" --> F3{"≤ targetBytes 且尺寸/格式合规?"}
    F3 -- "是" --> G1["逐字节直通 (passthrough)"]
    F3 -- "否" --> G2["Step 1: 长边限 4096px + JPEG 质量阶梯 92→85→78"]
    G2 -- "仍超限" --> G3["Step 2: 按面积开方渐进缩放 (最多 5 轮, 短边≥模型最小边)"]
    G2 -- "命中预算" --> H["产出 data:image/jpeg;base64,..."]
    G3 -- "命中预算" --> H
    G3 -- "仍超限 / 无法解码" --> ERR["Fail-Fast 抛出 mediaTaskInputTooLarge"]
    F1 --> H2["产出 data:image/png;base64,..."]
    F2 --> H2
    G1 --> H3["产出原始 dataUrl"]
```

### 5.2 从 `src/main/main.ts` 提取模块方案

按仓库大文件治理规则，不继续向 `src/main/main.ts` 堆砌媒体参考图解析与图像编解码逻辑，而是将其职责提取到独立模块：

| 模块 | 职责与边界 | 移动/新增的主要类型与函数 | 必须保持不变的行为 |
| --- | --- | --- | --- |
| `src/shared/media/constants.ts`（扩展） | 跨模块共享的媒体参考图常量与枚举（`as const` 对象 + 派生类型） | `MediaReferenceRole`（`Auto` / `Mask` / `PreserveAlpha`）、`MediaReferenceNormalizationAction`（`Passthrough` / `Reencoded` / `Resized`）、`MEDIA_REFERENCE_ADMISSION_MAX_BYTES`（20 MiB）、`MEDIA_REFERENCE_TARGET_MAX_BYTES`（4 MiB）、`MEDIA_REFERENCE_TOTAL_TARGET_MAX_BYTES`（12 MiB）、`MEDIA_REFERENCE_MAX_DIMENSION`（4096） | 不改动现有 `MediaTaskStatus`、`MediaTaskPhase`、`ImageProcessingOperation` 等常量值 |
| `src/main/libs/mediaReferenceNormalizer.ts`（新增，纯模块） | 单图与多图参考图预算分配、Alpha 检测、质量阶梯与渐进缩放、最小边校验 | `MediaReferenceImageCodec`（可注入接口，生产环境接 Electron `nativeImage`，单测用轻量 fake）、`MediaReferenceInputConstraints`、`parseModelImageConstraints()`、`hasTransparentPixels()`、`allocateReferenceImageBudgets()`、`normalizeMediaReferenceImage()`、`normalizeMediaReferenceBatch()` | 1. 远端 `http(s)://`、`oss://` 原样透传<br>2. `wan` 最低 240px、其余最低 2px 校验语义不变<br>3. `seedance` 本地视频拒绝规则不变<br>4. 不修改磁盘原文件 |
| `src/main/libs/mediaReferenceResolver.ts`（新增） | 从 `main.ts` 提取 `resolveRef`、`resolveStringParam`、`resolveStringArrayParam`、`resolveMediaItem` 及 `resolvedLocalFileBySource` 收集与 `referenceStats` 汇总 | `resolveMediaGenerationParamsReferences()`、`ResolvedMediaReferenceSummary` | 1. 完整支持 `file://`、`local-file://`、相对 `sessionCwd` 路径、无扩展名 DSH 托管路径<br>2. `resolvedLocalFileBySource` 仍准确回传给视频确认预览<br>3. `EraseWatermark` 传入的 `data:image/` 同样接受大小、最小边校验与归一化 |
| `src/main/main.ts`（精简接入） | 删除内联 `validateImage`/`resolveRef` 块，改为调用 `resolveMediaGenerationParamsReferences()`；补齐终态日志与错误引导 | 注入 Electron `nativeImage` 编解码适配器和 `imageEdit` Mask 路径集合 | 不改变 IPC 通道签名、计费确认时机、任务恢复与账号隔离逻辑 |

### 5.3 归一化核心算法细节

#### 1. 常量与类型定义（遵循 `as const` 规范）

```ts
export const MediaReferenceRole = {
  Auto: 'auto',
  Mask: 'mask',
  PreserveAlpha: 'preserve_alpha',
} as const;
export type MediaReferenceRole = typeof MediaReferenceRole[keyof typeof MediaReferenceRole];

export const MediaReferenceNormalizationAction = {
  Passthrough: 'passthrough',
  Reencoded: 'reencoded',
  Resized: 'resized',
} as const;
export type MediaReferenceNormalizationAction =
  typeof MediaReferenceNormalizationAction[keyof typeof MediaReferenceNormalizationAction];
```

#### 2. 多图预算分配策略（`allocateReferenceImageBudgets`）

假设某次请求共有 `N` 张需要本地/内联传输的图片，原始大小分别为 `s_1 .. s_N`，单图上限为 `T_single`（默认 4 MiB），总预算为 `T_total`（默认 12 MiB）：
1. 固定开销优先保留：Mask 图和已小于均摊阈值 `floor(T_total / N)` 的小图优先按其实际体积（不超过 `T_single`）扣减剩余预算；
2. 剩余预算均分给需要压缩的大图，单图预算不超过 `T_single`，且不低于保底最小值 `512 KiB`（极端多图如 10 张时仍保证基本清晰度，若总下限仍超 `T_total` 则按 `floor(T_total / N)` 分配）。
3. 这样当 `erase` 传入 `[erase-source (8 MB), erase-mask (80 KB)]` 时，`erase-mask` 只占 80 KB，`erase-source` 完整享有 **4 MiB** 单图预算，不会被无谓腰斩。

#### 3. 单图归一化策略（`normalizeMediaReferenceImage`）

```ts
// 伪代码骨架（所有编解码通过注入的 MediaReferenceImageCodec 执行，不直接 import electron）
1. 校验 bytes.length <= admissionMaxBytes (20 MiB)，超限立即抛 mediaTaskInputTooLarge。
2. 校验格式与尺寸：优先用 readImageDimensions(bytes) / imageEditingHeader(bytes) 读头；
   若 width < minDimension || height < minDimension，抛 mediaTaskImageTooSmall。
3. 判断是否需要转码/缩放：
   - 若 role === 'mask'：
     - 若 bytes.length <= targetBytes && longEdge <= maxDimension && mime === 'image/png' -> passthrough；
     - 否则缩放后 toPNG()，直至 <= targetBytes 或耗尽轮次。
   - 尝试通过 codec.decode(bytes) 解码：
     - 若解码失败（如 Electron nativeImage 不支持某些 WebP/GIF）：
       - 若 bytes.length <= targetBytes && longEdge <= maxDimension -> passthrough；
       - 否则抛 mediaTaskInputTooLarge（Fail-Fast，避免盲发超大不可压缩文件）。
   - 检测透明通道：
     - transparent = role === 'preserve_alpha' || (mime !== 'image/jpeg' && hasTransparentPixels(image.toBitmap()))。
   - 直通判定：
     - 若 bytes.length <= targetBytes && longEdge <= maxDimension && PASSTHROUGH_MIMES.has(mime) -> passthrough。
   - 透明图压缩分支（transparent === true）：
     - 保持 PNG，从 min(1, maxDimension / longEdge) 开始，最多 5 轮按面积缩放并 toPNG()，
       保证短边 >= minDimension，命中 <= targetBytes 即返回。
   - 不透明图压缩分支（transparent === false）：
     - Step 1（优先保分辨率）：若 longEdge > maxDimension 先缩至 maxDimension；
       依次尝试 JPEG 质量阶梯 [92, 85, 78]，首个 <= targetBytes 即返回（action = longEdge变小 ? 'resized' : 'reencoded'）。
     - Step 2（渐进缩放）：最多 5 轮，每轮按 scale = min(0.88, sqrt(targetBytes / lastBytes) * 0.92) 缩小，
       保证缩放后短边 >= minDimension，尝试 JPEG Q85 / Q78，命中 <= targetBytes 即返回（action = 'resized'）。
   - 若尝试耗尽仍 > targetBytes：抛出 mediaTaskInputTooLarge。
```

**为什么采用 `Q92 → Q85 → Q78` 而不是直接像 `fitImageForModel.ts` 一样固定 Q90 缩放？**
- 对 2048×2048 的 8 MB 实拍 PNG，`toJPEG(92)` 通常仅 1.0–1.8 MB，一步命中 `<= 4 MiB` 且**零分辨率损失**；
- 仅对纹理极其复杂的高分大图（如 4096×4096 密密麻麻的树叶/文字图）才通过 Q85/Q78 甚至渐进缩放平滑降载，最大化保留生图/编辑参考质量。

#### 4. `imageEditing.ts` 停止无谓 PNG 膨胀

1. 提取轻量辅助函数 `hasTransparentAlpha(image: NativeImage): boolean`（复用 BGRA bitmap 扫描第 4 字节 `!== 255`，与 `localImageThumbnails.ts` 一致）。
2. `stage()`（[imageEditing.ts:197-204](file:///Users/wangning/Dev/lobsterai/src/main/libs/imageEditing.ts#L197-L204)）：
   - 对 `eraseCrop.sourcePath`：检测 `sourceInfo` 是否含透明像素（JPEG 直接视为不透明，避免多余 `toBitmap()` 扫描）；不透明时写入 `${id}-erase-source.jpg`（`cropped.toJPEG(95)`），透明时维持 `${id}-erase-source.png`（`cropped.toPNG()`）。
   - `eraseCrop.maskPath` 保持 `${id}-erase-mask.png`。
3. `generation()`（[imageEditing.ts:286-292](file:///Users/wangning/Dev/lobsterai/src/main/libs/imageEditing.ts#L286-L292)）：
   - `needsAlpha = request.operation === ImageEditOperation.RemoveBackground || sourceHasAlpha`；
   - `output_format: needsAlpha ? 'png' : 'jpeg'`（若源图无透明通道且操作非抠图，避免上游模型默认返回 8 MB PNG）。
4. `finalize()`（[imageEditing.ts:328-337](file:///Users/wangning/Dev/lobsterai/src/main/libs/imageEditing.ts#L328-L337)）与 `save()`（[imageEditing.ts:165-167](file:///Users/wangning/Dev/lobsterai/src/main/libs/imageEditing.ts#L165-L167)）：
   - `RemoveBackground` 必输出 `.png`（`mimeType: 'image/png'`）；
   - `Erase` / `Markup` / `Resize` 若最终输出不含透明像素（`!hasTransparentAlpha(image)`），落盘为高质量 JPEG（`Q95`，`.jpg`，`mimeType: 'image/jpeg'`）；含透明像素时保持 `.png`。
   - **向后兼容**：历史 `image-editing` 版本记录中已保存的 `.png` 文件照常可读可预览，不影响版本树与快照回放。

#### 5. 阻断 Agent 越权压图与消除 `editGeneration` 静默覆盖

1. **工具错误文本收敛**：
   - 在 `src/main/libs/dsh/dshMediaGenerationTool.ts`（或 `main.ts` 返回 `isError: true` / 终态 `failed` 文本构建处）：当返回 `mediaTaskInputTooLarge` 或服务端错误提示参考素材无法读取/失败时，在传给模型的 `content` 文本中补充一行面向 Agent 的执行约束（不写入前端展示的 `details.errorMessage`，保持 UI 卡片干净）：
     - `Do not run shell commands or scripts to read, copy, or recompress files under LobsterAI's private image-editing directory. Report the error clearly to the user and let them retry from the UI or supply another source image.`
2. **`editGeneration` 覆盖守卫**：
   - 检查 `src/main/main.ts` 第 7828–7839 行：仅当 `args` 未显式指定不同于当前 `imageEdit.source` 的外部新路径时，才自动套用 `editGeneration.params`；若本轮同一 `imageEdit.id` 已提交并失败过，记录到会话内存集合 `failedImageEditIds`，防止 Agent 绕过编辑器界面在同轮死循环重复覆盖同一失败请求，改为提示用户通过编辑器「重试」或调整原图。

#### 6. 可观测性增强

1. 发送前打印结构化摘要（不依赖 400 字符截断的 `params`）：
   ```ts
   console.log('[MediaGeneration] normalized reference summary:', JSON.stringify(referenceSummary));
   ```
   单条输出长度约 150–250 字符，完整保留 `originalBytes`、`finalBytes`、`mime`、`dimensions`、`action`，不含任何 base64 数据或敏感凭据。
2. 状态轮询终态失败日志（[main.ts:7584-7608](file:///Users/wangning/Dev/lobsterai/src/main/main.ts#L7584-L7608) 及后台 `pollPendingMediaTasks`）：
   ```ts
   if (TERMINAL_MEDIA_TASK_STATUSES.has(status) && status !== MediaTaskStatus.Succeeded) {
     console.warn('[MediaGeneration] media task ended without success:', serializeForLog({
       taskId, mediaType: statusMediaType, model: outputModel, status,
       error: task.error, errorMessage: task.errorMessage,
       elapsedMs: statusTracker ? Date.now() - statusTracker.startedAt : undefined,
     }));
   }
   ```

#### 7. P1 端云协同接口约定（供服务端评审排期）

1. **短时效媒体资产上传接口**：
   - `POST /api/media/v2/assets/upload`（`Content-Type: application/octet-stream` 或 `multipart/form-data`，带 `X-Media-Mime`、`X-Media-Role`），返回 `{ assetId, url, expiresAt, bytes, sha256 }`。
   - 客户端在 `resolveMediaGenerationParamsReferences()` 中：当协商检测到服务端支持 `v2` 资产上传且单图 > 1 MiB 时，先流式上传换取 `assetId`/`url` 再提交 `/api/media/v2/tasks`；`mediaTaskStore` 只持久化轻量引用，彻底消除 SQLite 大 JSON 写入和 +33% Base64 开销。
2. **模型列表下发参考图约束**：
   - `/api/media/images/models` 与 `/api/media/videos/models` 的 `parameterSpec` 新增可选对象：
     ```json
     "inputImageConstraints": {
       "maxFileBytes": 8388608,
       "maxBase64Bytes": 10485760,
       "maxTotalBytes": 20971520,
       "maxDimension": 4096,
       "minDimension": 240,
       "formats": ["image/jpeg", "image/png", "image/webp"]
     }
     ```
3. **服务端受理阶段同步预检 + 细分错误码**：
   - 受理 `/api/media/v2/tasks` 时同步验证图片体积与文件头，毫秒级拒收而非排队 3 分钟后失败；
   - 区分返回 `REFERENCE_TOO_LARGE`、`REFERENCE_DECODE_FAILED`、`REFERENCE_URL_UNREACHABLE`、`UPSTREAM_FETCH_TIMEOUT` 及对应的可操作中文/英文文案。
4. **生图首页对齐**：
   - `ImageExampleDialog.tsx` 放宽本地选择上限至 20 MB（`MEDIA_REFERENCE_ADMISSION_MAX_BYTES`），交由主进程归一化器统一处理，并同步更新 `src/shared/imageCreation/copy.ts` 中英文提示文案。

---

## 6. 边界情况

| 场景 | 处理方式 |
| --- | --- |
| 不透明小图（≤ 4 MiB，尺寸与格式合规） | 逐字节直通（`passthrough`），零重编码耗时、零画质损失 |
| 8 MB–20 MB 不透明 PNG 照片 | 保持原分辨率优先转 JPEG `Q92 → Q85 → Q78`；通常 Q92 即可降至 ~1–2 MB；仍超限才渐进缩放 |
| 含真实透明通道的 8 MB PNG（如抠图结果） | 通过 bitmap alpha 扫描识别透明像素，不转 JPEG，保持 PNG 并按面积渐进缩放至 ≤ 4 MiB |
| 图片编辑 `erase-mask.png` | 显式标记 `role = 'mask'`，严禁转有损 JPEG；维持无损 PNG 保证选区边缘精确 |
| `wan` 系列模型要求最小边 ≥ 240px | 渐进缩放前钳制目标尺寸，确保缩放后 `min(width, height) >= 240`；若原图本身 < 240px 直接抛 `mediaTaskImageTooSmall` |
| 超宽/超高全景长图（如 12000×800） | 按 `maxDimension = 4096` 等比缩放，短边 ≥ `minDimension`；若长宽比极端导致缩后短边跌破 `minDimension`，直接 Fail-Fast 提示更换图片 |
| Electron `nativeImage` 无法解码的格式（如部分 WebP / 动态 GIF） | ≤ 目标字节且 `readImageDimensions` 校验合法时直接透传；> 目标字节时明确 Fail-Fast 抛 `mediaTaskInputTooLarge`，避免盲传大包 |
| 内联 `data:image/...;base64,...`（如 `hydrateStagedMediaReferences` 或去水印回退 `EraseWatermark`） | 与本地路径走同一套解码、最小边校验与归一化流程，不因已是 Data URL 而跳过 |
| 远端 `https://` 或 `oss://` 参考图 | 保持透传，不在端侧重复下载压缩 |
| 单次请求多张图（2–10 张） | 先为小图与 Mask 预留实际大小，将剩余 12 MiB 总预算分配给超限大图，避免多图叠加击穿服务端总请求体上限 |
| 文件超过 20 MB 接纳上限或已损坏 | 在读入/解码前即刻拦截，抛出 `mediaTaskInputTooLarge` 或 `mediaImageProcessingSource`，不发起网络请求 |
| 历史会话已保存的 `.png` 编辑版本 | `imageEditing.read()` / `readSnapshot()` / `history()` 均按实际文件头 `inspectHeader` 读取，100% 向后兼容 |
| 视频生成携带图片作为 `firstFrame` / `lastFrame` / `referenceImages` / `media[*].image_url` | 同样经过 `mediaReferenceNormalizer`，视频/音频文件本身保持原 50 MiB 校验不受影响 |

---

## 7. 涉及文件

### P0（端侧独立闭环）

| 文件 | 变更类型 | 职责 |
| --- | --- | --- |
| `src/shared/media/constants.ts` | 修改 | 新增 `MediaReferenceRole`、`MediaReferenceNormalizationAction` 与默认归一化预算常量 |
| `src/main/libs/mediaReferenceNormalizer.ts` | 新增 | 语义感知参考图归一化纯逻辑（Alpha 检测、质量阶梯、渐进缩放、多图预算、模型 `parameterSpec` 解析） |
| `src/main/libs/mediaReferenceNormalizer.test.ts` | 新增 | 覆盖直通、8 MB PNG→JPEG、透明图保 PNG、Mask 禁转 JPEG、多图总预算、`wan` 240px 钳制、不可解码格式、极端超限 Fail-Fast |
| `src/main/libs/mediaReferenceResolver.ts` | 新增 | 从 `main.ts` 提取 `resolveRef` 递归解析、本地/Data URL 归一化接入与日志摘要汇总 |
| `src/main/libs/mediaReferenceResolver.test.ts` | 新增 | 覆盖 `images` / `firstFrame` / `lastFrame` / `referenceImages` / `media` 嵌套路径、远端 URL 透传、`EraseWatermark` Data URL 归一化、`seedance` 视频限制 |
| `src/main/libs/imageEditing.ts` | 修改 | 不透明源图裁剪/合成/本地保存输出高质量 JPEG（Q95），仅透明图与 `RemoveBackground` 输出 PNG；`generation()` 按需设置 `output_format` |
| `src/main/libs/imageEditing.test.ts` | 修改 | 补充不透明图编辑输出 JPEG、透明图与去背景保留 PNG、`erase-mask` 始终 PNG 的回归单测 |
| `src/main/main.ts` | 修改 | 接入 `resolveMediaGenerationParamsReferences()`；删除重复 `validateImage`/`resolveRef` 内联代码；补齐参考图归一化摘要日志与终态失败日志；收紧同轮失败 `imageEdit` 覆盖边界与错误防越权引导 |

### P1（端云协同后续迭代）

| 文件 / 系统 | 变更类型 | 职责 |
| --- | --- | --- |
| `lobsterai-server`（服务端工程） | 协同改动 | 新增短时效参考图二进制上传接口；`/api/media/*/models` 下发 `inputImageConstraints`；同步预检与细分错误码；去水印按输入格式输出 |
| `src/main/libs/mediaReferenceResolver.ts`、`src/main/libs/mediaTaskStore.ts` | 后续增强 | 接入服务端资产上传，切换为传 `assetId`/URL，避免大 Base64 落盘 SQLite KV |
| `src/shared/imageCreation/constants.ts`、`src/shared/imageCreation/copy.ts`、`src/renderer/components/imageCreation/ImageExampleDialog.tsx` | 后续增强 | 生图首页放宽至 20 MB 并复用统一归一化，同步更新中英文文案 |

---

## 8. 验收标准与验证计划

### 自动化验证（P0 交付必须全部通过）

1. **单元测试**：
   - `npm test -- mediaReferenceNormalizer mediaReferenceResolver imageEditing mediaGenerationReferences` 全部通过；
   - 重点断言：
     - 8 MB 不透明 PNG 归一化后变为 JPEG 且 ≤ 4 MiB，原分辨率保持不变；
     - 含 `alpha < 255` 的大 PNG 保持 `image/png` 且缩后 ≤ 4 MiB；
     - `role = 'mask'` 的 PNG 始终输出 `image/png`，绝不调用 `toJPEG`；
     - 4 张 5 MB 不透明图合计压入 ≤ 12 MiB 总预算；
     - `wan` 模型缩放后短边 ≥ 240px；
     - > 20 MB 文件或无法压缩至目标的图片抛出 `mediaTaskInputTooLarge`。
2. **类型检查与静态检查**：
   - `npm run compile:electron` 零错误；
   - `npx tsc` 零错误；
   - 对全部修改文件执行 `npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored <files>` 零错误零警告。

### 实机端到端回归（`npm run electron:dev`）

1. **原日志场景复现验证**：
   - 使用 `MiniMax-H3-Image` 生成 1:1 幼犬图片 → 执行去水印 → 打开图片编辑器使用「消除」涂抹局部区域并提交；
   - 验收：任务在正常耗时内成功完成，局部融合自然、背景无损，不报错“生成服务无法读取参考素材”，不弹出 PowerShell 越权审批窗；查看 `main.log` 可见归一化摘要日志（原字节 → 归一化字节、格式与尺寸）。
2. **超 8 MB 本地 PNG 图生图 & 图编辑验证**：
   - 准备一张 9–15 MB 的不透明 PNG，分别通过对话 `@图1` 图生图、图片编辑器「涂画」「局部修改」「改比例」提交，均稳定成功，且用户磁盘原图未被修改。
3. **透明 PNG 抠图 / 参考验证**：
   - 使用图片编辑器「去背景」产出透明 PNG，再将该透明 PNG 作为参考图提交，确认透明通道保留正常。
4. **极端超限与失败引导验证**：
   - 提交 25 MB 图片，确认端侧毫秒级返回明确超限提示，未发出生成请求，且 Agent 直接向用户说明原因而不尝试执行 shell 脚本压缩。
