# Mewse V2 开发进度

> 本文件追踪 V2 各阶段的实际交付与验收状态，要求与代码实现及验证结果严格一致。

---

## 阶段总览

| 阶段 | 目标范围 | 状态 | 完成日期 |
| :--- | :--- | :--- | :--- |
| 阶段一：设定台（Studio） | 世界书 · 人物卡与关系网 · 大纲与多时间线 · 正文轻联动 · 三端流转与云同步 | **已完成并验收** | 2026-12-01 |
| 阶段二：手账与修稿辅助 | 专属主题右键菜单 · 右侧手账（批注/伏笔/闪记/体检）· 作者的话 · 草稿箱聚焦 · 设定改名与出场反查 | **需求与开发计划已定稿（待 S2-1 原型验收）** | — |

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
