import { useId } from 'react';

export interface MascotSkillIconProps {
  className?: string;
  'aria-hidden'?: boolean | 'true' | 'false';
}

/**
 * 魔法小黑猫「Mewse」技能环绘本风彩色 SVG 道具图标集。
 *
 * 统一美术规范（与 `mewse-awake.webp` 及原初魔法绘本参考图同源）：
 * - 描边色：深暖梅紫 `#4b3154`（圆角收笔，避免生硬黑线）；
 * - 主色系：薰衣草紫 `#c9a6f0` / `#9971c7` / `#724d9e` × 暖金星光 `#fff5d4` / `#f9d376` / `#e6a247`；
 * - 贴纸柔边：最底层叠加一圈轻盈奶油白外廓，使浮空道具在三浅三深 6 套护眼主题下都拥有清晰可爱的剪影。
 */

/** 「问问缪斯」— 微微斜倾的星纹魔法书（薰衣草紫精装封皮 + 暖金四角星 + 奶油书页）。 */
export function MagicBookIcon({
  className,
  'aria-hidden': ariaHidden = true,
}: MascotSkillIconProps) {
  const uid = useId().replace(/:/g, '');
  const coverGrad = `mewse-book-cover-${uid}`;
  const spineGrad = `mewse-book-spine-${uid}`;
  const starGrad = `mewse-book-star-${uid}`;
  const pageGrad = `mewse-book-page-${uid}`;

  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden={ariaHidden}
    >
      <defs>
        <linearGradient id={coverGrad} x1="11" y1="8" x2="36" y2="37" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#b992e6" />
          <stop offset="52%" stopColor="#946bc3" />
          <stop offset="100%" stopColor="#724d9e" />
        </linearGradient>
        <linearGradient id={spineGrad} x1="8" y1="12" x2="18" y2="39" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#a77ed6" />
          <stop offset="100%" stopColor="#65418e" />
        </linearGradient>
        <linearGradient id={starGrad} x1="21" y1="15" x2="29" y2="28" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fff7d8" />
          <stop offset="48%" stopColor="#fbd576" />
          <stop offset="100%" stopColor="#e59d3f" />
        </linearGradient>
        <linearGradient id={pageGrad} x1="15" y1="33" x2="38" y2="36" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fffaf0" />
          <stop offset="100%" stopColor="#ecdcc6" />
        </linearGradient>
      </defs>

      <g className="mewse-skill-charm-book">
        {/* 奶油贴纸柔边轮廓 */}
        <path
          d="M11.5 11.2 C11.5 9.2 13.1 7.8 15.2 7.8 L33.8 7.8 C35.8 7.8 37.2 9.2 37.2 11.2 L37.2 36.2 C37.2 38.2 35.8 39.8 33.6 39.8 L15.4 39.8 C12.8 39.8 11 38 11 35.4 Z"
          fill="var(--mascot-skill-sticker)"
          stroke="var(--mascot-skill-sticker)"
          strokeWidth="3.2"
          strokeLinejoin="round"
        />

        {/* 下封底（露出一丝紫边增强厚度感） */}
        <rect
          x="12"
          y="33.2"
          width="24.4"
          height="5.6"
          rx="2.6"
          fill="#6d4996"
          stroke="#4b3154"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />

        {/* 奶油色书页切口 */}
        <path
          d="M14.2 31.4 H35.6 C36.2 31.4 36.6 31.9 36.6 32.5 V35.3 C36.6 36.1 35.9 36.7 35.1 36.7 H14.4 C13.2 36.7 12.4 35.8 12.4 34.5 V33.2 C12.4 32.2 13.2 31.4 14.2 31.4 Z"
          fill={`url(#${pageGrad})`}
          stroke="#4b3154"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <line
          x1="15.8"
          y1="34.1"
          x2="34.4"
          y2="34.1"
          stroke="#cbb498"
          strokeWidth="1.05"
          strokeLinecap="round"
        />

        {/* 精装主书封 */}
        <path
          d="M12.4 11.2 C12.4 9.6 13.7 8.4 15.4 8.4 H34.2 C35.6 8.4 36.8 9.6 36.8 11 V30.4 C36.8 31.8 35.6 33 34.2 33 H14.8 C13.4 33 12.4 32 12.4 30.6 Z"
          fill={`url(#${coverGrad})`}
          stroke="#4b3154"
          strokeWidth="1.85"
          strokeLinejoin="round"
        />

        {/* 左侧圆弧书脊 */}
        <path
          d="M12.4 11.2 C12.4 9.6 13.7 8.4 15.4 8.4 H17.2 V33 H14.8 C13.4 33 12.4 32 12.4 30.6 Z"
          fill={`url(#${spineGrad})`}
          stroke="#4b3154"
          strokeWidth="1.75"
          strokeLinejoin="round"
        />

        {/* 书脊两道暖金装帧横带 */}
        <line x1="12.9" y1="14.2" x2="16.8" y2="14.2" stroke="#f7ce6c" strokeWidth="1.8" strokeLinecap="round" />
        <line x1="12.9" y1="27.2" x2="16.8" y2="27.2" stroke="#f7ce6c" strokeWidth="1.8" strokeLinecap="round" />

        {/* 封面柔和顶边光泽 */}
        <path
          d="M19.2 10.6 H33.6"
          stroke="#e8d4ff"
          strokeOpacity="0.65"
          strokeWidth="1.3"
          strokeLinecap="round"
        />

        {/* 封面金色装饰内细框与四角星点 */}
        <rect
          x="19.3"
          y="11.2"
          width="15"
          height="19"
          rx="2.1"
          stroke="#f8d274"
          strokeOpacity="0.88"
          strokeWidth="1.15"
        />
        <circle cx="21.1" cy="13.1" r="0.85" fill="#fff2c2" />
        <circle cx="32.5" cy="13.1" r="0.85" fill="#fff2c2" />
        <circle cx="21.1" cy="28.3" r="0.85" fill="#fff2c2" />
        <circle cx="32.5" cy="28.3" r="0.85" fill="#fff2c2" />

        {/* 封面中央圆润立体暖金五角星 */}
        <path
          d="M26.8 14.5 L28.45 18.05 L32.3 18.55 L29.45 21.15 L30.2 25 L26.8 23.1 L23.4 25 L24.15 21.15 L21.3 18.55 L25.15 18.05 Z"
          fill={`url(#${starGrad})`}
          stroke="#4b3154"
          strokeWidth="1.45"
          strokeLinejoin="round"
        />
        {/* 星星左上奶油高光 */}
        <circle cx="25.9" cy="19.1" r="1.1" fill="#fffdf2" fillOpacity="0.85" />
      </g>

      {/* 右上角漂浮迷你星芒（悬停闪烁） */}
      <path
        className="mewse-skill-charm-sparkle"
        d="M39.5 6.8 C39.9 8.7 40.3 9.1 42.2 9.5 C40.3 9.9 39.9 10.3 39.5 12.2 C39.1 10.3 38.7 9.9 36.8 9.5 C38.7 9.1 39.1 8.7 39.5 6.8 Z"
        fill="#fbe08a"
        stroke="#4b3154"
        strokeWidth="0.9"
        strokeLinejoin="round"
      />
      <circle
        className="mewse-skill-charm-sparkle mewse-skill-charm-sparkle--delay"
        cx="9.2"
        cy="37.4"
        r="1.35"
        fill="#d9b8fa"
      />
    </svg>
  );
}

