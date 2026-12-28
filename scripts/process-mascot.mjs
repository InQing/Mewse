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

const STATES = ['awake', 'sleeping', 'half-awake', 'thinking', 'done', 'error'];
const STATE_LABELS = {
  awake: 'awake 待命',
  sleeping: 'sleeping 打盹',
  'half-awake': 'half-awake 半睁',
  thinking: 'thinking 思考',
  done: 'done 完成',
  error: 'error 困惑',
};
const TAIL_DETACH_STATES = new Set(['awake', 'sleeping', 'half-awake', 'thinking', 'done']);
const TAIL_POLYGON = [
  [0, 620],
  [305, 620],
  [315, 795],
  [368, 824],
  [373, 848],
  [378, 872],
  [388, 896],
  [390, 930],
  [0, 930],
];
// T1 双关节球形骨骼圆心（1024×1024 坐标系，对应 CSS transform-origin: 18.65% 75.78%）
const TAIL_JOINT = { cx: 191, cy: 776, r: 36.5 };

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
    window.__tailPolygon = ${JSON.stringify(TAIL_POLYGON)};
    window.__tailJoint = ${JSON.stringify(TAIL_JOINT)};

    window.__pointInPoly = function (x, y, poly) {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i][0], yi = poly[i][1];
        const xj = poly[j][0], yj = poly[j][1];
        const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
        if (intersect) inside = !inside;
      }
      return inside;
    };

    window.__distToSeg = function (px, py, x1, y1, x2, y2) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const lenSq = dx * dx + dy * dy;
      if (lenSq === 0) return Math.hypot(px - x1, py - y1);
      let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
    };

    window.__buildTailMask = function (w, h, poly, feather = 2) {
      const mask = new Float32Array(w * h);
      const minX = 0, maxX = Math.min(w - 1, 400);
      const minY = Math.max(0, 616), maxY = Math.min(h - 1, 936);
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const inside = window.__pointInPoly(x, y, poly);
          let minD = Infinity;
          for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const d = window.__distToSeg(x, y, poly[j][0], poly[j][1], poly[i][0], poly[i][1]);
            if (d < minD) minD = d;
          }
          let m = inside ? 1 : 0;
          if (minD < feather) {
            const t = minD / feather;
            m = inside ? 0.5 + 0.5 * t : 0.5 - 0.5 * t;
          }
          mask[y * w + x] = m;
        }
      }
      return mask;
    };

    window.__downsampleCanvasToWebp = function (srcCanvas, targetSize) {
      const out = document.createElement('canvas');
      out.width = targetSize;
      out.height = targetSize;
      const octx = out.getContext('2d');
      octx.imageSmoothingEnabled = true;
      octx.imageSmoothingQuality = 'high';
      octx.drawImage(srcCanvas, 0, 0, targetSize, targetSize);
      const webpUrl = out.toDataURL('image/webp', 0.92);
      if (!webpUrl.startsWith('data:image/webp;base64,')) {
        throw new Error('浏览器 Canvas 未能导出 image/webp，实际返回前缀：' + webpUrl.slice(0, 32));
      }
      return { webpUrl, width: out.width, height: out.height };
    };

    window.__processMascot = async function (dataUrl, targetSize = 384, options = {}) {
      const saveAsRef = Boolean(options.saveAsRef);
      const haloCleanup = Boolean(options.haloCleanup);
      const detachTail = Boolean(options.detachTail);
      const extractTail = Boolean(options.extractTail);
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

      // 4b. T1 独立尾巴拆层：在 1024×1024 坐标系完成主体去尾与独立尾巴层提取（含隐藏尾根延展）
      let tailResult = null;
      if (detachTail || extractTail) {
        if (!window.__tailMaskCache || window.__tailMaskCache.w !== w || window.__tailMaskCache.h !== h) {
          window.__tailMaskCache = { w, h, mask: window.__buildTailMask(w, h, window.__tailPolygon, 2) };
        }
        const tMask = window.__tailMaskCache.mask;

        if (extractTail) {
          const tailCanvas = document.createElement('canvas');
          tailCanvas.width = w;
          tailCanvas.height = h;
          const tctx = tailCanvas.getContext('2d', { willReadFrequently: true });
          const tailImgData = tctx.createImageData(w, h);
          const td = tailImgData.data;

          // 采样尾根内部真实深炭黑毛色（用于向身体下方隐藏延展，防止旋转露缝）
          let sr = 0, sg = 0, sb = 0, sc = 0;
          for (let y = 842; y <= 880; y++) {
            for (let x = 335; x <= 366; x++) {
              const p = y * w + x;
              const idx = p * 4;
              if (d[idx + 3] > 230 && d[idx] < 65 && d[idx + 1] < 65 && d[idx + 2] < 70) {
                sr += d[idx];
                sg += d[idx + 1];
                sb += d[idx + 2];
                sc++;
              }
            }
          }
          const rootR = sc > 0 ? Math.round(sr / sc) : 38;
          const rootG = sc > 0 ? Math.round(sg / sc) : 33;
          const rootB = sc > 0 ? Math.round(sb / sc) : 35;

          for (let p = 0; p < total; p++) {
            const m = tMask[p];
            if (m <= 0) continue;
            const idx = p * 4;
            const origA = d[idx + 3];
            if (origA === 0) continue;
            const na = Math.round(origA * m);
            if (na === 0) continue;
            td[idx] = d[idx];
            td[idx + 1] = d[idx + 1];
            td[idx + 2] = d[idx + 2];
            td[idx + 3] = na;
          }
          tctx.putImageData(tailImgData, 0, 0);

          // 在尾根右侧平滑绘制隐藏的圆润延展尾根（x: 368..414, y: 832..890，完全被主体猫臀部与斗篷遮挡）
          tctx.save();
          tctx.fillStyle = 'rgb(' + rootR + ',' + rootG + ',' + rootB + ')';
          tctx.beginPath();
          tctx.moveTo(358, 826);
          tctx.quadraticCurveTo(396, 828, 412, 846);
          tctx.quadraticCurveTo(420, 862, 412, 880);
          tctx.quadraticCurveTo(396, 895, 366, 894);
          tctx.closePath();
          tctx.fill();
          tctx.restore();

          // 将原始清晰尾根抗锯齿边缘覆写回来，保持与主体衔接段像素原汁原味
          const origTailOnly = document.createElement('canvas');
          origTailOnly.width = w;
          origTailOnly.height = h;
          origTailOnly.getContext('2d').putImageData(tailImgData, 0, 0);
          tctx.drawImage(origTailOnly, 0, 0);

          // 双关节球形拆层：基于 fullTailData 在圆心 (cx, cy) 半径 r 处拆出 tail-base（下）与 tail-tip（上）
          const fullTailData = tctx.getImageData(0, 0, w, h).data;
          const jcx = window.__tailJoint.cx;
          const jcy = window.__tailJoint.cy;
          const jr = window.__tailJoint.r;

          // 1) tail-base：保留 y >= jcy 全段 + 球形上半圆内像素（圆弧外沿抗锯齿，左右弧缘保留原描边防拉伸断线）
          const baseCanvas = document.createElement('canvas');
          baseCanvas.width = w;
          baseCanvas.height = h;
          const bctx = baseCanvas.getContext('2d');
          const baseImgData = bctx.createImageData(w, h);
          const bd = baseImgData.data;

          // 2) tail-tip：保留 y <= jcy 全段 + 球形下半圆内向下 12px 垂直柔羽化过渡（底部无描边，旋转折入无接缝）
          const tipCanvas = document.createElement('canvas');
          tipCanvas.width = w;
          tipCanvas.height = h;
          const pctx = tipCanvas.getContext('2d');
          const tipImgData = pctx.createImageData(w, h);
          const pd = tipImgData.data;

          // 采样中段外轮廓描边色（用于极小角外弧拉伸保护）
          const strokeR = 41, strokeG = 21, strokeB = 38;

          for (let y = 620; y < h; y++) {
            for (let x = 0; x < 440; x++) {
              const p = y * w + x;
              const idx = p * 4;
              const fa = fullTailData[idx + 3];
              if (fa === 0) continue;

              const dx = x - jcx;
              const dy = y - jcy;
              const dist = Math.hypot(dx, dy);

              // base 掩码：下半段全留；上半段在球面内保留，外沿 1.5px 抗锯齿
              let baseW = 0;
              if (y >= jcy) {
                baseW = 1;
              } else if (dist <= jr + 1.5) {
                baseW = clamp((jr + 1.5 - dist) / 3.0, 0, 1);
              }
              if (baseW > 0) {
                const ba = Math.round(fa * baseW);
                if (ba > 0) {
                  let rOut = fullTailData[idx];
                  let gOut = fullTailData[idx + 1];
                  let bOut = fullTailData[idx + 2];
                  // 仅在上半圆靠近左右两侧轮廓（y ∈ [jcy - 18, jcy] 且接近圆弧外缘 r-5.5..r）平滑混合外描边色，
                  // 朝穹顶渐隐为 0，绝不在尾巴内部形成暗线，同时大角摆动时外轮廓丝滑连续。
                  if (y < jcy && y >= jcy - 20 && dist >= jr - 6.0 && dist <= jr + 1.5) {
                    const sideFade = clamp(1 - (jcy - y) / 20, 0, 1);
                    const ringFade = clamp((dist - (jr - 6.0)) / 3.2, 0, 1);
                    const mix = sideFade * sideFade * ringFade * 0.88;
                    rOut = Math.round(rOut * (1 - mix) + strokeR * mix);
                    gOut = Math.round(gOut * (1 - mix) + strokeG * mix);
                    bOut = Math.round(bOut * (1 - mix) + strokeB * mix);
                  }
                  bd[idx] = rOut;
                  bd[idx + 1] = gOut;
                  bd[idx + 2] = bOut;
                  bd[idx + 3] = ba;
                }
              }

              // tip 掩码：上半段全留；下半段严格限制在球面内并做 12px 垂直柔羽化
              let tipW = 0;
              if (y <= jcy) {
                tipW = 1;
              } else if (y <= jcy + 12 && dist <= jr + 0.5) {
                const vertFade = clamp(1 - (y - jcy) / 12, 0, 1);
                const radFade = clamp((jr + 0.5 - dist) / 2.0, 0, 1);
                tipW = vertFade * vertFade * (3 - 2 * vertFade) * radFade;
              }
              if (tipW > 0) {
                const pa = Math.round(fa * tipW);
                if (pa > 0) {
                  pd[idx] = fullTailData[idx];
                  pd[idx + 1] = fullTailData[idx + 1];
                  pd[idx + 2] = fullTailData[idx + 2];
                  pd[idx + 3] = pa;
                }
              }
            }
          }

          bctx.putImageData(baseImgData, 0, 0);
          pctx.putImageData(tipImgData, 0, 0);

          const baseWebp = window.__downsampleCanvasToWebp(baseCanvas, targetSize);
          const tipWebp = window.__downsampleCanvasToWebp(tipCanvas, targetSize);
          tailResult = {
            base: baseWebp,
            tip: tipWebp,
            rootColor: [rootR, rootG, rootB],
          };
        }

        if (detachTail) {
          let removed = 0;
          for (let p = 0; p < total; p++) {
            const m = tMask[p];
            if (m <= 0) continue;
            const idx = p * 4;
            if (d[idx + 3] === 0) continue;
            const na = Math.round(d[idx + 3] * (1 - m));
            d[idx + 3] = na;
            if (na === 0) {
              d[idx] = 0;
              d[idx + 1] = 0;
              d[idx + 2] = 0;
              removed++;
            }
          }
          ctx.putImageData(imageData, 0, 0);
          bgCount += removed;
        }
      }

      // 5. 高质量降采样至 384×384（保持原画布居中坐标系，严禁单张独立裁切）
      const mainRes = window.__downsampleCanvasToWebp(canvas, targetSize);

      return {
        webpUrl: mainRes.webpUrl,
        bgColor: [Math.round(bgR), Math.round(bgG), Math.round(bgB)],
        bgRatio: +(bgCount / total * 100).toFixed(2),
        width: mainRes.width,
        height: mainRes.height,
        tail: tailResult,
      };
    };
  `);

  const webpDataUrls = {};
  let tailBaseDataUrl = null;
  let tailTipDataUrl = null;
  let totalBytes = 0;
  console.log('开始高精度去底、T1 双关节尾巴拆层与透明 WebP 导出（1024×1024 → 384×384）：');

  for (const state of STATES) {
    const srcPath = path.join(SRC_DIR, `mewse-${state}.jpg`);
    const outPath = path.join(OUT_DIR, `mewse-${state}.webp`);
    const srcBase64 = fs.readFileSync(srcPath).toString('base64');
    const srcDataUrl = `data:image/jpeg;base64,${srcBase64}`;

    const opts = {
      saveAsRef: state === 'awake',
      haloCleanup: state === 'thinking',
      detachTail: TAIL_DETACH_STATES.has(state),
      extractTail: state === 'awake',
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
      `  [${state.padEnd(10)}] ${result.width}x${result.height} | ${(buf.length / 1024).toFixed(1)} KB | bg=(${result.bgColor.join(',')}) | 透明占比 ${result.bgRatio}%${opts.detachTail ? ' | 已去尾' : ' | 保留炸毛尾'}`,
    );

    if (result.tail) {
      const baseOutPath = path.join(OUT_DIR, 'mewse-tail-base.webp');
      const baseBuf = Buffer.from(
        result.tail.base.webpUrl.replace(/^data:image\/webp;base64,/, ''),
        'base64',
      );
      fs.writeFileSync(baseOutPath, baseBuf);
      totalBytes += baseBuf.length;
      tailBaseDataUrl = result.tail.base.webpUrl;

      const tipOutPath = path.join(OUT_DIR, 'mewse-tail-tip.webp');
      const tipBuf = Buffer.from(
        result.tail.tip.webpUrl.replace(/^data:image\/webp;base64,/, ''),
        'base64',
      );
      fs.writeFileSync(tipOutPath, tipBuf);
      totalBytes += tipBuf.length;
      tailTipDataUrl = result.tail.tip.webpUrl;

      console.log(
        `  [${'tail-base'.padEnd(10)}] ${result.tail.base.width}x${result.tail.base.height} | ${(baseBuf.length / 1024).toFixed(1)} KB | 尾根色 rgb(${result.tail.rootColor.join(',')})`,
      );
      console.log(
        `  [${'tail-tip'.padEnd(10)}] ${result.tail.tip.width}x${result.tail.tip.height} | ${(tipBuf.length / 1024).toFixed(1)} KB | 关节 (${TAIL_JOINT.cx}, ${TAIL_JOINT.cy}) r=${TAIL_JOINT.r}`,
      );
    }
  }
  console.log(`总包体：${(totalBytes / 1024).toFixed(1)} KB（${totalBytes} bytes）`);

  // 6. 渲染 6 套护眼主题 × 6 帧实寸（72px）+ 冷月海港深色 160px 特写 + 双关节甩尾 5 姿态极限特写
  const matrixPayload = {
    states: STATES,
    labels: STATE_LABELS,
    themes: THEMES,
    urls: webpDataUrls,
    tailBaseUrl: tailBaseDataUrl,
    tailTipUrl: tailTipDataUrl,
  };

  await evalJs(`
    (async function (payload) {
      const makeMascotEl = async (state, size, filter, baseDeg = 0, tipDeg = 0) => {
        const wrap = document.createElement('div');
        wrap.style.cssText = 'position:relative;width:' + size + 'px;height:' + size + 'px;flex-shrink:0;' + (filter ? 'filter:' + filter + ';' : '');
        if (state !== 'error' && payload.tailBaseUrl && payload.tailTipUrl) {
          const rig = document.createElement('div');
          rig.style.cssText =
            'position:absolute;inset:0;transform-origin:37.3% 84.2%;transform:rotate(' + baseDeg + 'deg);';
          const baseImg = document.createElement('img');
          baseImg.src = payload.tailBaseUrl;
          baseImg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;';
          await baseImg.decode();
          rig.appendChild(baseImg);

          const tipRig = document.createElement('div');
          tipRig.style.cssText =
            'position:absolute;inset:0;transform-origin:18.65% 75.78%;transform:rotate(' + tipDeg + 'deg);';
          const tipImg = document.createElement('img');
          tipImg.src = payload.tailTipUrl;
          tipImg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;';
          await tipImg.decode();
          tipRig.appendChild(tipImg);

          rig.appendChild(tipRig);
          wrap.appendChild(rig);
        }
        const img = document.createElement('img');
        img.src = payload.urls[state];
        img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;';
        await img.decode();
        wrap.appendChild(img);
        return wrap;
      };

      document.documentElement.style.cssText = 'margin:0;padding:0;background:#12151a;';
      document.body.style.cssText = 'margin:0;padding:24px 28px;font-family:"Microsoft YaHei","PingFang SC",sans-serif;background:#12151a;color:#e5e7eb;box-sizing:border-box;';

      const title = document.createElement('div');
      title.style.cssText = 'display:flex;align-items:baseline;justify-content:space-between;margin-bottom:16px;';
      title.innerHTML =
        '<div style="font-size:18px;font-weight:600;letter-spacing:0.02em;">Mewse 桌宠六帧 + 双关节骨骼尾巴验收矩阵（E2+T1 · 384×384 WebP）</div>' +
        '<div style="font-size:12px;color:#9ca3af;">上：6 套护眼主题 × 6 帧合体 ｜ 下：双关节 5 姿态 S 弧极限甩尾无缝特写</div>';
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
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;';
        for (const state of payload.states) {
          const cell = document.createElement('div');
          cell.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:4px;flex:1;';
          const el = await makeMascotEl(state, 72, theme.filter, 0, 0);
          const cap = document.createElement('span');
          cap.style.cssText = 'font-size:10px;color:' + theme.muted + ';';
          cap.textContent = state;
          cell.appendChild(el);
          cell.appendChild(cap);
          row.appendChild(cell);
        }
        card.appendChild(row);
        grid.appendChild(card);
      }
      document.body.appendChild(grid);

      // 深色 160px 合体特写
      const zoomBox = document.createElement('div');
      zoomBox.style.cssText =
        'border-radius:12px;padding:18px 20px;background:#1a212b;border:1px solid rgba(176,152,224,0.28);';
      const zoomHead = document.createElement('div');
      zoomHead.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-size:13px;color:#e1eaf5;';
      zoomHead.innerHTML =
        '<span style="font-weight:600;">深色背景合体放大特写（冷月海港 #1a212b · 160px）</span>' +
        '<span style="font-size:11px;color:#8496ad;">检查：half-awake 无接缝 / 双关节 0° 原貌无缝 / error 炸毛尾完整</span>';
      zoomBox.appendChild(zoomHead);

      const zoomRow = document.createElement('div');
      zoomRow.style.cssText = 'display:flex;align-items:flex-end;justify-content:space-around;gap:10px;padding-bottom:6px;border-bottom:1px dashed rgba(176,152,224,0.3);';
      for (const state of payload.states) {
        const cell = document.createElement('div');
        cell.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:6px;';
        const el = await makeMascotEl(
          state,
          160,
          'drop-shadow(0 0 7px rgba(176,152,224,0.34)) drop-shadow(0 5px 12px rgba(6,9,16,0.55))',
          0,
          0,
        );
        const cap = document.createElement('span');
        cap.style.cssText = 'font-size:11px;color:#b8c7dc;';
        cap.textContent = payload.labels[state];
        cell.appendChild(el);
        cell.appendChild(cap);
        zoomRow.appendChild(cell);
      }
      zoomBox.appendChild(zoomRow);
      document.body.appendChild(zoomBox);

      // 双关节灵动甩尾 5 姿态极限特写（180px）
      const tailBox = document.createElement('div');
      tailBox.style.cssText =
        'margin-top:14px;border-radius:12px;padding:16px 20px;background:#1a212b;border:1px solid rgba(246,204,116,0.3);';
      const tailHead = document.createElement('div');
      tailHead.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-size:13px;color:#e1eaf5;';
      tailHead.innerHTML =
        '<span style="font-weight:600;">T1 双关节灵动甩尾 5 姿态极限特写（180px · base 37.3% 84.2% / tip 18.65% 75.78%）</span>' +
        '<span style="font-size:11px;color:#f6cc74;">检查：球形关节极限弯曲下外弧描边连续、内侧无暗线、零缺口</span>';
      tailBox.appendChild(tailHead);

      const poses = [
        [-4, 6, '① 蓄势 S 弯 (-4°/+6°)'],
        [6, -11, '② 拖尾拉弧 (+6°/-11°)'],
        [9.5, 16, '③ 紫尖甩出 (+9.5°/+16°)'],
        [-4.5, -10, '④ 飘逸回荡 (-4.5°/-10°)'],
        [0, 0, '⑤ 静止原貌 (0°/0°)'],
      ];
      const tailRow = document.createElement('div');
      tailRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;';
      for (const [bDeg, tDeg, lbl] of poses) {
        const cell = document.createElement('div');
        cell.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px 10px;border-radius:10px;background:#0b0e14;border:1px solid rgba(255,255,255,0.08);flex:1;';
        const el = await makeMascotEl('awake', 180, '', bDeg, tDeg);
        const cap = document.createElement('span');
        cap.style.cssText = 'font-size:11px;color:#cbd5e1;font-family:Consolas,monospace;';
        cap.textContent = lbl;
        cell.appendChild(el);
        cell.appendChild(cap);
        tailRow.appendChild(cell);
      }
      tailBox.appendChild(tailRow);

      // 附：独立零件预览（tail-base & tail-tip 裸图 + 局部放大）
      const partsRow = document.createElement('div');
      partsRow.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:24px;margin-top:12px;';
      for (const [url, lbl] of [
        [payload.tailBaseUrl, 'mewse-tail-base.webp（底节+球帽）'],
        [payload.tailTipUrl, 'mewse-tail-tip.webp（紫尖+柔羽化）'],
      ]) {
        const cell = document.createElement('div');
        cell.style.cssText = 'display:flex;align-items:center;gap:12px;padding:8px 14px;border-radius:10px;background:#0b0e14;border:1px dashed rgba(246,204,116,0.3);';
        const img = document.createElement('img');
        img.src = url;
        img.style.cssText = 'width:110px;height:110px;object-fit:contain;';
        await img.decode();
        const cap = document.createElement('span');
        cap.style.cssText = 'font-size:11px;color:#f6cc74;font-family:Consolas,monospace;';
        cap.textContent = lbl;
        cell.appendChild(img);
        cell.appendChild(cap);
        partsRow.appendChild(cell);
      }
      tailBox.appendChild(partsRow);
      document.body.appendChild(tailBox);

      // 浅色纸底 2.5× 局部关节细节特写（检查 ③ +9.5°/+16° 与 ② +6°/-11° 在浅纸上的外轮廓）
      const wakeBox = document.createElement('div');
      wakeBox.style.cssText =
        'margin-top:14px;border-radius:12px;padding:14px 20px;background:#fbf8f0;color:#332b24;border:1px solid rgba(51,43,36,0.14);';
      const wakeHead = document.createElement('div');
      wakeHead.style.cssText = 'font-size:12px;font-weight:600;margin-bottom:8px;';
      wakeHead.textContent = '浅色纸底（旧日书店 #fbf8f0 · 180px）极限甩尾检查：检查球形关节外缘连续无折痕';
      wakeBox.appendChild(wakeHead);
      const wakeRow = document.createElement('div');
      wakeRow.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:28px;';
      for (const [st, bDeg, tDeg, lbl] of [
        ['sleeping', 0, 0, 'sleeping (0°/0°)'],
        ['half-awake', 0, 0, 'half-awake 愣神 (0°/0°)'],
        ['awake', 6, -11, 'awake 拖尾 (+6°/-11°)'],
        ['awake', 9.5, 16, 'awake 甩尖 (+9.5°/+16°)'],
      ]) {
        const cell = document.createElement('div');
        cell.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:4px;';
        const el = await makeMascotEl(st, 180, 'drop-shadow(0 4px 10px rgba(58,42,24,0.14))', bDeg, tDeg);
        const cap = document.createElement('span');
        cap.style.cssText = 'font-size:11px;color:#786b5c;';
        cap.textContent = lbl;
        cell.appendChild(el);
        cell.appendChild(cap);
        wakeRow.appendChild(cell);
      }
      wakeBox.appendChild(wakeRow);
      document.body.appendChild(wakeBox);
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
