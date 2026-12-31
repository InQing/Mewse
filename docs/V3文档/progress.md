# Mewse V3 开发进度

> 本文件追踪 V3 各阶段的实际交付与验收状态，要求与代码实现及验证结果严格一致。

---

## 阶段总览

| 阶段 | 目标范围 | 状态 | 完成日期 |
| :--- | :--- | :--- | :--- |
| 阶段一：AI 引擎底座与魔法小黑猫「Mewse」 | Rust 三协议流式 LLM 引擎 · Level 1 密钥隔离存储 · 桌宠渲染与弧形技能环 · 技能注册表 · 「问问缪斯」与「模型设置」闭环 | **已完成并验收** | 2026-12-26 |
| 阶段二：Writing Agent 核心闭环 | 双轨交互（统一原地浮卡 + 一书一主线/轻量旁聊）· 四大内置技能（润色/续写/设定台增删改查/单章摘要）· 默认骨架与设定台关键词召回 · 独立前情提要 · 两层 Markdown 记忆 · 统一权限矩阵（提案/全自动/记忆免审批 + 一键撤回）与纯 Rust Agent 内核 | **设计已定稿**（待制定开发计划） | — |
| 阶段三：自定义技能生态与多模型路由 | 弧形环「缪斯信息」微调与自定义 Skill（Level 2 同步）· 按技能多模型路由 · 进阶全书辅助备选 | 远景草案（随阶段二演进细化） | — |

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
| **S1-4** | 桌宠宿主、弧形技能环与全量自检 | `mascotGeometry.ts`、`src/ai/skills/`、`mascot-dock.tsx`、快捷键、单测与 `ui-check-v3-s1.mjs` 六主题验收 | **已完成并验收** | 2026-12-26 |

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

---

## S1-4：工作台桌宠宿主、边缘感知弧形技能环、技能注册表与全量验收交付清单

### 1. 变更与新增范围
- **几何纯函数与单测**（`src/utils/mascotGeometry.ts`、`src/utils/__tests__/mascotGeometry.test.ts`）
  - 封装边缘停靠计算（避让顶部 44px 单章章节栏）、拖拽限幅、水平中线弹性吸附、`offsetYRatio` 归一化、四象限基准角水平镜像、动态角距（`n = 1..6`）、视口安全钳位及 SVG 透明扇形安全走廊路径生成。
- **前端声明式技能注册表**（`src/ai/skills/types.ts`、`registry.ts`、`builtin.ts`、`index.ts`、`__tests__/skillsRegistry.test.ts`）
  - 严格遵守「零不可用占位按钮」红线，默认仅注册 `ask-muse`（「问问缪斯」，`order: 10`）与 `model-settings`（「模型设置」，`order: 20`）2 项真实闭环入口，预留阶段二动态注册与运行时过滤接口。
- **工作台桌宠宿主与快捷键**（`src/components/mascot/mascot-dock.tsx`、`src/styles/app.css`、`src/pages/workbench-page.tsx`、`src/utils/shortcuts.ts`、`src/utils/__tests__/shortcuts.test.ts`、`src/stores/index.ts`）
  - 挂载于正文画布容器 `editorPaneRef` 内（随右侧停靠面板自动收缩贴合、绝不压住面板），`F11` 专注模式自动隐退、`Esc` 退出精准还原；
  - 五态优先级状态机（`thinking > error > done > awake > sleeping`）、`6px` 点击/拖拽阈值、`180ms`/`320ms` 防误触、透明扇形安全走廊、全链路 `preventDefault()` 保护 Tiptap/ProseMirror 焦点与划词选区；
  - 新增 `isMuseShortcut`（`Ctrl/Cmd + Shift + M`），与批注快捷键 `Ctrl/Cmd + Alt + M` 完全互斥；修复 `stores/index.ts` 冷启动 `anyMainDockedOpen` 单槽位判断。
- **无头 Chrome 自检与视觉修复**（`scripts/ui-check-v3-s1.mjs`、`src/styles/app.css`、`src/components/modals/llm-settings-modal.tsx`）
  - 修复 `.mewse-mascot-stage` 缺少 `display: block` 导致 5 层 WebP 塌缩为 `0×0` 的隐身问题，并增补渲染尺寸 `>= 70×70` 断言；
  - 将 `MascotDock` 拖拽移动与抬起监听提升至 `window` 捕获阶段，修复 `preventDefault()` 环境下快速拖拽丢帧的问题；
  - 精简已保存 API Key 占位符为 `已保存 sk-****xxxx`（不被密码显隐图标截断），并设置弹窗打开自动聚焦档案名称输入框。

