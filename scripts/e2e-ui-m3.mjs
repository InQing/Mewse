/**
 * 真实桌面端界面与系统磁盘端到端 E2E（M3）：
 * 通过 CDP 驱动真实 Tauri WebView2 窗口，验证：
 * 1. 引导建库 → 新建作品 → 独立标题栏回车聚焦正文；
 * 2. 15,000+ 字长文下连续打字流畅度与对话高亮 / 排版设置三层分离（磁盘 100% 纯净 UTF-8 无 BOM）；
 * 3. 全书检索合并未落盘正文；
 * 4. 模拟文件被外部独占锁死 → 状态栏报「保存异常」且内存正文零丢失 → 释放锁后重试恢复；
 * 5. 有未保存「待保存」修改时向主窗口发送真实系统关闭信号（CloseRequested）→ 拦截退出并完成强刷盘后再关闭 → 磁盘校验零丢稿。
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const port = process.env.MEWSE_CDP_PORT ?? '9998';

const runRoot = path.resolve('target', 'e2e-m3');
fs.rmSync(runRoot, { recursive: true, force: true });
const appDataDir = path.join(runRoot, 'app-data');
const workspaceDir = path.join(runRoot, 'workspace');
const webviewDataDir = path.join(runRoot, 'webview2');
fs.mkdirSync(appDataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
fs.mkdirSync(webviewDataDir, { recursive: true });

// 预置配置文件直接挂载隔离空书库，跳过手动文件对话框。
fs.writeFileSync(
  path.join(appDataDir, 'app_config.json'),
  JSON.stringify(
    {
      schemaVersion: 1,
      deviceId: 'dev-e2em301',
      deviceLabel: 'E2E-M3',
      lastWorkspacePath: workspaceDir,
      recentWorkspaces: [{ path: workspaceDir, lastOpenedAt: Date.now() }],
      theme: 'paper',
    },
    null,
    2,
  ),
  'utf8',
);

const exePath = path.resolve('target', 'debug', 'mewse.exe');
if (!fs.existsSync(exePath)) {
  throw new Error(`缺少桌面端可执行文件：${exePath}`);
}

const failures = [];
const ok = (label, condition, detail = '') => {
  if (!condition) failures.push(`${label}${detail ? `：${detail}` : ''}`);
  console.log(`${condition ? '✓' : '✗'} ${label}${condition ? '' : ` → ${detail}`}`);
};

const appEnv = {
  ...process.env,
  MEWSE_APP_DATA_DIR: appDataDir,
  WEBVIEW2_USER_DATA_FOLDER: webviewDataDir,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
};

const appProc = spawn(exePath, [], {
  env: appEnv,
  stdio: 'ignore',
  windowsHide: false,
});

let ws = null;
let lockProc = null;

try {
  // 等待 CDP 端口就绪
  let page = null;
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = list.find((item) => item.type === 'page');
      if (page) break;
    } catch {}
  }
  if (!page) throw new Error('等待 Tauri WebView2 CDP 超时');

  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let id = 0;
  const pending = new Map();
  const consoleErrors = [];
  ws.addEventListener('message', (event) => {
    const data = JSON.parse(event.data);
    if (data.id) {
      pending.get(data.id)?.(data);
      pending.delete(data.id);
    } else if (data.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(data.params.exceptionDetails.exception?.description ?? '');
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const n = ++id;
      pending.set(n, resolve);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const evaluate = async (expression) => {
    const response = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.result?.exceptionDetails) {
      throw new Error(
        response.result.exceptionDetails.exception?.description ?? response.result.exceptionDetails.text,
      );
    }
    return response.result.result.value;
  };
  const realClick = async (elementExpr) => {
    const rect = await evaluate(`(() => {
      const el = (${elementExpr});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    if (!rect) throw new Error(`缺少目标元素：${elementExpr}`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', {
        type,
        x: rect.x,
        y: rect.y,
        button: 'left',
        clickCount: 1,
      });
    }
  };
  const focusEditor = async () => {
    const rect = await evaluate(`(() => {
      const el = document.querySelector('.mewse-prosemirror-content');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: r.x + Math.min(200, r.width / 2),
        y: Math.max(180, Math.min(window.innerHeight - 120, r.top + 40)),
      };
    })()`);
    if (!rect) throw new Error('缺少编辑器元素');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', {
        type,
        x: rect.x,
        y: rect.y,
        button: 'left',
        clickCount: 1,
      });
    }
    await sleep(80);
  };
  const typeInto = async (selector, value) => {
    await realClick(`document.querySelector(${JSON.stringify(selector)})`);
    await send('Input.insertText', { text: value });
    await sleep(120);
  };
  const bodyText = () => evaluate('document.body.innerText');
  const screenshot = async (name) => {
    const response = await send('Page.captureScreenshot', { format: 'png' });
    const data = response.result?.data;
    if (!data) return;
    fs.mkdirSync('shots', { recursive: true });
    fs.writeFileSync(`shots/${name}.png`, Buffer.from(data, 'base64'));
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await sleep(1000);

  ok('真实 Tauri 桌面端运行', (await evaluate(`'__TAURI_INTERNALS__' in window`)) === true);

  /* ---------------------------- 1. 新建作品并进入工作台 ---------------------------- */
  await realClick(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '新建作品')`);
  await sleep(400);
  await typeInto('#book-title', '雾港来信');
  await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '创建作品')`);
  await sleep(1000);
  ok('作品创建成功', (await bodyText()).includes('雾港来信'));

  await realClick(`document.querySelector('article')`);
  await sleep(1200);
  ok('进入工作台并加载独立标题栏', await evaluate(`!!document.querySelector('#mewse-chapter-title-input')`));

  /* ---------------------------- 2. 标题栏改名 + 回车跳入正文 + 1.5万字流畅输入 ---------------------------- */
  await realClick(`document.querySelector('#mewse-chapter-title-input')`);
  await evaluate(`(() => {
    const el = document.querySelector('#mewse-chapter-title-input');
    el.select();
  })()`);
  await send('Input.insertText', { text: '雾中的船鸣' });
  await sleep(200);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await sleep(800);

  ok('标题按回车焦点落入正文', await evaluate(`document.activeElement?.classList.contains('mewse-prosemirror-content')`));

  // 插入 15,000+ 字正文（含对话与 --- 分隔线），并测连续打字响应时间
  const para = '沈舟站在雾气弥漫的码头上，听着远方传来的低沉船鸣，手里攥紧那封未曾拆开的旧信。'; // 39 字
  const baseText = `${Array.from({ length: 390 }, () => para).join('\n')}\n---\n「听见了吗？」母亲站在门外轻声问。`;
  await send('Input.insertText', { text: baseText });
  await sleep(300);

  const tStart = Date.now();
  for (const ch of '海风吹过灯塔，钟声敲响了第四下。') {
    await send('Input.insertText', { text: ch });
  }
  const typingElapsed = Date.now() - tStart;
  ok(`1.5万字下连续输入耗时合理 (${typingElapsed}ms)`, typingElapsed < 3000, `${typingElapsed}ms`);

  await sleep(1500); // 等待自动保存落地
  ok('自动保存恢复已保存态', (await bodyText()).includes('已保存'));
  await screenshot('e2e-m3-01-editor-saved');

  /* ---------------------------- 3. 三层分离磁盘原生校验 ---------------------------- */
  const chapterPath = path.join(workspaceDir, '雾港来信', '01_第一卷', '001_雾中的船鸣.txt');
  ok('物理章节文件与标题联动落盘', fs.existsSync(chapterPath), chapterPath);
  const rawBytes = fs.readFileSync(chapterPath);
  ok('底层文件无 UTF-8 BOM', !(rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf));
  const rawText = rawBytes.toString('utf8');
  ok('底层正文不包含章节标题首行', !rawText.startsWith('雾中的船鸣'));
  ok('底层正文不包含视觉全角缩进空格', !rawText.includes('　　'));
  ok('底层正文精确保留独占行 ---', rawText.includes('\n---\n'));

  /* ---------------------------- 4. 全书检索合并未落盘内容 ---------------------------- */
  await focusEditor();
  await send('Input.insertText', { text: '\n灯塔守夜人记号。' });
  await sleep(150);
  await realClick(`document.querySelector('button[aria-label="全书检索"]')`);
  await sleep(350);
  await send('Input.insertText', { text: '灯塔守夜人' });
  await sleep(500);
  ok('全书检索命中尚未落盘的内存正文', (await bodyText()).includes('1 个匹配文档'));
  await realClick(`document.querySelector('button[aria-label="关闭全书检索"]')`);
  await sleep(1200); // 让刚刚这行先完成自动保存

  /* ---------------------------- 5. 文件锁死时状态栏报「保存异常」并保留内存 ---------------------------- */
  // 用 PowerShell 打开独占不共享的文件流锁定 chapterPath
  lockProc = spawn(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `$fs = [System.IO.File]::Open('${chapterPath.replace(/'/g, "''")}', 'Open', 'ReadWrite', 'None'); Start-Sleep -Seconds 30; $fs.Close()`,
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  await sleep(600);

  await focusEditor();
  await send('Input.insertText', { text: '\n锁定期间编辑的珍贵段落。' });
  await sleep(2200); // 等防抖尝试写盘撞到锁并完成 4 次退避重试 (~750ms)
  const lockBody = await bodyText();
  ok('文件锁死时状态栏显式报「保存异常」', lockBody.includes('保存异常'), lockBody.slice(-150));
  ok('保存异常时内存未保存文本完好保留', lockBody.includes('锁定期间编辑的珍贵段落'));
  await screenshot('e2e-m3-02-save-error');

  // 释放锁后点击重试
  lockProc.kill();
  lockProc = null;
  await sleep(400);
  await realClick(`[...document.querySelectorAll('footer button')].find(b => b.textContent.includes('保存异常'))`);
  await sleep(900);
  ok('释放锁重试保存恢复「已保存」', (await bodyText()).includes('已保存'));

  /* ---------------------------- 6. 有未保存内容时强制关闭窗口触发强刷盘守卫 ---------------------------- */
  await focusEditor();
  const closingMarker = '关闭窗口前未落盘的终章尾声_E2E';
  await send('Input.insertText', { text: `\n${closingMarker}` });
  await sleep(100); // 故意趁 900ms 防抖未触发、「待保存」态直接关闭主窗口！
  ok('关闭前状态正处于「待保存」', (await bodyText()).includes('待保存'));

  // 在 WebSocket 断开前关闭 CDP 连接以免干扰窗口销毁，然后调用 CloseMainWindow 发送真实 WM_CLOSE
  ws.close();
  ws = null;

  const exitPromise = new Promise((resolve) => {
    appProc.once('exit', (code) => resolve(code));
  });

  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `$p = Get-Process -Id ${appProc.pid}; $null = $p.CloseMainWindow()`,
    ],
    { windowsHide: true },
  );

  const exitCode = await Promise.race([
    exitPromise,
    sleep(10000).then(() => 'TIMEOUT'),
  ]);
  ok('关闭拦截刷盘后主进程正常退出', exitCode !== 'TIMEOUT', `exitCode=${exitCode}`);

  const afterCloseDisk = fs.readFileSync(chapterPath, 'utf8');
  ok('关闭前未落盘正文已 100% 强制写入磁盘', afterCloseDisk.includes(closingMarker));
} finally {
  if (lockProc) {
    try {
      lockProc.kill();
    } catch {}
  }
  if (ws) {
    try {
      ws.close();
    } catch {}
  }
  if (!appProc.killed) {
    try {
      appProc.kill();
    } catch {}
  }
}

console.log('');
if (failures.length > 0) {
  console.error(`${failures.length} 项桌面端 E2E 验收失败：`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log('M3 真实桌面端全链路 E2E 验收全部通过！');