/** 「模型设置」— 金色魔法星盘齿轮（圆润暖金八齿星轮 + 薰衣草紫星空表盘 + 领结同款四角星核）。 */
export function MagicAstrolabeIcon({
  className,
  'aria-hidden': ariaHidden = true,
}: MascotSkillIconProps) {
  const uid = useId().replace(/:/g, '');
  const goldGrad = `mewse-astro-gold-${uid}`;
  const dialGrad = `mewse-astro-dial-${uid}`;
  const coreGrad = `mewse-astro-core-${uid}`;

  // 8 个圆润炼金齿轮齿（每 45° 一枚，外切半径约 18.2，以 (24, 24) 为中心）
  const teethAngles = [0, 45, 90, 135, 180, 225, 270, 315];

  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden={ariaHidden}
    >
      <defs>
        <linearGradient id={goldGrad} x1="10" y1="8" x2="38" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fff4cb" />
          <stop offset="38%" stopColor="#f9d06f" />
          <stop offset="82%" stopColor="#e6a042" />
          <stop offset="100%" stopColor="#cf8130" />
        </linearGradient>
        <radialGradient id={dialGrad} cx="40%" cy="34%" r="68%">
          <stop offset="0%" stopColor="#c9a5f2" />
          <stop offset="56%" stopColor="#8f65be" />
          <stop offset="100%" stopColor="#654090" />
        </radialGradient>
        <linearGradient id={coreGrad} x1="19" y1="17" x2="29" y2="31" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fff9df" />
          <stop offset="52%" stopColor="#fbd576" />
          <stop offset="100%" stopColor="#e59a3a" />
        </linearGradient>
      </defs>

      {/* 底层奶油贴纸柔边（与齿轮同构，hover 时与星盘同步轻旋） */}
      <g className="mewse-skill-charm-wheel">
        <g>
          {teethAngles.map((deg) => (
            <rect
              key={`st-${deg}`}
              x="20.8"
              y="5.6"
              width="6.4"
              height="9"
              rx="3"
              transform={`rotate(${deg} 24 24)`}
              fill="var(--mascot-skill-sticker)"
              stroke="var(--mascot-skill-sticker)"
              strokeWidth="2.8"
            />
          ))}
          <circle
            cx="24"
            cy="24"
            r="14.8"
            fill="var(--mascot-skill-sticker)"
            stroke="var(--mascot-skill-sticker)"
            strokeWidth="3"
          />
        </g>

        {/* 外层深梅紫描边底影（先画所有齿和外环的描边，再铺暖金填充，避免齿根内线杂乱） */}
        <g>
          {teethAngles.map((deg) => (
            <rect
              key={`bo-${deg}`}
              x="21.1"
              y="6.1"
              width="5.8"
              height="8.6"
              rx="2.6"
              transform={`rotate(${deg} 24 24)`}
              fill={`url(#${goldGrad})`}
              stroke="#4b3154"
              strokeWidth="3.3"
              strokeLinejoin="round"
            />
          ))}
          <circle
            cx="24"
            cy="24"
            r="14.2"
            fill={`url(#${goldGrad})`}
            stroke="#4b3154"
            strokeWidth="3.3"
          />
        </g>

        {/* 暖金齿轮无缝填充覆盖层 */}
        <g>
          {teethAngles.map((deg) => (
            <rect
              key={`fi-${deg}`}
              x="21.1"
              y="6.1"
              width="5.8"
              height="8.6"
              rx="2.6"
              transform={`rotate(${deg} 24 24)`}
              fill={`url(#${goldGrad})`}
            />
          ))}
          <circle cx="24" cy="24" r="14.2" fill={`url(#${goldGrad})`} />
        </g>

        {/* 金环左上高光弧 */}
        <path
          d="M14.4 17.6 A11.6 11.6 0 0 1 28.8 13.4"
          stroke="#fffaf0"
          strokeOpacity="0.72"
          strokeWidth="1.5"
          strokeLinecap="round"
        />

        {/* 中层薰衣草紫星空表盘 */}
        <circle
          cx="24"
          cy="24"
          r="10.2"
          fill={`url(#${dialGrad})`}
          stroke="#4b3154"
          strokeWidth="1.65"
        />

        {/* 表盘内部星轨细虚环与四方位金点 */}
        <circle
          cx="24"
          cy="24"
          r="7.6"
          stroke="#f8d886"
          strokeOpacity="0.58"
          strokeWidth="0.95"
          strokeDasharray="2.2 2.4"
        />
        <circle cx="24" cy="16.4" r="0.95" fill="#fff2c2" />
        <circle cx="31.6" cy="24" r="0.95" fill="#fff2c2" />
        <circle cx="24" cy="31.6" r="0.95" fill="#fff2c2" />
        <circle cx="16.4" cy="24" r="0.95" fill="#fff2c2" />
      </g>

      {/* 中心暖金四角星核心（呼应小黑猫领结星扣，固定朝向不随外环旋转） */}
      <path
        d="M24 17.5 C24.8 21.4 26.6 23.2 30.5 24 C26.6 24.8 24.8 26.6 24 30.5 C23.2 26.6 21.4 24.8 17.5 24 C21.4 23.2 23.2 21.4 24 17.5 Z"
        fill={`url(#${coreGrad})`}
        stroke="#4b3154"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <circle cx="24" cy="24" r="1.45" fill="#fffef4" />

      {/* 外侧迷你星光点缀 */}
      <path
        className="mewse-skill-charm-sparkle"
        d="M40.2 8.2 C40.55 9.8 40.9 10.15 42.5 10.5 C40.9 10.85 40.55 11.2 40.2 12.8 C39.85 11.2 39.5 10.85 37.9 10.5 C39.5 10.15 39.85 9.8 40.2 8.2 Z"
        fill="#fbe08a"
        stroke="#4b3154"
        strokeWidth="0.85"
        strokeLinejoin="round"
      />
      <circle
        className="mewse-skill-charm-sparkle mewse-skill-charm-sparkle--delay"
        cx="8.6"
        cy="10.4"
        r="1.25"
        fill="#d9b8fa"
      />
    </svg>
  );
}
