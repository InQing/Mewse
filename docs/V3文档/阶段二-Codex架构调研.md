# OpenAI Codex（`codex-rs` / App Server）架构深度调研与 Mewse V3 落地启发

- **调研日期**：2026-12-30（2026-12-31 增补架构图并正式归档）
- **关联文档**：[V3 需求概览](需求概览.md)、[V3 阶段二需求分析](阶段二-需求分析.md)、[V3 阶段二设计文档](阶段二-设计文档.md)、[V3 开发进度](progress.md)
- **阅读边界说明**：本报告严格区分两类内容——标注为 **【Codex 架构事实】** 的部分均基于 OpenAI 官方工程博客（*Unrolling the Codex agent loop*、*Unlocking the Codex harness*）、官方开发者文档及 `openai/codex`（`codex-rs`）公开技术资料整理；标注为 **【面向 Mewse 的架构推演】** 及第六章内容，是结合 Mewse V3 阶段一既有 Rust 底座与 [阶段二-需求分析.md](阶段二-需求分析.md) 提出的架构建议（最终拍板的落地细则详见 [阶段二-设计文档.md](阶段二-设计文档.md)）。

---

## 一、整体分层与解耦架构

### 【Codex 架构事实】

1. **Rust Workspace 低耦合分层（`codex-rs`）**
   OpenAI 将 Codex 从早期 CLI 演进为统一的 Rust Agent Runtime，核心工作区按职责拆分为多个独立 Crate：
   - **`codex-core`**：无 UI 依赖的领域内核，负责 Agent Loop、会话/轮次状态机、上下文与 Token 管理、Prompt 组装、工具注册路由与执行编排。
   - **`codex-protocol` / `codex-app-server-protocol`**：纯协议与契约层，集中定义所有请求、响应、事件流与领域数据模型；支持在构建期通过 `ts-rs`（`#[derive(TS)]`）与 `JsonSchema` 自动生成 TypeScript 类型定义，将 Rust 类型作为唯一真相源，从机制上杜绝前后端接口漂移。
   - **`codex-app-server`**：长生命周期后台守护进程（Daemon），内部通过 `ThreadManager` 托管多个并发 `codex-core` 会话实例，对外暴露双向 **JSON-RPC 2.0** 协议（支持 `stdio` NDJSON、Unix Domain Socket 及 WebSockets）。
   - **薄 UI 壳层**：`tui`（终端）、`exec`（无头单次执行）、VS Code / IDE 扩展、macOS Desktop App 及 Web 云端界面全部退化为协议客户端，**零业务循环逻辑**，复用同一份 Agent Harness。
   - **正交能力子 Crate**：`apply-patch`、`execpolicy`、`sandboxing`、`thread-store`、`core-skills`、`memories` 等按职责独立成库。

2. **两级解耦通讯模型：SQ/EQ 与 Thread / Turn / Item**
   - **内核异步消息队列（SQ / EQ）**：`codex-core` 与宿主壳之间采用双通道消息传递而非阻塞式同步方法调用：
     - **Submission Queue（SQ，入站指令队列）**：UI 将强类型操作 `Op`（用户输入、中断信号、审批决策、配置变更等）按序投入 SQ，内核有序消费，彻底消除并发指令与运行中推理循环的竞态。
     - **Event Queue（EQ，出站事件流）**：内核在推理、流式输出、工具执行、状态变更及请求审批时，向 EQ 推送细粒度结构化事件，UI 订阅并响应式渲染。
   - **App Server 三级对外原语（Thread / Turn / Item）**：为统一跨端渲染与断线恢复，抽象出三层树状事件模型而非扁平 Chat 数组：
     - **`Thread`**：可持久化、可恢复（`thread/resume`）、可分叉（`thread/fork`）、可归档的长期会话容器；
     - **`Turn`**：由一次用户输入触发的完整 Agent 工作单元（涵盖多步「思考 → 调工具 → 观察结果」循环）；
     - **`Item`**：Turn 内的原子 I/O 单元（如推理片段、正文消息、工具调用、文件 Diff 补丁、审批请求），具备统一的 `started` → `delta` → `completed` 生命周期事件。