### 2. 验证结果
- `scripts/ui-check-v3-s1.mjs`：**21/21 断言 `[PASS]`**、控制台 0 error / 0 uncaught exception；肉眼巡检全部 6 套护眼主题（`paper` / `white` / `green` / `dark` / `rain` / `theater`）及 `AI 模型设置` 弹窗截图，边缘干净、弧形双按钮排布协调、零重叠零裁切。
- `cargo fmt --all -- --check`：通过
- `cargo clippy --workspace --all-targets -- -D warnings`：零告警通过
- `cargo test -- --quiet`：**266 passed, 0 failed**（`mewse-core` 单测 231 + 集成测试 31 + `mewse_app` 单测 4）
- `pnpm typecheck`：通过（0 错误）
- `pnpm test`：**31/31 测试文件、140/140 用例全部通过**
- `pnpm build`：通过（2413 modules transformed, 1.35s）

---

## 阶段一体验增强：模型字段下拉化与 `/models` 自动拉取（2026-12-28）

### 1. 变更与新增范围
- **Rust 核心层**（`crates/mewse-core/src/llm/types.rs`、`endpoint.rs`、`client.rs`、`mod.rs`）
  - 新增 `LlmModelInfo`、`LlmListModelsRequest`（无需先填档案名或模型 ID）、`LlmListModelsResult`；
  - 新增 `resolve_models_url` 与 `is_same_origin`：支持自动剥离推理后缀（`/chat/completions` / `/responses` / `/messages`）、版本后缀（`/v[0-9]+$`）并智能补齐 `/v1/models`；`useExactEndpoint` 下仅推断明确后缀路径，避免向未知地址盲发探测；
  - 新增 `client::list_models` 与 `parse_models_response`：兼容 OpenAI / DeepSeek / Anthropic（含 `display_name` 与 `x-api-key` + 可覆盖 `anthropic-version`）/ OneAPI / Ollama（`models[].name`）及纯字符串数组响应，自动去重排序；带 15s 超时上限、5 MiB 响应体上限及 404 专用中文提示；
  - `LlmCoordinator::list_models` 引入**同源密钥守卫**：未传新密钥时仅在与已存档案同源（scheme + host + port 一致）时复用已保存 API Key，防止编辑域名期间自动拉取泄露原密钥。
- **Tauri IPC 与前端契约**（`src-tauri/src/llm_ipc.rs`、`src-tauri/src/lib.rs`、`src/types/ipc.ts`、`src/services/ipc.ts`）
  - 新增并注册 `list_llm_models_cmd`，同步补齐 TS 类型契约与浏览器预览模式 Mock 分支。
- **可搜索模型下拉选择器与 `Esc` 捕获修复**（`src/components/modals/llm-model-picker.tsx`、`llm-settings-modal.tsx`、`src/pages/workbench-page.tsx`）
  - 以 Radix `Popover`（`z-[60]`）替代原纯文本「模型 ID」输入框，与右侧 `API Key` 等高（`42px`）对齐；填写有效 `http(s)://` 地址（或变更协议/密钥/请求头）后 `600ms` 防抖自动拉取可用模型列表，含乱序响应丢弃与端点切换清旧列表保护；
  - 下拉内支持实时搜索、键盘上下选择与 `Enter` 确认、手动刷新按钮，以及无 `/models` 接口或未收录模型时的「使用『xxx』」自定义 ID 兜底；无冗余解释性小字；
  - 修复 `workbench-page.tsx` 全局 `window` 捕获阶段 `Escape` 监听误关外层弹窗的问题：检测到已展开的 Radix 浮层（`[data-radix-popper-content-wrapper] [data-state="open"]`）时优先放行由 Radix 收起当前浮层。
- **测试补齐**（`crates/mewse-core/tests/v3_llm_engine.rs`、`src/components/modals/__tests__/llmModelPicker.test.ts`、`scripts/ui-check-v3-s1.mjs`）
  - 新增本地回环 Mock `/models` 集成测试，覆盖 OpenAI / Anthropic 协议头与自定义版本头覆盖、排序去重、同源复用、跨源禁发原密钥与 404 提示；
  - 新增 `canAutoFetchModels` 边界单测及无头 Chrome 模型下拉/搜索/自定义 ID 兜底/`Esc` 仅关下拉断言。

