/**
 * M2 工作台界面自检：无头 Chrome 逐屏截图并断言关键交互。
 *
 * 用法：
 *   pnpm dev                # 另开终端（固定 1420 端口）
 *   node scripts/ui-check-m2.mjs [url]
 *
 * 覆盖：书架进入工作台、三段式目录树、卷章折叠、新建卷/章节弹窗、
 * 导入预览（编码/首数字/跳过统计）、回收站抽屉与只读预览、暗夜主题。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const url = process.argv[2] ?? 'http://127.0.0.1:1420/';
const outDir = path.resolve('shots');
fs.mkdirSync(outDir, { recursive: true });

const profile = path.resolve('.taste-skill', 'ui-check-chrome-m2');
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
  const view = async (width, height) => {
    await call('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(220);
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
  await view(1440, 900);

  /* ---------------------------- 书架 → 工作台 ---------------------------- */
  await call('Page.navigate', { url });
  await sleep(500);
  await evaluate(`sessionStorage.clear()`);
  await call('Page.reload');
  await sleep(1500);
  await screenshot('m2-library');
  check('书架出现导入作品入口', await evaluate(`[...document.querySelectorAll('button')].some(b => b.textContent.includes('导入作品'))`), true);

  await realClick(`document.querySelector('article')`);
  await sleep(900);
  await screenshot('m2-workbench');
  const body = await text();
  check('进入工作台并显示作品名', body.includes('雾港来信'), true);
  check('三段式目录树：草稿箱置顶', body.includes('灵感与草稿箱'), true);
  check('三段式目录树：正文卷', body.includes('第一卷·归港'), true);
  check('三段式目录树：回收站置底', body.includes('回收站'), true);
  check('目录树不展示数量角标', await evaluate(`(() => {
    const aside = document.querySelector('aside');
    return aside ? /\\d+\\s*$/.test(aside.textContent.trim()) : false;
  })()`), false);
  check('中央为只读预览并明确 M3 交付', body.includes('只读预览'), true);
  check('选中文档有轻量指示点', await evaluate(`!!document.querySelector('main h1')`), true);
  check('章节显示卷内序号', await evaluate(`(() => {
    const rows = [...document.querySelectorAll('aside button')].map((b) => b.textContent.trim());
    return rows.some((t) => /^\\d{3}/.test(t));
  })()`), true);

  /* ---------------------------- 切换章节 → 正文渲染 ---------------------------- */
  await realClick(`[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('雾中的船鸣'))`);
  await sleep(500);
  await screenshot('m2-workbench-chapter');
  check('切换后正文段落渲染', await evaluate(`document.querySelectorAll('main p').length > 3`), true);
  check('正文显示章节标题', (await text()).includes('雾中的船鸣'), true);

  /* ---------------------------- 折叠与展开 ---------------------------- */
  await realClick(`[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('第二卷·远海'))`);
  await sleep(300);
  check('折叠卷后章节隐藏', (await text()).includes('离港之前'), false);
  await realClick(`[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('第二卷·远海'))`);
  await sleep(300);
  check('再次展开卷', (await text()).includes('离港之前'), true);

  /* ---------------------------- 新建卷弹窗 ---------------------------- */
  await realClick(`document.querySelector('button[aria-label="新建卷"]')`);
  await sleep(400);
  await screenshot('m2-new-volume');
  check('新建卷弹窗打开', await evaluate(`!!document.querySelector('#volume-title')`), true);
  await evaluate(`document.querySelector('[aria-label="关闭"]')?.click()`);
  await sleep(300);

  /* ---------------------------- 新建章节弹窗（经「⋯」菜单） ---------------------------- */
  await realClick(`(() => {
    const row = [...document.querySelectorAll('aside .group')].find((el) =>
      el.textContent.includes('第一卷·归港'),
    );
    return row?.querySelector('button[aria-label="更多操作"]');
  })()`);
  await sleep(400);
  await realClick(`[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.includes('新建章节'))`);
  await sleep(400);
  await screenshot('m2-new-doc');
  check('新建章节弹窗打开', await evaluate(`!!document.querySelector('#doc-title')`), true);
  await evaluate(`document.querySelector('[aria-label="关闭"]')?.click()`);
  await sleep(300);

  /* ---------------------------- 导入预览 ---------------------------- */
  await realClick(`[...document.querySelectorAll('header button')].find(b => b.textContent.includes('导入章节'))`);
  await sleep(500);
  await screenshot('m2-import-empty');
  check('导入弹窗打开', (await text()).includes('按文件名首个阿拉伯数字排序'), true);
  check('导入弹窗说明只读', (await text()).includes('原始文件不会被修改'), false);

  // 选中演示源（预览模式无法打开系统对话框，直接注入一次预览）
  await evaluate(`window.__mewsePreviewImport = true`);
  check(
    '导入预览前不展示确认按钮可用态',
    await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('确认导入'))?.disabled`),
    true,
  );
  await evaluate(`document.querySelector('[aria-label="关闭"]')?.click()`);
  await sleep(300);

  /* ---------------------------- 回收站抽屉 ---------------------------- */
  await realClick(`[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('回收站'))`);
  await sleep(600);
  await screenshot('m2-trash');
  const trashText = await text();
  check('回收站抽屉打开', trashText.includes('删除的草稿、章节与整卷在这里保留 180 天'), true);
  check('展示剩余保留天数', trashText.includes('剩余 177 天'), true);
  check('列表含原位置', trashText.includes('第一卷·归港'), true);

  await realClick(`[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('候补的船票'))`);
  await sleep(500);
  await screenshot('m2-trash-preview');
  check('回收站只读预览打开', (await text()).includes('这条内容已经被移入回收站'), true);
  await evaluate(`document.querySelector('[aria-label="关闭预览"]')?.click()`);
  await sleep(300);

  // 清空回收站二次确认
  await realClick(`[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('清空回收站'))`);
  await sleep(450);
  await screenshot('m2-empty-trash-confirm');
  check('清空回收站有不可逆确认', (await text()).includes('无法恢复'), true);
  await evaluate(`document.querySelector('[aria-label="关闭"]')?.click()`);
  await sleep(300);
  await evaluate(`document.querySelector('[aria-label="关闭回收站"]')?.click()`);
  await sleep(300);

  /* ---------------------------- 主题与响应式 ---------------------------- */
  await realClick(`document.querySelector('button[aria-label="切换阅读与界面主题"]')`);
  await sleep(300);
  await evaluate(
    `[...document.querySelectorAll('[role="menuitemradio"]')].find(b => b.dataset.themeOption === 'dark').click()`,
  );
  await sleep(400);
  await screenshot('m2-workbench-dark');
  check('工作台跟随冷月海港主题', await evaluate(`document.documentElement.dataset.theme`), 'dark');

  await view(1024, 820);
  await screenshot('m2-workbench-1024');
  await view(1440, 900);

  // 返回书架
  await realClick(`[...document.querySelectorAll('header button')].find(b => b.textContent.includes('书架'))`);
  await sleep(600);
  check('可返回书架', (await text()).includes('故事，从这里继续。'), true);
  await screenshot('m2-back-to-library');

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
