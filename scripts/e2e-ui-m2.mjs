/**
 * 真实桌面端界面驱动 E2E（M2）：通过 CDP 在真实 WebView2 里点击界面，
 * 用系统级 IPC 完成「新建作品 → 进入工作台 → 新建卷/章节 → 回收站」闭环。
 *
 * 前置：`MEWSE_APP_DATA_DIR` 指向隔离配置、书库为空，
 * WebView2 以 `--remote-debugging-port=9999` 启动。
 */
const port = process.env.MEWSE_CDP_PORT ?? '9999';
const failures = [];
const check = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures.push(`${label}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  console.log(`${ok ? '✓' : '✗'} ${label}${ok ? '' : ` → ${JSON.stringify(actual)}`}`);
};
const ok = (label, condition, detail = '') => {
  if (!condition) failures.push(`${label}${detail ? `：${detail}` : ''}`);
  console.log(`${condition ? '✓' : '✗'} ${label}${condition ? '' : ` → ${detail}`}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((item) => item.type === 'page');
if (!page) throw new Error('未找到 WebView 页面');

const ws = new WebSocket(page.webSocketDebuggerUrl);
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
      response.result.exceptionDetails.exception?.description ?? response.result.exceptionDetails.text,
    );
  }
  return response.result.result.value;
};
const screenshot = async (name) => {
  const response = await send('Page.captureScreenshot', { format: 'png' });
  const data = response.result?.data;
  if (!data) throw new Error(`截图失败：${JSON.stringify(response).slice(0, 200)}`);
  const { default: fs } = await import('node:fs');
  fs.mkdirSync('shots', { recursive: true });
  fs.writeFileSync(`shots/${name}.png`, Buffer.from(data, 'base64'));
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
const typeInto = async (selector, value) => {
  const rect = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (!rect) throw new Error(`缺少输入框：${selector}`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
  }
  await send('Input.insertText', { text: value });
  await sleep(120);
};
const bodyText = () => evaluate('document.body.innerText');

await send('Runtime.enable');
await send('Page.enable');

ok('真实 Tauri 容器', (await evaluate(`'__TAURI_INTERNALS__' in window`)) === true);

/* ---------------------------- 预清理：回到书架并删除已有作品 ---------------------------- */
// 脚本可重复运行：若工作台仍打开则先返回书架；书架上的历史作品由外部预先清空。
await evaluate(`(() => {
  const back = [...document.querySelectorAll('header button')].find((b) => b.textContent.includes('书架'));
  back?.click();
  return true;
})()`);
await sleep(600);

ok('书库已挂载（空）', (await bodyText()).includes('这个书库还是空的'));
await screenshot('e2e-01-library-empty');

/* ---------------------------- 新建作品（真实写盘） ---------------------------- */
const closeAnyDialog = async () => {
  const open = await evaluate(`!!document.querySelector('[role="dialog"]')`);
  if (open) {
    await evaluate(`document.querySelector('[role="dialog"] [aria-label="关闭"]')?.click()`);
    await sleep(400);
  }
};
await closeAnyDialog();
await realClick(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '新建作品')`);
await sleep(600);
await typeInto('#book-title', '雾港来信');
await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '创建作品')`);
await sleep(1200);
ok('作品出现在书架', (await bodyText()).includes('雾港来信'));
await screenshot('e2e-02-library-created');

/* ---------------------------- 进入工作台 ---------------------------- */
await realClick(`document.querySelector('article')`);
await sleep(1500);
const workbenchText = await bodyText();
ok('进入工作台', workbenchText.includes('作品目录'), workbenchText.slice(0, 120));
ok('目录树含第一卷（真实 IPC 读取）', workbenchText.includes('第一卷'), workbenchText.slice(0, 200));
ok('目录树含第一章', workbenchText.includes('第一章'), workbenchText.slice(0, 300));
await screenshot('e2e-03-workbench');

/* ---------------------------- 新建卷（真实写盘） ---------------------------- */
await realClick(`document.querySelector('button[aria-label="新建卷"]')`);
await sleep(500);
await typeInto('#volume-title', '远海');
await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.includes('创建卷'))`);
await sleep(1200);
ok('新卷出现在目录树', (await bodyText()).includes('远海'));
await screenshot('e2e-04-new-volume');

/* ---------------------------- 新建章节 ---------------------------- */
await realClick(`(() => {
  const row = [...document.querySelectorAll('aside .group')].find((el) => el.textContent.includes('远海'));
  return row?.querySelector('button[aria-label="更多操作"]');
})()`);
await sleep(400);
await realClick(`[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.includes('新建章节'))`);
await sleep(500);
await typeInto('#doc-title', '离港之前');
await realClick(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.includes('创建章节'))`);
await sleep(1400);
ok('新章节出现在目录树', (await bodyText()).includes('离港之前'));
await screenshot('e2e-05-new-chapter');

/* ---------------------------- 删除到回收站 ---------------------------- */
await realClick(`(() => {
  const row = [...document.querySelectorAll('aside .group')].find((el) => el.textContent.includes('离港之前'));
  return row?.querySelector('button[aria-label="更多操作"]');
})()`);
await sleep(400);
await realClick(`[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.includes('删除到回收站'))`);
await sleep(1200);
// 注意：Toast 文案里也会出现被删标题，因此只检查左侧目录区域。
const treeText = await evaluate(`document.querySelector('aside')?.innerText ?? ''`);
ok('章节已从目录树移除', !treeText.includes('离港之前'), treeText.slice(0, 160));

await realClick(`[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('回收站'))`);
await sleep(1000);
const trashText = await bodyText();
ok('回收站展示被删除章节', trashText.includes('离港之前'));
ok('回收站展示剩余 180 天', trashText.includes('剩余 180 天'), trashText.slice(-300));
await screenshot('e2e-06-trash');

/* ---------------------------- 返回书架 ---------------------------- */
await realClick(`document.querySelector('[aria-label="关闭回收站"]')`);
await sleep(400);
await realClick(`[...document.querySelectorAll('header button')].find(b => b.textContent.includes('书架'))`);
await sleep(800);
ok('返回书架', (await bodyText()).includes('故事，从这里继续。'));

const errors = consoleErrors.filter((entry) => !/favicon|DevTools/i.test(String(entry)));
check('无未捕获异常', errors, []);

ws.close();
console.log('');
if (failures.length > 0) {
  console.error(`${failures.length} 项检查未通过：`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exitCode = 1;
} else {
  console.log('真实桌面端界面链路全部通过');
}
