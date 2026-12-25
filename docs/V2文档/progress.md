# Mewse V2 开发进度

> 本文件追踪 V2 各阶段的实际交付与验收状态，要求与代码实现及验证结果严格一致。

---

## 阶段总览

| 阶段 | 目标范围 | 状态 | 完成日期 |
| :--- | :--- | :--- | :--- |
| 阶段一：设定台（Studio） | 世界书 · 人物卡与关系网 · 大纲与多时间线 · 正文轻联动 · 三端流转与云同步 | **已完成并验收** | 2026-12-01 |
| 阶段二：手账与修稿辅助 | 专属主题右键菜单 · 右侧手账（批注/伏笔/灵感/体检）· 作者的话 · 草稿箱聚焦 · 设定改名与出场反查 | **已完成并验收** | 2026-12-03 |
| 阶段三：写作辅助与个人素材沉淀 | 统一入口「锦囊」· 锦囊妙计（词语/句子/段落/灵感）· 书架每日一句 · 描法词典 · 织意寻词（本地离线据意查词与一键下载）· 三面板统一三态窗口 | **已完成并验收** | 2026-12-25 |
| 阶段三增补：织意寻词 | 锦囊第三页签「织意寻词」· Level 1 外置离线包与懒加载 · 精确命中置顶释义（含拼音/出处）· 分组语义联想 | **已完成核心接入与编译验证** | 2026-12-11 |

---

## 阶段一：设定台（Studio）交付清单

### 1. Rust 领域内核（`crates/mewse-core`）

- **作品级设定数据与原子持久化**（`crates/mewse-core/src/studio/`）
  - `types.rs` / `frontmatter.rs`：世界书分类与词条（`world/categories.json`、`world/entries/*.md`）、人物档案与关系网（`characters/items/*.md`、`characters/graph.json`）、全书总纲、自由剧情节点与多时间轴（`plot/master_outline.md`、`plot/beats.json`、`plot/timelines.json`）。单条目采用 YAML Frontmatter（JSON 编码保证特殊字符与多行安全往返）+ Markdown 正文，互删走直删、不进入 180 天正文回收站。
  - `store.rs`：`StudioCoordinator` 按作品粒度加锁，所有写入经 `fs::atomic_write`，校验 ID 防止路径穿越；旧 V1 作品不含 `_worldbook/` 时惰性读取默认结构而不污染原作品目录。支持分类删前迁移/连带删除、人物删除自动级联清理画布节点与关联边。
- **全局窗口偏好持久化**（`crates/mewse-core/src/config/app.rs`）
  - 在 `AppConfig` 中扩展 `studio_prefs: StudioPrefs`（形态、上次非全屏态、停靠侧与宽度比例、独立窗几何位置与置顶状态、当前页签与子视图、正文词条识别开关），兼容旧配置文件字段缺失与数值区间钳位。
- **三向云同步与冲突保护**（`crates/mewse-core/src/sync/engine.rs`、`resolve.rs`）
  - 完成 Phase B4 `_worldbook/**` 双向同步：支持本地/云端直删意图传播、单端增量拉取与推送；双端分叉修改时生成设定冲突项交由仲裁，并在落盘前将未采纳一方备份至 `_meta/worldbook_conflicts/`。
  - 优化 `run_sync_with_target`：Phase B 无变更时跳过逐书重复清单重扫，保障百万字书库（550 章）云同步空检延迟稳定维持在 800ms 预算内。
- **核心集成测试**（`crates/mewse-core/tests/v2_studio.rs`）
  - 覆盖设定台全模块 CRUD、惰性加载不污染正文 `.txt`、删除人物级联清理、直删传播、双端冲突备份与仲裁。
- **拖拽停靠热区内核**（`crates/mewse-core/src/studio/dock.rs`）
  - 提供与前端同源的物理像素全窗停靠热区判定（覆盖左目录与左上/右上顶栏、外缘 16px 贴边容差、顶部中央独占主画布、窄窗口自动折叠目录与阻塞保护），并附带多 DPI 单元测试。

### 2. Tauri 桌面壳（`src-tauri`）

- **窗口与 IPC 层**（`src-tauri/src/studio_ipc.rs`、`lib.rs`、`ipc.rs`、`editor_ipc.rs`、`capabilities/default.json`）
  - 注册 23 个设定台数据与跨窗拖拽控制 IPC 命令（新增舞台边界同步、跨窗拖拽会话及实时预览回传、停靠模式即时落盘、八向边缘原生缩放、独立窗最大化切换）。
  - 系统级 `studio` 独立悬浮窗（`?window=studio`）采用无系统边框单顶栏（`decorations(false)` + `shadow(true)`），支持多显示器可见区域越界兜底回正、指针位置锚定弹出（含副屏）、跨窗拖拽持续 rAF 驱动与悬浮窗自身停靠反馈、置顶控制与几何位置持久化。

### 3. 前端工作台、设定台与正文轻联动（`src/`）

- **契约与状态管理**
  - `src/types/ipc.ts`、`src/services/ipc.ts`、`src/services/demo.ts`、`src/stores/studio.ts`、`src/utils/studioDock.ts`：对齐前后端强类型契约、同源全窗停靠热区判定、50/50 默认分屏比例及浏览器预览持久化，提供按资源键防抖合批自动保存、结构操作即时落盘与切书/关窗强刷盘，以及记忆化词典构建器。
- **工作台接入、VS Code 风格拖拽停靠与极简标题栏**
  - 顶栏单入口 **「设定台」**（快捷键 `Ctrl/Cmd + Shift + D`，未分屏时亦可直接按住按钮拖入左/右分屏或独占画布）；设定台顶栏采用极简设计（左侧轻量握把 `GripVertical`、右侧仅保留保存指示 + 置顶（仅悬浮态） + 关闭 `×`，移除冗余布局切换图标）。
  - 拖拽顶栏或入口按钮进入主窗口左右边缘热区（含左上/右上区域）或顶部中央热区时实时亮起精准贴齐分隔线的半透明预览蒙层与居中提示（`studio-dock-overlay.tsx`），松手即吸附切换停靠分屏或独占主画布；拖至中央安全区或主窗口外（含副屏）即保持或弹出为独立悬浮窗；支持 `Esc` 取消复位、双击顶栏最大化/还原（独立窗占满当前显示器，主窗内切换独占/还原）；专注模式（`F11`）自动隐退并在退出（`Esc`）时精准还原。
  - `src/components/studio/studio-panel.tsx`、`src/pages/studio-window-page.tsx`、`src/styles/app.css`：基于 `@container studio` 实现容器宽度自适应，独立窗补齐八向边缘透明缩放热区与无边框单顶栏。
- **三大功能模块**
  - **世界书**（`world-tab.tsx`）：自由分类增删改与拖拽排序、删除非空分类二次迁移/清理确认、关键词检索与分类筛选、标签 Chip 输入与 Markdown 预览编辑。
  - **人物卡与关系网**（`character-tab.tsx`、`character-graph.tsx`）：无头像轻量人物档案、自由扩展属性键值对；SVG/HTML 交互式关系画布（节点拖拽持久化、句柄/点击连线、单双向边与贝塞尔曲线避让、缩放平移复位、关系编辑浮层）。
  - **大纲与时间线**（`plot-tab.tsx`）：完全解耦于左侧正文卷章树，提供全书总纲 Markdown、可拖拽/勾选完成的自由剧情节点，以及多时间轴切换与事件节点排序。
- **正文轻联动**
  - `src/editor/extensions/entityHighlight.ts`、`src/editor/extensions/slots/`、`src/components/workbench/entity-hover-card.tsx`、`src/components/workbench/editor-pane.tsx`：纯 ProseMirror `Decoration` 视觉高亮（`WeakMap` 段落级 O(1) 缓存、可随时关闭、专注模式自动退避、绝不改动底层 `.txt`）；词条悬停速览浮卡支持一键跳转设定台详情；正文划词气泡支持快捷「收录至世界书」与「新建人物卡」。

---

## 本阶段验证结果

