---
name: pptx
description: "创建、编辑与分析 PowerPoint 演示文稿（.pptx）。介绍、科普和展示类首稿主动查证、配图、逐页设计和整稿预览。支持套版、原生图表与表格、复用样式、联动改数、讲稿和右侧实时编辑。"
license: Proprietary. LICENSE.txt has complete terms
official: true
version: 2.9.0
---

# PPTX 演示文稿创建与编辑指南

请全程使用与用户输入一致的语言进行思考、过程说明与最终交付。参考脚本路径请基于本技能目录（`<skill_dir>`）解析。

## 一、任务路由（先选对路，避免绕远）

收到逐页大纲确认请求时，先交付大纲并等待明确同意。收到直接制作请求且资料足够时，直接完成。所有工作均受原请求的页数、改动范围和材料使用许可约束。指定原稿、模板和已确认的封面优先保留。

### 从模板入口创建

先分清任务。选择风格或场景只决定表达方法，使用用户本次的主题和材料，不能带入示例人物、产品、指标或默认页序。已明确的要求优先。只有实际提供的版式文件才走下方套版流程。不要因风格名称里有“模板”就要求补传 PPTX。

- 产品发布、品牌介绍、科普教学等新稿，先读 [visual.md](visual.md)，结合所选场景取图和编排。真实对象用可核验图片，虚构场景用明确标注的示意图。教学用图看得出所讲现象，提问与答案按教学要求分开放。培训用真实任务与带标注的操作示例。
- 经营、咨询、学术、答辩新稿先选择能解释数据或关系的原生图表、对照或研究路径。用用户提供的数据时检查单位、期间、合计与公式。图表数据可编辑，关键口径在页内可见。不用无关照片装饰。个人述职和求职只用获准的经历、作品和资料。
- 指定 PPTX 时在可替换区域内执行相应场景建议。查看 `template.slots` 中的 `images` 和 `frames`，核对标志、背景、赞助图等保留项。需要实物图且有可用图位时参考 [选图与署名](visual.md#按场景选图)。`frames` 是带独立居中文字的虚线框，先用 `check TEMPLATE --read-page N` 核实标签和用户允许的用途。仅确认是配图占位时，在 section 页设置 `image:{"asset":"detail","alt":"图片说明","frame":"图框ID"}`，用 `--asset detail=FILE` 传入图片，保留图注，勿再填写框内的 label。没有图位时沿用原版式。旧稿只改指定内容。封面已确认时不得重画。
- 交付前看整组预览。按当前场景核对产品型号、教学图示、指标基期、分析边界或原稿差异。稿件只需已给材料时，不扩大搜索范围。不要向搜索引擎发送内部资料。

### 只给主题的新稿，先判断观众要看懂什么

**普通对话中要介绍、讲解、科普、展示一个主题，且没有指定模板、联动或严格素材范围时，先读同目录 [visual.md](visual.md) 并按它完成首稿。** 即使只有一句话，也直接制作查证过、配好图、看过整稿的可编辑成品。允许联网且主题有真实对象时，默认主动上网找图并嵌入。先用获准素材，产品优先查官网和官方资料，地点优先找现场摄影。抽象关系和数据优先画原生图解。不要先询问是否要配图，或让用户追问才做图文版。

**找图与生图分开处理。** “精美”“图文并茂”“配图”均不能视为同意 AI 生图。用户没有明确要求时，先完成真实素材与图解版。确有必要才一次询问是否另做 AI 示意图，给出用途、张数和已知费用，获得同意后再调用。已明确要求生图时遵守工具的授权规则，无需重复询问。生成图标注为示意，不用它冒充实拍、截图或数据证据。

明确要求快速文字稿、纯文字、不联网、只用附件或限定页数时逐项遵守。指定原生创作、样式或设计时沿用其排版和检查能力，介绍类仍参考 visual.md 取材和安排节奏。经营数据、报价、培训练习、既有稿件和套版按下文专用路径办理。

如果任务指定 `design`，按 [原生创作](native.md) 中的工作场景和风格生成。指定模板时优先使用模板本身的尺寸、固定对象和排版，只借用场景的表达方法，不能套上其他配色。材料明确且能兼容时直接在副本试填，常规检查无需再请用户批准。

### 用指定模板新建（含只取版式的旧稿）

1. 在授权目录内执行 `node "<skill_dir>/dist/presentation.cjs" work "<任务目录>" --template "<模板.pptx>"`。它一次返回原件摘要、可见页、槽位、容量和计划格式。遇到表格硬约束先算明细行的缺口，无法满足就给可选放宽条件并等待，已提供的名称和数量不再问。
2. 只读核对需保留的内容，例如用 `check "<模板>" --read-page N`。按要求用 `template.keep` 逐页列出署名、题签、标志等固定对象 token，保留位置、大小和封底。不要重新画题签。原有样例、旧备注、批注、隐藏页和作者属性不作为输入。可见旧字也须逐项检查。只把新内容、讲稿和批准保留的元素加入新稿。
3. 用返回的 plan 文件，按 `template.guidance` 写 JSON。大正文框支持 `display`，让观众跟着动作看。经营用 compare 对比口径和数量，再给决策与验证办法。培训用 cases 逐个显示状态和动作，练习与答案隔页同序，不添加规章。大会用 steps 演示、register 示范可核查的记录，说明应采集的维度，区分现有数据和下一步。封面与封底沿用原版式。讲稿与页面同源，不能擅自加活动时长、门槛、人员承诺。详见 [套版方法](native-workflows.md#只从获准的模板和封面取材)。
4. `node "<skill_dir>/dist/presentation.cjs" draft "<plan>" "<folder>" --template "<模板.pptx>" --pages N`。预览和读回已包含在结果中。检查实际的题签位置、正文、讲稿、`readback.privacy` 和页面图。按下面的 deliver 步骤交付同一摘要。仅在原生槽位确实无法表达且能保住硬要求时，另建填好内容的独立副本，用 `draft "<新副本.pptx>" "<folder>" --template-copy --pages N` 清理属性和检查，不用于严格改稿。保留本次目录中的过程文件，交付链接只给成品。交付后停止，不再调用清理命令，也不要使用系统临时目录或解包。

### 新建、另存和交付

原生稿先试排，再把验过的同一份文件交付一次。每条命令单独执行。把下文的 `<工具>` 换成 `<skill_dir>/dist/presentation.cjs` 的绝对路径。始终保留原件、工作目录和历次候选。沿用系统的授权和审批，不要清理、删除、移走、覆盖文件或解包检查。

1. `node "<工具>" work "<用户授权目录>"` 返回本次独立路径。**培训、提案、看图讲解在这一步就附上材料**。有几项带几项，例如 `--pages 5 --source brief="<原始文本>" --asset first="<原图>" --asset second="<原图>"`。先看 `direction` 的原文行号、图片和建议页序。`direction.formats` 列出所建议模块的必填项、可选项和嵌套位置。现场任务的写法见 [field-guide.md](field-guide.md)。只在这个新目录内写计划和中间文件，用户要求的最终文件名先留空。
2. 对照建议页序与用户要求，将计划写入返回的 `plan` 路径。新建用 `node "<工具>" draft "<plan>" "<folder>"`，再次传入本稿真正使用的原文、图片和验收参数。不指定坐标，默认让工具比较候选组合。程序每次自动创建新的候选和预览。要改稿就调整计划后再运行 draft。draft 自带渲染，省略 `--preview`。
3. 对照原材料检查 `readback.content.slides` 内真实文字、表格、图表点值、讲稿，查 `report.checks`、`probes`、`reminders` 和 `handoff.preview` 里的渲染图。只读补查用 `node "<工具>" check "<文件>" --content` 或 `--read-page N`。内嵌数据已自动核查。材料没给的设备操作、交接办法、人员义务不写成事实。逐项解决提示后交付。若核实只是同义转述，保留合适的表达，无需重复试排、写校验脚本或解压。
4. 通过后取刚才返回的 `output` 和 `sha256`，优先调用 `lobster_deliver_file` 工具（传入 `source: "<output>"`、`destination: "<用户指定的新文件.pptx>"`、`expectedSha256: "<sha256>"`）原子复验、按原字节新建成品并记录宿主交付回执（便于手机端同步）；若当前环境未提供 `lobster_deliver_file`，再退回执行 `node "<工具>" deliver "<output>" "<用户指定的新文件.pptx>" --sha256 "<sha256>"`。摘要相同即为同一文件。到此交付，不再操作中间稿。遇到同名旧件先保留，按授权选择新路径或询问用户。只有用户明确要求原位修改时才走实时编辑。

**选用对应制作方式**

- 经营目标与实际、基于报价的比选，先读 [briefs.md](briefs.md) 第一、二节，符合范围优先用 `variance` 或 `quote`。首页或次页提出建议和依据。核对每个主体、单位、分母、原文和未定项。
- 培训用 `lesson`，用 `flow` 讲分支，用 `practice` 先问后答。有变化用 `followUp` 和 `then`。整组分配用 `grouping`。提案用 `story`，照片比较用 `interaction.images` 一次放两张，邀请观众动手时用不带图的 `interaction`。先让人体验，再讲分工。若材料有具体参与动作，让听众当场试一次。不要用重复的待定事项表挤掉它。`itinerary` 写时段，`request` 收尾。`checklist` 对照原文，`asks` 对齐开场和结尾。参照 [现场示例](field-guide.md) 与 [原生计划](native.md)。
- 联动稿改数并另存，按 [native.md](native.md) 的 `changes`、`update` 及上方第 3、4 步操作。先写到 work 返回的 draft 路径，不在原稿使用自动保存工具。核对达标、增减、优先顺序、预算判断、讲稿及未改数据。若有更正，注明更正来源，不能仍称全部数字来自原表。
- 新建和另存按用户要求校验 `--pages N`、`--expect 页码:chart|table|picture|flow[:箭头数]`，每项单写一个 --expect。有逐页一两句口语讲稿要求加 `--notes 2`，现场讲解加 `--talk`。所有示例都要替换为实际材料。

### 编辑与其他制作路径

1. **编辑已有 `.pptx`（改文字、样式、坐标、增删/排序页面、改备注、选区"改这里"）**
   - **优先使用 LobsterAI 实时编辑工具 `ppt_read` + `ppt_edit`**（若工具未挂载，调用 `lobster_enable_tools({ capabilities: ["ppt"] })` 或已随本技能自动解锁）。
   - 修改会在右侧编辑器实时生效、保留原有主题/动画/未改动元素并自动保存：
     1. 先调 `ppt_read({ path, slides? })` 获取 `revision`、各页内容形状 `shapeId`、图表系列和数据点（含类别、数值）及用户当前 `selection`。
     - 修订数据、摘要或说明时，默认读取全稿内容并保护版式；若也要求左图右结论，通过图表的 `textShapeIdsToRight` 核对右侧文字。已满足布局时在 `ppt_edit` 同样传 `preserveLayout: true`，原位更新指标卡。需修改格式、移动形状或增删页面时，读写显式传 `preserveLayout: false`；可按页读取完整坐标。对核实无关的同值引用，可在第一次批改时一并给出精确的 `keepReferences`。
     2. 再调 `ppt_edit({ path, expectedRevision, edits })`，支持 `replace_text`、`set_text`、`set_chart_value`（按系列及数据点编号修改数值，同步内嵌工作簿；散点图和气泡图用 `coordinate` 指定 `x`、`y` 或气泡大小 `size`）、`set_table_cell`、`format_text`、`format_paragraph`、`set_bounds`、`add_text_box`、`delete_shape`、`add_slide`、`duplicate_slide`、`move_slide`、`delete_slide`、`set_notes`。
     - 若返回同值核对清单，逐项判断其余引用。确认都应保留时，单独发送 `ppt_edit({ path, expectedRevision, reviewId, keepReferences })`；有漏项时补全原批次。
     3. 若报 `revision` 冲突则重新 `ppt_read` 后重试；编辑成功后的返回结果即已包含最新状态，无需重复 `ppt_read`。
     4. 实时编辑工具在首次实际保存前由应用层保留一份逐字节一致的原稿副本。备份失败时不会替换用户文件。成功后可以明确告知用户原稿已保留。
   - 改经营指标前用 `ppt_read` 的 `review: true` 读取关联。用户要求全稿同步且存在对应输入时，传入 `previewMetric: {metricKey, expectedValue, value}` 预览改动。逐项核对范围和来源，用返回的版本单独提交一项 `set_metric`。用户只要求改单处时按指定范围改，明确指出会保留的不一致。未关联时不得按同值自动替换。有关联冲突时保留手改内容。
   - 对本流程生成的配图页，用户要求换图时先读同目录 `native.md` 的 `replace-image`。外部回传稿丢失联动时，只有用户要求恢复或同步且提供了对应的可联动原稿，才能按 `native.md` 的 `relink` 尝试另建副本。先保证原稿和回传稿均已保存。不按旧页码、相似标题或相同数字猜测。
   - 上期原稿、当前手改稿与本期拟稿都已明确时，按 `native-workflows.md` 的 `merge` 先对照版本。存在分歧时先展示原文、现状和建议，再按用户选择提交。仅在用户已明确指定可信源值时才考虑 `repair` 修复图表缓存。两者都只写新副本。需要导出网页或 PDF 时，对已保存的最终版本执行 `check`。
   - 对上述方式均不支持的复杂图表、旧稿图片或只读文件等情况，再按需局部查阅同目录 `ooxml.md` 并使用 `ooxml/scripts/unpack.py` / `pack.py`。

2. **从零新建高颜值 `.pptx`（无模板）**
   - **介绍、科普、展示类**按第一节 [visual.md](visual.md) 先保留讲述主线，再完善图文计划。复杂定制构图可用内置 PptxGenJS。不同内容采用不同构图，主题风格贯穿全稿。
   - **原生创作试用、另存或复用 `.pptstyle.json` 样式、可联动改数、指定材料用途或需要证据回查的请求**先读同目录 `native.md`。适合 1 到 30 页的复盘、提案、决策与讲解稿。8 页经营复盘和有明确权益对照表的 6 页活动提案可用 `native-workflows.md` 的精简计划。用实际材料核对字段、单位、来源和许可。检查最终文件，查看封面、证据页与最密页。成功后不重复制作。
   - 用户要求下次沿用时，按 `native-workflows.md` 的 `style` 从最终计划单独导出样式。按已有样式制作时，先核对页序、图表和表格列义，用 `--style` 试排并生成。样式不提供原文、数字、图片或授权。
   - **其余新稿**需要 CSS 布局时可用 `html2pptx`。若切换会失去用户明确要求的能力，先说明限制。先写单页 HTML+CSS 幻灯片 → 无头 Playwright 截图快速自检 → 用 `<skill_dir>/scripts/html2pptx.js` 转为可编辑 PPTX，并用 `pptxgenjs` 填入原生图表与表格。
   - **直接复用本技能已内置的 Node 依赖**（`playwright`、`pptxgenjs`、`sharp` 已安装在 `<skill_dir>/node_modules`），无需全局安装 npm 包：在脚本中通过 `NODE_PATH="<skill_dir>/node_modules"` 运行，或直接 `require('<skill_dir>/scripts/html2pptx.js')`。
   - 极简纯数据/快速草稿也可用 `python-pptx` 直接生成（16:9 尺寸 `13.333 × 7.5` 英寸）。

3. **基于用户提供的模板 `.pptx` 改写**
   - 先区别空白待填模板、仅供参考的样式、已确认封面和需要保留内容的原稿。选用原生创作时按 `native-workflows.md` 先检查容量和可保留对象。原稿局部修改依次使用第一节的实时工具，禁止按空白模板清理。参考样式不可自动复用图文。已确认封面计入总页数，禁止重新生图。
   - 对明确的待填模板，按第一节模板流程先用 `work --template`，仅在需要完整布局信息时补 `inspect`，按 [模板试填](native-workflows.md#只从获准的模板和封面取材) 使用 `--template` 和逐页 `templatePage`、`fields`。普通文本框也能填写。已有映射文件可用 `--profile`。找不到安全的槽位、不能按要求保留品牌或必须丢失原生对象时，说明具体限制，不能靠复制旧页再批量替换来绕过。

4. **仅读取/提取 `.pptx` 内容**
   - 优先用 `ppt_read` 或 `python-pptx` 提取各页标题、正文、表格与备注。

---

## 二、视觉设计与中文排版原则

动笔前先确定整套配色与版式节奏，保持全套统一：

- **配色**：贴合主题选 1 组 3–4 色（主色 + 深浅背景色 + 1 个强调色），保证文字与背景高对比度；封面/收尾可用深色主调，正文页以清爽浅底或柔和灰底为主。
- **字体**：中文场景优先 `PingFang SC, Microsoft YaHei, Arial, sans-serif`；英文/数字清晰易读。主标题 28–36pt、页眉标题 20–24pt、卡片小标题 13–15pt、正文 11–13pt、核心 KPI 大字 32–48pt。
- **留白与密度**：每页只表达 1 个核心结论，保持至少 20–30% 留白；要点控制在 3–5 条精炼短句，**禁止大段文字塞满页面**。
- **结构多样且不堆砌**：按内容选用左右双栏（如 40%/60%）、2–4 卡片网格、时间轴、对比双表、指标大卡 + 原生图表等版式；**图表/表格页采用左右分栏或全页展示，绝不单列上下硬堆**。

---

## 三、`html2pptx` 关键硬规则（避坑速查）

写 HTML 幻灯片时必须遵守以下规则（高级 PptxGenJS 图表/表格参数可按需查阅 `<skill_dir>/html2pptx.md`）：

1. **固定画布**：16:9 使用 `body { width: 720pt; height: 405pt; margin: 0; padding: 0; display: flex; flex-direction: column; overflow: hidden; }`（4:3 为 `720pt × 540pt`）。
2. **文字必须包裹在文本标签内**：所有文字都必须放在 `<p>`、`<h1>`–`<h6>`、`<ul>`、`<ol>` 中；直接写在 `<div>` 或 `<span>` 里的裸文字会被静默丢弃！
3. **规范列表**：用 `<ul>`/`<ol>`，禁止手写 `•` / `-` 符号。
4. **样式边界**：背景色、边框、圆角（`border-radius`）、外阴影（`box-shadow`）**只能写在 `<div>` 上**，绝不能写在 `<p>`、`<h1>`–`<h6>`、`<ul>` 上；`<span>` 仅支持 `font-weight`、`font-style`、`text-decoration`、`color`，禁止加 `margin`/`padding`。
5. **禁止 CSS 渐变**：`linear-gradient`/`radial-gradient` 无法导入 PPT；如需渐变背景或矢量图标，先用 `sharp` 将 SVG 栅格化为 PNG 后通过 `<img>` 引入。
6. **原生图表/表格占位**：在 HTML 中放 `<div class="placeholder" style="width:...; height:...;"></div>`，`html2pptx()` 返回 `{ slide, placeholders }` 后，用 `pptxgenjs` 在 `placeholders[i]` 坐标上调用 `slide.addChart(...)` / `slide.addTable(...)`。注意 **PptxGenJS 颜色值不带 `#`**（如 `'1E3A8A'`）。
7. **防底部裁切**：正文距离底部留出至少 `24–36pt` 安全边距。

---

## 四、无头视觉自检与交付红线（严格控制步数，零弹窗）

先核对最终页数、原生对象、关键数字和口径。原生稿按第一节用 draft 或 update 预览后按摘要交付。**自行编写脚本从零生成的新稿**先输出到 work 返回的 draft，再运行 `node "<skill_dir>/dist/presentation.cjs" draft "<draft>" "<folder>" --fresh`，附上实际交付条件。查看预览和整稿缩略图，按第一节第 4 步用返回的 output 和 sha256 交付。只有本次从零新建、无联动无模板的候选稿才用 `--fresh`，可安全整理无引用的重复编号和图片本地路径。其他稿件禁用此选项，已有成品只读核对用 `check "<成品.pptx>" --visual --preview "<新位置>"`。失败时看诊断，修正候选后重检。区分已完成、需复核、未检查和不适用。仅检查预览图无法证明数据可编辑。

1. **HTML 阶段无头截图自检（首选，1–2 秒出图，零弹窗）**：
   ```bash
   node "<skill_dir>/scripts/preview_html.js" <html目录> --out <临时目录>/slides-preview.jpg
   ```
   - 脚本会自动检测每页是否溢出（`overflows` 字段）并拼出带编号的缩略图网格。
   - 用 `read_image` 检查网格图（重点看有无文字截断、重叠、大片空白或对比度不足）。
   - **克制返工**：如有问题，一次性集中修改相关 HTML 并重新运行校验，**视觉微调最多 1–2 轮**，不要逐页反复微调几十步。
2. **构建并结构校验 `.pptx`**：
   - 多页构建脚本在循环前调用一次 `const browser = await html2pptx.launchHeadlessBrowser()`，逐页传入 `html2pptx(htmlFile, pptx, { browser })`，并在整轮构建的 `finally` 中执行 `await browser.close()`。
   - 运行构建脚本输出候选 `.pptx`，按上方 deliver 校验后另存（确保 `html2pptx()` 零报错）。
   - 使用上方 `check` 按材料核对最终文件的页数、关键数字、原生图表的数据点和内嵌工作簿校验结果，有表格时核对单元格。
3. **绝对红线（严禁弹窗）**：
   - **严禁使用 `osascript`、`open -a`、`computer-use` 或任何命令启动 Keynote、PowerPoint、WPS 或图形界面 LibreOffice 来预览或导出 PDF**。
   - 验收已有稿的换版效果时，可用 `python "<skill_dir>/scripts/thumbnail.py" "<文件.pptx>" "<临时目录>/page" --slide N` 只渲染改动页（页码从 1 开始），检查越界、遮挡和文字换行。
   - 其他路径新建且未生成成品预览时，若本机可用 `soffice` 和 `pdftoppm`，运行一次 `python "<skill_dir>/scripts/thumbnail.py" "<最终文件.pptx>" "<临时目录>/final"`，检查最终页图中的文字、图表和标签。用户要求跳过视觉检查时遵从；缺少渲染依赖时说明已完成的结构核对。临时 PDF 仅用于渲染，用户要求时才交付 PDF。
4. **干净交付**：
   - 最终 `.pptx` 使用约定的新路径。中间文件留在本次独立工作目录，不向用户交付过程脚本或过程图。
   - 回复中用 `[演示文稿名称.pptx](file:///绝对路径)` 给出可点击链接，并简述总页数与核心结构。
