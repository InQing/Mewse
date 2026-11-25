/**
 * 启动前环境自举：确保 `pnpm tauri:dev` 能找到 cargo，并且 Rust 工具链可被定位。
 *
 * 背景：本机 Rust 安装在 `D:\soft\rust`（非默认位置），`cargo.exe` 必须同时拿到
 * `RUSTUP_HOME` 才能定位工具链。Windows 上通过注册表写入的用户环境变量，
 * 需要 Explorer 广播并重启终端后才对进程可见；在自动化/新开终端场景下常失效。
 *
 * 因此这里做一次确定性兜底：若当前进程缺少这些变量，就从已知位置补上，
 * 让 `tauri dev` 一定能拿到可用的 cargo。找不到 cargo 时给出明确的中文修复步骤。
 *
 * 以子进程方式转交给 tauri CLI，保持 `pnpm tauri:dev` 的行为完全一致。
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Rust 工具链可能的位置，按优先级排列：
 *   1. `MEWSE_RUST_HOME` 显式指定（最高优先级，便于非标准安装）；
 *   2. 默认安装位置 `%USERPROFILE%\.cargo`（rustup 官方安装器的默认落点）；
 *   3. 历史机器上的自定义位置 `D:\soft\rust`（保留兼容）。
 *
 * 每一项都描述「cargo 所在目录」与「rustup 所在目录」，因为非标准安装常把两者
 * 拆在不同父目录下。
 */
function rustCandidates() {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? '';
  const list = [];

  if (process.env.MEWSE_RUST_HOME) {
    list.push({
      label: `MEWSE_RUST_HOME=${process.env.MEWSE_RUST_HOME}`,
      cargoBin: path.join(process.env.MEWSE_RUST_HOME, 'cargo', 'bin'),
      rustupHome: path.join(process.env.MEWSE_RUST_HOME, 'rustup'),
      cargoHome: path.join(process.env.MEWSE_RUST_HOME, 'cargo'),
    });
  }

  if (home) {
    list.push({
      label: '默认用户目录',
      cargoBin: path.join(home, '.cargo', 'bin'),
      rustupHome: path.join(home, '.rustup'),
      cargoHome: path.join(home, '.cargo'),
    });
  }

  list.push({
    label: 'D:\\soft\\rust',
    cargoBin: path.join('D:\\soft\\rust', 'cargo', 'bin'),
    rustupHome: path.join('D:\\soft\\rust', 'rustup'),
    cargoHome: path.join('D:\\soft\\rust', 'cargo'),
  });

  return list;
}

/** 在候选目录中挑第一个真正含有 cargo.exe 的。 */
function pickCandidate() {
  for (const candidate of rustCandidates()) {
    if (fs.existsSync(path.join(candidate.cargoBin, 'cargo.exe'))) return candidate;
  }
  return null;
}

function ensureEnv() {
  const notes = [];
  const candidate = pickCandidate();

  if (!candidate) return notes;

  if (!process.env.RUSTUP_HOME && fs.existsSync(candidate.rustupHome)) {
    process.env.RUSTUP_HOME = candidate.rustupHome;
    notes.push(`RUSTUP_HOME=${candidate.rustupHome}`);
  }
  if (!process.env.CARGO_HOME && fs.existsSync(candidate.cargoHome)) {
    process.env.CARGO_HOME = candidate.cargoHome;
    notes.push(`CARGO_HOME=${candidate.cargoHome}`);
  }

  const pathParts = (process.env.PATH ?? '').split(path.delimiter);
  if (!pathParts.some((p) => p && path.normalize(p) === path.normalize(candidate.cargoBin))) {
    process.env.PATH = [candidate.cargoBin, process.env.PATH].filter(Boolean).join(path.delimiter);
    notes.push(`PATH += ${candidate.cargoBin}`);
  }

  // Windows GNU 目标依赖 MinGW-w64 的链接器；MSYS2 的 ucrt64 是常见落点，
  // 缺失时 rustc 会因为找不到链接器而失败，这里一并补齐。
  if (process.platform === 'win32') {
    for (const mingw of ['C:\\msys64\\ucrt64\\bin', 'C:\\msys64\\mingw64\\bin']) {
      if (!fs.existsSync(path.join(mingw, 'x86_64-w64-mingw32-gcc.exe'))) continue;
      const parts = (process.env.PATH ?? '').split(path.delimiter);
      if (parts.some((p) => p && path.normalize(p) === path.normalize(mingw))) continue;
      process.env.PATH = [mingw, process.env.PATH].filter(Boolean).join(path.delimiter);
      notes.push(`PATH += ${mingw}`);
      break;
    }
  }

  // MSVC 编译中间文件默认落在系统 TEMP；受限环境不可写时指向工作区。
  if (process.env.MEWSE_PIN_TEMP === '1') {
    const tmp = path.resolve('target', 'cl-tmp');
    fs.mkdirSync(tmp, { recursive: true });
    process.env.TEMP = tmp;
    process.env.TMP = tmp;
    notes.push(`TEMP=${tmp}`);
  }

  return notes;
}