1. **Rust 核心与工作区静态检查**
   - `cargo fmt --all -- --check`：通过
   - `cargo clippy --workspace --all-targets -- -D warnings`：零告警通过
   - `cargo test -p mewse-core`：全部通过
     - 核心单元测试：171 passed, 0 failed（含 `studio::dock` 多 DPI 与窄窗热区单测）
     - 集成测试：`m1_lifecycle` (4)、`m2_workbench` (3)、`m3_editor_pipeline` (1)、`m5_stress_and_wps` (2)、`m5_sync_and_watcher` (3)、`v2_studio` (1) 全部通过
2. **前端类型、构建与单元测试**
   - `pnpm typecheck`：通过
   - `pnpm build`：通过（2366 modules transformed）
   - `pnpm test`：17 个测试文件、81 项测试全部通过（含 `studioDock.test.ts`、`entityHighlight.test.ts`、`markdown.test.ts`、`studioStore.test.ts`）
3. **无头 Chrome 逐屏交互自检**
   - `scripts/ui-check-v2-s1.mjs`：15 项断言全部 `[PASS]`（极简标题栏校验、悬浮窗拖至右边缘出现「停靠至右侧」预览并吸附、右停靠拖至左边缘切左停靠、左停靠拖至顶部中央进入独占主画布、`F11`/`Esc` 专注模式还原、独占态双击顶栏还原停靠、停靠态拖至中央安全区回归悬浮窗、冷月海港暗色主题巡检、0 控制台/运行时报错），并留存 `v2-s1-dock-preview.png` 等全套视觉截图。


---

## 阶段二：手账与修稿辅助（已完成并验收）

| 步骤 | 阶段名称 | 状态 | 完成日期 |
| :--- | :--- | :--- | :--- |
| **S2-1** | UI 原型改造与视觉定稿 | **已完成并经用户确认放行** | 2026-12-02 |
| **S2-2** | 数据底座、右键菜单、「手账」容器、「作者的话」与「草稿箱/灵感」 | **已完成并验证** | 2026-12-02 |
| **S2-3** | 正文软锚定引擎、轻量化批注（含脂批）与伏笔同线串联 | **已完成并验证** | 2026-12-02 |
| **S2-4** | 纯本地写作体检、设定联动反查、云端双向同步与封版验收 | **已完成并验证** | 2026-12-03 |

### S2-1：UI 原型改造与视觉定稿（已完成）

- **交互原型重构**（`docs/V2文档/prototype/index.html`、`styles.css`、`app.js`）
  - **顶栏、草稿箱与手账边栏**：顶栏紧邻「设定台」新增唯一「手账」入口（含未解决 `待修`/`待查` 轻量状态点，严格排除 `脂批`）；左侧目录顶部聚焦为「草稿箱」；右侧搭建推挤式可拖拽调宽「手账」面板，涵盖 `批注`（`本章` ↔ `全书待办`）、`伏笔`（三态筛选、暗线分组、卷章足迹链）、`灵感`（回车速记、置顶、标签筛选、勾选归拢折叠）与 `体检`（对话占比、段长与超长段落定位、字数波动图、剔除专名/虚词的高频用词提取与高亮定位）四页签。
  - **专属主题右键菜单与四层正文装饰**：彻底移除原自动划词浮条，全面拦截原生右键并按「命中已有标记（顶部优先） / 有选区 / 无选区光标处」动态呈献；实现对话前景色、设定词虚/点下划线、三类批注柔底纹与三态伏笔暗线/句尾微缩签章（`◆`/`◇`/`•`）四层正交渲染；实现零占位章末「作者的话」、复制/导出防社死轻提醒，以及设定台内嵌「全书出场反查 + 快照护航改名批量替换预览弹窗」。
  - **6 套护眼主题专属色板**：为旧日书店（`paper`）、晴日明窗（`white`）、林荫小道（`green`）、冷月海港（`dark`）、琥珀书房（`rain`）、午夜剧场（`theater`）逐套定制批注三类与伏笔三态底色、暗线及标签色板；验证悬浮「设定台」与「手账」同开、窄窗口自动折叠目录树及 `F11` / `Esc` 专注模式精准还原。
- **阶段二文档同步**（`docs/V2文档/阶段二-需求分析.md`、`阶段二-开发计划.md`、`需求概览.md`、`progress.md`）
  - 统一将「闪记 / 灵感与闪记」更名聚焦为「灵感」，精简去除「插正文 / 转草稿」入口，并将「批注与伏笔底色随 6 套主题专属调色」固化为验收约束。

### S2-1 验证结果

- **无头 Chrome 逐屏与全主题回归自检**：21 项核心交互与状态断言全部 `[PASS]`，**0 控制台报错、0 运行时异常**；已人工逐图复查全部 6 套护眼主题及「灵感」页签、右键菜单、伏笔足迹链、体检高亮、设定改名预览弹窗截图，经用户确认放行并完成提交（`07a2350`）。

### S2-2：数据底座、专属右键菜单、「手账」容器、「作者的话」与「草稿箱/灵感」（已完成）

- **Rust 内核底座与全局配置**（`crates/mewse-core`）
  - 新增 `crates/mewse-core/src/journal/`（`types.rs`、`store.rs`、`mod.rs`）：实现按 `(workspaceRoot, bookId)` 串行加锁的 `JournalCoordinator`、`_journal/` 目录惰性读取（旧作品零磁盘污染）、`fs::atomic_write` + `EchoGuard` 原子落盘、`validate_journal_id` 路径穿越校验，覆盖 `annotations.json`、`foreshadows.json`、`notes.json`、`chapters/<docId>.json`（承载 `authorNote` 并预留 V3 `chapterSummary` 槽位）及 `check_prefs.json`。
  - 在 `book/meta.rs`、`book/mod.rs`、`book/library.rs`、`watcher/mod.rs` 注册并隔离 `JOURNAL_DIR_NAME`（`_journal`），保持 `DRAFTS_DIR_NAME`（`00_灵感与草稿箱`）物理向后兼容。
  - 在 `config/app.rs` 扩展 `JournalPrefs`（`open`、`width` 钳位 `[280, 480]`、`activeTab`、`showAnnotations`、`showForeshadows`），兼容旧版 `app_config.json` 字段缺失。
  - 在 `export/mod.rs` 扩展 `ExportChapterInput` 与 `append_author_note` 支持导出副本可选附带「作者的话」，并严格保证回执 `word_count` 只统计纯正文。
- **Tauri IPC 与前端状态契约**（`src-tauri/src/journal_ipc.rs`、`lib.rs`、`src/types/ipc.ts`、`src/services/ipc.ts`、`src/services/demo.ts`、`src/stores/journal.ts`）
  - 注册 7 个手账与偏好 IPC 命令，对齐前端强类型契约与浏览器预览模式 `localStorage` 持久化；在 `useJournalStore` 中实现 350ms 防抖写盘、结构操作即时落盘与切章/关书/关窗强刷盘。
  - 将 S2-1 定稿的 6 套护眼主题专属阶段二色板完整同步至 `src/styles/tokens.css`。
- **专属主题右键菜单与划词浮条下线**（`src/components/workbench/editor-context-menu.tsx`、`editor-pane.tsx`、`workbench-page.tsx`）
  - 下线阶段一自动弹出的 `BubbleMenuSlot` 划词气泡；全面接管编辑器与工作台右键事件，屏蔽原生白色菜单（保留 `F12`）。
  - 自绘主题适配右键菜单支持「命中设定词顶部快捷项 / 有选区创作+编辑组 / 无选区光标处创作+编辑组 / 专注模式基础编辑组」，右键纯文本粘贴复用 `purifyPastedLines` + `buildPastedSlice`，场景分割线复用 `sceneDivider` schema。
- **右侧「手账」容器、「作者的话」与「草稿箱/灵感」闭环**（`src/components/journal/`、`src/components/workbench/author-note-card.tsx`、`export-chapter-modal.tsx`、`src/utils/journalLayout.ts`）
  - 顶栏紧邻「设定台」新增「手账」入口（快捷键 `Ctrl/Cmd + Shift + J`，含排除 `脂批` 的未解决待办状态点）；右侧推挤式可调宽边栏接入 `evaluateJournalSpace` 窄窗口自动折叠目录与最小主画布防挤压守卫，支持 `F11`/`Esc` 专注模式精准隐退与还原。
  - 交付「灵感」页签闭环（回车速记带中文 IME 防误触、`#标签` 提取筛选、置顶排序、勾选已使用自动归拢折叠与删除）。
  - 交付零占位章末「作者的话」卡片与导出联动（「单独复制作者的话」及默认不勾选的可选附带导出），并将 UI 层「灵感与草稿箱」统一更名聚焦为「草稿箱」。

