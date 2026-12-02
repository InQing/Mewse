/* ==========================================================================
   Mewse（喵织梦）V2 阶段二 UI 原型交互脚本
   覆盖：专属主题右键菜单、四层正交正文装饰、右侧「手账」四页签、
        零占位「作者的话」、草稿箱与闪记、纯本地体检、设定出场反查与改名预览
   ========================================================================== */

(() => {
  'use strict';

  const STORAGE_KEY = 'mewse.v2.stage2.prototype.v1';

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

  const ANN_TYPE_META = {
    fix: { label: '待修', actionAble: true },
    check: { label: '待查', actionAble: true },
    note: { label: '脂批', actionAble: false },
  };

  const FS_STATUS_META = {
    open: { label: '未回收', sigil: '◆' },
    resolved: { label: '已回收', sigil: '◇' },
    setup: { label: '纯铺垫', sigil: '•' },
  };

  const FS_ROLE_META = {
    plant: '埋设',
    setup: '铺垫',
    payoff: '回收',
  };

  const STOP_WORDS = new Set([
    '我们', '你们', '他们', '她们', '自己', '什么', '时候', '没有', '不是', '就是',
    '已经', '还是', '可以', '因为', '所以', '但是', '不过', '如果', '虽然', '然后',
    '一个', '一些', '一样', '一直', '一起', '这里', '那里', '这样', '那样', '这么',
    '那么', '怎么', '知道', '觉得', '看着', '听见', '看见', '说道', '起来', '下去',
    '过来', '过去', '出来', '进去', '那个', '这个', '那些', '这些', '所有', '一切',
    '还有', '只是', '只有', '只要', '几乎', '大概', '或许', '似乎', '仿佛', '依然',
    '忽然', '突然', '立刻', '马上', '慢慢', '轻轻', '缓缓', '默默', '静静', '再次',
    '二十', '年前', '很多', '很久', '声音', '地方', '东西', '事情', '时候', '此时',
    '此刻', '此时此刻', '终于', '依然', '仍旧', '甚至', '而且', '并且', '或者',
    '只是为了', '不知道', '为什么', '事实上', '看起来', '没想到', '不应该',
  ]);

  function createInitialState() {
    return {
      theme: 'paper',
      focusMode: false,
      sidebarCollapsed: false,
      activeDoc: { kind: 'chapter', id: 'ch-5' },
      marks: {
        entity: true,
        annotation: true,
        foreshadow: true,
      },
      chapters: [
        {
          id: 'ch-1',
          code: '001',
          orderLabel: '第一章',
          title: '雨夜来客',
          authorNote: null,
          paragraphs: [
            '九月第一场秋雨落在雾港防波堤上的时候，沈舟刚把气象站的铜制气压计收进木箱。',
            '桌上放着那封没有邮票与寄件地址的牛皮纸信封，封口压着作废多年的北岬值班章。他下意识用指腹摩挲着纸边，忍不住想起二十年前那个同样潮湿的清晨。',
            '“你确定还要回去？”同事站在门口问道，“雾港的航线早就注销了。”',
            '“得去确认一件事。”沈舟把那封一封信折进风衣内袋，下意识看了一眼腕上早就停走的旧表。',
          ],
        },
        {
          id: 'ch-2',
          code: '002',
          orderLabel: '第二章',
          title: '旧灯塔',
          authorNote: null,
          paragraphs: [
            '次日清晨，雾港码头还浸在乳白色的海雾里，木栈道被海水打得发暗。',
            '沈舟沿着礁石小径往北岬走，远远看见旧灯塔灰白色的石壁从雾里浮现。二十年前那场大雾之后，铁门上的铜锁早已锈死，门框边却留着一串新近踩出的潮湿鞋印。',
            '他忍不住蹲下身查看鞋印的深浅，又抬头望向漆黑的塔顶。风吹过防波堤时，空气里似乎隐约飘来陈旧的煤油气味。',
          ],
        },
        {
          id: 'ch-3',
          code: '003',
          orderLabel: '第三章',
          title: '没有地址的信',
          authorNote: '这章写母亲的态度转变时留了点余地，后续第五章围巾细节会接上，记得二修时再压一压对话节奏。',
          paragraphs: [
            '回到老屋时，林素正在厨房热牛奶，听见门响只是肩头微微一顿。',
            '母亲没有问他为什么突然从城里回来，只是把刚织好的围巾叠进木柜最底层。沈舟忍不住望向柜门缝隙，下意识想开口追问父亲当年留下的值班日志，话到嘴边却又咽了回去。',
            '“家里屋顶漏雨，你住几天就回气象站吧。”母亲背对着他说，声音平静得像结了冰的港湾。',
          ],
        },
        {
          id: 'ch-4',
          code: '004',
          orderLabel: '第四章',
          title: '潮汐表',
          authorNote: null,
          paragraphs: [
            '午后雾散了些，沈舟去南码头三号木屋找退休领航员老陈。',
            '老陈从抽屉深处翻出一本边角卷起的旧潮汐表，翻到二十年前秋分那一页。“那晚根本不是停电。”老人压低声音，“外海有三艘货轮同时听见了三声船鸣，可港务日志把那一夜全部撕掉了。”',
            '沈舟借着窗光细看潮汐表背面的铅笔批注，忍不住呼吸一滞——那正是父亲一贯的记录笔迹。',
          ],
        },
        {
          id: 'ch-5',
          code: '005',
          orderLabel: '第五章',
          title: '雾中的船鸣',
          authorNote: null,
          paragraphs: [
            '沈舟是在第三声船鸣响起时醒来的。',
            '那声音隔着浓雾传过来，低缓，悠长，像有人在水下敲响一口古老的钟。他睁开眼，看见窗帘缝隙里漏进一线灰白的天光，床头柜上放着一杯昨夜倒的水，水面还在极其细微地震动。他伸手按住玻璃杯壁，指尖传来微凉的震颤，可那股莫名的悸动并未立刻散去，直到远处港湾的回声彻底融进雾气里，水面才重新归于平静，连带着整间屋子都安静得让人有些发慌。',
            '“你听见了吗？”',
            '门外传来母亲的声音。沈舟没有立刻回答，只是下意识攥紧了床单。他望着天花板，等第四声船鸣，可走廊里的钟摆走了很久，海面再没有任何声音，唯有潮湿的海风一遍遍叩打着松动的木窗棂。',
            '“听见过。”他说，“很多年前。”',
            '门被推开了一条缝。母亲站在那里，手里握着那条他带回来的旧围巾。她的指节有些发白，目光却忍不住往楼下街角瞥去，似乎在确认什么不愿被人看见的身影。',
            '“今天别去灯塔。”她说，“雾太厚了，灯塔那边什么都没有。”',
            '沈舟坐起身，下意识披上搭在椅背上的外套。窗外的雾正漫过屋顶，街上的路灯一盏接一盏熄灭。他忽然想起父亲离开的那个清晨，也是这样的天气，也有船鸣，只是那时候，他以为所有的船最终都会回来。',
            '他走到窗边，看见一个穿深色雨衣的人站在街角，仰着头，正朝这扇窗望来。',
            '那个人手里拿着一封信，信封角上印着已经停用的雾港潮汐表编号。沈舟忍不住推开半扇木窗，海雾瞬间涌进室内，带着微咸的水汽扑在脸上，也彻底遮住了街角来客的神情。',
          ],
        },
      ],
      drafts: [
        {
          id: 'draft-1',
          title: '备用开篇：旧灯塔铜铃视角',
          paragraphs: [
            '在雾港，没有人会在秋分夜独自登上北岬防波堤。',
            '铜铃最后一次自行鸣响时，守塔人值班室里的煤油灯还亮着半盏，桌面摊开的正是那份作废的潮汐表。',
          ],
        },
        {
          id: 'draft-2',
          title: '废稿：南码头夜谈长对话',
          paragraphs: [
            '“如果当年引航艇根本没有触礁呢？”沈舟把铅笔抄录的时刻表推过木桌。',
            '老陈沉默了许久，烟斗里的火星在雾夜里明灭不定：“那他们就得一直等第四声船鸣响起，才能靠岸。”',
          ],
        },
      ],
      journal: {
        open: true,
        width: 356,
        activeTab: 'annotations', // 'annotations' | 'foreshadows' | 'notes' | 'check'
        annScope: 'chapter', // 'chapter' | 'todo'
        annTypeFilter: 'all', // 'all' | 'fix' | 'check' | 'note'
        fsStatusFilter: 'all', // 'all' | 'open' | 'resolved' | 'setup'
        fsGroupByArc: false,
        fsSearch: '',
        expandedFsIds: ['fs-1'],
        noteTagFilter: 'all',
        noteUsedExpanded: false,
        checkScope: 'chapter', // 'chapter' | 'book'
        activeCheckWord: null,
        activeCheckHitIdx: 0,
      },
      annotations: [
        {
          id: 'ann-1',
          docId: 'ch-5',
          kind: 'range',
          type: 'fix',
          quote: '水面还在极其细微地震动',
          prefix: '昨夜倒的水，',
          suffix: '。他伸手按住',
          body: '这里「地震动」容易连读成地震，二修改成「水面轻轻震动」或加顿挫会更顺。',
          resolved: false,
          orphaned: false,
          createdAt: '14:12',
        },
        {
          id: 'ann-2',
          docId: 'ch-5',
          kind: 'range',
          type: 'check',
          quote: '已经停用的雾港潮汐表编号',
          prefix: '信封角上印着',
          suffix: '。沈舟忍不住',
          body: '核对第一章与第四章里潮汐表的废止年份是否统一写为「二十年前」。',
          resolved: false,
          orphaned: false,
          createdAt: '14:18',
        },
        {
          id: 'ann-3',
          docId: 'ch-5',
          kind: 'range',
          type: 'note',
          quote: '“今天别去灯塔。”她说',
          prefix: '有些发白。',
          suffix: '，“雾太厚了',
          body: '脂批：这一句母子拉扯感好喜欢！短句压迫感正好卡在船鸣余韵里。',
          resolved: false,
          orphaned: false,
          createdAt: '14:21',
        },
        {
          id: 'ann-4',
          docId: 'ch-5',
          kind: 'paragraph',
          paraIndex: 5,
          type: 'fix',
          quote: '门被推开了一条缝。母亲站在那里，手里握着那条他带回来的旧围巾。',
          prefix: '',
          suffix: '',
          body: '补充一下围巾的颜色或针脚磨损细节，呼应第三章林素叠围巾的动作。',
          resolved: false,
          orphaned: false,
          createdAt: '14:26',
        },
        {
          id: 'ann-5',
          docId: 'ch-2',
          kind: 'range',
          type: 'fix',
          quote: '门框边却留着一串新近踩出的潮湿鞋印',
          prefix: '铜锁早已锈死，',
          suffix: '。他忍不住蹲下身',
          body: '确认这串鞋印属于雨衣人还是老陈，避免后续时间线对不上。',
          resolved: false,
          orphaned: false,
          createdAt: '11:40',
        },
        {
          id: 'ann-6',
          docId: 'ch-3',
          kind: 'range',
          type: 'check',
          quote: '听见门响只是肩头微微一顿',
          prefix: '正在厨房热牛奶，',
          suffix: '。母亲没有问他',
          body: '原段写过炉灶火声，删掉后重新锚定或检查衔接。',
          resolved: false,
          orphaned: true,
          createdAt: '昨日',
        },
      ],
      foreshadows: [
        {
          id: 'fs-1',
          title: '第四声船鸣与旧信送达规则',
          secret: '前三声只是外海船只辨向，唯有「旧信」即将换手送达前才会响起第四声。',
          arcTag: '船鸣真相',
          status: 'open', // 'open' | 'resolved' | 'setup'
          anchors: [
            { id: 'fa-1', docId: 'ch-4', role: 'plant', quote: '外海有三艘货轮同时听见了三声船鸣', orphaned: false },
            { id: 'fa-2', docId: 'ch-5', role: 'setup', quote: '等第四声船鸣，可走廊里的钟摆走了很久', orphaned: false },
          ],
        },
        {
          id: 'fs-2',
          title: '旧围巾的织法与隐藏去向',
          secret: '母亲手里握着的那条围巾内衬缝着引航艇当年的金属铭牌。',
          arcTag: '二十年前失踪',
          status: 'setup',
          anchors: [
            { id: 'fa-3', docId: 'ch-3', role: 'plant', quote: '只是把刚织好的围巾叠进木柜最底层', orphaned: false },
            { id: 'fa-4', docId: 'ch-5', role: 'setup', quote: '手里握着那条他带回来的旧围巾', orphaned: false },
          ],
        },
        {
          id: 'fs-3',
          title: '无址牛皮纸信与街角寄信人',
          secret: '首章寄到气象站的信，由街角穿深色雨衣的同行亲手转交第二封回执。',
          arcTag: '船鸣真相',
          status: 'resolved',
          anchors: [
            { id: 'fa-5', docId: 'ch-1', role: 'plant', quote: '桌上放着那封没有邮票与寄件地址的牛皮纸信封', orphaned: false },
            { id: 'fa-6', docId: 'ch-5', role: 'payoff', quote: '看见一个穿深色雨衣的人站在街角', orphaned: false },
          ],
        },
        {
          id: 'fs-4',
          title: '北岬值班室缺失的最后一页日志',
          secret: '大结局前在灯塔暗格发现被林素撕走又私藏的半页记录（待后期章埋入）。',
          arcTag: '二十年前失踪',
          status: 'open',
          anchors: [],
        },
      ],
      notes: [
        {
          id: 'n-1',
          text: '描写雾气漫过防波堤时，用「像被浸泡发白的旧纸」比喻天光。',
          tags: ['氛围'],
          pinned: true,
          used: false,
          createdAt: '13:50',
        },
        {
          id: 'n-2',
          text: '老陈台词：「雾港人不听钟点，听汽笛。」可以用在第六章南码头对峙。',
          tags: ['台词'],
          pinned: false,
          used: false,
          createdAt: '14:05',
        },
        {
          id: 'n-3',
          text: '查一下上世纪九十年代港务航运潮汐表的编号格式。',
          tags: ['考据'],
          pinned: false,
          used: false,
          createdAt: '14:15',
        },
        {
          id: 'n-4',
          text: '母亲对儿子返乡的反常克制，其实是因为她已经提前收到过雨衣人的警告信。',
          tags: ['伏笔'],
          pinned: false,
          used: true,
          createdAt: '昨日',
        },
        {
          id: 'n-5',
          text: '开篇水杯随船鸣低频共振的细节，可以放进第 5 章开头增强代入感。',
          tags: ['氛围'],
          pinned: false,
          used: true,
          createdAt: '昨日',
        },
      ],
      checkPrefs: {
        ignoredWords: ['声音'],
      },
      studio: {
        open: false,
        mode: 'floating', // 'floating' | 'docked' | 'fullscreen'
        lastNonFullMode: 'floating',
        dockSide: 'right', // 'left' | 'right'
        dockWidthPct: 48,
        pinned: false,
        floatRect: { x: 180, y: 74, w: 820, h: 590 },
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
            attrs: [{ key: '据点', value: '南码头三号木屋' }],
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
          { id: 'b-1', title: '第一阶段 · 返乡与雨夜来客', body: '交代雾港潮湿压抑的日常氛围，通过无址信件与停走的手表确立「二十年前」的时间锚点。', done: true },
          { id: 'b-2', title: '第二阶段 · 三声船鸣与街角寄信人', body: '第5章核心转折：母亲的阻拦与街角穿雨衣者的现身形成张力，引出旧潮汐表编号线索。', done: true },
          { id: 'b-3', title: '第三阶段 · 潜入北岬旧灯塔', body: '沈舟绕开母亲独自登塔，在值班室暗格找到父亲撕下的半页日志与铜钟录音带。', done: false },
          { id: 'b-4', title: '第四阶段 · 第四声响起时', body: '秋分大雾封港，海面响起第四声船鸣，揭示寄信人与父亲当年置换身份的秘密。', done: false },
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
      if (parsed && parsed.chapters && parsed.journal && parsed.studio && parsed.world && parsed.characters) {
        const rect = parsed.studio.floatRect || fallback.studio.floatRect;
        rect.w = Math.max(520, Math.min(rect.w, window.innerWidth - 24));
        rect.h = Math.max(400, Math.min(rect.h, window.innerHeight - 24));
        rect.x = Math.max(12, Math.min(rect.x, window.innerWidth - Math.min(rect.w, 260)));
        rect.y = Math.max(12, Math.min(rect.y, window.innerHeight - 100));
        parsed.studio.floatRect = rect;
        return parsed;
      }
    } catch {
      // 忽略损坏缓存
    }
    return fallback;
  }

  let state = loadState();
  let saveTimer = null;
  let preFocusStudioOpen = null;
  let preFocusJournalOpen = null;
  let preFocusMarks = null;
  let hoverDebounceTimer = null;
  let hoverLeaveTimer = null;
  let connectSourceCharId = null;
  let activeEdgePopoverId = null;
  let editorClipboard = '';
  let lastSavedEditorRange = null;
  let pendingRenameDrafts = { world: {}, char: {} };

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
      if (line.startsWith('### ')) html += `<h3>${formatInlineMd(line.slice(4))}</h3>`;
      else if (line.startsWith('## ')) html += `<h2>${formatInlineMd(line.slice(3))}</h2>`;
      else if (line.startsWith('# ')) html += `<h1>${formatInlineMd(line.slice(2))}</h1>`;
      else if (line.startsWith('> ')) html += `<blockquote>${formatInlineMd(line.slice(2))}</blockquote>`;
      else html += `<p>${formatInlineMd(line)}</p>`;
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
        // 忽略存储限制
      }
      if (pill) {
        pill.dataset.state = 'saved';
        pill.querySelector('.autosave-text').textContent = '已保存';
      }
    }, 280);
  }

  function showToast(msg, actionBtn = null) {
    const container = $('#toastContainer');
    const el = document.createElement('div');
    el.className = 'toast-item';
    el.style.display = 'flex';
    el.style.alignItems = 'center';
    el.style.gap = '10px';
    el.style.pointerEvents = actionBtn ? 'auto' : 'none';
    const textSpan = document.createElement('span');
    textSpan.textContent = msg;
    el.appendChild(textSpan);
    if (actionBtn) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mini-btn primary';
      btn.style.height = '22px';
      btn.style.fontSize = '11px';
      btn.textContent = actionBtn.label;
      btn.addEventListener('click', () => {
        el.remove();
        actionBtn.onClick();
      });
      el.appendChild(btn);
    }
    container.appendChild(el);
    setTimeout(() => el.remove(), actionBtn ? 4200 : 2400);
  }

  function plainSummary(text, max = 64) {
    const clean = String(text || '').replace(/[#>*`\-]/g, '').replace(/\s+/g, ' ').trim();
    if (!clean) return '暂无简介';
    return clean.length > max ? `${clean.slice(0, max)}…` : clean;
  }

  function getActiveDoc() {
    if (state.activeDoc.kind === 'draft') {
      return state.drafts.find((d) => d.id === state.activeDoc.id) || state.drafts[0] || state.chapters[0];
    }
    return state.chapters.find((c) => c.id === state.activeDoc.id) || state.chapters[state.chapters.length - 1];
  }

  function getChapterOrderMap() {
    const map = new Map();
    state.chapters.forEach((ch, idx) => map.set(ch.id, { index: idx, chapter: ch }));
    return map;
  }

  function getChapterDisplayName(docId) {
    const ch = state.chapters.find((c) => c.id === docId);
    if (ch) return ch.orderLabel;
    const dr = state.drafts.find((d) => d.id === docId);
    return dr ? `草稿 · ${dr.title}` : docId;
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

  // ---------- 左侧目录树（草稿箱 + 卷章） ----------
  function renderSidebarTrees() {
    const draftHost = $('#draftTreeList');
    const chapterHost = $('#chapterTreeList');
    $('#draftCountBadge').textContent = String(state.drafts.length);

    draftHost.innerHTML = state.drafts.map((d) => {
      const active = state.activeDoc.kind === 'draft' && state.activeDoc.id === d.id;
      return `
        <button type="button" class="tree-item ${active ? 'active' : ''}" data-doc-kind="draft" data-doc-id="${d.id}">
          <svg class="icon small"><use href="#i-file"/></svg>
          <span>${escapeHtml(d.title)}</span>
        </button>
      `;
    }).join('');

    chapterHost.innerHTML = state.chapters.map((ch) => {
      const active = state.activeDoc.kind === 'chapter' && state.activeDoc.id === ch.id;
      return `
        <button type="button" class="tree-item ${active ? 'active' : ''}" data-doc-kind="chapter" data-doc-id="${ch.id}" ${active ? 'aria-current="page"' : ''}>
          <svg class="icon small"><use href="#i-file"/></svg>
          <span>${escapeHtml(ch.code)} ${escapeHtml(ch.title)}</span>
        </button>
      `;
    }).join('');

    $$('.tree-item', $('#sidebar')).forEach((btn) => {
      btn.addEventListener('click', () => {
        switchActiveDoc(btn.dataset.docKind, btn.dataset.docId);
      });
    });
  }

  function switchActiveDoc(kind, id) {
    closeAllPopups();
    state.activeDoc = { kind, id };
    state.journal.activeCheckWord = null;
    renderSidebarTrees();
    renderEditorHeaderAndBody();
    renderJournalActivePanel();
    markSaving();
  }

  // ---------- 设定台三态宿主 & 右侧手账空间共生 ----------
  function clampFloatRect(rect) {
    const minW = 520;
    const minH = 400;
    const w = Math.max(minW, Math.min(rect.w, window.innerWidth - 24));
    const h = Math.max(minH, Math.min(rect.h, window.innerHeight - 24));
    const x = Math.max(8, Math.min(rect.x, window.innerWidth - w - 8));
    const y = Math.max(8, Math.min(rect.y, window.innerHeight - h - 8));
    return { x, y, w, h };
  }

  function applyNarrowSpaceGuard() {
    const banner = $('#narrowGuardBanner');
    const guardText = $('#narrowGuardText');
    if (state.focusMode) {
      banner.hidden = true;
      return;
    }

    const sidebarW = state.sidebarCollapsed ? 0 : 232;
    const journalW = state.journal.open ? state.journal.width + 5 : 0;
    const studioDocked = state.studio.open && state.studio.mode === 'docked';
    const stageW = window.innerWidth - sidebarW - journalW;
    const editorW = studioDocked ? stageW * (1 - state.studio.dockWidthPct / 100) : stageW;

    if (state.journal.open && editorW < 420 && !state.sidebarCollapsed) {
      state.sidebarCollapsed = true;
      $('#sidebar').classList.add('collapsed');
      $('#restoreSidebarBtn').hidden = false;
      showToast('窗口空间紧凑，已自动收起左侧目录树');
    }

    const afterSidebarW = state.sidebarCollapsed ? 0 : 232;
    const afterStageW = window.innerWidth - afterSidebarW - journalW;
    const afterEditorW = studioDocked ? afterStageW * (1 - state.studio.dockWidthPct / 100) : afterStageW;

    if (afterEditorW < 340 && state.journal.open) {
      guardText.textContent = '当前主写作画布较窄，建议先将「设定台」切为独立悬浮窗或收起一侧边栏。';
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }

  function syncJournalContainer() {
    const pane = $('#journalPane');
    const resizer = $('#journalResizer');
    const toggleBtn = $('#journalToggleBtn');
    const effectiveOpen = state.journal.open && !state.focusMode;

    toggleBtn.setAttribute('aria-pressed', String(state.journal.open));
    pane.hidden = !effectiveOpen;
    resizer.hidden = !effectiveOpen;
    if (effectiveOpen) {
      const clampedW = Math.max(280, Math.min(460, state.journal.width || 356));
      state.journal.width = clampedW;
      pane.style.width = `${clampedW}px`;
      pane.style.flexBasis = `${clampedW}px`;
    }
    syncPendingBadge();
    applyNarrowSpaceGuard();
  }

  function syncPendingBadge() {
    const pendingCount = state.annotations.filter((a) => !a.resolved && a.type !== 'note').length;
    const dot = $('#journalPendingDot');
    if (dot) dot.hidden = pendingCount === 0 || state.focusMode;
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
      applyNarrowSpaceGuard();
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

    if (state.studio.activeTab === 'character' && state.studio.charSub === 'graph') {
      requestAnimationFrame(renderGraph);
    }
    applyNarrowSpaceGuard();
  }

  function syncFocusModeUI() {
    const app = $('#app');
    app.dataset.focus = String(state.focusMode);
    $('#focusExitBtn').hidden = !state.focusMode;
    closeAllPopups();
    syncStudioContainer();
    syncJournalContainer();
    renderEditorContent({ force: true });
  }

  function toggleFocusMode(next) {
    const target = typeof next === 'boolean' ? next : !state.focusMode;
    if (target === state.focusMode) return;
    if (target) {
      preFocusStudioOpen = state.studio.open;
      preFocusJournalOpen = state.journal.open;
      preFocusMarks = { ...state.marks };
    } else {
      if (preFocusStudioOpen !== null) {
        state.studio.open = preFocusStudioOpen;
        preFocusStudioOpen = null;
      }
      if (preFocusJournalOpen !== null) {
        state.journal.open = preFocusJournalOpen;
        preFocusJournalOpen = null;
      }
      if (preFocusMarks !== null) {
        state.marks = { ...preFocusMarks };
        preFocusMarks = null;
      }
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

  function switchJournalTab(tab) {
    state.journal.activeTab = tab;
    $$('.journal-tab').forEach((btn) => {
      const active = btn.dataset.jtab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $$('.journal-panel').forEach((panel) => {
      const active = panel.id === `journalPanel-${tab}`;
      panel.classList.toggle('active', active);
      panel.hidden = !active;
    });
    renderJournalActivePanel();
    markSaving();
  }

  function openJournalAt(tab) {
    state.journal.open = true;
    syncJournalContainer();
    switchJournalTab(tab);
  }

  // ---------- 视觉标记开关弹出层（无原生 <select>） ----------
  function renderMarksPopover() {
    const pop = $('#marksPopover');
    const items = [
      { key: 'entity', label: '正文词条识别' },
      { key: 'annotation', label: '正文批注标记' },
      { key: 'foreshadow', label: '正文伏笔标记' },
    ];
    pop.innerHTML = items.map((it) => `
      <button type="button" class="marks-option ${state.marks[it.key] ? 'on' : ''}" data-mark-key="${it.key}" role="menuitemcheckbox" aria-checked="${state.marks[it.key]}">
        <span>${it.label}</span>
        <span class="marks-switch-pill" aria-hidden="true"></span>
      </button>
    `).join('');

    const anyOn = state.marks.entity || state.marks.annotation || state.marks.foreshadow;
    $('#marksToggleBtn').classList.toggle('active', anyOn);

    $$('[data-mark-key]', pop).forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const k = btn.dataset.markKey;
        state.marks[k] = !state.marks[k];
        if (k === 'entity' && !state.marks.entity) hideHoverCard();
        renderMarksPopover();
        renderEditorContent({ force: true });
        markSaving();
      });
    });
  }

  // ---------- 正文四层正交渲染引擎 ----------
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

    list.sort((a, b) => b.term.length - a.term.length);
    return list;
  }

  function findQuoteRangeInText(text, quote, prefix = '') {
    if (!quote) return null;
    if (prefix) {
      const idxWithPrefix = text.indexOf(prefix + quote);
      if (idxWithPrefix !== -1) {
        const start = idxWithPrefix + prefix.length;
        return { start, end: start + quote.length };
      }
    }
    const idx = text.indexOf(quote);
    if (idx !== -1) {
      return { start: idx, end: idx + quote.length };
    }
    return null;
  }

  function renderParagraphWithLayers(text, paraIndex, docId, dict) {
    if (text.trim() === '— * * * —' || text.trim() === '***') {
      return { html: '— * * * —', paraAnn: null, isDivider: true };
    }

    const showDecorations = !state.focusMode;
    const paraAnn = showDecorations && state.marks.annotation
      ? state.annotations.find((a) => !a.orphaned && a.docId === docId && a.kind === 'paragraph' && a.paraIndex === paraIndex)
      : null;

    // 1. 对话区间（闭合中文双引号或直角引号）
    const dialogueRanges = [];
    const dlgRe = /“[^”\n]+”|「[^」\n]+」/g;
    let m;
    while ((m = dlgRe.exec(text)) !== null) {
      dialogueRanges.push({ start: m.index, end: m.index + m[0].length });
    }

    // 2. 设定词区间
    const entityRanges = [];
    if (showDecorations && state.marks.entity && dict.length) {
      const occupied = new Array(text.length).fill(false);
      for (const item of dict) {
        let start = 0;
        while (start < text.length) {
          const idx = text.indexOf(item.term, start);
          if (idx === -1) break;
          const end = idx + item.term.length;
          let overlap = false;
          for (let i = idx; i < end; i++) if (occupied[i]) { overlap = true; break; }
          if (!overlap) {
            for (let i = idx; i < end; i++) occupied[i] = true;
            entityRanges.push({ start, end, item });
          }
          start = idx + item.term.length;
        }
      }
    }

    // 3. 范围批注区间
    const annRanges = [];
    if (showDecorations && state.marks.annotation) {
      for (const ann of state.annotations) {
        if (ann.orphaned || ann.docId !== docId || ann.kind !== 'range') continue;
        const hit = findQuoteRangeInText(text, ann.quote, ann.prefix);
        if (hit) annRanges.push({ start: hit.start, end: hit.end, ann });
      }
    }

    // 4. 伏笔锚点区间
    const fsRanges = [];
    if (showDecorations && state.marks.foreshadow) {
      for (const fs of state.foreshadows) {
        for (const anc of fs.anchors) {
          if (anc.orphaned || anc.docId !== docId) continue;
          const hit = findQuoteRangeInText(text, anc.quote);
          if (hit) fsRanges.push({ start: hit.start, end: hit.end, fs, anc });
        }
      }
    }

    // 5. 体检高频词联动高亮区间
    const checkRanges = [];
    const checkWord = state.journal.activeCheckWord;
    if (showDecorations && checkWord) {
      let start = 0;
      while (start < text.length) {
        const idx = text.indexOf(checkWord, start);
        if (idx === -1) break;
        checkRanges.push({ start: idx, end: idx + checkWord.length });
        start = idx + checkWord.length;
      }
    }

    // 收集全部断点切分，保证各通道完全正交叠加
    const points = new Set([0, text.length]);
    [dialogueRanges, entityRanges, annRanges, fsRanges, checkRanges].forEach((arr) => {
      arr.forEach((r) => {
        if (r.start >= 0 && r.end <= text.length && r.start < r.end) {
          points.add(r.start);
          points.add(r.end);
        }
      });
    });

    const sorted = Array.from(points).sort((a, b) => a - b);
    let html = '';

    for (let i = 0; i < sorted.length - 1; i++) {
      const s = sorted[i];
      const e = sorted[i + 1];
      if (s >= e) continue;
      const slice = text.slice(s, e);

      const dlg = dialogueRanges.some((r) => r.start <= s && r.end >= e);
      const ent = entityRanges.find((r) => r.start <= s && r.end >= e);
      const ann = annRanges.find((r) => r.start <= s && r.end >= e);
      const fs = fsRanges.find((r) => r.start <= s && r.end >= e);
      const chk = checkRanges.some((r) => r.start <= s && r.end >= e);

      const classes = [];
      const attrs = [];
      if (dlg) classes.push('dlg-text');
      if (ent) {
        classes.push('entity-hit');
        attrs.push(`data-kind="${ent.item.kind}"`, `data-entity-id="${ent.item.id}"`);
      }
      if (ann) {
        classes.push('ann-mark');
        attrs.push(`data-ann-id="${ann.ann.id}"`, `data-ann-type="${ann.ann.type}"`);
      }
      if (fs) {
        classes.push('fs-mark');
        attrs.push(`data-fs-id="${fs.fs.id}"`, `data-fs-status="${fs.fs.status}"`);
      }
      if (chk) classes.push('check-hit');

      if (classes.length) {
        html += `<span class="${classes.join(' ')}" ${attrs.join(' ')}>${escapeHtml(slice)}</span>`;
      } else {
        html += escapeHtml(slice);
      }

      // 若某伏笔区间恰好结束于 e，在末尾附加微缩不可编辑签章；若后面紧跟标点，用 nowrap 防止标点孤立换行
      const endingFs = fsRanges.filter((r) => r.end === e);
      if (endingFs.length) {
        let sigilsHtml = '';
        for (const item of endingFs) {
          const meta = FS_STATUS_META[item.fs.status] || FS_STATUS_META.open;
          sigilsHtml += `<span class="fs-sigil ${item.fs.status}" contenteditable="false" data-fs-id="${item.fs.id}" title="${escapeHtml(item.fs.title)}（${meta.label}）">${meta.sigil}</span>`;
        }
        const nextSlice = i + 1 < sorted.length - 1 ? text.slice(sorted[i + 1], sorted[i + 2]) : '';
        if (/^[。？！，、；：”」]$/.test(nextSlice)) {
          html += `<span class="fs-sigil-tail">${sigilsHtml}${escapeHtml(nextSlice)}</span>`;
          i += 1;
        } else {
          html += sigilsHtml;
        }
      }
    }

    return { html, paraAnn, isDivider: false };
  }

  function renderEditorHeaderAndBody() {
    const doc = getActiveDoc();
    const isDraft = state.activeDoc.kind === 'draft';
    $('#chapterLocation').innerHTML = isDraft
      ? `草稿箱 <span class="sep">/</span> ${escapeHtml(doc.title)}`
      : `第一卷 · 归港 <span class="sep">/</span> ${escapeHtml(doc.orderLabel)}`;
    $('#chapterTitle').value = doc.title;
    $('#chapterOrderLabel').textContent = isDraft ? '草稿' : doc.orderLabel;
    $('#copyChapterBtn').hidden = isDraft;
    $('#exportChapterBtn').hidden = isDraft;

    renderEditorContent();
    renderAuthorNote();
    renderCheckHighlightBar();
  }

  function renderEditorContent({ force = false } = {}) {
    const editor = $('#editorContent');
    if (!force && document.activeElement === editor) return;
    const doc = getActiveDoc();
    const dict = buildEntityDictionary();
    editor.innerHTML = doc.paragraphs
      .map((p, idx) => {
        const res = renderParagraphWithLayers(p, idx, doc.id, dict);
        if (res.isDivider) {
          return `<p class="scene-divider-p" data-para-idx="${idx}">${res.html}</p>`;
        }
        const cls = res.paraAnn ? ` class="para-ann" data-ann-id="${res.paraAnn.id}" data-ann-type="${res.paraAnn.type}"` : '';
        return `<p${cls} data-para-idx="${idx}">${res.html}</p>`;
      })
      .join('');
    updateWordStat();
  }

  function syncEditorParagraphsFromDom() {
    const editor = $('#editorContent');
    const doc = getActiveDoc();
    const pNodes = $$('p', editor);
    if (pNodes.length) {
      doc.paragraphs = pNodes.map((p) => {
        // 提取纯正文时过滤掉不可编辑的伏笔签章（◆ ◇ •）
        const clone = p.cloneNode(true);
        $$('.fs-sigil', clone).forEach((s) => s.remove());
        return clone.textContent || '';
      });
    }
    reconcileAnchorsForDoc(doc);
    updateWordStat();
    syncPendingBadge();
  }

  // 软锚定重吸附与游离态保护：绝不静默丢弃数据
  function reconcileAnchorsForDoc(doc) {
    const fullText = doc.paragraphs.join('\n');
    let changed = false;

    for (const ann of state.annotations) {
      if (ann.docId !== doc.id) continue;
      if (ann.kind === 'paragraph') {
        const paraText = doc.paragraphs[ann.paraIndex];
        if (!paraText || !paraText.trim()) {
          if (!ann.orphaned) { ann.orphaned = true; changed = true; }
        }
      } else if (ann.quote) {
        const stillExists = fullText.includes(ann.quote);
        if (!stillExists && !ann.orphaned) {
          ann.orphaned = true;
          changed = true;
        } else if (stillExists && ann.orphaned) {
          ann.orphaned = false;
          changed = true;
        }
      }
    }

    for (const fs of state.foreshadows) {
      for (const anc of fs.anchors) {
        if (anc.docId !== doc.id || !anc.quote) continue;
        const stillExists = fullText.includes(anc.quote);
        if (!stillExists && !anc.orphaned) {
          anc.orphaned = true;
          changed = true;
        } else if (stillExists && anc.orphaned) {
          anc.orphaned = false;
          changed = true;
        }
      }
    }

    if (changed && state.journal.open) {
      renderJournalActivePanel();
    }
  }

  function updateWordStat() {
    const doc = getActiveDoc();
    // 严格隔离规则：绝对不计入「作者的话」、批注或伏笔备注字数
    const total = doc.paragraphs
      .filter((p) => p.trim() !== '— * * * —' && p.trim() !== '***')
      .join('')
      .replace(/\s/g, '').length;
    $('#chapterWordStat').textContent = `正文 ${total} 字`;
  }

  // ---------- 零占位章末「作者的话」 ----------
  function renderAuthorNote() {
    const mount = $('#authorNoteMount');
    if (state.activeDoc.kind !== 'chapter') {
      mount.hidden = true;
      mount.innerHTML = '';
      return;
    }
    const ch = getActiveDoc();
    if (ch.authorNote === null || ch.authorNote === undefined) {
      mount.hidden = true;
      mount.innerHTML = '';
      return;
    }
    mount.hidden = false;
    mount.innerHTML = `
      <div class="author-note-head">
        <span class="author-note-title">
          <svg class="icon small" aria-hidden="true"><use href="#i-edit"/></svg>
          <span>作者的话</span>
        </span>
        <div class="author-note-actions">
          <button type="button" class="mini-btn" id="copyAuthorNoteOnlyBtn">单独复制</button>
          <button type="button" class="mini-btn" id="removeAuthorNoteBtn">移除</button>
        </div>
      </div>
      <textarea class="author-note-textarea" id="authorNoteTextarea" placeholder="写点只给读者看的话，不会计入正文字数或写入正文文件…">${escapeHtml(ch.authorNote)}</textarea>
    `;

    $('#authorNoteTextarea', mount).addEventListener('input', (e) => {
      ch.authorNote = e.target.value;
      markSaving();
    });
    $('#copyAuthorNoteOnlyBtn', mount).addEventListener('click', () => {
      copyTextSafe(ch.authorNote || '', '已单独复制作者的话');
    });
    $('#removeAuthorNoteBtn', mount).addEventListener('click', () => {
      ch.authorNote = null;
      renderAuthorNote();
      markSaving();
      showToast('已移除作者的话，恢复零占位');
    });
  }

  function insertAuthorNoteForActiveChapter() {
    if (state.activeDoc.kind !== 'chapter') return;
    const ch = getActiveDoc();
    if (ch.authorNote !== null && ch.authorNote !== undefined) return;
    ch.authorNote = '';
    renderAuthorNote();
    markSaving();
    setTimeout(() => {
      const ta = $('#authorNoteTextarea');
      if (ta) {
        ta.scrollIntoView({ behavior: 'smooth', block: 'center' });
        ta.focus();
      }
    }, 30);
  }

  // ---------- 专属主题右键菜单（无自动划词浮条） ----------
  function closeAllPopups() {
    $('#contextMenu').hidden = true;
    $('#annotationPopover').hidden = true;
    $('#foreshadowPopover').hidden = true;
    $('#entityHoverCard').hidden = true;
    $('#marksPopover').hidden = true;
    $('#marksToggleBtn').setAttribute('aria-expanded', 'false');
    $('#themePopover').hidden = true;
    $('#themeTrigger').setAttribute('aria-expanded', 'false');
  }

  function getSelectionInEditor() {
    const sel = window.getSelection();
    const editor = $('#editorContent');
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return null;

    const pEl = (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement)?.closest('p[data-para-idx]');
    const paraIndex = pEl ? Number(pEl.dataset.paraIdx) : Math.max(0, getActiveDoc().paragraphs.length - 1);

    const clone = range.cloneContents();
    $$('.fs-sigil', clone).forEach((s) => s.remove());
    const rawText = clone.textContent.trim();

    return {
      range: range.cloneRange(),
      text: rawText,
      isCollapsed: sel.isCollapsed || !rawText,
      paraIndex,
      paraText: getActiveDoc().paragraphs[paraIndex] || '',
    };
  }

  function positionFloatingBox(el, x, y, widthGuess = 240, heightGuess = 280) {
    el.hidden = false;
    const w = el.offsetWidth || widthGuess;
    const h = el.offsetHeight || heightGuess;
    const left = Math.max(10, Math.min(x, window.innerWidth - w - 10));
    const top = Math.max(10, Math.min(y, window.innerHeight - h - 10));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  function openEditorContextMenu(e) {
    e.preventDefault();
    if (state.focusMode) return;
    closeAllPopups();

    const doc = getActiveDoc();
    const isChapter = state.activeDoc.kind === 'chapter';
    const selInfo = getSelectionInEditor();
    if (selInfo) lastSavedEditorRange = selInfo.range;

    // 检测右键命中的已有标记上下文
    const hitAnnEl = e.target.closest('[data-ann-id]');
    const hitFsEl = e.target.closest('[data-fs-id]');
    const hitEntityEl = e.target.closest('.entity-hit');

    const hitAnn = hitAnnEl ? state.annotations.find((a) => a.id === hitAnnEl.dataset.annId) : null;
    const hitFs = hitFsEl ? state.foreshadows.find((f) => f.id === hitFsEl.dataset.fsId) : null;
    const hitEnt = hitEntityEl ? findEntityInfo(hitEntityEl.dataset.kind, hitEntityEl.dataset.entityId) : null;

    const menu = $('#contextMenu');
    const sections = [];

    // 1. 标记命中上下文快捷项（V2-S2-FR-1.3）
    const hitItems = [];
    if (hitAnn) {
      hitItems.push({ id: 'ctx-view-ann', icon: 'i-message', label: '查看 / 编辑此批注', priority: true });
      if (hitAnn.type !== 'note') {
        hitItems.push({
          id: 'ctx-toggle-ann',
          icon: 'i-check',
          label: hitAnn.resolved ? '重新打开此批注' : '标记此批注已解决',
          priority: true,
        });
      }
    }
    if (hitFs) {
      hitItems.push({ id: 'ctx-view-fs', icon: 'i-diamond', label: `查看伏笔：${hitFs.title.slice(0, 8)}`, priority: true });
    }
    if (hitEnt) {
      hitItems.push({ id: 'ctx-view-ent', icon: 'i-compass', label: `在设定台查看：${hitEnt.title}`, priority: true });
    }
    if (hitItems.length) {
      sections.push({ label: '命中标记', items: hitItems });
    }

    // 2. 语境感知创作操作组（V2-S2-FR-1.2）
    const hasSelection = selInfo && !selInfo.isCollapsed;
    if (hasSelection) {
      const shortTerm = selInfo.text.replace(/\s+/g, '');
      sections.push({
        label: '创作操作',
        items: [
          { id: 'ctx-add-ann', icon: 'i-message', label: '添加批注', shortcut: 'Ctrl+Alt+M' },
          { id: 'ctx-add-fs', icon: 'i-diamond', label: '埋为伏笔', shortcut: 'Ctrl+Alt+F' },
          { id: 'ctx-add-world', icon: 'i-book', label: '收录至世界书', disabled: shortTerm.length > 24 },
          { id: 'ctx-add-char', icon: 'i-users', label: '新建人物卡', disabled: shortTerm.length > 24 },
        ],
      });
      sections.push({
        label: null,
        items: [
          { id: 'ctx-cut', icon: 'i-scissors', label: '剪切', shortcut: 'Ctrl+X' },
          { id: 'ctx-copy', icon: 'i-copy', label: '复制', shortcut: 'Ctrl+C' },
          { id: 'ctx-paste', icon: 'i-clipboard', label: '粘贴', shortcut: 'Ctrl+V' },
          { id: 'ctx-select-all', icon: 'i-edit', label: '全选', shortcut: 'Ctrl+A' },
        ],
      });
    } else {
      const createItems = [
        { id: 'ctx-add-para-ann', icon: 'i-message', label: '给本段添加批注', shortcut: 'Ctrl+Alt+M' },
      ];
      // 仅当本章尚未创建「作者的话」时显示；已有时自动隐藏
      if (isChapter && (doc.authorNote === null || doc.authorNote === undefined)) {
        createItems.push({ id: 'ctx-insert-author-note', icon: 'i-edit', label: '插入「作者的话」' });
      }
      createItems.push({ id: 'ctx-insert-divider', icon: 'i-separator', label: '插入场景分割线' });

      sections.push({ label: '创作操作', items: createItems });
      sections.push({
        label: null,
        items: [
          { id: 'ctx-paste', icon: 'i-clipboard', label: '粘贴', shortcut: 'Ctrl+V' },
          { id: 'ctx-select-all', icon: 'i-edit', label: '全选', shortcut: 'Ctrl+A' },
        ],
      });
    }

    menu.innerHTML = sections.map((sec, sIdx) => `
      ${sIdx > 0 ? '<div class="ctx-sep" role="separator"></div>' : ''}
      ${sec.label ? `<div class="ctx-group-label">${sec.label}</div>` : ''}
      ${sec.items.map((it) => `
        <button type="button" class="ctx-item ${it.priority ? 'ctx-priority' : ''}" id="${it.id}" role="menuitem" ${it.disabled ? 'disabled' : ''}>
          <span class="ctx-item-left">
            <svg class="icon small" aria-hidden="true"><use href="#${it.icon}"/></svg>
            <span>${escapeHtml(it.label)}</span>
          </span>
          ${it.shortcut ? `<span class="ctx-shortcut">${it.shortcut}</span>` : ''}
        </button>
      `).join('')}
    `).join('');

    positionFloatingBox(menu, e.clientX, e.clientY, 236, 300);

    // 绑定菜单动作
    const ctxCoords = { x: e.clientX, y: e.clientY };
    $('#ctx-view-ann', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      openAnnotationPopover({ mode: 'edit', ann: hitAnn, x: ctxCoords.x, y: ctxCoords.y });
    });
    $('#ctx-toggle-ann', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      hitAnn.resolved = !hitAnn.resolved;
      renderJournalActivePanel();
      syncPendingBadge();
      markSaving();
      showToast(hitAnn.resolved ? '已标记批注为已解决' : '已重新打开批注');
    });
    $('#ctx-view-fs', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      if (!state.journal.expandedFsIds.includes(hitFs.id)) state.journal.expandedFsIds.push(hitFs.id);
      openJournalAt('foreshadows');
    });
    $('#ctx-view-ent', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      jumpToEntityDetail(hitEnt.kind, hitEnt.id);
    });

    $('#ctx-add-ann', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      openAnnotationPopover({
        mode: 'create',
        kind: 'range',
        quote: selInfo.text,
        paraIndex: selInfo.paraIndex,
        x: ctxCoords.x,
        y: ctxCoords.y,
      });
    });
    $('#ctx-add-para-ann', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      const paraIdx = selInfo ? selInfo.paraIndex : 0;
      openAnnotationPopover({
        mode: 'create',
        kind: 'paragraph',
        quote: doc.paragraphs[paraIdx] || '',
        paraIndex: paraIdx,
        x: ctxCoords.x,
        y: ctxCoords.y,
      });
    });
    $('#ctx-add-fs', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      openForeshadowPopover({
        quote: selInfo.text,
        x: ctxCoords.x,
        y: ctxCoords.y,
      });
    });
    $('#ctx-add-world', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      const name = selInfo.text.replace(/\s+/g, '');
      openStudioAt('world');
      createNewWorldEntry(name);
      showToast(`已收录「${name}」至世界书`);
    });
    $('#ctx-add-char', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      const name = selInfo.text.replace(/\s+/g, '');
      openStudioAt('character', { charSub: 'profiles' });
      createNewCharacter(name);
      showToast(`已新建人物卡「${name}」`);
    });
    $('#ctx-insert-author-note', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      insertAuthorNoteForActiveChapter();
    });
    $('#ctx-insert-divider', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      const idx = selInfo ? selInfo.paraIndex : doc.paragraphs.length - 1;
      doc.paragraphs.splice(idx + 1, 0, '— * * * —');
      renderEditorContent();
      markSaving();
      showToast('已插入场景分割线');
    });

    $('#ctx-copy', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      if (selInfo?.text) {
        editorClipboard = selInfo.text;
        copyTextSafe(selInfo.text, '已复制选中文本');
      }
    });
    $('#ctx-cut', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      if (selInfo?.text) {
        editorClipboard = selInfo.text;
        const editor = $('#editorContent');
        editor.focus();
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(selInfo.range);
        document.execCommand('delete');
        syncEditorParagraphsFromDom();
        markSaving();
      }
    });
    $('#ctx-paste', menu)?.addEventListener('click', async () => {
      menu.hidden = true;
      let clip = editorClipboard;
      try {
        if (navigator.clipboard?.readText) {
          const t = await navigator.clipboard.readText();
          if (t) clip = t;
        }
      } catch {
        // 浏览器权限拒绝时回退内置剪贴板
      }
      if (clip) {
        insertTextAtLastSelection(clip);
        showToast('已纯文本粘贴');
      } else {
        showToast('剪贴板为空（浏览器预览可先在本页复制测试）');
      }
    });
    $('#ctx-select-all', menu)?.addEventListener('click', () => {
      menu.hidden = true;
      const editor = $('#editorContent');
      editor.focus();
      const r = document.createRange();
      r.selectNodeContents(editor);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    });
  }

  function insertTextAtLastSelection(text) {
    const doc = getActiveDoc();
    if (lastSavedEditorRange && $('#editorContent').contains(lastSavedEditorRange.commonAncestorContainer)) {
      const editor = $('#editorContent');
      editor.focus();
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(lastSavedEditorRange);
      document.execCommand('insertText', false, text);
      syncEditorParagraphsFromDom();
      renderEditorContent();
    } else {
      doc.paragraphs.push(text);
      renderEditorContent();
    }
    markSaving();
  }

  // ---------- 原位批注轻浮卡 ----------
  function openAnnotationPopover({ mode, kind, quote, paraIndex, ann = null, x, y }) {
    const pop = $('#annotationPopover');
    const doc = getActiveDoc();
    let draftType = ann ? ann.type : 'fix';
    let draftBody = ann ? ann.body : '';

    const renderPop = () => {
      const quotePreview = ann ? ann.quote : quote;
      pop.innerHTML = `
        <div class="pop-head">
          <span class="pop-title">${ann ? '编辑批注' : (kind === 'paragraph' ? '给本段添加批注' : '添加划词批注')}</span>
          <button type="button" class="icon-btn small" id="closeAnnPopBtn" aria-label="关闭"><svg class="icon small"><use href="#i-close"/></svg></button>
        </div>
        ${quotePreview ? `<div class="pop-quote">${escapeHtml(quotePreview.slice(0, 68))}${quotePreview.length > 68 ? '…' : ''}</div>` : ''}
        <div class="pop-pills" role="radiogroup" aria-label="批注类型">
          ${Object.entries(ANN_TYPE_META).map(([k, meta]) => `
            <button type="button" class="pop-type-pill ${draftType === k ? 'active' : ''}" data-type="${k}">${meta.label}</button>
          `).join('')}
        </div>
        <textarea class="pop-textarea" id="annPopBodyInput" placeholder="写下修稿意见、待查事项或一句脂批吐槽…">${escapeHtml(draftBody)}</textarea>
        <div class="pop-foot">
          ${ann ? `<button type="button" class="mini-btn danger" id="annPopDeleteBtn">删除</button>` : '<span></span>'}
          <div class="pop-foot-right">
            ${ann && draftType !== 'note' ? `<button type="button" class="mini-btn" id="annPopResolveBtn">${ann.resolved ? '重开' : '解决'}</button>` : ''}
            <button type="button" class="mini-btn primary" id="annPopSaveBtn">${ann ? '保存' : '添加'}</button>
          </div>
        </div>
      `;

      $('#closeAnnPopBtn', pop).addEventListener('click', () => { pop.hidden = true; });
      $$('.pop-type-pill', pop).forEach((btn) => {
        btn.addEventListener('click', () => {
          draftBody = $('#annPopBodyInput', pop).value;
          draftType = btn.dataset.type;
          renderPop();
        });
      });

      $('#annPopSaveBtn', pop).addEventListener('click', () => {
        const bodyVal = $('#annPopBodyInput', pop).value.trim();
        if (!bodyVal) { $('#annPopBodyInput', pop).focus(); return; }
        if (ann) {
          ann.type = draftType;
          ann.body = bodyVal;
        } else {
          state.annotations.unshift({
            id: uid('ann'),
            docId: doc.id,
            kind,
            paraIndex,
            type: draftType,
            quote: quotePreview,
            prefix: '',
            suffix: '',
            body: bodyVal,
            resolved: false,
            orphaned: false,
            createdAt: '刚刚',
          });
        }
        pop.hidden = true;
        renderEditorContent({ force: true });
        renderJournalActivePanel();
        syncPendingBadge();
        markSaving();
        showToast(ann ? '批注已更新' : `已添加${ANN_TYPE_META[draftType].label}批注`);
      });

      $('#annPopResolveBtn', pop)?.addEventListener('click', () => {
        ann.resolved = !ann.resolved;
        pop.hidden = true;
        renderEditorContent({ force: true });
        renderJournalActivePanel();
        syncPendingBadge();
        markSaving();
      });

      $('#annPopDeleteBtn', pop)?.addEventListener('click', () => {
        state.annotations = state.annotations.filter((a) => a.id !== ann.id);
        pop.hidden = true;
        renderEditorContent({ force: true });
        renderJournalActivePanel();
        syncPendingBadge();
        markSaving();
        showToast('批注已删除');
      });
    };

    renderPop();
    positionFloatingBox(pop, x, y, 320, 250);
    setTimeout(() => $('#annPopBodyInput', pop)?.focus(), 20);
  }

  // ---------- 原位伏笔轻浮卡（极简新建 + 挂接已有伏笔） ----------
  function openForeshadowPopover({ quote, x, y }) {
    const pop = $('#foreshadowPopover');
    const doc = getActiveDoc();
    let tabMode = 'new'; // 'new' | 'attach'
    let newStatus = 'open';
    let targetFsId = state.foreshadows[0]?.id || '';
    let attachRole = 'setup';
    let attachSearch = '';

    const renderPop = () => {
      const targetFs = state.foreshadows.find((f) => f.id === targetFsId);
      const filteredFs = state.foreshadows.filter((f) => !attachSearch || f.title.toLowerCase().includes(attachSearch.toLowerCase()));
      const askResolve = tabMode === 'attach' && attachRole === 'payoff' && targetFs && targetFs.status === 'open';

      pop.innerHTML = `
        <div class="pop-head">
          <div class="segmented">
            <button type="button" class="segmented-btn ${tabMode === 'new' ? 'active' : ''}" data-fs-mode="new">新建伏笔</button>
            <button type="button" class="segmented-btn ${tabMode === 'attach' ? 'active' : ''}" data-fs-mode="attach">挂接已有</button>
          </div>
          <button type="button" class="icon-btn small" id="closeFsPopBtn" aria-label="关闭"><svg class="icon small"><use href="#i-close"/></svg></button>
        </div>
        <div class="pop-quote">${escapeHtml(quote.slice(0, 68))}${quote.length > 68 ? '…' : ''}</div>
        ${tabMode === 'new' ? `
          <input type="text" class="pop-input" id="fsNewTitleInput" value="${escapeHtml(quote.slice(0, 26))}" placeholder="伏笔名称 / 表层线索（必填）" autocomplete="off">
          <input type="text" class="pop-input" id="fsNewArcInput" placeholder="暗线标签，如 船鸣真相（选填）" autocomplete="off">
          <input type="text" class="pop-input" id="fsNewSecretInput" placeholder="真实谜底或备注（选填）" autocomplete="off">
          <div class="pop-pills">
            <button type="button" class="pop-type-pill ${newStatus === 'open' ? 'active' : ''}" data-fs-new-status="open">未回收 ◆</button>
            <button type="button" class="pop-type-pill ${newStatus === 'setup' ? 'active' : ''}" data-fs-new-status="setup">纯铺垫 •</button>
          </div>
        ` : `
          <input type="search" class="pop-input" id="fsAttachSearchInput" value="${escapeHtml(attachSearch)}" placeholder="搜索已有伏笔…">
          <div class="pop-fs-target-list">
            ${filteredFs.map((f) => `
              <button type="button" class="pop-fs-option ${f.id === targetFsId ? 'active' : ''}" data-pick-fs="${f.id}">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(f.title)}</span>
                <span class="j-badge ${f.status}">${FS_STATUS_META[f.status].label}</span>
              </button>
            `).join('') || '<div class="empty-state" style="padding:12px;">无匹配伏笔</div>'}
          </div>
          <div class="pop-pills">
            ${Object.entries(FS_ROLE_META).map(([r, label]) => `
              <button type="button" class="pop-type-pill ${attachRole === r ? 'active' : ''}" data-fs-role="${r}">${label}</button>
            `).join('')}
          </div>
          ${askResolve ? `
            <label class="pop-checkbox-row">
              <input type="checkbox" id="fsAutoResolveCheck" checked>
              <span>顺便将此伏笔标为「已回收 ◇」</span>
            </label>
          ` : ''}
        `}
        <div class="pop-foot">
          <span></span>
          <div class="pop-foot-right">
            <button type="button" class="mini-btn" id="cancelFsPopBtn">取消</button>
            <button type="button" class="mini-btn primary" id="saveFsPopBtn">确认埋设</button>
          </div>
        </div>
      `;

      $('#closeFsPopBtn', pop).addEventListener('click', () => { pop.hidden = true; });
      $('#cancelFsPopBtn', pop).addEventListener('click', () => { pop.hidden = true; });

      $$('[data-fs-mode]', pop).forEach((b) => {
        b.addEventListener('click', () => { tabMode = b.dataset.fsMode; renderPop(); });
      });
      $$('[data-fs-new-status]', pop).forEach((b) => {
        b.addEventListener('click', () => { newStatus = b.dataset.fsNewStatus; renderPop(); });
      });
      $$('[data-pick-fs]', pop).forEach((b) => {
        b.addEventListener('click', () => { targetFsId = b.dataset.pickFs; renderPop(); });
      });
      $$('[data-fs-role]', pop).forEach((b) => {
        b.addEventListener('click', () => { attachRole = b.dataset.fsRole; renderPop(); });
      });
      $('#fsAttachSearchInput', pop)?.addEventListener('input', (e) => {
        attachSearch = e.target.value;
        renderPop();
        const inp = $('#fsAttachSearchInput', pop);
        if (inp) { inp.focus(); inp.setSelectionRange(attachSearch.length, attachSearch.length); }
      });

      $('#saveFsPopBtn', pop).addEventListener('click', () => {
        if (tabMode === 'new') {
          const title = $('#fsNewTitleInput', pop).value.trim();
          if (!title) { $('#fsNewTitleInput', pop).focus(); return; }
          const created = {
            id: uid('fs'),
            title,
            arcTag: $('#fsNewArcInput', pop).value.trim().replace(/^#/, ''),
            secret: $('#fsNewSecretInput', pop).value.trim(),
            status: newStatus,
            anchors: [{ id: uid('fa'), docId: doc.id, role: newStatus === 'setup' ? 'setup' : 'plant', quote, orphaned: false }],
          };
          state.foreshadows.unshift(created);
          state.journal.expandedFsIds.push(created.id);
          showToast(`已埋下伏笔「${title}」`);
        } else {
          if (!targetFs) return;
          targetFs.anchors.push({ id: uid('fa'), docId: doc.id, role: attachRole, quote, orphaned: false });
          if (askResolve && $('#fsAutoResolveCheck', pop)?.checked) {
            targetFs.status = 'resolved';
          }
          if (!state.journal.expandedFsIds.includes(targetFs.id)) {
            state.journal.expandedFsIds.push(targetFs.id);
          }
          showToast(`已挂接至「${targetFs.title}」`);
        }
        pop.hidden = true;
        renderEditorContent({ force: true });
        renderJournalActivePanel();
        markSaving();
      });
    };

    renderPop();
    positionFloatingBox(pop, x, y, 326, 310);
  }

  // ---------- 跨章跳转并高亮闪烁 ----------
  function jumpToDocAndQuote(docId, quote, paraIndex = null) {
    const kind = state.drafts.some((d) => d.id === docId) ? 'draft' : 'chapter';
    if (state.activeDoc.kind !== kind || state.activeDoc.id !== docId) {
      state.activeDoc = { kind, id: docId };
      renderSidebarTrees();
      renderEditorHeaderAndBody();
    }

    setTimeout(() => {
      const editor = $('#editorContent');
      let targetEl = null;
      if (quote) {
        const ps = $$('p', editor);
        targetEl = ps.find((p) => p.textContent.includes(quote));
      }
      if (!targetEl && paraIndex !== null) {
        targetEl = $(`p[data-para-idx="${paraIndex}"]`, editor);
      }
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetEl.classList.remove('jump-flash');
        void targetEl.offsetWidth;
        targetEl.classList.add('jump-flash');
      }
    }, 30);
  }

  // ---------- 右侧「手账」四页签渲染 ----------
  function renderJournalActivePanel() {
    const tab = state.journal.activeTab;
    if (tab === 'annotations') renderJournalAnnotations();
    else if (tab === 'foreshadows') renderJournalForeshadows();
    else if (tab === 'notes') renderJournalNotes();
    else if (tab === 'check') renderJournalCheck();
  }

  function renderJournalAnnotations() {
    const panel = $('#journalPanel-annotations');
    const doc = getActiveDoc();
    const scope = state.journal.annScope;
    const typeFilter = state.journal.annTypeFilter;
    const todoCount = state.annotations.filter((a) => !a.resolved && a.type !== 'note').length;

    const list = state.annotations.filter((a) => {
      if (scope === 'chapter') {
        if (a.docId !== doc.id) return false;
      } else {
        // 全书待办：仅未解决的 待修 / 待查（严格排除 脂批）
        if (a.resolved || a.type === 'note') return false;
      }
      if (typeFilter !== 'all' && a.type !== typeFilter) return false;
      return true;
    });

    panel.innerHTML = `
      <div class="journal-toolbar">
        <div class="segmented" role="tablist" aria-label="批注范围">
          <button type="button" class="segmented-btn ${scope === 'chapter' ? 'active' : ''}" data-ann-scope="chapter">本章</button>
          <button type="button" class="segmented-btn ${scope === 'todo' ? 'active' : ''}" data-ann-scope="todo">全书待办 (${todoCount})</button>
        </div>
      </div>

      <div class="journal-filter-row">
        <button type="button" class="filter-pill ${typeFilter === 'all' ? 'active' : ''}" data-ann-filter="all">全部</button>
        <button type="button" class="filter-pill ${typeFilter === 'fix' ? 'active' : ''}" data-ann-filter="fix">待修</button>
        <button type="button" class="filter-pill ${typeFilter === 'check' ? 'active' : ''}" data-ann-filter="check">待查</button>
        ${scope === 'chapter' ? `<button type="button" class="filter-pill ${typeFilter === 'note' ? 'active' : ''}" data-ann-filter="note">脂批</button>` : ''}
      </div>

      <div class="journal-list">
        ${list.map((ann) => `
          <article class="j-card ${ann.resolved ? 'resolved' : ''}" data-ann-card="${ann.id}">
            <div class="j-card-top">
              <div class="j-card-meta">
                <span class="j-badge ${ann.type}">${ANN_TYPE_META[ann.type].label}</span>
                ${ann.orphaned ? '<span class="j-badge orphan">原文已变更（游离）</span>' : ''}
                ${scope === 'todo' ? `<span class="j-source-link">${escapeHtml(getChapterDisplayName(ann.docId))}</span>` : `<span class="j-source-link">${ann.kind === 'paragraph' ? '整段' : ann.createdAt}</span>`}
              </div>
              <div class="j-card-actions">
                ${ann.type !== 'note' ? `
                  <button type="button" class="icon-btn small" data-ann-resolve="${ann.id}" title="${ann.resolved ? '重新打开' : '标记已解决'}">
                    <svg class="icon small"><use href="#i-check"/></svg>
                  </button>
                ` : ''}
                <button type="button" class="icon-btn small danger" data-ann-del="${ann.id}" title="删除批注">
                  <svg class="icon small"><use href="#i-trash"/></svg>
                </button>
              </div>
            </div>
            <button type="button" class="j-quote-btn" data-ann-jump="${ann.id}">
              ${escapeHtml(ann.quote.slice(0, 44))}${ann.quote.length > 44 ? '…' : ''}
            </button>
            <div class="j-body">${escapeHtml(ann.body)}</div>
          </article>
        `).join('') || `<div class="empty-state">${scope === 'todo' ? '全书暂无未处理的待修或待查批注' : '本章暂无批注，可在正文右键添加'}</div>`}
      </div>
    `;

    $$('[data-ann-scope]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        state.journal.annScope = b.dataset.annScope;
        if (state.journal.annScope === 'todo' && state.journal.annTypeFilter === 'note') {
          state.journal.annTypeFilter = 'all';
        }
        renderJournalAnnotations();
        markSaving();
      });
    });
    $$('[data-ann-filter]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        state.journal.annTypeFilter = b.dataset.annFilter;
        renderJournalAnnotations();
      });
    });
    $$('[data-ann-jump]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        const ann = state.annotations.find((a) => a.id === b.dataset.annJump);
        if (!ann) return;
        if (ann.orphaned) {
          showToast('该批注原文已变更，可在正文重新选中文本进行锚定');
          return;
        }
        jumpToDocAndQuote(ann.docId, ann.quote, ann.paraIndex ?? null);
      });
    });
    $$('[data-ann-resolve]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        const ann = state.annotations.find((a) => a.id === b.dataset.annResolve);
        if (!ann) return;
        ann.resolved = !ann.resolved;
        renderEditorContent();
        renderJournalAnnotations();
        syncPendingBadge();
        markSaving();
      });
    });
    $$('[data-ann-del]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        state.annotations = state.annotations.filter((a) => a.id !== b.dataset.annDel);
        renderEditorContent();
        renderJournalAnnotations();
        syncPendingBadge();
        markSaving();
      });
    });
  }

  // ---------- 伏笔同线串联计算与渲染 ----------
  function sortAnchorsByBookOrder(anchors) {
    const orderMap = getChapterOrderMap();
    return [...anchors].sort((a, b) => {
      const oa = orderMap.get(a.docId)?.index ?? 999;
      const ob = orderMap.get(b.docId)?.index ?? 999;
      return oa - ob;
    });
  }

  function computeForeshadowPendingSpan(fs) {
    if (fs.status !== 'open' || !fs.anchors.length) return null;
    const orderMap = getChapterOrderMap();
    const sorted = sortAnchorsByBookOrder(fs.anchors);
    const last = sorted[sorted.length - 1];
    const lastIdx = orderMap.get(last.docId)?.index;
    if (lastIdx === undefined) return null;
    return Math.max(0, state.chapters.length - 1 - lastIdx);
  }

  function renderForeshadowCardHtml(fs) {
    const meta = FS_STATUS_META[fs.status];
    const expanded = state.journal.expandedFsIds.includes(fs.id);
    const sortedAnchors = sortAnchorsByBookOrder(fs.anchors);
    const orderMap = getChapterOrderMap();
    const spanChapters = computeForeshadowPendingSpan(fs);

    return `
      <article class="j-card ${fs.status === 'resolved' ? 'resolved' : ''}" data-fs-card="${fs.id}">
        <div class="fs-title-row" data-fs-toggle="${fs.id}">
          <svg class="icon small" style="color:var(--muted);" aria-hidden="true">
            <use href="#${expanded ? 'i-chevron-down' : 'i-chevron-right'}"/>
          </svg>
          <span class="fs-title-text">${meta.sigil} ${escapeHtml(fs.title)}</span>
          <span class="j-badge ${fs.status}">${meta.label}</span>
        </div>

        <div class="j-card-top">
          <div class="j-card-meta">
            ${fs.arcTag ? `<span class="fs-arc-tag">#${escapeHtml(fs.arcTag)}</span>` : ''}
            <span class="j-source-link">${sortedAnchors.length} 处足迹</span>
            ${spanChapters !== null && spanChapters > 0 ? `<span class="fs-gap-pill">已跨 ${spanChapters} 章未回收</span>` : ''}
          </div>
          <div class="j-card-actions">
            <button type="button" class="mini-btn" style="height:22px;padding:0 6px;font-size:11px;" data-fs-cycle="${fs.id}" title="切换伏笔状态">
              切状态
            </button>
            <button type="button" class="icon-btn small danger" data-fs-del="${fs.id}" title="删除伏笔">
              <svg class="icon small"><use href="#i-trash"/></svg>
            </button>
          </div>
        </div>

        ${fs.secret ? `<div class="fs-secret">${escapeHtml(fs.secret)}</div>` : ''}

        ${expanded ? `
          <div class="fs-chain">
            ${sortedAnchors.map((anc, i) => {
              const curIdx = orderMap.get(anc.docId)?.index;
              const prevIdx = i > 0 ? orderMap.get(sortedAnchors[i - 1].docId)?.index : null;
              const gap = prevIdx !== null && curIdx !== undefined ? Math.max(0, curIdx - prevIdx) : null;
              return `
                ${gap !== null ? `<div class="fs-chain-gap">↓ 相隔 ${gap} 章</div>` : ''}
                <button type="button" class="fs-chain-node" data-fs-jump-doc="${anc.docId}" data-fs-jump-quote="${escapeHtml(anc.quote)}">
                  <span class="fs-role-pill role-${anc.role}">${FS_ROLE_META[anc.role] || '铺垫'}</span>
                  <div style="min-width:0;flex:1;">
                    <div style="font-size:11.5px;font-weight:500;color:var(--ink);">
                      ${escapeHtml(getChapterDisplayName(anc.docId))}
                      ${anc.orphaned ? '<span class="j-badge orphan">游离</span>' : ''}
                    </div>
                    <div style="font-size:11.5px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                      ${escapeHtml(anc.quote)}
                    </div>
                  </div>
                </button>
              `;
            }).join('') || '<div class="empty-state" style="padding:10px;">宏观伏笔备忘，尚未挂接正文位置</div>'}
          </div>
        ` : ''}
      </article>
    `;
  }

  function renderJournalForeshadows() {
    const panel = $('#journalPanel-foreshadows');
    const q = state.journal.fsSearch.trim().toLowerCase();
    const statusFilter = state.journal.fsStatusFilter;
    const groupByArc = state.journal.fsGroupByArc;

    const filtered = state.foreshadows.filter((f) => {
      if (statusFilter !== 'all' && f.status !== statusFilter) return false;
      if (!q) return true;
      return `${f.title} ${f.secret} ${f.arcTag}`.toLowerCase().includes(q);
    });

    let listHtml = '';
    if (!filtered.length) {
      listHtml = '<div class="empty-state">暂无匹配伏笔</div>';
    } else if (groupByArc) {
      const groups = new Map();
      for (const f of filtered) {
        const key = f.arcTag || '未归类暗线';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(f);
      }
      for (const [arcName, items] of groups.entries()) {
        listHtml += `
          <div class="fs-arc-group-head">
            <span>#${escapeHtml(arcName)}</span>
            <span>${items.length}</span>
          </div>
          ${items.map(renderForeshadowCardHtml).join('')}
        `;
      }
    } else {
      listHtml = filtered.map(renderForeshadowCardHtml).join('');
    }

    panel.innerHTML = `
      <div class="journal-toolbar">
        <div class="search-box" style="flex:1;">
          <svg class="icon small" aria-hidden="true"><use href="#i-search"/></svg>
          <input type="search" id="fsSearchInput" value="${escapeHtml(state.journal.fsSearch)}" placeholder="搜索伏笔或暗线…">
        </div>
        <button type="button" class="mini-btn primary" id="newMacroFsBtn">
          <svg class="icon small"><use href="#i-plus"/></svg>
          <span>新建</span>
        </button>
      </div>

      <div class="inline-create-row" id="newMacroFsRow" hidden>
        <input type="text" id="newMacroFsInput" placeholder="输入伏笔线索，回车保存…">
        <button type="button" class="mini-btn primary" id="confirmMacroFsBtn">添加</button>
      </div>

      <div class="journal-toolbar">
        <div class="journal-filter-row">
          <button type="button" class="filter-pill ${statusFilter === 'all' ? 'active' : ''}" data-fs-filter="all">全部</button>
          <button type="button" class="filter-pill ${statusFilter === 'open' ? 'active' : ''}" data-fs-filter="open">未回收</button>
          <button type="button" class="filter-pill ${statusFilter === 'setup' ? 'active' : ''}" data-fs-filter="setup">纯铺垫</button>
          <button type="button" class="filter-pill ${statusFilter === 'resolved' ? 'active' : ''}" data-fs-filter="resolved">已回收</button>
        </div>
        <button type="button" class="quiet-toggle ${groupByArc ? 'active' : ''}" id="fsGroupArcToggle" style="height:24px;padding:0 8px;">按暗线</button>
      </div>

      <div class="journal-list">${listHtml}</div>
    `;

    $('#fsSearchInput', panel).addEventListener('input', (e) => {
      state.journal.fsSearch = e.target.value;
      renderJournalForeshadows();
      const inp = $('#fsSearchInput', panel);
      if (inp) { inp.focus(); inp.setSelectionRange(state.journal.fsSearch.length, state.journal.fsSearch.length); }
    });

    $('#newMacroFsBtn', panel).addEventListener('click', () => {
      $('#newMacroFsRow', panel).hidden = false;
      $('#newMacroFsInput', panel).focus();
    });
    const commitMacroFs = () => {
      const title = $('#newMacroFsInput', panel).value.trim();
      if (!title) return;
      state.foreshadows.unshift({
        id: uid('fs'),
        title,
        secret: '',
        arcTag: '',
        status: 'open',
        anchors: [],
      });
      renderJournalForeshadows();
      markSaving();
    };
    $('#confirmMacroFsBtn', panel).addEventListener('click', commitMacroFs);
    $('#newMacroFsInput', panel).addEventListener('keydown', (e) => {
      if (e.key === 'Enter') commitMacroFs();
      if (e.key === 'Escape') $('#newMacroFsRow', panel).hidden = true;
    });

    $$('[data-fs-filter]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        state.journal.fsStatusFilter = b.dataset.fsFilter;
        renderJournalForeshadows();
      });
    });
    $('#fsGroupArcToggle', panel).addEventListener('click', () => {
      state.journal.fsGroupByArc = !state.journal.fsGroupByArc;
      renderJournalForeshadows();
      markSaving();
    });

    $$('[data-fs-toggle]', panel).forEach((row) => {
      row.addEventListener('click', () => {
        const id = row.dataset.fsToggle;
        const idx = state.journal.expandedFsIds.indexOf(id);
        if (idx === -1) state.journal.expandedFsIds.push(id);
        else state.journal.expandedFsIds.splice(idx, 1);
        renderJournalForeshadows();
      });
    });

    $$('[data-fs-cycle]', panel).forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const fs = state.foreshadows.find((f) => f.id === b.dataset.fsCycle);
        if (!fs) return;
        const order = ['open', 'resolved', 'setup'];
        fs.status = order[(order.indexOf(fs.status) + 1) % order.length];
        renderEditorContent();
        renderJournalForeshadows();
        markSaving();
      });
    });

    $$('[data-fs-del]', panel).forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const fs = state.foreshadows.find((f) => f.id === b.dataset.fsDel);
        openConfirmModal({
          title: '删除伏笔',
          message: `确定直接删除伏笔「<strong>${escapeHtml(fs?.title || '')}</strong>」及其正文锚点标记？`,
          onConfirm: () => {
            state.foreshadows = state.foreshadows.filter((f) => f.id !== b.dataset.fsDel);
            renderEditorContent();
            renderJournalForeshadows();
            markSaving();
          },
        });
      });
    });

    $$('[data-fs-jump-doc]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        jumpToDocAndQuote(b.dataset.fsJumpDoc, b.dataset.fsJumpQuote);
      });
    });
  }

  // ---------- 灵感页签 ----------
  function renderJournalNotes() {
    const panel = $('#journalPanel-notes');
    const allTags = Array.from(new Set(state.notes.flatMap((n) => n.tags))).filter(Boolean);
    if (state.journal.noteTagFilter !== 'all' && !allTags.includes(state.journal.noteTagFilter)) {
      state.journal.noteTagFilter = 'all';
    }

    const matchTag = (n) => state.journal.noteTagFilter === 'all' || n.tags.includes(state.journal.noteTagFilter);
    const activeNotes = state.notes
      .filter((n) => !n.used && matchTag(n))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned));
    const usedNotes = state.notes.filter((n) => n.used && matchTag(n));

    const renderNoteItem = (n) => `
      <article class="note-item ${n.pinned ? 'pinned' : ''} ${n.used ? 'used' : ''}" data-note-id="${n.id}">
        <div class="note-item-main">
          <button type="button" class="note-check ${n.used ? 'checked' : ''}" data-note-toggle="${n.id}" aria-label="标记已使用">
            ${n.used ? '<svg class="icon small" style="width:11px;height:11px;"><use href="#i-check"/></svg>' : ''}
          </button>
          <div class="note-text">${escapeHtml(n.text)}</div>
        </div>
        <div class="note-foot">
          <div class="note-tags">
            ${n.tags.map((t) => `<span class="note-tag">#${escapeHtml(t)}</span>`).join('')}
          </div>
          <div class="note-actions">
            <button type="button" class="icon-btn small ${n.pinned ? 'active' : ''}" data-note-pin="${n.id}" title="${n.pinned ? '取消置顶' : '置顶'}">
              <svg class="icon small"><use href="#i-pin"/></svg>
            </button>
            <button type="button" class="icon-btn small danger" data-note-del="${n.id}" title="删除">
              <svg class="icon small"><use href="#i-trash"/></svg>
            </button>
          </div>
        </div>
      </article>
    `;

    panel.innerHTML = `
      <div class="note-compose-box">
        <input type="text" id="noteComposeInput" placeholder="记一句灵感或台词（可附 #标签），回车速记…">
      </div>

      <div class="journal-filter-row">
        <button type="button" class="filter-pill ${state.journal.noteTagFilter === 'all' ? 'active' : ''}" data-note-tag="all">全部</button>
        ${allTags.map((t) => `
          <button type="button" class="filter-pill ${state.journal.noteTagFilter === t ? 'active' : ''}" data-note-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>
        `).join('')}
      </div>

      <div class="journal-list">
        ${activeNotes.map(renderNoteItem).join('') || '<div class="empty-state">暂无待用灵感，顶部输入敲回车即可记录</div>'}
      </div>

      ${usedNotes.length ? `
        <div style="margin-top:4px;border-top:1px solid var(--line);padding-top:6px;">
          <button type="button" class="note-used-toggle" id="toggleUsedNotesBtn">
            <span>已使用 (${usedNotes.length})</span>
            <svg class="icon small"><use href="#${state.journal.noteUsedExpanded ? 'i-chevron-down' : 'i-chevron-right'}"/></svg>
          </button>
          ${state.journal.noteUsedExpanded ? `<div class="journal-list">${usedNotes.map(renderNoteItem).join('')}</div>` : ''}
        </div>
      ` : ''}
    `;

    $('#noteComposeInput', panel).addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const raw = e.target.value.trim();
      if (!raw) return;
      const tags = [];
      const cleanText = raw.replace(/#([^\s#]+)/g, (_, tag) => {
        if (tag && !tags.includes(tag)) tags.push(tag);
        return '';
      }).trim();
      state.notes.unshift({
        id: uid('note'),
        text: cleanText || raw,
        tags,
        pinned: false,
        used: false,
        createdAt: '刚刚',
      });
      renderJournalNotes();
      markSaving();
    });

    $$('[data-note-tag]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        state.journal.noteTagFilter = b.dataset.noteTag;
        renderJournalNotes();
      });
    });

    $$('[data-note-toggle]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        const n = state.notes.find((x) => x.id === b.dataset.noteToggle);
        if (!n) return;
        n.used = !n.used;
        renderJournalNotes();
        markSaving();
      });
    });

    $$('[data-note-pin]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        const n = state.notes.find((x) => x.id === b.dataset.notePin);
        if (!n) return;
        n.pinned = !n.pinned;
        renderJournalNotes();
        markSaving();
      });
    });

    $$('[data-note-del]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        state.notes = state.notes.filter((x) => x.id !== b.dataset.noteDel);
        renderJournalNotes();
        markSaving();
      });
    });

    $('#toggleUsedNotesBtn', panel)?.addEventListener('click', () => {
      state.journal.noteUsedExpanded = !state.journal.noteUsedExpanded;
      renderJournalNotes();
    });
  }

  // ---------- 纯本地写作体检算法与渲染 ----------
  function buildDomainIgnoreSet() {
    const set = new Set(state.checkPrefs.ignoredWords || []);
    for (const w of state.world.entries) {
      [w.name, ...w.aliases].forEach((t) => t && set.add(t.trim()));
    }
    for (const c of state.characters.items) {
      [c.name, ...c.aliases].forEach((t) => t && set.add(t.trim()));
    }
    return set;
  }

  function extractFrequentPhrases(paragraphs, topN = 8) {
    const ignoreSet = buildDomainIgnoreSet();
    const edgeAux = new Set(['的', '地', '得', '了', '着', '过', '在', '和', '与', '是', '有', '被', '把', '将', '从', '向', '往', '让', '给', '对', '于', '并', '而', '也', '却', '就', '都', '才', '又', '些']);
    const counts = new Map();
    const text = paragraphs.join('\n');
    const cjkSegments = text.match(/[\u4e00-\u9fa5]{2,}/g) || [];

    for (const seg of cjkSegments) {
      for (let len = 2; len <= 4; len++) {
        for (let i = 0; i <= seg.length - len; i++) {
          const gram = seg.slice(i, i + len);
          counts.set(gram, (counts.get(gram) || 0) + 1);
        }
      }
    }

    const domainTerms = Array.from(ignoreSet).filter((t) => t.length >= 2);
    // 过滤虚词、边缘助词碎词、设定专名及包含专名碎片的词组
    let candidates = Array.from(counts.entries()).filter(([word, count]) => {
      if (count < 2) return false;
      if (STOP_WORDS.has(word) || ignoreSet.has(word)) return false;
      if (edgeAux.has(word[0]) || edgeAux.has(word[word.length - 1])) return false;
      if (domainTerms.some((term) => word.includes(term) || term.includes(word))) return false;
      return true;
    });

    // 若较短子串完全被更长高频词包裹且频次几乎相同，则合并去除残片
    candidates = candidates.filter(([word, count]) => {
      for (const [longer, lCount] of candidates) {
        if (longer.length > word.length && longer.includes(word) && lCount >= count * 0.75) {
          return false;
        }
      }
      return true;
    });

    candidates.sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
    return candidates.slice(0, topN).map(([word, count]) => ({ word, count }));
  }

  function computeRhythmMetrics(paragraphs) {
    const valid = paragraphs.filter((p) => p.trim() && p.trim() !== '— * * * —' && p.trim() !== '***');
    let totalChars = 0;
    let dlgChars = 0;
    let maxParaLen = 0;
    const longParas = [];

    valid.forEach((p, idx) => {
      const len = p.replace(/\s/g, '').length;
      totalChars += len;
      if (len > maxParaLen) maxParaLen = len;
      if (len >= 100) {
        longParas.push({ paraIndex: idx, len, preview: p.slice(0, 28) });
      }
      const matches = p.match(/“[^”\n]+”|「[^」\n]+」/g) || [];
      matches.forEach((m) => { dlgChars += m.replace(/\s/g, '').length; });
    });

    const dlgPct = totalChars ? Math.round((dlgChars / totalChars) * 100) : 0;
    const avgLen = valid.length ? Math.round(totalChars / valid.length) : 0;
    return { totalChars, dlgPct, avgLen, maxParaLen, longParas };
  }

  function renderCheckHighlightBar() {
    const bar = $('#checkHighlightBar');
    const word = state.journal.activeCheckWord;
    if (!word || state.focusMode) {
      bar.hidden = true;
      return;
    }
    const hits = $$('.check-hit', $('#editorContent'));
    const idx = hits.length ? Math.min(state.journal.activeCheckHitIdx, hits.length - 1) : 0;
    hits.forEach((el, i) => el.classList.toggle('current', i === idx));

    bar.hidden = false;
    bar.innerHTML = `
      <span>高频词定位：<strong>「${escapeHtml(word)}」</strong>（本章共 ${hits.length} 处）</span>
      <div style="display:flex;align-items:center;gap:6px;">
        <button type="button" class="mini-btn" id="checkPrevHitBtn" ${hits.length ? '' : 'disabled'}>上一处</button>
        <button type="button" class="mini-btn" id="checkNextHitBtn" ${hits.length ? '' : 'disabled'}>下一处</button>
        <button type="button" class="mini-btn" id="checkClearHitBtn">清除</button>
      </div>
    `;

    const focusHit = (nextIdx) => {
      if (!hits.length) return;
      state.journal.activeCheckHitIdx = (nextIdx + hits.length) % hits.length;
      renderCheckHighlightBar();
      hits[state.journal.activeCheckHitIdx]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };

    $('#checkPrevHitBtn', bar).addEventListener('click', () => focusHit(idx - 1));
    $('#checkNextHitBtn', bar).addEventListener('click', () => focusHit(idx + 1));
    $('#checkClearHitBtn', bar).addEventListener('click', () => {
      state.journal.activeCheckWord = null;
      renderEditorContent({ force: true });
      renderCheckHighlightBar();
      if (state.journal.activeTab === 'check') renderJournalCheck();
    });
  }

  function renderJournalCheck() {
    const panel = $('#journalPanel-check');
    const doc = getActiveDoc();
    const scope = state.journal.checkScope;
    const targetParas = scope === 'chapter'
      ? doc.paragraphs
      : state.chapters.flatMap((c) => c.paragraphs);

    const metrics = computeRhythmMetrics(targetParas);
    const chapterStats = state.chapters.map((c) => ({
      id: c.id,
      code: c.code,
      words: c.paragraphs.join('').replace(/\s/g, '').length,
    }));
    const maxWords = Math.max(1, ...chapterStats.map((s) => s.words));
    const phrases = extractFrequentPhrases(targetParas, 8);
    const ignored = state.checkPrefs.ignoredWords || [];

    panel.innerHTML = `
      <div class="journal-toolbar">
        <div class="segmented" role="tablist" aria-label="体检范围">
          <button type="button" class="segmented-btn ${scope === 'chapter' ? 'active' : ''}" data-check-scope="chapter">本章</button>
          <button type="button" class="segmented-btn ${scope === 'book' ? 'active' : ''}" data-check-scope="book">全书 5 章</button>
        </div>
      </div>

      <div class="check-metrics-grid">
        <div class="check-metric-card">
          <span class="check-metric-val">${metrics.dlgPct}%</span>
          <span class="check-metric-label">对话占比</span>
        </div>
        <div class="check-metric-card">
          <span class="check-metric-val">${metrics.avgLen}字</span>
          <span class="check-metric-label">平均段长</span>
        </div>
        <div class="check-metric-card">
          <span class="check-metric-val">${metrics.maxParaLen}字</span>
          <span class="check-metric-label">最长段落</span>
        </div>
      </div>

      <div class="check-section">
        <div class="check-section-head"><span>近期章节字数波动</span></div>
        <div class="check-bars">
          ${chapterStats.map((s) => {
            const pct = Math.max(14, Math.round((s.words / maxWords) * 100));
            const active = state.activeDoc.kind === 'chapter' && state.activeDoc.id === s.id;
            return `
              <div class="check-bar-col ${active ? 'active' : ''}" data-bar-ch="${s.id}" title="${s.code}：${s.words} 字">
                <div class="check-bar-fill" style="height:${pct}%;"></div>
                <span class="check-bar-label">${s.code}</span>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      ${scope === 'chapter' && metrics.longParas.length ? `
        <div class="check-section">
          <div class="check-section-head"><span>超长段落定位（≥100字）</span></div>
          ${metrics.longParas.map((lp) => `
            <button type="button" class="long-para-item" data-jump-para="${lp.paraIndex}">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(lp.preview)}…</span>
              <span class="check-word-count">${lp.len}字</span>
            </button>
          `).join('')}
        </div>
      ` : ''}

      <div class="check-section">
        <div class="check-section-head">
          <span>个人高频用词（已排除专名）</span>
        </div>
        ${phrases.map((p) => {
          const isActive = state.journal.activeCheckWord === p.word;
          return `
            <div class="check-word-row ${isActive ? 'active' : ''}">
              <button type="button" class="check-word-btn" data-pick-check-word="${escapeHtml(p.word)}">
                <span>${escapeHtml(p.word)}</span>
                <span class="check-word-count">${p.count} 次</span>
              </button>
              <button type="button" class="mini-btn" style="height:22px;padding:0 6px;font-size:11px;" data-ignore-word="${escapeHtml(p.word)}">忽略</button>
            </div>
          `;
        }).join('') || '<div class="empty-state" style="padding:12px;">暂无明显高频重复词</div>'}

        ${ignored.length ? `
          <div style="display:flex;flex-wrap:wrap;gap:5px;padding-top:6px;border-top:1px dashed var(--line);">
            <span style="font-size:11px;color:var(--muted);line-height:22px;">已忽略：</span>
            ${ignored.map((w) => `
              <button type="button" class="chip neutral" style="height:22px;font-size:11px;" data-restore-word="${escapeHtml(w)}" title="点击恢复统计">
                <span>${escapeHtml(w)}</span>
                <svg class="icon small" style="width:11px;height:11px;"><use href="#i-close"/></svg>
              </button>
            `).join('')}
          </div>
        ` : ''}
      </div>
    `;

    $$('[data-check-scope]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        state.journal.checkScope = b.dataset.checkScope;
        renderJournalCheck();
      });
    });

    $$('[data-bar-ch]', panel).forEach((col) => {
      col.addEventListener('click', () => {
        switchActiveDoc('chapter', col.dataset.barCh);
      });
    });

    $$('[data-jump-para]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        jumpToDocAndQuote(doc.id, null, Number(b.dataset.jumpPara));
      });
    });

    $$('[data-pick-check-word]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        const w = b.dataset.pickCheckWord;
        state.journal.activeCheckWord = state.journal.activeCheckWord === w ? null : w;
        state.journal.activeCheckHitIdx = 0;
        renderEditorContent({ force: true });
        renderCheckHighlightBar();
        renderJournalCheck();
        const firstHit = $('.check-hit', $('#editorContent'));
        if (firstHit) firstHit.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });

    $$('[data-ignore-word]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        const w = b.dataset.ignoreWord;
        if (!state.checkPrefs.ignoredWords.includes(w)) {
          state.checkPrefs.ignoredWords.push(w);
        }
        if (state.journal.activeCheckWord === w) {
          state.journal.activeCheckWord = null;
          renderEditorContent({ force: true });
          renderCheckHighlightBar();
        }
        renderJournalCheck();
        markSaving();
      });
    });

    $$('[data-restore-word]', panel).forEach((b) => {
      b.addEventListener('click', () => {
        const w = b.dataset.restoreWord;
        state.checkPrefs.ignoredWords = state.checkPrefs.ignoredWords.filter((x) => x !== w);
        renderJournalCheck();
        markSaving();
      });
    });
  }

  // ---------- 复制本章 & 导出弹窗（防社死轻提醒 + 作话隔离） ----------
  function copyTextSafe(text, toastMsg) {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    editorClipboard = text;
    showToast(toastMsg);
  }

  function getChapterPendingBlockingAnns(docId) {
    // 严格规则：仅未解决的 待修 / 待查 触发提醒，绝不包含 脂批
    return state.annotations.filter((a) => a.docId === docId && !a.resolved && a.type !== 'note');
  }

  function handleCopyChapter() {
    if (state.activeDoc.kind !== 'chapter') return;
    const ch = getActiveDoc();
    const pureText = `${ch.title}\n\n${ch.paragraphs.join('\n\n')}`;
    copyTextSafe(pureText, '已复制本章纯净正文');

    const pending = getChapterPendingBlockingAnns(ch.id);
    if (pending.length) {
      showToast(`提醒：本章尚有 ${pending.length} 条未处理批注（不含脂批）`, {
        label: '查看',
        onClick: () => {
          state.journal.annScope = 'chapter';
          openJournalAt('annotations');
        },
      });
    }
  }

  function openExportChapterModal() {
    if (state.activeDoc.kind !== 'chapter') return;
    const ch = getActiveDoc();
    const pending = getChapterPendingBlockingAnns(ch.id);
    const hasAuthorNote = ch.authorNote !== null && ch.authorNote !== undefined && ch.authorNote.trim().length > 0;
    let includeAuthorNote = false;

    const backdrop = $('#exportModalBackdrop');
    const body = $('#exportModalBody');
    const foot = $('#exportModalFoot');

    const renderExportModal = () => {
      const content = `${ch.title}\n\n${ch.paragraphs.join('\n\n')}${includeAuthorNote && hasAuthorNote ? `\n\n---\n作者的话：\n${ch.authorNote}` : ''}`;

      body.innerHTML = `
        ${pending.length ? `
          <div class="soft-warn-bar">
            <span>本章还有 <strong>${pending.length}</strong> 条未解决的「待修 / 待查」批注（不含脂批）</span>
            <button type="button" class="mini-btn" id="exportGotoAnnsBtn">先去处理</button>
          </div>
        ` : ''}
        ${hasAuthorNote ? `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <label class="pop-checkbox-row">
              <input type="checkbox" id="exportIncludeNoteCheck" ${includeAuthorNote ? 'checked' : ''}>
              <span>导出文本末尾附带「作者的话」</span>
            </label>
            <button type="button" class="mini-btn" id="exportCopyNoteOnlyBtn">单独复制作者的话</button>
          </div>
        ` : ''}
        <div class="export-preview-box">${escapeHtml(content)}</div>
      `;

      foot.innerHTML = `
        <button type="button" class="btn" id="exportCloseFootBtn">取消</button>
        <button type="button" class="btn primary" id="exportDownloadBtn">导出 .txt 文件</button>
      `;

      $('#exportGotoAnnsBtn', body)?.addEventListener('click', () => {
        backdrop.hidden = true;
        state.journal.annScope = 'chapter';
        openJournalAt('annotations');
      });
      $('#exportIncludeNoteCheck', body)?.addEventListener('change', (e) => {
        includeAuthorNote = e.target.checked;
        renderExportModal();
      });
      $('#exportCopyNoteOnlyBtn', body)?.addEventListener('click', () => {
        copyTextSafe(ch.authorNote, '已单独复制作者的话');
      });
      $('#exportCloseFootBtn', foot).addEventListener('click', () => { backdrop.hidden = true; });
      $('#exportDownloadBtn', foot).addEventListener('click', () => {
        const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${ch.code} ${ch.title}.txt`;
        a.click();
        URL.revokeObjectURL(a.href);
        backdrop.hidden = true;
        showToast(`已导出「${ch.code} ${ch.title}.txt」`);
      });
    };

    $('#exportModalCloseBtn').onclick = () => { backdrop.hidden = true; };
    renderExportModal();
    backdrop.hidden = false;
  }

  // ---------- 设定台：全书出场反查 & 安全改名批量替换预览 ----------
  function scanBookOccurrences(terms) {
    const cleanTerms = Array.from(new Set(terms.map((t) => t.trim()).filter(Boolean))).sort((a, b) => b.length - a.length);
    const hits = [];
    if (!cleanTerms.length) return hits;

    for (const ch of state.chapters) {
      ch.paragraphs.forEach((para, paraIdx) => {
        for (const term of cleanTerms) {
          let start = 0;
          while (start < para.length) {
            const idx = para.indexOf(term, start);
            if (idx === -1) break;
            const snippetStart = Math.max(0, idx - 12);
            const snippetEnd = Math.min(para.length, idx + term.length + 14);
            hits.push({
              id: `${ch.id}:${paraIdx}:${idx}:${term}`,
              docId: ch.id,
              chapterLabel: `${ch.code} ${ch.title}`,
              paraIdx,
              idx,
              term,
              prefix: para.slice(snippetStart, idx),
              suffix: para.slice(idx + term.length, snippetEnd),
            });
            start = idx + term.length;
          }
        }
      });
    }
    return hits;
  }

  function renderOccurrencesSectionHtml(terms) {
    const hits = scanBookOccurrences(terms);
    const byChapter = new Map();
    hits.forEach((h) => byChapter.set(h.docId, (byChapter.get(h.docId) || 0) + 1));

    return `
      <div class="occurrences-box">
        <div class="md-section-head">
          <h4>全书出场反查（共 ${hits.length} 处 · 分布于 ${byChapter.size} 章）</h4>
        </div>
        <div class="occ-list">
          ${hits.slice(0, 12).map((h) => `
            <button type="button" class="occ-item" data-occ-doc="${h.docId}" data-occ-term="${escapeHtml(h.term)}" data-occ-para="${h.paraIdx}">
              <div class="occ-item-head">
                <span>${escapeHtml(h.chapterLabel)}</span>
                <span>第 ${h.paraIdx + 1} 段</span>
              </div>
              <div class="occ-snippet">
                ${escapeHtml(h.prefix)}<mark>${escapeHtml(h.term)}</mark>${escapeHtml(h.suffix)}
              </div>
            </button>
          `).join('') || '<div class="empty-state" style="padding:14px;">全书正文中暂未检索到出场</div>'}
        </div>
      </div>
    `;
  }

  function openRenamePreviewModal({ entityKind, entityId, initialOldName, initialNewName }) {
    const backdrop = $('#renameModalBackdrop');
    const body = $('#renameModalBody');
    const foot = $('#renameModalFoot');

    let oldName = initialOldName || '';
    let newName = initialNewName || '';
    let excludedIds = new Set();

    const renderModal = () => {
      const hits = oldName.trim() ? scanBookOccurrences([oldName.trim()]) : [];
      const selectedCount = hits.filter((h) => !excludedIds.has(h.id)).length;

      body.innerHTML = `
        <div class="rename-form-grid">
          <input type="text" class="pop-input" id="renameOldInput" value="${escapeHtml(oldName)}" placeholder="原名称">
          <span style="text-align:center;color:var(--muted);">→</span>
          <input type="text" class="pop-input" id="renameNewInput" value="${escapeHtml(newName)}" placeholder="新名称">
        </div>

        <div class="soft-warn-bar">
          <span>执行批量替换前，系统将为受影响章节自动创建一次 V1 历史快照护航。</span>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;color:var(--muted);">
          <span>共命中 ${hits.length} 处，已勾选替换 <strong>${selectedCount}</strong> 处</span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="mini-btn" id="renameSelectAllBtn">全选</button>
            <button type="button" class="mini-btn" id="renameClearAllBtn">全不选</button>
          </div>
        </div>

        <div class="rename-hits-scroll">
          ${hits.map((h) => {
            const checked = !excludedIds.has(h.id);
            return `
              <label class="rename-hit-row">
                <input type="checkbox" data-rename-hit-id="${h.id}" ${checked ? 'checked' : ''}>
                <div style="min-width:0;flex:1;">
                  <div style="font-size:11.5px;color:var(--muted);margin-bottom:2px;">${escapeHtml(h.chapterLabel)} · 第 ${h.paraIdx + 1} 段</div>
                  <div>
                    ${escapeHtml(h.prefix)}<span class="rename-diff-old">${escapeHtml(h.term)}</span><span class="rename-diff-new">${escapeHtml(newName || '?')}</span>${escapeHtml(h.suffix)}
                  </div>
                </div>
              </label>
            `;
          }).join('') || '<div class="empty-state" style="padding:18px;">全书未检索到原名称命中记录</div>'}
        </div>
      `;

      foot.innerHTML = `
        <button type="button" class="btn" id="renameCancelBtn">取消</button>
        <button type="button" class="btn primary" id="renameApplyBtn" ${selectedCount && newName.trim() ? '' : 'disabled'}>创建快照并替换 (${selectedCount})</button>
      `;

      $('#renameOldInput', body).addEventListener('input', (e) => {
        oldName = e.target.value;
        excludedIds.clear();
        renderModal();
        const inp = $('#renameOldInput', body);
        inp.focus();
        inp.setSelectionRange(oldName.length, oldName.length);
      });
      $('#renameNewInput', body).addEventListener('input', (e) => {
        newName = e.target.value;
        renderModal();
        const inp = $('#renameNewInput', body);
        inp.focus();
        inp.setSelectionRange(newName.length, newName.length);
      });
      $('#renameSelectAllBtn', body).addEventListener('click', () => { excludedIds.clear(); renderModal(); });
      $('#renameClearAllBtn', body).addEventListener('click', () => {
        hits.forEach((h) => excludedIds.add(h.id));
        renderModal();
      });

      $$('[data-rename-hit-id]', body).forEach((cb) => {
        cb.addEventListener('change', () => {
          if (cb.checked) excludedIds.delete(cb.dataset.renameHitId);
          else excludedIds.add(cb.dataset.renameHitId);
          renderModal();
        });
      });

      $('#renameCancelBtn', foot).addEventListener('click', () => { backdrop.hidden = true; });
      $('#renameApplyBtn', foot).addEventListener('click', () => {
        const cleanOld = oldName.trim();
        const cleanNew = newName.trim();
        if (!cleanOld || !cleanNew) return;
        const selectedSet = new Set(hits.filter((h) => !excludedIds.has(h.id)).map((h) => h.id));

        const touchedChapters = new Set();
        for (const ch of state.chapters) {
          ch.paragraphs = ch.paragraphs.map((para, pIdx) => {
            // 从后往前替换选中的命中索引，防止偏移串位
            const paraHits = hits
              .filter((h) => h.docId === ch.id && h.paraIdx === pIdx && selectedSet.has(h.id))
              .sort((a, b) => b.idx - a.idx);
            if (!paraHits.length) return para;
            touchedChapters.add(ch.id);
            let nextPara = para;
            for (const h of paraHits) {
              nextPara = nextPara.slice(0, h.idx) + cleanNew + nextPara.slice(h.idx + cleanOld.length);
            }
            return nextPara;
          });
        }

        // 同步更新词条或人物名称
        if (entityKind === 'world') {
          const entry = state.world.entries.find((e) => e.id === entityId);
          if (entry && entry.name === cleanOld) entry.name = cleanNew;
          delete pendingRenameDrafts.world[entityId];
          renderWorldAll();
        } else if (entityKind === 'character') {
          const chObj = state.characters.items.find((c) => c.id === entityId);
          if (chObj && chObj.name === cleanOld) chObj.name = cleanNew;
          delete pendingRenameDrafts.char[entityId];
          renderCharAll();
        }

        backdrop.hidden = true;
        renderEditorContent({ force: true });
        if (state.journal.open) renderJournalActivePanel();
        markSaving();
        showToast(`已为 ${touchedChapters.size} 个章节生成快照并完成 ${selectedSet.size} 处替换`);
      });
    };

    $('#renameModalCloseBtn').onclick = () => { backdrop.hidden = true; };
    renderModal();
    backdrop.hidden = false;
  }

  // ---------- 通用二次确认弹窗 ----------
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

  // ---------- 通用 Chip 编辑器 ----------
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
        onChange(items.filter((_, i) => i !== Number(btn.dataset.removeIdx)));
      });
    });

    const input = $('.chip-input', container);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') {
        e.preventDefault();
        const val = input.value.trim().replace(/,$/, '');
        if (val && !items.includes(val)) onChange([...items, val]);
        else input.value = '';
      } else if (e.key === 'Backspace' && !input.value && items.length) {
        onChange(items.slice(0, -1));
      }
    });
    input.addEventListener('blur', () => {
      const val = input.value.trim();
      if (val && !items.includes(val)) onChange([...items, val]);
    });
  }

  // ---------- 词条悬停速览 ----------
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

  function jumpToEntityDetail(kind, id) {
    if (kind === 'world') {
      state.world.activeCategoryId = 'all';
      state.world.activeEntryId = id;
      openStudioAt('world');
      renderWorldAll({ focusMobileDetail: true });
    } else {
      state.characters.activeCharId = id;
      openStudioAt('character', { charSub: 'profiles' });
      renderCharAll({ focusMobileDetail: true });
    }
  }

  function showHoverCardFor(spanEl) {
    if (state.focusMode || !state.marks.entity) return;
    const info = findEntityInfo(spanEl.dataset.kind, spanEl.dataset.entityId);
    if (!info) return;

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
      jumpToEntityDetail(info.kind, info.id);
    });
  }

  function hideHoverCard() {
    clearTimeout(hoverDebounceTimer);
    clearTimeout(hoverLeaveTimer);
    $('#entityHoverCard').hidden = true;
  }

  // ========================================================================
  // 设定台页签一：世界书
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
          if (dragCatId && dragCatId !== catId) { e.preventDefault(); el.classList.add('drag-over'); }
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

    $$('[data-rename-cat]', list).forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = state.world.categories.find((c) => c.id === btn.dataset.renameCat);
        if (!cat) return;
        const nameSpan = $('.cat-name', btn.closest('.cat-item'));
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
          ? `<label class="modal-option"><input type="radio" name="catDelMode" value="migrate" checked><span>迁移至</span><select id="migrateTargetSelect" class="field-select" style="height:26px;">${others.map((o) => `<option value="${o.id}">${escapeHtml(o.name)}</option>`).join('')}</select></label>`
          : '';
        openConfirmModal({
          title: '删除非空分类',
          message: `分类「<strong>${escapeHtml(cat.name)}</strong>」下共有 <strong>${affected.length}</strong> 条词条，请选择处理方式：`,
          optionsHtml: `<div class="modal-option-list">${migrateOption}<label class="modal-option"><input type="radio" name="catDelMode" value="purge" ${others.length ? '' : 'checked'}><span>连同其下 ${affected.length} 条词条一并直接删除</span></label></div>`,
          onConfirm: (modal) => {
            const mode = $('input[name="catDelMode"]:checked', modal)?.value;
            if (mode === 'migrate') {
              const targetId = $('#migrateTargetSelect', modal)?.value;
              for (const entry of state.world.entries) if (entry.categoryId === catId) entry.categoryId = targetId;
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
      if (state.world.activeCategoryId !== 'all' && e.categoryId !== state.world.activeCategoryId) return false;
      if (!q) return true;
      return [e.name, ...e.aliases, ...e.tags, e.body].join(' ').toLowerCase().includes(q);
    });
  }

  function renderWorldEntries() {
    const list = $('#worldEntryList');
    const catMap = new Map(state.world.categories.map((c) => [c.id, c.name]));
    const filtered = getFilteredWorldEntries();
    $('#worldEntryCountLabel').textContent = `词条 (${filtered.length})`;
    if (!filtered.length) { list.innerHTML = '<div class="empty-state">暂无匹配词条</div>'; return; }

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
    if (!entry) { pane.innerHTML = '<div class="empty-state">选择或新建一条世界书词条</div>'; return; }
    if (!pendingRenameDrafts.world[entry.id]) {
      pendingRenameDrafts.world[entry.id] = entry.name;
    }
    const origName = pendingRenameDrafts.world[entry.id];
    const showRenameBar = origName && entry.name.trim() && origName !== entry.name.trim();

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
          <button type="button" class="mini-btn" id="worldRenameReplaceBtn" title="全书改名预览与替换">
            <svg class="icon small"><use href="#i-replace"/></svg>
            <span>全书改名</span>
          </button>
          <select class="field-select" id="worldCategorySelect" aria-label="所属分类">
            ${state.world.categories.map((c) => `<option value="${c.id}" ${c.id === entry.categoryId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <button type="button" class="icon-btn danger" id="deleteWorldEntryBtn" title="删除词条" aria-label="删除词条">
            <svg class="icon small"><use href="#i-trash"/></svg>
          </button>
        </div>
      </div>

      ${showRenameBar ? `
        <div class="rename-hint-bar">
          <span>词条已由「<strong>${escapeHtml(origName)}</strong>」改为「<strong>${escapeHtml(entry.name)}</strong>」，是否联动替换全书正文？</span>
          <button type="button" class="mini-btn primary" id="worldQuickRenameBtn">预览全书替换</button>
        </div>
      ` : ''}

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

      ${renderOccurrencesSectionHtml([entry.name, ...entry.aliases])}
    `;

    $('#worldBackToListBtn', pane)?.addEventListener('click', () => { $('#worldLayout').dataset.mobileView = 'list'; });
    $('#worldNameInput', pane).addEventListener('input', (e) => {
      entry.name = e.target.value;
      renderWorldEntries();
      renderEditorContent();
      markSaving();
    });
    $('#worldNameInput', pane).addEventListener('blur', () => renderWorldDetail());

    $('#worldRenameReplaceBtn', pane).addEventListener('click', () => {
      openRenamePreviewModal({
        entityKind: 'world',
        entityId: entry.id,
        initialOldName: origName || entry.name,
        initialNewName: entry.name !== origName ? entry.name : '',
      });
    });
    $('#worldQuickRenameBtn', pane)?.addEventListener('click', () => {
      openRenamePreviewModal({
        entityKind: 'world',
        entityId: entry.id,
        initialOldName: origName,
        initialNewName: entry.name,
      });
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

    $$('[data-occ-doc]', pane).forEach((btn) => {
      btn.addEventListener('click', () => {
        jumpToDocAndQuote(btn.dataset.occDoc, btn.dataset.occTerm, Number(btn.dataset.occPara));
      });
    });
  }

  function renderWorldAll(options = {}) {
    if (options.focusMobileDetail) $('#worldLayout').dataset.mobileView = 'detail';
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
  // 设定台页签二：人物卡 & 关系网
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
    if (sub === 'graph') requestAnimationFrame(renderGraph);
  }

  function renderCharSubActions() {
    const host = $('#charSubActions');
    if (state.studio.charSub !== 'graph') { host.innerHTML = ''; return; }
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
      const ch = state.characters.items.find((c) => c.id === e.target.value);
      if (!ch) return;
      const vp = $('#graphViewport');
      const gv = state.characters.graphView;
      ch.inGraph = true;
      ch.pos = { x: Math.round(((vp.clientWidth / 2 - gv.tx) / gv.scale) - 84), y: Math.round(((vp.clientHeight / 2 - gv.ty) / gv.scale) - 36) };
      renderGraph();
      renderCharSubActions();
      markSaving();
    });
    $('#toggleConnectModeBtn', host)?.addEventListener('click', () => {
      if (connectSourceCharId) connectSourceCharId = null;
      else {
        if (!state.characters.items.some((c) => c.inGraph)) { showToast('画布中暂无人物节点'); return; }
        connectSourceCharId = '__pick__';
      }
      renderGraph();
      renderCharSubActions();
    });
  }

  function renderCharFilters() {
    const host = $('#charRoleFilters');
    const roles = Array.from(new Set(state.characters.items.flatMap((c) => c.roles))).filter(Boolean);
    if (state.characters.roleFilter !== 'all' && !roles.includes(state.characters.roleFilter)) state.characters.roleFilter = 'all';
    host.innerHTML = `
      <button type="button" class="filter-pill ${state.characters.roleFilter === 'all' ? 'active' : ''}" data-role="all">全部</button>
      ${roles.map((r) => `<button type="button" class="filter-pill ${state.characters.roleFilter === r ? 'active' : ''}" data-role="${escapeHtml(r)}">${escapeHtml(r)}</button>`).join('')}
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
      if (state.characters.roleFilter !== 'all' && !c.roles.includes(state.characters.roleFilter)) return false;
      if (!q) return true;
      return [c.name, ...c.aliases, ...c.roles, c.summary, c.notes].join(' ').toLowerCase().includes(q);
    });
  }

  function renderCharList() {
    const list = $('#charList');
    const filtered = getFilteredChars();
    $('#charCountLabel').textContent = `人物 (${filtered.length})`;
    if (!filtered.length) { list.innerHTML = '<div class="empty-state">暂无匹配人物</div>'; return; }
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
    if (!ch) { pane.innerHTML = '<div class="empty-state">选择或新建一张人物卡</div>'; return; }
    if (!pendingRenameDrafts.char[ch.id]) {
      pendingRenameDrafts.char[ch.id] = ch.name;
    }
    const origName = pendingRenameDrafts.char[ch.id];
    const showRenameBar = origName && ch.name.trim() && origName !== ch.name.trim();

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
          <button type="button" class="mini-btn" id="charRenameReplaceBtn" title="全书改名预览与替换">
            <svg class="icon small"><use href="#i-replace"/></svg>
            <span>全书改名</span>
          </button>
          <button type="button" class="icon-btn danger" id="deleteCharBtn" title="删除人物卡" aria-label="删除人物卡">
            <svg class="icon small"><use href="#i-trash"/></svg>
          </button>
        </div>
      </div>

      ${showRenameBar ? `
        <div class="rename-hint-bar">
          <span>人物名已由「<strong>${escapeHtml(origName)}</strong>」改为「<strong>${escapeHtml(ch.name)}</strong>」，是否联动替换全书正文？</span>
          <button type="button" class="mini-btn primary" id="charQuickRenameBtn">预览全书替换</button>
        </div>
      ` : ''}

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

      ${renderOccurrencesSectionHtml([ch.name, ...ch.aliases])}
    `;

    $('#charBackToListBtn', pane)?.addEventListener('click', () => { $('#charLayout').dataset.mobileView = 'list'; });
    $('#charNameInput', pane).addEventListener('input', (e) => {
      ch.name = e.target.value;
      renderCharList();
      renderEditorContent();
      markSaving();
    });
    $('#charNameInput', pane).addEventListener('blur', () => renderCharDetail());

    $('#charRenameReplaceBtn', pane).addEventListener('click', () => {
      openRenamePreviewModal({
        entityKind: 'character',
        entityId: ch.id,
        initialOldName: origName || ch.name,
        initialNewName: ch.name !== origName ? ch.name : '',
      });
    });
    $('#charQuickRenameBtn', pane)?.addEventListener('click', () => {
      openRenamePreviewModal({
        entityKind: 'character',
        entityId: ch.id,
        initialOldName: origName,
        initialNewName: ch.name,
      });
    });

    $('#charSummaryInput', pane).addEventListener('input', (e) => {
      ch.summary = e.target.value;
      renderCharList();
      markSaving();
    });

    $('#deleteCharBtn', pane).addEventListener('click', () => {
      const relatedEdges = state.characters.edges.filter((e) => e.from === ch.id || e.to === ch.id);
      const warnNote = relatedEdges.length ? `将同步清理关系网中与该人物相连的 <strong>${relatedEdges.length}</strong> 条关系线。` : '';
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
        $('.attr-del', row).addEventListener('click', () => { ch.attrs.splice(idx, 1); renderAttrs(); markSaving(); });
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
      $('#charNotesTextarea', notesWrap).addEventListener('input', (e) => { ch.notes = e.target.value; markSaving(); });
    }
    $('#toggleCharMdBtn', pane).addEventListener('click', () => { ch.previewMode = !ch.previewMode; renderCharDetail(); });

    $$('[data-occ-doc]', pane).forEach((btn) => {
      btn.addEventListener('click', () => {
        jumpToDocAndQuote(btn.dataset.occDoc, btn.dataset.occTerm, Number(btn.dataset.occPara));
      });
    });
  }

  function renderCharAll(options = {}) {
    if (options.focusMobileDetail) $('#charLayout').dataset.mobileView = 'detail';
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
  function getNodeCenter(ch) { return { x: ch.pos.x + 84, y: ch.pos.y + 22 }; }

  function computeEdgeGeometry(fromChar, toChar, offsetIndex = 0) {
    const a = getNodeCenter(fromChar);
    const b = getNodeCenter(toChar);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;
    const sx = a.x + ux * Math.min(88, dist * 0.36);
    const sy = a.y + uy * Math.min(26, dist * 0.36);
    const ex = b.x - ux * Math.min(88, dist * 0.36);
    const ey = b.y - uy * Math.min(26, dist * 0.36);
    const curve = offsetIndex * 28;
    const cx = (sx + ex) / 2 + -uy * curve;
    const cy = (sy + ey) / 2 + ux * curve;
    const midX = 0.25 * sx + 0.5 * cx + 0.25 * ex;
    const midY = 0.25 * sy + 0.5 * cy + 0.25 * ey;
    return { d: `M ${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}`, midX, midY };
  }

  function applyGraphTransform() {
    const gv = state.characters.graphView;
    $('#graphStage').style.transform = `translate(${gv.tx}px, ${gv.ty}px) scale(${gv.scale})`;
    $('#graphZoomLabel').textContent = `${Math.round(gv.scale * 100)}%`;
  }

  function renderGraph() {
    applyGraphTransform();
    const nodesLayer = $('#graphNodesLayer');
    const banner = $('#graphConnectBanner');
    const graphChars = state.characters.items.filter((c) => c.inGraph);
    const charMap = new Map(graphChars.map((c) => [c.id, c]));

    if (connectSourceCharId) {
      banner.hidden = false;
      $('#graphConnectText').textContent = connectSourceCharId === '__pick__'
        ? '点选第一个人物作为起点'
        : `起点：${charMap.get(connectSourceCharId)?.name || ''}，请点选目标人物`;
    } else banner.hidden = true;

    nodesLayer.innerHTML = graphChars.map((ch) => `
      <div class="graph-node ${connectSourceCharId === ch.id ? 'connect-source' : ''}" data-node-id="${ch.id}" style="left:${ch.pos.x}px; top:${ch.pos.y}px;">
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

    renderGraphEdgesOnly(charMap);

    $$('.graph-node', nodesLayer).forEach((nodeEl) => {
      const charId = nodeEl.dataset.nodeId;
      const ch = charMap.get(charId);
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
      $('[data-handle-from]', nodeEl).addEventListener('mousedown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        startDragConnect(charId);
      });
      nodeEl.addEventListener('mousedown', (e) => {
        if (e.target.closest('button') || e.target.closest('.graph-connect-handle')) return;
        e.stopPropagation();
        if (connectSourceCharId) {
          if (connectSourceCharId === '__pick__') { connectSourceCharId = charId; renderGraph(); }
          else if (connectSourceCharId !== charId) {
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
  }

  function renderGraphEdgesOnly(charMap) {
    const edgesGroup = $('#graphEdgesGroup');
    const labelsLayer = $('#graphEdgeLabels');
    const visibleEdges = state.characters.edges.filter((e) => charMap.has(e.from) && charMap.has(e.to));
    const pairCounts = new Map();
    const edgeHtml = [];
    const labelHtml = [];

    for (const edge of visibleEdges) {
      const key = [edge.from, edge.to].sort().join('::');
      const idx = pairCounts.get(key) || 0;
      pairCounts.set(key, idx + 1);
      const offset = idx === 0 ? 0 : (idx % 2 === 1 ? 1 : -1) * Math.ceil(idx / 2);
      const geom = computeEdgeGeometry(charMap.get(edge.from), charMap.get(edge.to), offset);
      edgeHtml.push(`
        <g class="graph-edge-group" data-edge-id="${edge.id}">
          <path class="graph-edge-hit" d="${geom.d}"></path>
          <path class="graph-edge-line ${activeEdgePopoverId === edge.id ? 'active' : ''}" d="${geom.d}" marker-end="url(#arrow-end)" ${edge.bidirectional ? 'marker-start="url(#arrow-start)"' : ''}></path>
        </g>
      `);
      labelHtml.push(`<button type="button" class="edge-label-pill ${activeEdgePopoverId === edge.id ? 'active' : ''}" data-edge-id="${edge.id}" style="left:${geom.midX}px; top:${geom.midY}px;">${escapeHtml(edge.label || '关系')}</button>`);
    }

    edgesGroup.innerHTML = edgeHtml.join('');
    labelsLayer.innerHTML = labelHtml.join('');
    $$('[data-edge-id]', labelsLayer).forEach((pill) => pill.addEventListener('click', (e) => { e.stopPropagation(); openEdgeEditor(pill.dataset.edgeId); }));
    $$('.graph-edge-group', edgesGroup).forEach((g) => g.addEventListener('click', (e) => { e.stopPropagation(); openEdgeEditor(g.dataset.edgeId); }));
  }

  function startDragConnect(sourceId) {
    const vp = $('#graphViewport');
    const tempLine = $('#graphTempLine');
    const charMap = new Map(state.characters.items.filter((c) => c.inGraph).map((c) => [c.id, c]));
    const src = charMap.get(sourceId);
    if (!src) return;
    const startCenter = getNodeCenter(src);
    let hoverTargetId = null;
    tempLine.hidden = false;

    const onMove = (ev) => {
      const rect = vp.getBoundingClientRect();
      const gv = state.characters.graphView;
      const pt = { x: (ev.clientX - rect.left - gv.tx) / gv.scale, y: (ev.clientY - rect.top - gv.ty) / gv.scale };
      tempLine.setAttribute('d', `M ${startCenter.x} ${startCenter.y} L ${pt.x} ${pt.y}`);
      const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.graph-node');
      const nextTarget = hit && hit.dataset.nodeId !== sourceId ? hit.dataset.nodeId : null;
      if (nextTarget !== hoverTargetId) {
        $$('.graph-node.connect-target').forEach((n) => n.classList.remove('connect-target'));
        hoverTargetId = nextTarget;
        if (hoverTargetId) $(`.graph-node[data-node-id="${hoverTargetId}"]`)?.classList.add('connect-target');
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      tempLine.hidden = true;
      $$('.graph-node.connect-target').forEach((n) => n.classList.remove('connect-target'));
      if (hoverTargetId) createOrPromptEdge(sourceId, hoverTargetId);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function createOrPromptEdge(fromId, toId) {
    const newEdge = { id: uid('e'), from: fromId, to: toId, label: '新关系', bidirectional: false, note: '' };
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
    pop.innerHTML = `
      <div class="edge-editor-title">
        <span>${escapeHtml(fromChar.name)} ${edge.bidirectional ? '↔' : '→'} ${escapeHtml(toChar.name)}</span>
        <button type="button" class="icon-btn small" id="closeEdgePopBtn" aria-label="关闭"><svg class="icon small"><use href="#i-close"/></svg></button>
      </div>
      <input type="text" id="edgeLabelInput" value="${escapeHtml(edge.label)}" placeholder="关系词（必填）">
      <div class="edge-dir-row">
        <button type="button" class="edge-dir-btn ${!edge.bidirectional ? 'active' : ''}" data-dir="one">单向 →</button>
        <button type="button" class="edge-dir-btn ${edge.bidirectional ? 'active' : ''}" data-dir="two">双向 ↔</button>
      </div>
      <input type="text" id="edgeNoteInput" value="${escapeHtml(edge.note)}" placeholder="简短备注（选填）">
      <div class="edge-editor-foot">
        <button type="button" class="mini-btn" id="reverseEdgeBtn" ${edge.bidirectional ? 'disabled' : ''}>反转方向</button>
        <div style="display:flex;gap:6px;">
          <button type="button" class="mini-btn danger" id="deleteEdgeBtn">删除</button>
          <button type="button" class="mini-btn primary" id="saveEdgeBtn">确定</button>
        </div>
      </div>
    `;
    pop.hidden = false;
    pop.style.left = `${Math.max(12, Math.min(((a.x + b.x) / 2) * gv.scale + gv.tx - 128, vp.clientWidth - 268))}px`;
    pop.style.top = `${Math.max(12, Math.min(((a.y + b.y) / 2) * gv.scale + gv.ty + 14, vp.clientHeight - 230))}px`;
    const labelInput = $('#edgeLabelInput', pop);
    if (isNew) { labelInput.focus(); labelInput.select(); }
    const closePop = () => { activeEdgePopoverId = null; pop.hidden = true; renderGraph(); };
    $('#closeEdgePopBtn', pop).addEventListener('click', closePop);
    $$('[data-dir]', pop).forEach((btn) => btn.addEventListener('click', () => { edge.bidirectional = btn.dataset.dir === 'two'; openEdgeEditor(edgeId); renderGraph(); markSaving(); }));
    $('#reverseEdgeBtn', pop).addEventListener('click', () => { [edge.from, edge.to] = [edge.to, edge.from]; openEdgeEditor(edgeId); renderGraph(); markSaving(); });
    $('#saveEdgeBtn', pop).addEventListener('click', () => {
      const nextLabel = labelInput.value.trim();
      if (!nextLabel) { labelInput.focus(); return; }
      edge.label = nextLabel;
      edge.note = $('#edgeNoteInput', pop).value.trim();
      closePop();
      markSaving();
    });
    $('#deleteEdgeBtn', pop).addEventListener('click', () => {
      openConfirmModal({
        title: '删除关系连线',
        message: `确定删除「<strong>${escapeHtml(fromChar.name)}</strong>」与「<strong>${escapeHtml(toChar.name)}</strong>」之间的「${escapeHtml(edge.label)}」关系？`,
        onConfirm: () => { state.characters.edges = state.characters.edges.filter((e) => e.id !== edge.id); closePop(); markSaving(); },
      });
    });
  }

  function setupGraphInteractions() {
    const vp = $('#graphViewport');
    vp.addEventListener('mousedown', (e) => {
      if (e.target !== vp && e.target !== $('#graphStage') && e.target !== $('#graphSvg')) return;
      if (activeEdgePopoverId) { activeEdgePopoverId = null; $('#edgeEditorPopover').hidden = true; renderGraph(); }
      const startX = e.clientX;
      const startY = e.clientY;
      const origTx = state.characters.graphView.tx;
      const origTy = state.characters.graphView.ty;
      vp.classList.add('panning');
      const onMove = (ev) => { state.characters.graphView.tx = origTx + (ev.clientX - startX); state.characters.graphView.ty = origTy + (ev.clientY - startY); applyGraphTransform(); };
      const onUp = () => { vp.classList.remove('panning'); window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); markSaving(); };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
    vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      const gv = state.characters.graphView;
      const nextScale = Math.max(0.45, Math.min(1.8, +(gv.scale * (e.deltaY < 0 ? 1.08 : 0.92)).toFixed(2)));
      const rect = vp.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      gv.tx = mx - ((mx - gv.tx) / gv.scale) * nextScale;
      gv.ty = my - ((my - gv.ty) / gv.scale) * nextScale;
      gv.scale = nextScale;
      applyGraphTransform();
      markSaving();
    }, { passive: false });
    $('#graphZoomIn').addEventListener('click', () => { state.characters.graphView.scale = Math.min(1.8, +(state.characters.graphView.scale + 0.12).toFixed(2)); applyGraphTransform(); markSaving(); });
    $('#graphZoomOut').addEventListener('click', () => { state.characters.graphView.scale = Math.max(0.45, +(state.characters.graphView.scale - 0.12).toFixed(2)); applyGraphTransform(); markSaving(); });
    $('#graphResetView').addEventListener('click', () => { state.characters.graphView = { scale: 1, tx: 30, ty: 20 }; applyGraphTransform(); markSaving(); });
    $('#cancelConnectBtn').addEventListener('click', () => { connectSourceCharId = null; renderGraph(); renderCharSubActions(); });
  }

  // ========================================================================
  // 设定台页签三：大纲与多时间轴
  // ========================================================================
  let dragBeatId = null;
  let dragTrackId = null;
  let dragEventId = null;

  function syncPlotSubview() {
    const sub = state.studio.plotSub || 'outline';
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
    $('#toggleMasterMdModeBtn').textContent = state.plot.masterPreviewMode ? '编辑' : '预览';
    if (state.plot.masterPreviewMode) {
      wrap.innerHTML = `<div class="md-preview">${renderSimpleMarkdown(state.plot.masterOutline)}</div>`;
    } else {
      wrap.innerHTML = `<textarea class="md-textarea" id="masterOutlineInput" placeholder="记录全书核心梗概、主线脉络与结局锚点...">${escapeHtml(state.plot.masterOutline)}</textarea>`;
      $('#masterOutlineInput', wrap).addEventListener('input', (e) => { state.plot.masterOutline = e.target.value; markSaving(); });
    }
  }

  function renderBeatsList() {
    const list = $('#beatsList');
    const doneCount = state.plot.beats.filter((b) => b.done).length;
    $('#beatsCountPill').textContent = `${doneCount}/${state.plot.beats.length} 已完成`;
    if (!state.plot.beats.length) { list.innerHTML = '<div class="empty-state">可按卷、按剧情阶段或单个桥段自由新增节点</div>'; return; }
    list.innerHTML = state.plot.beats.map((b) => `
      <article class="beat-card ${b.done ? 'done' : ''}" data-beat-id="${b.id}" draggable="true">
        <div class="beat-head">
          <span class="drag-grip" title="拖动调整顺序"><svg class="icon small"><use href="#i-grip"/></svg></span>
          <button type="button" class="check-circle ${b.done ? 'checked' : ''}" data-toggle-done="${b.id}" aria-pressed="${b.done}" title="标记已完成">
            ${b.done ? '<svg class="icon small" style="width:12px;height:12px;"><use href="#i-check"/></svg>' : ''}
          </button>
          <input type="text" class="beat-title-input" value="${escapeHtml(b.title)}" placeholder="节点标题" autocomplete="off">
          <button type="button" class="icon-btn small danger" data-del-beat="${b.id}" title="删除节点"><svg class="icon small"><use href="#i-trash"/></svg></button>
        </div>
        <textarea class="beat-body-input" placeholder="自由书写剧情节点要点...">${escapeHtml(b.body)}</textarea>
      </article>
    `).join('');
    $$('.beat-card', list).forEach((card) => {
      const id = card.dataset.beatId;
      const beat = state.plot.beats.find((b) => b.id === id);
      $('[data-toggle-done]', card).addEventListener('click', () => { beat.done = !beat.done; renderBeatsList(); markSaving(); });
      $('.beat-title-input', card).addEventListener('input', (e) => { beat.title = e.target.value; markSaving(); });
      $('.beat-body-input', card).addEventListener('input', (e) => { beat.body = e.target.value; markSaving(); });
      $('[data-del-beat]', card).addEventListener('click', () => {
        openConfirmModal({
          title: '删除剧情节点',
          message: `确定删除剧情节点「<strong>${escapeHtml(beat.title || '未命名节点')}</strong>」？`,
          onConfirm: () => { state.plot.beats = state.plot.beats.filter((b) => b.id !== id); renderBeatsList(); markSaving(); },
        });
      });
      card.addEventListener('dragstart', (e) => { if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') { e.preventDefault(); return; } dragBeatId = id; });
      card.addEventListener('dragover', (e) => { if (dragBeatId && dragBeatId !== id) { e.preventDefault(); card.classList.add('drag-over'); } });
      card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('drag-over');
        if (!dragBeatId || dragBeatId === id) return;
        const arr = state.plot.beats;
        const from = arr.findIndex((b) => b.id === dragBeatId);
        const to = arr.findIndex((b) => b.id === id);
        if (from !== -1 && to !== -1) { const [moved] = arr.splice(from, 1); arr.splice(to, 0, moved); dragBeatId = null; renderBeatsList(); markSaving(); }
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
      <button type="button" class="mini-btn" id="addTrackBtn"><svg class="icon small"><use href="#i-plus"/></svg><span>新建时间轴</span></button>
    `;
    $$('.track-tab', bar).forEach((tabEl) => {
      const id = tabEl.dataset.trackId;
      tabEl.addEventListener('click', (e) => { if (!e.target.closest('.track-tab-actions')) { state.plot.activeTrackId = id; renderTimelineAll(); markSaving(); } });
      tabEl.addEventListener('dragstart', () => { dragTrackId = id; });
      tabEl.addEventListener('dragover', (e) => { if (dragTrackId && dragTrackId !== id) { e.preventDefault(); tabEl.classList.add('drag-over'); } });
      tabEl.addEventListener('dragleave', () => tabEl.classList.remove('drag-over'));
      tabEl.addEventListener('drop', (e) => {
        e.preventDefault();
        tabEl.classList.remove('drag-over');
        if (!dragTrackId || dragTrackId === id) return;
        const arr = state.plot.tracks;
        const from = arr.findIndex((t) => t.id === dragTrackId);
        const to = arr.findIndex((t) => t.id === id);
        if (from !== -1 && to !== -1) { const [moved] = arr.splice(from, 1); arr.splice(to, 0, moved); dragTrackId = null; renderTimelineAll(); markSaving(); }
      });
    });
    $$('[data-rename-track]', bar).forEach((btn) => {
      btn.addEventListener('click', () => {
        const track = state.plot.tracks.find((t) => t.id === btn.dataset.renameTrack);
        const nameSpan = $('.track-name', btn.closest('.track-tab'));
        const input = document.createElement('input');
        input.type = 'text';
        input.value = track.name;
        input.style.cssText = 'width:108px;height:22px;padding:0 5px;border:1px solid var(--p-action);border-radius:4px;background:var(--card);font-size:12px;';
        nameSpan.replaceWith(input);
        input.focus();
        input.select();
        const commit = () => { const val = input.value.trim(); if (val) track.name = val; renderTimelineTracks(); markSaving(); };
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') renderTimelineTracks(); });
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
            if (state.plot.activeTrackId === track.id) state.plot.activeTrackId = state.plot.tracks[0]?.id;
            renderTimelineAll();
            markSaving();
          },
        });
      });
    });
    $('#addTrackBtn', bar).addEventListener('click', () => {
      const created = { id: uid('tl'), name: `新时间轴 ${state.plot.tracks.length + 1}`, events: [{ id: uid('ev'), time: '时间点', title: '新事件节点', desc: '' }] };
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
            <div class="tl-time-col"><input type="text" class="tl-time-input" value="${escapeHtml(ev.time)}" placeholder="时间点"></div>
            <div class="tl-axis-col"><span class="tl-axis-dot"></span></div>
            <div class="tl-card">
              <div class="tl-card-head">
                <span class="drag-grip" title="拖动调整顺序"><svg class="icon small"><use href="#i-grip"/></svg></span>
                <input type="text" class="tl-title-input" value="${escapeHtml(ev.title)}" placeholder="事件标题">
                <button type="button" class="icon-btn small danger" data-del-ev="${ev.id}" title="删除事件"><svg class="icon small"><use href="#i-trash"/></svg></button>
              </div>
              <textarea class="tl-desc-input" rows="2" placeholder="可选简短说明...">${escapeHtml(ev.desc)}</textarea>
            </div>
          </div>
        `).join('')}
      </div>
      <div class="tl-add-wrap"><button type="button" class="mini-btn primary" id="addTimelineEventBtn"><svg class="icon small"><use href="#i-plus"/></svg><span>新增事件节点</span></button></div>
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
          onConfirm: () => { track.events = track.events.filter((x) => x.id !== id); renderTimelineEvents(); markSaving(); },
        });
      });
      row.addEventListener('dragstart', (e) => { if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') { e.preventDefault(); return; } dragEventId = id; });
      row.addEventListener('dragover', (e) => { if (dragEventId && dragEventId !== id) { e.preventDefault(); row.classList.add('drag-over'); } });
      row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drag-over');
        if (!dragEventId || dragEventId === id) return;
        const from = track.events.findIndex((x) => x.id === dragEventId);
        const to = track.events.findIndex((x) => x.id === id);
        if (from !== -1 && to !== -1) { const [moved] = track.events.splice(from, 1); track.events.splice(to, 0, moved); dragEventId = null; renderTimelineEvents(); markSaving(); }
      });
    });
    $('#addTimelineEventBtn', canvas).addEventListener('click', () => {
      track.events.push({ id: uid('ev'), time: '新时间点', title: '', desc: '' });
      renderTimelineEvents();
      canvas.querySelector('.tl-event-row:last-child .tl-title-input')?.focus();
      markSaving();
    });
  }

  function renderTimelineAll() { renderTimelineTracks(); renderTimelineEvents(); }

  // ========================================================================
  // 设定台拖拽磁吸停靠 & 右侧手账拖拽调宽
  // ========================================================================
  function detectDockZone(clientX, clientY) {
    const r = $('#stage').getBoundingClientRect();
    if (clientX < r.left - 24 || clientX > r.right + 24 || clientY < r.top - 24 || clientY > r.bottom + 16) return null;
    const relX = clientX - r.left;
    const relY = clientY - r.top;
    if ((relY <= 110 && relX <= r.width * 0.34) || relX <= 72) return 'left';
    if ((relY <= 110 && relX >= r.width * 0.66) || relX >= r.width - 72) return 'right';
    if (relY <= 44 && relX > r.width * 0.34 && relX < r.width * 0.66) return 'full';
    return null;
  }

  function updateDropPreview(zone) {
    const preview = $('#dockDropPreview');
    const badge = $('#dockDropBadge');
    if (!zone) { preview.hidden = true; return; }
    preview.hidden = false;
    if (zone === 'left') { preview.style.left = '8px'; preview.style.top = '8px'; preview.style.width = 'calc(48% - 12px)'; preview.style.height = 'calc(100% - 16px)'; badge.textContent = '停靠左屏'; }
    else if (zone === 'right') { preview.style.left = 'calc(52% + 4px)'; preview.style.top = '8px'; preview.style.width = 'calc(48% - 12px)'; preview.style.height = 'calc(100% - 16px)'; badge.textContent = '停靠右屏'; }
    else { preview.style.left = '8px'; preview.style.top = '8px'; preview.style.width = 'calc(100% - 16px)'; preview.style.height = 'calc(100% - 16px)'; badge.textContent = '独占主画布'; }
  }

  function toggleMaximizeStudio() {
    if (state.studio.mode === 'fullscreen') state.studio.mode = state.studio.lastNonFullMode || 'floating';
    else { state.studio.lastNonFullMode = state.studio.mode === 'docked' ? 'docked' : 'floating'; state.studio.mode = 'fullscreen'; }
    syncStudioContainer();
    markSaving();
  }

  function setupWindowDragAndResize() {
    const studio = $('#studioWindow');
    const studioHeader = $('#studioHeader');
    const resizeHandle = $('#studioResizeHandle');

    studioHeader.addEventListener('dblclick', (e) => {
      if (!e.target.closest('button, input, select, a, .studio-tab')) toggleMaximizeStudio();
    });

    studioHeader.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('button, input, select, a, .studio-tab')) return;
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
            const w = state.studio.floatRect.w || 820;
            const torn = clampFloatRect({ ...state.studio.floatRect, x: ev.clientX - Math.min(220, Math.round(w * 0.35)), y: ev.clientY - 22 });
            state.studio.mode = 'floating';
            state.studio.floatRect = torn;
            origX = torn.x - dx;
            origY = torn.y - dy;
            syncStudioContainer();
          }
        }
        const next = clampFloatRect({ ...state.studio.floatRect, x: origX + dx, y: origY + dy });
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
        if (currentZone === 'left') { state.studio.mode = 'docked'; state.studio.dockSide = 'left'; state.studio.lastNonFullMode = 'docked'; }
        else if (currentZone === 'right') { state.studio.mode = 'docked'; state.studio.dockSide = 'right'; state.studio.lastNonFullMode = 'docked'; }
        else if (currentZone === 'full') { state.studio.lastNonFullMode = 'floating'; state.studio.mode = 'fullscreen'; }
        else { state.studio.mode = 'floating'; state.studio.lastNonFullMode = 'floating'; }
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
        const next = clampFloatRect({ ...state.studio.floatRect, w: origW + (ev.clientX - startX), h: origH + (ev.clientY - startY) });
        state.studio.floatRect = next;
        studio.style.width = `${next.w}px`;
        studio.style.height = `${next.h}px`;
      };
      const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); markSaving(); };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    // 设定台停靠分屏调宽
    const resizer = $('#splitResizer');
    resizer.addEventListener('mousedown', (e) => {
      if (state.studio.mode !== 'docked') return;
      e.preventDefault();
      resizer.classList.add('dragging');
      const stageRect = $('#stage').getBoundingClientRect();
      const onMove = (ev) => {
        const rawPct = state.studio.dockSide === 'right'
          ? ((stageRect.right - ev.clientX) / stageRect.width) * 100
          : ((ev.clientX - stageRect.left) / stageRect.width) * 100;
        state.studio.dockWidthPct = Math.max(28, Math.min(72, Math.round(rawPct)));
        $('#studioInlineSlot').style.flexBasis = `${state.studio.dockWidthPct}%`;
        applyNarrowSpaceGuard();
      };
      const onUp = () => { resizer.classList.remove('dragging'); window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); markSaving(); };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    // 右侧「手账」面板拖拽调宽
    const jResizer = $('#journalResizer');
    jResizer.addEventListener('mousedown', (e) => {
      if (!state.journal.open) return;
      e.preventDefault();
      jResizer.classList.add('dragging');
      const startX = e.clientX;
      const origW = state.journal.width;
      const onMove = (ev) => {
        state.journal.width = Math.max(280, Math.min(460, origW + (startX - ev.clientX)));
        syncJournalContainer();
      };
      const onUp = () => { jResizer.classList.remove('dragging'); window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); markSaving(); };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  // ========================================================================
  // 事件绑定与初始化
  // ========================================================================
  function bindEvents() {
    // 顶栏入口：设定台 & 手账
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
    $('#journalToggleBtn').addEventListener('click', () => {
      state.journal.open = !state.journal.open;
      syncJournalContainer();
      if (state.journal.open) renderJournalActivePanel();
      markSaving();
    });
    $('#closeJournalBtn').addEventListener('click', () => {
      state.journal.open = false;
      syncJournalContainer();
      markSaving();
    });

    $('#pinToggleBtn').addEventListener('click', () => {
      state.studio.pinned = !state.studio.pinned;
      syncStudioContainer();
      markSaving();
    });
    $('#maximizeToggleBtn').addEventListener('click', toggleMaximizeStudio);

    $$('.studio-tab').forEach((btn) => btn.addEventListener('click', () => switchStudioTab(btn.dataset.tab)));
    $$('.journal-tab').forEach((btn) => btn.addEventListener('click', () => switchJournalTab(btn.dataset.jtab)));

    // 主题切换浮层
    const themeTrigger = $('#themeTrigger');
    const themePopover = $('#themePopover');
    themeTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = themePopover.hidden;
      closeAllPopups();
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

    // 视觉标记开关浮层
    const marksBtn = $('#marksToggleBtn');
    const marksPop = $('#marksPopover');
    marksBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = marksPop.hidden;
      closeAllPopups();
      marksPop.hidden = !next;
      marksBtn.setAttribute('aria-expanded', String(next));
    });

    $('#copyChapterBtn').addEventListener('click', handleCopyChapter);
    $('#exportChapterBtn').addEventListener('click', openExportChapterModal);

    // 专注模式 & 左侧目录折叠
    $('#focusToggleBtn').addEventListener('click', () => toggleFocusMode(true));
    $('#focusExitBtn').addEventListener('click', () => toggleFocusMode(false));
    $('#collapseSidebarBtn').addEventListener('click', () => {
      state.sidebarCollapsed = true;
      $('#sidebar').classList.add('collapsed');
      $('#restoreSidebarBtn').hidden = false;
      applyNarrowSpaceGuard();
      markSaving();
    });
    $('#restoreSidebarBtn').addEventListener('click', () => {
      state.sidebarCollapsed = false;
      $('#sidebar').classList.remove('collapsed');
      $('#restoreSidebarBtn').hidden = true;
      applyNarrowSpaceGuard();
      markSaving();
    });

    // 章节标题实时同步
    $('#chapterTitle').addEventListener('input', (e) => {
      const doc = getActiveDoc();
      doc.title = e.target.value;
      renderSidebarTrees();
      markSaving();
    });

    // 全面屏蔽浏览器原生右键菜单，编辑区弹出定制主题右键菜单
    document.addEventListener('contextmenu', (e) => {
      if (e.target.closest('#editorContent')) {
        openEditorContextMenu(e);
      } else {
        e.preventDefault();
        closeAllPopups();
      }
    });

    // 编辑区事件：输入同步、失焦锚点巡检、点击标记弹原位轻浮卡、悬停词条速览
    const editor = $('#editorContent');
    editor.addEventListener('input', () => {
      syncEditorParagraphsFromDom();
      markSaving();
    });
    editor.addEventListener('blur', () => {
      syncEditorParagraphsFromDom();
      renderEditorContent();
    });
    editor.addEventListener('click', (e) => {
      const fsEl = e.target.closest('.fs-sigil, .fs-mark');
      if (fsEl && !state.focusMode) {
        const fs = state.foreshadows.find((f) => f.id === fsEl.dataset.fsId);
        if (fs) {
          if (!state.journal.expandedFsIds.includes(fs.id)) state.journal.expandedFsIds.push(fs.id);
          openJournalAt('foreshadows');
        }
        return;
      }
      const annEl = e.target.closest('.ann-mark, p.para-ann');
      if (annEl && !state.focusMode && window.getSelection()?.isCollapsed) {
        const ann = state.annotations.find((a) => a.id === annEl.dataset.annId);
        if (ann) {
          const r = annEl.getBoundingClientRect();
          openAnnotationPopover({ mode: 'edit', ann, x: r.left, y: r.bottom + 8 });
        }
      }
    });

    editor.addEventListener('mouseover', (e) => {
      const hit = e.target.closest('.entity-hit');
      if (!hit) return;
      clearTimeout(hoverLeaveTimer);
      clearTimeout(hoverDebounceTimer);
      hoverDebounceTimer = setTimeout(() => showHoverCardFor(hit), 120);
    });
    editor.addEventListener('mouseout', (e) => {
      if (!e.target.closest('.entity-hit')) return;
      clearTimeout(hoverDebounceTimer);
      hoverLeaveTimer = setTimeout(() => {
        if (!$('#entityHoverCard').matches(':hover')) hideHoverCard();
      }, 180);
    });
    $('#entityHoverCard').addEventListener('mouseenter', () => clearTimeout(hoverLeaveTimer));
    $('#entityHoverCard').addEventListener('mouseleave', () => { hoverLeaveTimer = setTimeout(hideHoverCard, 150); });

    document.addEventListener('mousedown', (e) => {
      if (!e.target.closest('#contextMenu')) $('#contextMenu').hidden = true;
      if (!e.target.closest('#themeSwitcher')) { $('#themePopover').hidden = true; $('#themeTrigger').setAttribute('aria-expanded', 'false'); }
      if (!e.target.closest('#marksSwitcher')) { $('#marksPopover').hidden = true; $('#marksToggleBtn').setAttribute('aria-expanded', 'false'); }
      if (!e.target.closest('#annotationPopover') && !e.target.closest('#contextMenu') && !e.target.closest('.ann-mark') && !e.target.closest('.para-ann')) {
        $('#annotationPopover').hidden = true;
      }
      if (!e.target.closest('#foreshadowPopover') && !e.target.closest('#contextMenu')) {
        $('#foreshadowPopover').hidden = true;
      }
    });

    // 世界书控件
    $('#worldSearchInput').addEventListener('input', (e) => { state.world.search = e.target.value; renderWorldEntries(); });
    $('#addWorldEntryBtn').addEventListener('click', () => createNewWorldEntry(''));
    $('#addCategoryBtn').addEventListener('click', () => { $('#newCategoryRow').hidden = false; $('#newCategoryInput').value = ''; $('#newCategoryInput').focus(); });
    $('#cancelNewCategoryBtn').addEventListener('click', () => { $('#newCategoryRow').hidden = true; });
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
    $('#newCategoryInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') commitNewCategory(); if (e.key === 'Escape') $('#newCategoryRow').hidden = true; });

    // 人物卡控件
    $$('[data-char-sub]').forEach((btn) => btn.addEventListener('click', () => { state.studio.charSub = btn.dataset.charSub; syncCharSubview(); markSaving(); }));
    $('#charSearchInput').addEventListener('input', (e) => { state.characters.search = e.target.value; renderCharList(); });
    $('#addCharacterBtn').addEventListener('click', () => createNewCharacter(''));

    // 大纲与时间线控件
    $$('[data-plot-sub]').forEach((btn) => btn.addEventListener('click', () => { state.studio.plotSub = btn.dataset.plotSub; syncPlotSubview(); markSaving(); }));
    $('#toggleMasterMdModeBtn').addEventListener('click', () => { state.plot.masterPreviewMode = !state.plot.masterPreviewMode; renderMasterOutline(); });
    $('#addBeatBtn').addEventListener('click', () => {
      state.plot.beats.push({ id: uid('b'), title: '', body: '', done: false });
      renderBeatsList();
      $('#beatsList').lastElementChild?.querySelector('.beat-title-input')?.focus();
      markSaving();
    });

    // 全局快捷键
    document.addEventListener('keydown', (e) => {
      if (e.key === 'F11') {
        e.preventDefault();
        toggleFocusMode();
      } else if (e.key === 'Escape') {
        if (!$('#confirmModalBackdrop').hidden) $('#confirmModalBackdrop').hidden = true;
        else if (!$('#exportModalBackdrop').hidden) $('#exportModalBackdrop').hidden = true;
        else if (!$('#renameModalBackdrop').hidden) $('#renameModalBackdrop').hidden = true;
        else if (!$('#contextMenu').hidden || !$('#annotationPopover').hidden || !$('#foreshadowPopover').hidden) closeAllPopups();
        else if (state.focusMode) toggleFocusMode(false);
        else if (connectSourceCharId) { connectSourceCharId = null; renderGraph(); renderCharSubActions(); }
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        if (state.focusMode) return;
        state.studio.open = !state.studio.open;
        syncStudioContainer();
        markSaving();
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        if (state.focusMode) return;
        state.journal.open = !state.journal.open;
        syncJournalContainer();
        if (state.journal.open) renderJournalActivePanel();
        markSaving();
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'm') {
        if (state.focusMode) return;
        const selInfo = getSelectionInEditor();
        if (!selInfo) return;
        e.preventDefault();
        const r = selInfo.range.getBoundingClientRect();
        openAnnotationPopover({
          mode: 'create',
          kind: selInfo.isCollapsed ? 'paragraph' : 'range',
          quote: selInfo.isCollapsed ? selInfo.paraText : selInfo.text,
          paraIndex: selInfo.paraIndex,
          x: r.left || 360,
          y: (r.bottom || 220) + 8,
        });
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'f') {
        if (state.focusMode) return;
        const selInfo = getSelectionInEditor();
        if (!selInfo || selInfo.isCollapsed) return;
        e.preventDefault();
        const r = selInfo.range.getBoundingClientRect();
        openForeshadowPopover({ quote: selInfo.text, x: r.left || 360, y: (r.bottom || 220) + 8 });
      }
    });

    window.addEventListener('resize', () => {
      if (state.studio.mode === 'floating' && state.studio.open) syncStudioContainer();
      applyNarrowSpaceGuard();
    });
  }

  function init() {
    applyTheme(state.theme, false);
    if (state.sidebarCollapsed) {
      $('#sidebar').classList.add('collapsed');
      $('#restoreSidebarBtn').hidden = false;
    }

    setupWindowDragAndResize();
    setupGraphInteractions();
    bindEvents();

    renderSidebarTrees();
    renderMarksPopover();
    renderEditorHeaderAndBody();
    renderWorldAll();
    renderCharAll();
    renderMasterOutline();
    renderBeatsList();
    renderTimelineAll();

    switchStudioTab(state.studio.activeTab);
    syncCharSubview();
    syncPlotSubview();
    switchJournalTab(state.journal.activeTab);
    syncFocusModeUI();
  }

  init();
})();
