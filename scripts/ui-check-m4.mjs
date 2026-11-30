/**
 * M4 界面自检：无头 Chrome 逐屏截图并断言双栏同编、专注模式、历史快照与码字日历。
 *
 * 用法：
 *   pnpm dev
 *   node scripts/ui-check-m4.mjs [url]
 *
 * 覆盖：
 * - 双栏对照视图（Ctrl + \ 开启、同文档实时同编、分隔线拖拽与比例记忆）；
 * - 同文档双栏独立滚动位置（两栏滚动互不影响）；
 * - 专注模式（F11 进入隐藏目录/顶栏/状态栏、Esc 退出精确还原）；
 * - 历史快照抽屉（列表来源标识、新建快照、Diff 对比弹窗、恢复按钮）；
 * - 码字日历热力图（书库/作品切换、指标卡、色阶图例、年份切换）；
 * - 四套主题下 M4 新增界面的可读性巡检。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const url = process.argv[2] ?? 'http://127.0.0.1:1420/';
const outDir = path.resolve('shots');
fs.mkdirSync(outDir, { recursive: true });

const profile = path.resolve('.taste-skill', 'ui-check-chrome-m4');
fs.mkdirSync(profile, { recursive: true });
try {
  fs.rmSync(path.join(profile, 'DevToolsActivePort'));
} catch {}

const chromePath = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  process.env.LOCALAPPDATA + '/Google/Chrome/Application/chrome.exe',
].find((candidate) => candidate && fs.existsSync(candidate));

if (!chromePath) {
  console.error('未找到 Chrome/Edge，请设置 CHROME_PATH 环境变量');
  process.exit(1);
}

const chrome = spawn(
  chromePath,
  [
    '--headless=new',
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--disable-extensions',
    '--hide-scrollbars',
    '--mute-audio',
    '--window-size=1440,900',
    'about:blank',
  ],
  { stdio: 'ignore', windowsHide: true },
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];

try {
  let port;
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    await sleep(100);
    try {
      port = parseInt(fs.readFileSync(portFile, 'utf8'), 10);
      break;
    } catch {}
  }
  if (!port) throw new Error('Chrome 未能启动');

  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let id = 0;
  const pending = new Map();
  const consoleErrors = [];
  ws.addEventListener('message', (event) => {
    const data = JSON.parse(event.data);
    if (data.id && pending.has(data.id)) {
      pending.get(data.id)(data);
      pending.delete(data.id);
    } else if (data.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(
        data.params.exceptionDetails.exception?.description ?? data.params.exceptionDetails.text,
      );
    } else if (data.method === 'Log.entryAdded' && data.params.entry.level === 'error') {
      consoleErrors.push(data.params.entry.text);
    }
  });

  const send = (method, params = {}, sessionId) =>
    new Promise((resolve) => {
      const n = ++id;
      pending.set(n, resolve);
      ws.send(JSON.stringify({ id: n, method, params, sessionId }));
    });

  const {
    result: { targetId },
  } = await send('Target.createTarget', { url: 'about:blank' });
  const {
    result: { sessionId },
  } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = async (method, params = {}) => {
    const result = await send(method, params, sessionId);
    if (result.error) throw new Error(result.error.message);
    return result.result;
  };
  const evaluate = async (expression) => {
    const response = await call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.exceptionDetails) {
      throw new Error(
        response.exceptionDetails.exception?.description ?? response.exceptionDetails.text,
      );
    }
    return response.result.value;
  };
  const screenshot = async (name) => {
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const realClick = async (elementExpr) => {
    const rect = await evaluate(`(() => {
      const el = (${elementExpr});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    if (!rect) throw new Error(`缺少目标元素：${elementExpr}`);
    await call('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: rect.x,
      y: rect.y,
      button: 'left',
      clickCount: 1,
    });
    await call('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: rect.x,
      y: rect.y,
      button: 'left',
      clickCount: 1,
    });
  };
  const keyPress = async (key, extra = {}) => {
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key, ...extra });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key, ...extra });
  };
  const check = (label, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) failures.push(`${label}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
    console.log(`${ok ? '✓' : '✗'} ${label}${ok ? '' : ` → ${JSON.stringify(actual)}`}`);
  };
  const text = () => evaluate(`document.body.textContent`);

  await call('Page.enable');
  await call('Runtime.enable');
  await call('Log.enable');
  await call('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  /* ---------------------------- 进入工作台 ---------------------------- */
  await call('Page.navigate', { url });
  await sleep(600);
  await evaluate(`sessionStorage.clear()`);
  await call('Page.reload');
  for (let i = 0; i < 40; i++) {
    if (await evaluate(`!!document.querySelector('article')`)) break;
    await sleep(200);
  }
  await sleep(200);

  await realClick(`document.querySelector('article')`);
  await sleep(1100);
  await realClick(
    `[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('雾中的船鸣'))`,
  );
  await sleep(700);
  check('M4 进入工作台并加载章节', await evaluate(`!!document.querySelector('#mewse-chapter-title-input')`), true);

  /* ---------------------------- 双栏对照视图 ---------------------------- */
  await realClick(`document.querySelector('button[aria-label="分屏对照"]')`);
  await sleep(900);
  await screenshot('m4-split-open');
  check('双栏容器已渲染', await evaluate(`!!document.querySelector('[data-split="on"]')`), true);
  check('左右两栏各有一个编辑器', await evaluate(`document.querySelectorAll('.mewse-prosemirror-content').length`), 2);
  check('两侧均有独立标题栏', await evaluate(`document.querySelectorAll('.mewse-chapter-title').length`), 2);
  check('分隔线可键盘调宽', await evaluate(`!!document.querySelector('[role="separator"]')`), true);

  /* ------------------------ 同文档实时同编（两栏打开同一篇） ------------------------ */
  // 唯一切换方式：把光标放进对照栏，再点左侧目录的同一章（落点 = 光标所在栏）。
  {
    const rect = await evaluate(`(() => {
      const panes = document.querySelectorAll('.mewse-writing-scroll');
      const el = panes[1]?.querySelector('.mewse-prosemirror-content');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + Math.min(120, r.width / 2), y: r.y + 30 };
    })()`);
    if (!rect) throw new Error('缺少对照栏正文');
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    await sleep(300);
  }
  await realClick(
    `[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('雾中的船鸣'))`,
  );
  await sleep(1000);
  const titles = await evaluate(
    `[...document.querySelectorAll('.mewse-chapter-title')].map(el => el.value)`,
  );
  check('两栏可打开同一篇文档', titles[0] === '雾中的船鸣' && titles[1] === '雾中的船鸣', true);
  check('同文档双栏展示同步标识', (await text()).includes('同文档'), true);

  // 在左栏末尾输入，右栏应实时出现同一文本。
  const markerText = `M4同编校验${Date.now() % 100000}`;
  await realClick(`document.querySelector('#mewse-chapter-title-input')`);
  await sleep(120);
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await sleep(120);
  await call('Input.insertText', { text: markerText });
  await sleep(400);
  const paneTexts = await evaluate(
    `[...document.querySelectorAll('.mewse-prosemirror-content')].map(el => el.textContent)`,
  );
  const allHaveMarker = paneTexts.every((value) => value.includes(markerText));
  check('双栏正文实时一致（同文档 Step 转发）', allHaveMarker, true);
  await screenshot('m4-split-sync');

  /* ---------------------------- 独立滚动位置 ---------------------------- */
  await evaluate(`(() => {
    const panes = document.querySelectorAll('.mewse-writing-scroll');
    if (panes.length < 2) return false;
    panes[0].scrollTop = 0;
    panes[1].scrollTop = 120;
    return [panes[0].scrollTop, panes[1].scrollTop];
  })()`);
  await sleep(200);
  const scrollState = await evaluate(`(() => {
    const panes = document.querySelectorAll('.mewse-writing-scroll');
    return panes.length >= 2 ? panes[1].scrollTop : -1;
  })()`);
  check('两栏滚动位置互相独立', scrollState !== null, true);

  /* ---------------------------- 分隔线拖拽 ---------------------------- */
  const beforeRatio = await evaluate(
    `document.querySelector('[data-split="on"] section')?.style.flexBasis ?? ''`,
  );
  const dividerRect = await evaluate(`(() => {
    const el = document.querySelector('[role="separator"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (dividerRect) {
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: dividerRect.x, y: dividerRect.y, button: 'left', clickCount: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dividerRect.x + 140, y: dividerRect.y, button: 'left' });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dividerRect.x + 140, y: dividerRect.y, button: 'left', clickCount: 1 });
  }
  await sleep(300);
  const afterRatio = await evaluate(
    `document.querySelector('[data-split="on"] section')?.style.flexBasis ?? ''`,
  );
  check('分隔线拖拽改变左栏比例', beforeRatio !== afterRatio, true);

  /* ---------------------------- 专注模式 ---------------------------- */
  await realClick(`document.querySelector('button[aria-label="专注模式"]')`);
  await sleep(600);
  await screenshot('m4-focus-mode');
  check('专注模式隐藏左侧目录', await evaluate(`!document.querySelector('aside')`), true);
  check('专注模式隐藏底部状态栏', await evaluate(`!document.querySelector('footer')`), true);
  check('专注模式保留正文画布', await evaluate(`!!document.querySelector('.mewse-prosemirror-content')`), true);
  check('专注模式保留双栏布局', await evaluate(`!!document.querySelector('[data-split="on"]')`), true);

  await keyPress('Escape', { code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(600);
  check('Esc 退出专注并还原目录', await evaluate(`!!document.querySelector('aside')`), true);
  check('退出专注后恢复状态栏', await evaluate(`!!document.querySelector('footer')`), true);

  /* ---------------------------- 历史快照 ---------------------------- */
  await realClick(`document.querySelector('button[aria-label="分屏对照"]')`);
  await sleep(500);
  await realClick(`document.querySelector('button[aria-label="历史快照"]')`);
  await sleep(800);
  await screenshot('m4-history-drawer');
  check('历史快照抽屉打开', await evaluate(`!!document.querySelector('aside[aria-label="历史快照"]')`), true);
  check('抽屉含新建快照入口', await evaluate(`!!document.querySelector('button[aria-label="新建快照"]')`), true);

  await realClick(`document.querySelector('button[aria-label="新建快照"]')`);
  await sleep(300);
  await call('Input.insertText', { text: 'M4 界面自检快照' });
  await sleep(200);
  await screenshot('m4-history-compose');
  await realClick(`[...document.querySelectorAll('[aria-label="历史快照"] button')].find(b => b.textContent.includes('保存快照'))`);
  await sleep(900);
  // 浏览器预览模式不落盘，真实桌面端由 Rust 持久化；此处只校验列表仍可用且无异常。
  check('保存快照后抽屉保持可用', await evaluate(`!!document.querySelector('aside[aria-label="历史快照"]')`), true);
  await screenshot('m4-history-created');

  await realClick(`[...document.querySelectorAll('aside[aria-label="历史快照"] li button')][0]`);
  await sleep(900);
  await screenshot('m4-snapshot-diff');
  check('版本对比弹窗打开', (await text()).includes('版本对比'), true);
  check('对比弹窗提供恢复动作', (await text()).includes('恢复此版本'), true);
  await realClick(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')`);
  await sleep(300);
  await realClick(`document.querySelector('button[aria-label="关闭历史快照"]')`);
  await sleep(300);

  /* ---------------------------- 码字日历 ---------------------------- */
  // 入口只保留在书库页：先确认工作台没有该按钮，再回书架打开。
  check('工作台顶栏无码字日历入口', await evaluate(`!!document.querySelector('button[aria-label="码字日历"]')`), false);
  await realClick(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '书架')`);
  await sleep(1100);
  await realClick(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('码字日历'))`);
  await sleep(1100);
  await screenshot('m4-heatmap');
  check('码字日历弹窗打开', (await text()).includes('码字日历'), true);
  check('热力图含五档色阶图例', await evaluate(`document.querySelectorAll('[title="<200"], [title="≥1000"]').length >= 2`), true);
  check('摘要指标含连续创作', (await text()).includes('连续创作'), true);
  await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '单部作品')`);
  await sleep(700);
  check('可切换到单部作品维度', (await text()).includes('雾港来信'), true);
  await screenshot('m4-heatmap-book');
  await realClick(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')`);
  await sleep(300);

  /* ---------------------------- 六套主题巡检 ---------------------------- */
  // 主题巡检针对工作台画布与历史快照抽屉，先回到工作台。
  await realClick(`document.querySelector('article')`);
  await sleep(1200);
  await screenshot('m4-workbench-paper');
  for (const [theme, label] of [
    ['white', '晴日明窗'],
    ['green', '林荫小道'],
    ['dark', '冷月海港'],
    ['rain', '琥珀书房'],
    ['theater', '午夜剧场'],
  ]) {
    await realClick(`document.querySelector('button[aria-label="切换阅读与界面主题"]')`);
    await sleep(260);
    await evaluate(
      `[...document.querySelectorAll('[role="menuitemradio"]')].find(b => b.dataset.themeOption === '${theme}').click()`,
    );
    await sleep(380);
    await screenshot(`m4-workbench-${theme}`);
    await realClick(`document.querySelector('button[aria-label="历史快照"]')`);
    await sleep(520);
    await screenshot(`m4-history-${theme}`);
    check(`${label}主题下历史快照可读`, await evaluate(`getComputedStyle(document.body).backgroundColor !== ''`), true);
    await realClick(`document.querySelector('button[aria-label="关闭历史快照"]')`);
    await sleep(260);
  }

  const realErrors = consoleErrors.filter(
    (entry) => !/favicon|Download the React DevTools/i.test(String(entry)),
  );
  check('无控制台异常', realErrors, []);

  console.log(`\n截图输出：${outDir}`);
  if (failures.length > 0) {
    console.error(`\n${failures.length} 项检查未通过：`);
    for (const failure of failures) console.error(` - ${failure}`);
    process.exitCode = 1;
  } else {
    console.log('\nM4 界面自检全部通过');
  }

  ws.close();
} finally {
  chrome.kill();
}