### S2-2 验证结果

1. **Rust 格式化、静态检查与测试**
   - `cargo fmt --all -- --check`：通过
   - `cargo clippy --workspace --all-targets -- -D warnings`：零告警通过
   - `cargo test -p mewse-core`：全部通过（177 个单元测试 + `m1_lifecycle` 4、`m2_workbench` 3、`m3_editor_pipeline` 1、`m5_stress_and_wps` 2、`m5_sync_and_watcher` 3、`v2_studio` 1 均全绿）
2. **前端类型、构建与单元测试**
   - `pnpm typecheck`：通过
   - `pnpm build`：通过（2372 modules transformed）
   - `pnpm test`：19 个测试文件、89 项测试全部通过（新增 `journalStore.test.ts`、`journalLayout.test.ts` 及 `publishFormat.test.ts` 作话用例）

---

### S2-3：正文软锚定引擎、轻量化批注（含脂批）与伏笔同线串联（已完成）

- **通用正文软锚定引擎**（`src/editor/softAnchor.ts`）
  - 统一采用纯文本（`\n` 分隔）UTF-16 偏移 `[start, end)` 持久化存储，实现 `TextAnchor` 与 ProseMirror 位置的双向转换（`WeakMap` 节点级坐标表缓存），严守底层 `.txt` 字节零污染；
  - 支持编辑态随 ProseMirror `Transaction` 实时增量映射（前文增删顺滑平移、局部改写同步更新摘录、整段或全选区删除时保留原 `quote` / `prefix` / `suffix` 快照置 `orphaned = true`），以及重开/外部改写后的精确区间 → 前后文指纹消歧 → bigram 模糊重吸附与撤销自动恢复。
- **四层正交正文装饰与设置独立开关**（`src/editor/extensions/journalHighlight.ts`、`createEditor.ts`、`app.css`、`settings-drawer.tsx`）
  - 交付 Layer 3 批注视觉装饰（划词三色柔底纹 `.mewse-ann-mark` + 整段左侧竖线 `.mewse-para-ann`，已解决即完全不出现在正文）与 Layer 4 伏笔视觉装饰（三态底色暗线 `.mewse-fs-mark` + 句尾微缩签章 `◆`/`◇`/`•`）；与对话前景色、设定词虚/点下划线四层正交不浑浊；
  - 在设置抽屉「写作辅助」接入「正文显示批注标记」「正文显示伏笔标记」独立开关及重置还原，支持 `F11` 专注模式自动隐退、`Esc` 精确还原。
- **轻量化批注闭环与防社死轻提醒**（`annotation-popover.tsx`、`annotations-tab.tsx`、`export-chapter-modal.tsx`、`workbench-page.tsx`、`toaster.tsx`）
  - 激活右键菜单与快捷键（`Ctrl/Cmd + Alt + M`）原位创建/编辑浮卡，支持 `待修` / `待查` / `脂批` 快速切换、游离态一键重锚定至当前选区；
  - 手账「批注」页签支持「本章（含脂批）」↔「全书待办（仅未解决 待修/待查）」切换、按类型筛选、原地编辑与跨章定位闪烁跳转（`src/utils/journalJump.ts`）；
  - 复制本章（含带跳转按钮的 `warning` Toast）与导出本章弹窗为未解决的 `待修`/`待查` 批注提供非阻塞式防社死轻提醒，严格排除 `脂批`。
- **伏笔管理与同线串联足迹链**（`foreshadow-popover.tsx`、`foreshadows-tab.tsx`、`src/utils/foreshadowChain.ts`）
  - 激活右键「埋为伏笔」与快捷键（`Ctrl + Alt + F` / macOS `Ctrl + Option + F`）原位浮卡，支持极简新建（仅标题必填）、挂接已有伏笔（`埋设`/`铺垫`/`回收`）及 `未回收` 遇 `回收` 锚点时便捷询问一键标为 `已回收`；
  - 手账「伏笔」页签支持宏观伏笔备忘新建、关键词搜索、三态筛选、「按暗线」分组与展开查看随当前 `BookTree` 目录动态排序串联的足迹链、相邻章距及「已跨 N 章未回收」提示。
- **右键上下文快捷项补齐与预览数据**（`editor-context-menu.tsx`、`editor-pane.tsx`、`src/services/demo.ts`）
  - 右键命中批注、伏笔或设定词区间时菜单顶部优先露出快捷查看/解决/定位操作；同步在 `demoJournalData` 预置批注与跨章伏笔示例。
  - 批注「解决」语义收敛为**不可逆终态**（2026-12-02 需求调整）：下线「重新打开此批注 / 重开」入口，`useJournalStore.toggleAnnotationResolved` 替换为幂等的 `resolveAnnotation`，`updateAnnotation` 亦不再允许把已解决批注改回未解决；已解决批注在右键菜单、原位浮卡与手账批注卡片中均不再显示解决控件。
  - 同步收净已解决批注在正文中的视觉残留：`buildJournalDecorations` 直接跳过已解决的行动型批注，不再生成任何 `.mewse-ann-mark` / `.mewse-para-ann` 节点，因此正文既无底色、下划线、竖线等痕迹，也不会被点击命中弹出浮卡；同时移除已失效的 `[data-ann-resolved='true']` 样式规则，历史记录仅保留在手账台账中。

### S2-3 验证结果

1. **前端类型、构建与单元测试**
   - `pnpm typecheck`：通过
   - `pnpm build`：通过（2380 modules transformed）
   - `pnpm test`：21 个测试文件、96 项测试全部通过（新增 `softAnchor.test.ts` 覆盖偏移往返、前文增删、整段删除游离与撤销重吸附、前后文消歧与万字单章四层装饰高速输入；`foreshadowChain.test.ts` 覆盖拆章调序动态重排与跨章计数；扩展 `journalStore.test.ts` 覆盖三类批注防社死过滤与伏笔回收闭环）
2. **Rust 核心与集成测试**
   - `cargo test -p mewse-core`：全部通过（177 个单元测试 + 14 项集成测试全绿）

---

### S2-4：纯本地写作体检、设定联动反查、云端双向同步与封版验收（已完成）

- **纯本地写作体检统计引擎**（`crates/mewse-core/src/journal/check.rs`）
  - 节奏指标：对话占比复用 V1 闭合中文引号口径（`“……”` / `「……」`，段末未闭合前引号整段舍弃、绝不向后渗透）、平均与最长段长、超长段落（≥100 字）定位，严格剔除空行与独占行 `---` 场景分割线，段落序号沿用原始行索引以便前端直接定位；
  - 章节字数波动：按卷章顺序输出尾部 12 章序列，草稿箱单列 `草稿` 标签；
  - 高频词提取：枚举 2–4 字邻接子串 → 停用词/边缘助词残片过滤 → **长词包裹去残片**（短词被更高频长词包裹且频次接近时剔除）→ 自动排除本书 `_worldbook/` 世界书词条与人物姓名/别名 → 支持作品级「忽略此词」持久化；
  - 支持 `CheckTextOverride` 内存正文覆盖，保证边写边看即时准确；正文零写入。
- **设定全书出场反查与快照护航批量改名**（`crates/mewse-core/src/studio/occurrence.rs`）
  - 按卷章顺序扫描主名称与全部别名（按长度降序匹配，避免短别名切碎长词条），返回总次数、分章统计与上下文三段摘录（前后各 16/24 字），并给出段落序号与 UTF-16 偏移供跨章跳转；超过 300 条时以 `truncated` 明确告知被省略数量，绝不静默截断；
  - 批量改名三阶段执行：只读计算每章替换结果 → **为每一部受影响章节创建 `pre_revert` 历史快照** → 逐章 `atomic_write` 落盘（任一环节失败即整体中止）；支持 `RenameSelection` 逐条勾选排除，防误伤同字普通词汇；返回最新正文供前端热刷新已打开画布。
