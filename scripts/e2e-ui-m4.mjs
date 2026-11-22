/**
 * 真实桌面端 M4 端到端 E2E：
 * 通过 CDP 驱动真实 Tauri WebView2 窗口，验证 M4 四个能力落到磁盘与界面的真实行为：
 * 1. 双栏对照：Ctrl + \ 开关、同文档实时同编、独立滚动、分隔线比例持久化；
 *    文档切换统一走左侧目录，落点由光标所在栏决定；
 * 2. 专注模式：F11 进入隐藏顶栏/目录/状态栏，Esc 退出精确还原目录与分屏；
 * 3. 历史快照：手动新建落盘 `_meta/snapshots/<docId>/`（.json + .txt 成对），Diff 弹窗，回退生成 pre_revert 保护快照且可反向恢复；
 * 4. 码字热力图：真实写入后 daily_stats.json 与热力图当日净增口径一致、展示负值归零。
 *
 * 用法：
 *   pnpm dev                 # 必先启动：target/debug 为 dev 构建，窗口加载 Vite dev server
 *   pnpm e2e:m4              # 或 node scripts/e2e-ui-m4.mjs
 *
 * 未启动 dev server 时窗口会显示 `ERR_CONNECTION_REFUSED`，脚本在首屏等待处给出明确报错。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const port = process.env.MEWSE_CDP_PORT ?? '9999';

const runRoot = path.resolve('target', 'e2e-m4');
fs.rmSync(runRoot, { recursive: true, force: true });
const appDataDir = path.join(runRoot, 'app-data');
const workspaceDir = path.join(runRoot, 'workspace');
const webviewDataDir = path.join(runRoot, 'webview2');
for (const dir of [appDataDir, workspaceDir, webviewDataDir]) fs.mkdirSync(dir, { recursive: true });

fs.writeFileSync(
  path.join(appDataDir, 'app_config.json'),
  JSON.stringify(
    {
      schemaVersion: 1,
      deviceId: 'dev-e2em401',
      deviceLabel: 'E2E-M4',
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
  throw new Error(`缺少桌面端可执行文件：${exePath}（先运行 pnpm tauri:dev 或 cargo build）`);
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
  const keyEvent = async (key, extra = {}) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, ...extra });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, ...extra });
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
    await sleep(120);
  };
  /** 把光标放到指定栏（0=主写栏，1=对照栏）的正文里。 */
  const focusPaneEditor = async (index) => {
    const rect = await evaluate(`(() => {
      const panes = [...document.querySelectorAll('.mewse-writing-scroll')];
      const el = panes[${index}]?.querySelector('.mewse-prosemirror-content');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + Math.min(120, r.width / 2), y: r.y + 30 };
    })()`);
    if (!rect) throw new Error(`缺少第 ${index} 栏正文`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', {
        type,
        x: rect.x,
        y: rect.y,
        button: 'left',
        clickCount: 1,
      });
    }
    await sleep(250);
  };

  /** 点左侧目录中的某一章（落点由光标所在栏决定）。 */
  const clickTreeDoc = async (title) => {
    await realClick(
      `[...document.querySelectorAll('aside button')].find(b => b.textContent.includes(${JSON.stringify(title)}))`,
    );
    await sleep(900);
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

  /* ---------------------------- 1. 新建作品进入工作台 ---------------------------- */
  // 等首屏书架真正渲染完成（冷启动 + 隔离 appdata 首次建目录可能较慢）。
  let landed = false;
  for (let i = 0; i < 40; i++) {
    landed = await evaluate(
      `!![...document.querySelectorAll('button')].find(b => b.textContent.trim() === '新建作品')`,
    );
    if (landed) break;
    await sleep(300);
  }
  if (!landed) {
    console.error('[debug] body:', (await bodyText()).slice(0, 300).replace(/\s+/g, ' '));
    throw new Error('书架页未在预期时间内渲染出「新建作品」');
  }
  await realClick(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '新建作品')`);
  await sleep(500);
  await typeInto('#book-title', '雾港来信');
  await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '创建作品')`);
  await sleep(1100);
  ok('作品创建成功', (await bodyText()).includes('雾港来信'));

  await realClick(`document.querySelector('article')`);
  await sleep(1300);
  ok('进入工作台', await evaluate(`!!document.querySelector('#mewse-chapter-title-input')`));

  await realClick(`document.querySelector('#mewse-chapter-title-input')`);
  await evaluate(`document.querySelector('#mewse-chapter-title-input').select()`);
  await send('Input.insertText', { text: '雾中的船鸣' });
  await sleep(250);
  await keyEvent('Enter', { code: 'Enter', windowsVirtualKeyCode: 13 });
  await sleep(150);
  await send('Input.insertText', { text: '沈舟是在第三声船鸣响起时醒来的。\n门外传来母亲的声音。' });
  await sleep(1200);

  const bookDir = path.join(workspaceDir, '雾港来信');
  const bookJsonPath = path.join(bookDir, '_meta', 'book.json');
  ok('book.json 已落盘', fs.existsSync(bookJsonPath));
  const bookMeta = JSON.parse(fs.readFileSync(bookJsonPath, 'utf8'));
  const firstDoc = bookMeta.volumes[0].chapters[0];
  const docId = firstDoc.docId;
  const chapterPath = path.join(bookDir, '01_第一卷', firstDoc.fileName);
  ok('正文以纯净 UTF-8 落盘', fs.existsSync(chapterPath));
  if (fs.existsSync(chapterPath)) {
    const raw = fs.readFileSync(chapterPath);
    ok('正文无 BOM', raw[0] !== 0xef && raw[1] !== 0xbb && raw[2] !== 0xbf);
    ok('正文首行不含标题', !raw.toString('utf8').startsWith('雾中的船鸣'));
  }

  /* ---------------------------- 2. 双栏对照与同篇实时同编 ---------------------------- */
  await focusEditor();
  await keyEvent('\\', { code: 'Backslash', windowsVirtualKeyCode: 220, modifiers: 2 });
  await sleep(1000);
  ok('Ctrl+\\ 开启双栏', await evaluate(`!!document.querySelector('[data-split="on"]')`));
  ok('双栏有两套正文画布', (await evaluate(`document.querySelectorAll('.mewse-prosemirror-content').length`)) === 2);
  await screenshot('m4-e2e-split');

  // 两栏打开同一文档：把光标放到对照栏，再从目录点开同一章（唯一切换方式）。
  await focusPaneEditor(1);
  await clickTreeDoc('雾中的船鸣');
  ok(
    '两栏同为同一篇文档',
    (await evaluate(`[...document.querySelectorAll('.mewse-chapter-title')].map(el => el.value)`)).join('|') ===
      '雾中的船鸣|雾中的船鸣',
  );

  // 在一侧输入，另一侧实时同步
  const marker = `同编${Date.now() % 10000}`;
  await focusEditor();
  await send('Input.insertText', { text: marker });
  await sleep(600);
  const paneTexts = await evaluate(
    `[...document.querySelectorAll('.mewse-prosemirror-content')].map(el => el.textContent)`,
  );
  ok('同文档双栏正文实时一致', paneTexts.length === 2 && paneTexts.every((t) => t.includes(marker)), JSON.stringify(paneTexts.map((t) => t.length)));

  // 撤销与自动保存互不覆盖：右栏输入 → 左栏撤销 → 两边仍一致且磁盘未回退。
  await (async () => {
    const panes = await evaluate(`document.querySelectorAll('.mewse-prosemirror-content').length`);
    if (panes !== 2) return;
    await focusEditor();
    const undoMarker = `撤销校验${Date.now() % 10000}`;
    await send('Input.insertText', { text: undoMarker });
    await sleep(500);
    const bothHave = await evaluate(
      `[...document.querySelectorAll('.mewse-prosemirror-content')].every(el => el.textContent.includes(${JSON.stringify(undoMarker)}))`,
    );
    ok('双栏同步后两栏都含新增内容', bothHave);

    // 在左栏执行撤销：只应回退本栏刚输入的内容，且不得让两栏分叉。
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'z',
      code: 'KeyZ',
      windowsVirtualKeyCode: 90,
      modifiers: 2,
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'z',
      code: 'KeyZ',
      windowsVirtualKeyCode: 90,
      modifiers: 2,
    });
    await sleep(700);
    // 按段落读取（`textContent` 会把相邻段落直接拼在一起，不能用于行数比对）。
    const readParagraphs = `[...document.querySelectorAll('.mewse-prosemirror-content')].map(el =>
      [...el.children].map(node => node.textContent ?? ''))`;
    const afterUndoParas = await evaluate(readParagraphs);
    ok(
      '撤销后两栏仍然一致（无互相覆盖）',
      afterUndoParas.length === 2 &&
        JSON.stringify(afterUndoParas[0]) === JSON.stringify(afterUndoParas[1]),
      `左 ${afterUndoParas[0]?.length} 段 / 右 ${afterUndoParas[1]?.length} 段`,
    );
    // 等待自动保存落盘，磁盘正文应与界面完全一致（逐段落比对，忽略末尾空白）。
    await sleep(1600);
    const diskText = fs.readFileSync(chapterPath, 'utf8').replace(/\r\n/g, '\n').trimEnd();
    const diskParas = diskText.split('\n').map((line) => line.trimEnd());
    const paneParas = (afterUndoParas[0] ?? []).map((line) => String(line).trimEnd());
    if (process.env.MEWSE_E2E_DEBUG) {
      console.error('[debug] disk:', JSON.stringify(diskParas.slice(0, 4)));
      console.error('[debug] pane:', JSON.stringify(paneParas.slice(0, 4)));
    }
    if (process.env.MEWSE_E2E_DEBUG) {
      console.error('[debug] disk:', JSON.stringify(diskText.slice(0, 120)));
      console.error('[debug] pane:', JSON.stringify(paneText.slice(0, 120)));
    }
    ok(
      '双栏同编后磁盘正文与界面一致',
      diskParas.length === paneParas.length && diskParas.every((line, i) => paneParas[i] === line),
      `disk=${diskParas.length}段 pane=${paneParas.length}段`,
    );
  })();

  // 独立滚动位置：先灌入足够长的正文，确保两栏都可滚动。
  await focusEditor();
  await send('Input.insertText', { text: '\n' + '长文段落用于验证两栏滚动互不干扰。'.repeat(30) });
  await sleep(900);
  const scrollResult = await evaluate(`(() => {
    const panes = [...document.querySelectorAll('.mewse-writing-scroll')];
    if (panes.length < 2) return { error: 'panes<2' };
    const maxScroll = panes.map((p) => p.scrollHeight - p.clientHeight);
    panes[0].scrollTop = 0;
    panes[1].scrollTop = Math.min(60, Math.max(0, maxScroll[1]));
    return { maxScroll, left: panes[0].scrollTop, right: panes[1].scrollTop };
  })()`);
  ok(
    '两栏滚动位置独立',
    scrollResult?.maxScroll?.[1] > 0 && scrollResult.right > 0 && scrollResult.left === 0,
    JSON.stringify(scrollResult),
  );

  // 分隔线拖拽并核对比例落盘
  const dividerRect = await evaluate(`(() => {
    const el = document.querySelector('[role="separator"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (dividerRect) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dividerRect.x, y: dividerRect.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dividerRect.x + 120, y: dividerRect.y, button: 'left' });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dividerRect.x + 120, y: dividerRect.y, button: 'left', clickCount: 1 });
    await sleep(900);
  }
  const wsStatePath = path.join(workspaceDir, '.mewse', 'workspace_state.json');
  await sleep(600);
  let wsState = null;
  try {
    wsState = JSON.parse(fs.readFileSync(wsStatePath, 'utf8'));
  } catch {}
  const viewState = wsState?.bookViewStates?.[bookMeta.bookId];
  ok('双栏开关与比例持久化到 workspace_state.json', Boolean(viewState?.isSplit), JSON.stringify(viewState ?? null));
  ok(
    '分屏比例被钳制在 0.2–0.8',
    typeof viewState?.splitRatio === 'number' && viewState.splitRatio >= 0.2 && viewState.splitRatio <= 0.8,
    String(viewState?.splitRatio),
  );

  /* ---------------------------- 3. 专注模式 ---------------------------- */
  const beforeFocus = await evaluate(`({
    sidebar: !!document.querySelector('aside'),
    footer: !!document.querySelector('footer'),
    split: !!document.querySelector('[data-split="on"]'),
  })`);
  await keyEvent('F11', { code: 'F11', windowsVirtualKeyCode: 122 });
  await sleep(700);
  await screenshot('m4-e2e-focus');
  const inFocus = await evaluate(`({
    sidebar: !!document.querySelector('aside'),
    footer: !!document.querySelector('footer'),
    split: !!document.querySelector('[data-split="on"]'),
    editor: !!document.querySelector('.mewse-prosemirror-content'),
  })`);
  ok('F11 进入专注：隐藏目录与状态栏', !inFocus.sidebar && !inFocus.footer);
  ok('专注模式保留分屏与正文', inFocus.split && inFocus.editor, JSON.stringify(inFocus));

  await keyEvent('Escape', { code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(700);
  const afterFocus = await evaluate(`({
    sidebar: !!document.querySelector('aside'),
    footer: !!document.querySelector('footer'),
    split: !!document.querySelector('[data-split="on"]'),
  })`);
  ok(
    'Esc 退出专注并精确还原布局',
    afterFocus.sidebar === beforeFocus.sidebar &&
      afterFocus.footer === beforeFocus.footer &&
      afterFocus.split === beforeFocus.split,
    JSON.stringify({ beforeFocus, afterFocus }),
  );

  /* ---------------------------- 4. 历史快照 ---------------------------- */
  // 退出双栏（复用顶栏「分屏对照」按钮，界面不再提供独立退出入口）
  if (await evaluate(`!!document.querySelector('[data-split="on"]')`)) {
    await realClick(`document.querySelector('button[aria-label="分屏对照"]')`);
    await sleep(800);
  }

  await realClick(`document.querySelector('button[aria-label="历史快照"]')`);
  await sleep(900);
  ok('历史快照抽屉打开', await evaluate(`!!document.querySelector('aside[aria-label="历史快照"]')`));
  await realClick(`document.querySelector('button[aria-label="新建快照"]')`);
  await sleep(350);
  await send('Input.insertText', { text: 'M4-E2E 手动快照' });
  await sleep(200);
  await realClick(`[...document.querySelectorAll('[aria-label="历史快照"] button')].find(b => b.textContent.includes('保存快照'))`);
  await sleep(1400);

  const snapDir = path.join(bookDir, '_meta', 'snapshots', docId);
  const snapFiles = fs.existsSync(snapDir) ? fs.readdirSync(snapDir) : [];
  const jsonFiles = snapFiles.filter((name) => name.endsWith('.json'));
  const txtFiles = snapFiles.filter((name) => name.endsWith('.txt'));
  ok('手动快照成对落盘（.json + .txt）', jsonFiles.length >= 1 && txtFiles.length >= 1, snapFiles.join(','));
  const manualMeta = jsonFiles.length
    ? JSON.parse(fs.readFileSync(path.join(snapDir, jsonFiles[0]), 'utf8'))
    : null;
  ok('快照元数据为 manual 且带备注', manualMeta?.kind === 'manual' && manualMeta?.note === 'M4-E2E 手动快照', JSON.stringify(manualMeta));
  const manualText = txtFiles.length
    ? fs.readFileSync(path.join(snapDir, txtFiles[0]), 'utf8')
    : '';
  ok('快照正文为纯净正文（无标题、无 BOM）', !manualText.startsWith('\uFEFF') && !manualText.startsWith('雾中的船鸣'), JSON.stringify(manualText.slice(0, 24)));
  ok('快照正文包含当前实时内容', manualText.includes(marker), JSON.stringify(manualText.slice(0, 40)));

  // 回退：先生成 pre_revert 保护快照，正文回到快照内容
  await realClick(`[...document.querySelectorAll('aside[aria-label="历史快照"] li button')][0]`);
  await sleep(1200);
  ok('版本对比弹窗展示差异', (await bodyText()).includes('版本对比'));
  await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.includes('恢复此版本'))`);
  await sleep(1600);

  const afterFiles = fs.existsSync(snapDir) ? fs.readdirSync(snapDir) : [];
  const metas = afterFiles
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(fs.readFileSync(path.join(snapDir, name), 'utf8')));
  ok('回退前自动新增 pre_revert 保护快照', metas.some((meta) => meta.kind === 'pre_revert'), metas.map((m) => m.kind).join(','));

  const diskAfterRestore = fs.readFileSync(chapterPath, 'utf8');
  ok('回退后正文与所选快照一致', diskAfterRestore.replace(/\r\n/g, '\n') === manualText.replace(/\r\n/g, '\n'), String(diskAfterRestore.length));

  // 反向恢复：用保护快照把内容再换回来（“可再次反向恢复”）
  await realClick(`document.querySelector('button[aria-label="历史快照"]')`);
  await sleep(900);
  const preRevertRow = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('aside[aria-label="历史快照"] li button')];
    const index = rows.findIndex(row => row.textContent.includes('回退前自动保护'));
    rows[index]?.click();
    return index;
  })()`);
  ok('保护快照出现在时间线中', preRevertRow >= 0, String(preRevertRow));
  await sleep(1200);
  if (preRevertRow >= 0) {
    await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.includes('恢复此版本'))`);
    await sleep(1600);
  }
  const diskAfterReRestore = fs.readFileSync(chapterPath, 'utf8');
  ok('可反向恢复到回退前正文', diskAfterReRestore.includes(marker), String(diskAfterReRestore.length));

  // 关闭抽屉，避免遮挡顶部栏的“码字日历”入口。
  if (await evaluate(`!!document.querySelector('button[aria-label="关闭历史快照"]')`)) {
    await realClick(`document.querySelector('button[aria-label="关闭历史快照"]')`);
    await sleep(500);
  }

  /* ---------------------- 4a. 目录点击落点：以光标所在栏为准 ---------------------- */
  // 先备好 3 个章节（本作品创建时只有 1 章），才能区分「换了哪一栏」。
  for (const title of ['第二章', '第三章']) {
    await realClick(`[...document.querySelectorAll('button[aria-label="更多操作"]')][0]`);
    await sleep(400);
    await realClick(`[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.includes('新建章节'))`);
    await sleep(700);
    await typeInto('#doc-title', title);
    await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '创建章节')`);
    await sleep(1200);
  }

  // 重新开启双栏（前面的快照步骤已退出分屏）。
  if (!(await evaluate(`!!document.querySelector('[data-split="on"]')`))) {
    await realClick(`document.querySelector('button[aria-label="分屏对照"]')`);
    await sleep(900);
  }
  // 目录点击落点：光标在哪一栏，点目录章节就换哪一栏。
  await (async () => {
    const paneTitles = async () =>
      evaluate(`[...document.querySelectorAll('.mewse-chapter-title')].map(el => el.value)`);
    const clickTreeDoc = async (title) => {
      await realClick(
        `[...document.querySelectorAll('aside button')].find(b => b.textContent.includes(${JSON.stringify(title)}))`,
      );
      await sleep(900);
    };

    // 先把两栏设成不同文档，才能区分“换了哪一栏”。
    await clickTreeDoc('第二章');
    const afterFirst = await paneTitles();

    // 让光标落在对照栏（右栏）正文里，再点目录另一章。
    const rightPaneRect = await evaluate(`(() => {
      const panes = [...document.querySelectorAll('.mewse-writing-scroll')];
      const el = panes[1]?.querySelector('.mewse-prosemirror-content');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + Math.min(120, r.width / 2), y: r.y + 30 };
    })()`);
    if (rightPaneRect) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', {
          type,
          x: rightPaneRect.x,
          y: rightPaneRect.y,
          button: 'left',
          clickCount: 1,
        });
      }
      await sleep(250);
    }
    ok('点击对照栏后光标归属该栏', (await evaluate(
      `document.querySelectorAll('[data-caret-pane="true"]').length === 1 &&
       document.querySelector('[data-caret-pane="true"]')?.getAttribute('aria-label') === '对照栏'`,
    )));

    const beforeSwap = await paneTitles();
    await clickTreeDoc('第三章');
    const afterSwap = await paneTitles();
    ok(
      '光标在对照栏时，点目录只替换对照栏',
      afterSwap[0] === beforeSwap[0] && afterSwap[1] === '第三章',
      `before=${JSON.stringify(beforeSwap)} after=${JSON.stringify(afterSwap)}`,
    );

    // 光标切回主写栏后再点目录，应只替换主写栏。
    await focusEditor();
    await sleep(250);
    const beforeSwap2 = await paneTitles();
    await clickTreeDoc('第二章');
    const afterSwap2 = await paneTitles();
    ok(
      '光标在主写栏时，点目录只替换主写栏',
      afterSwap2[1] === beforeSwap2[1] && afterSwap2[0] === '第二章',
      `before=${JSON.stringify(beforeSwap2)} after=${JSON.stringify(afterSwap2)}`,
    );

    // 复原为同一篇，供后续滚动/快照断言使用：光标移到对照栏后点同一章。
    await focusPaneEditor(1);
    await clickTreeDoc('第二章');
    void afterFirst;
  })();

  /* ---------------------------- 4b. 按日自动快照（阈值 300 字） ---------------------------- */
  // 追加超过 300 字后切章，应自动生成当日 auto 快照，且同一天最多一条。
  await focusEditor();
  await send('Input.insertText', {
    text: '\n' + '自动快照阈值校验正文。'.repeat(40),
  });
  await sleep(1600);
  // 从当前章节切走（切到已存在的另一章），触发「离开章节」的自动快照检查。
  // 注意：切章点必须与当前编辑章节不同，否则不会触发 flush + auto snapshot。
  const currentTitle = await evaluate(`document.querySelector('#mewse-chapter-title-input')?.value`);
  const targetTitle = currentTitle === '第二章' ? '第三章' : '第二章';
  await realClick(
    `[...document.querySelectorAll('aside button')].find(b => b.textContent.includes(${JSON.stringify(targetTitle)}))`,
  );
  await sleep(1800);
  // 自动快照属于「被离开的那一篇」，可能在任意 docId 目录下，因此整部作品扫描。
  const snapRoot = path.join(bookDir, '_meta', 'snapshots');
  const allSnapDirs = fs.existsSync(snapRoot)
    ? fs.readdirSync(snapRoot).filter((name) => fs.statSync(path.join(snapRoot, name)).isDirectory())
    : [];
  const autoMetas = allSnapDirs
    .flatMap((dirName) =>
      fs
        .readdirSync(path.join(snapRoot, dirName))
        .filter((name) => name.endsWith('.json'))
        .map((name) => JSON.parse(fs.readFileSync(path.join(snapRoot, dirName, name), 'utf8'))),
    )
    .filter((meta) => meta.kind === 'auto');
  ok(
    '切章时净变动达阈值生成当日自动快照',
    autoMetas.length === 1,
    `auto=${autoMetas.length}`,
  );
  ok('自动快照记录 autoRollDate', Boolean(autoMetas[0]?.autoRollDate), JSON.stringify(autoMetas[0]?.autoRollDate ?? null));

  /* ---------------------------- 5. 码字热力图 ---------------------------- */
  const bookJsonAfter = JSON.parse(fs.readFileSync(bookJsonPath, 'utf8'));
  const storedWordCount =
    bookJsonAfter.volumes[0].chapters.find((c) => c.docId === docId)?.wordCount ?? 0;
  const dailyPath = path.join(bookDir, '_meta', 'daily_stats.json');
  const daily = fs.existsSync(dailyPath) ? JSON.parse(fs.readFileSync(dailyPath, 'utf8')) : null;
  const dayKeys = Object.keys(daily?.days ?? {});
  ok('daily_stats.json 已落盘且按日期分桶', dayKeys.length >= 1, JSON.stringify(dayKeys));
  const todayKey = new Date().toLocaleDateString('sv-SE');
  const todayBucket = daily?.days?.[todayKey]?.devices?.['dev-e2em401'];
  ok('当日设备桶记录本书净增', typeof todayBucket?.bookNetDelta === 'number', JSON.stringify(todayBucket ?? null));

  await realClick(`document.querySelector('button[aria-label="码字日历"]')`);
  await sleep(1400);
  const modalText = await bodyText();
  if (!modalText.includes('码字日历')) {
    console.error('[debug] dialog present:', await evaluate(`!!document.querySelector('[role="dialog"]')`));
    console.error('[debug] button rect:', await evaluate(`JSON.stringify(document.querySelector('button[aria-label="码字日历"]')?.getBoundingClientRect())`));
    console.error('[debug] top element at button:', await evaluate(`(() => {
      const b = document.querySelector('button[aria-label="码字日历"]');
      const r = b.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width/2, r.y + r.height/2);
      return top ? (top.outerHTML || '').slice(0, 200) : 'null';
    })()`));
    console.error('[debug] overlays:', await evaluate(`[...document.querySelectorAll('[role="dialog"],[data-radix-popper-content-wrapper]')].map(e => e.getAttribute('role') || e.className).slice(0,5).join(' | ')`));
  }
  ok('码字日历弹窗打开', modalText.includes('码字日历'));
  ok('热力图展示书库/作品维度切换', modalText.includes('书库汇总') && modalText.includes('单部作品'));
  await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '单部作品')`);
  await sleep(900);
  ok('可查看单部作品维度', (await bodyText()).includes('雾港来信'));
  await screenshot('m4-e2e-heatmap');

  // 热力图当日数值应与账本展示口径一致（负值归零）
  const heatApi = await evaluate(`(async () => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals?.invoke) return null;
    return await internals.invoke('get_heatmap_cmd', {
      workspacePath: ${JSON.stringify(workspaceDir)},
      bookId: ${JSON.stringify(bookMeta.bookId)},
      year: new Date().getFullYear(),
    });
  })()`);
  const heatToday = heatApi?.days?.find((day) => day.date === todayKey);
  const expectedToday = Math.max(0, Object.values(todayBucket?.docDeltas ?? {}).reduce((sum, v) => sum + v, 0));
  ok(
    '热力图当日净增与账本口径一致',
    (heatToday?.words ?? 0) === expectedToday,
    `heat=${heatToday?.words} expected=${expectedToday}`,
  );
  ok('热力图色阶落在 0–4', heatApi?.days?.every((day) => day.level >= 0 && day.level <= 4), 'level out of range');

  await realClick(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')`);
  await sleep(400);

  ok('无控制台异常', consoleErrors.filter((e) => !/favicon|DevTools/i.test(e)).length === 0, consoleErrors.join(' | '));

  console.log(`\n书库目录：${workspaceDir}`);
  if (failures.length > 0) {
    console.error(`\n${failures.length} 项检查未通过：`);
    for (const failure of failures) console.error(` - ${failure}`);
    process.exitCode = 1;
  } else {
    console.log('\nM4 真实桌面端 E2E 全部通过');
  }
} catch (error) {
  console.error('E2E 执行失败：', error);
  process.exitCode = 1;
} finally {
  try {
    ws?.close();
  } catch {}
  appProc.kill();
  await sleep(400);
}