#### Codex 整体分层与通讯解耦架构图

```mermaid
flowchart TD
  subgraph CLIENTS["薄 UI 客户端壳层（零核心循环逻辑）"]
    TUI["codex-tui（终端界面）"]
    EXEC["codex-exec（无头单次执行）"]
    IDE["VS Code / IDE 扩展"]
    APP["Desktop App / Web 客户端"]
  end

  subgraph DAEMON["codex-app-server（长生命周期守护进程）"]
    TM["ThreadManager（多会话并发托管）"]
    RPC["双向 JSON-RPC 2.0（Thread / Turn / Item 原语）"]
    RPC <--> TM
  end

  PROTO["codex-protocol（强类型 Op / Event 契约 · ts-rs 自动生成 TS）"]

  subgraph CORE["codex-core（无 UI 纯 Rust Agent 内核）"]
    SQ["Submission Queue · SQ（入站 Op 队列）"]
    EQ["Event Queue · EQ（出站结构化事件流）"]
    LOOP["Agent Loop（TurnContext 冻结 · 无状态组装 · 流式归一 · Interrupt/Steer）"]
    ORCH["工具管线（ToolRegistry · ToolRouter · ToolOrchestrator · RwLock 并发）"]
    SQ --> LOOP
    LOOP --> EQ
    LOOP <--> ORCH
  end

  subgraph SUBCRATES["正交能力子 Crate"]
    PATCH["apply-patch（上下文锚定补丁）"]
    POLICY["execpolicy（Starlark 策略）+ AskForApproval"]
    SANDBOX["sandboxing（Seatbelt / Landlock / Win Sandbox）"]
    SKILLS["core-skills（SKILL.md 渐进披露）+ AGENTS.md"]
    STORE["thread-store（Rollout JSONL + Compaction）+ memories"]
  end

  UPSTREAM["上游模型服务（OpenAI Responses API · /v1/responses & /compact）"]

  TUI <-->|"stdio / JSON-RPC"| RPC
  EXEC <-->|"in-process / stdio"| RPC
  IDE <-->|"JSON-RPC"| RPC
  APP <-->|"JSON-RPC / WS"| RPC
  TM <--> PROTO
  PROTO -->|"Op 入站"| SQ
  EQ -->|"Event 出站"| PROTO
  LOOP <-->|"SSE 流式 + Encrypted Reasoning"| UPSTREAM
  LOOP <--> SKILLS
  LOOP <--> STORE
  ORCH --> POLICY
  ORCH --> SANDBOX
  ORCH --> PATCH
```

### 【面向 Mewse 的架构推演】
- Mewse 当前已具备先天优雅的三层骨架：`crates/mewse-core`（纯 Rust，唯一读写磁盘与发网络请求）+ `src-tauri`（薄 IPC 壳）+ React 19 前端。
- 面向 V3 阶段二及 **V4 移动端移植**，可在 `crates/mewse-core/src/agent/` 下落位无 UI Agent Harness，并建立清晰的 **Command（类 SQ） / AgentEvent（类 EQ）** 边界；桌面端经 Tauri IPC + `emit` 桥接，未来 V4 移动端零业务逻辑重写直接复用。
- 随着 Turn / Item / ToolTrace / Proposal 契约复杂度提升，引入 `ts-rs` 集中化自动生成 TS 契约，保持前后端类型严格同步。

---

## 二、核心 Agent Loop（Turn 生命周期、中断插话、缓存与多协议）

### 【Codex 架构事实】

