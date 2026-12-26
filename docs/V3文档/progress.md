# Mewse V3 开发进度

> 本文件追踪 V3 各阶段的实际交付与验收状态，要求与代码实现及验证结果严格一致。

---

## 阶段总览

| 阶段 | 目标范围 | 状态 | 完成日期 |
| :--- | :--- | :--- | :--- |
| 阶段一：AI 引擎底座与魔法小黑猫「Mewse」 | Rust 三协议流式 LLM 引擎 · Level 1 密钥隔离存储 · 桌宠渲染与弧形技能环 · 技能注册表 · 「问问缪斯」与「模型设置」闭环 | **开发中（S1-1 ~ S1-3 已完成）** | — |
| 阶段二：上下文与提示词组装 & 核心创作技能 | 上下文积木引擎 · 预算裁剪 · 提示词组装层 · 行内预览/Diff 采纳容器 · 首批高频正文技能 | 远景草案（待阶段一完成后细化） | — |
| 阶段三：全书深度辅助与自定义技能生态 | AI 单章摘要（复用 `chapterSummary` 槽位）· AI 校对与一致性体检 · 自定义技能与模型路由 | 远景草案（随灵感迭代补充） | — |

---

## 阶段一前置已完成交付项

### 1. 桌宠五态立绘定妆（Commit `0b49ee9`）
- 补齐剩余三态原画并完成无损归档（`1024×1024` JPEG，共享同一端坐剪影基线）：
  - `docs/V3文档/assets/mascot/mewse-awake.jpg`
  - `docs/V3文档/assets/mascot/mewse-sleeping.jpg`
  - `docs/V3文档/assets/mascot/mewse-thinking.jpg`
  - `docs/V3文档/assets/mascot/mewse-done.jpg`
  - `docs/V3文档/assets/mascot/mewse-error.jpg`
- 同步定稿 [桌宠立绘与提示词.md](桌宠立绘与提示词.md)。

### 2. 方案 A 透明 WebP 管线与 `MewseMascot` 渲染组件（Commit `81d401c`）
- 新增零依赖无头 Chrome/Edge Canvas 去底与导流管线 `scripts/process-mascot.mjs`，生成 5 张同坐标系 `384×384` 透明 WebP（总计 105.9 KB）至 `src/assets/mascot/`，并修复 `thinking` 态帽尖月亮周围淡暖黄光晕残留。
- 在 `src/styles/tokens.css` 为全部 6 套护眼主题补充 `--mascot-filter`、`--mascot-sparkle-gold`、`--mascot-sparkle-lilac`；在 `src/styles/app.css` 落地纯 CSS 五态微动效与 `prefers-reduced-motion` 退化规则。
- 落地 `src/components/mascot/sprites.ts` 与 `src/components/mascot/mewse-mascot.tsx`（含零成本 `awake`/`sleeping` 随机眨眼与按需轻 SVG 星光叠层）及 4 项单元测试。
- 已通过 `pnpm typecheck && pnpm test && pnpm build`（26/26 测试文件、126/126 用例全绿）及 6 主题视觉矩阵巡检。

### 3. 阶段一详细设计文档与开发计划（2026-12-26）
- 完成 [阶段一-设计文档.md](阶段一-设计文档.md)（v1.0）：确立 Rust 异步流式三协议引擎（`reqwest` async + `tokio::select!` 取消、零依赖 SSE 解码器、URL 智能补齐）、Level 1 独立敏感文件 `ai_config.json`、Tauri 节流广播、`PanelKind::Muse` 多窗接入、边缘吸附与防裁切弧形技能环数学模型、声明式技能注册表及验证清单。
- 完成 [阶段一-开发计划.md](阶段一-开发计划.md)（v1.0）：固化 S1-1 ~ S1-4 分步里程碑、文件清单、跨层技术红线与风险应对策略。

---

## 阶段一开发子步骤追踪

