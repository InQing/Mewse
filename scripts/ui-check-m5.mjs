/**
 * M5 界面自检：无头 Chrome 逐屏截图并断言云备份指示、云同步浮层、云端整库导入、四套主题及无占位按钮。
 *
 * 用法：
 *   pnpm dev
 *   node scripts/ui-check-m5.mjs [url]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const url = process.argv[2] ?? 'http://127.0.0.1:1420/';
const outDir = path.resolve('shots');
fs.mkdirSync(outDir, { recursive: true });

const profile = path.resolve('.taste-skill', 'ui-check-chrome-m5');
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

  /* ---------------------------- 1. 首次引导页含云端导入 ---------------------------- */
  await call('Page.navigate', { url });
  await sleep(600);
  await evaluate(`sessionStorage.setItem('mewse:preview-first-launch', '1')`);
  await call('Page.reload');
  for (let i = 0; i < 40; i++) {
    if (await evaluate(`!!document.querySelector('h1')`)) break;
    await sleep(200);
  }
  check(
    '引导页展示选择本地主书库与云端整库导入双入口',
    (await text()).includes('选择本地文件夹作为主书库') &&
      (await text()).includes('从云端备份目录导入书库到本地'),
    true,
  );
  await realClick(
    `[...document.querySelectorAll('button')].find(b => b.textContent.includes('从云端备份目录导入书库到本地'))`,
  );
  await sleep(500);
  check('云端整库导入弹窗打开', (await text()).includes('从云端备份目录导入书库'), true);
  await realClick(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')`);
  await sleep(300);

  /* ---------------------------- 2. 书架页云备份胶囊与浮层 ---------------------------- */
  await evaluate(`sessionStorage.clear()`);
  await call('Page.reload');
  for (let i = 0; i < 40; i++) {
    if (await evaluate(`!!document.querySelector('article')`)) break;
    await sleep(200);
  }
  await sleep(200);

  check(
    '书架页渲染云备份状态胶囊',
    await evaluate(`!!document.querySelector('[data-testid="library-sync-trigger"]')`),
    true,
  );
  await realClick(`document.querySelector('[data-testid="library-sync-trigger"]')`);
  await sleep(450);
  check('书架页云备份与同步浮层打开', (await text()).includes('云备份与同步'), true);
  check('浮层含打开检测与自动拉取偏好', (await text()).includes('打开书库时检查云端更新') && (await text()).includes('仅云端有更新时自动拉取'), true);
  await realClick(`document.querySelector('button[aria-label="关闭云备份与同步"]')`);
  await sleep(300);

  // 导入已有作品弹窗底部保留云端整库导入跳转入口
  await realClick(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('导入作品'))`);
  await sleep(400);
  check('导入作品弹窗含改为导入整座云端书库入口', (await text()).includes('改为导入整座云端书库'), true);
  await realClick(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')`);
  await sleep(300);

  // 切换书库弹窗含本地/云目录卡片与整库导入
  await realClick(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('切换书库'))`);
  await sleep(400);
  check('当前书库与云备份弹窗完整呈现', (await text()).includes('当前书库与云备份') && (await text()).includes('关联云备份目录'), true);
  await screenshot('m5-library-workspace-modal');
  await realClick(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')`);
  await sleep(300);

  /* ---------------------------- 3. 工作台状态栏云朵与四套主题 ---------------------------- */
  await realClick(`document.querySelector('article')`);
  await sleep(1100);
  check(
    '工作台状态栏云朵指示器存在',
    await evaluate(`!!document.querySelector('[data-testid="workbench-sync-trigger"]')`),
    true,
  );
  await realClick(`document.querySelector('[data-testid="workbench-sync-trigger"]')`);
  await sleep(450);
  await realClick(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '同步记录')`);
  await sleep(300);
  check('工作台云同步浮层可展开同步记录', (await text()).includes('收起记录'), true);
  await screenshot('m5-workbench-sync-popover');
  await realClick(`document.querySelector('button[aria-label="关闭云备份与同步"]')`);
  await sleep(300);

  // 六套主题巡检（确保云朵与浮层无硬编码异常）
  for (const label of ['晴日明窗', '林荫小道', '冷月海港', '琥珀书房', '午夜剧场', '旧日书店']) {
    await realClick(`document.querySelector('button[aria-label="切换阅读与界面主题"]')`);
    await sleep(300);
    await realClick(
      `[...document.querySelectorAll('[role="menuitemradio"]')].find(b => b.textContent.includes(${JSON.stringify(label)}))`,
    );
    await sleep(280);
  }
  await screenshot('m5-workbench-final');

  // 确认界面不存在“敬请期待”/“AI”/“世界书”等未实现占位入口
  const bodyAll = await text();
  check('V1 界面不含未实现占位入口', !/敬请期待|世界书|AI 助手/.test(bodyAll), true);
  check('无控制台报错', consoleErrors.filter((e) => !/favicon|DevTools/i.test(e)).length === 0, true);

  if (failures.length > 0) {
    console.error(`\n${failures.length} 项检查未通过：\n` + failures.map((f) => ` - ${f}`).join('\n'));
    process.exitCode = 1;
  } else {
    console.log('\nM5 界面自检全部通过');
  }
} finally {
  chrome.kill();
}