1. **单次 Turn 的完整状态流转**
   - **Step 0 冻结上下文快照（`TurnContext`）**：Turn 启动时冻结本轮不可变配置（模型、权限/审批模式、工作目录快照等），与随步演化的 `StepContext` 分离，避免运行中途配置变更导致状态撕裂。
   - **Step 1 无状态 Prompt 组装**：不依赖服务端黑盒托管线程状态，而是每步由客户端显式组装完整无状态输入：系统/开发者指令 → 工具 Schema 声明 → 聚合 `AGENTS.md` → `<environment_context>` → 历史 Items → 当前输入。
   - **Step 2 流式推理与事件归一**：将底层模型流归一化为统一内部事件（`ResponseEvent`），实时通过 EQ 向 UI 推送 `item/delta`（文本、推理摘要、工具参数片段）。
   - **Step 3 工具派发与循环闭环**：若产出 Tool Calls，则交由工具编排管道执行，将截断后的工具输出作为新 Item 追加回历史并**循环返回 Step 1**；若模型产出终态文本、触达步数/预算上限或被用户中止，则退出 Turn 并发出 `turn/completed` / `TurnAborted`。

2. **中断（Interrupt）与中途插话（Steering）**
   - **协作式取消（`Op::Interrupt` / `turn/interrupt`）**：通过 Tokio `CancellationToken` 向底层 HTTP 流、工具执行器与审批等待器级联传播取消信号，实现秒级终止、清理句柄并将 Turn 标记为 `TurnAborted`。
   - **中途纠偏（`turn/steer` + `pending_input`）**：用户可在 Agent 运行中追加纠偏消息；消息携带 `expectedTurnId` 防止错投，暂存于 `pending_input` 队列，在当前采样步或工具执行完毕的**下一个安全同步点**注入活动上下文流。

3. **Prompt Caching 命中法则与 `<environment_context>` 尾部增量设计**
   - 由于 Agent Loop 每步都会重发累积历史，**Prompt Caching（精确前缀 KV 复用）** 直接决定多轮延迟与费用。
   - OpenAI 在 *Unrolling the Codex agent loop* 中点明了破坏前缀缓存的典型陷阱：**中途改变工具列表或排序、动态插入前缀指令、修改前置权限描述、或中途切换模型**。
   - **保稳技巧**：将易变环境信息（如当前目录 `cwd`）封装在独立的 `<environment_context>` 用户态消息块中；中途环境变化时，**绝不回头修改历史首部的系统提示词**，而是在对话尾部追加一条新的 `<environment_context>` 变更块，保护前面海量 Token 的缓存前缀不失效。

4. **Reasoning Items 回放与 `wire_api` 弃用 Chat API 的教训**
   - **Encrypted Reasoning 回放**：推理模型返回的加密思维链载荷（`encrypted_content`）必须原样保留并在同一 Turn 的后续工具循环中回传，防止模型丢失跨步推理连贯性。
   - **`wire_api` 绑定教训**：Codex 早期通过 `wire_api` 同时兼容 `chat` 与 `responses`，但后续逐步移除了 `wire_api = "chat"`、全面绑定 Responses API（换取原生 Item、encrypted reasoning 与 `/responses/compact`），这在开源社区 BYOK 场景（Ollama、中转站、第三方模型）引发了大量兼容摩擦。

### 【面向 Mewse 的架构推演】
- **坚守三协议适配器 + 上层统一 Canonical Agent 协议**：在阶段一已验收的 `openai_chat`、`openai_responses`、`anthropic_messages` 之上抽象统一的内部 ToolCall / Reasoning / StreamEvent 模型：
  - `openai_responses`：原样透传保留 `encrypted_content` / `item_id`；
  - `anthropic_messages`：妥善保留 `thinking` block 及其 `signature` 以满足多步工具回放要求；
  - `openai_chat`（DeepSeek / Ollama / OneAPI）：兼容 `reasoning_content` 与标准 `tool_calls` 增量拼接，并内建**弱模型无 Tool Calling 优雅降级分支**（`V3-S2-FR-7.2`）。
- **Prompt Caching 友好的上下文装配顺序（对 BYOK 极省钱）**：
  1. `[极稳前缀]` 系统基础角色指令 + 工具 Schema 声明（固定排序）+ 已启用技能元信息索引（固定排序）
  2. `[较稳前缀]` Level 2 跨书记忆 Markdown + Level 3 本书记忆 Markdown + 前情提要 + 全书极简设定目录索引 + 近三章摘要
  3. `[动态部分]` 本章全文（或软上限窗口）+ 关键词自动召回设定卡 + `@` 显式引用 + 对话历史（从最新「新话题分割线」起算）
  - 中途切换章节或编辑正文时，借鉴 `<environment_context>` 在本轮用户输入附近追加轻量变更块，不反复改写顶层 System Prompt。
