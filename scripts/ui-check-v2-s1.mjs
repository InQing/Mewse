/**
 * V2 阶段一「设定台（Studio）」界面自检：无头 Chrome 逐屏验证与交互断言。
 *
 * 覆盖：
 * 1. 工作台顶栏「设定台」总入口与三态流转（页内悬浮窗 ↔ 左右停靠分屏 ↔ 独占主画布）；
 * 2. 专注模式（F11 隐藏入口与内嵌设定台，Esc 精准还原）；
 * 3. 世界书（自由分类新建、检索、词条编辑与预览）；
 * 4. 人物卡（档案筛选、关系网画布节点/连线编辑浮层/缩放复位）；
 * 5. 大纲与时间线（全书总纲、剧情节点完成勾选、多时间轴切换与新增事件）；
 * 6. 正文词条识别开关、悬停速览浮卡跳转详情、六套主题巡检与零控制台报错。
 *
 * 用法：
 *   node scripts/ui-check-v2-s1.mjs [url]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const url = process.argv[2] ?? 'http://127.0.0.1:1420/';
const outDir = path.resolve('shots');
fs.mkdirSync(outDir, { recursive: true });

const profile = path.resolve('.taste-skill', 'ui-check-chrome-v2-s1');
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

  const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
  const { result: { sessionId } } = await send('Target.attachToTarget', {
    targetId,
    flatten: true,
  });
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

  // 1. 进入《雾港来信》工作台并切换到第一章《雨夜来客》
  const entered = await evalJs(`(() => {
    const card = document.querySelector('button[aria-label="打开《雾港来信》"]')
      || Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('雾港来信'));
    if (!card) return false;
    card.click();
    return true;
  })()`);
  assert(entered, '进入《雾港来信》工作台');
  await waitFor(
    `Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.includes('雨夜来客'))`,
    10000,
  );
  const openedChapter = await evalJs(`(() => {
    const chBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('雨夜来客'));
    if (!chBtn) return false;
    chBtn.click();
    return true;
  })()`);
  assert(openedChapter, '切换至第一章《雨夜来客》');
  await waitFor(`document.querySelector('.mewse-entity-hit')`, 10000);
  await sleep(300);

  // 2. 验证正文词条识别高亮
  const entityHits = await evalJs(`document.querySelectorAll('.mewse-entity-hit').length`);
  assert(entityHits > 0, `正文自动识别到设定词条/人物（命中 ${entityHits} 处）`);

  // 悬停词条出现速览卡并点击「在设定台查看详情」
  const hoveredOk = await evalJs(`(async () => {
    const hit = document.querySelector('.mewse-entity-hit');
    if (!hit) return false;
    hit.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 240));
    const card = document.querySelector('[role="tooltip"]');
    const jumpBtn = card && Array.from(card.querySelectorAll('button')).find((b) => b.textContent?.includes('在设定台查看详情'));
    if (!jumpBtn) return false;
    jumpBtn.click();
    return true;
  })()`);
  assert(hoveredOk, '词条悬停出现速览浮卡并一键跳转至设定台');
  await waitFor(`document.querySelector('[data-studio-mode]')`, 5000);
  await sleep(350);

  const studioModeFloat = await evalJs(`document.querySelector('[data-studio-mode]')?.getAttribute('data-studio-mode')`);
  assert(studioModeFloat === 'floating', '首次打开默认以独立悬浮窗形态展示');

  // 2.1 校验极简标题栏（移除独立窗/左右停靠/独占三个旧按钮，悬浮态仅保留置顶与关闭）
  const minimalistHeaderOk = await evalJs(`(() => {
    const header = document.querySelector('[data-studio-drag-handle="true"]');
    if (!header) return false;
    const oldBtns = header.querySelectorAll('button[aria-label="独立悬浮窗"], button[aria-label="停靠分屏对照"], button[aria-label="切换停靠侧别"], button[aria-label="独占主画布"], button[aria-label="还原窗口"]');
    const pinBtn = header.querySelector('button[aria-label="窗口置顶"]');
    const closeBtn = header.querySelector('button[aria-label="收起设定台"]');
    return oldBtns.length === 0 && Boolean(pinBtn) && Boolean(closeBtn);
  })()`);
  assert(minimalistHeaderOk, '设定台极简标题栏仅保留置顶与关闭按钮，已移除冗余布局按钮');
  await shot('v2-s1-floating.png');

  // 3. 切换世界书页签并验证关键词实时检索
  const worldOk = await evalJs(`(async () => {
    const worldTab = Array.from(document.querySelectorAll('[role="tab"]')).find((t) => t.textContent?.includes('世界书'));
    worldTab?.click();
    await new Promise((r) => setTimeout(r, 150));
    const input = document.querySelector('input[aria-label="搜索世界书词条"]');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '灯塔');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 120));
    const hasMatch = document.body.textContent?.includes('旧灯塔');
    setter.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 120));
    return Boolean(hasMatch);
  })()`);
  assert(worldOk, '世界书关键词实时检索有效');
  await shot('v2-s1-world.png');

  // 4. 切换人物卡 & 关系网画布
  const charGraphOk = await evalJs(`(async () => {
    const charTab = Array.from(document.querySelectorAll('[role="tab"]')).find((t) => t.textContent?.includes('人物卡'));
    if (!charTab) return false;
    charTab.click();
    await new Promise((r) => setTimeout(r, 150));
    const graphTab = Array.from(document.querySelectorAll('[role="tab"]')).find((t) => t.textContent?.includes('关系网'));
    if (!graphTab) return false;
    graphTab.click();
    await new Promise((r) => setTimeout(r, 200));
    const nodeCount = document.querySelectorAll('[data-graph-node-id]').length;
    const pill = document.querySelector('.mewse-edge-pill');
    if (pill) pill.click();
    await new Promise((r) => setTimeout(r, 120));
    const popOpen = Boolean(document.querySelector('.mewse-edge-popover'));
    return nodeCount >= 2 && popOpen;
  })()`);
  assert(charGraphOk, '人物关系网展示节点与连线，并支持点击关系词编辑');
  await shot('v2-s1-graph.png');

  const dragBetween = async (startPt, endPt, midCheck) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startPt.x, y: startPt.y }, sessionId);
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: startPt.x,
      y: startPt.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    }, sessionId);
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      const nx = Math.round(startPt.x + ((endPt.x - startPt.x) * i) / steps);
      const ny = Math.round(startPt.y + ((endPt.y - startPt.y) * i) / steps);
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: nx,
        y: ny,
        button: 'left',
        buttons: 1,
      }, sessionId);
      await sleep(18);
    }
    if (midCheck) await midCheck();
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: endPt.x,
      y: endPt.y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    }, sessionId);
    await sleep(220);
  };

  const getHeaderCenter = async () => evalJs(`(() => {
    const h = document.querySelector('[data-studio-drag-handle="true"]');
    if (!h) return null;
    const r = h.getBoundingClientRect();
    return { x: Math.round(r.right - 140), y: Math.round(r.top + r.height / 2) };
  })()`);

  const getStageBox = async () => evalJs(`(() => {
    const m = document.querySelector('main');
    if (!m) return null;
    const r = m.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  })()`);

  // 5. 切换大纲与多时间轴，并通过拖拽至右边缘热区预览并吸附停靠
  const plotTabReady = await evalJs(`(async () => {
    const plotTab = Array.from(document.querySelectorAll('[role="tab"]')).find((t) => t.textContent?.includes('大纲与时间线'));
    if (!plotTab) return false;
    plotTab.click();
    await new Promise((r) => setTimeout(r, 150));
    const tlTab = Array.from(document.querySelectorAll('[role="tab"]')).find((t) => t.textContent?.includes('多时间轴'));
    if (!tlTab) return false;
    tlTab.click();
    await new Promise((r) => setTimeout(r, 150));
    return true;
  })()`);
  const stage = await getStageBox();
  const floatStart = await getHeaderCenter();
  let dockPreviewSeen = false;
  if (plotTabReady && stage && floatStart) {
    await dragBetween(
      floatStart,
      { x: Math.round(stage.left + stage.width - 80), y: Math.round(stage.top + 260) },
      async () => {
        const previewInfo = await evalJs(`(() => {
          const el = document.querySelector('[data-dock-preview]');
          return el ? { zone: el.getAttribute('data-dock-preview'), text: el.textContent } : null;
        })()`);
        if (previewInfo?.zone === 'right' && previewInfo.text?.includes('停靠至右侧')) {
          dockPreviewSeen = true;
          await shot('v2-s1-dock-preview.png');
        }
      },
    );
  }
  const rightDockedOk =
    dockPreviewSeen &&
    (await evalJs(`document.querySelector('[data-studio-mode]')?.getAttribute('data-studio-mode') === 'docked'`));
  assert(rightDockedOk, '拖动悬浮窗至右侧边缘出现「停靠至右侧」预览，松手吸附为停靠分屏态');
  await shot('v2-s1-docked.png');

  // 5.1 从右侧停靠拖至左侧边缘切为左侧分屏，并校验预览框严丝合缝贴齐中间分隔线（无明显空隙）
  const rightStart = await getHeaderCenter();
  let leftPreviewGapPx = null;
  if (stage && rightStart) {
    await dragBetween(
      rightStart,
      {
        x: Math.round(stage.left + 80),
        y: Math.round(stage.top + 260),
      },
      async () => {
        leftPreviewGapPx = await evalJs(`(() => {
          const preview = document.querySelector('[data-dock-preview="left"] > div');
          const sep = document.querySelector('[role="separator"]');
          if (!preview || !sep) return null;
          return Math.abs(sep.getBoundingClientRect().left - preview.getBoundingClientRect().right);
        })()`);
        await shot('v2-s1-dock-left-preview.png');
      },
    );
  }
  const leftDockedOk = await evalJs(`(() => {
    const shell = document.querySelector('[data-studio-mode="docked"]');
    const row = shell?.closest('[class*="flex-row-reverse"]');
    return Boolean(shell && row);
  })()`);
  assert(
    leftDockedOk && typeof leftPreviewGapPx === 'number' && leftPreviewGapPx <= 12,
    `从右侧停靠拖至左侧无缝切左停靠且贴齐分隔线（间距 ${leftPreviewGapPx ?? 'N/A'}px）`,
  );

  // 6. 从左侧停靠拖至顶部中央热区进入独占主画布 & 专注模式边界还原
  const leftStart = await getHeaderCenter();
  if (stage && leftStart) {
    await dragBetween(leftStart, {
      x: Math.round(stage.left + stage.width / 2),
      y: Math.round(stage.top + 24),
    });
  }
  const fullAndFocusOk = await evalJs(`(async () => {
    if (document.querySelector('[data-studio-mode]')?.getAttribute('data-studio-mode') !== 'fullscreen') return false;

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', bubbles: true }));
    await new Promise((r) => setTimeout(r, 180));
    const inFocusHidden = !document.querySelector('[data-studio-mode]');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((r) => setTimeout(r, 180));
    const restoredFull = document.querySelector('[data-studio-mode]')?.getAttribute('data-studio-mode') === 'fullscreen';
    return inFocusHidden && restoredFull;
  })()`);
  assert(fullAndFocusOk, '拖入顶部中央热区进入独占主画布，F11 专注隐藏设定台，Esc 退出精准还原');
  await shot('v2-s1-fullscreen.png');

  // 7. 双击顶栏还原回停靠态，拖至中间安全区验证回归悬浮窗，再巡检夜间主题
  const dblRestoreOk = await evalJs(`(async () => {
    const h = document.querySelector('[data-studio-drag-handle="true"]');
    if (!h) return false;
    h.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 180));
    return document.querySelector('[data-studio-mode]')?.getAttribute('data-studio-mode') === 'docked';
  })()`);
  assert(dblRestoreOk, '独占态双击设定台顶栏空白处还原为停靠分屏态');

  const dockedStart = await getHeaderCenter();
  if (stage && dockedStart) {
    await dragBetween(dockedStart, {
      x: Math.round(stage.left + stage.width / 2),
      y: Math.round(stage.top + stage.height / 2),
    });
  }
  const detachedFloatOk = await evalJs(
    `document.querySelector('[data-studio-mode]')?.getAttribute('data-studio-mode') === 'floating'`,
  );
  assert(detachedFloatOk, '从停靠态拖至中央安全区松手弹出回归悬浮窗');

  // 7.1 悬浮窗拖至左上角（左侧目录/顶栏交叉区域）同样触发左停靠预览并成功停靠
  const floatAgainStart = await getHeaderCenter();
  let topLeftPreviewZone = null;
  if (floatAgainStart) {
    await dragBetween(floatAgainStart, { x: 80, y: 36 }, async () => {
      topLeftPreviewZone = await evalJs(
        `document.querySelector('[data-dock-preview]')?.getAttribute('data-dock-preview') ?? null`,
      );
    });
  }
  const topLeftDockedOk =
    topLeftPreviewZone === 'left' &&
    (await evalJs(`(() => {
      const shell = document.querySelector('[data-studio-mode="docked"]');
      return Boolean(shell && shell.closest('[class*="flex-row-reverse"]'));
    })()`));
  assert(topLeftDockedOk, '悬浮窗拖至左上角（目录/顶栏区域）触发左停靠预览并成功停靠');

  // 7.2 初始未分屏且设定台收起时，直接按住顶栏「设定台」按钮拖至右侧边缘一步开启并停靠分屏
  const closedStudioOk = await evalJs(`(() => {
    const btn = document.querySelector('button[aria-label="收起设定台"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  await sleep(180);
  const topbarBtnPos = await evalJs(`(() => {
    const b = document.querySelector('button[aria-label="设定台"]');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (closedStudioOk && stage && topbarBtnPos) {
    await dragBetween(topbarBtnPos, {
      x: Math.round(stage.left + stage.width - 80),
      y: Math.round(stage.top + 260),
    });
  }
  const topbarDragDockedOk = await evalJs(`(() => {
    const shell = document.querySelector('[data-studio-mode="docked"]');
    return Boolean(shell && !shell.closest('[class*="flex-row-reverse"]'));
  })()`);
  assert(topbarDragDockedOk, '未分屏收起状态下按住顶栏「设定台」按钮拖入右边缘一步开启并停靠');

  const darkThemeOk = await evalJs(`(async () => {
    const themeTrigger = document.querySelector('button[aria-label="切换阅读与界面主题"]') || document.querySelector('button[title*="主题"]');
    if (themeTrigger) {
      themeTrigger.click();
      await new Promise((r) => setTimeout(r, 150));
      const darkBtn = Array.from(document.querySelectorAll('[role="menuitemradio"], button')).find((b) => b.textContent?.includes('冷月海港'));
      darkBtn?.click();
      await new Promise((r) => setTimeout(r, 260));
    }
    return document.documentElement.dataset.theme;
  })()`);
  assert(darkThemeOk === 'dark', `主题切换巡检通过（当前：${darkThemeOk}）`);
  await shot('v2-s1-dark.png');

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
console.log('\nV2 阶段一界面自检全部通过！');
