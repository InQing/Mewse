# Mewse（喵织梦）V1 开发进度跟踪

- **当前总体状态**：V1 全部里程碑（M1–M5）已完成并通过验收；已完成 V1.1 第一轮前端美化（主题色系统重塑）
- **最近更新时间**：2026-12-02
- **配套计划**：[`开发计划.md`](开发计划.md)

---

## 阶段进度总览

| 阶段 | 内容概述 | 状态 | 备注 |
| :--- | :--- | :---: | :--- |
| **前置设计** | V1 需求分析、UI 设计、功能设计、架构设计与开发计划 | ✅ 已完成 | 所有设计文档已对齐至 v1.0 / v1.1 |
| **M1** | 工程底座、三级存储与书库/书架闭环 | ✅ 已完成 | 2026-11-21 通过全部验收项 |
| **M2** | 三段式目录、纯文本导入与 180 天回收站 | ✅ 已完成 | 2026-11-22 通过全部验收项 |
| **M3** | 核心纯文本编辑器、排版引擎与单章交付 | ✅ 已完成 | 2026-11-22 通过全部验收项 |
| **M4** | 双栏实时同编、专注模式、历史快照与码字日历 | ✅ 已完成 | 2026-11-22 通过全部验收项 |
| **M5** | 外部变更感知、云端双向备份与封版验收 | ✅ 已完成 | 2026-11-23 通过核心测试、WPS 云盘真实联调、百万字压测、E2E 与 Windows 发布打包 |

---

## M1 完成情况

### 验收标准对照

| # | 验收标准 | 状态 | 证据 |
| :--- | :--- | :---: | :--- |
| 1 | Rust 核心单测全绿（三级配置读写、原子写入失败不破坏原文件、非法文件名过滤、作品目录重命名冲突回滚） | ✅ | `cargo test -p mewse-core`：57 单测 + 4 集成测试全通过；`cargo clippy --all-targets` 零告警 |
| 2 | 启动与书库路径记忆闭环（冷启动→选库→重启自动恢复书库、最近列表与主题） | ✅ | `crates/mewse-core/tests/m1_lifecycle.rs::m1_full_lifecycle_on_real_disk` 覆盖完整重启链路 |
| 3 | 书架与磁盘结构一致（新建/改名/切换连载状态/封面/物理删除精确落地，删除与移除有清晰区分与二次确认） | ✅ | 同上集成测试 3–7 步；前端 `modal-host.tsx` 提供移除与「输入名称」确认删除两种流程 |
| 4 | 四套主题覆盖完整（书架页、弹窗、下拉浮层即时响应，无硬编码刺眼色块） | ✅ | `scripts/ui-check.mjs` 逐屏校验四套主题；`src/styles/tokens.css` 为唯一色值来源 |

### 已交付能力

- **工程骨架**：Tauri v2 + React 19 + TypeScript（strict）+ Vite 8 + Tailwind CSS v4；`crates/mewse-core` 为平台无关纯 Rust 内核，`src-tauri` 为薄壳。
- **三级存储**：
  - Level 1 系统 `%APPDATA%/com.mewse.app/app_config.json`（deviceId / 主题 / 排版 / 发布预设 / 窗口几何 / 最近书库）；
  - Level 2 书库 `.mewse/workspace_state.json`（云目录关联占位、上次打开作品/文档、阅读光标）；
  - Level 3 作品 `_meta/book.json` + `_meta/daily_stats.json` + `_meta/snapshots/` + `_trash/` + `_worldbook/` + `00_灵感与草稿箱/` + `01_第一卷/`。
- **数据安全底座**：原子写入五步协议（`.mewse.tmp` → 写入 → `sync_all` → 指数退避 `rename` 50/100/200/400ms → 失败清理临时文件并返回 `FileLocked`，绝不破坏原文件）；启动自愈清扫残留 `.tmp`；配置损坏自动备份并重建。
- **编码与命名**：UTF-8 BOM / 严格 UTF-8 / GB18030 嗅探；段首全角空格净化；Windows 非法字符净化与保留名规避；`01_卷`、`001_章` 序号前缀与重名后缀。
- **书架业务**：书库挂载（可写性探测）、作品扫描汇总、新建作品（标准目录 + 默认第一卷与首章骨架）、编辑信息（改名联动物理文件夹重命名，失败自动回滚）、从书架移除（归档到 `.mewse/removed/`，文稿完整保留）、物理删除（不可逆二次确认）。
- **前端界面**：首次启动引导页（选择/手填书库，路径可写性预检）、书架卡片网格（封面预设、连载状态、字数、相对编辑时间）、空状态、书库切换、四套护眼主题即时切换并持久化。

### 本阶段范围外（按计划推迟）

- 外部作品/批量 `.txt` 导入（M2）、工作台目录树与回收站（M2）、写作编辑器（M3）；
- 云备份目录关联与同步逻辑（M5）——引导页与书架仅以说明性文字交代，**未放置任何不可用占位按钮**。

---

## M2 完成情况

### 验收标准对照

| # | 验收标准 | 状态 | 证据 |
| :--- | :--- | :---: | :--- |
| 1 | 核心算法单测全绿（两段式拖拽防碰撞与回滚、`GB18030/UTF-8 BOM` 混合导入净化、首数字排序、180 天到期边界） | ✅ | `cargo test -p mewse-core`：90 单测 + 3 M2 集成测试全通过；`cargo clippy --all-targets` 零告警 |
| 2 | 大目录操作一致且流畅（500 章跨卷拖拽后界面顺序与磁盘 `01_`/`001_` 前缀 100% 同步） | ✅ | `tests/m2_workbench.rs::m2_five_hundred_chapters_stay_consistent_after_cross_volume_drag` 逐项比对 500 个物理文件名并校验无中转残留 |
| 3 | 只读导入红线兑现（源文件内容、编码、修改时间零变动；非 `.txt` 安全跳过并统计） | ✅ | `book::import` 单测比对导入前后源目录的字节与 `mtime`；预览弹窗展示「跳过非 .txt N 个」 |
| 4 | 回收站安全闭环（删除不直删、原卷失效时恢复去向引导、彻底删除与清空二次确认） | ✅ | `book::trash` 11 项单测 + `m2_missing_volume_restore_requires_explicit_target`；前端 `TrashDrawer` + `PurgeTrashModal` / `EmptyTrashModal` |

### 已交付能力