- **快轨与慢轨共享同一底层 Turn 引擎**：快轨（润色/续写原地浮卡）即**单步无工具调用的 `Turn` 特例**，复用同一 `TurnContext` 冻结、取消信号与流式节流通道。

---

## 三、工具系统与扩展性（Router、并发、截断、`apply_patch`）

### 【Codex 架构事实】

1. **四层工具管道抽象**
   - **`ToolRegistry`**：按命名空间注册工具，记录暴露模式（`Direct` 直接注入 / `Deferred` 延迟搜索发现）与安全元数据。
   - **`ToolRouter`**：连接「模型可见 Spec」与「后端派发」，处理命名空间封装及面向不支持嵌套命名空间模型的 Schema 拍平降级。
   - **`ToolHandler` / `ToolRuntime`**：统一 Rust Trait 契约，所有内置工具与外部工具实现同一接口。
   - **`ToolOrchestrator`**：统一生命周期执行器，把「权限评估 → 审批拦截 → 错误包装与重试反馈」横切关注点从单个工具实现中彻底剥离。

2. **基于 Tokio `RwLock` 的安全读写并发**
   - 当模型单步发出多个 Tool Calls 时：
     - **只读工具**获取 **读锁（Shared Lock）**，允许多个查阅/搜索工具真正并发执行；
     - **变更/独占工具**获取 **写锁（Exclusive Lock）**，强制互斥串行执行，避免竞态污染。

3. **输出截断与 Token 预算控制**
   - 早期按固定行数/字节数做 Head & Tail 截断暴露出超长单行打爆 Token 与丢失中段上下文的短板；演进方向是 **基于估算 Token 预算截断 + 明确告知截断区间并配套分页/偏移读取工具**（支持模型按 `offset/limit` 精读指定片段）。

4. **`apply_patch` 的上下文锚定编辑哲学**
   - 避免要求 LLM 在 JSON 字段里大段转义文本或依赖脆弱的绝对行号；
   - 通过 `seek_sequence` 引擎按**上下文锚点**在目标文件中滑动定位，实施多级容错匹配（先精确匹配 → 再空白归一化模糊匹配）；锚定失败则返回清晰诊断信息交由 Agent 自我纠偏，绝不盲目覆写。

### 【面向 Mewse 的架构推演】
- **复用四层管道 + `RwLock` 并发调度**：
  - **只读工具（读锁并发）**：`read_chapter_range`（分页读取旧章，严控单次字符/Token 上限）、`search_book_text`、`get_lore_entry` / `get_character_card` / `get_outline` / `get_timeline`、`search_assistant`（锦囊/描法词典/织意寻词）、`load_skill`（按需加载技能全文）。
  - **提案型写工具（写锁串行，仅产出提案不直接落盘）**：`propose_text_edit`、`propose_lore_mutation`、`propose_chapter_summary`、`propose_story_recap`、`propose_memory_update`。
- **借鉴 `apply_patch` 上下文锚定精准解决 `V3-S2-FR-4.2`（防过期覆盖保护）**：
  - 中文长段落小说**绝不能靠行号改文**；正文改写提案要求模型提供 `chapter_id` + `target_quote`（原文摘录）+ 可选前后语境锚点 + `replacement_text`；
  - Rust 侧执行「精确匹配 → 空白/标点归一化唯一匹配 → 歧义/失配拦截」；用户点「一键应用」时二次校验，若原文已被手动大幅修改导致失配，立即温和拦截并保留纯文本复制兜底。

---

## 四、能力与权限拦截层（Approval Policy 与挂起恢复）

### 【Codex 架构事实】