### 2. 验证结果
- `cargo fmt --all -- --check`：通过
- `cargo clippy --workspace --all-targets -- -D warnings`：零告警通过
- `cargo test -p mewse-core -- --quiet`（隔离 `CARGO_TARGET_DIR` 避免占用运行中桌面实例）：**233 项单元测试 + 32 项集成测试全部通过**（`v3_llm_engine` 7/7）
- `src-tauri` 测试构建编译通过；隔离目标目录直接启动 `mewse_app` 测试可执行文件时因 `0xc0000139`（`STATUS_ENTRYPOINT_NOT_FOUND`）未能执行（未改动既有 `src-tauri` 测试代码，桌面端当前正在运行占用默认 `target/debug`）
- `pnpm typecheck`：通过（0 错误）
- `pnpm test`：**32/32 测试文件、142/142 用例全部通过**（注：后续 `workbench-page.tsx` 仅补入 5 行 `Escape` 放行守卫，已通过 `pnpm typecheck`、`pnpm build` 及 Chrome 实测）
- `pnpm build`：通过（2414 modules transformed, 10.93s）
- `scripts/ui-check-v3-s1.mjs`（`http://127.0.0.1:1420/`）：模型下拉渲染、自动列表展示、自定义 ID 兜底、`Esc` 仅收起下拉框、测试连接、脱敏保存、问问缪斯停靠/流式/专注模式及控制台 `0 error` 全部 `[PASS]`；复查 `shots/v3-s1-model-picker.png` 与 `shots/v3-s1-modal-settings.png` 视觉对齐良好（注：脚本既有 `img.complete` 400ms 时序检查出现 1 次抖动，实际尺寸已渲染为 `76×76`）。

---

## 阶段一视觉增强：桌宠弧形技能环绘本风魔法道具图标（2026-12-28）

### 1. 变更与新增范围
- **绘本风彩色 SVG 魔法道具图标**（`src/components/mascot/skill-icons.tsx`）
  - 对齐 `mewse-awake.webp` 定妆画风（深梅紫 `#4b3154` 圆角描边、薰衣草紫与暖金星光渐变、轻量贴纸柔边），新增 `MagicBookIcon`（「问问缪斯」星纹魔法书）与 `MagicAstrolabeIcon`（「模型设置」金色魔法星盘齿轮，中心嵌入领结同款暖金四角星核）。
- **技能注册表向后兼容扩展**（`src/ai/skills/types.ts`、`builtin.ts`、`index.ts`）
  - 将 `AiSkillDefinition.icon` 放宽为通用 `AiSkillIcon` 组件类型（保持对 `LucideIcon` 完全兼容），并新增可选 `iconVariant?: 'charm' | 'glyph'` 区分无框浮空魔法道具与传统圆底单色图标；阶段一 2 项内置技能默认绑定 `charm` 变体。
- **无框浮空技能环与六主题适配**（`src/utils/mascotGeometry.ts`、`src/components/mascot/mascot-dock.tsx`、`src/styles/tokens.css`、`src/styles/app.css`）
  - 结合工作台实屏视觉比例，将工作台桌宠主体放大至 `MASCOT_SIZE = 120`，并针对 1:1 立绘四周固有透明留白（左 15.0% / 右 16.7% / 上 8.6% / 下 9.9%）引入贴合真实剪影的紧凑停靠容器（`MASCOT_DOCK_WIDTH = 92`、`MASCOT_DOCK_HEIGHT = 106`、`MASCOT_MARGIN = 4`、`MASCOT_TOP_SAFE_INSET = 52`），通过 `--mascot-dock-width`/`--mascot-dock-height` 动态联动消除样式硬编码并校准状态徽点；技能道具收精致为 `34px`（热区 `SKILL_BUTTON_SIZE = 36`），弧形半径收紧为 `RING_RADIUS = 78`（安全走廊增量 `CORRIDOR_EXTRA_RADIUS = 28`），在保持四角与极窄画布零裁切的前提下使猫体紧贴边缘（视觉边距约 `8–10px`）、展开技能环后仍与正文留足安全距离；
  - 全部 6 套护眼主题新增 `--mascot-skill-sticker`、`--mascot-skill-filter`、`--mascot-skill-hover-filter`（浅色奶油贴纸微边 + 温润投影；深色柔化半透微边 + 丁香/暖金微光）；
  - 去除 `charm` 按钮圆形硬边框底盘，将投影光晕与悬停微动效（轻盈错峰悬浮、魔法书回正、星盘齿轮旋转 28°、星芒轻闪）收敛于图标内部容器 `.mewse-mascot-skill-charm`，并改为标签胶囊随停靠侧向画布内侧平滑滑出，杜绝光晕糊字与相邻图标遮挡；完整支持 `prefers-reduced-motion` 退化。
