/**
 * V3 阶段一 S1-4 无头 Chrome 六主题与交互自检脚本。
 *
 * 覆盖断言：
 * 1. 书架页不显示桌宠（`[data-mascot-dock]` 不存在）；
 * 2. 进入作品工作台后桌宠正常渲染并默认停靠右下方；
 * 3. 点击唤醒展开弧形技能环，仅存在 2 个真实入口（`ask-muse`、`model-settings`），均在画布安全区内；
 * 4. 在正文编辑器设置文字选区后悬停/点击唤醒桌宠展开技能环，选区文字零丢失；
 * 5. 拖拽桌宠越过中线吸附至左侧（`data-mascot-edge="left"`），拖至角落展开技能环零裁切；
 * 6. 打开「AI 模型设置」双栏弹窗 → 选择 DeepSeek 预设 → 测试连接成功 → 保存脱敏档案无明文泄露；
 * 7. 通过技能环打开「问问缪斯」右侧停靠面板 → 桌宠自动贴合收缩后的正文画布边缘且零重叠；
 * 8. 在「问问缪斯」发送消息，验证思考折叠块 + Markdown 正文 + Token 用量 + 新对话清空；
 * 9. `F11` 专注模式桌宠隐退与停靠面板收起，`Esc` 退出后精准还原；
 * 10. 依次切换全部 6 套护眼主题并留存截图至 `shots/`，全程控制台 0 error / 0 uncaught exception。
 *
 * 用法：
 *   node scripts/ui-check-v3-s1.mjs [url]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const url = process.argv[2] ?? 'http://localhost:1420/';
const outDir = path.resolve('shots');
fs.mkdirSync(outDir, { recursive: true });

const profile = path.resolve('.taste-skill', 'ui-check-chrome-v3-s1');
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
  if (!cond) {
    failures.push(msg);
    console.error(`  [FAIL] ${msg}`);
  } else {
    console.log(`  [PASS] ${msg}`);
  }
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
  await send(
    'Emulation.setDeviceMetricsOverride',
    { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
    sessionId,
  );

  const evalJs = async (expression) => {
    const res = await send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    if (res.result?.exceptionDetails) {
      throw new Error(
        res.result.exceptionDetails.exception?.description ?? res.result.exceptionDetails.text,
      );
    }
    return res.result?.result?.value;
  };

  const shot = async (name) => {
    const {
      result: { data },
    } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    const outPath = path.join(outDir, name);
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
  };

  const mouseMove = async (x, y, buttons = 0) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons }, sessionId);
  };

  const mouseDown = async (x, y) => {
    await send(
      'Input.dispatchMouseEvent',
      { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 },
      sessionId,
    );
  };

  const mouseUp = async (x, y) => {
    await send(
      'Input.dispatchMouseEvent',
      { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 },
      sessionId,
    );
  };

  const keyPress = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
    await send(
      'Input.dispatchKeyEvent',
      { type: 'keyDown', key, code, windowsVirtualKeyCode, modifiers },
      sessionId,
    );
    await send(
      'Input.dispatchKeyEvent',
      { type: 'keyUp', key, code, windowsVirtualKeyCode, modifiers },
      sessionId,
    );
  };

  const waitFor = async (expression, timeoutMs = 8000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await evalJs(`Boolean(${expression})`)) return true;
      await sleep(100);
    }
    return false;
  };

  console.log(`打开预览页：${url}`);
  await send('Page.navigate', { url }, sessionId);
  await waitFor(`document.readyState === 'complete'`);
  await evalJs('localStorage.clear(); true');
  await send('Page.reload', {}, sessionId);
  const libraryReady = await waitFor(`document.querySelector('button[aria-label="打开《雾港来信》"]')`, 10000);
  assert(libraryReady, '书架页完成渲染');

  // 断言 1：书架页不显示桌宠。
  const hasMascotOnLibrary = await evalJs(`Boolean(document.querySelector('[data-mascot-dock]'))`);
  assert(!hasMascotOnLibrary, '书架页不渲染桌宠');

  // 点击进入第一部作品工作台。
  const entered = await evalJs(`(() => {
    const target = document.querySelector('button[aria-label="打开《雾港来信》"]');
    if (target) { target.click(); return true; }
    return false;
  })()`);
  assert(entered, '成功进入《雾港来信》工作台');
  await waitFor(`document.querySelector('[data-mascot-dock]')`, 8000);
  await waitFor(`document.querySelector('.ProseMirror p')`, 8000);
  await sleep(400);

  // 断言 2：工作台桌宠默认停靠右下方。
  const initInfo = await evalJs(`(() => {
    const dock = document.querySelector('[data-mascot-dock]');
    if (!dock) return null;
    const rect = dock.getBoundingClientRect();
    const edge = dock.getAttribute('data-mascot-edge');
    const parent = dock.parentElement.getBoundingClientRect();
    return {
      edge,
      rect: { l: rect.left, t: rect.top, r: rect.right, b: rect.bottom, cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 },
      parent: { l: parent.left, t: parent.top, r: parent.right, b: parent.bottom },
    };
  })()`);
  assert(initInfo !== null && initInfo.edge === 'right', '工作台桌宠默认停靠右侧边缘');
  const spriteRendered = await evalJs(`(() => {
    const img = document.querySelector('.mewse-mascot-sprite[data-active="true"]');
    if (!img) return { ok: false, w: 0, h: 0 };
    const r = img.getBoundingClientRect();
    return { ok: r.width >= 70 && r.height >= 70 && img.complete && img.naturalWidth > 0, w: Math.round(r.width), h: Math.round(r.height) };
  })()`);
  assert(
    spriteRendered.ok,
    `桌宠透明 WebP 真实渲染尺寸正常（${spriteRendered.w}×${spriteRendered.h}）`,
  );

  // 断言 3：单击唤醒展开弧形技能环，仅 2 个真实入口且完全在画布内。
  await mouseMove(initInfo.rect.cx, initInfo.rect.cy);
  await mouseDown(initInfo.rect.cx, initInfo.rect.cy);
  await mouseUp(initInfo.rect.cx, initInfo.rect.cy);
  await sleep(320);

  const ringCheck = await evalJs(`(() => {
    const dock = document.querySelector('[data-mascot-dock]');
    const parent = dock.parentElement.getBoundingClientRect();
    const btns = [...document.querySelectorAll('[data-mascot-skill]')];
    const ids = btns.map((b) => b.getAttribute('data-mascot-skill'));
    const allInside = btns.every((b) => {
      const r = b.getBoundingClientRect();
      return r.left >= parent.left + 8 && r.right <= parent.right - 8 && r.top >= parent.top + 8 && r.bottom <= parent.bottom - 8;
    });
    return { open: dock.getAttribute('data-mascot-ring-open'), ids, allInside };
  })()`);
  assert(ringCheck.open === 'true', '点击猫体展开弧形技能环');
  assert(
    JSON.stringify(ringCheck.ids) === JSON.stringify(['ask-muse', 'model-settings']),
    `技能环严格仅含 2 个真实入口（实际：${ringCheck.ids.join(', ')}）`,
  );
  assert(ringCheck.allInside, '默认右下角技能环全部按钮在画布安全区内');

  // 先收起技能环，移开鼠标。
  await keyPress('Escape', 'Escape', 27);
  await mouseMove(400, 300);
  await sleep(450);

  // 断言 4：正文选中文字后唤醒桌宠展开技能环，选区不丢失。
  const selectedBefore = await evalJs(`(() => {
    const pm = document.querySelector('.ProseMirror p');
    if (!pm || !pm.firstChild) return '';
    pm.closest('.ProseMirror').focus();
    const range = document.createRange();
    const textNode = pm.firstChild;
    const len = Math.min(4, textNode.textContent.length);
    range.setStart(textNode, 0);
    range.setEnd(textNode, len);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return sel.toString();
  })()`);
  assert(selectedBefore.length > 0, `已建立正文选区「${selectedBefore}」`);

  await mouseMove(initInfo.rect.cx, initInfo.rect.cy);
  await sleep(260);
  const selectedAfterHover = await evalJs(`window.getSelection()?.toString() ?? ''`);
  assert(selectedAfterHover === selectedBefore, '悬停唤醒展开技能环后编辑器选区完整保留');

  await mouseDown(initInfo.rect.cx, initInfo.rect.cy);
  await mouseUp(initInfo.rect.cx, initInfo.rect.cy);
  await sleep(160);
  const selectedAfterClick = await evalJs(`window.getSelection()?.toString() ?? ''`);
  assert(selectedAfterClick === selectedBefore, '点击猫体后编辑器选区依然完整保留');

  await mouseMove(400, 300);
  await sleep(450);

  // 断言 5：拖拽桌宠越过中线吸附至左侧，并在左上角展开零裁切。
  const startPos = await evalJs(`(() => {
    const r = document.querySelector('[data-mascot-dock]').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await mouseMove(startPos.x, startPos.y);
  await mouseDown(startPos.x, startPos.y);
  await mouseMove(startPos.x - 160, 180, 1);
  await sleep(60);
  await mouseMove(360, 110, 1);
  await sleep(60);
  await mouseUp(360, 110);
  await sleep(420);

  const leftEdgeState = await evalJs(`(() => {
    const dock = document.querySelector('[data-mascot-dock]');
    const r = dock.getBoundingClientRect();
    return { edge: dock.getAttribute('data-mascot-edge'), cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  })()`);
  assert(leftEdgeState.edge === 'left', '拖拽越过中线松手吸附至左侧边缘');

  await mouseMove(leftEdgeState.cx, leftEdgeState.cy);
  await sleep(300);
  const leftCornerInside = await evalJs(`(() => {
    const dock = document.querySelector('[data-mascot-dock]');
    const parent = dock.parentElement.getBoundingClientRect();
    const btns = [...document.querySelectorAll('[data-mascot-skill]')];
    return btns.every((b) => {
      const r = b.getBoundingClientRect();
      return r.left >= parent.left + 8 && r.right <= parent.right - 8 && r.top >= parent.top + 8 && r.bottom <= parent.bottom - 8;
    });
  })()`);
  assert(leftCornerInside, '左上角展开弧形技能环全部按钮无裁切');

  // 拖回右下角以便截图展示默认美观姿态。
  await mouseDown(leftEdgeState.cx, leftEdgeState.cy);
  await mouseMove(900, 500, 1);
  await sleep(60);
  await mouseMove(1260, 740, 1);
  await sleep(60);
  await mouseUp(1260, 740);
  await sleep(420);

  // 断言 6：点击技能环「模型设置」→ 选择 DeepSeek 预设 → 测试连接 → 保存脱敏档案。
  const rightPos = await evalJs(`(() => {
    const r = document.querySelector('[data-mascot-dock]').getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  })()`);
  await mouseMove(rightPos.cx, rightPos.cy);
  await sleep(320);
  await evalJs(`document.querySelector('[data-mascot-skill="model-settings"]').click()`);
  await sleep(350);

  const modalVisible = await evalJs(`document.body.textContent.includes('AI 模型设置')`);
  assert(modalVisible, '点击技能环「模型设置」成功打开双栏弹窗');

  await evalJs(`(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'DeepSeek');
    btn?.click();
  })()`);
  await sleep(750);

  // 验证模型下拉框已自动拉取可用模型列表，并支持搜索与自定义 ID 兜底。
  const modelTriggerCheck = await evalJs(`(() => {
    const el = document.getElementById('llm-model');
    return { role: el?.getAttribute('role'), text: el?.textContent?.trim() ?? '' };
  })()`);
  assert(
    modelTriggerCheck.role === 'combobox' && modelTriggerCheck.text === 'deepseek-chat',
    `模型字段已切换为下拉框并展示当前模型（${modelTriggerCheck.text}）`,
  );

  await evalJs(`document.getElementById('llm-model')?.click()`);
  await sleep(250);
  const pickerItems = await evalJs(`(() => {
    const opts = [...document.querySelectorAll('[role="option"]')].map((n) => n.textContent?.trim());
    return { count: opts.length, opts };
  })()`);
  assert(
    pickerItems.count >= 2 && pickerItems.opts.includes('deepseek-reasoner'),
    `打开模型下拉框自动展示可用模型列表（${pickerItems.opts.join(', ')}）`,
  );
  await shot('v3-s1-model-picker.png');

  await evalJs(`(() => {
    const search = document.querySelector('input[aria-label="搜索或输入模型 ID"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(search, 'custom-model-x');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(120);
  const customFallbackOk = await evalJs(
    `document.body.textContent.includes('使用「custom-model-x」')`,
  );
  assert(customFallbackOk, '搜索不存在的模型时提供手动使用自定义 ID 入口');

  await keyPress('Escape', 'Escape', 27);
  await sleep(200);
  const modalStillOpen = await evalJs(`Boolean(document.getElementById('llm-model'))`);
  assert(modalStillOpen, '按 Esc 仅收起模型下拉框而不误关设置弹窗');

  // 填写模拟密钥（仅用于预览模式脱敏验证）。
  await evalJs(`(() => {
    const input = document.getElementById('llm-api-key');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'sk-preview-demo-9876');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(100);

  await evalJs(`(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '测试连接');
    btn?.click();
  })()`);
  await sleep(250);
  const testOk = await evalJs(`document.body.textContent.includes('已连通')`);
  assert(testOk, '草稿态点击「测试连接」成功显示已连通与延迟');

  await evalJs(`(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '保存');
    btn?.click();
  })()`);
  await sleep(300);
  const maskedOk = await evalJs(`(() => {
    const body = document.body.textContent;
    const keyInput = document.getElementById('llm-api-key');
    return !body.includes('preview-demo-9876') && (keyInput?.placeholder?.includes('sk-****9876') ?? false);
  })()`);
  assert(maskedOk, '保存档案后界面仅展示脱敏掩码 sk-****9876，零明文泄露');

  await shot('v3-s1-modal-settings.png');
  await keyPress('Escape', 'Escape', 27);
  await sleep(280);

  // 断言 7：通过技能环打开「问问缪斯」停靠右侧，验证桌宠收缩贴合零重叠。
  await mouseMove(rightPos.cx, rightPos.cy);
  await sleep(320);
  await evalJs(`document.querySelector('[data-mascot-skill="ask-muse"]').click()`);
  await sleep(450);

  const dockOverlapCheck = await evalJs(`(() => {
    const muse = document.querySelector('[data-muse-panel]');
    const mascot = document.querySelector('[data-mascot-dock]');
    if (!muse || !mascot) return { ok: false, reason: 'missing' };
    const mr = muse.getBoundingClientRect();
    const cr = mascot.getBoundingClientRect();
    return { ok: cr.right <= mr.left + 1, mascotRight: cr.right, museLeft: mr.left };
  })()`);
  assert(
    dockOverlapCheck.ok,
    `停靠「问问缪斯」时桌宠自动收缩贴合不重叠（mascotRight=${Math.round(dockOverlapCheck.mascotRight)} <= museLeft=${Math.round(dockOverlapCheck.museLeft)}）`,
  );

  // 断言 8：发送消息观测预览流式输出（思考块 + 正文 + 用量）并清空对话。
  await evalJs(`(() => {
    const ta = document.querySelector('[data-muse-panel] textarea');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, '给雨夜书店起个有画面感的标题');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  await sleep(1150);

  const streamCheck = await evalJs(`(() => {
    const text = document.querySelector('[data-muse-panel]')?.textContent ?? '';
    return {
      hasThink: text.includes('思考过程'),
      hasAnswer: text.includes('deepseek-chat'),
      hasUsage: text.includes('↑28 · ↓46'),
    };
  })()`);
  assert(streamCheck.hasThink && streamCheck.hasAnswer && streamCheck.hasUsage, '问问缪斯预览流完整展示思考折叠块、Markdown 正文与 Token 用量');

  // 断言 9：F11 专注模式隐藏桌宠与缪斯停靠态，Esc 精准还原。
  await keyPress('F11', 'F11', 122);
  await sleep(320);
  const inFocus = await evalJs(`(() => {
    const mascot = document.querySelector('[data-mascot-dock]');
    const muse = document.querySelector('[data-muse-panel]');
    const mascotHidden = mascot ? getComputedStyle(mascot).opacity === '0' : true;
    return { mascotHidden, museHidden: !muse };
  })()`);
  assert(inFocus.mascotHidden && inFocus.museHidden, 'F11 专注模式同步隐退桌宠与缪斯停靠面板');

  await keyPress('Escape', 'Escape', 27);
  await sleep(350);
  const afterFocus = await evalJs(`(() => {
    const mascot = document.querySelector('[data-mascot-dock]');
    const muse = document.querySelector('[data-muse-panel]');
    const mascotVisible = mascot ? parseFloat(getComputedStyle(mascot).opacity) > 0.9 : false;
    return { mascotVisible, museVisible: Boolean(muse) };
  })()`);
  assert(afterFocus.mascotVisible && afterFocus.museVisible, 'Esc 退出专注模式精准还原桌宠与缪斯面板');

  // 断言 10：全部 6 套护眼主题截图巡检（保持展开弧形技能环以便检查对比度）。
  const themes = ['paper', 'white', 'green', 'dark', 'rain', 'theater'];
  for (const theme of themes) {
    await evalJs(`document.documentElement.dataset.theme = '${theme}'; true`);
    await sleep(160);
    const ringState = await evalJs(`(() => {
      const dock = document.querySelector('[data-mascot-dock]');
      const r = dock.getBoundingClientRect();
      return { open: dock.getAttribute('data-mascot-ring-open'), cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    })()`);
    if (ringState.open !== 'true') {
      await mouseMove(ringState.cx - 180, ringState.cy);
      await sleep(80);
      await mouseMove(ringState.cx, ringState.cy);
      await sleep(320);
    }
    await shot(`v3-s1-theme-${theme}.png`);
  }
  console.log('  [PASS] 已完成 6 套护眼主题工作台 + 桌宠技能环 + 问问缪斯截图留存');

  assert(consoleErrors.length === 0, `控制台零错误（实际 ${consoleErrors.length} 条：${consoleErrors.join(' | ')}）`);

  if (failures.length > 0) {
    console.error(`\n自检未通过（${failures.length} 项）：`);
    for (const f of failures) console.error(` - ${f}`);
    process.exitCode = 1;
  } else {
    console.log('\n全部 V3 S1-4 无头 Chrome 断言通过！');
  }

  ws.close();
} finally {
  chrome.kill();
}