1. **三层正交安全解耦**
   - **能力层（Tool Spec）**：工具声明其能做什么。
   - **物理边界层（`SandboxPolicy`）**：OS 内核级隔离（Seatbelt / Landlock / Windows Sandbox），限制进程实际可见的目录与网络边界。
   - **策略与审批层（`AskForApproval` + `ExecPolicy`）**：`AskForApproval` 决定审批姿态；`ExecPolicy` 用无副作用 Starlark DSL 规则引擎判定三态结论：`allow`（放行）、`prompt`（需人审）、`forbidden`（硬禁止）。

2. **中途挂起与恢复（Suspend & Resume）机制**
   当工具触发 `prompt` 时，Codex 不丢弃当前 Turn，而是：
   1. 新建 `tokio::sync::oneshot::channel::<ReviewDecision>()`，按 `call_id` 注册至待审表；
   2. 向 UI 推送审批请求事件（附带完整变更与 Diff）；
   3. 当前工具 Task 在 `tokio::select! { decision = rx => ..., _ = cancel.cancelled() => ... }` 异步挂起（不阻塞线程池、可随时响应中断）；
   4. 用户审批返回 `Approved` / `ApprovedForSession` / `Denied` / `Abort` 后恢复当前 Turn 继续运行（拒绝时把拒绝原因作为 Tool Output 反馈给模型自我调整）。

#### Codex 单次 Turn 循环与审批挂起恢复流程图

```mermaid
flowchart TD
  START["用户输入 Op 进入 SQ · 冻结 TurnContext"] --> BUILD["无状态 Prompt 组装（稳定前缀 + AGENTS.md + 技能索引 + 历史 + 尾部增量）"]
  BUILD --> STREAM["流式请求上游模型 · 实时推送 item/delta 到 EQ"]
  STREAM --> CHECK{"模型返回结果类型"}
  CHECK -->|"仅终态文本 / 达步数上限"| DONE["写入 Rollout · 发出 turn/completed"]
  CHECK -->|"收到 Op::Interrupt"| ABORT["CancellationToken 级联中止 · 发出 TurnAborted"]
  CHECK -->|"包含 Tool Calls"| DISPATCH["ToolRouter 派发 · RwLock 调度（只读并发 / 变更独占）"]
  DISPATCH --> GATE{"ExecPolicy + AskForApproval 门禁"}
  GATE -->|"forbidden（硬禁止）"| FEED_DENY["返回拒绝原因作为 Tool Output"]
  GATE -->|"allow（放行）"| RUN["在 SandboxPolicy 边界内执行工具并按预算截断输出"]
  GATE -->|"prompt（需人审）"| SUSPEND["建 oneshot 通道 · 推审批请求至 EQ · select 挂起等待"]
  SUSPEND --> DECISION{"用户审批决策"}
  DECISION -->|"Approved / ForSession"| RUN
  DECISION -->|"Denied"| FEED_DENY
  DECISION -->|"Abort / 取消"| ABORT
  RUN --> APPEND["结果 Item 追加回历史 · 排空 pending_input 插话队列"]
  FEED_DENY --> APPEND
  APPEND --> COMPACT{"是否触发窗口上限"}
  COMPACT -->|"否"| BUILD
  COMPACT -->|"是"| DO_COMPACT["触发 Compaction 压缩检查点"] --> BUILD
```

### 【面向 Mewse 的架构推演（关键洞察）】

> [!IMPORTANT]
> **Codex「阻塞式单步审批」与 Mewse「多提案卡片制」存在本质场景差异**：
> 编程 Agent 需要“改完文件立刻跑测试”，因此适合中途阻塞等用户回车放行；
> 但写作场景（`V3-S2-FR-4.1 ~ 4.3`）下，作者常一句话让小黑猫“提炼 3 个新人物、改 1 条旧设定、删 1 条废设定并润色两段正文”——作者希望**对话顺畅吐出全部结构化卡片，然后从容就地微调、逐条勾选采纳，删除项标红单独确认**。若用阻塞 `oneshot` 卡死 Turn，会导致无法同时浏览多张提案卡片、且审批前整个对话流被锁死。