function checkWindowsIntegrity() {
  if (process.platform !== 'win32') return;
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  const icaclsExe = path.join(systemRoot, 'System32', 'icacls.exe');
  const whoamiExe = path.join(systemRoot, 'System32', 'whoami.exe');

  const targets = [
    process.cwd(),
    path.resolve('target', 'debug', 'mewse.exe'),
    path.resolve('target', 'release', 'mewse.exe'),
  ].filter((p) => fs.existsSync(p));

  const flagged = [];
  for (const target of targets) {
    try {
      const out = execFileSync(icaclsExe, [target], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      });
      if (/Low Mandatory Level/i.test(out)) {
        flagged.push(target);
      }
    } catch {
      // 诊断检查失败时不阻断正常启动流程
    }
  }

  if (flagged.length === 0) return;

  let processIsLow = false;
  try {
    const groups = execFileSync(whoamiExe, ['/groups'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    });
    processIsLow = /S-1-16-4096|Low Mandatory Level/i.test(groups);
  } catch {
    // 忽略 whoami 异常
  }

  if (processIsLow) {
    console.warn(
      [
        '[mewse] 提示：当前进程处于 Windows 低完整性受限环境，Tauri 初始化 WebView2 数据目录',
        '        (%LOCALAPPDATA%\\com.mewse.app) 时会被系统 MIC 策略拒绝（os error 5）。',
      ].join('\n'),
    );
    return;
  }

  const root = process.cwd();
  console.warn(
    [
      '',
      '[mewse] 警告：检测到以下路径仍带有 Windows Low Mandatory Level（低完整性）标签：',
      ...flagged.map((item) => `        - ${item}`),
      '        这会导致 Windows 启动 mewse.exe 时强制将进程降级为低完整性，从而在 Tauri',
      '        初始化 %LOCALAPPDATA%\\com.mewse.app 时触发 Failed to setup app: 拒绝访问 (os error 5)。',
      '',
      '        请在当前 PowerShell 中执行以下两条命令恢复 Medium 完整性级别后重试：',
      `          icacls "${root}" /grant:r "$($env:USERNAME):(OI)(CI)F"`,
      `          icacls "${root}" /setintegritylevel "(OI)(CI)Medium"`,
      '',
    ].join('\n'),
  );
}

/**
 * 定位 cargo：先按已知安装位置查找，再沿当前 PATH 兜底。
 * 仅依赖固定路径会在 Rust 装在别处时直接失效。
 */
function findCargo() {
  const candidate = pickCandidate();
  if (candidate) return path.join(candidate.cargoBin, 'cargo.exe');

  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of ['cargo.exe', 'cargo']) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

const notes = ensureEnv();
if (notes.length > 0) {
  console.log(`[mewse] 已补全构建环境：${notes.join('，')}`);
}
checkWindowsIntegrity();

const cargo = findCargo();
if (!cargo) {
  console.error(
    [
      '',
      '[mewse] 未找到 cargo，无法启动桌面端。',
      '',
      '请确认 Rust 已安装，然后重新运行：',
      '  pnpm tauri:dev',
      '',
      '已查找的位置：',
      ...rustCandidates().map((c) => `  - ${c.label}：${path.join(c.cargoBin, 'cargo.exe')}`),
      '  - 以及当前 PATH 中的全部目录',
      '',
      '若 Rust 装在别处，请设置 MEWSE_RUST_HOME 指向安装根目录（其下应含 cargo\\bin\\cargo.exe），例如：',
      '  $env:MEWSE_RUST_HOME="C:\\Users\\<你>\\.rustup-parent"',
      '',
      '安装 Rust 的最快方式（无需管理员权限）：',
      '  winget install Rustlang.Rustup --scope user',
      '',
    ].join('\n'),
  );
  process.exit(1);
}

// 把 cargo 所在目录显式注入 PATH，保证 tauri CLI 内部调用 `cargo metadata` 能找到。
// Windows 下 .bin 里是 npm 生成的 .cmd 包装脚本，必须经由 cmd.exe 执行。
const isWindows = process.platform === 'win32';
const tauriBin = path.resolve('node_modules', '.bin', isWindows ? 'tauri.cmd' : 'tauri');
if (!fs.existsSync(tauriBin)) {
  console.error('[mewse] 未找到 tauri CLI，请先运行 pnpm install');
  process.exit(1);
}

const args = process.argv.slice(2);
// 不用 shell:true（会触发 DEP0190 且参数转义不可靠），改为显式拉起 cmd.exe。
const command = isWindows ? process.env.ComSpec ?? 'cmd.exe' : tauriBin;
const commandArgs = isWindows ? ['/d', '/s', '/c', `"${tauriBin}"`, ...args] : args;

const child = spawn(command, commandArgs, {
  stdio: 'inherit',
  env: process.env,
  windowsVerbatimArguments: isWindows,
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
child.on('error', (error) => {
  console.error(`[mewse] 启动 tauri CLI 失败：${error.message}`);
  process.exit(1);
});