- **Phase B5 `_journal/**` 云双向同步**（`crates/mewse-core/src/sync/target.rs`、`engine.rs`、`resolve.rs`）
  - 新增 `SyncEntryKind::Journal` 白名单分类（仅同步 `_journal/` 下 `.json` 结构化元数据）；
  - 将 Phase B4 `_worldbook/**` 的三向哈希状态机抽为通用 `sync_metadata_dir`，`_worldbook` 与 `_journal` 共用：双端一致校准基线、单端改动增量推送/拉取、单端缺失传播直删、双端分叉生成冲突项；
  - 冲突仲裁按分类分发：`_journal/**` 冲突的未采纳一方备份至 `_meta/journal_conflicts/`，`docId` 前缀为 `journal:`，`location_label` 为「手账」；
  - 云端整库导入沿用统一白名单，自动涵盖 `_journal/**` 恢复范围；百万字空检延迟维持 553ms（预算 800ms）。
- **Tauri IPC 与前端契约**
  - 新增 `build_journal_check_report_cmd`、`locate_check_word_cmd`（`journal_ipc.rs`）与 `scan_studio_occurrences_cmd`、`apply_studio_rename_cmd`（`studio_ipc.rs`）并在 `lib.rs` 注册；
  - 对齐 `src/types/ipc.ts`（`CheckScope`、`CheckReport`、`OccurrenceReport`、`RenameApplyResult` 等）、`src/services/ipc.ts`、`src/services/demo.ts`（预览模式纯前端同口径实现，含 `demoCheckReport` / `demoOccurrences` / `demoApplyRename`）。
- **手账「体检」页签**（`src/components/journal/check-tab.tsx`、`src/stores/journal.ts`）
  - 本章 / 全书范围切换、三大节奏指标卡、近期章节字数波动极轻柱状图（点击跨章切换）、超长段落一键定位；
  - 高频词 Chip 列表（频次徽标 + 忽略按钮）、已忽略词恢复区；点击词语即联动正文 **Layer 5** 统一高亮；
  - `journalHighlight.ts` 扩展 Layer 5 装饰：`checkWord` 非空时在当前章全部出现处生成 `.mewse-check-hit`，专注模式自动退避，绝不写入 `.txt`。
- **设定台出场反查与改名预览**（`src/components/studio/studio-occurrence.tsx`）
  - 直接嵌入世界书词条与人物卡详情（不新增顶栏入口）：折叠式「全书出场反查」展示总次数、分章 Chip 与逐条上下文，点击跨章跳转；
  - 「全书改名替换」弹窗提供全部/叙述/对话筛选、全选当前列表、逐条取消勾选、已选计数与确认执行；执行前由内核逐章留存快照，成功后热刷新画布并提示「已在 N 章完成 M 处替换，历史快照已留存」。
- **演示数据增强**（`src/services/demo.ts`）
  - 为第 1/2/3/5 章补充差异化演示正文（均 ≥100 字，重复出现个人口头禅与设定专名），使预览态与无头自检可真实呈现节奏指标、高频词排除与反查/改名数据。

### S2-4 验证结果

1. **Rust 格式化、静态检查与测试**
   - `cargo fmt --all -- --check`：通过
   - `cargo clippy --workspace --all-targets -- -D warnings`：零告警通过
   - `cargo test -p mewse-core`：193 个单元测试全部通过（新增 `journal::check` 7 项、`studio::occurrence` 6 项）
   - 集成测试全绿：`v2_journal` 5 项（`_journal` 全量往返与旧作品零污染、体检节奏与高频词过滤、反查与快照护航改名、Phase B5 推送/拉取/直删/双端分叉冲突仲裁、云端整库导入恢复手账数据），以及既有 `m1_lifecycle` 4、`m2_workbench` 3、`m3_editor_pipeline` 1、`m5_stress_and_wps` 2、`m5_sync_and_watcher` 3、`v2_studio` 1
   - 百万字书库性能预算：`list_books=5ms`、`load_tree=12ms`、`search=48ms`、`sync_prescreen≈553ms`（预算 800ms），连续三次稳定达标
2. **前端类型、构建与单元测试**
   - `pnpm typecheck`：通过
   - `pnpm build`：通过
   - `pnpm test`：23 个测试文件、109 项测试全部通过（新增 `checkTab.test.ts` 覆盖对话识别口径、节奏指标、高频词去残片与专名排除、忽略词、UTF-16 定位与 Layer 5 正文高亮零污染）
3. **无头 Chrome 逐屏交互自检**（`scripts/ui-check-v2-s2.mjs`）
   - 21 项断言全部 `[PASS]`：体检四指标与波动图、高频词专名/虚词排除、点击词条正文高亮（3 处）与清除、忽略词持久化与恢复、全书范围切换、设定台出场反查展开与分章统计、改名预览 17 条命中逐条勾选、填写新名执行替换并关闭弹窗、6 套护眼主题巡检、0 控制台/运行时报错；
   - 留存 `v2-s2-check-chapter.png`、`v2-s2-check-word-highlight.png`、`v2-s2-check-book.png`、`v2-s2-studio-occurrence.png`、`v2-s2-rename-preview.png`、`v2-s2-rename-done.png`、`v2-s2-theme-dark.png`、`v2-s2-theme-theater.png` 全套视觉截图。

---

## 阶段三：写作辅助与个人素材沉淀（已完成并验收）

| 步骤 | 阶段名称 | 状态 | 完成日期 |
| :--- | :--- | :--- | :--- |
| **A1** | 书库级存储底座、28 条描法种子库与云端双向同步 | **已完成并验证** | 2026-12-03 |
| **A2** | 前端契约、Store 状态机、快捷键与预览演示数据 | **已完成并验证** | 2026-12-03 |
| **A3** | 书架「每日一句」、非遮罩「写作辅助」浮窗、全量自检与封版 | **已完成并验收** | 2026-12-03 |

### 阶段三交付清单

1. **Rust 领域内核与书库级原子持久化**（`crates/mewse-core/src/assistant/`）
   - `types.rs` / `presets.rs` / `store.rs` / `mod.rs`：实现书库级串行锁协调器 `AssistantCoordinator` 与 `_assistant/` 独立落盘布局（`pocket/{words,sentences,paragraphs,ideas}.json`、`techniques/{categories,items}.json`）；在 `book/meta.rs` 注册 `ASSISTANT_DIR_NAME` 至 `is_reserved_entry`，绝不被误扫描为作品，严守正文 `.txt`、字数统计与热力图零污染；
   - 固化确定性种子库（1 条默认金句 `seed-quote-001` 与提炼自《阶段三-描法词典参考库》的 7 大场景分类、28 条基础描写手法），采用「惰性读取内存种子 + 首次增删改落盘 + 空数组文件保留」机制，确保旧书库零污染、多端冷启动零冲突，且删除默认金句或预置词条后绝不静默复活；支持显式受二次确认保护的「恢复预置缺失词条」（绝不覆盖已改词条）；
   - 在 `config/workspace.rs` 扩展设备本地 `dailyQuote` 展示缓存，并在 `store.rs` 实现 `get_or_roll_daily_quote`（同日稳定、跨日切换、同日编辑实时同步、删后补抽、全删空返回 `None`）；预留 `SemanticCorpusDoc` / `build_semantic_corpus` 供后期「据意查词」Embedding 检索管线无缝接入；
   - 在 `config/app.rs` 扩展 `AssistantPrefs`（打开态、页签记忆、分类筛态与浮窗几何坐标宽高钳位），兼容旧配置文件字段缺失。
2. **书库级云双向同步与冲突保护**（`crates/mewse-core/src/sync/`）
   - `target.rs`、`engine.rs`、`resolve.rs`、`cloud_import.rs`：新增 `SyncEntryKind::Assistant` 同步分类与 `sync_workspace_assistant_dir` 状态机，支持 `_assistant/**` 跨设备推送、拉取与空库防复活传播；双端分叉生成 `SyncConflictItem`（`bookId: "__workspace__"`）并将未采纳一方备份至 `.mewse/assistant_conflicts/`；整库云导入同步恢复 `_assistant/**` 并自动建立同步基线，百万字书库空检仍稳定控制在 800ms 预算内。