因此，Mewse 最终采纳 **「统一域权限策略矩阵（`PolicyEngine`）+ 统一 `Proposal → Commit Gateway` 落盘与一键撤回关口」**（详见 [阶段二-设计文档.md](阶段二-设计文档.md) 第五章）：
- 支持全局「提案确认（默认）」与「最高权限（全自动）」二档模式，并在提案模式下支持独立「记忆写入免审批」开关；
- 无论需审提案还是免审批自动应用，统一走同一条 `Commit Gateway` 并在落盘前保存完整 `BeforeSnapshot` / `PreAiApply` 快照，支持透明回执卡片与一键无损撤回。

---

## 五、Skills、分层 Markdown 记忆与长会话管理

### 【Codex 架构事实】

1. **Agent Skills（`SKILL.md`）三级渐进式披露**
   - 每个 Skill 为独立目录（含 `SKILL.md`：YAML Frontmatter 定义 `name`/`description`，正文写方法论与约束）。
   - **发现层（启动期）**：仅将所有 Skill 的极简名称与描述注入系统提示词，Token 开销极低；
   - **激活层（按需）**：自然语言匹配或用户显式 `/` / `$` 召唤时，才将完整 `SKILL.md` 正文加载进上下文；
   - **深入层（执行期）**：按需加载附带参考材料。

2. **`AGENTS.md` 分层指令与字节上限**
   - 全局 `~/.codex/AGENTS.md` → 项目根 → 子目录自顶向下聚合，代表常驻协作守则（区别于任务型按需激活的 `SKILL.md`）；
   - 通过 `project_doc_max_bytes`（默认 32 KiB）强制封顶总字节数，防范提示词膨胀。

3. **后台记忆提取（`codex-rs/memories`）**
   - Codex 提供可选开启的后台管线：闲置时扫描历史 Rollout 抽取碎片记忆并整合为 `MEMORY.md` 与摘要导航文件。

4. **长会话 Rollout、Fork 与 Compaction**
   - **Rollout JSONL 教训**：按行追加写盘虽简单，但长会话膨胀至数百 MB 后直接全量反序列化会引发严重卡顿或 OOM；演进方向为**轻量元索引 + 压缩检查点偏移 + 重型输出懒加载**。
   - **Effective-Context Fork**：浅分叉仅继承最近检查点及之后的后缀有效上下文，甩掉冗长历史废稿。
   - **双轨 Compaction**：优先调用服务端 `/responses/compact`，上游不支持时回退到本地摘要压缩并写入 `compacted` 检查点。

### 【面向 Mewse 的架构推演】
- **直接采纳 `SKILL.md` 渐进式披露规范**：阶段二 4 大内置技能按此规范内嵌于 `mewse-core`（慢轨默认只注极简目录、按需或 `/` 加载全文，快轨直连激活）；阶段三开放自定义 Skill 时直接落盘为 Level 2 书库目录标准 `SKILL.md` 文件，**零架构推倒重来**。
- **两层记忆 Markdown 对标 `AGENTS.md`（坚决不抄后台静默抽记忆）**：
  - Level 2 跨书通用记忆 + Level 3 本书专属记忆严格对标两级 `AGENTS.md`，并设定合理软/硬字数预算保护；
  - 坚决摒弃 Codex 闲置后台自动扫描抽记忆，严守 Mewse「100% 主动触发、零静默联网」红线（`V3-S2-NFR-1`）；对话中通过 `propose_memory_update` 工具按权限策略写入。
- **「新话题分割线」= 零成本显式 Compaction 检查点**：
  - 主线与旁聊采用「轻量索引 `threads/index.json` + 单线程独立文件」持久化（适配 Level 3 云同步并防范单文件无界膨胀）；
  - 插入「新话题分割线」即写入一条 `TopicBoundary` 检查点：UI 完整渲染上方历史，模型组装仅从最新检查点之后截取，零额外摘要 Token 费用；
  - 快轨「一键转入旁聊」等价于一次携带原文与浮卡结果的 `Effective-Context Fork`；
  - 单话题内若因连续多次翻书临近窗口上限，则在本地折叠早期重型只读工具原始输出为短摘要，不依赖专有远端压缩端点。

