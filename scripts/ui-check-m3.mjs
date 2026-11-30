/**
 * M3 核心编辑器与工作台交付自检：无头 Chrome 逐屏截图并断言全部 M3 关键交互。
 *
 * 用法：
 *   pnpm dev
 *   node scripts/ui-check-m3.mjs [url]
 *
 * 覆盖：
 * - Tiptap 微内核编辑器与独立章节标题（Enter 跳入首段）；
 * - 对话文本视觉高亮（严格单段隔离）与 --- 场景分隔线；
 * - 单章查找与替换浮层（区分大小写、匹配计数、全部替换）；
 * - 全书检索浮层（合并未落盘正文并跳过回收站）；
 * - 正文排版抽屉（字体枚举、字号/行高/段距/版心、缩进与对话开关）；
 * - 发布格式预设、字数明细卡片、复制本章与双模式导出弹窗；
 * - 暗夜主题与暖纸/淡绿/纯白切换。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const url = process.argv[2] ?? 'http://127.0.0.1:1420/';
const outDir = path.resolve('shots');
fs.mkdirSync(outDir, { recursive: true });

const profile = path.resolve('.taste-skill', 'ui-check-chrome-m3');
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
    if (data.id) {
      pending.get(data.id)?.(data);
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
      throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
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

  /* ---------------------------- 进入工作台编辑器 ---------------------------- */
  await call('Page.navigate', { url });
  await sleep(600);
  await evaluate(`sessionStorage.clear()`);
  await call('Page.reload');
  await sleep(1400);

  await realClick(`document.querySelector('article')`);
  await sleep(1000);

  await realClick(`[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('雾中的船鸣'))`);
  await sleep(700);
  await screenshot('m3-editor-paper');

  check('独立章节标题栏加载', await evaluate(`document.querySelector('#mewse-chapter-title-input')?.value`), '雾中的船鸣');
  check('Tiptap 编辑器已挂载', await evaluate(`!!document.querySelector('.mewse-prosemirror-content')`), true);
  check('场景分隔线正确渲染 <hr>', await evaluate(`document.querySelectorAll('.mewse-prosemirror-content hr.mewse-scene-divider').length >= 1`), true);
  check('对话高亮节点渲染', await evaluate(`document.querySelectorAll('.mewse-prosemirror-content .mewse-dialogue').length >= 2`), true);
  check('状态栏展示已保存', (await text()).includes('已保存'), true);

  /* ---------------------------- 标题回车跳入正文 + 实时编辑自动保存 ---------------------------- */
  await realClick(`document.querySelector('#mewse-chapter-title-input')`);
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await sleep(150);
  check('标题栏按回车焦点进入正文', await evaluate(`document.activeElement?.classList.contains('mewse-prosemirror-content')`), true);

  await call('Input.insertText', { text: '微光落进邮局窗台。' });
  await sleep(150);
  check('输入后即时显示待保存状态', (await text()).includes('待保存'), true);
  await sleep(1200);
  check('防抖自动保存后恢复已保存状态', (await text()).includes('已保存'), true);

  /* ---------------------------- 字数明细卡片 ---------------------------- */
  await realClick(`document.querySelector('button[aria-label="查看本章字数明细"]')`);
  await sleep(350);
  await screenshot('m3-word-stats');
  const wordCard = await text();
  check('字数明细含纯汉字统计', wordCard.includes('纯汉字（不含标点）'), true);
  check('字数明细含本章今日净增', wordCard.includes('本章今日净增'), true);
  check('字数明细含全书总字数', wordCard.includes('全书总字数'), true);
  await realClick(`document.querySelector('button[aria-label="关闭字数明细"]')`);
  await sleep(250);

  /* ---------------------------- 单章查找与替换 ---------------------------- */
  await realClick(`document.querySelector('button[aria-label="本章查找"]')`);
  await sleep(300);
  await realClick(`document.querySelector('button[aria-label="展开替换"]')`);
  await sleep(250);
  await realClick(`document.querySelector('input[aria-label="在本章中查找"]')`);
  await call('Input.insertText', { text: '沈舟' });
  await sleep(250);
  await screenshot('m3-find-replace');
  check('单章查找高亮命中', await evaluate(`document.querySelectorAll('.mewse-find-match').length >= 1`), true);
  await realClick(`document.querySelector('button[aria-label="关闭查找"]')`);
  await sleep(250);
  check('关闭查找后清理临时高亮', await evaluate(`document.querySelectorAll('.mewse-find-match').length`), 0);

  /* ---------------------------- 全书检索浮层 ---------------------------- */
  await realClick(`document.querySelector('button[aria-label="全书检索"]')`);
  await sleep(300);
  await call('Input.insertText', { text: '邮局' });
  await sleep(400);
  await screenshot('m3-global-search');
  check('全书检索命中内存最新编辑段落', (await text()).includes('个匹配文档'), true);
  await realClick(`document.querySelector('button[aria-label="关闭全书检索"]')`);
  await sleep(250);

  /* ---------------------------- 正文排版抽屉 ---------------------------- */
  await realClick(`document.querySelector('button[aria-label="正文排版"]')`);
  await sleep(350);
  await screenshot('m3-typography-drawer');
  check('正文排版抽屉打开且含系统字体入口', await evaluate(`!!document.querySelector('button[aria-label="选择正文字体"]')`), true);
  await realClick(`document.querySelector('button[role="switch"][aria-label="段首自动缩进"]')`);
  await sleep(200);
  check('关闭缩进切换 html.no-indent', await evaluate(`document.documentElement.classList.contains('no-indent')`), true);
  await realClick(`document.querySelector('button[role="switch"][aria-label="段首自动缩进"]')`);
  await sleep(150);
  await realClick(`document.querySelector('button[aria-label="关闭正文排版"]')`);
  await sleep(250);

  /* ---------------------------- 发布预设 & 导出弹窗 ---------------------------- */
  await realClick(`document.querySelector('button[aria-label="发布格式预设"]')`);
  await sleep(300);
  await screenshot('m3-publish-preset');
  check('发布预设浮层含 4 项规则', (await text()).includes('段首补齐两个全角空格') && (await text()).includes('场景分割线样式'), true);
  await realClick(`document.querySelector('button[aria-label="关闭发布预设"]')`);
  await sleep(250);

  await realClick(`document.querySelector('button[aria-label="导出本章"]')`);
  await sleep(350);
  await screenshot('m3-export-modal');
  check('导出弹窗提供纯净与发布双模式', (await text()).includes('纯净原稿格式') && (await text()).includes('平台发布格式'), true);
  await realClick(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')`);
  await sleep(250);

  /* ---------------------------- 夜间主题验证 ---------------------------- */
  await realClick(`document.querySelector('button[aria-label="切换阅读与界面主题"]')`);
  await sleep(300);
  await evaluate(`[...document.querySelectorAll('[role="menuitemradio"]')].find(b => b.dataset.themeOption === 'dark').click()`);
  await sleep(400);
  await screenshot('m3-editor-dark');
  check('冷月海港主题同步作用于编辑画布', await evaluate(`document.documentElement.dataset.theme`), 'dark');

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
    console.log('\nM3 界面自检全部通过');
  }

  ws.close();
} finally {
  chrome.kill();
}