| 步骤 | 名称 | 核心范围 | 状态 | 完成日期 |
| :--- | :--- | :--- | :---: | :--- |
| **S1-1** | Rust LLM 领域内核与配置扩展 | `crates/mewse-core/src/llm/`、`MewseError::Llm`、`MascotPrefs`/`MusePrefs`、三协议 Mock Server 集成测试 | **已完成并验收** | 2026-12-26 |
| **S1-2** | Tauri IPC、多窗接入与前端 Store | `src-tauri/src/llm_ipc.rs`、`PanelKind::Muse`、`default.json` 权限、契约/Mock 流、`useLlmStore`/`useMuseStore` | **已完成并验收** | 2026-12-26 |
| **S1-3** | 模型设置弹窗与「问问缪斯」面板 | `llm-settings-modal.tsx`、`settings-drawer.tsx`「AI 助手」分区、`muse-panel.tsx`、`?window=muse` 路由 | **已完成并验收** | 2026-12-26 |
| **S1-4** | 桌宠宿主、弧形技能环与全量自检 | `mascotGeometry.ts`、`src/ai/skills/`、`mascot-dock.tsx`、快捷键、单测与 `ui-check-v3-s1.mjs` 六主题验收 | 待开工 | — |

---

## S1-1：Rust LLM 领域内核与配置扩展交付清单

### 1. 变更与新增范围
- **依赖与错误模型**（`Cargo.toml`、`crates/mewse-core/Cargo.toml`、`crates/mewse-core/src/error.rs`、`crates/mewse-core/src/lib.rs`）
  - 复用现有 `reqwest 0.13.5` 原生异步 `Response::chunk().await`，引入工作区 `tokio` 轻量特性（运行依赖 `sync`/`time`/`rt`，测试依赖 `macros`/`rt-multi-thread`/`net`/`io-util`）；
  - 新增 `MewseError::Llm { kind, status, message, retryable }` 变体及构造方法 `MewseError::llm(...)`；导出 `pub mod llm;`。
- **Level 1 非敏感配置扩展**（`crates/mewse-core/src/config/app.rs`）
  - 新增 `MascotPrefs`（`visible` / `edge` / `offsetYRatio`，含 `NaN` 与区间 `[0.06, 0.94]` 钳位）与 `MusePrefs`（同构于 `JournalPrefs` / `AssistantPrefs` 的三态窗口偏好），兼容旧版 `app_config.json` 缺省字段。
- **多协议异步流式 LLM 内核**（`crates/mewse-core/src/llm/`，全程 `#![forbid(unsafe_code)]`，非测试代码零 `unwrap`/`expect`）
  - `types.rs`：协议/代理/配置/脱敏视图 `LlmProfileView`/请求/流事件/错误分类枚举及 Unicode 安全 `mask_api_key`。
  - `endpoint.rs`：Scheme 校验（仅放行 `http`/`https`）、三协议智能路径补齐与 `useExactEndpoint` 开关、自定义请求头与手动代理 URL 校验。
  - `error_map.rs`：HTTP 401/402/404/429/400/422/5xx 与网络/超时异常归一化，含响应体摘要提取与 HTML 错误页过滤。
  - `sse.rs`：零依赖字节流增量 SSE 状态机解码器（UTF-8 多字节单字节切分不乱码、`\r\n`/`\n` 混排、注释心跳跳过、多行 `data:` 拼接、EOF flush）。
  - `config.rs`：独立敏感文件 `<app_data_dir>/ai_config.json` 原子读写、损坏自动备份（`ai_config.corrupt-<ts>.json`）、Unix `0600` 权限收紧、档案 CRUD（保留/清空密钥规则与默认项自动顺延）。
  - `adapters/`：`openai_chat.rs`（空 Key 免密、`stream_options` HTTP 400 自动透明回退 1 次、`reasoning_content`/`reasoning` 及首部跨分片 `<think>...</think>` 状态机兜底、延迟发 `Done` 防丢后置 `usage`）、`openai_responses.rs`（`instructions` + `input_text`/`output_text`、`response.completed`/`failed`）、`anthropic_messages.rs`（`x-api-key` + 可覆盖 `anthropic-version`、顶层 `system` 抽离、相邻同角色合并、`max_tokens` 默认 `4096`）。
  - `client.rs` & `mod.rs`：首响与逐 chunk 空闲超时（防长流截断）、`tokio::select! { biased; }` 毫秒级取消断连、严格单终态保障、最小成本探针 `test_connection`（支持未保存草稿继承原密钥）、`LlmCoordinator`（含 `LlmExecutionContext` 与 RAII `ActiveStreamGuard`）。