- **三段式目录树**（`crates/mewse-core/src/book/tree.rs`）：
  - 固定置顶「灵感与草稿箱」、中部「卷 → 章」两级正文树、固定置底「回收站入口」，无数量角标；
  - 目录项展示卷内序号（与磁盘 `001_` 前缀一致），当前文档以柔和高亮 + 轻量指示点标记；
  - 打开作品时做**物理一致性自愈**：缺失章节文件补建为空文件、缺失卷目录重建、符合命名规范但未登记的 `.txt` 纳管，绝不静默丢章。
- **卷章草稿增删改与拖拽**：
  - 新建卷/章节/草稿：序号取容器内 `maxOrder + 1`，空 `.txt` 立即落盘；
  - 重命名：显示标题与物理文件名解耦，非法字符净化，先改物理名再写 `book.json`，失败立即回滚；
  - **两段式防撞重排**：所有需要改名的文件先统一进入 `.mewse-swap` 中转名，再按目标名落位，任一步失败按实际执行记录逆序回滚；
  - 合法移动矩阵：卷排序、章同卷排序、章跨卷移动、草稿转正、章节退回草稿；卷不可拖入卷内。
- **外部 `.txt` 只读导入**（`book/import.rs`）：
  - 整部作品导入（子文件夹映射为卷）与指定卷/草稿箱批量章节导入；
  - `UTF-8 BOM` / 严格 `UTF-8` / `GB18030` 嗅探、段首全角空格净化、统一 `UTF-8` 无 BOM 落盘；
  - 可选「按文件名首个阿拉伯数字排序」（`第17章-…` 识别为 `17`），无数字者排末尾；
  - 有效字数直接固化进 `countedBaseline`，不写入任何一天的码字增量；源文件全程只以 `fs::read` 打开。
- **作品级回收站**（`book/trash.rs`）：
  - 软删除：文件/整卷目录原样移入 `_trash/<trashId>/` 并写 `trash.json` 索引；
  - 列表展示名称、原位置、删除时间与剩余保留天数（`max(0, ceil((expireAt - now) / 1 天))`）；
  - 只读预览、恢复（原卷存在→原卷末尾；原卷失效→显式选择其他卷或草稿箱）、批量彻底删除、一键清空；
  - 彻底删除与清空同步清理 `_meta/snapshots/<docId>/` 关联快照，前端均要求二次确认；
  - 180 天巡检在书库挂载/打开作品/读取回收站时自动执行，到期前 1 毫秒绝不误删。
- **IPC 契约补齐**（`src-tauri/src/workbench.rs`）：`get_book_tree`、`create_volume_cmd`、`create_doc_node`、`rename_node`、`reorder_or_move_nodes`、`read_document_cmd`、`soft_delete_node`、`soft_delete_volume_cmd`、`list_trash_cmd`、`preview_trash_cmd`、`get_restore_guidance`、`restore_trash_item_cmd`、`purge_trash_items_cmd`、`empty_trash_cmd`、`preview_import_cmd`、`execute_import_cmd`、`get_book_meta`，全部下沉到核心层并在 `spawn_blocking` 中执行。
- **前端工作台**（`src/pages/workbench-page.tsx`、`components/workbench/`）：
  - 书架卡片点击进入工作台；目录可折叠、可收起为窄条；
  - 目录内联重命名、上下文菜单（新建章节/重命名/删除）、拖拽排序与跨卷移动；
  - 导入预览弹窗展示逐文件编码、字数、首数字与跳过统计，并明确「原始文件不会被修改」；
  - 回收站抽屉含只读预览、恢复去向引导、批量彻底删除与清空二次确认；
  - 四套主题覆盖工作台、抽屉、弹窗与拖拽高亮。

---

## M3 完成情况

### 验收标准对照

| # | 验收标准 | 状态 | 证据 |
| :--- | :--- | :---: | :--- |
| 1 | 单测全绿（对话高亮单段闭合隔离、粘贴净化与单步撤销、有效字数/纯汉字数前后端口径一致、发布预设 4 项规则与双模式导出校验） | ✅ | Vitest 6 文件 38 项全绿；Rust `mewse-core` 101 单测 + `src-tauri` 3 单测 + 8 项集成测试全通过；`clippy --all-targets` 零告警 |
| 2 | 三层分离验证（开启段首缩进、对话高亮与主题时，底层 `.txt` 为 100% 纯净 `UTF-8（无 BOM）` 无空行无前缀空格无标题首行；复制导出不改原稿） | ✅ | `tests/m3_editor_pipeline.rs` 与 `scripts/e2e-ui-m3.mjs` 真实桌面端直接检验磁盘字节流与双模式导出原稿一致 |
| 3 | 长文流畅度与保存安全（1.5 万字连续输入无明显掉帧；有未保存内容强关窗口拦截并强刷盘；文件被占用锁死时显式报「保存异常」且保留内存正文） | ✅ | `scripts/e2e-ui-m3.mjs` 实测 15,243 字连续输入耗时 102ms、PowerShell 独占锁触发「保存异常」并恢复、发送 `WM_CLOSE` 验证 `CloseRequested` 强刷盘零丢稿 |

### 已交付能力

- **Tiptap Headless 微内核编辑器**（`src/editor/`）：
  - 严禁 `@tiptap/starter-kit`，仅注册 `Document`、`Paragraph`、`Text`、`SceneDivider`（仅独占行 `---` 触发，禁用 `***`/`___`）、`History`、`Placeholder`；
  - 独立章节标题栏（`Enter` 跳入正文首段、500ms 防抖/失焦联动重命名、前后端互斥锁防并发重命名竞态、不写入正文且不计字数）；
  - 纯文本双向 100% 幂等序列化与粘贴净化（丢弃 HTML 样式、剥离段首全角空格 `\u{3000}` 与前导空白，形成单步可撤销事务）；
  - 预留 V2/V3 扩展槽位：`EntityDecorationProvider`、`BubbleMenuSlot`、`EditorContextBridge`。
- **纯前端视觉装饰管线**：
  - Layer 1 对话高亮（`dialogueHighlight.ts`）：支持 `“……”` / `「……」` 及嵌套单引号 `‘……’` / `『……』`，严格单段闭合隔离，未闭合前引号不向后续段落穿透染色，基于 `WeakMap` 节点引用实现 O(变更段) 增量重算；
  - Layer 2 单章查找与全书定位高亮（`findHighlight.ts`）：支持 `Ctrl/Cmd+F/H`、区分大小写、上下导航、跳过 `sceneDivider`、全部替换单步撤销、关闭清理临时高亮且不产生无效 `Dirty`。
