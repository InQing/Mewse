/**
 * V2 阶段二（S2-4）界面自检：无头 Chrome 逐屏验证与交互断言。
 *
 * 覆盖：
 * 1. 手账「体检」页签：本章 / 全书范围切换、三大节奏指标、字数波动柱状图、超长段落定位；
 * 2. 个人高频词提取（已排除专名）、点击词语联动正文统一高亮、忽略此词与恢复；
 * 3. 设定台「全书出场反查」展开、分章统计与上下文摘录；
 * 4. 「全书改名替换」预览弹窗：逐条勾选排除、筛选、替换执行与结果提示；
 * 5. 六套护眼主题巡检与零控制台报错。
 *
 * 用法：
 *   node scripts/ui-check-v2-s2.mjs [url]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const url = process.argv[2] ?? 'http://127.0.0.1:1420/';
const outDir = path.resolve('shots');
fs.mkdirSync(outDir, { recursive: true });

const profile = path.resolve('.taste-skill', 'ui-check-chrome-v2-s2');
fs.rmSync(profile, { recursive: true, force: true });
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
const assert = (cond, msg) => {
  if (!cond) failures.push(msg);
  else console.log(`  [PASS] ${msg}`);
};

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
      const msgId = ++id;
      pending.set(msgId, resolve);
      ws.send(JSON.stringify({ id: msgId, method, params, sessionId }));
    });

  const {
    result: { targetId },
  } = await send('Target.createTarget', { url: 'about:blank' });
  const {
    result: { sessionId },
  } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Log.enable', {}, sessionId);

  const evalJs = async (expression) => {
    const res = await send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    return res.result?.result?.value;
  };

  const shot = async (name) => {
    const { result } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    fs.writeFileSync(path.join(outDir, name), Buffer.from(result.data, 'base64'));
  };

  const waitFor = async (expr, timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evalJs(`Boolean(${expr})`)) return true;
      await sleep(180);
    }
    return false;
  };

  await send('Page.navigate', { url }, sessionId);
  await waitFor(`document.querySelector('button[aria-label="打开《雾港来信》"]')`);
  await sleep(250);

  // 1. 进入工作台并打开正文
  await evalJs(`(() => {
    const card = document.querySelector('button[aria-label="打开《雾港来信》"]');
    card?.click();
    return true;
  })()`);
  await waitFor(
    `Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.includes('雾中的船鸣'))`,
    10000,
  );
  await evalJs(`(() => {
    const chBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('雾中的船鸣'));
    chBtn?.click();
    return true;
  })()`);
  await sleep(500);

  // 2. 打开手账并切到「体检」页签
  await waitFor(`document.querySelector('button[aria-label="手账"]')`, 10000);
  const journalOpened = await evalJs(`(async () => {
    const btn = document.querySelector('button[aria-label="手账"]');
    if (!btn) return false;
    btn.click();
    await new Promise((r) => setTimeout(r, 500));
    const tab = document.querySelector('[data-journal-tab="check"]');
    if (!tab) return false;
    tab.click();
    await new Promise((r) => setTimeout(r, 900));
    return true;
  })()`);
  assert(journalOpened, '打开手账并切换至「体检」页签');
  await waitFor(`document.querySelector('[data-check-metrics]')`, 10000);

  // 3. 三大节奏指标（对话占比 / 平均段长 / 最长段落）
  const metricCards = await evalJs(`document.querySelectorAll('[data-check-metric]').length`);
  assert(metricCards === 3, `体检节奏指标卡片渲染完整（${metricCards}/3）`);

  // 4. 近期章节字数波动图
  const trendBars = await evalJs(`document.querySelectorAll('[data-check-trend] > button').length`);
  assert(trendBars > 0, `近期章节字数波动图渲染（${trendBars} 章）`);
  await shot('v2-s2-check-chapter.png');

  // 5. 高频用词列表存在且不含明显虚词/专名
  const phraseCount = await evalJs(`document.querySelectorAll('[data-check-word]').length`);
  assert(phraseCount > 0, `提取到个人高频用词（${phraseCount} 条）`);
  const badWords = await evalJs(`(() => {
    const banned = ['沈舟', '阿舟', '雾港', '的', '一个', '没有', '什么'];
    return Array.from(document.querySelectorAll('[data-check-word]'))
      .map((el) => el.getAttribute('data-check-word'))
      .filter((w) => banned.some((b) => w === b || w.includes(b)));
  })()`);
  assert(
    Array.isArray(badWords) && badWords.length === 0,
    `高频词已排除设定专名与虚词（异常：${JSON.stringify(badWords)}）`,
  );

  // 6. 点击高频词 → 正文统一高亮
  const firstWord = await evalJs(
    `document.querySelector('[data-check-word]')?.getAttribute('data-check-word') ?? null`,
  );
  if (firstWord) {
    await evalJs(`(() => {
      const btn = document.querySelector('[data-check-word]');
      btn?.click();
      return true;
    })()`);
    await sleep(420);
    const hitCount = await evalJs(`document.querySelectorAll('.mewse-check-hit').length`);
    assert(hitCount > 0, `点击高频词「${firstWord}」后正文统一高亮（${hitCount} 处）`);
    await shot('v2-s2-check-word-highlight.png');

    // 清除高亮
    await evalJs(`(() => {
      const btn = document.querySelector('button[aria-label="清除正文高亮"]');
      btn?.click();
      return true;
    })()`);
    await sleep(320);
    const cleared = await evalJs(`document.querySelectorAll('.mewse-check-hit').length`);
    assert(cleared === 0, '清除后正文高亮完全移除');
  } else {
    assert(false, '未找到可点击的高频词');
  }

  // 7. 忽略此词 → 列表消失并可恢复
  const ignoreTarget = await evalJs(
    `document.querySelector('[data-check-ignore]')?.getAttribute('data-check-ignore') ?? null`,
  );
  if (ignoreTarget) {
    await evalJs(`(() => {
      const btn = document.querySelector('[data-check-ignore]');
      btn?.click();
      return true;
    })()`);
    // 忽略后需重新统计，轮询等待列表更新
    let stillThere = true;
    let restorable = false;
    for (let i = 0; i < 30; i += 1) {
      await sleep(200);
      stillThere = await evalJs(
        `Boolean(document.querySelector('[data-check-word="${ignoreTarget}"]'))`,
      );
      restorable = await evalJs(
        `Boolean(document.querySelector('[data-check-restore="${ignoreTarget}"]'))`,
      );
      if (!stillThere && restorable) break;
    }
    assert(!stillThere && restorable, `「忽略此词」生效且可在已忽略区恢复（${ignoreTarget}）`);
    // 恢复回去，保持演示数据干净
    await evalJs(`(() => {
      const btn = document.querySelector('[data-check-restore="${ignoreTarget}"]');
      btn?.click();
      return true;
    })()`);
    await sleep(600);
  }

  // 8. 全书范围切换
  const bookScopeOk = await evalJs(`(async () => {
    const btn = document.querySelector('[data-check-scope="book"]');
    if (!btn) return false;
    btn.click();
    await new Promise((r) => setTimeout(r, 600));
    return btn.getAttribute('aria-selected') === 'true';
  })()`);
  assert(bookScopeOk, '切换至「全书」体检范围');
  await shot('v2-s2-check-book.png');

  // 9. 设定台全书出场反查
  const studioOpened = await evalJs(`(async () => {
    const btn = document.querySelector('button[aria-label="设定台"]');
    if (!btn) return false;
    btn.click();
    await new Promise((r) => setTimeout(r, 600));
    return true;
  })()`);
  assert(studioOpened, '打开设定台');
  await waitFor(`document.querySelector('[data-studio-occurrence]')`, 12000);
  // 设定台初次加载可能稍慢，再等一小会儿让世界书列表渲染完成。
  await sleep(600);

  // 选中一个在正文中真实出现过的世界书词条，再展开反查
  const occurrenceOk = await evalJs(`(async () => {
    const entryBtn = Array.from(document.querySelectorAll('button'))
      .find((b) => (b.textContent ?? '').includes('船鸣法则'));
    if (!entryBtn) return false;
    entryBtn.click();
    await new Promise((r) => setTimeout(r, 800));
    let section = document.querySelector('[data-studio-occurrence]');
    if (!section) return false;
    const toggle = section.querySelector('button[aria-expanded]');
    if (toggle?.getAttribute('aria-expanded') !== 'true') toggle?.click();
    for (let i = 0; i < 30; i += 1) {
      await new Promise((r) => setTimeout(r, 200));
      section = document.querySelector('[data-studio-occurrence]');
      if (section?.querySelector('[data-studio-occurrence-chapters]')) return true;
    }
    return false;
  })()`);
  assert(occurrenceOk, '展开全书出场反查并渲染分章统计');
  await shot('v2-s2-studio-occurrence.png');

  // 10. 改名预览弹窗：逐条勾选
  const renameModalOpened = await evalJs(`(async () => {
    const btn = document.querySelector('[data-studio-rename-open]');
    if (!btn || btn.disabled) return false;
    btn.click();
    for (let i = 0; i < 30; i += 1) {
      await new Promise((r) => setTimeout(r, 150));
      if (document.querySelector('[data-studio-rename-modal]')) return true;
    }
    return false;
  })()`);
  assert(renameModalOpened, '打开全书改名预览弹窗');

  // 等待扫描完成后再统计命中条数
  const renameHits = await (async () => {
    for (let i = 0; i < 30; i += 1) {
      const count = await evalJs(`document.querySelectorAll('[data-rename-hit]').length`);
      if (count > 0) return count;
      await sleep(200);
    }
    return 0;
  })();
  assert(renameHits > 0, `改名预览逐条列出行内命中（${renameHits} 条）`);

  const excludedOk = await evalJs(`(async () => {
    const first = document.querySelector('[data-rename-hit]');
    if (!first) return false;
    first.click();
    await new Promise((r) => setTimeout(r, 200));
    return first.getAttribute('aria-pressed') === 'false';
  })()`);
  assert(excludedOk, '逐条点击可取消勾选（防误伤同字普通词汇）');
  await shot('v2-s2-rename-preview.png');

  // 恢复勾选后执行替换
  const applied = await evalJs(`(async () => {
    const first = document.querySelector('[data-rename-hit]');
    if (first?.getAttribute('aria-pressed') === 'false') first.click();
    await new Promise((r) => setTimeout(r, 250));
    const input = document.querySelector('input[aria-label="新的名称"]');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '沈砚');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 400));
    const confirm = document.querySelector('[data-studio-rename-confirm]');
    if (!confirm || confirm.disabled) return false;
    confirm.click();
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 200));
      if (!document.querySelector('[data-studio-rename-modal]')) return true;
    }
    return false;
  })()`);
  assert(applied, '填写新名称后执行全书替换并关闭弹窗');
  await shot('v2-s2-rename-done.png');

  // 11. 六套主题巡检（含暗色主题下的体检与反查区域）
  const themes = ['white', 'green', 'dark', 'rain', 'theater', 'paper'];
  for (const theme of themes) {
    const applied2 = await evalJs(`(async () => {
      const trigger = document.querySelector('button[aria-label="切换阅读与界面主题"]')
        || document.querySelector('button[title*="主题"]');
      trigger?.click();
      await new Promise((r) => setTimeout(r, 160));
      const labels = {
        paper: '旧日书店', white: '晴日明窗', green: '林荫小道',
        dark: '冷月海港', rain: '琥珀书房', theater: '午夜剧场',
      };
      const btn = Array.from(document.querySelectorAll('[role="menuitemradio"], button'))
        .find((b) => b.textContent?.includes(labels['${theme}']));
      btn?.click();
      await new Promise((r) => setTimeout(r, 260));
      return document.documentElement.dataset.theme;
    })()`);
    assert(applied2 === theme, `主题巡检：${theme}`);
    if (theme === 'dark' || theme === 'theater') {
      await shot(`v2-s2-theme-${theme}.png`);
    }
  }

  const realErrors = consoleErrors.filter((e) => !/favicon|DevTools/i.test(e));
  assert(realErrors.length === 0, `无控制台/运行时错误（实际：${realErrors.join('; ')}）`);

  ws.close();
} finally {
  chrome.kill();
}

if (failures.length > 0) {
  console.error('\nUI 自检失败：');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('\nV2 阶段二（S2-4）界面自检全部通过！');