3. **Tauri IPC 与前端状态/预览层**（`src-tauri/src/assistant_ipc.rs`、`src/stores/assistant.ts`、`src/services/`）
   - 新增并注册 10 个写作辅助 IPC 命令及 `assistant:sync-reloaded` 广播；每次写盘后自动登记 `SyncCoordinator` 并触发 3.5s 慢路径推送；在 `App.tsx` 关闭守卫与 `switchToWorkspace` 接入 `flushAllPending`；
   - 在 `src/services/assistant-presets.ts`、`ipc.ts`、`demo.ts` 提供与内核 1:1 同源的浏览器预览持久化模拟与自然日滚动逻辑；在 `src/utils/shortcuts.ts` 注册 `Ctrl/Cmd + Shift + A` 快捷键。
4. **书架「每日一句」与统一「写作辅助」非遮罩浮窗**（`src/components/assistant/`、`library-page.tsx`、`workbench-page.tsx`）
   - 书架首页顶栏与工作台顶栏各新增唯一总入口 **「写作辅助」**；书架首页呈现克制 **「每日一句」**（`daily-quote-card.tsx`），点击直达「写作辅助 → 锦囊（句子）」，句子库清空后自动零占位隐藏；
   - 交付页内非遮罩可拖拽/可缩放悬浮窗 `AssistantWindow`：工作台默认于右下偏中安全落位，无全屏遮罩不锁死编辑器焦点（支持边查词典边在正文续写、与「手账」「设定台」共存），进入专注模式（`F11`）自动隐退并由 `Esc` 精准还原；
   - 交付 `PocketTab`（`词语`/`句子`/`段落`/`灵感` 四类自主录入、跨分类调整、标签与关键词检索、纯文本一键复制、直删确认）与 `DictionaryTab`（`@container` 窄宽自适应、场景分类增删改调序及迁移确认、关键词实时检索、结构化扫读视图、示例复制、个人笔记、全量编辑删除及「恢复预置缺失」）；严格遵守无「据意查词」占位按钮、右键菜单纯净无收录至锦囊、全部下拉基于 `DropdownMenu` 及全量适配 6 套护眼主题规范。

### 阶段三验证结果

1. **Rust 格式化、静态检查与测试**
   - `cargo fmt --all -- --check`：通过
   - `cargo clippy --workspace --all-targets -- -D warnings`：零告警通过
   - `cargo test -p mewse-core`：200 个单元测试全部通过（新增 `assistant::store` 4 项、`book::meta::reserved_entries_are_not_books`、`config::app::assistant_prefs`、`config::workspace::daily_quote_cache`、`sync::target` 白名单用例）
   - 集成测试全绿：`v2_assistant` 5 项（惰性读取与书架隔离、每日一句同日/跨日/删改/删空隐退闭环、描法词典分类迁移与恢复预置不覆盖已改词条、`_assistant/**` 云同步推送/拉取/冲突仲裁/整库导入防复活、百万字空检 ≤ 800ms 性能预算），以及既有 `m1_lifecycle` 4、`m2_workbench` 3、`m3_editor_pipeline` 1、`m5_stress_and_wps` 2、`m5_sync_and_watcher` 3、`v2_studio` 1、`v2_journal` 5
2. **前端类型、构建与单元测试**
   - `pnpm typecheck`：通过
   - `pnpm build`：通过（2392 modules transformed）
   - `pnpm test`：24 个测试文件、114 项测试全部通过（新增 `assistantStore.test.ts` 5 项覆盖偏好钳位、快捷键、锦囊跨类与防复活、词典修改删除与安全恢复、书架每日一句跳转隔离）
3. **无头 Chrome 逐屏交互与六主题自检**（`scripts/ui-check-v2-s3.mjs`）
   - 23 项断言全部 `[PASS]`，**0 控制台/运行时报错**：覆盖书架默认金句展示与直达、无「据意查词」死按钮校验、锦囊新增词语、删光句子后每日一句零占位隐藏、描法词典 28 条预置呈现与检索、编辑个人笔记/删除/安全恢复、工作台开启浮窗直接向正文写稿、与「手账」「设定台」三窗共存、拖拽移动、右键菜单纯净、`F11`/`Esc` 专注模式精准还原以及全部 6 套护眼主题巡检；
   - 留存 `v2-s3-library-daily-quote.png`、`v2-s3-library-pocket.png`、`v2-s3-library-empty-quote.png`、`v2-s3-workbench-coexist.png`、`v2-s3-theme-dark.png`、`v2-s3-theme-theater.png` 视觉截图并通过人工逐图复查。

---

## V2 窗口形态统一优化（2026-12-04）

为消除「设定台（独立窗/分屏）」「手账（右侧抽屉）」「写作辅助（页内 DIV 浮窗）」三种窗口形态造成的交互割裂，按方案一完成窗口形态收敛：

- **工作台统一为右侧推挤式抽屉**：新建 [`src/components/assistant/assistant-panel.tsx`](../../src/components/assistant/assistant-panel.tsx)（`AssistantPanel`）与 [`src/stores/right-drawer.ts`](../../src/stores/right-drawer.ts)，彻底移除旧页内浮窗 `assistant-window.tsx`。工作台内「写作辅助」与「手账」共享右侧推挤式可调宽槽位、互斥切换，顶栏样式与收起按钮完全对齐，并复用 `evaluateJournalSpace` 窄窗口自动折叠左目录与最小写作区保护、分隔条调宽与 `F11` / `Esc` 专注模式退避还原。
- **书架页统一为居中模态弹窗**：`AssistantLibraryModal` 复用 `Modal` 在无正文编辑区的书架首页呈现宽敞居中工作空间；配合 `src/styles/app.css` 中的 `@container assistant (max-width: 580px)` 响应式表单网格与窄边距规则，确保描法词典与锦囊表单在窄抽屉与宽弹窗两种尺寸下均排版舒展。
- **配置契约平滑迁移**：更新 Rust `AssistantPrefs`（[`crates/mewse-core/src/config/app.rs`](../../crates/mewse-core/src/config/app.rs)）与前端 [`src/types/ipc.ts`](../../src/types/ipc.ts)、[`src/stores/assistant.ts`](../../src/stores/assistant.ts)、[`src/services/demo.ts`](../../src/services/demo.ts)、[`src/services/assistant-presets.ts`](../../src/services/assistant-presets.ts)，以 `width`（默认 `380`，钳位 `[320, 560]`）替代原浮窗坐标宽高字段，旧版 `app_config.json` 反序列化平滑忽略旧字段并自动补齐默认值；冷启动若旧配置同时打开两个右侧面板，自动收敛为仅保留手账开启。

### 优化后验证结果

1. **Rust 静态检查与核心测试**
   - `cargo fmt --all -- --check`：通过
   - `cargo clippy --workspace --all-targets -- -D warnings`：零告警通过
   - `cargo test -p mewse-core`：200 项单元测试 + 24 项集成测试（`m1_lifecycle` 4、`m2_workbench` 3、`m3_editor_pipeline` 1、`m5_stress_and_wps` 2、`m5_sync_and_watcher` 3、`v2_assistant` 5、`v2_journal` 5、`v2_studio` 1）全部通过
2. **前端类型、构建与单元测试**
   - `pnpm typecheck`：通过
   - `pnpm test`：24 个测试文件、116 项测试全部通过（更新 `assistantStore.test.ts` 与 `journalLayout.test.ts` 覆盖抽屉宽度钳位、空间守卫与互斥切换）
   - `pnpm build`：通过（2393 modules transformed）
3. **无头 Chrome 逐屏自检**（`scripts/ui-check-v2-s3.mjs`）
   - 25 项断言全部 `[PASS]`，**0 控制台/运行时报错**：覆盖书架居中弹窗、工作台非 `fixed` 右侧推挤抽屉与宽度拖拽调节、`手账 ↔ 写作辅助` 互斥切换、窄抽屉描法词典主从视图切换、与「设定台」独立窗共存、专注模式精准还原及 6 套主题巡检，并人工复核截图通过。

---

## 界面细节收敛（2026-12-04）

在窗口形态统一之后，针对顶栏信息密度与专注模式沉浸感做两处视觉收敛，未引入任何新业务能力。

### 一、写作辅助顶栏移除保存状态角标

