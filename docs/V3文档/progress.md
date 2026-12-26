# Mewse V3 开发进度

> 本文件追踪 V3 各阶段的实际交付与验收状态，要求与代码实现及验证结果严格一致。

---

## 阶段总览

| 阶段 | 目标范围 | 状态 | 完成日期 |
| :--- | :--- | :--- | :--- |
| 阶段一：AI 引擎底座与魔法小黑猫「Mewse」 | Rust 三协议流式 LLM 引擎 · Level 1 密钥隔离存储 · 桌宠渲染与弧形技能环 · 技能注册表 · 「问问缪斯」与「模型设置」闭环 | **设计文档已定稿（待实施）** | — |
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
| **S1-1** | Rust LLM 领域内核与配置扩展 | `crates/mewse-core/src/llm/`、`MewseError::Llm`、`MascotPrefs`/`MusePrefs`、三协议 Mock Server 集成测试 | 待开工 | — |
| **S1-2** | Tauri IPC、多窗接入与前端 Store | `src-tauri/src/llm_ipc.rs`、`PanelKind::Muse`、`default.json` 权限、契约/Mock 流、`useLlmStore`/`useMuseStore` | 待开工 | — |
| **S1-3** | 模型设置弹窗与「问问缪斯」面板 | `llm-settings-modal.tsx`、`settings-drawer.tsx`「AI 助手」分区、`muse-panel.tsx`、`?window=muse` 路由 | 待开工 | — |
| **S1-4** | 桌宠宿主、弧形技能环与全量自检 | `mascotGeometry.ts`、`src/ai/skills/`、`mascot-dock.tsx`、快捷键、单测与 `ui-check-v3-s1.mjs` 六主题验收 | 待开工 | — |
