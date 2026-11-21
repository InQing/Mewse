# Mewse（喵织梦）

面向个人中长篇与短篇创作者的**本地优先（Local-First）中文写作桌面应用**。

作品以直观可读的本地文件夹保存，正文是纯净 UTF-8 纯文本；提供四套护眼纸张主题、书库切换与安全的原子写盘。

## 技术栈

| 层次 | 选型 |
| :--- | :--- |
| 桌面底座 | Tauri v2 |
| 核心内核 | Rust（`crates/mewse-core`，平台无关、可独立测试） |
| 前端 | React 19 + TypeScript（strict）+ Vite 8 + Tailwind CSS v4 |
| 状态管理 | Zustand |
| 组件与浮层 | Radix UI 封装（Dialog / DropdownMenu / Popover） |

## 快速开始

前置条件：

| 依赖 | 要求 | 说明 |
| :--- | :--- | :--- |
| Node.js | ≥ 20 | 本机为 v24.14.0 |
| pnpm | ≥ 10 | 本机为 12.4.2 |
| Rust | stable（MSVC 工具链） | 本机装在 `D:\soft\rust`，已写入用户环境变量 |
| MSVC 生成工具 | VS 2022 C++ 生成工具 | 由 rustc 链接器使用 |
| WebView2 | Windows 10/11 已内置 | 本机为 157 |

启动桌面端：

```bash
pnpm install     # 首次或依赖变更后执行
pnpm tauri:dev   # 启动真实桌面窗口（首次编译约 1–3 分钟，之后秒开）
```

> **关于 Rust 环境变量**：本机 Rust 装在 `D:\soft\rust`（非默认位置），`cargo.exe`
> 必须同时拿到 `RUSTUP_HOME` 才能定位工具链。这些变量已写入用户环境，但 Windows
> 需要广播并重开终端才对进程可见，容易出现「明明设置了却仍报 `cargo metadata:
> program not found`」。
>
> `pnpm tauri:dev` 已内置自举脚本（`scripts/tauri-launcher.mjs`）：启动前自动检测并
> 补全 `RUSTUP_HOME` / `CARGO_HOME` / `PATH`，**不依赖终端环境变量**。若 Rust 装在别的
> 位置，设置 `MEWSE_RUST_HOME` 指向其根目录即可。

仅调试界面（不启动 Rust 内核，使用演示数据）：

```bash
pnpm dev         # 浏览器打开 http://localhost:1420
```

打包发布版：

```bash
pnpm tauri:build # 产物在 src-tauri/target/release/bundle/
```

## 常用命令

```bash
pnpm test                  # 前端单元测试（Vitest）
pnpm typecheck             # TypeScript 类型检查
pnpm build                 # 前端生产构建
cargo test -p mewse-core   # Rust 核心层单测与集成测试
cargo clippy -p mewse-core --all-targets
node scripts/ui-check.mjs  # 无头浏览器逐屏截图与交互断言（需先 pnpm dev）
```

## 数据存放位置

| 层级 | 位置 | 内容 |
| :--- | :--- | :--- |
| Level 1 | `%APPDATA%/com.mewse.app/app_config.json` | 设备 ID、主题、排版、最近书库 |
| Level 2 | `<书库>/.mewse/workspace_state.json` | 上次打开作品、阅读光标（设备私有，不参与云同步） |
| Level 3 | `<书库>/<作品>/` | `_meta/book.json`、正文 `.txt`、`_trash/`、`_meta/snapshots/` |

> 书库就是一个普通文件夹，随时可以用系统文件管理器或其他编辑器直接查看。

## 文档

- [开发进度](docs/V1文档/progress.md)
- [开发计划](docs/V1文档/开发计划.md)
- [架构设计](docs/V1文档/架构设计.md)
- [功能设计](docs/V1文档/功能设计.md)
- [UI 设计](docs/V1文档/UI设计.md)
- [需求分析](docs/V1文档/需求分析.md)

## 许可证

MIT
