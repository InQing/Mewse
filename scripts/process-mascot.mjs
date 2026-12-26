/**
 * 魔法小黑猫「Mewse」五态立绘高精度去底与透明 WebP 导出脚本（方案 A）。
 *
 * 零新增外部依赖：复用本机 Chrome/Edge 无头模式原生 Canvas API，在 1024×1024 原画布
 * 坐标系上统一执行：
 *   1. 外边框 8px 像素均值采样真实浅米白底色（约 #FAF6EF）；
 *   2. 外部连通域 4-邻域 BFS 泛洪去底（绝不穿透描边误伤内部乳白羽毛/眼部星光/腮红）；
 *   3. 两圈边缘抗锯齿羽化 + 色彩去污（反推前景色，消除深色背景下的米白毛边）；
 *   4. 全透明像素 RGB 清零，避免降采样时米白底色渗回轮廓；
 *   5. 高质量降采样至 384×384 并导出透明 WebP（quality = 0.92）至 `src/assets/mascot/`；
 *   6. 在 6 套护眼主题真实 `--paper` 底色下渲染 76px 实寸矩阵与深色 180px 放大特写，
 *      截屏保存至 `shots/mascot-theme-matrix.png` 供肉眼验收。
 *
 * 用法：
 *   node scripts/process-mascot.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const STATES = ['awake', 'sleeping', 'thinking', 'done', 'error'];
const STATE_LABELS = {
  awake: 'awake 待命',
  sleeping: 'sleeping 打盹',
  thinking: 'thinking 思考',
  done: 'done 完成',
  error: 'error 困惑',
};

const THEMES = [
  {
    id: 'paper',
    name: '旧日书店',
    paper: '#fbf8f0',
    ink: '#332b24',
    muted: '#786b5c',
    filter: 'drop-shadow(0 4px 10px rgba(58, 42, 24, 0.14))',
  },
  {
    id: 'white',
    name: '晴日明窗',
    paper: '#ffffff',
    ink: '#1f2937',
    muted: '#64748b',
    filter: 'drop-shadow(0 4px 10px rgba(24, 44, 72, 0.12))',
  },
  {
    id: 'green',
    name: '林荫小道',
    paper: '#f4f8f1',
    ink: '#243429',
    muted: '#5c7061',
    filter: 'drop-shadow(0 4px 10px rgba(29, 53, 36, 0.13))',
  },
  {
    id: 'dark',
    name: '冷月海港',
    paper: '#1a212b',
    ink: '#e1eaf5',
    muted: '#8496ad',
    filter:
      'drop-shadow(0 0 7px rgba(176, 152, 224, 0.34)) drop-shadow(0 5px 12px rgba(6, 9, 16, 0.55))',
  },
  {
    id: 'rain',
    name: '琥珀书房',
    paper: '#231f1b',
    ink: '#ebe4d8',
    muted: '#9f9588',
    filter:
      'drop-shadow(0 0 7px rgba(226, 182, 118, 0.30)) drop-shadow(0 5px 12px rgba(11, 8, 5, 0.55))',
  },
  {
    id: 'theater',
    name: '午夜剧场',
    paper: '#211d29',
    ink: '#e7e1ee',
    muted: '#998ea8',
    filter:
      'drop-shadow(0 0 8px rgba(190, 156, 224, 0.36)) drop-shadow(0 5px 12px rgba(9, 6, 15, 0.58))',
  },
];

const SRC_DIR = path.resolve('docs', 'V3文档', 'assets', 'mascot');
const OUT_DIR = path.resolve('src', 'assets', 'mascot');
const SHOT_DIR = path.resolve('shots');
const PROFILE_DIR = path.resolve('.taste-skill', 'mascot-proc-chrome');

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
fs.mkdirSync(PROFILE_DIR, { recursive: true });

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
    `--user-data-dir=${PROFILE_DIR}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--disable-extensions',
    '--hide-scrollbars',
    '--mute-audio',
    '--window-size=1280,1080',
    'about:blank',
  ],
  { stdio: 'ignore', windowsHide: true },
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let ws;
try {
  let port;
  const portFile = path.join(PROFILE_DIR, 'DevToolsActivePort');
  for (let i = 0; i < 150; i += 1) {
    await sleep(100);
    try {
      port = parseInt(fs.readFileSync(portFile, 'utf8'), 10);
      break;
    } catch {}
  }
  if (!port) throw new Error('Chrome 未能启动');

  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const data = JSON.parse(event.data);
    if (data.id && pending.has(data.id)) {
      pending.get(data.id)(data);
      pending.delete(data.id);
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
  await send(
    'Emulation.setDeviceMetricsOverride',
    { width: 1280, height: 1080, deviceScaleFactor: 2, mobile: false },
    sessionId,
  );

  const evalJs = async (expression) => {
    const res = await send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (res.result?.exceptionDetails) {
      throw new Error(
        res.result.exceptionDetails.exception?.description ??
          res.result.exceptionDetails.text ??
          '页面脚本执行失败',
      );
    }
    return res.result?.result?.value;
  };

  // 初始化页面内的图像处理函数
  await evalJs(`
    window.__awakeBgMask = null;

    window.__processMascot = async function (dataUrl, targetSize = 384, options = {}) {
      const saveAsRef = Boolean(options.saveAsRef);
      const haloCleanup = Boolean(options.haloCleanup);
      const refMask = haloCleanup ? window.__awakeBgMask : null;

      const img = new Image();
      img.src = dataUrl;
      await img.decode();

      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);

      const imageData = ctx.getImageData(0, 0, w, h);
      const d = imageData.data;

      // 1. 采样四条外边框（宽 8px）像素均值作为真实背景色
      let sumR = 0, sumG = 0, sumB = 0, count = 0;
      const band = 8;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (x < band || x >= w - band || y < band || y >= h - band) {
            const idx = (y * w + x) * 4;
            sumR += d[idx];
            sumG += d[idx + 1];
            sumB += d[idx + 2];
            count++;
          }
        }
      }
      const bgR = sumR / count;
      const bgG = sumG / count;
      const bgB = sumB / count;

      const total = w * h;
      const distCache = new Float32Array(total);
      const lumaCache = new Float32Array(total);
      for (let p = 0; p < total; p++) {
        const idx = p * 4;
        const r = d[idx];
        const g = d[idx + 1];
        const b = d[idx + 2];
        const dr = r - bgR;
        const dg = g - bgG;
        const db = b - bgB;
        distCache[p] = Math.sqrt(dr * dr + dg * dg + db * db);
        lumaCache[p] = 0.299 * r + 0.587 * g + 0.114 * b;
      }

      // 2. 外部连通域 4-邻域 BFS 泛洪去底
      // 常规态保持 dist < 34；thinking 在 awake 外部基准掩码内放宽为 dist < 84 && luma > 198，
      // 彻底清除帽尖弯月外围与“C”字凹槽的暖米黄背景残留，遇深色描边自动停住且绝不误伤羽毛。
      const bgMask = new Uint8Array(total);
      const FLOOD_THRESHOLD = 34;
      const HALO_DIST_THRESHOLD = 84;
      const HALO_LUMA_THRESHOLD = 198;

      const canFlood = (p) => {
        if (distCache[p] < FLOOD_THRESHOLD) return true;
        if (refMask && refMask[p] === 1 && distCache[p] < HALO_DIST_THRESHOLD && lumaCache[p] > HALO_LUMA_THRESHOLD) {
          return true;
        }
        return false;
      };

      const queue = new Int32Array(total);
      let head = 0;
      let tail = 0;

      const tryEnqueue = (x, y) => {
        const p = y * w + x;
        if (bgMask[p] === 0 && canFlood(p)) {
          bgMask[p] = 1;
          queue[tail++] = p;
        }
      };

      for (let x = 0; x < w; x++) {
        tryEnqueue(x, 0);
        tryEnqueue(x, h - 1);
      }
      for (let y = 1; y < h - 1; y++) {
        tryEnqueue(0, y);
        tryEnqueue(w - 1, y);
      }

      while (head < tail) {
        const p = queue[head++];
        const x = p % w;
        const y = (p - x) / w;
        if (x > 0) tryEnqueue(x - 1, y);
        if (x < w - 1) tryEnqueue(x + 1, y);
        if (y > 0) tryEnqueue(x, y - 1);
        if (y < h - 1) tryEnqueue(x, y + 1);
      }

      if (saveAsRef) {
        window.__awakeBgMask = bgMask;
      }

      // 记录初始透明度（保留原 RGB 供局部背景色采样使用）
      const origRgb = haloCleanup ? new Uint8ClampedArray(d) : d;
      const alphaOut = new Float32Array(total);
      for (let p = 0; p < total; p++) {
        alphaOut[p] = bgMask[p] === 1 ? 0 : 1;
      }

      const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

      const hasMaskNeighbor8 = (x, y, mask, target) => {
        const y0 = y > 0 ? y - 1 : 0;
        const y1 = y < h - 1 ? y + 1 : h - 1;
        const x0 = x > 0 ? x - 1 : 0;
        const x1 = x < w - 1 ? x + 1 : w - 1;
        for (let ny = y0; ny <= y1; ny++) {
          for (let nx = x0; nx <= x1; nx++) {
            if (mask[ny * w + nx] === target) return true;
          }
        }
        return false;
      };

      const sampleLocalBg = (x, y) => {
        if (!haloCleanup) return [bgR, bgG, bgB];
        let lr = 0, lg = 0, lb = 0, lc = 0;
        const y0 = y > 2 ? y - 2 : 0;
        const y1 = y < h - 3 ? y + 2 : h - 1;
        const x0 = x > 2 ? x - 2 : 0;
        const x1 = x < w - 3 ? x + 2 : w - 1;
        for (let ny = y0; ny <= y1; ny++) {
          for (let nx = x0; nx <= x1; nx++) {
            const np = ny * w + nx;
            if (bgMask[np] === 1) {
              const ni = np * 4;
              lr += origRgb[ni];
              lg += origRgb[ni + 1];
              lb += origRgb[ni + 2];
              lc++;
            }
          }
        }
        return lc > 0 ? [lr / lc, lg / lc, lb / lc] : [bgR, bgG, bgB];
      };

      // 3a. Ring 1：紧贴外部背景的 1px 抗锯齿边缘羽化与色彩去污
      const ring1Mask = new Uint8Array(total);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const p = y * w + x;
          if (bgMask[p] !== 0) continue;
          if (!hasMaskNeighbor8(x, y, bgMask, 1)) continue;
          ring1Mask[p] = 1;
          const [refR, refG, refB] = sampleLocalBg(x, y);
          const idx = p * 4;
          const dr = origRgb[idx] - refR;
          const dg = origRgb[idx + 1] - refG;
          const db = origRgb[idx + 2] - refB;
          const dist = Math.sqrt(dr * dr + dg * dg + db * db);
          if (dist < 72) {
            let a = clamp((dist - 22) / (72 - 22), 0, 1);
            if (a < 0.12) {
              alphaOut[p] = 0;
            } else {
              alphaOut[p] = a;
              d[idx] = Math.round(clamp((origRgb[idx] - (1 - a) * refR) / a, 0, 255));
              d[idx + 1] = Math.round(clamp((origRgb[idx + 1] - (1 - a) * refG) / a, 0, 255));
              d[idx + 2] = Math.round(clamp((origRgb[idx + 2] - (1 - a) * refB) / a, 0, 255));
            }
          }
        }
      }

      // 3b. Ring 2：紧贴 Ring 1 内侧的 1px JPEG 压缩残余晕边轻度羽化与去污
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const p = y * w + x;
          if (bgMask[p] !== 0 || ring1Mask[p] !== 0) continue;
          if (!hasMaskNeighbor8(x, y, ring1Mask, 1)) continue;
          const [refR, refG, refB] = sampleLocalBg(x, y);
          const idx = p * 4;
          const dr = origRgb[idx] - refR;
          const dg = origRgb[idx + 1] - refG;
          const db = origRgb[idx + 2] - refB;
          const dist = Math.sqrt(dr * dr + dg * dg + db * db);
          if (dist < 46) {
            let a = clamp((dist - 16) / (46 - 16), 0, 1);
            if (a < 0.12) {
              alphaOut[p] = 0;
            } else {
              alphaOut[p] = a;
              d[idx] = Math.round(clamp((origRgb[idx] - (1 - a) * refR) / a, 0, 255));
              d[idx + 1] = Math.round(clamp((origRgb[idx + 1] - (1 - a) * refG) / a, 0, 255));
              d[idx + 2] = Math.round(clamp((origRgb[idx + 2] - (1 - a) * refB) / a, 0, 255));
            }
          }
        }
      }

      // 4. 写回 Alpha；所有透明像素 RGB 清零，避免降采样渗色
      let bgCount = 0;
      for (let p = 0; p < total; p++) {
        const idx = p * 4;
        const a = Math.round(alphaOut[p] * 255);
        d[idx + 3] = a;
        if (a === 0) {
          d[idx] = 0;
          d[idx + 1] = 0;
          d[idx + 2] = 0;
          bgCount++;
        }
      }

      ctx.putImageData(imageData, 0, 0);

      // 5. 高质量降采样至 384×384（保持原画布居中坐标系，严禁单张独立裁切）
      const out = document.createElement('canvas');
      out.width = targetSize;
      out.height = targetSize;
      const octx = out.getContext('2d');
      octx.imageSmoothingEnabled = true;
      octx.imageSmoothingQuality = 'high';
      octx.drawImage(canvas, 0, 0, targetSize, targetSize);

      const webpUrl = out.toDataURL('image/webp', 0.92);
      if (!webpUrl.startsWith('data:image/webp;base64,')) {
        throw new Error('浏览器 Canvas 未能导出 image/webp，实际返回前缀：' + webpUrl.slice(0, 32));
      }

      return {
        webpUrl,
        bgColor: [Math.round(bgR), Math.round(bgG), Math.round(bgB)],
        bgRatio: +(bgCount / total * 100).toFixed(2),
        width: out.width,
        height: out.height,
      };
    };
  `);

  const webpDataUrls = {};
  let totalBytes = 0;
  console.log('开始高精度去底与透明 WebP 导出（1024×1024 → 384×384）：');

  for (const state of STATES) {
    const srcPath = path.join(SRC_DIR, `mewse-${state}.jpg`);
    const outPath = path.join(OUT_DIR, `mewse-${state}.webp`);
    const srcBase64 = fs.readFileSync(srcPath).toString('base64');
    const srcDataUrl = `data:image/jpeg;base64,${srcBase64}`;

    const opts = {
      saveAsRef: state === 'awake',
      haloCleanup: state === 'thinking',
    };
    const result = await evalJs(
      `window.__processMascot(${JSON.stringify(srcDataUrl)}, 384, ${JSON.stringify(opts)})`,
    );
    const base64 = result.webpUrl.replace(/^data:image\/webp;base64,/, '');
    const buf = Buffer.from(base64, 'base64');
    fs.writeFileSync(outPath, buf);
    totalBytes += buf.length;
    webpDataUrls[state] = result.webpUrl;

    console.log(
      `  [${state.padEnd(8)}] ${result.width}x${result.height} | ${(buf.length / 1024).toFixed(1)} KB | bg=(${result.bgColor.join(',')}) | 透明占比 ${result.bgRatio}%`,
    );
  }
  console.log(`总包体：${(totalBytes / 1024).toFixed(1)} KB（${totalBytes} bytes）`);

  // 6. 渲染 6 套护眼主题 × 5 态实寸（76px）+ 冷月海港深色 180px 放大边缘检视
  const matrixPayload = {
    states: STATES,
    labels: STATE_LABELS,
    themes: THEMES,
    urls: webpDataUrls,
  };

  await evalJs(`
    (async function (payload) {
      document.documentElement.style.cssText = 'margin:0;padding:0;background:#12151a;';
      document.body.style.cssText = 'margin:0;padding:24px 28px;font-family:"Microsoft YaHei","PingFang SC",sans-serif;background:#12151a;color:#e5e7eb;box-sizing:border-box;';

      const title = document.createElement('div');
      title.style.cssText = 'display:flex;align-items:baseline;justify-content:space-between;margin-bottom:16px;';
      title.innerHTML =
        '<div style="font-size:18px;font-weight:600;letter-spacing:0.02em;">Mewse 桌宠五态去底验收矩阵（方案 A · 384×384 透明 WebP）</div>' +
        '<div style="font-size:12px;color:#9ca3af;">上：6 套护眼主题 × 5 态（76px 实寸） ｜ 下：冷月海港深色背景 180px 轮廓边缘特写</div>';
      document.body.appendChild(title);

      const grid = document.createElement('div');
      grid.style.cssText = 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-bottom:18px;';

      for (const theme of payload.themes) {
        const card = document.createElement('div');
        card.style.cssText =
          'border-radius:12px;padding:14px 16px;background:' + theme.paper +
          ';color:' + theme.ink +
          ';border:1px solid rgba(128,128,128,0.18);box-sizing:border-box;';

        const head = document.createElement('div');
        head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;font-size:12px;';
        head.innerHTML =
          '<span style="font-weight:600;">' + theme.name + ' <span style="opacity:0.65;font-weight:400;">(' + theme.id + ')</span></span>' +
          '<span style="color:' + theme.muted + ';font-family:Consolas,monospace;">' + theme.paper + '</span>';
        card.appendChild(head);

        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
        for (const state of payload.states) {
          const cell = document.createElement('div');
          cell.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:4px;flex:1;';
          const img = document.createElement('img');
          img.src = payload.urls[state];
          img.style.cssText = 'width:76px;height:76px;object-fit:contain;filter:' + theme.filter + ';';
          await img.decode();
          const cap = document.createElement('span');
          cap.style.cssText = 'font-size:10px;color:' + theme.muted + ';';
          cap.textContent = state;
          cell.appendChild(img);
          cell.appendChild(cap);
          row.appendChild(cell);
        }
        card.appendChild(row);
        grid.appendChild(card);
      }
      document.body.appendChild(grid);

      // 深色 180px 放大特写
      const zoomBox = document.createElement('div');
      zoomBox.style.cssText =
        'border-radius:12px;padding:18px 20px;background:#1a212b;border:1px solid rgba(176,152,224,0.28);';
      const zoomHead = document.createElement('div');
      zoomHead.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-size:13px;color:#e1eaf5;';
      zoomHead.innerHTML =
        '<span style="font-weight:600;">深色背景边缘放大特写（冷月海港 #1a212b · 180px）</span>' +
        '<span style="font-size:11px;color:#8496ad;">检查：无米白锯齿白边 / 无脏晕 / 内部羽毛星光完好 / 五态底线严格对齐</span>';
      zoomBox.appendChild(zoomHead);

      const zoomRow = document.createElement('div');
      zoomRow.style.cssText = 'display:flex;align-items:flex-end;justify-content:space-around;gap:12px;padding-bottom:6px;border-bottom:1px dashed rgba(176,152,224,0.3);';
      for (const state of payload.states) {
        const cell = document.createElement('div');
        cell.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:6px;';
        const img = document.createElement('img');
        img.src = payload.urls[state];
        img.style.cssText =
          'width:180px;height:180px;object-fit:contain;filter:drop-shadow(0 0 7px rgba(176,152,224,0.34)) drop-shadow(0 5px 12px rgba(6,9,16,0.55));';
        await img.decode();
        const cap = document.createElement('span');
        cap.style.cssText = 'font-size:11px;color:#b8c7dc;';
        cap.textContent = payload.labels[state];
        cell.appendChild(img);
        cell.appendChild(cap);
        zoomRow.appendChild(cell);
      }
      zoomBox.appendChild(zoomRow);
      document.body.appendChild(zoomBox);

      // 额外附一行纯色 #0b0e14 无光晕裸边检查（便于揪出任何残留白边）
      const rawBox = document.createElement('div');
      rawBox.style.cssText =
        'margin-top:14px;border-radius:12px;padding:14px 20px;background:#0b0e14;border:1px solid rgba(255,255,255,0.12);';
      const rawHead = document.createElement('div');
      rawHead.style.cssText = 'font-size:12px;color:#cbd5e1;margin-bottom:8px;';
      rawHead.textContent = '极限深黑裸边检查（#0b0e14 · 无光晕 drop-shadow · 148px）';
      rawBox.appendChild(rawHead);
      const rawRow = document.createElement('div');
      rawRow.style.cssText = 'display:flex;align-items:center;justify-content:space-around;gap:10px;';
      for (const state of payload.states) {
        const img = document.createElement('img');
        img.src = payload.urls[state];
        img.style.cssText = 'width:148px;height:148px;object-fit:contain;';
        await img.decode();
        rawRow.appendChild(img);
      }
      rawBox.appendChild(rawRow);
      document.body.appendChild(rawBox);

      // 额外附一行 thinking 帽尖弯月 + 星芒高倍局部特写（#1a212b 与 #0b0e14 对比）
      const detailBox = document.createElement('div');
      detailBox.style.cssText =
        'margin-top:14px;border-radius:12px;padding:14px 20px;background:#161a22;border:1px solid rgba(176,152,224,0.28);';
      const detailHead = document.createElement('div');
      detailHead.style.cssText = 'font-size:12px;color:#e1eaf5;margin-bottom:10px;';
      detailHead.textContent = 'thinking 帽尖弯月 & 星芒局部高倍特写（2.5× 放大 · 检查凹槽无残留底色且描边完整）';
      detailBox.appendChild(detailHead);
      const detailRow = document.createElement('div');
      detailRow.style.cssText = 'display:flex;align-items:center;gap:20px;';

      const thinkImg = new Image();
      thinkImg.src = payload.urls.thinking;
      await thinkImg.decode();

      for (const spec of [
        { label: '冷月海港 #1a212b（含柔光）', bg: '#1a212b', filter: 'drop-shadow(0 0 5px rgba(176,152,224,0.26)) drop-shadow(0 5px 12px rgba(6,9,16,0.55))' },
        { label: '极限纯黑 #0b0e14（无光晕裸边）', bg: '#0b0e14', filter: 'none' },
      ]) {
        const panel = document.createElement('div');
        panel.style.cssText =
          'flex:1;display:flex;align-items:center;gap:16px;padding:14px 18px;border-radius:10px;background:' + spec.bg + ';border:1px solid rgba(255,255,255,0.1);';
        const c = document.createElement('canvas');
        c.width = 240;
        c.height = 180;
        c.style.cssText = 'width:240px;height:180px;border-radius:8px;border:1px dashed rgba(255,255,255,0.12);filter:' + spec.filter + ';';
        const cctx = c.getContext('2d');
        cctx.imageSmoothingEnabled = false;
        // 源图 384×384 中右上帽尖+弯月+双星芒区域（x: 245..345, y: 38..113）
        cctx.drawImage(thinkImg, 245, 38, 100, 75, 0, 0, 240, 180);
        const cap = document.createElement('div');
        cap.style.cssText = 'font-size:12px;color:#cbd5e1;line-height:1.6;';
        cap.innerHTML = '<div>' + spec.label + '</div><div style="font-size:11px;color:#8496ad;">裁切区域：(245, 38) 100×75 → 240×180</div>';
        panel.appendChild(c);
        panel.appendChild(cap);
        detailRow.appendChild(panel);
      }
      detailBox.appendChild(detailRow);
      document.body.appendChild(detailBox);
    })(${JSON.stringify(matrixPayload)});
  `);

  const height = await evalJs(`Math.ceil(document.documentElement.scrollHeight)`);
  await send(
    'Emulation.setDeviceMetricsOverride',
    { width: 1280, height: Math.max(height, 1080), deviceScaleFactor: 2, mobile: false },
    sessionId,
  );
  await sleep(200);

  const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  const shotPath = path.join(SHOT_DIR, 'mascot-theme-matrix.png');
  fs.writeFileSync(shotPath, Buffer.from(shot.result.data, 'base64'));
  console.log(`验收矩阵截图已保存：${shotPath}`);
} finally {
  try {
    ws?.close();
  } catch {}
  try {
    chrome.kill();
  } catch {}
  await sleep(150);
  try {
    fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
  } catch {}
}
