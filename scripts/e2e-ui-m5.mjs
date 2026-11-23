/**
 * 真实桌面端 M5 全链路端到端 E2E（含真实 WPS 云盘目录联调）：
 * 通过 CDP 驱动真实 Tauri WebView2 窗口，验证：
 * 1. 冷启动引导页（含云端整库导入入口）→ 选择本地主书库 → 建书写作自动保存；
 * 2. 关联真实 WPS 云盘目录 `C:\Users\30402\WPSDrive\284523848_1\WPS云盘\test` → 自动备份上云、状态栏绿点；
 * 3. File Watcher 外部变更感知（Clean 态记事本改写自动热刷新；Dirty 态外部改写立刻冻结自动保存并弹三选一冲突窗，留存冲突快照）；
 * 4. 云端更新检测与确认拉取（自动为本地旧版留存 `pre_cloud_update` 保护快照）；
 * 5. 从 WPS 云盘目录「导入整座书库」到全新本地目录，验证作品、正文、快照与每日统计完整恢复。
 *
 * 用法：
 *   pnpm dev                 # 必先启动：target/debug 为 dev 构建
 *   pnpm e2e:m5              # 或 node scripts/e2e-ui-m5.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const port = process.env.MEWSE_CDP_PORT ?? '9998';

const runRoot = path.resolve('target', 'e2e-m5');
fs.rmSync(runRoot, { recursive: true, force: true });
const appDataDir = path.join(runRoot, 'app-data');
const localWorkspace = path.join(runRoot, 'local-workspace');
const freshImportDest = path.join(runRoot, 'fresh-imported-workspace');
const webviewDataDir = path.join(runRoot, 'webview2');
for (const dir of [appDataDir, localWorkspace, freshImportDest, webviewDataDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

const wpsBase = 'C:\\Users\\30402\\WPSDrive\\284523848_1\\WPS云盘\\test';
const useRealWps = fs.existsSync(wpsBase);
const cloudDir = useRealWps ? wpsBase : path.join(runRoot, 'fallback-cloud');
if (!useRealWps) fs.mkdirSync(cloudDir, { recursive: true });

const uniqueSuffix = String(Date.now() % 100000);
const bookTitle = `M5联调小说_${uniqueSuffix}`;
const cloudBookPath = path.join(cloudDir, bookTitle);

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

const appProc = spawn(exePath, [], { env: appEnv, stdio: 'ignore', windowsHide: false });
let ws = null;

try {
  let page = null;
  for (let i = 0; i < 80; i++) {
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
        response.result.exceptionDetails.exception?.description ??
          response.result.exceptionDetails.text,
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
    if (!rect) throw new Error('缺少编辑器');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', {
        type,
        x: rect.x,
        y: rect.y,
        button: 'left',
        clickCount: 1,
      });
    }
    await sleep(150);
  };
  const typeInto = async (selector, value) => {
    await realClick(`document.querySelector(${JSON.stringify(selector)})`);
    await send('Input.insertText', { text: value });
    await sleep(150);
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
  await sleep(1200);

  ok('真实 Tauri 桌面端运行', (await evaluate(`'__TAURI_INTERNALS__' in window`)) === true);
  console.log(`ℹ 测试云备份目录：${cloudDir}（真实 WPSDrive: ${useRealWps}）`);

  /* ---------------------------- 1. 首次引导页 → 挂载本地主书库 ---------------------------- */
  let onOnboarding = false;
  for (let i = 0; i < 40; i++) {
    onOnboarding = await evaluate(`document.body.innerText.includes('先选一个地方')`);
    if (onOnboarding) break;
    await sleep(300);
  }
  ok('冷启动进入首次引导页', onOnboarding);
  ok(
    '引导页展示云端整库导入入口',
    (await bodyText()).includes('从云端备份目录导入书库到本地'),
  );

  // 通过后端命令完成挂载（等价于在系统目录选择器里选中 localWorkspace），随后使用 CDP Page.reload 刷新进入书架。
  await evaluate(`(async () => {
    const { invoke } = window.__TAURI_INTERNALS__;
    await invoke('select_or_create_workspace', { path: ${JSON.stringify(localWorkspace)} });
  })()`);
  await send('Page.reload', { ignoreCache: true });
  await sleep(1800);

  let landedLibrary = false;
  for (let i = 0; i < 30; i++) {
    landedLibrary = await evaluate(`document.body.innerText.includes('全部作品')`);
    if (landedLibrary) break;
    await sleep(300);
  }
  if (!landedLibrary) {
    console.error('[debug] bodyText:', (await bodyText()).slice(0, 300), 'errors:', consoleErrors);
  }
  ok('挂载本地书库并进入书架页', landedLibrary);
  ok('初始未关联云目录显示暖橙色胶囊', (await evaluate(`document.querySelector('[data-testid="library-sync-trigger"]')?.dataset.syncState`)) === 'warn');

  /* ---------------------------- 2. 建书写作与关联 WPS 云盘备份 ---------------------------- */
  await realClick(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '新建作品')`);
  await sleep(450);
  await typeInto('#book-title', bookTitle);
  await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '创建作品')`);
  await sleep(1100);
  ok('新建作品成功', (await bodyText()).includes(bookTitle));

  await realClick(`document.querySelector('article')`);
  await sleep(1400);
  ok('进入工作台', await evaluate(`!!document.querySelector('#mewse-chapter-title-input')`));

  await focusEditor();
  await send('Input.insertText', { text: '本地主书库初版正文。' });
  await sleep(1400);

  const bookDir = path.join(localWorkspace, bookTitle);
  const bookMeta = JSON.parse(fs.readFileSync(path.join(bookDir, '_meta', 'book.json'), 'utf8'));
  const docId = bookMeta.volumes[0].chapters[0].docId;
  const chapterFileName = bookMeta.volumes[0].chapters[0].fileName;
  const localChapterPath = path.join(bookDir, '01_第一卷', chapterFileName);
  const cloudChapterPath = path.join(cloudBookPath, '01_第一卷', chapterFileName);
  ok('本地正文已落盘', fs.readFileSync(localChapterPath, 'utf8') === '本地主书库初版正文。');

  // 关联真实 WPS 云盘目录并验证文件全量推送上云 + 云朵变绿。
  await evaluate(`(async () => {
    const { invoke } = window.__TAURI_INTERNALS__;
    await invoke('set_sync_target_cmd', {
      workspacePath: ${JSON.stringify(localWorkspace)},
      cloudPath: ${JSON.stringify(cloudDir)},
    });
  })()`);
  await sleep(1000);
  ok(
    '关联 WPS 云盘目录后状态栏云朵变绿',
    (await evaluate(`document.querySelector('[data-testid="workbench-sync-trigger"]')?.dataset.syncState`)) === 'ok',
  );
  ok('本地稿件已真实同步写入 WPS 云盘目录', fs.existsSync(cloudChapterPath) && fs.readFileSync(cloudChapterPath, 'utf8') === '本地主书库初版正文。');
  await screenshot('m5-e2e-connected');

  /* ---------------------------- 3. File Watcher 外部变更：Clean 热刷新 + Dirty 冲突弹窗 ---------------------------- */
  // 3a. Clean 态在磁盘直接改写本地章节 → 编辑器应自动热刷新。
  fs.writeFileSync(localChapterPath, '外部记事本改写的安全正文。', 'utf8');
  let cleanReloaded = false;
  for (let i = 0; i < 20; i++) {
    await sleep(300);
    const editorText = await evaluate(`document.querySelector('.mewse-prosemirror-content')?.textContent ?? ''`);
    if (editorText.includes('外部记事本改写的安全正文。')) {
      cleanReloaded = true;
      break;
    }
  }
  ok('File Watcher 在 Clean 态自动热刷新外部更改', cleanReloaded);

  // 3b. Dirty 态在磁盘再次外部改写 → 立刻冻结自动保存并弹出三选一冲突对比窗。
  await focusEditor();
  await send('Input.insertText', { text: '本地尚未保存的珍贵段落。' });
  await sleep(250);
  fs.writeFileSync(localChapterPath, '外部再次覆盖的正文版本。', 'utf8');

  let conflictModalOpen = false;
  for (let i = 0; i < 20; i++) {
    await sleep(300);
    if (await evaluate(`document.body.innerText.includes('选择要保留的版本')`)) {
      conflictModalOpen = true;
      break;
    }
  }
  ok('Dirty 态遭遇外部改写自动冻结并弹出三选一冲突窗', conflictModalOpen);
  await screenshot('m5-e2e-external-conflict');

  // 确认在弹窗打开超过防抖时间(1.2s)内，磁盘未被自动保存静默覆盖！
  await sleep(1200);
  ok(
    '冲突未仲裁前自动保存已冻结，磁盘外部版本未被静默覆盖',
    fs.readFileSync(localChapterPath, 'utf8') === '外部再次覆盖的正文版本。',
  );

  // 点击「保留本地版本」→ 本地内容写回磁盘与云端，外部版本自动存为历史快照。
  await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '保留本地版本')`);
  await sleep(1500);
  ok(
    '选择保留本地后磁盘同步更新',
    fs.readFileSync(localChapterPath, 'utf8').includes('本地尚未保存的珍贵段落。'),
  );
  const snapDir = path.join(bookDir, '_meta', 'snapshots', docId);
  const snapMetas = fs.existsSync(snapDir)
    ? fs
        .readdirSync(snapDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => JSON.parse(fs.readFileSync(path.join(snapDir, f), 'utf8')))
    : [];
  ok(
    '冲突仲裁后被舍弃的外部版自动存入历史快照',
    snapMetas.some((m) => m.kind === 'conflict_cloud'),
    snapMetas.map((m) => m.kind).join(','),
  );

  // 等慢路径推送把最新稿与快照同步到 WPS 云盘。
  await sleep(4200);
  ok(
    '慢路径防抖已将本地新正文同步到 WPS 云盘目录',
    fs.readFileSync(cloudChapterPath, 'utf8').includes('本地尚未保存的珍贵段落。'),
  );

  /* ---------------------------- 4. 云端更新检测与确认拉取 ---------------------------- */
  // 模拟另一台设备向 WPS 云盘目录写入更新版正文。
  fs.writeFileSync(cloudChapterPath, '另一台电脑在WPS云盘写入的新版正文。', 'utf8');
  await realClick(`document.querySelector('[data-testid="workbench-sync-trigger"]')`);
  await sleep(450);
  await realClick(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('立即同步'))`);
  await sleep(1500);

  let updateModalOpen = false;
  for (let i = 0; i < 15; i++) {
    if (await evaluate(`document.body.innerText.includes('检测到云端有新的改动')`)) {
      updateModalOpen = true;
      break;
    }
    await sleep(300);
  }
  ok('检测到仅云端更新后弹出确认浮层', updateModalOpen);
  await screenshot('m5-e2e-cloud-update');

  await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.includes('从云端更新'))`);
  await sleep(1500);
  ok(
    '确认从云端更新后本地磁盘与编辑器热刷新',
    fs.readFileSync(localChapterPath, 'utf8') === '另一台电脑在WPS云盘写入的新版正文。' &&
      (await evaluate(`document.querySelector('.mewse-prosemirror-content')?.textContent ?? ''`)).includes('另一台电脑在WPS云盘写入的新版正文。'),
  );
  const snapMetasAfterPull = fs
    .readdirSync(snapDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(snapDir, f), 'utf8')));
  ok(
    '拉取覆盖前自动为本地旧版留存 pre_cloud_update 保护快照',
    snapMetasAfterPull.some((m) => m.kind === 'pre_cloud_update'),
  );

  /* ---------------------------- 5. 从 WPS 云盘目录导入整座书库到本地空白目录 ---------------------------- */
  await realClick(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '书架')`);
  await sleep(1000);
  await realClick(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('切换书库'))`);
  await sleep(450);
  await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.includes('从云端备份目录导入整库'))`);
  await sleep(450);
  await typeInto('#cloud-import-src', cloudDir);
  await sleep(1000);
  ok('云端整库导入预检显示结构合规', (await bodyText()).includes('云端目录检查结果：结构合规'));
  await typeInto('#cloud-import-dest', freshImportDest);
  await sleep(300);
  await screenshot('m5-e2e-cloud-import');
  await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.includes('拉取到本地并进入书架'))`);
  await sleep(2000);

  ok(
    '从 WPS 云盘导入整库后在全新书库完整恢复作品',
    (await bodyText()).includes(bookTitle) &&
      fs.existsSync(path.join(freshImportDest, bookTitle, '01_第一卷', chapterFileName)) &&
      fs.existsSync(path.join(freshImportDest, bookTitle, '_meta', 'daily_stats.json')) &&
      fs.existsSync(path.join(freshImportDest, '.mewse', 'sync_baseline.json')),
  );

  ok('无控制台异常', consoleErrors.filter((e) => !/favicon|DevTools/i.test(e)).length === 0, consoleErrors.join(' | '));

  if (failures.length > 0) {
    console.error(`\n${failures.length} 项检查未通过：`);
    for (const f of failures) console.error(` - ${f}`);
    process.exitCode = 1;
  } else {
    console.log('\nM5 真实桌面端全链路 E2E 全部通过！');
  }
} catch (error) {
  console.error('M5 E2E 执行失败：', error);
  process.exitCode = 1;
} finally {
  try {
    ws?.close();
  } catch {}
  appProc.kill();
  await sleep(400);
  // 清理在 WPS 云盘 test 目录创建的临时测试书，避免污染主人目录。
  try {
    fs.rmSync(cloudBookPath, { recursive: true, force: true });
  } catch {}
}