- **无感自动保存状态机与后端串行协同**（`crates/mewse-core/src/doc/`、`src/stores/document-session.ts`）：
  - 四态状态机（`clean` / `dirty` / `saving` / `error`），900ms 停顿防抖、切章前刷盘守卫、窗口失焦刷盘、`Ctrl/Cmd+S` 主动保存；
  - 前后端按 `docId` 串行队列（写盘中途新修改自动合入并在本轮结束后立即续写），按 `bookId` 加锁保护 `book.json` 与 `daily_stats.json`；
  - 主窗口关闭拦截强刷盘守卫（`src-tauri/src/lib.rs` `CloseRequested` → `app:close-requested` → `flush_all_dirty_documents` → `confirm_app_close`）。
- **字数统计、全书检索、排版引擎与单章交付**：
  - 统一前后端口径的 `stats` 模块（有效字数 = 汉字 + 标点 + 英数可见字符，剔除空白与独立行 `---`；纯汉字数剔除标点；`_meta/daily_stats.json` 按日期与设备 ID 分桶记账）与段落级 `WeakMap` O(1) 增量计算；
  - `search` 全书检索（合并内存未落盘正文 `dirtyOverrides`、严格剔除 `_trash/`、列表高亮上下文、点击跳章精确偏移定位）；
  - 正文排版抽屉（集成 `fontdb` 本地系统字体枚举带搜索筛选、字号/行高/段距/版心滑块、段首自动缩进与对话高亮开关，防抖写盘至 `app_config.json`）；
  - 发布格式预设浮层（4 项规则自动持久化）、右上角【复制本章】与双模式【导出本章】（纯净/发布 `.txt` 独立副本）。

### 本阶段范围外（按计划推迟）

- 左右双栏分屏同编、专注模式与打字机居中滚动（M4）——遵循无占位按钮红线，相关开关暂未在 M3 抽屉展示；
- 历史快照与版本 Diff 回退、每日码字热力图日历（M4）；
- File Watcher 外部变更感知与双向云备份同步（M5）。

### 自动化验证

| 命令 | 覆盖内容 |
| :--- | :--- |
| `cargo test --workspace --lib --tests` | 101 核心单测 + 3 桌面壳单测 + M1 4 项 + M2 3 项 + M3 1 项集成测试 |
| `cargo clippy --all-targets -- -D warnings` | 全工作区零告警 |
| `pnpm test` | Vitest 6 文件 38 项前端单测（对话高亮隔离、StarterKit 禁用、粘贴净化撤销、1.5 万字增量字数、发布预设、保存状态机） |
| `pnpm typecheck` / `pnpm build` | TypeScript strict 零错误、生产构建通过 |
| `pnpm ui-check:m3` | M3 工作台 20 项无头浏览器断言（编辑器挂载、回车聚焦、查找高亮、全书检索、排版抽屉、发布预设、导出弹窗、暗夜主题） |
| `pnpm e2e:m3` | 真实桌面端 WebView2 驱动：1.5 万字流畅度（102ms）、磁盘三层分离逐字节校验、全书检索未落盘正文、文件锁死「保存异常」与重试、`CloseRequested` 强刷盘零丢稿 |

---

## 已知环境约束

- **Windows 强制完整性标签（MIC）与沙箱遗留权限约束**：
  - 在受限写入沙箱中操作工作区时，沙箱曾向项目根目录写入 `Mandatory Label\\Low Mandatory Level:(OI)(CI)(NW)` 继承标签。由于 Windows 会依据可执行文件自身的完整性标签降级子进程权限，继承了 `Low` 标签的 `target/debug/mewse.exe` 即便在本机桌面 PowerShell 中启动，也会被降级为低完整性进程，并在 Tauri 创建 `%LOCALAPPDATA%\\com.mewse.app`（`tauri/src/manager/webview.rs`）时触发 `No-Write-Up` 策略拦截，表现为 `Failed to setup app: 拒绝访问。 (os error 5)`。
  - 2026-11-21 已通过补齐用户目录继承完全控制权并将工作区完整性级别恢复为 `Medium` 解决该问题，实测验证 `pnpm tauri:dev` 可正常启动主窗口「Mewse 喵织梦」并完成 `%APPDATA%\\com.mewse.app\\app_config.json` 初始化。
  - [`scripts/tauri-launcher.mjs`](../../scripts/tauri-launcher.mjs) 已补充 Windows 完整性标签前置检查，若再次残留 `Low Mandatory Level` 将在启动前输出明确诊断与恢复命令。
- Rust 工具链安装在 `D:\\soft\\rust`，已写入用户级环境变量（`RUSTUP_HOME`、`CARGO_HOME`、`PATH`），新终端自动生效。
- 构建与测试在受限环境下需将 `TEMP`/`TMP` 指向工作区（`target/cl-tmp`），否则 MSVC 中间文件与 `tempfile` 会被系统临时目录权限阻断；MSYS Bash 下需使用 `cygpath -w` 配合 `MSYS2_ARG_CONV_EXCL="*"` 避免 Windows 路径被改写。
- **WebView2 表单自动填充不受 `autocomplete="off"` 约束**：Windows 侧会针对输入框弹出「保存的信息」候选浮层，遮挡弹窗内容。该行为由 WebView2 的浏览器级设置 `IsGeneralAutofillEnabled` 控制（默认为开），必须通过 `src-tauri/tauri.conf.json` 窗口项 `generalAutofillEnabled: false` 关闭（Tauri 2.11+ 透传至 `wry`，在创建 WebView 时写入）；前端 `Input`/`Textarea` 的 `autoComplete="off"` 仅作非 Windows 平台的兜底。

---

## M4 完成情况

### 验收标准对照