[`src/components/assistant/assistant-panel.tsx`](../../src/components/assistant/assistant-panel.tsx) 顶栏原常驻渲染保存状态指示器（`--sync-ok` 绿 / `--sync-warn` 琥珀 / `--danger` 红三态）。抽屉形态下仅显示 6px 圆点且无文字，属于纯视觉噪音，故整体移除，顶栏右侧仅保留收起按钮。

保存失败仍由各操作 `catch` 分支的 `toast(describeError(err), 'danger')` 兜底，不会静默吞掉错误；`stores/assistant.ts` 中 `saveState` / `saveError` 字段保留未动。

### 二、工作台顶栏三个功能入口统一为纯图标按钮

「设定台」「手账」「写作辅助」原为图标 + 文字的胶囊按钮（`h-8 px-2.5 text-[12.5px]`），与相邻的导入、全书检索、分屏、排版、设置等 `size-8` 纯图标按钮混排，造成顶栏密度不一致。现统一为 `size-8` 纯图标按钮、图标放大至 `size-4`，激活态配色（`border-strong + tag-bg + tag-ink`）保持不变；书架页「写作辅助」入口同步统一。手账未处理批注圆点改为 `absolute right-1 top-1` 角标，避免与图标重叠。`aria-label`、`data-assistant-trigger` 与 `title` 快捷键提示全部保留，自检断言不受影响。

### 三、专注模式隐藏系统原生标题栏并精简顶部胶囊

专注模式（`F11`）下隐藏操作系统原生标题栏（含最小化、最大化、关闭三键），仅保留正文与顶部悬浮胶囊，沉浸感更强。

**胶囊内容精简**：`FocusTopBar` 原先承载本章查找、历史快照、导出本章、复制本章与退出入口，与专注模式「只剩写作」的语义冲突。现移除全部四个章节级功能按钮，仅保留「退出专注」以及因隐藏标题栏而必须补偿的最小化/关闭窗口控制。上述章节操作仍可通过既有快捷键（`Ctrl/Cmd + F` 查找、`Ctrl/Cmd + Shift + F` 全书检索等）在专注模式下使用，只是不再以图标形式常驻呈现。

- **Rust 侧**（[`src-tauri/src/ipc.rs`](../../src-tauri/src/ipc.rs)）：新增 `set_main_window_decorations`、`minimize_main_window`、`close_main_window` 三个命令，均仅对 `main` 窗口生效；关闭命令只触发 `close`，实际关闭仍由既有的 `CloseRequested` 守卫接管并转发前端强刷盘，与点击原生 `×` 同一条路径。
- **前端**（[`src/stores/workbench.ts`](../../src/stores/workbench.ts)）：`enterFocusMode` 下发隐藏、`exitFocusMode` 下发恢复，两条路径（按钮与 `F11`）共用同一入口。
- **兜底**：工作台页面卸载时无条件恢复标题栏，避免返回书架或切库后窗口永久失去系统级关闭入口。
- **补偿入口**：原生标题栏隐去后窗口无法拖动与关闭，顶部热区加挂 `data-tauri-drag-region` 承担拖动，悬浮胶囊内补入最小化与关闭按钮；`capabilities/default.json` 相应新增 `core:window:allow-start-dragging`（`core:default` 不含该权限，缺失会导致拖拽静默失效）。

### 验证结果

- `pnpm typecheck`：通过
- `pnpm test`：25 个测试文件、122 项测试全部通过（新增 `focusModeDecorations.test.ts` 4 项，锁定进入隐藏、退出恢复、重复进入不重复下发、未进入时退出不下发、`F11` 切换成对下发）
- `cargo check -p mewse`：通过（隔离 `CARGO_TARGET_DIR` 避免干扰运行中的开发实例）

---

## 缺陷修复：移除「作者的话」后重开作品复活（2026-12-04）

### 症状

在章节正文末尾移除「作者的话」后返回书架，重新打开同一部作品，被移除的作话重新出现。

### 根因

「作者的话」独立落盘于 `_journal/chapters/<docId>.json`（`authorNote` 字段）。该文件同时受两条链路影响，缺陷由两条链路叠加造成：

1. **同步层未登记主动删除（主因）**
   核心层 `save_chapter_meta` 在作话与章节总结均为空时直删该 JSON 文件，并在 `JournalMutationOutcome.deleted_rel_paths` 中返回被删路径。但宿主命令 `save_chapter_journal_meta_cmd` 只取用了 `outcome.data`，把 `deleted_rel_paths` 直接丢弃，未登记进 `SyncQueue.intentional_deletes`。
   `sync_metadata_dir` 的 `(本地缺失, 云端存在)` 分支仅凭 `intentional_deletes` 判定是否为主动删除：未登记时该分支把文件当作「云端独有」直接 `atomic_write` 拉回本地。同时 `push_pending_fast` 因队列为空直接跳过同步，导致删除从未传播到云端，下次打开作品触发云端预检时作话必然复活。
   现场证据：`测试3/_journal/chapters/doc-12274e40.json` 内容中 `updatedAt` 仍为插入时刻，而文件创建/修改时间为后续时间，即由同步拉取而非应用写盘产生。

2. **前端提交竞态（放大因素）**
   `removeAuthorNote` 先清除 `author-note:<docId>` 定时器再提交 `null`，但输入框失焦触发的 `flushAllPending` 可能让已排队或在途的旧值任务晚于删除落盘，把刚删掉的文件重新建出来。

### 修复

- **宿主层**（[`src-tauri/src/journal_ipc.rs`](../../src-tauri/src/journal_ipc.rs)）：命令新增 `AppHandle` 参数；当 `outcome.deleted_rel_paths` 非空时，在 `SyncCoordinator::with_lock` 内加载 `sync_queue.json`，逐条 `mark_intentional_delete` 后回写，再 `record_book_activity` 并调度 `schedule_slow_sync`，使直删同步传播至云端。
- **前端 Store**（[`src/stores/journal.ts`](../../src/stores/journal.ts)）：`commitAuthorNoteNow` 增加两道有效性校验——落盘前比对内存中的 `authorNote` 与本次提交值，不一致即丢弃过期写入；落盘完成后若内存值已被更新则跳过服务端结果回灌，避免较早的落盘结果覆盖较新的内存状态。

### 验证结果

- `cargo test -p mewse-core`：200 项单元测试 + 25 项集成测试全部通过；`v2_journal` 由 5 项增至 6 项
- 新增回归测试 `v2s24_removed_author_note_is_not_restored_by_sync`：覆盖「作话上云 → 移除直删 → 登记后同步 → 云端直删 → 重复同步不复活」全链路。已做反向验证：注释掉 `record_intentional_delete` 后该用例精确失败于「作话被拉回」断言，证明其确实守住本缺陷
- 新增前端用例：覆盖「移除后 `flushAllPending` 不得写回作话，且重新加载作品后作话仍为空」
- `cargo clippy -p mewse-core --all-targets`、`cargo clippy -p mewse --all-targets`：零告警
- `cargo fmt --all -- --check`：通过
- `pnpm typecheck`：通过
- `pnpm test`：25 个测试文件、123 项测试全部通过

---

## 命名调整：总入口改为「锦囊」、素材页签改为「锦囊妙计」（2026-12-04）

为提升命名辨识度并消解「写作辅助」「锦囊」两层称谓的混淆，对界面文案做一次层级重命名。**本次仅调整用户可见文案与对应注释，代码标识符、组件文件名、TS 类型与磁盘目录结构全部保持不变**，旧书库与云备份数据零影响。

| 层级 | 原命名 | 新命名 |
| :--- | :--- | :--- |
| 书架顶栏与工作台顶栏统一总入口 | 写作辅助 | **锦囊** |
| 抽屉/弹窗内部的素材沉淀页签 | 锦囊 | **锦囊妙计** |

同步调整范围：

