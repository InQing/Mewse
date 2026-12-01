# Mewse V2 开发进度

> 本文件追踪 V2 各阶段的实际交付与验收状态，要求与代码实现及验证结果严格一致。

---

## 阶段总览

| 阶段 | 目标范围 | 状态 | 完成日期 |
| :--- | :--- | :--- | :--- |
| 阶段一：设定台（Studio） | 世界书 · 人物卡与关系网 · 大纲与多时间线 · 正文轻联动 · 三端流转与云同步 | **已完成并验收** | 2026-12-01 |
| 阶段二 | 待规划 | 未开始 | — |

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

### 2. Tauri 桌面壳（`src-tauri`）

- **窗口与 IPC 层**（`src-tauri/src/studio_ipc.rs`、`lib.rs`、`ipc.rs`、`editor_ipc.rs`、`capabilities/default.json`）
  - 注册 17 个设定台数据与窗口控制 IPC 命令。
  - 支持原生 `studio` 独立悬浮窗（`?window=studio`）创建、置顶控制、多显示器可见区域越界兜底回正、几何位置防抖持久化与窗口跨窗状态同步（`app:theme-changed`、`studio:sync-reloaded`、`studio:navigate` 等）。

### 3. 前端工作台、设定台与正文轻联动（`src/`）

- **契约与状态管理**
  - `src/types/ipc.ts`、`src/services/ipc.ts`、`src/services/demo.ts`、`src/stores/studio.ts`：对齐前后端强类型契约与浏览器预览持久化，提供按资源键防抖合批自动保存、结构操作即时落盘与切书/关窗强刷盘，以及记忆化词典构建器。
- **工作台接入与三态流转**
  - 顶栏单入口 **「设定台」**（快捷键 `Ctrl/Cmd + Shift + D`），在独立悬浮窗 / 左右停靠分屏 / 独占主画布间无缝切换；专注模式（`F11`）自动隐退并在退出（`Esc`）时精准还原。
  - `src/components/studio/studio-panel.tsx`、`src/styles/app.css`：基于 `@container studio` 实现容器宽度自适应，确保停靠窄栏顶栏页签与保存指示布局不重叠。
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
     - 核心单元测试：169 passed, 0 failed
     - 集成测试：`m1_lifecycle` (4)、`m2_workbench` (3)、`m3_editor_pipeline` (1)、`m5_stress_and_wps` (2，`sync_prescreen=749ms` < 800ms)、`m5_sync_and_watcher` (3)、`v2_studio` (1) 全部通过
2. **前端类型、构建与单元测试**
   - `pnpm typecheck`：通过
   - `pnpm build`：通过（2364 modules transformed）
   - `pnpm test`：16 个测试文件、78 项测试全部通过（含 `entityHighlight.test.ts` 1.5 万字增量扫描、`markdown.test.ts`、`studioStore.test.ts`）
3. **无头 Chrome 逐屏交互自检**
   - `scripts/ui-check-v2-s1.mjs`：11 项断言全部 `[PASS]`（进入作品工作台、切换第一章、正文自动识别 8 处词条、悬停跳转详情、独立悬浮窗态、世界书检索、人物关系网连线浮层、大纲多时间轴与停靠分屏态、独占主画布与 `F11`/`Esc` 专注模式还原、暗色主题巡检、0 控制台/运行时报错），并完成 `floating` / `world` / `graph` / `docked` / `fullscreen` / `dark` 六组截图视觉核验。