- **端到端集成测试**（`crates/mewse-core/tests/v3_llm_engine.rs`）
  - 基于 `tokio::net::TcpListener` 纯本地回环 Mock HTTP/SSE Server，完整覆盖三协议流式、UTF-8 单字节切分、`stream_options` 400 自动回退、`<think>` 跨分片拆分、0ms 取消无句柄泄漏、401/402/429/404/500 错误归一化、已存/草稿测通及 `ai_config.json` 物理隔离脱敏。

### 2. 验证结果
- `cargo fmt --all -- --check`：通过
- `cargo clippy --workspace --all-targets -- -D warnings`：零告警通过
- `cargo test -- --quiet`：全部通过
  - `mewse-core` 单元测试：231 passed, 0 failed
  - `mewse-core` 集成测试：31 passed, 0 failed（含 `v3_llm_engine` 6/6，`m1_lifecycle` 4/4，`m2_workbench` 3/3，`m3_editor_pipeline` 1/1，`m5_stress_and_wps` 2/2，`m5_sync_and_watcher` 3/3，`v2_assistant` 5/5，`v2_journal` 6/6，`v2_studio` 1/1）
  - `mewse_app`（`src-tauri`）单元测试：3 passed, 0 failed

---

## S1-2：Tauri IPC 通道、多窗接入与前端 Store / Mock 流交付清单

### 1. 变更与新增范围
- **Rust 桌面壳**（`src-tauri/src/llm_ipc.rs`、`lib.rs`、`editor_ipc.rs`、`panel_window_ipc.rs`、`capabilities/default.json`）
  - 新增 `llm_ipc.rs`：实现 10 个异步 IPC 命令（档案 CRUD、代理设置、一键测通、流式启停、桌宠/缪斯偏好持久化）及 `DeltaCoalescer`（`24ms` / `64 bytes` 窗口）跨窗广播节流器，附单测；采用 `AtomicU64` + 毫秒时间戳生成请求 ID（零新增依赖）；
  - `AppState` 装配 `LlmCoordinator`，`confirm_app_close` 退出前调用 `cancel_all()` 释放所有在途连接；
  - `panel_window_ipc.rs` 扩展 `PanelKind::Muse`（`340×420` 最小尺寸、标题「问问缪斯」），复用既有三态停靠与跨窗拖拽内核；
  - `capabilities/default.json` 补齐 `["main", "studio", "journal", "assistant", "muse"]`，保持零网络与零任意路径 FS 最小权限。
- **前端契约、Mock 流与 Store**（`src/types/ipc.ts`、`src/services/ipc.ts`、`src/stores/llm.ts`、`src/stores/muse.ts`、`src/stores/index.ts`、`src/main.tsx`、`src/App.tsx`、`src/components/studio/studio-dock-overlay.tsx`、`src/pages/workbench-page.tsx`、`src/pages/panel-window-page.tsx`、`src/components/panel/preview-floating-panel-host.tsx`）
  - 对齐 `MewseErrorCode`（`'LLM'`）、`PanelId`（`'muse'`）、`MascotPrefs`/`MusePrefs` 与全部 LLM 契约类型；`PanelWorkbenchAction` 新增 `'open-llm-settings'`；
  - 浏览器预览模式完成 `localStorage` 脱敏配置持久化、连通性模拟验证与可中止分段 Mock 流（`thinkingDelta` → `textDelta` → `usage` → `done`/`cancelled`）；
  - 新增 `useLlmStore`（仅持有脱敏视图）与 `useMuseStore`（接入 `panel-dock.ts` 单槽位互斥、内存会话、全局流式广播跨窗同步与 `requestId` 一致性对齐）；
  - `src/stores/index.ts` 扩展 `mascotPrefs`、`musePrefs` 初始化及 `llm-settings` 弹窗类型。
