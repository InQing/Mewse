# Mewse（喵织梦）V1 开发进度跟踪

- **当前总体状态**：M1（工程底座、三级存储与书库/书架闭环）已完成并通过验收
- **最近更新时间**：2026-11-21
- **配套计划**：[`开发计划.md`](开发计划.md)

---

## 阶段进度总览

| 阶段 | 内容概述 | 状态 | 备注 |
| :--- | :--- | :---: | :--- |
| **前置设计** | V1 需求分析、UI 设计、功能设计、架构设计与开发计划 | ✅ 已完成 | 所有设计文档已对齐至 v1.0 / v1.1 |
| **M1** | 工程底座、三级存储与书库/书架闭环 | ✅ 已完成 | 2026-11-21 通过全部验收项 |
| **M2** | 三段式目录、纯文本导入与 180 天回收站 | ⬜ 未开始 | 下一步启动项，依赖 M1 |
| **M3** | 核心纯文本编辑器、排版引擎与单章交付 | ⬜ 未开始 | 依赖 M2 |
| **M4** | 双栏实时同编、专注模式、历史快照与码字日历 | ⬜ 未开始 | 依赖 M3 |
| **M5** | 外部变更感知、云端双向备份与封版验收 | ⬜ 未开始 | 依赖 M4 |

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

## 已知环境约束

- **Windows 强制完整性标签（MIC）与沙箱遗留权限约束**：
  - 在受限写入沙箱中操作工作区时，沙箱曾向项目根目录写入 `Mandatory Label\Low Mandatory Level:(OI)(CI)(NW)` 继承标签。由于 Windows 会依据可执行文件自身的完整性标签降级子进程权限，继承了 `Low` 标签的 `target/debug/mewse.exe` 即便在本机桌面 PowerShell 中启动，也会被降级为低完整性进程，并在 Tauri 创建 `%LOCALAPPDATA%\com.mewse.app`（`tauri/src/manager/webview.rs`）时触发 `No-Write-Up` 策略拦截，表现为 `Failed to setup app: 拒绝访问。 (os error 5)`。
  - 2026-11-21 已通过补齐用户目录继承完全控制权并将工作区完整性级别恢复为 `Medium` 解决该问题，实测验证 `pnpm tauri:dev` 可正常启动主窗口「Mewse 喵织梦」并完成 `%APPDATA%\com.mewse.app\app_config.json` 初始化。
  - [`scripts/tauri-launcher.mjs`](../../scripts/tauri-launcher.mjs) 已补充 Windows 完整性标签前置检查，若再次残留 `Low Mandatory Level` 将在启动前输出明确诊断与恢复命令。
- Rust 工具链安装在 `D:\soft\rust`，已写入用户级环境变量（`RUSTUP_HOME`、`CARGO_HOME`、`PATH`），新终端自动生效。
- 构建与测试在受限环境下需将 `TEMP`/`TMP` 指向工作区（`target/cl-tmp`），否则 MSVC 中间文件与 `tempfile` 会被系统临时目录权限阻断。
- **WebView2 表单自动填充不受 `autocomplete="off"` 约束**：Windows 侧会针对输入框弹出「保存的信息」候选浮层，遮挡弹窗内容。该行为由 WebView2 的浏览器级设置 `IsGeneralAutofillEnabled` 控制（默认为开），必须通过 `src-tauri/tauri.conf.json` 窗口项 `generalAutofillEnabled: false` 关闭（Tauri 2.11+ 透传至 `wry`，在创建 WebView 时写入）；前端 `Input`/`Textarea` 的 `autoComplete="off"` 仅作非 Windows 平台的兜底。

---

## M2 待办清单（下一阶段）

- [ ] 工作台路由与三段式目录树（草稿箱 / 卷章 / 回收站入口）
- [ ] 卷、章、草稿新建/重命名与两段式防撞拖拽重排
- [ ] 外部 `.txt` 只读导入（编码嗅探、首数字排序、段首净化、`countedBaseline` 固化）
- [ ] 作品级回收站（软删除、只读预览、剩余天数、恢复去向引导、彻底删除、180 天巡检）
- [ ] `panel:tree` 相关 IPC 命令与类型契约补齐
