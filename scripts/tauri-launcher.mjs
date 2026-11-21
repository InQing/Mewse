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

/** 本机 Rust 工具链的已知安装根目录（可用环境变量覆盖）。 */
const KNOWN_RUST_HOME = process.env.MEWSE_RUST_HOME ?? 'D:\\soft\\rust';
const RUSTUP_HOME = path.join(KNOWN_RUST_HOME, 'rustup');
const CARGO_HOME = path.join(KNOWN_RUST_HOME, 'cargo');
const CARGO_BIN = path.join(CARGO_HOME, 'bin');

function ensureEnv() {
  const notes = [];

  if (!process.env.RUSTUP_HOME && fs.existsSync(RUSTUP_HOME)) {
    process.env.RUSTUP_HOME = RUSTUP_HOME;
    notes.push(`RUSTUP_HOME=${RUSTUP_HOME}`);
  }
  if (!process.env.CARGO_HOME && fs.existsSync(CARGO_HOME)) {
    process.env.CARGO_HOME = CARGO_HOME;
    notes.push(`CARGO_HOME=${CARGO_HOME}`);
  }

  const pathParts = (process.env.PATH ?? '').split(path.delimiter);
  if (!pathParts.some((p) => path.normalize(p) === path.normalize(CARGO_BIN))) {
    if (fs.existsSync(path.join(CARGO_BIN, 'cargo.exe'))) {
      process.env.PATH = [CARGO_BIN, process.env.PATH].filter(Boolean).join(path.delimiter);
      notes.push(`PATH += ${CARGO_BIN}`);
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

function findCargo() {
  const direct = path.join(CARGO_BIN, 'cargo.exe');
  if (fs.existsSync(direct)) return direct;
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
      `默认查找位置：${path.join(CARGO_BIN, 'cargo.exe')}`,
      '若 Rust 装在其他位置，请设置环境变量 MEWSE_RUST_HOME 指向安装根目录，例如：',
      '  $env:MEWSE_RUST_HOME="D:\\soft\\rust"',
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
