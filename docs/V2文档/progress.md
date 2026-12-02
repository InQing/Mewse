# Mewse V2 开发进度

> 本文件追踪 V2 各阶段的实际交付与验收状态，要求与代码实现及验证结果严格一致。

---

## 阶段总览

| 阶段 | 目标范围 | 状态 | 完成日期 |
| :--- | :--- | :--- | :--- |
| 阶段一：设定台（Studio） | 世界书 · 人物卡与关系网 · 大纲与多时间线 · 正文轻联动 · 三端流转与云同步 | **已完成并验收** | 2026-12-01 |
| 阶段二：手账与修稿辅助 | 专属主题右键菜单 · 右侧手账（批注/伏笔/灵感/体检）· 作者的话 · 草稿箱聚焦 · 设定改名与出场反查 | **S2-3 已完成并验证（待启动 S2-4）** | — |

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

## 阶段二：手账与修稿辅助（进行中）

| 步骤 | 阶段名称 | 状态 | 完成日期 |
| :--- | :--- | :--- | :--- |
| **S2-1** | UI 原型改造与视觉定稿 | **已完成并经用户确认放行** | 2026-12-02 |
| **S2-2** | 数据底座、右键菜单、「手账」容器、「作者的话」与「草稿箱/灵感」 | **已完成并验证** | 2026-12-02 |
| **S2-3** | 正文软锚定引擎、轻量化批注（含脂批）与伏笔同线串联 | **已完成并验证** | 2026-12-02 |
| **S2-4** | 纯本地写作体检、设定联动反查、云端双向同步与封版验收 | 待开始 | — |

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