- **顶栏与抽屉**：[workbench-page.tsx](../../src/pages/workbench-page.tsx)、[library-page.tsx](../../src/pages/library-page.tsx) 的 	itle 与 ria-label，以及抽屉宽度调节、互斥提示中的条目名称。
- **面板本体**：[ssistant-panel.tsx](../../src/components/assistant/assistant-panel.tsx) 的品牌标题、ria-label、页签注册表、收起/关闭按钮文案与 ModalTitle。
- **页签与确认弹窗**：[pocket-tab.tsx](../../src/components/assistant/pocket-tab.tsx) 的 toast、分类与检索 ria-label、空态文案；[ssistant-confirm-modal.tsx](../../src/components/assistant/assistant-confirm-modal.tsx) 的删除确认标题与成功提示。
- **书架每日一句与设置**：[daily-quote-card.tsx](../../src/components/assistant/daily-quote-card.tsx) 的直达提示；[settings-drawer.tsx](../../src/components/workbench/settings-drawer.tsx) 的分组标题。
- **同步冲突提示**：[conflict-modal.tsx](../../src/components/sync/conflict-modal.tsx) 的数据对象称谓。
- **自检脚本**：[scripts/ui-check-v2-s3.mjs](../../scripts/ui-check-v2-s3.mjs) 中依赖 ria-label 的选择器与断言描述同步更新。