- **单元测试补充**（`src/components/mascot/__tests__/mewseMascot.test.tsx`、`src/utils/__tests__/mascotGeometry.test.ts`）
  - 新增内置技能 `charm` 变体绑定与两枚魔法道具 SVG 独立渲染断言，并将几何边界单测对齐 `MASCOT_DOCK_WIDTH` 与 `MASCOT_MARGIN`。

### 2. 验证结果
- `pnpm typecheck`：通过（0 错误）
- `pnpm test`：**32/32 测试文件、143/143 用例全部通过**
- `pnpm build`：通过（2415 modules transformed, 1.88s）
- `scripts/ui-check-v3-s1.mjs`：全部功能与六主题交互验证通过、控制台 0 error（注：既有 `400ms` 图片解码时序检查出现 1 次抖动，实测已渲染为 `120×120`）；肉眼复检 6 套护眼主题、左右贴边展开及正文同屏截图（1280px 窗口左侧目录展开时技能环外缘距正文净距 `36px`），紧贴边缘零裁切、主次比例与零遮挡胶囊均达到预期。

---

## 阶段二前置已完成交付项

### 1. 跨版本路线归档与阶段二产品需求分析定稿（2026-12-30）
- 新增 [产品路线与灵感小本本](../灵感小本本.md)：确立 V3（桌面 Writing Agent）→ V4（移动端移植）→ V5（AIRP 剧场共创）跨版本演进路线，归档「一书一猫专属装扮」等远景备选构想。
- 完成 [阶段二-需求分析.md](阶段二-需求分析.md)（v1.0）：确立 Writing Agent 纯产品需求边界（4 大首批内置核心技能、双轨交互与统一原地浮卡、一书一主线 + 新话题分割线 + 多旁聊轻切换、逐条提案确认与删除设定强保护、默认最小上下文骨架与设定台关键词召回、独立「前情提要」与手账「单章摘要」100% 主动触发、弧形环「缪斯信息」统一入口与两层 Markdown 记忆、多模型快切与弱模型优雅降级、Level 1/2/3 数据隔离与云同步）。
- 同步更新 [需求概览.md](需求概览.md) 对齐 Writing Agent 路线与阶段二/三目标范围。
### 2. Codex 架构专题调研与阶段二详细设计定稿（2026-12-31）
- 完成 OpenAI Codex（`codex-rs` / App Server）架构调研并归档 [阶段二-Codex架构调研.md](阶段二-Codex架构调研.md)，拍板核心架构决策：无 UI 纯 Rust Agent Harness（`crates/mewse-core/src/agent/`）、统一域权限矩阵 `PolicyEngine`（全局「提案确认 / 最高权限全自动」+ 独立「记忆写入免审批」开关，全量经由 `Proposal → Commit Gateway` 并附一键撤回安全网）、`ts-rs` 契约自动生成（隔离导出至 `src/types/agent.generated.ts`）。
- 同步修订 [阶段二-需求分析.md](阶段二-需求分析.md)（v1.1）与 [需求概览.md](需求概览.md) 补齐权限模式、记忆免审批与一键撤回细则。
- 完成 [阶段二-设计文档.md](阶段二-设计文档.md)（v1.0）：完整定义三协议 Tool Calling / Reasoning 回放与弱模型优雅降级、`Thread / Turn / Item` 原语与 `TurnContext` 冻结、Prompt Caching 三段式上下文装配与设定台关键词召回、四层工具管线与 `RwLock` 并发、上下文锚定 `seek_sequence` 防过期覆盖、`SKILL.md` 渐进式披露、`_muse/` 三级存储与云目录双向同步接入、Tauri IPC 与前端模块设计及测试验收矩阵。
- **下一步里程碑**：基于已定稿的《V3 阶段二-设计文档.md》，拆解制定《V3 阶段二-开发计划.md》（分步里程碑与验收门禁）后进入编码实施。
