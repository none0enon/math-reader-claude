# Math Reader

Math Reader 是一个面向数学学习的本地优先工作台：把资料阅读、课堂记录、AI 讲义、手写笔记、间隔复习和习题训练放在同一个应用中。

This repository ships the current Math Reader web app as an Android APK. BOOX/E Ink support is an additional platform adaptation: on supported BOOX devices, handwriting is connected to the Onyx pen SDK for lower latency, while the main product remains Math Reader itself.

[中文使用说明](#中文使用说明) · [English User Guide](#english-user-guide) · [Releases](https://github.com/none0enon/math-reader-boox/releases) · [Issues](https://github.com/none0enon/math-reader-boox/issues)

## 当前功能

| 模块 | 用途 |
|---|---|
| 课堂 | 按课程/讲座整理课堂，录音、拍照或上传资料，并生成带来源引用的 AI 笔记 |
| 书架与阅读 | 管理书籍/论文，阅读和批注 PDF，搜索/OCR、套索问 AI、按文档保存对话 |
| 讲义 | 为 PDF 书籍生成大纲和分章节讲义，为论文生成摘要 |
| Claude 连接器 | 让 claude.ai 读取书目、大纲和书页，在对话中写讲义，图由 Claude 内置可视化绘制；对话里可打开书目-大纲界面直接点选章节（见 [mcp/README.md](mcp/README.md)） |
| 笔记 | 模板化手写笔记本、PDF/图片/音频插入、搜索、套索问 AI、按页 AI 对话、PDF 导出 |
| 复习 | 从指定笔记页生成 Quiz，按间隔复习计划自动推进并由 AI 评分 |
| 习题 | 从图片/PDF 识别题目，手写作答、计时、AI 批改、重做与归档 |
| 数据 | 本地持久化、完整 ZIP 备份，以及可选的 Cloudflare R2 多设备同步 |

> AI 生成、OCR、转写、识题和批改会把相应文本、页面截图、文档片段或录音发送给你配置的服务商。普通阅读、手写和本地数据管理不要求配置 AI。

<a id="中文使用说明"></a>

## 中文使用说明

### 1. 安装、更新与首次启动

1. 安装项目发布的正式签名 APK。Android 需要允许浏览器或文件管理器“安装未知应用”；最低支持 Android 8.0（API 26）。
2. 第一次安装默认显示 English，可在 **Settings → Language Settings → Interface Language → 中文** 切换。
3. 后续更新直接覆盖安装正式签名 APK，不要先卸载；覆盖安装会保留应用私有目录中的数据，卸载则会清除本地文档、笔记和录音。
4. 如果旧测试版使用了不同签名，先在旧版执行 **设置 → 数据管理 → 导出数据**，确认 ZIP 已保存，再卸载并安装正式版。
5. 首次使用建议先进入 **设置 → 存储持久化** 请求授权，再完成 AI 和备份设置。
6. 网页版（添加到主屏幕的 PWA）自动更新，不需要删除重装：每次打开都会向服务器确认并使用最新版本；应用一直开着时，回到前台、恢复联网和每隔半小时会再检查，发现新版本后点提示条的 **立即更新** 即可，更新前会先保存当前内容。也可以在 **设置 → 数据管理 → 检查更新** 手动检查。APK 仍按第 3 条更新。

底部导航从左到右依次是：**课堂、书架、阅读、讲义、笔记、习题、设置**。应用会保存最近打开的文档、页码、笔记页和部分作答进度。

### 2. 配置 AI

进入 **设置 → API Setting**：

1. 在 **Primary API** 选择 DeepSeek、OpenAI、Gemini (AI Studio)、Vertex Agent、Claude 或 Custom。次要和备用 API 提供同样的渠道。
2. 填写服务地址、API Key 和模型名；兼容的服务可以使用 **Fetch Models** 拉取模型列表。
3. 可选配置 **Secondary API**（次要 API），供指定的功能单独使用，例如让识题、批改走视觉模型，其余功能走主要 API。
4. 如需故障切换，可再配置 **Backup API**。所选 API 调用失败时应用会改用备用服务；所选的就是备用 API 时改用主要 API。
5. **Supabase** 和 **Mathpix** 位于 Other Services，仅在你确实使用对应服务时填写。
6. 保存后先用一个普通 AI 对话验证配置，再测试图片识别、录音或 PDF 任务。

**Vertex Agent** 位于 Gemini 下方，默认地址为 `https://aiplatform.googleapis.com/v1/publishers/google`，模型名可填写 `gemini-3.7-flash`。选择该渠道后使用 Google Cloud API Key；模型列表接口需要 OAuth，因此模型名需手动填写。基础地址与完整 `generateContent` / `streamGenerateContent` 地址都可使用，应用会统一处理模型路径。

Vertex 会直接发送完整 PDF 和压缩音频，不使用 AI Studio Files API，也不会为了文件大小而丢弃附件或只提取文字。标准 Gemini 3 及更新模型支持每个附件最高 256 MB；旧模型 PDF 保留 50 MiB 上限，旧音频模型采用 18 MiB 的保守直传范围。超过对应上限会提示缩小页码范围或压缩文件；模型的上下文限制仍然适用。AI Studio 超过 18 MiB 的附件继续通过 Files API 上传。[Google 附件限制说明](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/models/inference)。

**设置 → AI 功能分配** 默认收起为一行“全部 AI 功能”，显示功能总数和每套 API 被选用的项数（没有功能选用的 API 不列出）；点开后按课堂、书架、阅读、讲义与摘要、笔记、复习、习题、错题分组折叠列出全部 AI 功能，每个功能可单独选择主要、次要或备用 API，生成与重新生成、失败重试等操作各算一个功能；展开分组后也可用“本组全部使用”一次设置整组。默认全部使用主要 API；所选 API 未配置时自动改用主要 API。

每次 AI 请求的输出 token 上限为 32800。模型本身的输出上限更低时，应用会按服务商返回的上限自动重试一次，并在本次运行中记住该模型的上限。

各处 AI 对话、问 AI 的回答，以及书籍讲义、论文摘要、课堂 AI 笔记都边生成边显示（流式返回）。所用接口不支持流式返回时，同一 API 自动改用普通请求，结果在生成完成后一次显示。中转服务把流式结果标成 JSON、按行返回 JSON，或者返回别家接口的格式时，同样按流式读取。

模型返回思考内容时，流式显示一并显示思考过程：正文出来之前展开显示“思考中…”，正文开始后收成正文上方的“思考过程”一行，点开可以接着看；生成完成后只保存正文，思考过程不保存。支持的返回方式：

- OpenAI 兼容接口的 `reasoning_content`（DeepSeek 的 `deepseek-reasoner` 等）或 `reasoning` 字段（OpenRouter 等）；正文开头的 `<think>…</think>` 也按思考内容显示，不计入正文。
- Gemini 2.5 及以后的模型：流式请求时要回思考摘要（`includeThoughts`）。
- Claude 默认开启思考的模型（Opus / Sonnet / Haiku 5 及以后、Fable）：流式请求时要回思考摘要（`display: summarized`）。Claude 只在带 PDF 的请求（讲义生成、PDF 阅读页对话）走原生接口。

要回思考摘要只决定返回与否，模型思考多少、计费都不变；不思考的模型（如 `deepseek-chat`）照常只显示正文。中转服务或较早的模型不接受思考参数时，应用去掉该参数自动重试。OpenAI 官方 Chat Completions 接口不返回推理内容，因此不显示思考过程。

模型能力建议：

- 普通问答、讲义和摘要需要可靠的长文本与 LaTeX 输出能力。
- 套索问 AI、手写识别、习题识别和批改需要支持图片输入的视觉模型。
- 课堂录音转写需要所选接口能够接收应用发送的音频内容；服务商的文件大小、格式和速率限制仍然适用。
- 生成大纲/讲义会发送 PDF 或切分后的 PDF 页面，模型接口需要支持该调用方式。

API Key 和 AI 功能分配保存在本机设置中，不会随 R2 元数据同步到云端；完整 ZIP 备份会包含本机设置，因此仍须把 ZIP 当作敏感文件保管。

### 3. 书架：导入和管理资料

1. 打开 **书架**，点击“书籍”或“论文”栏的空白处。
2. 选择 PDF、ePub、TeX 或 LaTeX 文件，可选填标题和摘要后点击 **添加**。
3. 点击卡片打开资料；长按卡片可 **同步书页给 Claude**、**存档** 或 **删除**，存档内容可在右上角 **存档** 中恢复。“同步书页给 Claude”把 PDF 逐页渲染成图片上传到 R2，供 Claude 连接器读取，需要先配置 R2 云同步（见 [mcp/README.md](mcp/README.md)）。打开 **设置 → 数据管理 → 自动同步到 Claude** 后，新上传的 PDF 会在后台自动同步书页，新生成的大纲会立即更新到 Claude；打开开关时可以选择是否把书库里已有的 PDF 一并同步。
4. 当前阅读器仅对 **PDF** 提供完整在线渲染、页码、搜索、批注和 AI 页面上下文。ePub/TeX/LaTeX 可以导入和保存，但当前界面会提示暂不支持在线渲染。

书架左上角 **AI** 提供四个入口：

- **生成大纲**：选择 PDF 书籍，结合 PDF 自带书签规划章节和页码范围。
- **生成讲义**：读取已经生成的大纲，创建讲义目录；第一节优先生成，其余章节在打开时按需生成。
- **生成摘要**：选择论文生成摘要。
- **不知道，给我建议**：打开通用学习对话；“设置”中的 AI 人设只影响这个入口。

建议先对 PDF 书籍执行“生成大纲”，确认章节划分后再执行“生成讲义”。大纲和讲义生成目前只支持 PDF 书籍。

### 4. 阅读：PDF、批注、搜索与问 AI

从书架打开 PDF 后会自动进入 **阅读**：

- 底部页码条可上一页、下一页；点击页码可输入页码跳转。阅读进度和最近页会自动保存。
- 搜索按钮支持关键词、上一项/下一项、区分大小写；扫描版 PDF 可使用 **OCR 识别搜索**。
- 右上角模式按钮在 **画笔** 和 **套索** 间切换。画笔模式可选择颜色/粗细、撤销、重做、整笔橡皮和插入图片。
- 套索模式可圈选当前 PDF 区域，应用会合成原页与已有批注并截图，再打开“问 AI”输入框。回答生成期间先在圈选位置显示临时标记和气泡，边生成边显示；完成后以编号标记保存在页面上，点击标记可重新查看或删除。
- 点击左上角 **AI** 打开该文档的独立对话。对话可结合当前页面截图，也支持引用选中文字，并可导出聊天记录；每个文档保存自己的对话历史。
- 页面下方的草稿条可展开独立草稿：同时支持富文本和手写画布，以及画笔、橡皮、撤销/重做和清空。
- 书籍大纲生成后，阅读器中的书签/章节入口可以在原文页和对应讲义之间跳转。

扫描件的关键词搜索、套索截图提问和页面截图对话需要视觉/OCR 能力；文字型 PDF 的普通搜索不需要 AI。

### 5. 课堂：录音、资料和 AI 笔记

1. 打开 **课堂**，点击“课程”或“讲座”栏空白处创建一级文件夹。
2. 进入文件夹，点击空白处创建一讲/一次会议。默认名称按日期生成，也可自行修改。
3. 进入具体场次后，使用右下角按钮：
   - **麦克风**：开始/停止课堂录音；首次使用需要授予麦克风权限。
   - **上传**：可选择图片、音频、PDF、Word、纯文本、Markdown、TeX/LaTeX 等资料。
   - **相机**：拍摄板书、讲义或现场资料。
4. 上传完成后，资料保存在“源素材”，应用会基于素材生成 AI 笔记；停止录音后会保存录音并生成转写纪要。生成期间“AI 讲义”下显示一张“生成中”的卡片，点开可在讲义阅读器里边生成边看，完成后换成正式笔记并停在当前位置。在阅读器里重新生成当前笔记时同样边生成边显示，完成后显示新笔记（失败时回到原笔记）。
5. 打开 AI 笔记可阅读 LaTeX 内容、查看进度，并通过来源引用跳回对应素材。
6. 长按源素材可重新生成笔记或删除；长按 AI 笔记可下载 PDF 或删除。课程/讲座文件夹支持重命名和删除，场次支持重命名。

录音写入应用私有的持久化存储，覆盖升级和 WebView 重建不会主动删除，但卸载应用仍会清除录音。创建完整 ZIP 前应先停止正在进行的录音；若导出提示录音缺失，请检查 ZIP 中的 `recordings/missing.json`。

iPhone/iPad PWA 中超过 5 分钟或 10 MB 的 AAC/M4A 长录音需要配置 Gemini 模型。AI Studio 通过 Files API 处理压缩录音，纪要生成结束后删除临时文件；Vertex Agent 在模型大小上限内直接发送完整压缩录音。两者都避免在 iOS 页面内把 80～90 分钟音频整体解码为 PCM。

### 6. 讲义与论文摘要

**生成书籍讲义**：

1. 在 **书架 → AI → 生成大纲** 选择 PDF 书籍。
2. 大纲完成后选择 **生成讲义**。系统建立章节列表并优先生成第一节。
3. 打开 **讲义**，左栏按书籍列出讲义文件夹；进入后点击章节，尚未生成的章节会按需生成。生成中的章节边生成边显示已返回的正文，完成后停在当前阅读位置；所用接口不支持流式返回时，改为生成完成后一次显示。生成中途关闭了应用的章节，下次打开时重新生成。还没有正文时，阅读器会说明正在等什么（准备 PDF、等待接口响应、模型思考中），模型返回思考内容时同时显示思考过程；没能边生成边显示时，生成完成后提示原因（流式请求失败、接口没有流式返回，或者返回被中转服务缓冲）。
4. 讲义阅读器支持上一节/下一节、返回原书页、字号调整、进度记录、页面画笔和独立草稿。
5. 选中讲义内容可直接问 AI，在弹出的输入框补充问题（可为空），回车发送；用输入法打字时按回车选词或让字母上屏不会误发送。Mac 电脑上要先点一下输入框再打字：输入框不再自动获得焦点，否则系统输入法会吞掉第一个字母（拼音 xiangxi 变成 iangxi）。习题页划线问 AI 相同。右上角可重新生成当前章节。长按章节卡片可下载 PDF。
6. 右下角画笔按钮左侧的 **AI** 打开当前讲义的独立对话，界面、提示词和操作（引用、编辑、重新生成、导出）与阅读页的 AI 对话相同。每次提问都会把当前讲义正文作为附件发给 AI，不发送页面截图；对话历史按章节分别保存（最多 30 条），开启 R2 同步时随元数据同步到其他设备。论文摘要和课堂 AI 笔记在讲义阅读器中打开时同样可用，各自保存对话。该对话在 **设置 → AI 功能分配 → 讲义与摘要** 中对应“讲义 AI 对话”的三项。

**生成论文摘要**：在 **书架 → AI → 生成摘要** 选择论文。结果显示在 **讲义 → 摘要** 栏，并使用同一讲义阅读器显示、渲染公式和保存阅读进度。生成期间摘要卡片显示“生成中”，点开可边生成边看。

### 7. 笔记本与间隔复习

#### 创建和编辑笔记本

1. 打开 **笔记**，点击“笔记本”栏空白处，输入名称并选择模板：空白、宽横线、窄横线、康奈尔或会议记录。
2. 顶部三个笔刷可单击切换、双击设置；颜色可选黑、深灰、浅灰、蓝、红、绿，套索选中的笔迹和文本框也能改成这些颜色。另有整笔橡皮、撤销/重做和前后翻页。
3. 左侧工具包括模板、套索、文本、图形、页面管理、缩放、导出、插入、AI 对话、搜索、加入复习和更多。
4. 图形工具支持圆、长方形、三角形、直线、平滑曲线、箭头、二维坐标系和三维坐标系。
5. 页面管理可在当前页前后插页、删除页面或把 PDF 页插入笔记本；单次 PDF 导入最多取前 60 页。
6. 插入工具可添加图片或音频；导出可勾选页面并打印或生成 PDF。
7. 点击页码可打开缩略图/大纲，跳页、调整页序，并把页面加入大纲。
8. 搜索会查找文本框、媒体名和已建立的手写索引。手写内容需先点击 **AI 识别手写建立索引**。
9. 套索选中笔迹后，浮动工具栏里 **AI 识别**（转文字）旁边的 **问 AI** 把选区截图发给 AI，可在输入框补充问题（可为空）。系统提示词与讲义页选中文字问 AI 相同，提问方式与阅读页套索问 AI 相同。回答在弹出面板里边生成边显示，可插入为文本框或复制。
10. 左侧 **搜索** 上方的 **AI 对话** 打开当前页的独立对话，界面、提示词和操作（引用、编辑、重新生成、导出）与讲义页右下角的问 AI 相同。每次提问都把当前页渲染成图片作为附件发给 AI；对话历史按页分别保存（最多 30 条），开启 R2 同步时随元数据同步到其他设备。这两项在 **设置 → AI 功能分配 → 笔记** 中分别对应“套索选区问 AI”和“笔记 AI 对话”的三项。

#### 加入复习

1. 在要复习的笔记页点击 **加入复习**。应用将当前页发送给 AI，并生成该页的 Quiz。
2. 复习计划按当天、2 天后、4 天后、7 天后和 21 天后推进；到期项目显示在“复习列表”。
3. 打开 Quiz 后在画布手写答案，点击 **完成**。AI 按 10 分制评分、逐题核对并给出完整解答，然后生成下一阶段 Quiz。
4. Quiz 中可随时打开对应笔记页。逾期项目可能增加巩固练习；长期未完成的计划会标记为失效，可从列表中重试或管理。

### 8. 习题：识题、作答、批改和错题

1. 打开 **习题**，点击“新题”栏空白处创建文件夹。
2. 进入文件夹后，右下角有两个导入入口：
   - **上传习题**：一次选择一张或多张图片/PDF；每个文件建立一个任务，AI 自动拆分题目。
   - **习题集上传**：选择一个 PDF，在页面缩略图中把若干页分为“习题 1/2/…”，或标记为跳过/放弃；也可按“每 N 页一份”快速裁切，再批量生成任务。
3. 打开任务后，题目显示在上方，答题画布支持颜色、整笔橡皮、撤销/重做和清空。每题计时长度在 **设置 → 习题时间** 中设为 1–120 分钟。
4. 点击 **完成** 后，应用把题目和手写答案发送给视觉模型，返回 0–10 分和三部分内容：完整详细、不跳步的证明与计算，作答中的笔误与错误推导，以及一道同类型题目。批改结果不包含评价性或概括性评语。
5. 批改记录会进入右侧“错题”区域，可查看原答案和解析、重新作答、选择内容问 AI，并管理或归档记录。
6. 长按习题文件夹可重命名、归档或删除；顶部 **归档** 可查看已归档内容。

AI 识题完成前不要关闭任务页面。照片应尽量正对、无阴影并包含完整题干；复杂 PDF 建议使用“习题集上传”明确分组，减少跨页识别错误。

### 9. 设置、备份与同步

常用设置包括：用户/AI 名称和头像、通知、照片保留天数、习题时间、Apple Pencil 模式、Apple Pencil 型号（自动检测 / 1 代 / Pro）、墨水屏模式、书写延迟优化、主题/背景、中文/English/Français。

#### 完整 ZIP 备份

- **设置 → 数据管理 → 导出数据** 会打包元数据、原始资料、批注、讲义、课堂素材/录音、习题书写、笔记本和本机设置。
- 打包在独立线程中逐条写入磁盘，资料再多也不会占满内存；进度显示在“导出数据”下方。iPad / iPhone 打包完成后会弹出窗口，选择 **存储到“文件”** 或 **直接下载**。
- **导入数据** 会覆盖当前本地的书籍、笔记、课堂、习题、讲义和笔记本；导入前先备份目标设备。
- 导入会先校验整个 ZIP，文件没拷完整或已损坏时直接提示，不改动现有数据；校验通过后逐条写入，大备份也不会占满内存。
- ZIP 可能包含 API/R2 凭据、私人文档、聊天和录音，不要上传到公开网盘或 Issue。
- **清除所有数据** 不可撤销，执行前务必确认 ZIP 可以正常保存。

#### Cloudflare R2 同步（可选）

1. 在 **R2 云同步配置** 填写 Access Key ID、Secret Access Key、Endpoint 和 Bucket；自定义域名可选。
2. 点击 **测试连接**，成功后保存配置。
3. 可手动使用 **同步到云端** / **从云端恢复**，也可开启定时同步和“文件变更时自动同步”。
4. API Key 和 R2 配置本身只保留在设备本地，不随 R2 元数据上传；新设备仍需自行配置这些凭据。
5. 首次迁移或准备清空设备时，优先保留一份完整 ZIP。R2 是同步副本，不应作为唯一备份。
6. 讲义阅读进度在阅读时只写本地，退出讲义或应用切到后台时统一上传一次；讲义正文只在重新生成后才会上传，未改动的章节不会被重复传输。
7. 个别录音、照片或讲义同步失败时，其余数据照常同步，结束后会列出没同步的内容和原因。录音文件缺失时，可以在当初录制的设备上同步一次，或重新选择原文件。
8. 录音只会被更长、更完整的版本替换；只有手动删除才会删掉录音，并且会同时从云端和其他设备删除。

### 10. BOOX / 墨水屏兼容性

BOOX 是本仓库 Android 发行版的附加适配，不改变上述 Math Reader 工作流：

- 支持的 BOOX 设备会自动使用 Onyx `TouchHelper` 为 PDF 批注、笔记本、习题、复习 Quiz、草稿和讲义画笔提供原生低延迟直渲染。
- 页面切换到橡皮、套索、文本或图形等工具时，原生直渲染会暂停并把输入交回页面；抬笔后笔迹仍由 Math Reader 自己保存。
- 开启 **设置 → 墨水屏模式** 后，阅读器中手指点按左右区域翻页，触控笔继续书写或套索。
- **优化书写延迟** 是页面侧的习题书写选项；BOOX 原生 SDK 是否可用由 APK 自动检测。
- 非 BOOX Android 设备会回退到普通 WebView 输入，Math Reader 的其他功能仍可使用。

### 11. 常见问题

**导入了 ePub/LaTeX，但阅读页打不开**

当前版本允许导入和保存这些格式，但完整阅读器只渲染 PDF。请先转换为 PDF。

**AI 对话正常，套索/识题/批改失败**

普通文本模型不一定支持图片。更换视觉模型，并检查服务地址、模型名、额度、图片大小和网络。

**讲义按钮提示先生成大纲**

讲义依赖 PDF 书籍的大纲。先执行 **书架 → AI → 生成大纲**，完成后再生成讲义。

**OCR 搜不到扫描 PDF**

先确认已配置视觉/OCR 服务；扫描页模糊、倾斜或公式密集时，识别结果取决于模型质量。

**找不到导出的 ZIP/PDF**

先看应用的保存成功提示，再检查 Android 的 **下载 / Downloads**。旧 Android 版本在公共目录不可写时可能保存到应用外部文件目录。

**覆盖安装提示签名冲突**

先从旧版导出完整 ZIP，再卸载旧版并安装正式签名版。没有确认备份前不要卸载。

**BOOX 上有短暂残影或第一笔延迟**

关闭遮挡画布的面板，重新选择画笔或切换一次页面。撤销、橡皮和工具切换后，E Ink 直渲染层与页面画布可能需要一次区域刷新。

仍无法解决时，请提交 [Issue](https://github.com/none0enon/math-reader-boox/issues)，写明 APK 版本、设备/Android 版本、功能模块、复现步骤和截图；务必隐藏 API Key、R2 密钥和私人资料。

---

<a id="english-user-guide"></a>

## English User Guide

### 1. Install, update, and start

1. Install an officially signed APK published by this project. Android 8.0 (API 26) or later is required, and Android may ask you to allow the browser or file manager to install unknown apps.
2. Fresh installs start in English. Change the language under **Settings → Language Settings → Interface Language**.
3. Install later signed builds over the existing app. An in-place update preserves app-private data; uninstalling removes local documents, notes, and recordings.
4. If an older test build has a different signature, export a complete ZIP first, verify that it was saved, then uninstall and migrate to the stable build.
5. On first launch, request **Storage Persistence**, then configure AI and backups as needed.
6. The web app (a PWA added to the Home Screen) updates itself, so there is no need to remove and reinstall it. Every launch checks the server and uses the latest version. While the app stays open, it checks again when it returns to the foreground, when the network comes back, and every 30 minutes; tap **Update now** when the notice appears. Current work is saved first. You can also check manually under **Settings → Data Management → Check for Updates**. APK installs are still updated as described in step 3.

The bottom navigation is **Class, Library, Reader, Lectures, Notes, Exercise, Settings**. Recent documents, pages, notebook positions, and part of the exercise state are restored automatically.

### 2. Configure AI

Open **Settings → API Setting**:

1. Select DeepSeek, OpenAI, Gemini (AI Studio), Vertex Agent, Claude, or Custom as the primary provider. Secondary and backup providers offer the same choices.
2. Enter the endpoint, API key, and model. Use **Fetch Models** where the provider supports it.
3. Optionally configure a secondary provider for the features you assign to it, for example a vision model for exercise extraction and grading.
4. Optionally configure a backup provider, used when the selected API fails (the primary API is used when the backup itself was selected).
5. Supabase and Mathpix are optional services; leave them empty unless your workflow needs them.
6. Save the settings, test a text chat, and then test any image, audio, or PDF workflow you plan to use.

**Vertex Agent**, immediately below Gemini, defaults to `https://aiplatform.googleapis.com/v1/publishers/google`. Use a Google Cloud API key and enter a model such as `gemini-3.7-flash` manually; listing models requires OAuth. Base URLs and complete generation URLs are both accepted. Vertex sends complete PDF and compressed audio attachments inline instead of using the AI Studio Files API. Standard Gemini 3+ models allow 256 MB per attachment; legacy models use a 50 MiB PDF limit and a conservative 18 MiB audio limit. Larger files produce an actionable error without dropping the attachment or reducing it to extracted text. Model context limits still apply. AI Studio continues to upload attachments above 18 MiB with its Files API. [Google attachment limits](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/models/inference).

**Settings → AI Feature Assignment** is collapsed into a single **All AI features** row showing the number of features and how many use each API (an API that no feature uses is not listed). Expand it to list every AI feature in collapsible groups (Class, Library, Reader, Lectures & abstracts, Notes, Review, Exercises, Wrong questions). Each feature, including generate, regenerate, and retry actions separately, can use the primary, secondary, or backup API, and **Use for the whole group** sets a whole group at once. Everything uses the primary API by default, and a feature assigned to an unconfigured API falls back to the primary API.

Every AI request allows up to 32,800 output tokens. If a model's own output limit is lower, the app retries once with the limit reported by the provider and remembers it for the rest of the session.

AI chats, Ask AI answers, book lectures, paper abstracts, and class AI notes are shown as they stream in. If the API does not support streaming, the same API is called again without streaming and the result appears when generation completes. Streams from relays that label them as JSON, send one JSON object per line, or use another provider's format are still read as streams.

When the model returns its thinking, the stream shows it as well: before the answer starts, a “Thinking…” block is expanded; once the answer starts, it collapses into a “Thought process” line above the text that can be reopened. Only the answer is saved; the thinking is not. Supported formats:

- `reasoning_content` (DeepSeek `deepseek-reasoner` and others) or `reasoning` (OpenRouter and others) in OpenAI-compatible streams; a leading `<think>…</think>` block in the text is also shown as thinking and kept out of the answer.
- Gemini 2.5 and later: streaming requests ask for thought summaries (`includeThoughts`).
- Claude models that think by default (Opus / Sonnet / Haiku 5 and later, Fable): streaming requests ask for summarized thinking (`display: summarized`). Claude uses its native API only for requests with a PDF (lecture generation, chats on a PDF page).

Asking for thought summaries only controls whether the thinking is returned; it does not change how much the model thinks or what it costs. Models that do not think (such as `deepseek-chat`) show only the answer as before. If a relay or an older model rejects the thinking parameter, the app retries without it. The official OpenAI Chat Completions API does not return reasoning text, so no thinking is shown there.

Use a strong text/LaTeX model for chat, outlines, lectures, and abstracts. Lasso questions, handwriting indexing, exercise extraction, and grading require vision input. Classroom transcription requires an API that accepts the audio sent by the app. PDF outline and lecture generation require a provider compatible with the app's PDF attachment calls.

API credentials and AI feature assignments stay local and are excluded from R2 metadata sync. A full ZIP contains local settings, so protect the ZIP as a sensitive file.

### 3. Library

1. Open **Library** and tap an empty area in the Books or Papers column.
2. Select a PDF, ePub, TeX, or LaTeX file. Optionally edit its title and abstract, then tap **Add**.
3. Tap a card to open it. Long-press a card to send its pages to Claude, archive it, or delete it; restore archived items from **Archive**. **Send pages to Claude** renders the PDF page by page and uploads the images to R2 for the Claude connector; it requires R2 sync (see [mcp/README.md](mcp/README.md)). With **Settings → Data Management → Auto-sync to Claude** turned on, newly uploaded PDFs send their pages in the background and newly generated outlines reach Claude right away; when you turn it on you can choose whether to send the PDFs already in the library as well.
4. The current full reader supports **PDF only**. ePub/TeX/LaTeX files can be stored in the library, but the app currently reports that inline rendering is unavailable.

The Library **AI** menu provides:

- **Generate Outline** for a PDF book, using its PDF bookmarks when available.
- **Generate Lecture** after an outline exists. The first chapter is generated first; later chapters are generated on demand.
- **Generate Abstract** for a paper.
- **I don't know, suggest** for a general study chat. The custom AI persona applies only to this action.

For books, generate and review the PDF outline before generating lectures. Outline and lecture generation are currently PDF-only.

### 4. Reader

- The page bar moves between pages; tap the page count to jump to a page. Reading position is saved.
- Search supports previous/next result and case sensitivity. Use **OCR Search** for scanned PDFs.
- The upper-right tool switches between **Pen** and **Lasso**. Pen mode provides colors, widths, undo/redo, stroke eraser, and image insertion.
- Lasso mode captures a selected PDF region together with visible annotations and opens Ask AI. While the answer streams in, a temporary marker and bubble show it at the selection; finished answers are stored as numbered page markers that can be reopened or deleted.
- The top-left **AI** button opens a chat stored separately for the current document. It can use a current-page screenshot, quote selected text, and export the chat history.
- Expand the bottom scratchpad for rich text and freehand work, with pen, eraser, undo/redo, and clear controls.
- After an outline is generated, bookmarks connect source pages with their lecture chapters.

Normal text search on a text PDF does not need AI. OCR, lasso questions, and screenshot-aware chat require suitable vision/OCR support.

### 5. Class

1. Tap an empty area under Course or Seminar to create a top-level folder.
2. Open it and create a session. A date-based title is suggested and can be edited.
3. In the session, use the lower-right actions to record audio, upload files, or take a photo. Uploads accept images, audio, PDF, Word, plain text, Markdown, and TeX/LaTeX files.
4. Uploaded material appears under Source Material and is converted into an AI note. Stopping a recording saves it and starts transcript/minutes generation. While a note is being generated, a card marked “Generating…” appears in the AI lectures list; open it to read the note in the lecture viewer as it streams in. When it finishes, the viewer switches to the saved note at the same position. Regenerating the note you are reading streams the same way and then shows the new note (or the previous one if generation fails).
5. Open an AI note to read formatted math and follow source references back to the original material.
6. Long-press source material to regenerate its note or delete it. Long-press an AI note to download it as a PDF or delete it. Folders and sessions can be renamed.

Recordings use durable app-private storage and survive WebView recreation and in-place updates, but not app uninstall. Stop active recording before a full export. If the export reports missing audio, inspect `recordings/missing.json` inside the ZIP.

### 6. Lectures and abstracts

For a book, run **Library → AI → Generate Outline**, then **Generate Lecture**. Open **Lectures**, enter the book folder, and open a chapter; pending chapters are generated on demand. While a chapter is being generated, the text received so far is shown as it streams in, and the view stays at your reading position when generation finishes; if the API does not support streaming, the chapter appears once generation completes. A chapter whose generation was cut off by closing the app is generated again the next time you open it. Before any text arrives, the viewer says what it is waiting for (preparing the PDF, waiting for the API, the model thinking) and shows the model's thinking when the API returns it; if a lecture could not be shown as it was written, a notice after generation gives the reason (the streaming request failed, the API did not stream, or a relay buffered the response). The lecture viewer supports previous/next chapter, source-book jump, font size, progress, drawing, a separate scratchpad, selected-text questions, regeneration, and PDF download by long-pressing a chapter card. After selecting text, type an optional question in the pop-up box and press Enter to send; pressing Enter to pick a candidate or commit letters in an input method does not send. On a Mac, click the box before typing: it no longer takes focus by itself, because macOS input methods would otherwise drop the first letter (Pinyin xiangxi becomes iangxi). Exercise text selection works the same way.

The **AI** button to the left of the pen button opens a separate chat for the current lecture, with the same interface, prompts, and actions (quote, edit, regenerate, export) as the Reader AI chat. Each question sends the current lecture text as the attachment instead of a page screenshot. Chat history is kept per chapter (up to 30 messages) and syncs with the R2 metadata when sync is enabled. Abstracts and class AI notes opened in the lecture viewer have their own chats in the same way. In **Settings → AI Feature Assignment → Lectures & abstracts**, the chat uses the three “Lecture AI chat” features.

For a paper, run **Generate Abstract**. The result appears in the Abstracts column and uses the same math-aware viewer. While it is being generated, the card is marked “Generating…” and can be opened to read the abstract as it streams in.

### 7. Notebooks and spaced review

Create a notebook from the empty Notebooks column and choose Blank, Wide ruled, Narrow ruled, Cornell, or Meeting Notes. The editor provides configurable brush presets (black, dark gray, light gray, blue, red, and green), stroke eraser, undo/redo, lasso, text, shapes, templates, page management, 50–200% zoom, media insertion, AI chat, search, and export.

- Shapes include circle, rectangle, triangle, line, smooth curve, arrow, and 2D/3D axes.
- Insert pages before or after the current page, or import up to the first 60 pages of a PDF as notebook pages.
- Insert images or audio. Select notebook pages for print or PDF export.
- Tap the page number for thumbnails/outlines, page jump, reordering, and outline entries.
- Search covers text boxes, media names, and an optional AI-generated handwriting index.
- After lasso-selecting strokes, **Ask AI** next to **AI recognize** (text conversion) in the floating toolbar sends an image of the selection, with an optional question. It uses the same system prompt as Ask AI on selected lecture text and the same question wording as Reader lasso Ask AI. The answer streams into a panel and can be inserted as a text box or copied.
- **AI chat**, above **Search** in the left toolbar, opens a separate chat for the current page with the same interface, prompts, and actions (quote, edit, regenerate, export) as the lecture viewer's Ask AI. Each question attaches an image of the current page. Chat history is kept per page (up to 30 messages) and syncs with the R2 metadata when sync is enabled. In **Settings → AI Feature Assignment → Notes**, these use “Ask AI about a lasso selection” and the three “Notes AI chat” features.

To review a page, tap **Add to Review** in that notebook page. AI generates a Quiz and schedules stages for the same day, 2, 4, 7, and 21 days later. Handwrite the Quiz answer and tap **Complete** for 0–10 scoring, per-question checks, and full solutions. The app then prepares the next stage. Quiz view can always reopen the source note page; overdue items may receive consolidation work, while long-neglected plans can become invalid.

### 8. Exercises

1. Create a folder from the empty New column.
2. Inside it, use **Upload Exercise** for images/PDFs. Each file becomes a task and AI extracts individual questions.
3. Use **Exercise Set Upload** for a multi-page PDF. Assign pages to Exercise 1/2/…, Skip, or Discard, or split every N pages automatically.
4. Open a task and handwrite on the answer canvas. Pen colors, stroke eraser, undo/redo, and clear are available. Set the 1–120 minute per-question timer in Settings.
5. **Complete** sends the question and handwriting to a vision model and returns a 0–10 score, correct solution, rigor feedback, knowledge gaps, a similar problem, and an overall comment.
6. Graded records appear in the Wrong column for review, redoing, Ask AI, and archive management. Long-press an exercise folder to rename, archive, or delete it.

Keep pages open until AI extraction finishes. Use clear, complete, upright photos. For complex PDFs, explicit grouping in Exercise Set Upload is more reliable than automatic cross-page inference.

### 9. Settings, backup, and sync

Settings include user/AI profiles, notifications, photo retention, exercise time, Apple Pencil mode, Apple Pencil model (auto-detect / 1st gen / Pro), E-Ink mode, writing-latency optimization, themes/backgrounds, and Chinese/English/French UI languages.

**Full ZIP backup** includes metadata, source documents, annotations, lectures, classroom material/recordings, exercise writing, notebooks, and local settings. It is written to disk record by record in a separate worker, so large libraries do not exhaust memory. On iPad and iPhone, choose **Save to Files** or **Download** when packing finishes. Import replaces the current local books, notes, classes, exercises, lectures, and notebooks. The whole ZIP is verified first; an incomplete or damaged file is rejected before any local data changes. A ZIP may contain credentials, private documents, chats, and recordings; never post it publicly. **Clear All Data** is irreversible.

**Cloudflare R2 sync** is optional. Enter the access key, secret, endpoint, and bucket, test the connection, then use manual upload/restore or enable scheduled/on-change sync. API keys and the R2 configuration itself remain local and must be configured again on a new device. Keep a full ZIP for migrations; R2 should not be the only backup. Lecture reading progress is written locally while you read and uploaded once when you leave the lecture or the app goes to the background; lecture bodies are uploaded only after they are regenerated, so unchanged chapters are never re-sent. If a recording, photo, or note cannot be synced, everything else still is, and the skipped items are listed with the reason. For a missing recording, sync once from the device that made it or choose the original file again. A recording is only ever replaced by a longer or more complete version, and it is removed only when you delete it, which also deletes it from the cloud and your other devices.

### 10. BOOX / E Ink compatibility

BOOX support is an additional Android adaptation, not a separate app workflow:

- Supported BOOX devices automatically use Onyx `TouchHelper` for low-latency direct rendering on PDF annotations, notebooks, exercises, review quizzes, scratchpads, and lecture drawing.
- Native rendering pauses for eraser, lasso, text, shape, and other page-controlled tools. Math Reader still owns the saved stroke data.
- With **E-Ink Mode** enabled, finger taps turn reader pages while the stylus continues to write or lasso.
- **Optimize Writing Latency** is the web app's exercise-canvas setting; BOOX native SDK availability is detected automatically.
- Non-BOOX Android devices fall back to normal WebView input while keeping the rest of Math Reader available.

### 11. Troubleshooting

- **Imported ePub/LaTeX will not render:** the current full reader is PDF-only. Convert the file to PDF.
- **Text chat works but lasso/extraction/grading fails:** use a vision-capable model and check the endpoint, model name, quota, input size, and network.
- **Generate Lecture asks for an outline:** run Generate Outline on the PDF book first.
- **OCR finds nothing in a scan:** configure a compatible vision/OCR service; quality depends on scan clarity and model capability.
- **Cannot find an exported ZIP or PDF:** read the save-complete toast, then check Android **Downloads**. Older Android versions may use the app's external files directory.
- **APK update reports a signature conflict:** export and verify a full ZIP before uninstalling the old build and installing the stable signed APK.
- **Brief BOOX ghosting or a delayed first stroke:** close panels covering the canvas, reselect the pen, or change pages once to refresh the native E Ink region.

For unresolved problems, open an [Issue](https://github.com/none0enon/math-reader-boox/issues) with the APK version, device/Android version, affected module, reproduction steps, and screenshots. Remove API keys, R2 secrets, and private content first.

---

## Android / BOOX 适配与开发说明

### 工作原理

```text
┌──────────────────────────────────────────────┐
│ MainActivity (全屏 WebView)                   │
│   ├── assets/www/  ← 当前 Math Reader 页面    │
│   ├── boox-pen.js  ← 页面加载后注入的适配器    │
│   └── TouchHelper  ← Onyx 手写 SDK 直渲染层   │
└──────────────────────────────────────────────┘
```

1. WebView 通过 `https://appassets.androidplatform.net` 同源加载打包在 assets 里的页面，localStorage / IndexedDB 正常持久化。
2. 注入的 `boox-pen.js` 自动探测当前可手写画布，把可见区域交给原生 `TouchHelper` 做 EPD 低延迟直渲染。
3. 抬笔后 SDK 回调整笔触点，适配器以合成 PointerEvent 回放给页面；绘制、撤销和保存逻辑仍由 Math Reader 管理。
4. 页面切到橡皮等非书写工具时自动挂起直渲染，笔杆侧橡皮则映射回页面橡皮逻辑。
5. APK 还桥接 WebView 文件选择、blob/data 下载、原生录音和外部链接。
6. `BooxPenBridge` 记录手指/触控笔工具类型，并通过 `BooxPenNative.getLastToolType()` 暴露给页面。

非 BOOX 设备上 SDK 初始化失败时会自动降级为普通 WebView 输入。

### 阅读器画笔 / 套索补丁

- **画笔模式**：在 PDF 批注画布书写；BOOX 上使用原生 `TouchHelper` 低延迟直渲染。
- **套索模式**：在 PDF 页自由圈选，合成 PDF 与手写批注后按多边形截图，并把截图发送给视觉 AI。回答保存为编号 marker 与悬浮 comment。
- 开启墨水屏模式后，手指点按负责翻页；触控笔在画笔模式书写，在套索模式选择。
- 模式切换会调用 `__booxPen.syncRegions()` 立即重算原生书写区域。

### 构建

Gemini / Vertex 附件回归测试：`node --test tests/gemini-attachments.test.cjs`（Node.js 22+）。测试覆盖 20 MiB PDF 和音频、流式返回、AI Studio 上传兼容、超限错误及独立请求并发。设置 `MATH_READER_GEMINI_API_KEY` 后还可运行测试文件中可选的真实 Vertex 大 PDF 测试；该测试仅发送本地生成的合成 PDF。

触控笔悬停回归测试：`node --test tests/pen-hover.test.cjs`。按 Pro 处理时，应用不读取触控笔的悬停位置，悬停轨迹不会连进笔迹；抬笔事件丢失时也会自动收笔；n、u、h、a 折回处和 s 弯道上压力一下变轻不会断笔，i 的点也不会连到竖上。按 1 代处理时，触控笔事件原样交给各书写界面，与 #18 之前相同，快写、轻写不会断笔。“自动检测”在本机见过触控笔悬停后按 Pro 处理，否则按 1 代处理。

GitHub Actions 在同仓库 PR 和 `main` 更新后自动构建。默认分支的 `Sign APK` workflow 下载构建产物、核对包名和版本，并使用长期 CI 密钥签名。可在 **Actions → Sign APK → Artifacts** 获取 `math-reader-boox-1.0.2-ci.*`。

`versionCode` 随 `Build APK` workflow run 自动递增，版本号基数保存在仓库变量 `APK_VERSION_CODE_BASE`。不要降低该变量；重建 workflow 导致 run number 重新计数时，应先提高基数。

本仓库（math-reader-claude）复制自 math-reader-boox，run number 从 1 重新计数。未设置 `APK_VERSION_CODE_BASE` 时工作流使用默认基数 150400，构建出的 versionCode 高于 math-reader-boox 的 1.0.2-ci.304.1（150401）；未设置 `APK_SIGNING_CERT_SHA256` 时使用 math-reader-boox 的签名证书指纹 `3CD2D6EAB2C5E17B1B947A929C274B1BE40C3C13FA9E58F8F5A64D26FEA2DB94`。签名还需要在本仓库添加与 math-reader-boox 相同的 Secrets `APK_SIGNING_KEYSTORE_BASE64` 和 `APK_SIGNING_PASSWORD`，这样新 APK 可以直接覆盖安装原应用。

本地构建需要 Android SDK，并能访问 `repo.boox.com`：

```bash
./gradlew assembleDebug
# app/build/outputs/apk/debug/app-debug.apk
```

从 2026-07-16 之前的临时 debug 签名 APK 迁移时，需先导出/同步数据，卸载旧版，再安装一次稳定签名版。CI 签名密钥不得删除或替换，否则无法继续覆盖更新已安装 APK。

### 同步上游 Math Reader

`manifest.json`、`sw.js` 和图标可直接覆盖；`index.html` 带有阅读器画笔/套索本地补丁，不能整文件覆盖，需手动合并并保留下列补丁点：

```bash
cp ../math-reader/{manifest.json,sw.js,icon-infinity-white.svg} \
   app/src/main/assets/www/
# index.html 手动 diff 合并，勿覆盖
```

相关标识符包括：`booxReaderIsPen`、`bindEinkReaderTapZone`、`einkPageTurnByClientX`、`einkHandleReaderTap`、`buildReaderTextLayer`、`attachReaderTextLayerInput`、`applyReaderInputMode`、`clearReaderTextSelection`、`einkSelect*`、`einkCropPageRegion`、`askAIAboutReaderSelection`、`addDocAiComment`、`renderPageNoteMarkers`，以及 `.reader-text-layer`、`.ai-marker`、`.ai-bubble`、`.eink-select-overlay` 和 `#readerSelectionMenu`。

`boox-pen.js` 依赖的主要画布约定：

| 画布 | 选择器 | 橡皮按钮 / 切换函数 |
|---|---|---|
| 习题作答 | `#exerciseDoingCanvas` | `#exEraserBtn` / `toggleExEraser()` |
| 笔记复习 Quiz | `#nbQuizFsCanvas` | `#qzEraserBtn` / `toggleQzEraser()` |
| PDF 批注 | `.annotation-canvas` | `#readerEraserBtn` / `toggleReaderEraser()` |
| 草稿纸 | `#draftCanvas`、`#lectureDraftCanvas` | — |
| 讲义画笔 | `#lectureDrawCanvas` | — |

### 关键文件

- `app/src/main/java/com/mathreader/boox/MainActivity.java` — WebView 壳、文件选择、下载、录音与触控笔工具类型上报
- `app/src/main/java/com/mathreader/boox/BooxPenBridge.java` — `TouchHelper` 封装和 JS 桥
- `app/src/main/assets/boox-pen.js` — 画布探测、原生笔迹回放和触控笔检测
- `app/src/main/assets/www/` — 当前 Math Reader 页面资源
