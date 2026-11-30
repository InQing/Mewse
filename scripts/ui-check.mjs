/**
 * Mewse 界面自检：用无头 Chrome 打开开发服务器，逐屏截图并断言关键交互。
 *
 * 用法：
 *   pnpm dev            # 另开一个终端
 *   node scripts/ui-check.mjs [url]
 *
 * 截图输出：`shots/`（已被 .gitignore 忽略的临时目录，可按需保留）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const url = process.argv[2] ?? 'http://127.0.0.1:1420/';
const outDir = path.resolve('shots');
fs.mkdirSync(outDir, { recursive: true });

const profile = path.resolve('.taste-skill', 'ui-check-chrome');
fs.mkdirSync(profile, { recursive: true });
const portFile = path.join(profile, 'DevToolsActivePort');
try {
  fs.rmSync(portFile);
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

  const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
  const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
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
  const view = async (width, height) => {
    await call('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(220);
  };
  const click = async (selector) =>
    evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('缺少元素 ${selector}'); el.click(); return true; })()`);

  /**
   * 用真实鼠标事件点击（Radix 的菜单/下拉依赖 pointerdown，`el.click()` 不触发）。
   * `elementExpr` 是一段返回目标元素的 JS 表达式。
   */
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

  await call('Page.enable');
  await call('Runtime.enable');
  await call('Log.enable');
  await view(1440, 900);

  /* ---------------------------- 首次启动引导页 ---------------------------- */
  await call('Page.navigate', { url });
  await sleep(1000);
  await evaluate(`sessionStorage.setItem('mewse:preview-first-launch', '1')`);
  await call('Page.reload');
  for (let i = 0; i < 40; i++) {
    if (await evaluate(`!!document.querySelector('h1')`)) break;
    await sleep(200);
  }
  await screenshot('m1-onboarding');
  check(
    '首次启动进入引导页',
    await evaluate(`document.body.textContent.includes('安放你的故事')`),
    true,
  );
  check(
    '引导页不出现未实现的占位按钮',
    await evaluate(
      `![...document.querySelectorAll('button')].some(b => /导入作品|码字日历|工作台/.test(b.textContent))`,
    ),
    true,
  );
  check(
    '引导页提供本地建库与云端导入双入口',
    await evaluate(`(() => {
      const inMain = [...document.querySelectorAll('main button, main input')];
      return inMain.length;
    })()`),
    2,
  );
  check(
    '引导页无解释性小字',
    await evaluate(`(() => {
      const paragraphs = [...document.querySelectorAll('main p')];
      return paragraphs.length;
    })()`),
    0,
  );
  await view(390, 844);
  await screenshot('m1-onboarding-mobile');
  await view(1440, 900);
  await evaluate(`sessionStorage.removeItem('mewse:preview-first-launch')`);

  /* ---------------------------- 书架页 ---------------------------- */
  await call('Page.reload');
  await sleep(1400);
  await screenshot('m1-library');
  check('书架渲染作品卡片', await evaluate(`document.querySelectorAll('article').length`), 3);
  check(
    '默认暖纸主题',
    await evaluate(`document.documentElement.dataset.theme`),
    'paper',
  );
  check(
    '标题区文案',
    await evaluate(`document.querySelector('h1')?.textContent?.trim()`),
    '故事，从这里继续。',
  );

  /* ---------------------------- 新建作品弹窗 ---------------------------- */
  await evaluate(
    `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '新建作品').click()`,
  );
  await sleep(400);
  await screenshot('m1-create-book');
  check(
    '新建作品弹窗已打开',
    await evaluate(`!!document.querySelector('#book-title')`),
    true,
  );
  // 非法字符预览提示
  await evaluate(`(() => {
    const input = document.querySelector('#book-title');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '雾港/来信：第一卷');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(250);
  check(
    '新建弹窗内无解释性小字',
    await evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      return dialog ? [...dialog.querySelectorAll('p')].length : -1;
    })()`),
    0,
  );
  check(
    '新建弹窗展示六套封面预设',
    await evaluate(
      `document.querySelectorAll('[role="dialog"] [role="radiogroup"][aria-label="封面样式"] [role="radio"]').length`,
    ),
    6,
  );

  // 关闭弹窗
  await evaluate(
    `document.querySelector('[aria-label="关闭"]')?.click() ?? document.querySelector('[data-state="open"] button[type="button"]')?.click()`,
  );
  await sleep(300);

  /* ---------------------------- 作品信息弹窗 ---------------------------- */
  await realClick(`document.querySelector('button[aria-label="《雾港来信》作品操作"]')`);
  await sleep(350);
  await realClick(
    `[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.includes('作品信息'))`,
  );
  await sleep(450);
  await screenshot('m1-edit-book');
  check(
    '作品信息弹窗已打开',
    await evaluate(`!!document.querySelector('#edit-book-title')`),
    true,
  );
  check(
    '标题字段无「对应本地文件夹」小字',
    await evaluate(
      `document.querySelector('[role="dialog"]')?.textContent.includes('对应本地文件夹') ?? null`,
    ),
    false,
  );
  check(
    '作品信息弹窗内无解释性小字',
    await evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      return dialog ? [...dialog.querySelectorAll('p')].length : -1;
    })()`),
    0,
  );
  await evaluate(`document.querySelector('[aria-label="关闭"]')?.click()`);
  await sleep(300);

  /* ---------------------------- 主题切换 ---------------------------- */
  await click('button[aria-label="切换阅读与界面主题"]');
  await sleep(300);
  await screenshot('m1-theme-panel');
  const themeButtons = await evaluate(
    `[...document.querySelectorAll('[role="menuitemradio"]')].map(b => b.textContent.trim())`,
  );
  check('六套主题可选', themeButtons, ['旧日书店', '晴日明窗', '林荫小道', '冷月海港', '琥珀书房', '午夜剧场']);

  for (const [id, label] of [
    ['white', '晴日明窗'],
    ['green', '林荫小道'],
    ['dark', '冷月海港'],
    ['rain', '琥珀书房'],
    ['theater', '午夜剧场'],
  ]) {
    await evaluate(
      `[...document.querySelectorAll('[role="menuitemradio"]')].find(b => b.dataset.themeOption === '${id}')?.click()`,
    );
    await sleep(400);
    check(`切换到${label}主题`, await evaluate(`document.documentElement.dataset.theme`), id);
    await screenshot(`m1-library-${id}`);
    await click('button[aria-label="切换阅读与界面主题"]');
    await sleep(250);
  }

  // 回到默认旧日书店
  await evaluate(
    `[...document.querySelectorAll('[role="menuitemradio"]')].find(b => b.dataset.themeOption === 'paper')?.click()`,
  );
  await sleep(350);

  /* ---------------------------- 响应式 ---------------------------- */
  await view(1024, 820);
  await screenshot('m1-library-1024');
  await view(390, 844);
  await screenshot('m1-library-mobile');
  check(
    '移动端单列布局',
    await evaluate(`getComputedStyle(document.querySelector('.grid')).gridTemplateColumns.split(' ').length`),
    1,
  );
  await view(1440, 900);

  /* ---------------------------- 控制台错误 ---------------------------- */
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
    console.log('\n全部检查通过');
  }

  ws.close();
} finally {
  chrome.kill();
}