- **单元测试**（`src/stores/__tests__/llmStore.test.ts`、`src/stores/__tests__/museStore.test.ts`）
  - 覆盖脱敏配置增删改/测通/错误状态、单槽位互斥、思考与正文流式聚合、停止取消、失败重试及跨窗流式状态同步。

### 2. 验证结果
- `cargo fmt --all -- --check`：通过
- `cargo clippy --workspace --all-targets -- -D warnings`：零告警通过
- `cargo test -- --quiet`：266 passed, 0 failed（含 `src-tauri` `DeltaCoalescer` 单测共 4/4）
- `pnpm typecheck`：通过（0 错误）
- `pnpm test`：28/28 测试文件、131/131 用例全部通过

---

## S1-3：「AI 模型设置」双栏弹窗与「问问缪斯」三态对话面板交付清单

### 1. 变更与新增范围
- **「AI 模型设置」双栏弹窗与设置抽屉集成**（`src/components/modals/llm-settings-modal.tsx`、`modal-host.tsx`、`src/components/workbench/settings-drawer.tsx`）
  - 左栏管理模型档案列表（含默认徽标、`+ 新建`）与「网络与代理」视图；右栏提供常见供应商快捷预设芯片（`OpenAI` / `DeepSeek` / `Anthropic` / `Ollama` / `自定义中转`）、协议下拉（基于 Radix `DropdownMenu z-[60]`，禁用原生 `<select>`）、API Key 显隐切换与留空保留/显式清除、折叠高级参数区（原样完整端点、Temperature、最大输出 Token、自定义请求头增删行）、就地测试反馈与内联不可逆删除确认；
  - 工作台「设置」抽屉新增「AI 助手」分区：包含「显示魔法小黑猫 Mewse」开关与「AI 模型设置」直达入口，「恢复默认」同步复位桌宠显隐。
- **「问问缪斯」三态对话面板**（`src/components/muse/muse-markdown.tsx`、`muse-message-item.tsx`、`muse-panel.tsx`）
  - 纯 React 节点轻 Markdown 渲染器（零 `dangerouslySetInnerHTML`，支持标题、围栏代码块复制、引用、列表与行内格式）；
  - 思考过程独立可折叠区域（生成中展开提示「思考中…」，结束后可自由折叠）、智能贴底滚动、防中文 IME 组字回车误发送、生成中切「停止」、一键复制/Token 用量/重试；
  - 未配置模型态展示居中 `MewseMascot` 与「配置模型」主按钮，零冗余解释性小字。
- **三态宿主接入**（`src/pages/workbench-page.tsx`、`src/pages/panel-window-page.tsx`、`src/components/panel/preview-floating-panel-host.tsx`）
  - 主窗单槽位停靠/独占、浏览器预览悬浮宿主与系统级独立悬浮窗 `?window=muse` 全面打通（工作台顶栏保持克制未新增按钮）。
- **单元测试**（`src/components/muse/__tests__/museMarkdown.test.tsx`）
  - 覆盖 Markdown 块级/行内渲染与 `<script>` / `<img onerror>` 纯文本安全转义。

### 2. 验证结果
- `pnpm typecheck`：通过（0 错误）
- `pnpm test`：29/29 测试文件、133/133 用例全部通过
- `pnpm build`：通过（2408 modules transformed, 6.62s）
- Rust 侧 S1-3 无源码变动，沿用 S1-2 全绿基线（`266 passed, 0 failed`）