---

## 六、Mewse V3 架构取舍总表与参考蓝图

### 6.1 最值得借鉴的 Codex 架构精华

| 序号 | Codex 架构精华 | 精准映射到 Mewse V3 阶段二与后续演进 | 对应需求 |
| :---: | :--- | :--- | :--- |
| **1** | **无 UI 纯 Rust Harness + Command/Event（SQ/EQ）解耦** | 在 `crates/mewse-core/src/agent/` 构建纯 Rust Agent 内核，`src-tauri` 薄封装，直通 **V4 移动端** 零重写复用 | `mewse-core` / V4 |
| **2** | **Thread / Turn / Item 三级流式原语** | 原生承载思考折叠、可折叠行动轨迹、流式正文、多张提案卡片与参考上下文快照 | `V3-S2-FR-3.4`、`4.1`、`4.2` |
| **3** | **前缀稳定性 + 尾部增量注入（Prompt Caching 保稳）** | 固定系统指令/工具/技能前缀顺序，静态记忆/前情在前、动态本章/召回/变迁在后，大幅省 BYOK 费用 | `V3-S2-FR-5.1`、`NFR-2` |
| **4** | **四层工具管线 + Tokio `RwLock` 读写并发** | 只读翻书/查设定工具并发拿读锁提速，写提案工具串行拿写锁保一致 | `V3-S2-FR-1.3`、`NFR-2` |
| **5** | **`apply_patch` 上下文锚定 + 多级模糊定位** | 正文改写以「原文摘录 + 上下文锚点」替代脆弱行号，应用前二次重锚实现防过期覆盖 | `V3-S2-FR-2.2`、`4.2` |
| **6** | **`SKILL.md` 渐进式披露** | 阶段二 4 大内置技能统一规范，阶段三平滑开放 Level 2 自定义 Skill 零返工 | `V3-S2-FR-1.1~1.4`、阶段三 |
| **7** | **分层 Markdown 指令 + 字节预算上限** | 跨书（Level 2）+ 本书（Level 3）记忆对标 `AGENTS.md`，设明确大小上限控费 | `V3-S2-FR-6.2`、`NFR-2` |
| **8** | **`TurnContext` 冻结 + `CancellationToken` 协作取消** | 延续 0ms 断开连接，并在 Turn 启动时冻结当轮模型（防止途中快切顶栏模型撕裂在途状态） | `V3-S2-FR-3.4`、`7.1` |
| **9** | **轻量元索引 + 检查点裁剪** | 主线与旁聊拆文件存储 + `TopicBoundary` 检查点，防长篇膨胀拖慢冷启动与云同步 | `V3-S2-FR-3.1`、`3.2`、`7.3` |

### 6.2 Mewse 不应照搬 / 必须裁剪改造的差异点

| 序号 | Codex 原始设计 | 为何 Mewse 不应照搬 | Mewse 推荐方案 |
| :---: | :--- | :--- | :--- |
| **1** | **OS 级进程沙箱（Seatbelt / Landlock）与 Shell 工具** | 写作软件绝不开放任意 Shell 或任意路径 FS 读写，强行引入徒增跨平台维护成本 | **受控领域工具白名单即沙箱**：全部工具仅经 `mewse-core` 结构化 API 访问当前作品 |
| **2** | **Starlark `ExecPolicy` DSL 规则引擎** | 面向 CLI 命令前缀匹配，对小说创作者晦涩且无场景 | **静态域策略矩阵（`ToolScope × MutationKind × AgentPermissionPrefs`）** |
| **3** | **纯阻塞式单步审批（卡死 Turn 等点击）** | 破坏“一句话吐出多张卡片、就地微调字段、逐条勾选、删除标红单审”体验 | **异步提案与统一回执撤回制（`Proposal → Commit Gateway`）**，`oneshot` 仅留作底层扩展原语 |
| **4** | **弃用 Chat API、强绑定 Responses API 与远端 Compaction** | BYOK 写作用户广泛使用 DeepSeek、Claude、中转站与本地 Ollama | **坚守三协议适配器 + 统一 Canonical 抽象 + 弱模型优雅降级 + 本地检查点裁剪** |
| **5** | **后台闲置自动抽记忆（`codex-rs/memories`）** | 违背 Mewse「100% 主动触发、零静默联网」红线并偷耗 BYOK 额度 | 手写编辑 + 轮次内工具写入（受独立记忆免审批开关与一键撤回保护） |
| **6** | **独立后台进程 App Server + JSON-RPC over stdio/WS** | 桌面端与未来移动端均为同进程内嵌 `mewse-core`，拆子进程徒增僵尸进程与跨端拉起复杂度 | **只借协议模型（Command/Event + Thread/Turn/Item），保持进程内 Rust 异步通道 + Tauri IPC** |

