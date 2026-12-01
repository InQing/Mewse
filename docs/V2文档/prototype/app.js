/* ==========================================================================
   Mewse（喵织梦）V2 阶段一「设定台」UI 原型交互脚本
   ========================================================================== */

(() => {
  'use strict';

  const STORAGE_KEY = 'mewse.v2.stage1.prototype.v1';

  const THEMES = [
    {
      group: '日间',
      items: [
        { id: 'paper', label: '旧日书店', bg: '#fbf8f0', fg: '#3a3129', dialogue: '#8a5436', accent: '#9c5638' },
        { id: 'white', label: '晴日明窗', bg: '#ffffff', fg: '#263140', dialogue: '#346696', accent: '#2f5d8c' },
        { id: 'green', label: '林荫小道', bg: '#f4f8f1', fg: '#293a2e', dialogue: '#387259', accent: '#2f6b55' },
      ],
    },
    {
      group: '夜间',
      items: [
        { id: 'dark', label: '冷月海港', bg: '#1a212b', fg: '#d2dfee', dialogue: '#92c0eb', accent: '#78a9db' },
        { id: 'rain', label: '琥珀书房', bg: '#231f1b', fg: '#e0d8ca', dialogue: '#e0bb84', accent: '#d69e54' },
        { id: 'theater', label: '午夜剧场', bg: '#211d29', fg: '#dcd4e5', dialogue: '#c8a9df', accent: '#b291cf' },
      ],
    },
  ];

  const INITIAL_PARAGRAPHS = [
    '沈舟是在第三声船鸣响起时醒来的。',
    '那声音隔着浓雾传过来，低缓，悠长，像有人在水下敲响一口古老的钟。他睁开眼，看见窗帘缝隙里漏进一线灰白的天光。',
    '床头柜上放着一杯昨夜倒的水，水面轻轻震动。',
    '他伸手按住杯壁。震动停了。',
    '“你听见了吗？”',
    '门外传来母亲的声音。沈舟没有立刻回答。他望着天花板，等第四声船鸣，可走廊里的钟摆走了很久，海面再没有任何声音。',
    '“听见过。”他说，“很多年前。”',
    '门被推开了一条缝。母亲站在那里，手里握着那条他带回来的旧围巾。她的指节有些发白。',
    '“今天别去灯塔。”她说。',
    '沈舟坐起身。窗外的雾正漫过屋顶，街上的路灯一盏接一盏熄灭。他忽然想起父亲离开的那个清晨，也是这样的天气，也有船鸣，只是那时候，他以为所有的船最终都会回来。',
    '他走到窗边，看见一个穿深色雨衣的人站在街角，仰着头，正朝这扇窗望来。',
    '那个人手里拿着一封信，信封角上印着已经停用的雾港潮汐表编号。',
  ];

  function createInitialState() {
    return {
      theme: 'paper',
      focusMode: false,
      sidebarCollapsed: false,
      entityHighlight: true,
      chapterParagraphs: [...INITIAL_PARAGRAPHS],
      studio: {
        open: true,
        mode: 'floating', // 'floating' | 'docked' | 'fullscreen'
        lastNonFullMode: 'floating',
        dockSide: 'right', // 'left' | 'right'
        dockWidthPct: 48,
        pinned: false,
        floatRect: { x: 240, y: 74, w: 860, h: 610 },
        activeTab: 'world', // 'world' | 'character' | 'plot'
        charSub: 'profiles', // 'profiles' | 'graph'
        plotSub: 'outline', // 'outline' | 'timeline'
      },
      world: {
        search: '',
        activeCategoryId: 'all',
        activeEntryId: 'w-lighthouse',
        categories: [
          { id: 'cat-place', name: '地点' },
          { id: 'cat-rule', name: '设定与规则' },
          { id: 'cat-item', name: '物品' },
        ],
        entries: [
          {
            id: 'w-lighthouse',
            categoryId: 'cat-place',
            name: '旧灯塔',
            aliases: ['灯塔', '北岬灯塔'],
            tags: ['核心场景', '禁区'],
            body: '矗立在雾港北岬尽头的石砌灯塔，二十年前大雾夜后正式废弃。\n\n> 当浓雾厚度超过防波堤灯标时，塔顶冷光会短暂自行亮起。\n\n守塔人日志最后一页被撕去，只剩铜门内侧刻着一行潮位数字。',
            previewMode: false,
          },
          {
            id: 'w-harbor',
            categoryId: 'cat-place',
            name: '雾港',
            aliases: ['无名港'],
            tags: ['城邦', '沿海'],
            body: '地图上早已被合并注销的老渔港。每年秋分前后海雾连绵十余日，港口广播站与航运调度室仍保留着旧式铜铃与手抄潮汐记录。',
            previewMode: false,
          },
          {
            id: 'w-rule-horn',
            categoryId: 'cat-rule',
            name: '船鸣法则',
            aliases: ['三声船鸣', '船鸣', '第四声船鸣'],
            tags: ['核心悬疑', '听觉意象'],
            body: '雾港流传的旧规：大雾封港时若远处只响起**三声船鸣**，说明有船滞留外海；唯有极少数人曾听见过第四声。\n\n- 第一声：辨向\n- 第二声：报信\n- 第三声：停泊\n- 第四声：仅在「旧信」送达前出现',
            previewMode: false,
          },
          {
            id: 'w-tide-table',
            categoryId: 'cat-item',
            name: '潮汐表',
            aliases: ['旧潮汐表'],
            tags: ['关键线索'],
            body: '二十年前停印的港口手工铅印潮汐表。背面用铅笔抄录着一组并非当年航期的潮位时刻，与父亲最后一次出海日期完全吻合。',
            previewMode: false,
          },
          {
            id: 'w-letter',
            categoryId: 'cat-item',
            name: '一封信',
            aliases: ['无址信件', '旧信'],
            tags: ['伏笔', '驱动物'],
            body: '没有邮票与收寄地址的牛皮纸信封，封口盖着早已作废的北岬灯塔值班章，也是将沈舟召回雾港的直接原因。',
            previewMode: false,
          },
        ],
      },
      characters: {
        search: '',
        roleFilter: 'all',
        activeCharId: 'c-shenzhou',
        items: [
          {
            id: 'c-shenzhou',
            name: '沈舟',
            aliases: ['阿舟'],
            roles: ['主角'],
            summary: '归乡调查失踪父亲下落的年轻气象员，对声音与气压变化极为敏感。',
            attrs: [
              { key: '年龄', value: '26' },
              { key: '执念', value: '第四声船鸣的真相' },
              { key: '随身物', value: '停走的表与旧潮汐表' },
            ],
            notes: '幼年曾随父亲在北岬灯塔过夜，自父亲失踪后离开雾港十年。\n\n此次返乡表面是接母亲进城，实则为了核对那封没有寄件人的来信。',
            previewMode: false,
            inGraph: true,
            pos: { x: 180, y: 185 },
          },
          {
            id: 'c-mother',
            name: '林素',
            aliases: ['母亲'],
            roles: ['重要配角'],
            summary: '独居雾港二十年的守密人，极力阻止儿子靠近旧灯塔。',
            attrs: [
              { key: '习惯', value: '紧张时摩挲旧围巾' },
              { key: '态度', value: '回避谈论二十年前清晨' },
            ],
            notes: '表面脆弱顺从，实际上掌握着父亲离港前一晚的最后去向，刻意烧毁了部分航运留档。',
            previewMode: false,
            inGraph: true,
            pos: { x: 465, y: 95 },
          },
          {
            id: 'c-father',
            name: '沈明远',
            aliases: ['父亲'],
            roles: ['核心线索'],
            summary: '二十年前乘雾离港的前任灯塔守望者，至今生死未卜。',
            attrs: [
              { key: '身份', value: '北岬灯塔末任守塔人' },
              { key: '去向', value: '大雾清晨后失踪' },
            ],
            notes: '失踪前最后一周曾连续记录四次异常船鸣，并在潮汐表背面留下暗语。',
            previewMode: false,
            inGraph: true,
            pos: { x: 465, y: 295 },
          },
          {
            id: 'c-raincoat',
            name: '穿雨衣的人',
            aliases: ['深色雨衣', '寄信人'],
            roles: ['神秘人物'],
            summary: '在第三声船鸣后现身街角、手持无址信件的陌生访客。',
            attrs: [
              { key: '衣着', value: '旧式深色油布雨衣' },
              { key: '动机', value: '确认沈舟是否听见船鸣' },
            ],
            notes: '二十年前曾受沈明远所托保管半张海图，仅在浓雾起时现身雾港老街。',
            previewMode: false,
            inGraph: true,
            pos: { x: 180, y: 375 },
          },
          {
            id: 'c-chen',
            name: '老陈',
            aliases: ['陈伯'],
            roles: ['配角'],
            summary: '仍在南码头木屋修补旧航图的退休领航员。',
            attrs: [
              { key: '据点', value: '南码头三号木屋' },
            ],
            notes: '记忆力时好时坏，但记得二十年前每一艘进出雾港船只的汽笛音色。',
            previewMode: false,
            inGraph: false,
            pos: { x: 690, y: 200 },
          },
        ],
        edges: [
          { id: 'e-1', from: 'c-shenzhou', to: 'c-mother', label: '母子 · 互相隐瞒', bidirectional: true, note: '表面平静，各自藏着半段真相' },
          { id: 'e-2', from: 'c-shenzhou', to: 'c-father', label: '追寻下落', bidirectional: false, note: '贯穿全书主线动机' },
          { id: 'e-3', from: 'c-mother', to: 'c-father', label: '守候与封口', bidirectional: false, note: '' },
          { id: 'e-4', from: 'c-raincoat', to: 'c-shenzhou', label: '递送无址信件', bidirectional: false, note: '第5章街角初次现身' },
          { id: 'e-5', from: 'c-raincoat', to: 'c-father', label: '二十年前旧识', bidirectional: true, note: '同船幸存者' },
        ],
        graphView: { scale: 1, tx: 30, ty: 20 },
      },
      plot: {
        masterOutline: '# 雾港来信 · 全书总纲\n\n**核心命题**：有些离开不是为了逃走，而是为了把某段被抹掉的航程带回岸上。\n\n## 第一阶段：归港与异响\n沈舟收到没有地址的牛皮纸信返回雾港，在大雾夜接连听见三声船鸣。母亲极力阻拦他靠近北岬旧灯塔，而街角出现了手持相同信封的神秘人。\n\n## 第二阶段：潮汐表背面的航线\n沈舟从南码头老陈处拼接出二十年前大雾封港夜的真实航运调度，发现当年失踪的不止父亲一艘引航艇。\n\n## 第三阶段：第四声船鸣\n浓雾最盛的秋分夜，旧灯塔重新亮起冷光，所有人物在防波堤尽头汇合，揭开二十年前那封未能投递之信的真正收件人。',
        masterPreviewMode: false,
        beats: [
          {
            id: 'b-1',
            title: '第一阶段 · 返乡与雨夜来客',
            body: '交代雾港潮湿压抑的日常氛围，通过无址信件与停走的手表确立「二十年前」的时间锚点。',
            done: true,
          },
          {
            id: 'b-2',
            title: '第二阶段 · 三声船鸣与街角寄信人',
            body: '第5章核心转折：母亲的阻拦与街角穿雨衣者的现身形成张力，引出旧潮汐表编号线索。',
            done: true,
          },
          {
            id: 'b-3',
            title: '第三阶段 · 潜入北岬旧灯塔',
            body: '沈舟绕开母亲独自登塔，在值班室暗格找到父亲撕下的半页日志与铜钟录音带。',
            done: false,
          },
          {
            id: 'b-4',
            title: '第四阶段 · 第四声响起时',
            body: '秋分大雾封港，海面响起第四声船鸣，揭示寄信人与父亲当年置换身份的秘密。',
            done: false,
          },
        ],
        activeTrackId: 'tl-main',
        tracks: [
          {
            id: 'tl-main',
            name: '主线时间轴',
            events: [
              { id: 'ev-1', time: '9月1日 夜', title: '沈舟乘末班渡轮回到雾港', desc: '携带那封没有邮戳与寄件地址的旧信。' },
              { id: 'ev-2', time: '9月2日 黎明', title: '第三声船鸣响起，水杯震动', desc: '母亲首次显露慌张，严禁沈舟靠近北岬灯塔。' },
              { id: 'ev-3', time: '9月2日 上午', title: '街角穿雨衣的人现身', desc: '手持印有作废潮汐表编号的信封望向二楼窗口。' },
              { id: 'ev-4', time: '当夜 涨潮时', title: '南码头木屋核对旧航图', desc: '老陈辨认出二十年前同一声号的汽笛记录。' },
            ],
          },
          {
            id: 'tl-past',
            name: '二十年前回忆轴',
            events: [
              { id: 'ev-p1', time: '二十年前 秋分夜', title: '百年罕见浓雾封锁雾港', desc: '外海商船失去信标，北岬灯塔电源意外中断。' },
              { id: 'ev-p2', time: '次日 清晨五时', title: '沈明远乘引航艇独自出海', desc: '临行前将半张潮汐表交给码头上的同伴。' },
              { id: 'ev-p3', time: '七日后', title: '港口官方注销航线与灯塔', desc: '林素封存值班日志，对外宣称船毁人亡。' },
            ],
          },
          {
            id: 'tl-sender',
            name: '寄信人视角轴',
            events: [
              { id: 'ev-s1', time: '8月20日', title: '寄出没有地址的牛皮纸信', desc: '委托旧邮路转交至沈舟工作的气象站。' },
              { id: 'ev-s2', time: '9月2日 清晨', title: '在街角等待窗口亮灯', desc: '确认沈舟听见第三声船鸣后才准备交付第二封信。' },
            ],
          },
        ],
      },
    };
  }

  function loadState() {
    const fallback = createInitialState();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.studio && parsed.world && parsed.characters && parsed.plot) {
        // 屏内安全回落：防止历史悬浮窗坐标超出当前视口
        const rect = parsed.studio.floatRect || fallback.studio.floatRect;
        rect.w = Math.max(520, Math.min(rect.w, window.innerWidth - 24));
        rect.h = Math.max(400, Math.min(rect.h, window.innerHeight - 24));
        rect.x = Math.max(12, Math.min(rect.x, window.innerWidth - Math.min(rect.w, 260)));
        rect.y = Math.max(12, Math.min(rect.y, window.innerHeight - 100));
        parsed.studio.floatRect = rect;
        return parsed;
      }
    } catch {
      // 忽略损坏的本地缓存
    }
    return fallback;
  }

  let state = loadState();
  let saveTimer = null;
  let preFocusStudioOpen = null;
  let hoverDebounceTimer = null;
  let hoverLeaveTimer = null;
  let currentHoverTarget = null;
  let connectSourceCharId = null;
  let activeEdgePopoverId = null;

  // ---------- 工具函数 ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function uid(prefix) {
    return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderSimpleMarkdown(md) {
    const lines = String(md || '').split('\n');
    let html = '';
    let inList = false;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        if (inList) { html += '</ul>'; inList = false; }
        continue;
      }
      if (line.startsWith('- ')) {
        if (!inList) { html += '<ul>'; inList = true; }
        html += `<li>${formatInlineMd(line.slice(2))}</li>`;
        continue;
      }
      if (inList) { html += '</ul>'; inList = false; }
      if (line.startsWith('### ')) {
        html += `<h3>${formatInlineMd(line.slice(4))}</h3>`;
      } else if (line.startsWith('## ')) {
        html += `<h2>${formatInlineMd(line.slice(3))}</h2>`;
      } else if (line.startsWith('# ')) {
        html += `<h1>${formatInlineMd(line.slice(2))}</h1>`;
      } else if (line.startsWith('> ')) {
        html += `<blockquote>${formatInlineMd(line.slice(2))}</blockquote>`;
      } else {
        html += `<p>${formatInlineMd(line)}</p>`;
      }
    }
    if (inList) html += '</ul>';
    return html || '<p class="empty-state">暂无内容</p>';
  }

  function formatInlineMd(text) {
    return escapeHtml(text)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`(.+?)`/g, '<code>$1</code>');
  }

  function markSaving() {
    const pill = $('#autosavePill');
    if (pill) {
      pill.dataset.state = 'saving';
      pill.querySelector('.autosave-text').textContent = '保存中…';
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        // 忽略配额限制
      }
      if (pill) {
        pill.dataset.state = 'saved';
        pill.querySelector('.autosave-text').textContent = '已保存';
      }
    }, 320);
  }

  function showToast(msg) {
    const container = $('#toastContainer');
    const el = document.createElement('div');
    el.className = 'toast-item';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }

  function plainSummary(text, max = 64) {
    const clean = String(text || '').replace(/[#>*`\-]/g, '').replace(/\s+/g, ' ').trim();
    if (!clean) return '暂无简介';
    return clean.length > max ? `${clean.slice(0, max)}…` : clean;
  }

  // ---------- 主题系统 ----------
  function applyTheme(themeId, animate = false) {
    state.theme = themeId;
    const html = document.documentElement;
    if (animate) {
      html.classList.add('theme-transitioning');
      setTimeout(() => html.classList.remove('theme-transitioning'), 220);
    }
    html.dataset.theme = themeId;
    renderThemePopover();
    markSaving();
  }

  function renderThemePopover() {
    const pop = $('#themePopover');
    pop.innerHTML = THEMES.map((group) => `
      <div class="theme-group">
        <div class="theme-group-label">${group.group}</div>
        <div class="theme-grid">
          ${group.items.map((t) => `
            <button type="button" class="theme-card ${t.id === state.theme ? 'active' : ''}" data-theme-id="${t.id}" role="menuitemradio" aria-checked="${t.id === state.theme}">
              <div class="theme-swatch" style="background:${t.bg}; box-shadow: inset 0 0 0 1px rgba(128,128,128,0.22);">
                <span class="theme-swatch-dot" style="background:${t.accent};"></span>
                <span class="theme-swatch-line" style="width:74%; background:${t.fg}; opacity:0.65;"></span>
                <span class="theme-swatch-line" style="width:95%; background:${t.fg}; opacity:0.28;"></span>
                <span class="theme-swatch-line" style="width:62%; background:${t.dialogue}; opacity:0.85;"></span>
              </div>
              <span>${t.label}</span>
            </button>
          `).join('')}
        </div>
      </div>
    `).join('');
  }

  // ---------- 设定台三态宿主 & 专注模式 ----------
  function clampFloatRect(rect) {
    const minW = 520;
    const minH = 400;
    const w = Math.max(minW, Math.min(rect.w, window.innerWidth - 24));
    const h = Math.max(minH, Math.min(rect.h, window.innerHeight - 24));
    const x = Math.max(8, Math.min(rect.x, window.innerWidth - w - 8));
    const y = Math.max(8, Math.min(rect.y, window.innerHeight - h - 8));
    return { x, y, w, h };
  }

  function syncStudioContainer() {
    const studio = $('#studioWindow');
    const floatingLayer = $('#studioFloatingLayer');
    const inlineSlot = $('#studioInlineSlot');
    const resizer = $('#splitResizer');
    const stage = $('#stage');
    const editorPane = $('#editorPane');
    const toggleBtn = $('#studioToggleBtn');
    const pinBtn = $('#pinToggleBtn');
    const maxBtn = $('#maximizeToggleBtn');

    const { open, mode, dockSide, dockWidthPct, pinned, floatRect } = state.studio;
    const effectiveOpen = open && !state.focusMode;

    toggleBtn.setAttribute('aria-pressed', String(open));
    studio.hidden = !effectiveOpen;
    studio.dataset.mode = mode;
    studio.dataset.pinned = String(pinned);
    stage.dataset.dockSide = dockSide;

    pinBtn.hidden = mode !== 'floating';
    pinBtn.setAttribute('aria-pressed', String(pinned));
    pinBtn.classList.toggle('active', pinned);

    const isFull = mode === 'fullscreen';
    maxBtn.title = isFull ? '还原窗口' : '独占主画布';
    maxBtn.setAttribute('aria-label', isFull ? '还原窗口' : '独占主画布');
    maxBtn.querySelector('use')?.setAttribute('href', isFull ? '#i-restore-win' : '#i-maximize');

    if (!effectiveOpen) {
      inlineSlot.hidden = true;
      resizer.hidden = true;
      editorPane.hidden = false;
      return;
    }

    if (mode === 'floating') {
      inlineSlot.hidden = true;
      inlineSlot.classList.remove('fullscreen-slot');
      resizer.hidden = true;
      editorPane.hidden = false;
      if (studio.parentElement !== floatingLayer) floatingLayer.appendChild(studio);
      const safe = clampFloatRect(floatRect);
      state.studio.floatRect = safe;
      studio.style.left = `${safe.x}px`;
      studio.style.top = `${safe.y}px`;
      studio.style.width = `${safe.w}px`;
      studio.style.height = `${safe.h}px`;
    } else if (mode === 'docked') {
      studio.style.left = '';
      studio.style.top = '';
      studio.style.width = '';
      studio.style.height = '';
      if (studio.parentElement !== inlineSlot) inlineSlot.appendChild(studio);
      inlineSlot.hidden = false;
      inlineSlot.classList.remove('fullscreen-slot');
      inlineSlot.style.flexBasis = `${dockWidthPct}%`;
      resizer.hidden = false;
      editorPane.hidden = false;
    } else {
      // fullscreen 独占主画布
      studio.style.left = '';
      studio.style.top = '';
      studio.style.width = '';
      studio.style.height = '';
      if (studio.parentElement !== inlineSlot) inlineSlot.appendChild(studio);
      inlineSlot.hidden = false;
      inlineSlot.classList.add('fullscreen-slot');
      inlineSlot.style.flexBasis = '100%';
      resizer.hidden = true;
      editorPane.hidden = true;
    }

    // 切到关系网时确保尺寸正确
    if (state.studio.activeTab === 'character' && state.studio.charSub === 'graph') {
      requestAnimationFrame(renderGraph);
    }
  }

  function syncFocusModeUI() {
    const app = $('#app');
    app.dataset.focus = String(state.focusMode);
    $('#focusExitBtn').hidden = !state.focusMode;
    hideHoverCard();
    hideQuickBar();
    syncStudioContainer();
    renderEditorContent();
  }

  function toggleFocusMode(next) {
    const target = typeof next === 'boolean' ? next : !state.focusMode;
    if (target === state.focusMode) return;
    if (target) {
      preFocusStudioOpen = state.studio.open;
    } else if (preFocusStudioOpen !== null) {
      state.studio.open = preFocusStudioOpen;
      preFocusStudioOpen = null;
    }
    state.focusMode = target;
    syncFocusModeUI();
  }

  function switchStudioTab(tab) {
    state.studio.activeTab = tab;
    $$('.studio-tab').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $$('.tab-panel').forEach((panel) => {
      const active = panel.id === `panel-${tab}`;
      panel.classList.toggle('active', active);
      panel.hidden = !active;
    });
    if (tab === 'character' && state.studio.charSub === 'graph') {
      requestAnimationFrame(renderGraph);
    }
    markSaving();
  }

  function openStudioAt(tab, options = {}) {
    state.studio.open = true;
    if (options.charSub) {
      state.studio.charSub = options.charSub;
      syncCharSubview();
    }
    if (options.plotSub) {
      state.studio.plotSub = options.plotSub;
      syncPlotSubview();
    }
    switchStudioTab(tab);
    syncStudioContainer();
  }

  // ---------- 正文词条识别与选区一键收录 ----------
  function buildEntityDictionary() {
    const list = [];
    const catMap = new Map(state.world.categories.map((c) => [c.id, c.name]));

    for (const entry of state.world.entries) {
      const terms = [entry.name, ...entry.aliases].map((t) => t.trim()).filter(Boolean);
      for (const term of terms) {
        list.push({
          term,
          kind: 'world',
          id: entry.id,
          title: entry.name,
          badge: catMap.get(entry.categoryId) || '世界书',
          aliases: entry.aliases,
          summary: plainSummary(entry.body, 66),
        });
      }
    }

    for (const ch of state.characters.items) {
      const terms = [ch.name, ...ch.aliases].map((t) => t.trim()).filter(Boolean);
      for (const term of terms) {
        list.push({
          term,
          kind: 'character',
          id: ch.id,
          title: ch.name,
          badge: ch.roles[0] || '人物卡',
          aliases: ch.aliases,
          summary: ch.summary || plainSummary(ch.notes, 66),
        });
      }
    }

    // 优先匹配更长的词条
    list.sort((a, b) => b.term.length - a.term.length);
    return list;
  }

  function renderParagraphWithEntities(text, dict) {
    if (!state.entityHighlight || state.focusMode || !dict.length) {
      return escapeHtml(text);
    }

    const matches = [];
    const occupied = new Array(text.length).fill(false);

    for (const item of dict) {
      let start = 0;
      while (start < text.length) {
        const idx = text.indexOf(item.term, start);
        if (idx === -1) break;
        const end = idx + item.term.length;
        let overlap = false;
        for (let i = idx; i < end; i++) {
          if (occupied[i]) { overlap = true; break; }
        }
        if (!overlap) {
          for (let i = idx; i < end; i++) occupied[i] = true;
          matches.push({ idx, end, item, raw: text.slice(idx, end) });
        }
        start = idx + item.term.length;
      }
    }

    matches.sort((a, b) => a.idx - b.idx);
    let out = '';
    let cursor = 0;
    for (const m of matches) {
      if (m.idx > cursor) out += escapeHtml(text.slice(cursor, m.idx));
      out += `<span class="entity-hit" data-kind="${m.item.kind}" data-entity-id="${m.item.id}">${escapeHtml(m.raw)}</span>`;
      cursor = m.end;
    }
    if (cursor < text.length) out += escapeHtml(text.slice(cursor));
    return out;
  }

  function renderEditorContent() {
    const editor = $('#editorContent');
    if (document.activeElement === editor) return; // 用户正在输入时不打断光标
    const dict = buildEntityDictionary();
    editor.innerHTML = state.chapterParagraphs
      .map((p) => `<p>${renderParagraphWithEntities(p, dict)}</p>`)
      .join('');
    updateWordStat();
  }

  function syncEditorParagraphsFromDom() {
    const editor = $('#editorContent');
    const paragraphs = $$('p', editor).map((p) => p.textContent || '');
    if (paragraphs.length) {
      state.chapterParagraphs = paragraphs;
    } else {
      state.chapterParagraphs = (editor.innerText || '').split('\n').filter((x) => x.length > 0);
    }
    updateWordStat();
  }

  function updateWordStat() {
    const total = state.chapterParagraphs.join('').replace(/\s/g, '').length;
    $('#chapterWordStat').textContent = `正文 ${total} 字`;
  }

  function findEntityInfo(kind, id) {
    if (kind === 'world') {
      const entry = state.world.entries.find((e) => e.id === id);
      if (!entry) return null;
      const cat = state.world.categories.find((c) => c.id === entry.categoryId);
      return {
        kind: 'world',
        id: entry.id,
        title: entry.name,
        badge: cat ? cat.name : '世界书',
        aliases: entry.aliases,
        summary: plainSummary(entry.body, 72),
      };
    }
    const ch = state.characters.items.find((c) => c.id === id);
    if (!ch) return null;
    return {
      kind: 'character',
      id: ch.id,
      title: ch.name,
      badge: ch.roles[0] || '人物卡',
      aliases: ch.aliases,
      summary: ch.summary || plainSummary(ch.notes, 72),
    };
  }

  function showHoverCardFor(spanEl) {
    if (state.focusMode || !state.entityHighlight) return;
    const info = findEntityInfo(spanEl.dataset.kind, spanEl.dataset.entityId);
    if (!info) return;

    currentHoverTarget = info;
    const card = $('#entityHoverCard');
    card.innerHTML = `
      <div class="hover-card-head">
        <span class="hover-card-title">${escapeHtml(info.title)}</span>
        <span class="hover-card-badge">${escapeHtml(info.badge)}</span>
      </div>
      ${info.aliases.length ? `<div class="hover-card-alias">别名：${escapeHtml(info.aliases.join('、'))}</div>` : ''}
      <p class="hover-card-summary">${escapeHtml(info.summary)}</p>
      <div class="hover-card-foot">
        <button type="button" class="mini-btn primary" id="hoverJumpBtn">在设定台查看详情</button>
      </div>
    `;
    card.hidden = false;

    const rect = spanEl.getBoundingClientRect();
    const cardW = 288;
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - cardW - 12));
    const top = rect.bottom + 140 > window.innerHeight ? rect.top - card.offsetHeight - 8 : rect.bottom + 8;
    card.style.left = `${left}px`;
    card.style.top = `${Math.max(12, top)}px`;

    $('#hoverJumpBtn', card).addEventListener('click', () => {
      hideHoverCard();
      if (info.kind === 'world') {
        state.world.activeCategoryId = 'all';
        state.world.activeEntryId = info.id;
        openStudioAt('world');
        renderWorldAll({ focusMobileDetail: true });
      } else {
        state.characters.activeCharId = info.id;
        openStudioAt('character', { charSub: 'profiles' });
        renderCharAll({ focusMobileDetail: true });
      }
    });
  }

  function hideHoverCard() {
    clearTimeout(hoverDebounceTimer);
    clearTimeout(hoverLeaveTimer);
    $('#entityHoverCard').hidden = true;
    currentHoverTarget = null;
  }

  let pendingSelectedText = '';

  function hideQuickBar() {
    $('#selectionQuickBar').hidden = true;
    pendingSelectedText = '';
  }

  function checkEditorSelection() {
    if (state.focusMode) return hideQuickBar();
    const sel = window.getSelection();
    const editor = $('#editorContent');
    if (!sel || sel.isCollapsed || !sel.rangeCount) return hideQuickBar();
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return hideQuickBar();

    const text = sel.toString().trim().replace(/\s+/g, '');
    if (!text || text.length > 24) return hideQuickBar();

    pendingSelectedText = text;
    const rect = range.getBoundingClientRect();
    const bar = $('#selectionQuickBar');
    bar.hidden = false;
    const left = Math.max(12, Math.min(rect.left + rect.width / 2 - bar.offsetWidth / 2, window.innerWidth - bar.offsetWidth - 12));
    const top = Math.max(12, rect.top - bar.offsetHeight - 10);
    bar.style.left = `${left}px`;
    bar.style.top = `${top}px`;
  }

  // ---------- 通用二次确认直删弹窗 ----------
  function openConfirmModal({ title, message, warnNote, optionsHtml = '', confirmText = '确认删除', onConfirm }) {
    const backdrop = $('#confirmModalBackdrop');
    $('#confirmModalTitle').textContent = title;
    $('#confirmModalBody').innerHTML = `
      <div>${message}</div>
      ${warnNote ? `<div class="modal-warn-note"><svg class="icon small modal-warn-icon" aria-hidden="true"><use href="#i-alert"/></svg><span>${warnNote}</span></div>` : ''}
      ${optionsHtml}
    `;
    const foot = $('#confirmModalFoot');
    foot.innerHTML = `
      <button type="button" class="btn" id="modalCancelBtn">取消</button>
      <button type="button" class="btn danger" id="modalConfirmBtn">${escapeHtml(confirmText)}</button>
    `;
    backdrop.hidden = false;

    const close = () => { backdrop.hidden = true; };
    $('#modalCancelBtn', foot).addEventListener('click', close);
    $('#confirmModalCloseBtn').onclick = close;
    $('#modalConfirmBtn', foot).addEventListener('click', () => {
      const ok = onConfirm(backdrop);
      if (ok !== false) close();
    });
  }

  // ---------- 通用 Chip 编辑器渲染 ----------
  function renderChipEditor(container, items, placeholder, onChange, chipClass = '') {
    container.innerHTML = `
      ${items.map((item, idx) => `
        <span class="chip ${chipClass}">
          <span>${escapeHtml(item)}</span>
          <button type="button" class="chip-remove" data-remove-idx="${idx}" aria-label="移除">
            <svg class="icon small" style="width:12px;height:12px;"><use href="#i-close"/></svg>
          </button>
        </span>
      `).join('')}
      <input type="text" class="chip-input" placeholder="${items.length ? '' : escapeHtml(placeholder)}" autocomplete="off">
    `;

    $$('[data-remove-idx]', container).forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = items.filter((_, i) => i !== Number(btn.dataset.removeIdx));
        onChange(next);
      });
    });

    const input = $('.chip-input', container);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') {
        e.preventDefault();
        const val = input.value.trim().replace(/,$/, '');
        if (val && !items.includes(val)) {
          onChange([...items, val]);
        } else {
          input.value = '';
        }
      } else if (e.key === 'Backspace' && !input.value && items.length) {
        onChange(items.slice(0, -1));
      }
    });
    input.addEventListener('blur', () => {
      const val = input.value.trim();
      if (val && !items.includes(val)) {
        onChange([...items, val]);
      }
    });
  }

  // ========================================================================
  // 页签一：世界书
  // ========================================================================
  let dragCatId = null;

  function renderWorldCategories() {
    const list = $('#worldCategoryList');
    const total = state.world.entries.length;
    const countMap = new Map();
    for (const e of state.world.entries) {
      countMap.set(e.categoryId, (countMap.get(e.categoryId) || 0) + 1);
    }

    let html = `
      <div class="cat-item ${state.world.activeCategoryId === 'all' ? 'active' : ''}" data-cat-id="all">
        <span class="cat-name">全部词条</span>
        <span class="cat-count">${total}</span>
      </div>
    `;

    for (const cat of state.world.categories) {
      const count = countMap.get(cat.id) || 0;
      const active = state.world.activeCategoryId === cat.id;
      html += `
        <div class="cat-item ${active ? 'active' : ''}" data-cat-id="${cat.id}" draggable="true">
          <span class="cat-grip" title="拖动排序"><svg class="icon small" style="width:12px;height:12px;"><use href="#i-grip"/></svg></span>
          <span class="cat-name">${escapeHtml(cat.name)}</span>
          <span class="cat-count hide-on-hover">${count}</span>
          <span class="cat-actions">
            <button type="button" class="cat-mini-btn" data-rename-cat="${cat.id}" title="重命名"><svg class="icon small" style="width:12px;height:12px;"><use href="#i-edit"/></svg></button>
            <button type="button" class="cat-mini-btn danger" data-del-cat="${cat.id}" title="删除分类"><svg class="icon small" style="width:12px;height:12px;"><use href="#i-trash"/></svg></button>
          </span>
        </div>
      `;
    }
    list.innerHTML = html;

    $$('.cat-item', list).forEach((el) => {
      const catId = el.dataset.catId;
      el.addEventListener('click', (e) => {
        if (e.target.closest('.cat-actions')) return;
        state.world.activeCategoryId = catId;
        renderWorldAll();
      });

      if (catId !== 'all') {
        el.addEventListener('dragstart', () => { dragCatId = catId; });
        el.addEventListener('dragover', (e) => {
          if (dragCatId && dragCatId !== catId) {
            e.preventDefault();
            el.classList.add('drag-over');
          }
        });
        el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
        el.addEventListener('drop', (e) => {
          e.preventDefault();
          el.classList.remove('drag-over');
          if (!dragCatId || dragCatId === catId) return;
          const cats = state.world.categories;
          const from = cats.findIndex((c) => c.id === dragCatId);
          const to = cats.findIndex((c) => c.id === catId);
          if (from !== -1 && to !== -1) {
            const [moved] = cats.splice(from, 1);
            cats.splice(to, 0, moved);
            dragCatId = null;
            renderWorldAll();
            markSaving();
          }
        });
      }
    });

    // 重命名分类
    $$('[data-rename-cat]', list).forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = state.world.categories.find((c) => c.id === btn.dataset.renameCat);
        if (!cat) return;
        const itemEl = btn.closest('.cat-item');
        const nameSpan = $('.cat-name', itemEl);
        const input = document.createElement('input');
        input.type = 'text';
        input.value = cat.name;
        input.style.cssText = 'flex:1;min-width:0;height:22px;padding:0 5px;border:1px solid var(--p-action);border-radius:4px;background:var(--card);font-size:12px;';
        nameSpan.replaceWith(input);
        input.focus();
        input.select();
        const commit = () => {
          const nextName = input.value.trim();
          if (nextName) cat.name = nextName;
          renderWorldAll();
          renderEditorContent();
          markSaving();
        };
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') renderWorldCategories();
        });
        input.addEventListener('blur', commit);
      });
    });

    // 删除分类（非空必须选择迁移或连带删除）
    $$('[data-del-cat]', list).forEach((btn) => {
      btn.addEventListener('click', () => {
        const catId = btn.dataset.delCat;
        const cat = state.world.categories.find((c) => c.id === catId);
        if (!cat) return;
        const affected = state.world.entries.filter((e) => e.categoryId === catId);
        const others = state.world.categories.filter((c) => c.id !== catId);

        if (!others.length && state.world.categories.length <= 1 && affected.length) {
          showToast('至少保留一个分类，或先将词条删除');
          return;
        }

        if (affected.length === 0) {
          openConfirmModal({
            title: '删除空分类',
            message: `确定删除分类「<strong>${escapeHtml(cat.name)}</strong>」？`,
            onConfirm: () => {
              state.world.categories = state.world.categories.filter((c) => c.id !== catId);
              if (state.world.activeCategoryId === catId) state.world.activeCategoryId = 'all';
              renderWorldAll();
              markSaving();
            },
          });
          return;
        }

        const migrateOption = others.length
          ? `<label class="modal-option">
              <input type="radio" name="catDelMode" value="migrate" checked>
              <span>迁移至</span>
              <select id="migrateTargetSelect" class="field-select" style="height:26px;">
                ${others.map((o) => `<option value="${o.id}">${escapeHtml(o.name)}</option>`).join('')}
              </select>
            </label>`
          : '';

        openConfirmModal({
          title: '删除非空分类',
          message: `分类「<strong>${escapeHtml(cat.name)}</strong>」下共有 <strong>${affected.length}</strong> 条词条，请选择处理方式：`,
          optionsHtml: `
            <div class="modal-option-list">
              ${migrateOption}
              <label class="modal-option">
                <input type="radio" name="catDelMode" value="purge" ${others.length ? '' : 'checked'}>
                <span>连同其下 ${affected.length} 条词条一并直接删除</span>
              </label>
            </div>
          `,
          onConfirm: (modal) => {
            const mode = $('input[name="catDelMode"]:checked', modal)?.value;
            if (mode === 'migrate') {
              const targetId = $('#migrateTargetSelect', modal)?.value;
              for (const entry of state.world.entries) {
                if (entry.categoryId === catId) entry.categoryId = targetId;
              }
            } else {
              state.world.entries = state.world.entries.filter((e) => e.categoryId !== catId);
            }
            state.world.categories = state.world.categories.filter((c) => c.id !== catId);
            if (state.world.activeCategoryId === catId) state.world.activeCategoryId = 'all';
            if (!state.world.entries.some((e) => e.id === state.world.activeEntryId)) {
              state.world.activeEntryId = state.world.entries[0]?.id || null;
            }
            renderWorldAll();
            renderEditorContent();
            markSaving();
          },
        });
      });
    });
  }

  function getFilteredWorldEntries() {
    const q = state.world.search.trim().toLowerCase();
    return state.world.entries.filter((e) => {
      if (state.world.activeCategoryId !== 'all' && e.categoryId !== state.world.activeCategoryId) {
        return false;
      }
      if (!q) return true;
      const hay = [e.name, ...e.aliases, ...e.tags, e.body].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }

  function renderWorldEntries() {
    const list = $('#worldEntryList');
    const catMap = new Map(state.world.categories.map((c) => [c.id, c.name]));
    const filtered = getFilteredWorldEntries();
    $('#worldEntryCountLabel').textContent = `词条 (${filtered.length})`;

    if (!filtered.length) {
      list.innerHTML = '<div class="empty-state">暂无匹配词条</div>';
      return;
    }

    list.innerHTML = filtered.map((e) => `
      <button type="button" class="entry-item ${e.id === state.world.activeEntryId ? 'active' : ''}" data-entry-id="${e.id}">
        <div class="entry-item-top">
          <span class="entry-item-title">${escapeHtml(e.name || '未命名词条')}</span>
          <span class="entry-item-badge">${escapeHtml(catMap.get(e.categoryId) || '未分类')}</span>
        </div>
        <div class="entry-item-sub">${escapeHtml(plainSummary(e.body, 36))}</div>
      </button>
    `).join('');

    $$('.entry-item', list).forEach((btn) => {
      btn.addEventListener('click', () => {
        state.world.activeEntryId = btn.dataset.entryId;
        $('#worldLayout').dataset.mobileView = 'detail';
        renderWorldEntries();
        renderWorldDetail();
      });
    });
  }

  function renderWorldDetail() {
    const pane = $('#worldDetailPane');
    const entry = state.world.entries.find((e) => e.id === state.world.activeEntryId);
    if (!entry) {
      pane.innerHTML = '<div class="empty-state">选择或新建一条世界书词条</div>';
      return;
    }

    pane.innerHTML = `
      <div class="detail-back-bar">
        <button type="button" class="mini-btn" id="worldBackToListBtn">
          <svg class="icon small"><use href="#i-arrow-left"/></svg>
          <span>返回词条列表</span>
        </button>
      </div>
      <div class="detail-head">
        <input type="text" class="detail-title-input" id="worldNameInput" value="${escapeHtml(entry.name)}" placeholder="词条名称" autocomplete="off">
        <div class="detail-head-tools">
          <select class="field-select" id="worldCategorySelect" aria-label="所属分类">
            ${state.world.categories.map((c) => `<option value="${c.id}" ${c.id === entry.categoryId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <button type="button" class="icon-btn danger" id="deleteWorldEntryBtn" title="删除词条" aria-label="删除词条">
            <svg class="icon small"><use href="#i-trash"/></svg>
          </button>
        </div>
      </div>

      <div class="meta-rows">
        <div class="meta-row">
          <span class="meta-label">别名 / 简称</span>
          <div class="chip-editor" id="worldAliasChips"></div>
        </div>
        <div class="meta-row">
          <span class="meta-label">标签</span>
          <div class="chip-editor" id="worldTagChips"></div>
        </div>
      </div>

      <div class="md-section-head">
        <h4>正文描述</h4>
        <button type="button" class="mini-btn" id="toggleWorldMdBtn">${entry.previewMode ? '编辑' : '预览'}</button>
      </div>
      <div id="worldBodyWrap"></div>
    `;

    $('#worldBackToListBtn', pane)?.addEventListener('click', () => {
      $('#worldLayout').dataset.mobileView = 'list';
    });

    $('#worldNameInput', pane).addEventListener('input', (e) => {
      entry.name = e.target.value;
      renderWorldEntries();
      renderEditorContent();
      markSaving();
    });

    $('#worldCategorySelect', pane).addEventListener('change', (e) => {
      entry.categoryId = e.target.value;
      renderWorldCategories();
      renderWorldEntries();
      markSaving();
    });

    $('#deleteWorldEntryBtn', pane).addEventListener('click', () => {
      openConfirmModal({
        title: '删除词条',
        message: `确定直接删除世界书词条「<strong>${escapeHtml(entry.name || '未命名词条')}</strong>」？`,
        onConfirm: () => {
          state.world.entries = state.world.entries.filter((x) => x.id !== entry.id);
          state.world.activeEntryId = getFilteredWorldEntries()[0]?.id || state.world.entries[0]?.id || null;
          $('#worldLayout').dataset.mobileView = 'list';
          renderWorldAll();
          renderEditorContent();
          markSaving();
        },
      });
    });

    renderChipEditor($('#worldAliasChips', pane), entry.aliases, '输入后回车添加别名', (next) => {
      entry.aliases = next;
      renderWorldDetail();
      renderEditorContent();
      markSaving();
    });

    renderChipEditor($('#worldTagChips', pane), entry.tags, '输入后回车添加标签', (next) => {
      entry.tags = next;
      renderWorldDetail();
      markSaving();
    }, 'neutral');

    const bodyWrap = $('#worldBodyWrap', pane);
    if (entry.previewMode) {
      bodyWrap.innerHTML = `<div class="md-preview">${renderSimpleMarkdown(entry.body)}</div>`;
    } else {
      bodyWrap.innerHTML = `<textarea class="md-textarea" id="worldBodyTextarea" placeholder="支持 Markdown 自由书写...">${escapeHtml(entry.body)}</textarea>`;
      $('#worldBodyTextarea', bodyWrap).addEventListener('input', (e) => {
        entry.body = e.target.value;
        renderWorldEntries();
        markSaving();
      });
    }

    $('#toggleWorldMdBtn', pane).addEventListener('click', () => {
      entry.previewMode = !entry.previewMode;
      renderWorldDetail();
    });
  }

  function renderWorldAll(options = {}) {
    if (options.focusMobileDetail) {
      $('#worldLayout').dataset.mobileView = 'detail';
    }
    renderWorldCategories();
    renderWorldEntries();
    renderWorldDetail();
  }

  function createNewWorldEntry(prefillName = '') {
    const catId = state.world.activeCategoryId !== 'all'
      ? state.world.activeCategoryId
      : (state.world.categories[0]?.id || 'cat-place');
    const created = {
      id: uid('w'),
      categoryId: catId,
      name: prefillName,
      aliases: [],
      tags: [],
      body: '',
      previewMode: false,
    };
    state.world.entries.unshift(created);
    state.world.activeEntryId = created.id;
    renderWorldAll({ focusMobileDetail: true });
    renderEditorContent();
    markSaving();
    setTimeout(() => $('#worldNameInput')?.focus(), 30);
  }

  // ========================================================================
  // 页签二：人物卡 & 轻量关系网画布
  // ========================================================================
  function syncCharSubview() {
    const sub = state.studio.charSub;
    $$('[data-char-sub]').forEach((btn) => {
      const active = btn.dataset.charSub === sub;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('#charProfilesView').hidden = sub !== 'profiles';
    $('#charProfilesView').classList.toggle('active', sub === 'profiles');
    $('#charGraphView').hidden = sub !== 'graph';
    $('#charGraphView').classList.toggle('active', sub === 'graph');

    renderCharSubActions();
    if (sub === 'graph') {
      requestAnimationFrame(renderGraph);
    }
  }

  function renderCharSubActions() {
    const host = $('#charSubActions');
    if (state.studio.charSub !== 'graph') {
      host.innerHTML = '';
      return;
    }
    const offGraph = state.characters.items.filter((c) => !c.inGraph);
    host.innerHTML = `
      <select class="field-select" id="addGraphCharSelect" aria-label="添加人物到画布" ${offGraph.length ? '' : 'disabled'}>
        <option value="">${offGraph.length ? '+ 添加人物到画布…' : '已全部在画布中'}</option>
        ${offGraph.map((c) => `<option value="${c.id}">${escapeHtml(c.name || '未命名')}</option>`).join('')}
      </select>
      <button type="button" class="mini-btn ${connectSourceCharId ? 'primary' : ''}" id="toggleConnectModeBtn">
        <svg class="icon small"><use href="#i-link"/></svg>
        <span>${connectSourceCharId ? '取消连线' : '连线'}</span>
      </button>
    `;

    $('#addGraphCharSelect', host)?.addEventListener('change', (e) => {
      const id = e.target.value;
      const ch = state.characters.items.find((c) => c.id === id);
      if (!ch) return;
      const vp = $('#graphViewport');
      const gv = state.characters.graphView;
      ch.inGraph = true;
      ch.pos = {
        x: Math.round(((vp.clientWidth / 2 - gv.tx) / gv.scale) - 84),
        y: Math.round(((vp.clientHeight / 2 - gv.ty) / gv.scale) - 36),
      };
      renderGraph();
      renderCharSubActions();
      markSaving();
    });

    $('#toggleConnectModeBtn', host)?.addEventListener('click', () => {
      if (connectSourceCharId) {
        connectSourceCharId = null;
      } else {
        const first = state.characters.items.find((c) => c.inGraph);
        if (!first) { showToast('画布中暂无人物节点'); return; }
        connectSourceCharId = '__pick__';
      }
      renderGraph();
      renderCharSubActions();
    });
  }

  function renderCharFilters() {
    const host = $('#charRoleFilters');
    const roles = Array.from(new Set(state.characters.items.flatMap((c) => c.roles))).filter(Boolean);
    if (state.characters.roleFilter !== 'all' && !roles.includes(state.characters.roleFilter)) {
      state.characters.roleFilter = 'all';
    }
    host.innerHTML = `
      <button type="button" class="filter-pill ${state.characters.roleFilter === 'all' ? 'active' : ''}" data-role="all">全部</button>
      ${roles.map((r) => `
        <button type="button" class="filter-pill ${state.characters.roleFilter === r ? 'active' : ''}" data-role="${escapeHtml(r)}">${escapeHtml(r)}</button>
      `).join('')}
    `;
    $$('.filter-pill', host).forEach((btn) => {
      btn.addEventListener('click', () => {
        state.characters.roleFilter = btn.dataset.role;
        renderCharFilters();
        renderCharList();
      });
    });
  }

  function getFilteredChars() {
    const q = state.characters.search.trim().toLowerCase();
    return state.characters.items.filter((c) => {
      if (state.characters.roleFilter !== 'all' && !c.roles.includes(state.characters.roleFilter)) {
        return false;
      }
      if (!q) return true;
      const hay = [c.name, ...c.aliases, ...c.roles, c.summary, c.notes].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }

  function renderCharList() {
    const list = $('#charList');
    const filtered = getFilteredChars();
    $('#charCountLabel').textContent = `人物 (${filtered.length})`;

    if (!filtered.length) {
      list.innerHTML = '<div class="empty-state">暂无匹配人物</div>';
      return;
    }

    list.innerHTML = filtered.map((c) => `
      <button type="button" class="entry-item ${c.id === state.characters.activeCharId ? 'active' : ''}" data-char-id="${c.id}">
        <div class="entry-item-top">
          <span class="entry-item-title">${escapeHtml(c.name || '未命名人物')}</span>
          ${c.roles[0] ? `<span class="entry-item-badge">${escapeHtml(c.roles[0])}</span>` : ''}
        </div>
        <div class="entry-item-sub">${escapeHtml(c.summary || '暂无一句话概括')}</div>
      </button>
    `).join('');

    $$('.entry-item', list).forEach((btn) => {
      btn.addEventListener('click', () => {
        state.characters.activeCharId = btn.dataset.charId;
        $('#charLayout').dataset.mobileView = 'detail';
        renderCharList();
        renderCharDetail();
      });
    });
  }

  function renderCharDetail() {
    const pane = $('#charDetailPane');
    const ch = state.characters.items.find((c) => c.id === state.characters.activeCharId);
    if (!ch) {
      pane.innerHTML = '<div class="empty-state">选择或新建一张人物卡</div>';
      return;
    }

    pane.innerHTML = `
      <div class="detail-back-bar">
        <button type="button" class="mini-btn" id="charBackToListBtn">
          <svg class="icon small"><use href="#i-arrow-left"/></svg>
          <span>返回人物列表</span>
        </button>
      </div>
      <div class="detail-head">
        <input type="text" class="detail-title-input" id="charNameInput" value="${escapeHtml(ch.name)}" placeholder="人物姓名" autocomplete="off">
        <div class="detail-head-tools">
          <button type="button" class="icon-btn danger" id="deleteCharBtn" title="删除人物卡" aria-label="删除人物卡">
            <svg class="icon small"><use href="#i-trash"/></svg>
          </button>
        </div>
      </div>

      <div class="meta-rows">
        <div class="meta-row">
          <span class="meta-label">别名 / 称谓</span>
          <div class="chip-editor" id="charAliasChips"></div>
        </div>
        <div class="meta-row">
          <span class="meta-label">定位标签</span>
          <div class="chip-editor" id="charRoleChips"></div>
        </div>
        <div class="meta-row">
          <span class="meta-label">一句话概括</span>
          <input type="text" class="line-input" id="charSummaryInput" value="${escapeHtml(ch.summary)}" placeholder="用于列表预览与正文悬停速览" autocomplete="off">
        </div>
      </div>

      <div class="attrs-box">
        <div class="md-section-head">
          <h4>自选属性</h4>
          <button type="button" class="mini-btn" id="addCharAttrBtn">
            <svg class="icon small"><use href="#i-plus"/></svg>
            <span>添加属性</span>
          </button>
        </div>
        <div class="attrs-list" id="charAttrsList"></div>
      </div>

      <div class="md-section-head">
        <h4>人物详情笔记</h4>
        <button type="button" class="mini-btn" id="toggleCharMdBtn">${ch.previewMode ? '编辑' : '预览'}</button>
      </div>
      <div id="charNotesWrap"></div>
    `;

    $('#charBackToListBtn', pane)?.addEventListener('click', () => {
      $('#charLayout').dataset.mobileView = 'list';
    });

    $('#charNameInput', pane).addEventListener('input', (e) => {
      ch.name = e.target.value;
      renderCharList();
      renderEditorContent();
      markSaving();
    });

    $('#charSummaryInput', pane).addEventListener('input', (e) => {
      ch.summary = e.target.value;
      renderCharList();
      markSaving();
    });

    $('#deleteCharBtn', pane).addEventListener('click', () => {
      const relatedEdges = state.characters.edges.filter((e) => e.from === ch.id || e.to === ch.id);
      const warnNote = relatedEdges.length
        ? `将同步清理关系网中与该人物相连的 <strong>${relatedEdges.length}</strong> 条关系线。`
        : '';
      openConfirmModal({
        title: '删除人物卡',
        message: `确定删除人物「<strong>${escapeHtml(ch.name || '未命名人物')}</strong>」？`,
        warnNote,
        onConfirm: () => {
          state.characters.items = state.characters.items.filter((c) => c.id !== ch.id);
          state.characters.edges = state.characters.edges.filter((e) => e.from !== ch.id && e.to !== ch.id);
          state.characters.activeCharId = getFilteredChars()[0]?.id || state.characters.items[0]?.id || null;
          $('#charLayout').dataset.mobileView = 'list';
          renderCharAll();
          renderEditorContent();
          markSaving();
        },
      });
    });

    renderChipEditor($('#charAliasChips', pane), ch.aliases, '输入后回车添加别名', (next) => {
      ch.aliases = next;
      renderCharDetail();
      renderEditorContent();
      markSaving();
    });

    renderChipEditor($('#charRoleChips', pane), ch.roles, '如 主角、反派', (next) => {
      ch.roles = next;
      renderCharFilters();
      renderCharList();
      renderCharDetail();
      markSaving();
    }, 'neutral');

    // 自选属性渲染
    const attrsHost = $('#charAttrsList', pane);
    const renderAttrs = () => {
      attrsHost.innerHTML = ch.attrs.map((attr, idx) => `
        <div class="attr-row" data-attr-idx="${idx}">
          <input type="text" class="attr-key" value="${escapeHtml(attr.key)}" placeholder="属性名">
          <input type="text" class="attr-val" value="${escapeHtml(attr.value)}" placeholder="属性值">
          <button type="button" class="icon-btn small danger attr-del" title="删除属性" aria-label="删除属性">
            <svg class="icon small"><use href="#i-close"/></svg>
          </button>
        </div>
      `).join('');
      $$('.attr-row', attrsHost).forEach((row) => {
        const idx = Number(row.dataset.attrIdx);
        $('.attr-key', row).addEventListener('input', (e) => { ch.attrs[idx].key = e.target.value; markSaving(); });
        $('.attr-val', row).addEventListener('input', (e) => { ch.attrs[idx].value = e.target.value; markSaving(); });
        $('.attr-del', row).addEventListener('click', () => {
          ch.attrs.splice(idx, 1);
          renderAttrs();
          markSaving();
        });
      });
    };
    renderAttrs();

    $('#addCharAttrBtn', pane).addEventListener('click', () => {
      ch.attrs.push({ key: '', value: '' });
      renderAttrs();
      attrsHost.lastElementChild?.querySelector('.attr-key')?.focus();
      markSaving();
    });

    const notesWrap = $('#charNotesWrap', pane);
    if (ch.previewMode) {
      notesWrap.innerHTML = `<div class="md-preview">${renderSimpleMarkdown(ch.notes)}</div>`;
    } else {
      notesWrap.innerHTML = `<textarea class="md-textarea" id="charNotesTextarea" placeholder="支持 Markdown 自由书写...">${escapeHtml(ch.notes)}</textarea>`;
      $('#charNotesTextarea', notesWrap).addEventListener('input', (e) => {
        ch.notes = e.target.value;
        markSaving();
      });
    }

    $('#toggleCharMdBtn', pane).addEventListener('click', () => {
      ch.previewMode = !ch.previewMode;
      renderCharDetail();
    });
  }

  function renderCharAll(options = {}) {
    if (options.focusMobileDetail) {
      $('#charLayout').dataset.mobileView = 'detail';
    }
    renderCharFilters();
    renderCharList();
    renderCharDetail();
    renderCharSubActions();
    if (state.studio.charSub === 'graph') renderGraph();
  }

  function createNewCharacter(prefillName = '') {
    const created = {
      id: uid('c'),
      name: prefillName,
      aliases: [],
      roles: [],
      summary: '',
      attrs: [],
      notes: '',
      previewMode: false,
      inGraph: false,
      pos: { x: 260, y: 220 },
    };
    state.characters.items.unshift(created);
    state.characters.activeCharId = created.id;
    renderCharAll({ focusMobileDetail: true });
    renderEditorContent();
    markSaving();
    setTimeout(() => $('#charNameInput')?.focus(), 30);
  }

  // ---------- 轻量关系网画布 ----------
  function getNodeCenter(ch) {
    return { x: ch.pos.x + 84, y: ch.pos.y + 22 };
  }

  function computeEdgeGeometry(fromChar, toChar, offsetIndex = 0) {
    const a = getNodeCenter(fromChar);
    const b = getNodeCenter(toChar);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;
    const padStart = 88;
    const padEnd = 88;
    const sx = a.x + ux * Math.min(padStart, dist * 0.36);
    const sy = a.y + uy * Math.min(26, dist * 0.36);
    const ex = b.x - ux * Math.min(padEnd, dist * 0.36);
    const ey = b.y - uy * Math.min(26, dist * 0.36);
    const curve = offsetIndex * 28;
    const nx = -uy;
    const ny = ux;
    const cx = (sx + ex) / 2 + nx * curve;
    const cy = (sy + ey) / 2 + ny * curve;
    const midX = 0.25 * sx + 0.5 * cx + 0.25 * ex;
    const midY = 0.25 * sy + 0.5 * cy + 0.25 * ey;
    return { d: `M ${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}`, midX, midY };
  }

  function applyGraphTransform() {
    const stage = $('#graphStage');
    const gv = state.characters.graphView;
    stage.style.transform = `translate(${gv.tx}px, ${gv.ty}px) scale(${gv.scale})`;
    $('#graphZoomLabel').textContent = `${Math.round(gv.scale * 100)}%`;
  }

  function renderGraph() {
    applyGraphTransform();
    const nodesLayer = $('#graphNodesLayer');
    const edgesGroup = $('#graphEdgesGroup');
    const labelsLayer = $('#graphEdgeLabels');
    const banner = $('#graphConnectBanner');
    const graphChars = state.characters.items.filter((c) => c.inGraph);
    const charMap = new Map(graphChars.map((c) => [c.id, c]));

    if (connectSourceCharId) {
      banner.hidden = false;
      if (connectSourceCharId === '__pick__') {
        $('#graphConnectText').textContent = '点选第一个人物作为起点';
      } else {
        const src = charMap.get(connectSourceCharId);
        $('#graphConnectText').textContent = `起点：${src?.name || ''}，请点选目标人物`;
      }
    } else {
      banner.hidden = true;
    }

    // 渲染节点
    nodesLayer.innerHTML = graphChars.map((ch) => `
      <div
        class="graph-node ${connectSourceCharId === ch.id ? 'connect-source' : ''}"
        data-node-id="${ch.id}"
        style="left:${ch.pos.x}px; top:${ch.pos.y}px;"
      >
        <div class="graph-node-top">
          <span class="graph-node-name">${escapeHtml(ch.name || '未命名')}</span>
          ${ch.roles[0] ? `<span class="graph-node-role">${escapeHtml(ch.roles[0])}</span>` : ''}
        </div>
        <div class="graph-node-actions">
          <button type="button" class="cat-mini-btn" data-node-open="${ch.id}" title="查看档案"><svg class="icon small" style="width:12px;height:12px;"><use href="#i-edit"/></svg></button>
          <button type="button" class="cat-mini-btn" data-node-remove="${ch.id}" title="移出画布"><svg class="icon small" style="width:12px;height:12px;"><use href="#i-close"/></svg></button>
        </div>
        <div class="graph-connect-handle" data-handle-from="${ch.id}" title="拖向另一人物建立关系"></div>
      </div>
    `).join('');

    // 渲染连线与标签
    renderGraphEdgesOnly(charMap);

    // 节点事件绑定
    $$('.graph-node', nodesLayer).forEach((nodeEl) => {
      const charId = nodeEl.dataset.nodeId;
      const ch = charMap.get(charId);

      // 节点快捷按钮
      $('[data-node-open]', nodeEl).addEventListener('click', (e) => {
        e.stopPropagation();
        state.characters.activeCharId = charId;
        state.studio.charSub = 'profiles';
        syncCharSubview();
        renderCharAll({ focusMobileDetail: true });
      });

      $('[data-node-remove]', nodeEl).addEventListener('click', (e) => {
        e.stopPropagation();
        ch.inGraph = false;
        activeEdgePopoverId = null;
        $('#edgeEditorPopover').hidden = true;
        renderGraph();
        renderCharSubActions();
        markSaving();
      });

      // 手柄拖拽拉线建关系
      $('[data-handle-from]', nodeEl).addEventListener('mousedown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        startDragConnect(charId);
      });

      // 节点拖拽位置 & 点选连线模式
      nodeEl.addEventListener('mousedown', (e) => {
        if (e.target.closest('button') || e.target.closest('.graph-connect-handle')) return;
        e.stopPropagation();

        if (connectSourceCharId) {
          if (connectSourceCharId === '__pick__') {
            connectSourceCharId = charId;
            renderGraph();
          } else if (connectSourceCharId !== charId) {
            createOrPromptEdge(connectSourceCharId, charId);
            connectSourceCharId = null;
            renderGraph();
            renderCharSubActions();
          }
          return;
        }

        const startX = e.clientX;
        const startY = e.clientY;
        const origX = ch.pos.x;
        const origY = ch.pos.y;
        const scale = state.characters.graphView.scale;

        const onMove = (ev) => {
          ch.pos.x = Math.max(20, Math.round(origX + (ev.clientX - startX) / scale));
          ch.pos.y = Math.max(20, Math.round(origY + (ev.clientY - startY) / scale));
          nodeEl.style.left = `${ch.pos.x}px`;
          nodeEl.style.top = `${ch.pos.y}px`;
          renderGraphEdgesOnly(charMap);
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          markSaving();
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    });

    if (activeEdgePopoverId) {
      const edge = state.characters.edges.find((e) => e.id === activeEdgePopoverId);
      if (!edge || !charMap.has(edge.from) || !charMap.has(edge.to)) {
        activeEdgePopoverId = null;
        $('#edgeEditorPopover').hidden = true;
      }
    }
  }

  function renderGraphEdgesOnly(charMap) {
    const edgesGroup = $('#graphEdgesGroup');
    const labelsLayer = $('#graphEdgeLabels');
    const visibleEdges = state.characters.edges.filter((e) => charMap.has(e.from) && charMap.has(e.to));

    // 对同对节点多条边计算弧度偏移
    const pairCounts = new Map();
    const edgeHtml = [];
    const labelHtml = [];

    for (const edge of visibleEdges) {
      const key = [edge.from, edge.to].sort().join('::');
      const idx = pairCounts.get(key) || 0;
      pairCounts.set(key, idx + 1);
      const offset = idx === 0 ? 0 : (idx % 2 === 1 ? 1 : -1) * Math.ceil(idx / 2);

      const geom = computeEdgeGeometry(charMap.get(edge.from), charMap.get(edge.to), offset);
      const markerEnd = 'url(#arrow-end)';
      const markerStart = edge.bidirectional ? 'url(#arrow-start)' : '';

      edgeHtml.push(`
        <g class="graph-edge-group" data-edge-id="${edge.id}">
          <path class="graph-edge-hit" d="${geom.d}"></path>
          <path class="graph-edge-line ${activeEdgePopoverId === edge.id ? 'active' : ''}" d="${geom.d}" marker-end="${markerEnd}" ${markerStart ? `marker-start="${markerStart}"` : ''}></path>
        </g>
      `);

      labelHtml.push(`
        <button type="button" class="edge-label-pill ${activeEdgePopoverId === edge.id ? 'active' : ''}" data-edge-id="${edge.id}" style="left:${geom.midX}px; top:${geom.midY}px;">
          ${escapeHtml(edge.label || '关系')}
        </button>
      `);
    }

    edgesGroup.innerHTML = edgeHtml.join('');
    labelsLayer.innerHTML = labelHtml.join('');

    $$('[data-edge-id]', labelsLayer).forEach((pill) => {
      pill.addEventListener('click', (e) => {
        e.stopPropagation();
        openEdgeEditor(pill.dataset.edgeId);
      });
    });
    $$('.graph-edge-group', edgesGroup).forEach((g) => {
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        openEdgeEditor(g.dataset.edgeId);
      });
    });
  }

  function startDragConnect(sourceId) {
    const vp = $('#graphViewport');
    const tempLine = $('#graphTempLine');
    const graphChars = state.characters.items.filter((c) => c.inGraph);
    const charMap = new Map(graphChars.map((c) => [c.id, c]));
    const src = charMap.get(sourceId);
    if (!src) return;

    const startCenter = getNodeCenter(src);
    let hoverTargetId = null;

    const toStageCoords = (clientX, clientY) => {
      const rect = vp.getBoundingClientRect();
      const gv = state.characters.graphView;
      return {
        x: (clientX - rect.left - gv.tx) / gv.scale,
        y: (clientY - rect.top - gv.ty) / gv.scale,
      };
    };

    tempLine.hidden = false;

    const onMove = (ev) => {
      const pt = toStageCoords(ev.clientX, ev.clientY);
      tempLine.setAttribute('d', `M ${startCenter.x} ${startCenter.y} L ${pt.x} ${pt.y}`);

      const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.graph-node');
      const nextTarget = hit && hit.dataset.nodeId !== sourceId ? hit.dataset.nodeId : null;
      if (nextTarget !== hoverTargetId) {
        $$('.graph-node.connect-target').forEach((n) => n.classList.remove('connect-target'));
        hoverTargetId = nextTarget;
        if (hoverTargetId) {
          $(`.graph-node[data-node-id="${hoverTargetId}"]`)?.classList.add('connect-target');
        }
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      tempLine.hidden = true;
      $$('.graph-node.connect-target').forEach((n) => n.classList.remove('connect-target'));
      if (hoverTargetId) {
        createOrPromptEdge(sourceId, hoverTargetId);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function createOrPromptEdge(fromId, toId) {
    const newEdge = {
      id: uid('e'),
      from: fromId,
      to: toId,
      label: '新关系',
      bidirectional: false,
      note: '',
    };
    state.characters.edges.push(newEdge);
    renderGraph();
    openEdgeEditor(newEdge.id, true);
    markSaving();
  }

  function openEdgeEditor(edgeId, isNew = false) {
    const edge = state.characters.edges.find((e) => e.id === edgeId);
    if (!edge) return;
    activeEdgePopoverId = edgeId;
    const fromChar = state.characters.items.find((c) => c.id === edge.from);
    const toChar = state.characters.items.find((c) => c.id === edge.to);
    if (!fromChar || !toChar) return;

    const pop = $('#edgeEditorPopover');
    const vp = $('#graphViewport');
    const gv = state.characters.graphView;
    const a = getNodeCenter(fromChar);
    const b = getNodeCenter(toChar);
    const viewX = ((a.x + b.x) / 2) * gv.scale + gv.tx;
    const viewY = ((a.y + b.y) / 2) * gv.scale + gv.ty;

    pop.innerHTML = `
      <div class="edge-editor-title">
        <span>${escapeHtml(fromChar.name)} ${edge.bidirectional ? '↔' : '→'} ${escapeHtml(toChar.name)}</span>
        <button type="button" class="icon-btn small" id="closeEdgePopBtn" aria-label="关闭"><svg class="icon small"><use href="#i-close"/></svg></button>
      </div>
      <input type="text" id="edgeLabelInput" value="${escapeHtml(edge.label)}" placeholder="关系词（必填，如 暗恋 / 室友）" autocomplete="off">
      <div class="edge-dir-row">
        <button type="button" class="edge-dir-btn ${!edge.bidirectional ? 'active' : ''}" data-dir="one">单向 →</button>
        <button type="button" class="edge-dir-btn ${edge.bidirectional ? 'active' : ''}" data-dir="two">双向 ↔</button>
      </div>
      <input type="text" id="edgeNoteInput" value="${escapeHtml(edge.note)}" placeholder="简短备注（选填）" autocomplete="off">
      <div class="edge-editor-foot">
        <button type="button" class="mini-btn" id="reverseEdgeBtn" ${edge.bidirectional ? 'disabled' : ''}>反转方向</button>
        <div style="display:flex;gap:6px;">
          <button type="button" class="mini-btn danger" id="deleteEdgeBtn">删除</button>
          <button type="button" class="mini-btn primary" id="saveEdgeBtn">确定</button>
        </div>
      </div>
    `;
    pop.hidden = false;

    const left = Math.max(12, Math.min(viewX - 128, vp.clientWidth - 268));
    const top = Math.max(12, Math.min(viewY + 14, vp.clientHeight - 230));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;

    const labelInput = $('#edgeLabelInput', pop);
    if (isNew) { labelInput.focus(); labelInput.select(); }

    const closePop = () => {
      activeEdgePopoverId = null;
      pop.hidden = true;
      renderGraph();
    };

    $('#closeEdgePopBtn', pop).addEventListener('click', closePop);

    $$('[data-dir]', pop).forEach((btn) => {
      btn.addEventListener('click', () => {
        edge.bidirectional = btn.dataset.dir === 'two';
        openEdgeEditor(edgeId);
        renderGraph();
        markSaving();
      });
    });

    $('#reverseEdgeBtn', pop).addEventListener('click', () => {
      [edge.from, edge.to] = [edge.to, edge.from];
      openEdgeEditor(edgeId);
      renderGraph();
      markSaving();
    });

    $('#saveEdgeBtn', pop).addEventListener('click', () => {
      const nextLabel = labelInput.value.trim();
      if (!nextLabel) {
        labelInput.focus();
        return;
      }
      edge.label = nextLabel;
      edge.note = $('#edgeNoteInput', pop).value.trim();
      closePop();
      markSaving();
    });

    $('#deleteEdgeBtn', pop).addEventListener('click', () => {
      openConfirmModal({
        title: '删除关系连线',
        message: `确定删除「<strong>${escapeHtml(fromChar.name)}</strong>」与「<strong>${escapeHtml(toChar.name)}</strong>」之间的「${escapeHtml(edge.label)}」关系？`,
        onConfirm: () => {
          state.characters.edges = state.characters.edges.filter((e) => e.id !== edge.id);
          closePop();
          markSaving();
        },
      });
    });
  }

  function setupGraphInteractions() {
    const vp = $('#graphViewport');
    vp.addEventListener('mousedown', (e) => {
      if (e.target !== vp && e.target !== $('#graphStage') && e.target !== $('#graphSvg')) return;
      if (activeEdgePopoverId) {
        activeEdgePopoverId = null;
        $('#edgeEditorPopover').hidden = true;
        renderGraph();
      }
      const startX = e.clientX;
      const startY = e.clientY;
      const origTx = state.characters.graphView.tx;
      const origTy = state.characters.graphView.ty;
      vp.classList.add('panning');

      const onMove = (ev) => {
        state.characters.graphView.tx = origTx + (ev.clientX - startX);
        state.characters.graphView.ty = origTy + (ev.clientY - startY);
        applyGraphTransform();
      };
      const onUp = () => {
        vp.classList.remove('panning');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        markSaving();
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      const gv = state.characters.graphView;
      const factor = e.deltaY < 0 ? 1.08 : 0.92;
      const nextScale = Math.max(0.45, Math.min(1.8, +(gv.scale * factor).toFixed(2)));
      const rect = vp.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      gv.tx = mx - ((mx - gv.tx) / gv.scale) * nextScale;
      gv.ty = my - ((my - gv.ty) / gv.scale) * nextScale;
      gv.scale = nextScale;
      applyGraphTransform();
      markSaving();
    }, { passive: false });

    $('#graphZoomIn').addEventListener('click', () => {
      state.characters.graphView.scale = Math.min(1.8, +(state.characters.graphView.scale + 0.12).toFixed(2));
      applyGraphTransform();
      markSaving();
    });
    $('#graphZoomOut').addEventListener('click', () => {
      state.characters.graphView.scale = Math.max(0.45, +(state.characters.graphView.scale - 0.12).toFixed(2));
      applyGraphTransform();
      markSaving();
    });
    $('#graphResetView').addEventListener('click', () => {
      state.characters.graphView = { scale: 1, tx: 30, ty: 20 };
      applyGraphTransform();
      markSaving();
    });
    $('#cancelConnectBtn').addEventListener('click', () => {
      connectSourceCharId = null;
      renderGraph();
      renderCharSubActions();
    });
  }

  // ========================================================================
  // 页签三：大纲与多时间轴
  // ========================================================================
  let dragBeatId = null;
  let dragTrackId = null;
  let dragEventId = null;

  function syncPlotSubview() {
    const sub = state.plot.activeSub || state.studio.plotSub;
    state.studio.plotSub = sub;
    $$('[data-plot-sub]').forEach((btn) => {
      const active = btn.dataset.plotSub === sub;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('#plotOutlineView').hidden = sub !== 'outline';
    $('#plotOutlineView').classList.toggle('active', sub === 'outline');
    $('#plotTimelineView').hidden = sub !== 'timeline';
    $('#plotTimelineView').classList.toggle('active', sub === 'timeline');
  }

  function renderMasterOutline() {
    const wrap = $('#masterOutlineWrap');
    const btn = $('#toggleMasterMdModeBtn');
    btn.textContent = state.plot.masterPreviewMode ? '编辑' : '预览';
    if (state.plot.masterPreviewMode) {
      wrap.innerHTML = `<div class="md-preview">${renderSimpleMarkdown(state.plot.masterOutline)}</div>`;
    } else {
      wrap.innerHTML = `<textarea class="md-textarea" id="masterOutlineInput" placeholder="记录全书核心梗概、主线脉络与结局锚点...">${escapeHtml(state.plot.masterOutline)}</textarea>`;
      $('#masterOutlineInput', wrap).addEventListener('input', (e) => {
        state.plot.masterOutline = e.target.value;
        markSaving();
      });
    }
  }

  function renderBeatsList() {
    const list = $('#beatsList');
    const doneCount = state.plot.beats.filter((b) => b.done).length;
    $('#beatsCountPill').textContent = `${doneCount}/${state.plot.beats.length} 已完成`;

    if (!state.plot.beats.length) {
      list.innerHTML = '<div class="empty-state">可按卷、按剧情阶段或单个桥段自由新增节点</div>';
      return;
    }

    list.innerHTML = state.plot.beats.map((b) => `
      <article class="beat-card ${b.done ? 'done' : ''}" data-beat-id="${b.id}" draggable="true">
        <div class="beat-head">
          <span class="drag-grip" title="拖动调整顺序"><svg class="icon small"><use href="#i-grip"/></svg></span>
          <button type="button" class="check-circle ${b.done ? 'checked' : ''}" data-toggle-done="${b.id}" aria-pressed="${b.done}" title="标记已完成">
            ${b.done ? '<svg class="icon small" style="width:12px;height:12px;"><use href="#i-check"/></svg>' : ''}
          </button>
          <input type="text" class="beat-title-input" value="${escapeHtml(b.title)}" placeholder="节点标题" autocomplete="off">
          <button type="button" class="icon-btn small danger" data-del-beat="${b.id}" title="删除节点" aria-label="删除节点">
            <svg class="icon small"><use href="#i-trash"/></svg>
          </button>
        </div>
        <textarea class="beat-body-input" placeholder="自由书写剧情节点要点...">${escapeHtml(b.body)}</textarea>
      </article>
    `).join('');

    $$('.beat-card', list).forEach((card) => {
      const id = card.dataset.beatId;
      const beat = state.plot.beats.find((b) => b.id === id);

      $('[data-toggle-done]', card).addEventListener('click', () => {
        beat.done = !beat.done;
        renderBeatsList();
        markSaving();
      });

      $('.beat-title-input', card).addEventListener('input', (e) => {
        beat.title = e.target.value;
        markSaving();
      });

      $('.beat-body-input', card).addEventListener('input', (e) => {
        beat.body = e.target.value;
        markSaving();
      });

      $('[data-del-beat]', card).addEventListener('click', () => {
        openConfirmModal({
          title: '删除剧情节点',
          message: `确定删除剧情节点「<strong>${escapeHtml(beat.title || '未命名节点')}</strong>」？`,
          onConfirm: () => {
            state.plot.beats = state.plot.beats.filter((b) => b.id !== id);
            renderBeatsList();
            markSaving();
          },
        });
      });

      // 拖拽调序
      card.addEventListener('dragstart', (e) => {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') { e.preventDefault(); return; }
        dragBeatId = id;
      });
      card.addEventListener('dragover', (e) => {
        if (dragBeatId && dragBeatId !== id) { e.preventDefault(); card.classList.add('drag-over'); }
      });
      card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('drag-over');
        if (!dragBeatId || dragBeatId === id) return;
        const arr = state.plot.beats;
        const from = arr.findIndex((b) => b.id === dragBeatId);
        const to = arr.findIndex((b) => b.id === id);
        if (from !== -1 && to !== -1) {
          const [moved] = arr.splice(from, 1);
          arr.splice(to, 0, moved);
          dragBeatId = null;
          renderBeatsList();
          markSaving();
        }
      });
    });
  }

  function renderTimelineTracks() {
    const bar = $('#timelineTracksBar');
    bar.innerHTML = `
      ${state.plot.tracks.map((tr) => `
        <div class="track-tab ${tr.id === state.plot.activeTrackId ? 'active' : ''}" data-track-id="${tr.id}" draggable="true">
          <span class="track-name">${escapeHtml(tr.name)}</span>
          <span class="track-tab-actions">
            <button type="button" class="cat-mini-btn" data-rename-track="${tr.id}" title="重命名"><svg class="icon small" style="width:12px;height:12px;"><use href="#i-edit"/></svg></button>
            ${state.plot.tracks.length > 1 ? `<button type="button" class="cat-mini-btn danger" data-del-track="${tr.id}" title="删除时间轴"><svg class="icon small" style="width:12px;height:12px;"><use href="#i-trash"/></svg></button>` : ''}
          </span>
        </div>
      `).join('')}
      <button type="button" class="mini-btn" id="addTrackBtn">
        <svg class="icon small"><use href="#i-plus"/></svg>
        <span>新建时间轴</span>
      </button>
    `;

    $$('.track-tab', bar).forEach((tabEl) => {
      const id = tabEl.dataset.trackId;
      tabEl.addEventListener('click', (e) => {
        if (e.target.closest('.track-tab-actions')) return;
        state.plot.activeTrackId = id;
        renderTimelineAll();
        markSaving();
      });

      tabEl.addEventListener('dragstart', () => { dragTrackId = id; });
      tabEl.addEventListener('dragover', (e) => {
        if (dragTrackId && dragTrackId !== id) { e.preventDefault(); tabEl.classList.add('drag-over'); }
      });
      tabEl.addEventListener('dragleave', () => tabEl.classList.remove('drag-over'));
      tabEl.addEventListener('drop', (e) => {
        e.preventDefault();
        tabEl.classList.remove('drag-over');
        if (!dragTrackId || dragTrackId === id) return;
        const arr = state.plot.tracks;
        const from = arr.findIndex((t) => t.id === dragTrackId);
        const to = arr.findIndex((t) => t.id === id);
        if (from !== -1 && to !== -1) {
          const [moved] = arr.splice(from, 1);
          arr.splice(to, 0, moved);
          dragTrackId = null;
          renderTimelineAll();
          markSaving();
        }
      });
    });

    $$('[data-rename-track]', bar).forEach((btn) => {
      btn.addEventListener('click', () => {
        const track = state.plot.tracks.find((t) => t.id === btn.dataset.renameTrack);
        const tabEl = btn.closest('.track-tab');
        const nameSpan = $('.track-name', tabEl);
        const input = document.createElement('input');
        input.type = 'text';
        input.value = track.name;
        input.style.cssText = 'width:108px;height:22px;padding:0 5px;border:1px solid var(--p-action);border-radius:4px;background:var(--card);font-size:12px;';
        nameSpan.replaceWith(input);
        input.focus();
        input.select();
        const commit = () => {
          const val = input.value.trim();
          if (val) track.name = val;
          renderTimelineTracks();
          markSaving();
        };
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') renderTimelineTracks();
        });
        input.addEventListener('blur', commit);
      });
    });

    $$('[data-del-track]', bar).forEach((btn) => {
      btn.addEventListener('click', () => {
        const track = state.plot.tracks.find((t) => t.id === btn.dataset.delTrack);
        if (!track) return;
        openConfirmModal({
          title: '删除时间轴',
          message: `确定删除时间轴「<strong>${escapeHtml(track.name)}</strong>」及其包含的 <strong>${track.events.length}</strong> 个事件节点？`,
          onConfirm: () => {
            state.plot.tracks = state.plot.tracks.filter((t) => t.id !== track.id);
            if (state.plot.activeTrackId === track.id) {
              state.plot.activeTrackId = state.plot.tracks[0]?.id;
            }
            renderTimelineAll();
            markSaving();
          },
        });
      });
    });

    $('#addTrackBtn', bar).addEventListener('click', () => {
      const created = {
        id: uid('tl'),
        name: `新时间轴 ${state.plot.tracks.length + 1}`,
        events: [{ id: uid('ev'), time: '时间点', title: '新事件节点', desc: '' }],
      };
      state.plot.tracks.push(created);
      state.plot.activeTrackId = created.id;
      renderTimelineAll();
      markSaving();
    });
  }

  function renderTimelineEvents() {
    const canvas = $('#timelineCanvas');
    const track = state.plot.tracks.find((t) => t.id === state.plot.activeTrackId) || state.plot.tracks[0];
    if (!track) { canvas.innerHTML = ''; return; }

    canvas.innerHTML = `
      <div class="timeline-list">
        ${track.events.map((ev) => `
          <div class="tl-event-row" data-event-id="${ev.id}" draggable="true">
            <div class="tl-time-col">
              <input type="text" class="tl-time-input" value="${escapeHtml(ev.time)}" placeholder="时间点" autocomplete="off">
            </div>
            <div class="tl-axis-col"><span class="tl-axis-dot"></span></div>
            <div class="tl-card">
              <div class="tl-card-head">
                <span class="drag-grip" title="拖动调整顺序"><svg class="icon small"><use href="#i-grip"/></svg></span>
                <input type="text" class="tl-title-input" value="${escapeHtml(ev.title)}" placeholder="事件标题" autocomplete="off">
                <button type="button" class="icon-btn small danger" data-del-ev="${ev.id}" title="删除事件" aria-label="删除事件">
                  <svg class="icon small"><use href="#i-trash"/></svg>
                </button>
              </div>
              <textarea class="tl-desc-input" rows="2" placeholder="可选简短说明...">${escapeHtml(ev.desc)}</textarea>
            </div>
          </div>
        `).join('')}
      </div>
      <div class="tl-add-wrap">
        <button type="button" class="mini-btn primary" id="addTimelineEventBtn">
          <svg class="icon small"><use href="#i-plus"/></svg>
          <span>新增事件节点</span>
        </button>
      </div>
    `;

    $$('.tl-event-row', canvas).forEach((row) => {
      const id = row.dataset.eventId;
      const evObj = track.events.find((x) => x.id === id);

      $('.tl-time-input', row).addEventListener('input', (e) => { evObj.time = e.target.value; markSaving(); });
      $('.tl-title-input', row).addEventListener('input', (e) => { evObj.title = e.target.value; markSaving(); });
      $('.tl-desc-input', row).addEventListener('input', (e) => { evObj.desc = e.target.value; markSaving(); });

      $('[data-del-ev]', row).addEventListener('click', () => {
        openConfirmModal({
          title: '删除事件节点',
          message: `确定删除事件「<strong>${escapeHtml(evObj.title || '未命名事件')}</strong>」？`,
          onConfirm: () => {
            track.events = track.events.filter((x) => x.id !== id);
            renderTimelineEvents();
            markSaving();
          },
        });
      });

      row.addEventListener('dragstart', (e) => {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') { e.preventDefault(); return; }
        dragEventId = id;
      });
      row.addEventListener('dragover', (e) => {
        if (dragEventId && dragEventId !== id) { e.preventDefault(); row.classList.add('drag-over'); }
      });
      row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drag-over');
        if (!dragEventId || dragEventId === id) return;
        const from = track.events.findIndex((x) => x.id === dragEventId);
        const to = track.events.findIndex((x) => x.id === id);
        if (from !== -1 && to !== -1) {
          const [moved] = track.events.splice(from, 1);
          track.events.splice(to, 0, moved);
          dragEventId = null;
          renderTimelineEvents();
          markSaving();
        }
      });
    });

    $('#addTimelineEventBtn', canvas).addEventListener('click', () => {
      track.events.push({ id: uid('ev'), time: '新时间点', title: '', desc: '' });
      renderTimelineEvents();
      canvas.querySelector('.tl-event-row:last-child .tl-title-input')?.focus();
      markSaving();
    });
  }

  function renderTimelineAll() {
    renderTimelineTracks();
    renderTimelineEvents();
  }

  // ========================================================================
  // VS Code 风格窗口拖拽磁吸停靠 / 撕离悬浮 / 缩放 & 分屏分隔条
  // ========================================================================
  function detectDockZone(clientX, clientY) {
    const stage = $('#stage');
    const r = stage.getBoundingClientRect();
    if (
      clientX < r.left - 24 ||
      clientX > r.right + 24 ||
      clientY < r.top - 24 ||
      clientY > r.bottom + 16
    ) {
      return null;
    }
    const relX = clientX - r.left;
    const relY = clientY - r.top;

    // 左上热区或紧贴左边缘 -> 停靠左屏
    if ((relY <= 110 && relX <= r.width * 0.34) || relX <= 72) {
      return 'left';
    }
    // 右上热区或紧贴右边缘 -> 停靠右屏
    if ((relY <= 110 && relX >= r.width * 0.66) || relX >= r.width - 72) {
      return 'right';
    }
    // 顶部中央热区 -> 独占主画布
    if (relY <= 44 && relX > r.width * 0.34 && relX < r.width * 0.66) {
      return 'full';
    }
    return null;
  }

  function updateDropPreview(zone) {
    const preview = $('#dockDropPreview');
    const badge = $('#dockDropBadge');
    if (!zone) {
      preview.hidden = true;
      return;
    }
    preview.hidden = false;
    if (zone === 'left') {
      preview.style.left = '8px';
      preview.style.top = '8px';
      preview.style.width = 'calc(48% - 12px)';
      preview.style.height = 'calc(100% - 16px)';
      badge.textContent = '停靠左屏';
    } else if (zone === 'right') {
      preview.style.left = 'calc(52% + 4px)';
      preview.style.top = '8px';
      preview.style.width = 'calc(48% - 12px)';
      preview.style.height = 'calc(100% - 16px)';
      badge.textContent = '停靠右屏';
    } else {
      preview.style.left = '8px';
      preview.style.top = '8px';
      preview.style.width = 'calc(100% - 16px)';
      preview.style.height = 'calc(100% - 16px)';
      badge.textContent = '独占主画布';
    }
  }

  function toggleMaximizeStudio() {
    if (state.studio.mode === 'fullscreen') {
      state.studio.mode = state.studio.lastNonFullMode || 'floating';
    } else {
      state.studio.lastNonFullMode = state.studio.mode === 'docked' ? 'docked' : 'floating';
      state.studio.mode = 'fullscreen';
    }
    syncStudioContainer();
    markSaving();
  }

  function setupWindowDragAndResize() {
    const studio = $('#studioWindow');
    const studioHeader = $('#studioHeader');
    const resizeHandle = $('#studioResizeHandle');

    // 双击标题栏空白处切换独占画布/还原
    studioHeader.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, input, select, a, .studio-tab')) return;
      toggleMaximizeStudio();
    });

    // 统一拖拽：支持悬浮窗拖动磁吸，以及从停靠/全画布状态直接撕离为悬浮窗
    studioHeader.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('button, input, select, a, .studio-tab')) return;
      e.preventDefault();

      const startX = e.clientX;
      const startY = e.clientY;
      let dragging = false;
      let origX = state.studio.floatRect.x;
      let origY = state.studio.floatRect.y;
      let currentZone = null;

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!dragging) {
          if (Math.hypot(dx, dy) < 6) return;
          dragging = true;
          studio.classList.add('is-dragging');

          if (state.studio.mode !== 'floating') {
            // 撕离：立即还原为悬浮窗并跟手锚定在光标附近
            const w = state.studio.floatRect.w || 860;
            const anchorX = Math.min(220, Math.round(w * 0.35));
            const torn = clampFloatRect({
              ...state.studio.floatRect,
              x: ev.clientX - anchorX,
              y: ev.clientY - 22,
            });
            state.studio.mode = 'floating';
            state.studio.floatRect = torn;
            origX = torn.x - dx;
            origY = torn.y - dy;
            syncStudioContainer();
          }
        }

        const next = clampFloatRect({
          ...state.studio.floatRect,
          x: origX + dx,
          y: origY + dy,
        });
        state.studio.floatRect = next;
        studio.style.left = `${next.x}px`;
        studio.style.top = `${next.y}px`;

        currentZone = detectDockZone(ev.clientX, ev.clientY);
        updateDropPreview(currentZone);
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        if (!dragging) return;

        studio.classList.remove('is-dragging');
        updateDropPreview(null);

        if (currentZone === 'left') {
          state.studio.mode = 'docked';
          state.studio.dockSide = 'left';
          state.studio.lastNonFullMode = 'docked';
        } else if (currentZone === 'right') {
          state.studio.mode = 'docked';
          state.studio.dockSide = 'right';
          state.studio.lastNonFullMode = 'docked';
        } else if (currentZone === 'full') {
          state.studio.lastNonFullMode = 'floating';
          state.studio.mode = 'fullscreen';
        } else {
          state.studio.mode = 'floating';
          state.studio.lastNonFullMode = 'floating';
        }

        syncStudioContainer();
        markSaving();
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    resizeHandle.addEventListener('mousedown', (e) => {
      if (state.studio.mode !== 'floating') return;
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const origW = state.studio.floatRect.w;
      const origH = state.studio.floatRect.h;

      const onMove = (ev) => {
        const next = clampFloatRect({
          ...state.studio.floatRect,
          w: origW + (ev.clientX - startX),
          h: origH + (ev.clientY - startY),
        });
        state.studio.floatRect = next;
        studio.style.width = `${next.w}px`;
        studio.style.height = `${next.h}px`;
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        markSaving();
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    // 分屏分隔条拖动
    const resizer = $('#splitResizer');
    const stage = $('#stage');
    const inlineSlot = $('#studioInlineSlot');
    resizer.addEventListener('mousedown', (e) => {
      if (state.studio.mode !== 'docked') return;
      e.preventDefault();
      resizer.classList.add('dragging');
      const stageRect = stage.getBoundingClientRect();

      const onMove = (ev) => {
        const rawPct = state.studio.dockSide === 'right'
          ? ((stageRect.right - ev.clientX) / stageRect.width) * 100
          : ((ev.clientX - stageRect.left) / stageRect.width) * 100;
        const clamped = Math.max(28, Math.min(72, Math.round(rawPct)));
        state.studio.dockWidthPct = clamped;
        inlineSlot.style.flexBasis = `${clamped}%`;
      };
      const onUp = () => {
        resizer.classList.remove('dragging');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        markSaving();
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  // ========================================================================
  // 事件绑定与初始化
  // ========================================================================
  function bindEvents() {
    // 顶栏「设定台」开关
    $('#studioToggleBtn').addEventListener('click', () => {
      state.studio.open = !state.studio.open;
      syncStudioContainer();
      markSaving();
    });
    $('#closeStudioBtn').addEventListener('click', () => {
      state.studio.open = false;
      syncStudioContainer();
      markSaving();
    });

    $('#pinToggleBtn').addEventListener('click', () => {
      state.studio.pinned = !state.studio.pinned;
      syncStudioContainer();
      markSaving();
    });

    $('#maximizeToggleBtn').addEventListener('click', toggleMaximizeStudio);

    // 设定台三页签切换
    $$('.studio-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchStudioTab(btn.dataset.tab));
    });

    // 主题切换浮层
    const themeTrigger = $('#themeTrigger');
    const themePopover = $('#themePopover');
    themeTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = themePopover.hidden;
      themePopover.hidden = !next;
      themeTrigger.setAttribute('aria-expanded', String(next));
    });
    themePopover.addEventListener('click', (e) => {
      const card = e.target.closest('[data-theme-id]');
      if (!card) return;
      applyTheme(card.dataset.themeId, true);
      themePopover.hidden = true;
      themeTrigger.setAttribute('aria-expanded', 'false');
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#themeSwitcher')) {
        themePopover.hidden = true;
        themeTrigger.setAttribute('aria-expanded', 'false');
      }
    });

    // 专注模式 & 左侧目录折叠
    $('#focusToggleBtn').addEventListener('click', () => toggleFocusMode(true));
    $('#focusExitBtn').addEventListener('click', () => toggleFocusMode(false));

    $('#collapseSidebarBtn').addEventListener('click', () => {
      state.sidebarCollapsed = true;
      $('#sidebar').classList.add('collapsed');
      $('#restoreSidebarBtn').hidden = false;
      markSaving();
    });
    $('#restoreSidebarBtn').addEventListener('click', () => {
      state.sidebarCollapsed = false;
      $('#sidebar').classList.remove('collapsed');
      $('#restoreSidebarBtn').hidden = true;
      markSaving();
    });

    // 词条识别开关
    $('#entityHighlightToggle').addEventListener('click', () => {
      state.entityHighlight = !state.entityHighlight;
      $('#entityHighlightToggle').classList.toggle('active', state.entityHighlight);
      $('#entityHighlightToggle').setAttribute('aria-pressed', String(state.entityHighlight));
      hideHoverCard();
      renderEditorContent();
      markSaving();
    });

    // 正文编辑同步 & 词条悬停速览 & 选中一键收录
    const editor = $('#editorContent');
    editor.addEventListener('input', () => {
      syncEditorParagraphsFromDom();
      markSaving();
    });
    editor.addEventListener('blur', () => {
      syncEditorParagraphsFromDom();
      renderEditorContent();
    });

    editor.addEventListener('mouseover', (e) => {
      const hit = e.target.closest('.entity-hit');
      if (!hit) return;
      clearTimeout(hoverLeaveTimer);
      clearTimeout(hoverDebounceTimer);
      hoverDebounceTimer = setTimeout(() => showHoverCardFor(hit), 120);
    });
    editor.addEventListener('mouseout', (e) => {
      const hit = e.target.closest('.entity-hit');
      if (!hit) return;
      clearTimeout(hoverDebounceTimer);
      hoverLeaveTimer = setTimeout(() => {
        if (!$('#entityHoverCard').matches(':hover')) hideHoverCard();
      }, 180);
    });
    $('#entityHoverCard').addEventListener('mouseenter', () => clearTimeout(hoverLeaveTimer));
    $('#entityHoverCard').addEventListener('mouseleave', () => {
      hoverLeaveTimer = setTimeout(hideHoverCard, 150);
    });

    editor.addEventListener('mouseup', () => setTimeout(checkEditorSelection, 10));
    editor.addEventListener('keyup', () => setTimeout(checkEditorSelection, 10));
    document.addEventListener('mousedown', (e) => {
      if (!e.target.closest('#selectionQuickBar') && !e.target.closest('#editorContent')) {
        hideQuickBar();
      }
    });

    $('#quickAddWorldBtn').addEventListener('click', () => {
      const name = pendingSelectedText;
      hideQuickBar();
      if (!name) return;
      openStudioAt('world');
      createNewWorldEntry(name);
      showToast(`已收录「${name}」至世界书`);
    });
    $('#quickAddCharBtn').addEventListener('click', () => {
      const name = pendingSelectedText;
      hideQuickBar();
      if (!name) return;
      openStudioAt('character', { charSub: 'profiles' });
      createNewCharacter(name);
      showToast(`已新建人物卡「${name}」`);
    });

    // 世界书控件
    $('#worldSearchInput').addEventListener('input', (e) => {
      state.world.search = e.target.value;
      renderWorldEntries();
    });
    $('#addWorldEntryBtn').addEventListener('click', () => createNewWorldEntry(''));
    $('#addCategoryBtn').addEventListener('click', () => {
      $('#newCategoryRow').hidden = false;
      $('#newCategoryInput').value = '';
      $('#newCategoryInput').focus();
    });
    $('#cancelNewCategoryBtn').addEventListener('click', () => {
      $('#newCategoryRow').hidden = true;
    });
    const commitNewCategory = () => {
      const name = $('#newCategoryInput').value.trim();
      if (!name) return;
      const cat = { id: uid('cat'), name };
      state.world.categories.push(cat);
      state.world.activeCategoryId = cat.id;
      $('#newCategoryRow').hidden = true;
      renderWorldAll();
      markSaving();
    };
    $('#confirmNewCategoryBtn').addEventListener('click', commitNewCategory);
    $('#newCategoryInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') commitNewCategory();
      if (e.key === 'Escape') $('#newCategoryRow').hidden = true;
    });

    // 人物卡控件
    $$('[data-char-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.studio.charSub = btn.dataset.charSub;
        syncCharSubview();
        markSaving();
      });
    });
    $('#charSearchInput').addEventListener('input', (e) => {
      state.characters.search = e.target.value;
      renderCharList();
    });
    $('#addCharacterBtn').addEventListener('click', () => createNewCharacter(''));

    // 大纲与时间线控件
    $$('[data-plot-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.studio.plotSub = btn.dataset.plotSub;
        syncPlotSubview();
        markSaving();
      });
    });
    $('#toggleMasterMdModeBtn').addEventListener('click', () => {
      state.plot.masterPreviewMode = !state.plot.masterPreviewMode;
      renderMasterOutline();
    });
    $('#addBeatBtn').addEventListener('click', () => {
      state.plot.beats.push({ id: uid('b'), title: '', body: '', done: false });
      renderBeatsList();
      $('#beatsList').lastElementChild?.querySelector('.beat-title-input')?.focus();
      markSaving();
    });

    // 全局快捷键
    window.addEventListener('keydown', (e) => {
      if (e.key === 'F11') {
        e.preventDefault();
        toggleFocusMode();
      } else if (e.key === 'Escape') {
        if (!$('#confirmModalBackdrop').hidden) {
          $('#confirmModalBackdrop').hidden = true;
        } else if (state.focusMode) {
          toggleFocusMode(false);
        } else if (connectSourceCharId) {
          connectSourceCharId = null;
          renderGraph();
          renderCharSubActions();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        if (state.focusMode) return;
        state.studio.open = !state.studio.open;
        syncStudioContainer();
        markSaving();
      }
    });

    window.addEventListener('resize', () => {
      if (state.studio.mode === 'floating' && state.studio.open) {
        syncStudioContainer();
      }
    });
  }

  function init() {
    applyTheme(state.theme, false);
    if (state.sidebarCollapsed) {
      $('#sidebar').classList.add('collapsed');
      $('#restoreSidebarBtn').hidden = false;
    }
    $('#entityHighlightToggle').classList.toggle('active', state.entityHighlight);
    $('#entityHighlightToggle').setAttribute('aria-pressed', String(state.entityHighlight));

    setupWindowDragAndResize();
    setupGraphInteractions();
    bindEvents();

    renderEditorContent();
    renderWorldAll();
    renderCharAll();
    renderMasterOutline();
    renderBeatsList();
    renderTimelineAll();

    switchStudioTab(state.studio.activeTab);
    syncCharSubview();
    syncPlotSubview();
    syncFocusModeUI();
  }

  init();
})();