**保持不变**：_assistant/pocket/*.json 磁盘路径、AssistantPanel / PocketTab 等组件名、AssistantTab / AssistantPrefs 等类型名、useAssistantStore 及其字段。

### 验证结果

- pnpm typecheck：通过
- pnpm test：25 个测试文件、123 项测试全部通过

---

## 「织意寻词」接入交付（2026-12-11）

在「锦囊」既有的 `锦囊妙计` 与 `描法词典` 之上，正式落地 **「织意寻词」** 本地离线据意查词与精确释义能力，保持主安装包轻量与书库同步隔离。

### 交付内容

1. **升级 `MWRDIDX3` 索引与标准离线资源包**（`experiments/reverse-dict-mvp/src/corpus.rs`、`index.rs`）
   - 成语词条增补 `pinyin` 与 `derivation`（自动清洗 `"无"` 为空串），索引头升级为 `MWRDIDX3`；
   - 复用既有向量缓存生成 54,909 条词（26,012 成语 + 28,897 词语，44.10 MB `mewse-rdict.bin`），连同 `BAAI/bge-small-zh-v1.5`（`model.safetensors` / `config.json` / `tokenizer.json`）组成 4 文件离线资源包。
2. **Rust 领域内核**（[`crates/mewse-core/src/semantic/`](../../crates/mewse-core/src/semantic/mod.rs)、[`config/app.rs`](../../crates/mewse-core/src/config/app.rs)）
   - 在严格遵守 `#![forbid(unsafe_code)]` 与零 `unwrap()` 的前提下，通过 `candle`（`VarBuilder::from_buffered_safetensors`）+ `tokenizers` + `rayon` 实现纯安全本地 `BgeEncoder`、`SemanticIndex` 与 `SemanticCoordinator`；
   - 实现双轨检索：输入恰好命中词库时返回置顶释义（词头、类别、成语拼音、释义、成语出处），并自动以 `core_desc` 单次编码展开分组联想（排除自身）；未命中时直接按 `成语` / `词语` 分组返回语义联想（MMR 多样性去重）；
   - 实现轻量化头部校验 `inspect_index_header` 与目录导入 `import_pack`（支持扁平或嵌套布局、校验 `MWRDIDX3` 魔数后原子替换写入 Level 1 目录，并重置缓存引擎）；
   - `AssistantPrefs::normalized` 扩展放行 `"semantic"` 页签记忆。
3. **Tauri 桌面壳 IPC**（[`src-tauri/src/semantic_ipc.rs`](../../src-tauri/src/semantic_ipc.rs)、[`src-tauri/src/lib.rs`](../../src-tauri/src/lib.rs)）
   - `AppState` 挂载指向 `<app_data_dir>/assets/reverse-dict` 的 `SemanticCoordinator`（冷启动零 IO，仅首次查询懒加载模型与索引）；
   - 注册 `get_semantic_pack_status_cmd`、`import_semantic_pack_cmd`、`search_semantic_words_cmd`，全部下沉至 `spawn_blocking` 执行，未新增任何网络或任意 FS 权限。
4. **前端界面与文档同步**（[`semantic-tab.tsx`](../../src/components/assistant/semantic-tab.tsx)、[`assistant-panel.tsx`](../../src/components/assistant/assistant-panel.tsx)、[`src/styles/app.css`](../../src/styles/app.css)、[`src/types/ipc.ts`](../../src/types/ipc.ts)、[`src/services/ipc.ts`](../../src/services/ipc.ts)、[`src/services/demo.ts`](../../src/services/demo.ts)、[`src/stores/assistant.ts`](../../src/stores/assistant.ts)）
   - 「锦囊」面板接入第三个页签 **`织意寻词`**；在 `@container assistant (max-width: 370px)` 自动隐藏页签图标确保 320px 窄抽屉单行不挤压，宽弹窗下联想卡片 2 列排布、窄抽屉自动单列；
   - 未安装资源包时引导经系统目录选择器「导入本地资源目录」；就绪态提供防 IME 组字回车误触发的单行检索框、置顶精确释义卡、分组联想卡与一键「复制」，适配全部 6 套护眼主题与专注模式；
   - 同步更新 [`docs/V2文档/阶段三-需求分析.md`](阶段三-需求分析.md) 与 [`scripts/ui-check-v2-s3.mjs`](../../scripts/ui-check-v2-s3.mjs)。

### 验证结果

- `cargo fmt --all -- --check`：通过
- `cargo clippy --workspace --target-dir target/semantic-verify --all-targets -- -D warnings`：零告警通过
- `cargo test -p mewse-core --target-dir target/semantic-verify --lib --tests`：204 项单元测试（含 4 项 `semantic` 测试及真实离线包冒烟）+ 25 项磁盘集成测试全绿
- `cargo build -p mewse --target-dir target/semantic-verify`：桌面主二进制编译链接通过（注：Windows GNU 下 `--lib` 单测宿主二进制因未嵌入 `tauri-winres` Common Controls v6 清单会在 `comctl32!TaskDialogIndirect` 报 `0xc0000139`）
- `pnpm typecheck`：通过
- `pnpm test`：25 个测试文件、122 项测试全部通过
- `pnpm build`：2394 模块生产构建通过（7.07s）

---

## 「织意寻词」远端一键下载与极简未安装页（2026-12-23）

在既有本地导入基础上，新增从 GitHub Release（`reverse-dict-v1`）一键拉取、强制 SHA-256 校验、防穿越安全解压并原子安装的能力；前端保持零网络权限，未安装卡片收敛为单主按钮 + 极轻文字兜底。

### 交付内容

1. **Rust 远端下载与安全解压内核**（[`crates/mewse-core/src/semantic/download.rs`](../../crates/mewse-core/src/semantic/download.rs)、[`types.rs`](../../crates/mewse-core/src/semantic/types.rs)、[`service.rs`](../../crates/mewse-core/src/semantic/service.rs)）
   - 基于 `reqwest`（`native-tls` + `system-proxy` + `blocking`，Windows 原生 Schannel TLS 与系统代理自动感知）和 `zip`（`deflate`），严格遵守 `#![forbid(unsafe_code)]` 与零 `unwrap()`；
   - 预置有序多源列表 `SEMANTIC_PACK_SOURCES`（首项指向 `https://github.com/InQing/Mewse/releases/download/reverse-dict-v1/mewse-reverse-dict-v1.zip`，预留后续追加 ModelScope 等国内源）；
   - 流式写入临时文件并增量计算 SHA-256（比对 `SEMANTIC_PACK_ZIP_SHA256`），支持实时进度上报（`downloading` / `verifying` / `extracting` / `done` / `cancelled`）与取消清理；
   - 解压严格按 `SEMANTIC_PACK_FILES` basename 白名单提取（防 Zip Slip）并限制单文件 200 MiB，校验 `MWRDIDX3` 魔数后原子替换至 Level 1 应用数据目录；
   - 新增 4 项基于本地 `TcpListener` 的零外网单测（正常下载解压进度、SHA-256 失配拦截、多源 500 故障回退、取消中断与临时文件清理）。
2. **Tauri 桌面壳 IPC**（[`src-tauri/src/semantic_ipc.rs`](../../src-tauri/src/semantic_ipc.rs)、[`src-tauri/src/lib.rs`](../../src-tauri/src/lib.rs)）
   - 新增 `download_semantic_pack_cmd`（经 `semantic:download-progress` 事件推送进度）与 `cancel_semantic_pack_download_cmd`，`capabilities/default.json` 保持零前端网络权限。
3. **前端极简未安装页与文档同步**（[`semantic-tab.tsx`](../../src/components/assistant/semantic-tab.tsx)、[`src/types/ipc.ts`](../../src/types/ipc.ts)、[`src/services/ipc.ts`](../../src/services/ipc.ts)、[`docs/V2文档/阶段三-需求分析.md`](阶段三-需求分析.md)）
   - 未安装卡片只保留单一主按钮「下载离线词库（约 78 MB）」与底部极淡文字入口「从本地目录导入」；下载中切换为平滑进度条、单行阶段文案与「取消」按钮；
   - 完成后无缝切入检索页并刷新状态。

### 验证结果

- `cargo fmt --all -- --check`：通过
- `cargo clippy --workspace --target-dir target/semantic-verify --all-targets -- -D warnings`：零告警通过
- `cargo test -p mewse-core --target-dir target/semantic-verify --lib --tests`：208 项单元测试（含 8 项 `semantic` 测试与真实离线包冒烟）+ 25 项磁盘集成测试全通过
- `cargo build -p mewse --target-dir target/semantic-verify`：桌面主二进制编译链接通过
- `pnpm typecheck`：通过
- `pnpm test`：25 个测试文件、122 项测试全部通过
- `pnpm build`：2394 模块生产构建通过（9.46s）

---

## 三面板窗口模式全面统一（设定台 / 手账 / 锦囊，2026-12-25）

将「设定台」「手账」「锦囊」三大辅助模块全面统一至原设定台的 **VS Code 风格拖拽停靠（左分屏 / 右分屏 / 顶部独占主画布）+ 系统级无边框独立悬浮窗** 模式，彻底消除工作台多套交互形态与书架模态弹窗的割裂感。

### 核心设计决策与行为规则

1. **主窗单槽位互斥 + 独立窗共存**：主窗口内同一时刻仅停靠（`docked`）或独占（`fullscreen`）一个面板（新面板进入停靠/独占时自动收起原停靠面板，各自保留记忆形态与比例）；拖出为系统级独立悬浮窗（`floating`）后三者各自独立，可同时开启与跨副屏摆放。
2. **三者统一默认右侧停靠**：无历史配置时，「设定台」「手账」「锦囊」默认均以右侧停靠分屏形态打开（默认宽度比例分别为 50% / 36% / 40%，均支持 1px 发丝分隔条 28%–72% 自由调节）；兼容旧版 `app_config.json` 中 `journalPrefs.width` / `assistantPrefs.width` 字段自动平滑迁移。
3. **书架「锦囊」直达独立悬浮窗并无缝衔接工作台**：书架首页点击顶栏「锦囊」或「每日一句」直接拉起同一个系统级 `assistant` 独立悬浮窗（预览模式同步使用通用页内悬浮窗），点击进入作品工作台时保持开启状态无缝衔接，且可随时拖入工作台边缘停靠。
4. **入口命名统一为双字**：将用户可见界面中的「设定台」统一收敛为「**设定**」（涵盖顶栏入口、面板标题、独立窗标题、拖拽浮卡、正文右键菜单与词条悬停卡），与「手账」「锦囊」保持整齐的双字命名体系；代码标识符、组件名与 `_worldbook/` 磁盘结构保持不变。

### 交付内容

1. **Rust 全局配置统一**（[`crates/mewse-core/src/config/app.rs`](../../crates/mewse-core/src/config/app.rs)）
   - `StudioPrefs` 默认 `mode` / `last_non_full_mode` 调整为 `"docked"`；
   - `JournalPrefs` 与 `AssistantPrefs` 扩展统一平铺窗口字段（`mode`、`last_non_full_mode`、`dock_side`、`dock_width_pct`、`pinned`、`float_x`、`float_y`、`float_w`、`float_h`）及安全钳位，旧版 `width` 配置反序列化平滑忽略；同步更新配置单测。
2. **Tauri 通用多窗与跨窗联动引擎**（[`src-tauri/src/panel_window_ipc.rs`](../../src-tauri/src/panel_window_ipc.rs)、[`studio_ipc.rs`](../../src-tauri/src/studio_ipc.rs)、[`journal_ipc.rs`](../../src-tauri/src/journal_ipc.rs)、[`assistant_ipc.rs`](../../src-tauri/src/assistant_ipc.rs)、[`editor_ipc.rs`](../../src-tauri/src/editor_ipc.rs)、[`ipc.rs`](../../src-tauri/src/ipc.rs)、[`lib.rs`](../../src-tauri/src/lib.rs)）
   - 将原先硬编码于设定台的独立窗生命周期、多屏可见回落、指针锚定弹出、跨窗 rAF 拖拽热区预览、八向边缘缩放与最大化切换抽象为统一 `panel_window_ipc` 模块，同时服务 `studio` / `journal` / `assistant` 三窗并设置主题背景色消除冷启闪白；
   - 补齐 `journal:data-updated` / `journal:prefs-updated` / `journal:sync-reloaded` 与 `assistant:data-updated` / `assistant:prefs-updated` 跨窗广播，以及 `sync_panel_workbench_context_cmd`、`broadcast_panel_book_tree_cmd`、`dispatch_panel_action_cmd`、`is_panel_window_open_cmd` 跨窗工作台联动桥接；
   - 应用退出（`confirm_app_close`）与切换书库（`switch_workspace`）统一强刷盘并关闭全部独立悬浮窗；返回书架时仅关闭作品级 `studio` / `journal` 独立窗，保留书库级 `assistant` 独立窗。
3. **前端统一状态机、面板容器与主舞台集成**（[`src/types/ipc.ts`](../../src/types/ipc.ts)、[`src/services/ipc.ts`](../../src/services/ipc.ts)、[`src/stores/panel-dock.ts`](../../src/stores/panel-dock.ts)、[`src/stores/studio.ts`](../../src/stores/studio.ts)、[`src/stores/journal.ts`](../../src/stores/journal.ts)、[`src/stores/assistant.ts`](../../src/stores/assistant.ts)、[`src/pages/panel-window-page.tsx`](../../src/pages/panel-window-page.tsx)、[`src/components/panel/preview-floating-panel-host.tsx`](../../src/components/panel/preview-floating-panel-host.tsx)、[`src/pages/workbench-page.tsx`](../../src/pages/workbench-page.tsx)、[`src/pages/library-page.tsx`](../../src/pages/library-page.tsx)、[`src/App.tsx`](../../src/App.tsx)）
   - 新增无循环依赖的主窗单槽位互斥协调器 `panel-dock.ts`；三模块 Store 具备完全对称的三态切换、置顶、分屏调宽、跨窗同步与预览几何持久化接口；
   - `JournalPanel` 与 `AssistantPanel` 对齐 `StudioPanel` 极简可拖拽标题栏（握把 + 图标/名称 + 页签 + 悬浮置顶 + 收起），移除旧右侧推挤抽屉与 `AssistantLibraryModal`，补齐 `.mewse-journal-shell` 容器查询适配；
   - 工作台顶栏三入口全部支持单击开关或按住直接拖入左/右分屏、顶部独占与弹出悬浮窗；补齐独立窗内批注/伏笔跨章跳链、游离重锚定、体检超长段/章节波动定位与高频词 Layer 5 正文高亮、设定台出场反查跳章与改名热刷新等跨窗联动；
   - 同步更新 V2 需求文档（[`需求概览.md`](需求概览.md)、[`阶段一-需求分析.md`](阶段一-需求分析.md)、[`阶段二-需求分析.md`](阶段二-需求分析.md)、[`阶段三-需求分析.md`](阶段三-需求分析.md)）。

### 验证结果

- `cargo fmt --all -- --check`：通过
- `cargo clippy --workspace --all-targets -- -D warnings`：零告警通过
- `cargo test -p mewse-core --lib --tests`：208 项单元测试 + 25 项磁盘集成测试全绿
- `pnpm typecheck`：通过
- `pnpm test`：25 个测试文件、122 项测试全部通过（扩展 `assistantStore.test.ts` 覆盖三面板默认右侧停靠、主窗单槽位互斥、独立窗三者共存及书架→工作台悬浮窗无缝衔接）
- `pnpm build`：2395 模块生产构建通过（7.47s）