| # | 验收标准 | 状态 | 证据 |
| :--- | :--- | :---: | :--- |
| 1 | 双栏同编一致性（两栏同一章节各自滚动到不同位置，任一栏改正文或标题另一栏实时刷新且滚屏不跳动；撤销、切章与自动保存无互相覆盖） | ✅ | `scripts/e2e-ui-m4.mjs` 真实桌面端：`Ctrl+\` 开启双栏 → 同篇对照 → 单侧输入两栏正文实时一致、两栏滚动位置独立、左栏撤销后两栏仍一致、等待自动保存后磁盘正文与界面逐段一致 |
| 2 | 专注与打字机体验（进出专注精准还原目录折叠态与分屏态；中文输入法组字期间打字机滚动无候选框闪烁或吞字） | ✅ | 同上：`F11` 进入后目录/状态栏隐藏且保留分屏与正文，`Esc` 退出后目录/状态栏/分屏与进入前逐项一致；`src/editor/__tests__/typewriterScroll.test.ts` 5 项单测覆盖 `compositionstart` 门控、容差与滚动量钳制 |
| 3 | 快照与统计精准度（回退自动新增保护快照且可反向恢复；跨日写作、删稿、批量导入与删除后热力图净增与「本章今日净增」无虚高、无负值展示） | ✅ | 真实桌面端：手动快照成对落盘于 `_meta/snapshots/<docId>/`（`.json` 元数据 + `.txt` 纯净正文）、回退后新增 `pre_revert` 保护快照、正文与快照逐字节一致、可再次反向恢复；`cargo test -p mewse-core` 覆盖同一天最多一条 auto 快照、多设备同日叠加、负值归 0、跨年过滤 |

### 已交付能力

- **左右双栏对照视图**（`src/components/workbench/split-view.tsx`、`editor-pane.tsx`）：
  - `Ctrl/Cmd + \` 或顶栏「分屏对照」开关；左栏主写、右栏对照，各自拥有独立选题、标题、正文、滚动条与光标；
  - 中间分隔线支持指针拖拽、方向键微调（`Shift` 加速）、`Home`/`End` 归位与双击回到 50%，比例钳制在 `0.2–0.8` 并持久化到 `workspace_state.json` 的 `splitRatio`；
  - 窄窗口守卫按「每栏仍可保留 ≥320px 正文」判定，先尝试自动折叠左侧目录，仍不足则明确提示而非硬压正文；
  - 双栏栏头**不放置操作按钮**，仅显示卷章位置与「同文档」标识；文档切换统一收敛到左侧目录，退出分屏复用顶栏「分屏对照」开关；
  - 顶栏与章节栏的操作按钮一律纯图标（导入章节 / 导出本章 / 复制本章等），功能说明由悬停标题与无障碍标签承担；
  - **目录点击落点 = 光标所在栏**：用户在左栏正文里写就把左栏换掉，在右栏就把右栏换掉（以编辑器真实获得焦点为准，而非鼠标悬停位置）；光标所在栏在栏头以柔和指示点标注，目标栏已是该章节时不做任何载入。
- **同文档双栏实时同编**（`src/editor/extensions/sessionSync.ts`）：
  - 两栏共享 `DocumentSession` 唯一权威正文与单一保存队列，绝不各自维护副本；
  - 一侧事务的 `Step` 序列化为 JSON 投递，接收侧用**自身 schema** 经 `Step.fromJSON` 重建后增量应用；跨实例直接传 `Step` 对象会因其 `Slice` 绑定发送侧 schema 而失败，故必须走 JSON；
  - 接收侧由 ProseMirror 自行 `Mapping` 与选区平移，两栏光标、滚动位置完全独立；
  - 远端事务带唯一元数据标记且 `addToHistory: false`，既不回环 Ping-Pong，也不污染本地撤销栈；
  - 尺寸不一致（版本偏离）时自动退化为整篇静默重绘，宁可重绘也绝不错位。
- **专注模式与打字机居中滚动**（`src/pages/workbench-page.tsx`、`src/editor/extensions/typewriterScroll.ts`）：
  - `F11` 进入、`Esc` 或按钮退出，进入前记录目录折叠态与分屏快照，退出精确还原；
  - 隐藏顶栏、目录、状态栏，仅保留居中画布；鼠标靠近顶部热区时淡入极简「退出专注」；
  - 打字机居中滚动接入排版抽屉开关，视口焦点 45%、容差 56px，仅在光标移动或文档变更时平滑滚动；
  - 输入法组字（`compositionstart` ~ `compositionend`）期间硬性跳过滚动，避免候选框闪烁与吞字。
- **章节历史快照系统**（`crates/mewse-core/src/snapshot/`、`history-drawer.tsx`、`snapshot-diff-modal.tsx`）：
  - 单条目独立双文件存储：`_meta/snapshots/<docId>/<snapId>.json` + `<snapId>.txt`，先写正文再写元数据，元数据充当提交标记，天然跨设备幂等并集；
  - 来源区分 `manual` / `auto` / `conflict_local` / `conflict_cloud` / `pre_revert` / `pre_cloud_update`；
  - 按日滚动自动快照：切章、切作品、关闭作品与长周期检查点时比对净变动，阈值 300 字；**同一天最多一条 auto 快照**（后续达阈值仅滚动更新该条，`autoRollDate` 保持当日）；
  - 行级 LCS + 行内词级（中文逐字、连续 ASCII 整词）Diff，规模超限时退化为按行比较且不 panic；
  - 回退前**强制**留存 `pre_revert` 保护快照（即使当前正文为空或与目标一致），回退后可反向恢复。
- **每日码字热力图日历**（`crates/mewse-core/src/stats/heatmap.rs`、`heatmap-modal.tsx`、`src/utils/heatmap.ts`）：
  - 基于 `_meta/daily_stats.json` 的 `日期 → deviceId` 分桶聚合，多设备同日自动叠加、跨作品汇总；
  - 年度网格按周一开始铺满并在首尾补位上/下一年；5 档色阶阈值 `0 / <200 / <500 / <1000 / ≥1000` 与后端严格一致；
  - 指标：连续创作天数（今天未写但昨天有产出仍计入）、最长连续、当月/年度累计、最佳单日、活跃天数；
  - 支持「书库汇总 / 单部作品」与年份切换；展示口径负值一律归 0，账本保留真实差值；
  - 入口只保留在书架页作品列表上方（书库维度），工作台顶栏不再放置日历图标。
- **IPC 契约补齐**（`src-tauri/src/snapshot_ipc.rs`）：`list_snapshots_cmd`、`create_snapshot_cmd`、`read_snapshot_cmd`、`diff_snapshot_cmd`、`restore_snapshot_cmd`、`maybe_auto_snapshot_cmd`、`get_heatmap_cmd`、`save_book_view_state_cmd`，全部下沉核心层并在 `spawn_blocking` 中执行。

### 本阶段范围外（按计划推迟）

- File Watcher 外部变更感知与 `EchoGuard` 自写入过滤（M5）；
- 双向云备份同步、云端整库导入与同步冲突三选一（M5）；
- 冲突快照的 `conflict_local` / `conflict_cloud` / `pre_cloud_update` 类型已预留并可在时间线展示，但**产生入口**在 M5 冲突仲裁流程中。

### 自动化验证

| 命令 | 覆盖内容 |
| :--- | :--- |
| `cargo test --workspace --lib --tests` | 141 核心单测（新增 41：snapshot 13、diff 11、heatmap 12、workspace 视图态 5）+ 3 桌面壳单测 + M1 4 项 + M2 3 项 + M3 1 项集成测试 |
| `cargo clippy --workspace --all-targets -- -D warnings` | 全工作区零告警 |
| `pnpm test` | Vitest 10 文件 61 项（新增会话同步 5 项、打字机滚动 5 项、热力图与写作会话工具 12 项） |
| `pnpm typecheck` / `pnpm build` | TypeScript strict 零错误、生产构建通过 |
| `pnpm ui-check:m4` | 28 项无头浏览器断言（双栏开关/同篇同编/独立滚动/分隔拖拽、专注模式进出、快照抽屉与 Diff、码字日历与四套主题巡检） |
| `pnpm e2e:m4` | 44 项真实桌面端 WebView2 断言（磁盘纯净正文、同篇同编与撤销一致、比例持久化、专注还原、快照成对落盘与 `pre_revert` 保护及反向恢复、自动快照按日滚动、热力图与账本口径一致） |

---

## M5 完成情况

### 验收标准对照

| # | 验收标准 | 状态 | 证据 |
| :--- | :--- | :---: | :--- |
| 1 | 同步引擎核心测试全绿（100 章重排移动识别零误报缺失、多设备同日 `daily_stats.json` 无损叠加合并、双端分叉冲突留存对方快照、单端缺失不静默删除） | ✅ | `crates/mewse-core/src/sync/tests.rs` 6 项同步引擎单测 + `tests/m5_sync_and_watcher.rs` 3 项真实磁盘集成测试全绿；`cargo test --workspace --lib --tests` 160 核心单测 + 13 集成测试 + 3 桌面壳单测全过 |
| 2 | 多端/外部联调零丢稿（记事本或第三方云盘改写区分静默热刷新与冲突拦截；全新空白环境通过「从云端目录导入整库」完整恢复作品、目录、回收站、快照与码字热力图） | ✅ | `tests/m5_stress_and_wps.rs::m5_real_wps_cloud_drive_sync_and_import_roundtrip` 与 `scripts/e2e-ui-m5.mjs` 在真实 WPS 云盘挂载目录（Windows Cloud Files API `ReparsePoint`）完成双向同步、Clean 热刷新、Dirty 冻结冲突仲裁及空白环境整库还原 |
| 3 | E2E 全链路与性能封版验收（百万字级 500+ 章节流畅、全主链路 E2E 通过、发布打包验证与无占位入口） | ✅ | `tests/m5_stress_and_wps.rs` 实测 1,091,215 字 / 550 章：`list_books=6ms`、`load_tree=17ms`、`search=45ms`、`sync_prescreen=311ms`；`pnpm ui-check:m5`（11 项）与 `pnpm e2e:m5`（23 项）全绿；`pnpm tauri:build` 产出 `mewse.exe` 与 `Mewse_0.1.0_x64-setup.exe`（3.66 MiB）并通过启动冒烟；macOS 快捷键与 `notify/macos_fsevent` 编译配置已就绪（macOS `.dmg`/`.app` 需在 macOS 宿主原生打包） |

### 已交付能力

- **回声抑制与 File Watcher 外部变更感知**（`crates/mewse-core/src/fs/echo_guard.rs`、`crates/mewse-core/src/watcher/mod.rs`）：
  - 基于 `notify 8.2` + `notify-debouncer-full 0.6`（`350ms` 聚合窗口）监听当前打开作品目录，过滤 `_meta/`、`_trash/`、`_worldbook/`、`.mewse/`、隐藏文件与临时产物；
  - `EchoGuard`（默认 `1500ms` 窗口）记录内部写盘字节 `SHA-256` 与结构路径操作，精准忽略自激回声，同时对窗口内内容哈希不一致的外部改写立即放行；
  - 外部变更分级路由：外部新增自动纳管、外部重命名追踪更新映射、未打开文档外部删除摘除索引；**已打开文档**遇外部删除进入「外部已移除」保护态（重存原路径 / 另存草稿箱 / 移除），遇外部修改在 `Clean` 态自动热刷新并校准基准，在 `Dirty` 态立即冻结自动保存（`saveFrozen`）并弹出三选一冲突对比窗；
  - 顺带修复 `crates/mewse-core/src/book/trash.rs` 中单章彻底删除清理 `_meta/snapshots/<docId>` 时误用 `originalParentId` 的问题（`TrashEntry` 新增 `docId` 兼容字段并补充回归断言）及 `crates/mewse-core/src/snapshot/diff.rs` 词级对齐 `right[i]` 越界缺陷。
- **双向云备份同步引擎**（`crates/mewse-core/src/sync/`）：
  - `SyncTarget` Trait 与 `CloudFolderTarget`（`probe_writable`、`list_manifest`、`read_bytes`、`write_atomic`、两段式防撞 `batch_move_entries`、`delete_entry`），白名单覆盖正文 `.txt`、`book.json`、`daily_stats.json`、`_meta/snapshots/`、`_trash/` 与 V2 预留 `_worldbook/**`；
  - Level 2 同步账本 `.mewse/sync_baseline.json` 与 `.mewse/sync_queue.json`（`PendingSet`、软件内合法删除标记、最近 50 条日志，损坏自动重建）；
  - 本地毫秒级快路径 + 后台 `3.5s` 防抖慢路径增量推送 + 低频 `(size, mtime)` 预筛；窗口关闭时执行 `1500ms` 超时窗口快速收口，超时保留队列绝不卡死退出；
  - **带 `docId` 移动识别的三向状态机**：百章重排/跨卷移动折叠为云端/本地两段式防撞搬迁，零假缺失；
  - **非正文零冲突自动合并**：`daily_stats.json` 按 `date -> deviceId` 分桶并集叠加；`book.json` 按 `docId` / `volumeId` 合并并自愈校准；快照与回收站按 ID 幂等并集，软删除通过 `_trash/` 平滑传播至另一设备；
  - **云端整库导入**（`cloud_import.rs`）：只读预检云目录结构、全量复制至本地空目录、自动关联云目录并建立初始 `sync_baseline.json`。
- **IPC 桥接与前端云同步体验**（`src-tauri/src/sync_ipc.rs`、`src/stores/sync.ts`、`src/components/sync/`、`src/utils/shortcuts.ts`）：
  - 补齐 16 项同步与监听 IPC 命令及 `watcher:fs-event` / `sync:status-changed` / `sync:cloud-updates-detected` / `sync:conflict-detected` / `trash:auto-purged` 事件桥接；
  - 首次引导页新增「从云端备份目录导入书库到本地」入口；书架页工作区栏新增云备份状态胶囊；工作台状态栏新增极简云朵状态指示（绿/暖橙圆点 + 悬停明细）；
  - 实现「云备份与同步」浮层（关联/更换/解除、三项计数、立即同步、同步记录、打开检测与自动拉取偏好）、云端更新确认弹窗（覆盖前强制生成 `pre_cloud_update` 快照）、单端缺失显式抉择、以及双端/外部三选一冲突 Diff 弹窗（任选一侧均自动将另一方写入历史快照或另存草稿箱）；
  - 对齐 Windows / macOS 快捷键展示与触发（`Cmd+Option+F` 替换、`Ctrl+Cmd+F` 专注）；
  - **状态栏语义修正**：移除状态栏的「草稿 N · 章节 M」全书规模统计（原实现易被误读为“当前章节”，且不在 UI 设计 §4.3 的规定范围内），改为显示当前文档位置（卷名 / 章序，草稿为「灵感与草稿箱 / 草稿 001」），与顶栏面包屑、编辑区位置标签共用 `activeLocation` 单一数据源；全书规模由字数明细卡片的「全书总字数」承担；
  - **云朵图标随健康度切换**（`sync-popover.tsx` 的 `SyncCloudIcon`）：正常与同步中使用 `Cloud`，未关联/冲突/云目录不可写/待确认等异常态切换为 `CloudOff`（云形 + 斜杠），与圆点颜色叠加表达六种同步状态；实测排除 `cloud-exclamation-point`、`cloud-sync`、`cloud-backup` 等细线变体——在状态栏 13–14px 常驻尺寸下会糊成一团。

### 自动化验证

| 命令 | 覆盖内容 |
| :--- | :--- |
| `cargo fmt --all -- --check` | Rust 全工作区格式化校验通过 |
| `cargo clippy --workspace --all-targets -- -D warnings` | 全工作区零告警 |
| `cargo test --workspace --lib --tests` | 160 核心单测 + 3 桌面壳单测 + M1(4) / M2(3) / M3(1) / M5(3 同步与实时监听 + 2 百万字压测与真实 WPS 云盘联调) 集成测试全部通过 |
| `pnpm typecheck` / `pnpm build` | TypeScript strict 零错误、Vite 生产构建通过 |
| `pnpm test` | Vitest 13 文件 72 项全部通过（新增跨平台快捷键 4 项、同步状态与 Watcher 冻结/热刷新 2 项） |
| `pnpm ui-check:m5` | 11 项无头浏览器断言（引导页云端导入、书架/工作台云朵与浮层、记录展开、四套主题巡检、无未实现占位入口） |
| `pnpm e2e:m5` | 23 项真实桌面端 WebView2 + WPS 云盘全链路断言（建库写稿、关联 WPS 云盘上云、Clean 热刷新、Dirty 冻结冲突仲裁与快照留存、云端更新确认与 `pre_cloud_update` 快照、空白环境从 WPS 云盘导入整库恢复） |
| `MEWSE_PIN_TEMP=1 pnpm tauri:build` | Windows 发布版 `target/release/mewse.exe` 与 NSIS 安装包 `Mewse_0.1.0_x64-setup.exe`（3.66 MiB）构建与启动冒烟通过 |

---

## V1.1 前端美化（第一轮：漫游切片主题色系统重塑）

### 交付内容

- **「漫游切片 · 三浅三深」六套独立氛围主题**（`src/styles/tokens.css`、`crates/mewse-core/src/config/app.rs`、`src/types/ipc.ts`）：
  - 兼容既有 `paper` / `white` / `green` / `dark` ID 升级为 **旧日书店 / 晴日明窗 / 林荫小道 / 冷月海港**，新增 **琥珀书房（`rain`）** 与 **午夜剧场（`theater`）**，日间三套 + 夜间三套各自拥有独立的底色层级、主点缀色（`--p-action`）、对话高亮色（`--dialogue`）、标签色、Toast 配色、Diff 高亮配色与阴影色温。
  - 码字热力图 5 档色阶与 Toast、历史对比 Diff 全端跟随当前主题，消除 `toaster.tsx` 遗留硬编码色值及 `color-mix()` Tailwind 任意值失效隐患。
- **专属环境微质感与细节微签章**（`src/styles/app.css`）：
  - 书架/引导页（`.mewse-ambient-page`）与工作台写作画布（`.mewse-ambient-paper`）叠加极轻纯 CSS 环境氛围光（`2%–7%` 透明度，旧日书店含极淡内联 SVG 棉纸噪点），不遮挡正文阅读与弹层层级；
  - 独占行 `---` 场景分割线（`hr.mewse-scene-divider`）与左侧目录当前章指示器（`.mewse-tree-indicator`）随 6 套主题呈现不同轻量微签章。
- **书架封面扩展与深色柔和适配**（`crates/mewse-core/src/book/meta.rs`、`src/components/library/cover-picker.tsx`、`book-card.tsx`）：
  - 保留原有 3 套封面（雾港 / 山间 / 夏日），新增 **旧巷（`terracotta`）/ 月窗（`moonlight`）/ 夜幕（`twilight`）** 共 6 套封面预设；
  - 3 套深色主题下通过 `.mewse-book-cover` 对封面柔和压暗并添极淡柔边，避免暗夜下刺眼突兀。
- **升级主题切换器与 200ms 柔和过渡**（`src/components/layout/theme-switcher.tsx`、`src/stores/index.ts`）：
  - 触发按钮采用双色质感徽点；浮层按「日间 / 夜间」分组排为 3×2 精致小样卡；
  - 仅在用户主动切换主题的 240ms 窗口内挂载 `html.theme-transitioning` 实现 200ms 柔和淡过渡（受 `prefers-reduced-motion` 自动约束）。
- **主题轻光影风物层（第二轮：克制氛围细节）**（`src/components/layout/theme-backdrop.tsx`、`library-page.tsx`、`onboarding-page.tsx`、`theme-switcher.tsx`）：
  - 为 6 套主题绘制纯 SVG 轻光影与极细线条风物意象（旧日书店衬页书签、晴日明窗斜射窗棂光带、林荫小道树影叶弧、冷月海港新月与长波水纹、琥珀书房台灯暖光晕、午夜剧场丝绒帷幕与舞台光），**仅落点在书架顶部留白、引导页背景与 3×2 主题小样明信片**，工作台写作画布保持完全纯净。
- **写作工作台克制精修与样式扫雷（第三轮）**（`tokens.css`、`app.css`、`workbench-page.tsx`、`split-view.tsx`、`find-replace-panel.tsx`、`sync-popover.tsx`）：
  - WebView2 / Chromium 主题化 `6px` 极细无箭头圆角滚动条（`@supports not selector(::-webkit-scrollbar)` 安全隔离），并微调深浅主题选区柔和对比度；
  - 工作台顶栏右侧分组隔离、单章工具栏普通态柔化淡驻；专注模式隐藏常驻单章栏消除重叠，升级为顶部悬停居中的毛玻璃轻量胶囊（`FocusTopBar`），单章查找浮层同步上移贴顶；
  - 双栏对照顶部去重（隐藏重复卷章面包屑）、分隔条减重为 `1px` 发丝线（保留 `9px` 透明拖拽热区与显隐握柄）、活动栏头顶部柔和主色边线标明焦点且保持两栏正文同等清晰度；
  - 修复同步浮层 3 处因 Tailwind v4 含逗号 `color-mix()` 任意值失效导致的警告胶囊/冲突横幅底色缺失。
- **书架卡片与弹窗抽屉精修（第四轮）**（`book-card.tsx`、`cover-picker.tsx`、`app.css`、`modal.tsx`、`popover.tsx`、`dropdown-menu.tsx`、`input.tsx`、`modal-host.tsx`、`cloud-update-modal.tsx`、`global-search-modal.tsx`、`toaster.tsx`、`typography-drawer.tsx`、`history-drawer.tsx`、`trash-drawer.tsx`）：
  - 书架作品封面与 6 套封面选择器同步添加实体书脊折缝与柔和纸面微光；`BookCard` 改用 Stretched-Button 结构使「更多」按钮自然居于标题行右侧并补齐 `paused` 暂停态标签；
  - 以零依赖原生 CSS keyframes 补齐弹窗、抽屉、浮层与 Toast 的轻快入场动效，并修复 Modal、全书检索与回收站抽屉的透明毛玻璃遮罩及全站 10+ 处含逗号 Tailwind `color-mix()` 失效类；
  - 统一排版/历史/回收站三大右侧抽屉顶底栏骨架：排版滑块新增主色进度填充轨道与悬停光环，历史快照列表升级为极简竖向时间线，回收站 180 天提示收敛至底栏并恢复 7 天内即将清除项暖橙警示。

### 自动化验证

| 命令 | 覆盖内容 |
| :--- | :--- |
| `cargo fmt --all -- --check` | Rust 全工作区格式化校验通过 |
| `cargo clippy -p mewse-core --all-targets -- -D warnings` | `mewse-core` 零告警通过 |
| `cargo test -p mewse-core` | 161 核心单测（含新增 `rain`/`theater` 与 6 封面预设测试）+ M1/M2/M3/M5 集成测试全部通过（`m5_stress_and_wps` 在 `--test-threads=1` 单独复测通过） |
| `pnpm typecheck` / `pnpm build` | TypeScript strict 零错误、Vite 生产构建通过 |
| `pnpm test` | Vitest 13 文件 72 项单测全部通过（`format.test.ts` 同步校验 6 主题、分组与 6 封面契约） |
| `pnpm ui-check` / `pnpm ui-check:m4` / `pnpm ui-check:m5` | 无头 Chrome 逐屏验证引导页、6 封面选择器、6 套主题书架与工作台画布、双栏/专注/快照/热力图与云同步浮层全绿通过并完成人工截图审阅 |

---

## 缺陷修复记录

### 启动失败：`原子替换目标文件失败：os error 2`

**现象**：冷启动停留在「启动时遇到问题 / 读写失败：原子替换目标文件失败：The system cannot find the file specified. (os error 2)」，偶发、可重试恢复。

**根因**：`src/main.tsx` 启用了 `React.StrictMode`，开发环境下挂载 effect 会执行两次，`useAppStore.boot()` 因此被并发调用两次。两次 `bootstrap()` 分别在独立线程上执行 `mount_workspace()`，而该函数会调用 `cleanup_temp_artifacts(root)` 递归清扫书库内全部 `.mewse.tmp`。时序上 A 线程写好自己的临时文件后、尚未 `rename` 时，B 线程的清理将其当作残留垃圾删除，A 线程随即 `rename` 失败并报 os error 2。生产构建不触发 StrictMode 双调用，故表现为“时好时坏”。

**修复**：
- `src/stores/index.ts`：新增模块级 `bootInFlight` 在途句柄，`boot()` 复用在途 Promise，保证引导只执行一次；
- `src/components/layout/error-boundary.tsx`（新增）：补齐渲染异常兜底，避免任意组件抛错导致整窗白屏；
- `src/App.tsx`：书架、工作台、引导页统一挂载 `ErrorBoundary`，并将 `ModalHost` / `Toaster` 提升为共享浮层；`WorkbenchRoute` 在作品缺失时回到书架，消除路由与界面不一致导致的空白。

### 点击作品后整窗白屏：`Maximum update depth exceeded`

**现象**：书架正常，点击作品进入工作台后窗口变为纯底色白屏，无任何提示。

**根因**：多处 Zustand selector 直接返回新建集合，典型写法 `useJournalStore((s) => s.data?.annotations ?? [])`。`?? []` 每次调用都创建新数组字面量，`useSyncExternalStore` 按引用比较，判定快照持续变化并立即重渲染，形成无限循环。控制台同时报 `The result of getSnapshot should be cached to avoid an infinite loop`，最终由 React 抛出 `Maximum update depth exceeded` 并卸载整棵组件树。

**影响范围**（6 处）：`annotation-popover.tsx`、`annotations-tab.tsx`、`notes-tab.tsx`、`foreshadows-tab.tsx`、`foreshadow-popover.tsx`，以及 `workbench-page.tsx` 中在 selector 内 `filter` 生成新数组的 `journalPendingCount`。

**修复**：上述集合类 selector 统一包裹 `zustand/react/shallow` 的 `useShallow` 做浅比较；`workbench-page.tsx` 改为先取稳定列表、再用 `useMemo` 计算待办计数。

**回归护栏**：新增 `src/stores/__tests__/selectorStability.test.ts`，锁定“内容相等但引用不同的集合应判等、内容变化必须判不等”的语义。

### 加固：临时文件清理引入保护窗口

前一条启动故障的前端修复只消除了“同一进程内两次并发挂载”这一条路径。`cleanup_temp_artifacts` 本身仍是“扫描全库、删除全部临时产物”，在多开实例、云盘同步进程并发读写等场景下依旧存在同一竞态。

**加固措施**（`crates/mewse-core/src/fs/atomic.rs`）：
- 新增常量 `TEMP_CLEANUP_GUARD = 60s`：最近 60 秒内改动过的临时产物视为“可能仍在写入”，不予清理；
- `cleanup_temp_artifacts(root)` 默认套用该保护窗口，另提供 `cleanup_temp_artifacts_with_guard(root, guard)` 供测试构造确定时序（`Duration::ZERO` 等价于无条件清理）；
- 元数据读取失败、或修改时间晚于当前时间（时钟回拨）的条目一律保守保留，绝不误删在途写入；
- 崩溃残留的临时文件必然早于保护窗口，因此自愈能力不受影响。

**回归护栏**：`fs::atomic` 模块新增 3 项单测——保护窗口内不删除、超龄文件仍清理、窗口常量边界，并在 `cleanup_removes_only_temp_artifacts` 中改用零窗口保持既有语义。

## 启动性能优化记录

### 优化：消除冷启动白屏

**现象**：应用启动后存在约四至五秒的白屏，之后才显示书库界面。

**分层归因**（实测）：

| 阶段 | 成本 | 可优化性 |
| :--- | :--- | :--- |
| WebView2 引擎初始化 | 约 300–800ms | 不可消除，属运行时固有成本 |
| 前端资源加载与解析 | dev 模式为秒级；生产构建约 100–300ms | dev 侧为开发期特性，生产侧可优化首帧表现 |
| `bootstrap_app` IPC 与书库扫描 | 实测数毫秒（测试书库 28 文件 / 24KB） | 当前非瓶颈 |

**关键结论**：dev 模式秒级白屏源于 Vite 不做打包——114 个源码模块与 41 个预打包依赖（合计 3.83MB）需逐个 HTTP 请求并现场编译。生产构建下前端为单个 JS bundle（1.13MB，经 `tauri-codegen` 编译期 brotli 压缩后约 330KB gzip）并内嵌进二进制，走进程内自定义协议读取，无网络往返。**该延迟仅存在于开发期，不影响发布版本。**

**生产构建后仍存在的白屏窗口**：WebView2 初始化阶段，以及「HTML 已解析 → React 首帧」空档。原 `index.html` 的 `#root` 为空、`<body>` 无背景色，且主题 CSS 由 `main.tsx` 以 ES 模块方式导入，JS 未执行前不存在任何主题样式；对深色主题用户表现为「纯白 → 突然变黑」的刺眼跳变。

**修复措施**（三层，均与 bundle 体积无关）：

1. **`index.html` 内联兜底背景**：在 `<head>` 内联 `<style>`，为六套主题各声明根元素 `background-color`，HTML 解析即生效。仅作用于 `html` 根元素——根元素背景按规范自动传播至整个画布，无需为 `body` 设背景。该样式块属未分层样式，优先级高于 `@layer base`，因此**不得在其中添加任何基础重置**（否则会覆盖 `tokens.css` 的全局重置）。
2. **首帧主题直达**：`applyThemeToDom` 将当前主题写入 `localStorage['mewse:theme']`；`index.html` 的 `<head>` 内联同步脚本在任何样式表与 bundle 加载前读取并设置 `data-theme`，非法或缺失值回落 `paper`。深色主题用户首帧即为深色。
3. **原生窗口底色**：`setup()` 中读取 `app_config.json` 的 `theme`，经 `theme_background_color` 映射为 RGB 后调用 `set_background_color`，覆盖 WebView 尚未绘制的内容空白期。此处刻意不写死 `tauri.conf.json` 的静态 `backgroundColor`——配置是静态的，而主题可由用户切换，静态色会在深色主题下先闪浅色。

三处色值与 `styles/tokens.css` 各主题 `--bg` 严格一致：`paper #f6f1e7`、`white #f4f6f9`、`green #ecf2ea`、`dark #151b23`、`rain #1d1a16`、`theater #1b1822`。

**验证**：`pnpm typecheck` 与 `pnpm build` 通过（`dist/index.html` 由 551B 增至 1.60kB）；`cargo check -p mewse` 与 `cargo fmt --all --check` 通过。`cargo clippy` 因运行中的 `mewse.exe` 占用 `target/` 目录（os error 32）未能执行，需关闭应用后复验。

### 优化：打包版残留白屏的二次定位

**现象**：上述三层措施打包安装后，实测仍有约 0.5s 白屏。

**根因**：`Window::set_background_color` 只作用于**窗口层**，不覆盖 WebView2 自身的白色背景。而 Tauri 的窗口创建发生在用户 `setup` 回调**之前**（`tauri/src/app.rs:2691-2692` 遍历 `app.windows` 创建窗口，`:2697` 才调用用户 setup），因此原实现属于事后补救，WebView2 初始化阶段的白色已先行呈现。

对比两个 API 的作用域（`tauri/src/webview/webview_window.rs`）：

- `WebviewWindowBuilder::background_color`（:1248-1250）：同时设置 `window_builder` 与 `webview_builder`；
- `Window::set_background_color`（:1906-1912）：仅设置窗口层。

**修复**：将 `tauri.conf.json` 中主窗口设为 `create: false`，改由 `setup()` 内用 `WebviewWindowBuilder::from_config(...).background_color(color).build()` 手动创建，使底色在窗口与 webview 诞生之初即生效。窗口不做延迟显示。

**已否决的方案**：曾尝试 `visible: false` + `on_page_load(Started)` 时 `show()`。实测该回调触发时窗口尺寸仅为 4×4 像素（布局尚未建立），`show()` 反而打乱正常显示时序；若改用 `Finished` 事件则窗口要等到页面加载完成才出现，启动手感变差。两者均不采用。

**另注**：产物路径为 workspace 根目录下的 `target/release/`（非 `src-tauri/target/release/`），因本项目为 Cargo workspace。安装包位于 `target/release/bundle/nsis/`。

---

> **环境提示**：本机 `x86_64-pc-windows-gnu` 工具链的 `cc1.exe` 运行时报 `0xC0000135`（缺少 `libgmp-10.dll` 等依赖），症状是 `cargo test`/`cargo build` 在 `collect2.exe: error: ld returned 53` 失败，且即使是最简单的 C 程序也无法编译。根因是 `C:\msys64\ucrt64\bin` 未加入 `PATH`。运行前需执行：
>
> ```powershell
> $env:PATH = "C:\msys64\ucrt64\bin;C:\Users\JL1325\.cargo\bin;$env:PATH"
> ```