### 6.3 面向 Mewse V3 阶段二的推荐落地架构简图

```mermaid
flowchart TD
  FE["React 19 前端（快轨统一浮卡 / 问问缪斯主线与旁聊 / 提案确认卡片 / 缪斯信息）"]
  IPC["src-tauri 薄封装壳（Typed Command 转发 + AgentEvent 节流广播）"]

  subgraph CORE["crates/mewse-core/src/agent/（纯 Rust 无 UI 内核，直通 V4 移动端复用）"]
    PROTO["protocol.rs（Thread / Turn / Item / Proposal / Command & Event 契约）"]
    RT["runtime.rs（TurnContext 冻结 / Agent Loop / CancelToken / 弱模型降级）"]
    CTX["context_builder.rs（缓存友好装配：静态前缀 → 记忆/前情/摘要 → 关键词召回/@引用）"]
    SKL["skills/（SKILL.md 解析 + 渐进式披露注册表，阶段三无缝扩展 Level 2 自定义）"]
    TLS["tools/（Registry / Router / Handler / RwLock 并发 / 预算截断 / 上下文锚定）"]
    POL["policy.rs（统一域权限门禁：ToolScope × MutationKind × AgentPermissionPrefs）"]
    PRP["proposals.rs（Commit Gateway：就地编辑校验 / 防过期重锚 / 快照与一键撤回）"]
    THD["thread_store.rs（一书一主线 / 多旁聊 / 新话题分割线检查点，Level 3 云同步）"]
  end

  LLM["crates/mewse-core/src/llm/（V3-S1 三协议流式引擎 + Tool/Reasoning 协议扩展）"]
  DOM["crates/mewse-core 既有领域模块（doc / search / studio / journal / assistant / snapshot / sync）"]

  FE <-->|"Typed Commands / Events"| IPC
  IPC <--> PROTO
  PROTO --> RT
  RT --> CTX
  RT --> SKL
  RT --> TLS
  TLS --> POL
  POL --> PRP
  RT --> THD
  RT --> LLM
  CTX --> DOM
  TLS --> DOM
  PRP --> DOM
```

---

## 七、关键参考资料与来源索引

1. **OpenAI 官方工程博客 — Agent Loop 深度剖析**：Michael Bolin, *"Unrolling the Codex agent loop"* (OpenAI, 2026-01-23) — https://openai.com/index/unrolling-the-codex-agent-loop/
2. **OpenAI 官方工程博客 — App Server 与 Harness 架构**：Celia Chen, *"Unlocking the Codex harness: how we built the App Server"* (OpenAI, 2026-02-04) — https://openai.com/index/unlocking-the-codex-harness/
3. **OpenAI Codex 开源仓库（`codex-rs` Rust 实现）**：https://github.com/openai/codex
4. **OpenAI Codex 官方开发者文档**（App Server / Skills / AGENTS.md / Rules / Security）：https://developers.openai.com/codex/
5. **AGENTS.md 开放指令规范**：https://agents.md/
6. **OpenAI Prompt Caching 机制文档**：https://platform.openai.com/docs/guides/prompt-caching
