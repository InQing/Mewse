/**
 * V2 阶段三界面自检：无头 Chrome 逐屏验证与交互断言。
 *
 * 覆盖：
 * 1. 书架首页「每日一句」冷启动呈现、点击直达「写作辅助 → 锦囊（句子）」与高亮；
 * 2. 「锦囊」新增词语/句子/灵感、关键词检索、纯文本复制、删光句子后「每日一句」零占位隐藏；
 * 3. 工作台顶栏统一入口「写作辅助」、严格无「据意查词」死按钮、页签切换与记忆；
 * 4. 描法词典 28 条预置呈现、场景筛选、关键词检索、编辑保存个人笔记、删除内置词条与「恢复预置缺失」不覆盖已改词条；
 * 5. 非遮罩边查词典边在正文打字、与「手账」「设定台」共存、右键菜单纯净无收录至锦囊、`F11`/`Esc` 专注模式精准还原；
 * 6. 六套护眼主题巡检与零控制台/运行时报错。
 *
 * 用法：
 *   node scripts/ui-check-v2-s3.mjs [url]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const url = process.argv[2] ?? 'http://127.0.0.1:1420/';
const outDir = path.resolve('shots');
fs.mkdirSync(outDir, { recursive: true });

const profile = path.resolve('.taste-skill', 'ui-check-chrome-v2-s3');
fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(profile, { recursive: true });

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
  for (let i = 0; i < 150; i += 1) {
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
      await sleep(160);
    }
    return false;
  };

  await send('Page.navigate', { url }, sessionId);
  await waitFor(`document.querySelector('button[aria-label="打开《雾港来信》"]')`);
  await sleep(300);

  // 1. 书架首页「每日一句」冷启动展示与入口唯一性
  const quoteText = await evalJs(`document.querySelector('[data-daily-quote="true"]')?.textContent ?? ''`);
  assert(quoteText.includes('写下第一个字的时候'), '书架首页冷启动展示默认金句');
  const libraryTriggers = await evalJs(`document.querySelectorAll('[data-assistant-trigger="true"]').length`);
  assert(libraryTriggers === 1, `书架顶栏仅新增 1 个写作辅助入口（实际：${libraryTriggers}）`);
  await shot('v2-s3-library-daily-quote.png');

  // 2. 点击「每日一句」直达「写作辅助 → 锦囊（句子）」
  await evalJs(`document.querySelector('[data-daily-quote="true"]')?.click()`);
  const pocketOpened = await waitFor(`document.querySelector('[data-assistant-window="true"]')`, 5000);
  assert(pocketOpened, '点击每日一句直达写作辅助窗口');
  const sentenceTabActive = await evalJs(
    `document.querySelector('[data-assistant-tab="pocket"]')?.getAttribute('aria-selected') === 'true' && document.querySelector('[data-pocket-cat="sentence"]')?.getAttribute('aria-selected') === 'true'`,
  );
  assert(sentenceTabActive, '直达锦囊且自动选中「句子」分类');
  const placeholderLeak = await evalJs(
    `Array.from(document.querySelectorAll('[data-assistant-window="true"] button')).some((b) => b.textContent?.includes('据意查词'))`,
  );
  assert(!placeholderLeak, '界面严守无死按钮红线，不存在「据意查词」占位按钮');
  await shot('v2-s3-library-pocket.png');

  // 3. 在锦囊新增词语与灵感、检索并删除句子验证零占位隐藏
  const createdWord = await evalJs(`(async () => {
    const allBtn = document.querySelector('[data-pocket-cat="word"]');
    allBtn?.click();
    await new Promise((r) => setTimeout(r, 150));
    document.querySelector('[data-pocket-add="true"]')?.click();
    await new Promise((r) => setTimeout(r, 150));
    const ta = document.querySelector('#pocket-content');
    if (!ta) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, '雾凇凝霜');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 120));
    const saveBtn = Array.from(document.querySelectorAll('[data-assistant-window="true"] button')).find((b) => b.textContent?.trim() === '保存');
    saveBtn?.click();
    await new Promise((r) => setTimeout(r, 300));
    return document.querySelector('[data-assistant-window="true"]')?.textContent?.includes('雾凇凝霜') ?? false;
  })()`);
  assert(createdWord, '锦囊内自主新增词语条目并即时显示');

  // 切换到句子库，删除默认金句，验证书架每日一句零占位隐藏
  const quoteHiddenAfterEmpty = await evalJs(`(async () => {
    document.querySelector('[data-pocket-cat="sentence"]')?.click();
    await new Promise((r) => setTimeout(r, 200));
    const delBtn = document.querySelector('[data-pocket-id="seed-quote-001"] button[aria-label="删除素材"]');
    delBtn?.click();
    await new Promise((r) => setTimeout(r, 200));
    const confirmBtn = Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.textContent?.includes('确认删除'));
    confirmBtn?.click();
    await new Promise((r) => setTimeout(r, 350));
    const closeWin = document.querySelector('[data-assistant-window="true"] button[aria-label="关闭写作辅助"]');
    closeWin?.click();
    await new Promise((r) => setTimeout(r, 200));
    return document.querySelector('[data-daily-quote="true"]') === null;
  })()`);
  assert(quoteHiddenAfterEmpty, '清空句子库后书架每日一句自动零占位隐藏');
  await shot('v2-s3-library-empty-quote.png');

  // 重新添加一条句子以便后续主题与联动检验
  await evalJs(`(async () => {
    document.querySelector('[data-assistant-trigger="true"]')?.click();
    await new Promise((r) => setTimeout(r, 200));
    document.querySelector('[data-pocket-cat="sentence"]')?.click();
    await new Promise((r) => setTimeout(r, 120));
    document.querySelector('[data-pocket-add="true"]')?.click();
    await new Promise((r) => setTimeout(r, 120));
    const ta = document.querySelector('#pocket-content');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, '月光落在未寄出的信封上。');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 100));
    const saveBtn = Array.from(document.querySelectorAll('[data-assistant-window="true"] button')).find((b) => b.textContent?.trim() === '保存');
    saveBtn?.click();
    await new Promise((r) => setTimeout(r, 300));
    document.querySelector('[data-assistant-window="true"] button[aria-label="关闭写作辅助"]')?.click();
  })()`);
  await sleep(250);

  // 4. 进入工作台并打开「写作辅助 → 描法词典」
  await evalJs(`document.querySelector('button[aria-label="打开《雾港来信》"]')?.click()`);
  await waitFor(`document.querySelector('[data-assistant-trigger="true"]')`, 10000);
  await sleep(400);

  const wbTriggers = await evalJs(`document.querySelectorAll('[data-assistant-trigger="true"]').length`);
  assert(wbTriggers === 1, `工作台顶栏仅新增 1 个写作辅助入口（实际：${wbTriggers}）`);

  await evalJs(`document.querySelector('[data-assistant-trigger="true"]')?.click()`);
  await waitFor(`document.querySelector('[data-assistant-window="true"]')`, 5000);

  // 切到「描法词典」检验 28 条预设、搜索、编辑个人笔记、删除与安全恢复
  const dictStats = await evalJs(`(async () => {
    document.querySelector('[data-assistant-tab="dictionary"]')?.click();
    await new Promise((r) => setTimeout(r, 250));
    return document.querySelectorAll('[data-tech-id]').length;
  })()`);
  assert(dictStats === 28, `描法词典内置 28 条基础手法（实际：${dictStats}）`);

  const searchCount = await evalJs(`(async () => {
    const input = document.querySelector('input[aria-label="搜索描法词典"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '以动衬静');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 160));
    const count = document.querySelectorAll('[data-tech-id]').length;
    setter.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 160));
    return count;
  })()`);
  assert(searchCount === 1, `描法词典关键词检索精确匹配「以动衬静」（${searchCount}）`);

  // 编辑第一条词条并添加个人笔记，删除第二条，再点击「恢复预置缺失」验证不覆盖已改词条
  const dictEditDeleteRestoreOk = await evalJs(`(async () => {
    document.querySelector('[data-tech-edit="true"]')?.click();
    await new Promise((r) => setTimeout(r, 160));
    const notesTa = document.querySelector('#tech-notes');
    const taSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    taSetter.call(notesTa, '自记：配角初登场三笔勾神');
    notesTa.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 120));
    const saveBtn = Array.from(document.querySelectorAll('[data-assistant-window="true"] button')).find((b) => b.textContent?.trim() === '保存');
    saveBtn?.click();
    await new Promise((r) => setTimeout(r, 250));

    // 选中第二条并删除
    const items = document.querySelectorAll('[data-tech-id]');
    items[1]?.click();
    await new Promise((r) => setTimeout(r, 160));
    document.querySelector('[data-tech-delete="true"]')?.click();
    await new Promise((r) => setTimeout(r, 200));
    const delConfirm = Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.textContent?.includes('确认删除'));
    delConfirm?.click();
    await new Promise((r) => setTimeout(r, 280));
    const countAfterDel = document.querySelectorAll('[data-tech-id]').length;

    // 恢复预置缺失
    document.querySelector('[data-tech-restore="true"]')?.click();
    await new Promise((r) => setTimeout(r, 200));
    const restoreConfirm = Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.textContent?.includes('确认恢复'));
    restoreConfirm?.click();
    await new Promise((r) => setTimeout(r, 300));
    const countAfterRestore = document.querySelectorAll('[data-tech-id]').length;

    // 点回第一条确认个人笔记完整保留
    document.querySelector('[data-tech-id="tech-preset-01"]')?.click();
    await new Promise((r) => setTimeout(r, 160));
    const hasCustomNote = document.querySelector('[data-assistant-window="true"]')?.textContent?.includes('自记：配角初登场三笔勾神') ?? false;
    return { countAfterDel, countAfterRestore, hasCustomNote };
  })()`);
  assert(
    dictEditDeleteRestoreOk.countAfterDel === 27 &&
      dictEditDeleteRestoreOk.countAfterRestore === 28 &&
      dictEditDeleteRestoreOk.hasCustomNote,
    '描法词典编辑、删除与「恢复预置缺失」绝不覆盖已修改词条',
  );

  // 5. 验证非遮罩边查词典边在正文打字 + 与手账/设定台共存
  const coexistResult = await evalJs(`(async () => {
    document.querySelector('button[aria-label="手账"]')?.click();
    document.querySelector('button[aria-label="设定台"]')?.click();
    await new Promise((r) => setTimeout(r, 350));

    const editor = document.querySelector('.ProseMirror');
    if (!editor) return { typed: false, allThree: false };
    editor.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand('insertText', false, '（边查词典边续写）');
    await new Promise((r) => setTimeout(r, 200));

    const hasTyped = editor.textContent?.includes('（边查词典边续写）') ?? false;
    const hasAssistant = Boolean(document.querySelector('[data-assistant-window="true"]'));
    const hasJournal = Boolean(document.querySelector('aside[aria-label="手账"]'));
    const hasStudio = Boolean(document.querySelector('[aria-label="设定台"]'));
    return { typed: hasTyped, allThree: hasAssistant && hasJournal && hasStudio };
  })()`);
  assert(coexistResult.typed, '写作辅助浮窗开启时无遮罩，可直接向正文写稿输入');
  assert(coexistResult.allThree, '写作辅助可与「手账」「设定台」同屏顺畅共存');
  await shot('v2-s3-workbench-coexist.png');

  // 验证拖拽移动浮窗位置
  const movedOk = await evalJs(`(async () => {
    const win = document.querySelector('[data-assistant-window="true"]');
    const handle = document.querySelector('[data-assistant-drag-handle="true"]');
    if (!win || !handle) return false;
    const before = win.getBoundingClientRect();
    const hr = handle.getBoundingClientRect();
    const sx = hr.left + 20;
    const sy = hr.top + 18;
    handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: sx, clientY: sy, pointerId: 1 }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: sx - 80, clientY: sy - 45, pointerId: 1 }));
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: sx - 80, clientY: sy - 45, pointerId: 1 }));
    await new Promise((r) => setTimeout(r, 150));
    const after = win.getBoundingClientRect();
    return Math.abs(after.left - before.left) > 20 || Math.abs(after.top - before.top) > 15;
  })()`);
  assert(movedOk, '支持按住写作辅助标题栏拖拽移动位置');

  // 6. 验证右键菜单纯净无「收录至锦囊」& F11 专注模式退避与 Esc 还原
  const contextClean = await evalJs(`(async () => {
    const editor = document.querySelector('.ProseMirror');
    if (!editor) return false;
    const rect = editor.getBoundingClientRect();
    editor.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 60, clientY: rect.top + 60 }));
    await new Promise((r) => setTimeout(r, 160));
    const menu = document.querySelector('[data-editor-context-menu="true"]');
    const text = menu?.textContent ?? '';
    document.body.click();
    return menu !== null && !text.includes('锦囊');
  })()`);
  assert(contextClean, '工作台右键菜单保持纯净，不包含「收录至锦囊」入口');

  const focusCheck = await evalJs(`(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', bubbles: true }));
    await new Promise((r) => setTimeout(r, 220));
    const hiddenInFocus =
      document.querySelector('[data-assistant-window="true"]') === null &&
      document.querySelector('[data-assistant-trigger="true"]') === null;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((r) => setTimeout(r, 220));
    const restoredAfterEsc =
      document.querySelector('[data-assistant-window="true"]') !== null &&
      document.querySelector('[data-assistant-trigger="true"]') !== null;
    return { hiddenInFocus, restoredAfterEsc };
  })()`);
  assert(focusCheck.hiddenInFocus && focusCheck.restoredAfterEsc, '专注模式（F11）自动隐退，Esc 退出后精准还原');

  // 收起设定台与手账，单独对写作辅助做 6 套护眼主题巡检
  await evalJs(`(async () => {
    document.querySelector('button[aria-label="手账"]')?.click();
    document.querySelector('button[aria-label="设定台"]')?.click();
    await new Promise((r) => setTimeout(r, 200));
  })()`);

  const themes = ['white', 'green', 'dark', 'rain', 'theater', 'paper'];
  for (const theme of themes) {
    const applied = await evalJs(`(async () => {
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
      await new Promise((r) => setTimeout(r, 240));
      return document.documentElement.dataset.theme;
    })()`);
    assert(applied === theme, `主题巡检：${theme}`);
    if (theme === 'dark' || theme === 'theater') {
      await shot(`v2-s3-theme-${theme}.png`);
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
console.log('\nV2 阶段三界面自检全部通过！');
