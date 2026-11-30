import { useSettingsStore } from '@/stores';
import type { ThemeId } from '@/types/ipc';

/**
 * 书架顶部留白与首次启动引导页的轻光影氛围风物层（纯装饰，绝不进入工作台写作画布）。
 * 仅使用极低透明度的单色光影渐变与 1px 细线：
 * - 书架页贴于顶栏分隔线之下，构图收束在左标题与右按钮之间的黄金留白带（x=440..790），零遮挡；
 * - 引导页从 76px 顶栏之下铺开并落在右侧空白区，避开调色板按钮与居中入口卡片。
 */
export function ThemePageBackdrop({ variant }: { variant: 'library' | 'onboarding' }) {
  const theme = useSettingsStore((state) => state.theme);

  if (variant === 'library') {
    return (
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 -z-[1] hidden h-[245px] overflow-hidden select-none md:block"
      >
        <svg
          key={theme}
          viewBox="0 0 1120 245"
          preserveAspectRatio="xMidYMin meet"
          className="mewse-backdrop-enter h-full w-full"
        >
          <PageMotif theme={theme} variant="library" />
        </svg>
      </div>
    );
  }

  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 -z-[1] hidden overflow-hidden select-none xl:block"
    >
      <svg
        key={theme}
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMaxYMin slice"
        className="mewse-backdrop-enter h-full w-full"
      >
        <g transform="translate(520, 0)">
          <PageMotif theme={theme} variant="onboarding" />
        </g>
      </svg>
    </div>
  );
}

/**
 * 主题切换器 3×2 小样卡片内的微缩氛围风物层（`viewBox="0 0 84 50"`）。
 * 避开卡片右上角点缀圆点（`x=70..78, y=6..14`）与中左文字条。
 */
export function ThemeSwatchMotif({ theme }: { theme: ThemeId }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 84 50"
      preserveAspectRatio="xMidYMid slice"
      className="pointer-events-none absolute inset-0 z-0 h-full w-full"
    >
      <SwatchMotif theme={theme} />
    </svg>
  );
}

function PageMotif({ theme, variant }: { theme: ThemeId; variant: 'library' | 'onboarding' }) {
  const opacityScale = variant === 'onboarding' ? 0.92 : 1;

  switch (theme) {
    case 'paper':
      return (
        <g opacity={opacityScale}>
          <defs>
            <radialGradient id="backdrop-paper-glow" cx="632" cy="48" r="240" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#c48a4c" stopOpacity="0.11" />
              <stop offset="65%" stopColor="#c48a4c" stopOpacity="0.03" />
              <stop offset="100%" stopColor="#c48a4c" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="backdrop-paper-hfade" x1="465" y1="0" x2="775" y2="0" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="var(--line-strong)" stopOpacity="0" />
              <stop offset="35%" stopColor="var(--line-strong)" stopOpacity="0.48" />
              <stop offset="82%" stopColor="var(--line-strong)" stopOpacity="0.48" />
              <stop offset="100%" stopColor="var(--line-strong)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="backdrop-paper-vfade" x1="0" y1="14" x2="0" y2="155" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="var(--line-strong)" stopOpacity="0.45" />
              <stop offset="70%" stopColor="var(--line-strong)" stopOpacity="0.18" />
              <stop offset="100%" stopColor="var(--line-strong)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="backdrop-paper-ribbon" x1="0" y1="0" x2="0" y2="100" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="var(--p-action)" stopOpacity="0.26" />
              <stop offset="100%" stopColor="var(--p-action)" stopOpacity="0.09" />
            </linearGradient>
          </defs>
          <circle cx="632" cy="48" r="240" fill="url(#backdrop-paper-glow)" />
          {/* 盲压感双层衬页细线框（收束于 x=465..775 黄金留白带） */}
          <path d="M 465 18 H 756" stroke="url(#backdrop-paper-hfade)" strokeWidth="1" fill="none" />
          <path d="M 756 18 V 145" stroke="url(#backdrop-paper-vfade)" strokeWidth="1" fill="none" />
          <path
            d="M 510 28 H 744"
            stroke="url(#backdrop-paper-hfade)"
            strokeWidth="0.8"
            strokeOpacity="0.6"
            fill="none"
          />
          <path
            d="M 744 28 V 126"
            stroke="url(#backdrop-paper-vfade)"
            strokeWidth="0.8"
            strokeOpacity="0.6"
            fill="none"
          />
          {/* 紧贴顶栏分隔线正下方（y=0）垂落的细线书签丝带 */}
          <path
            d="M 622 0 V 96 L 630 89 L 638 96 V 0"
            stroke="var(--p-action)"
            strokeOpacity="0.24"
            strokeWidth="1"
            fill="url(#backdrop-paper-ribbon)"
          />
          <path
            d="M 630 106 L 632.5 108.5 L 630 111 L 627.5 108.5 Z"
            fill="var(--p-action)"
            fillOpacity="0.26"
          />
        </g>
      );

    case 'white':
      return (
        <g opacity={opacityScale}>
          <defs>
            <linearGradient id="backdrop-white-pane" x1="0.85" y1="0" x2="0.18" y2="1">
              <stop offset="0%" stopColor="#6094cc" stopOpacity="0.085" />
              <stop offset="58%" stopColor="#6094cc" stopOpacity="0.036" />
              <stop offset="100%" stopColor="#6094cc" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="backdrop-white-edge" x1="1" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2f5d8c" stopOpacity="0.16" />
              <stop offset="68%" stopColor="#2f5d8c" stopOpacity="0.05" />
              <stop offset="100%" stopColor="#2f5d8c" stopOpacity="0" />
            </linearGradient>
          </defs>
          {/* 2×2 斜射窗棂柔光带，从顶栏之下（y=0）斜洒进黄金留白带 x=455..785 */}
          <polygon points="618,0 694,0 618,104 542,104" fill="url(#backdrop-white-pane)" />
          <polygon points="706,0 784,0 708,104 630,104" fill="url(#backdrop-white-pane)" />
          <polygon points="533,116 609,116 530,224 454,224" fill="url(#backdrop-white-pane)" />
          <polygon points="621,116 699,116 620,224 542,224" fill="url(#backdrop-white-pane)" />
          {/* 极细斜向窗影光边 */}
          <line x1="618" y1="0" x2="468" y2="205" stroke="url(#backdrop-white-edge)" strokeWidth="0.9" />
          <line x1="700" y1="0" x2="546" y2="210" stroke="url(#backdrop-white-edge)" strokeWidth="0.9" />
          <line x1="540" y1="110" x2="704" y2="110" stroke="url(#backdrop-white-edge)" strokeWidth="0.75" />
        </g>
      );

    case 'green':
      return (
        <g opacity={opacityScale}>
          <defs>
            <radialGradient id="backdrop-green-dapple-a" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#4e8a64" stopOpacity="0.085" />
              <stop offset="70%" stopColor="#4e8a64" stopOpacity="0.025" />
              <stop offset="100%" stopColor="#4e8a64" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="backdrop-green-dapple-b" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#8fc090" stopOpacity="0.095" />
              <stop offset="68%" stopColor="#8fc090" stopOpacity="0.03" />
              <stop offset="100%" stopColor="#8fc090" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="backdrop-green-stem" x1="725" y1="0" x2="515" y2="178" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="var(--p-action)" stopOpacity="0.26" />
              <stop offset="75%" stopColor="var(--p-action)" stopOpacity="0.12" />
              <stop offset="100%" stopColor="var(--p-action)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {/* 斑驳树影柔焦光斑（落于 x=475..765，完全避开两侧元素） */}
          <ellipse cx="645" cy="58" rx="92" ry="52" transform="rotate(-14 645 58)" fill="url(#backdrop-green-dapple-a)" />
          <ellipse cx="555" cy="108" rx="70" ry="44" transform="rotate(10 555 108)" fill="url(#backdrop-green-dapple-b)" />
          <ellipse cx="705" cy="136" rx="68" ry="44" transform="rotate(-18 705 136)" fill="url(#backdrop-green-dapple-b)" />
          <ellipse cx="615" cy="176" rx="66" ry="38" transform="rotate(8 615 176)" fill="url(#backdrop-green-dapple-a)" />
          {/* 从顶栏线下方（y=0, x=725）轻垂向左下的极简细弧枝条与三片单线叶脉 */}
          <path
            d="M 725 0 C 682 40 626 84 574 134 C 552 154 534 166 515 178"
            stroke="url(#backdrop-green-stem)"
            strokeWidth="0.95"
            fill="none"
          />
          <path
            d="M 672 46 C 646 32 622 36 610 54 C 632 64 654 60 672 46 Z"
            stroke="url(#backdrop-green-stem)"
            strokeWidth="0.9"
            fill="none"
          />
          <path
            d="M 634 82 C 646 102 644 124 626 135 C 614 118 618 96 634 82 Z"
            stroke="url(#backdrop-green-stem)"
            strokeWidth="0.9"
            fill="none"
          />
          <path
            d="M 574 134 C 552 114 528 112 514 126 C 534 138 556 140 574 134 Z"
            stroke="url(#backdrop-green-stem)"
            strokeWidth="0.9"
            fill="none"
          />
        </g>
      );

    case 'dark':
      return (
        <g opacity={opacityScale}>
          <defs>
            <radialGradient id="backdrop-dark-moon-glow" cx="632" cy="60" r="190" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#92c0eb" stopOpacity="0.13" />
              <stop offset="55%" stopColor="#78a9db" stopOpacity="0.04" />
              <stop offset="100%" stopColor="#78a9db" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="backdrop-dark-wave-fade" x1="445" y1="0" x2="795" y2="0" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#78a9db" stopOpacity="0" />
              <stop offset="22%" stopColor="#78a9db" stopOpacity="1" />
              <stop offset="78%" stopColor="#78a9db" stopOpacity="1" />
              <stop offset="100%" stopColor="#78a9db" stopOpacity="0" />
            </linearGradient>
          </defs>
          <circle cx="632" cy="60" r="190" fill="url(#backdrop-dark-moon-glow)" />
          {/* 一弯冷月弧与三枚微星 */}
          <path
            d="M 624 38 A 20 20 0 1 0 644 68 A 16 16 0 1 1 624 38 Z"
            stroke="#a8cef0"
            strokeOpacity="0.3"
            strokeWidth="1"
            fill="#92c0eb"
            fillOpacity="0.065"
          />
          <circle cx="566" cy="46" r="1.2" fill="#a8cef0" fillOpacity="0.28" />
          <circle cx="690" cy="36" r="1.1" fill="#a8cef0" fillOpacity="0.22" />
          <circle cx="712" cy="82" r="1.25" fill="#a8cef0" fillOpacity="0.24" />
          {/* 4 条极缓长波长月海波纹细线（x=445..795 左右渐隐） */}
          <path
            d="M 445 144 C 525 138 595 150 665 144 C 725 138 765 147 795 143"
            stroke="url(#backdrop-dark-wave-fade)"
            strokeOpacity="0.18"
            strokeWidth="1"
            fill="none"
          />
          <path
            d="M 455 162 C 535 168 605 156 675 162 C 730 168 768 159 795 163"
            stroke="url(#backdrop-dark-wave-fade)"
            strokeOpacity="0.14"
            strokeWidth="0.95"
            fill="none"
          />
          <path
            d="M 470 182 C 545 177 615 187 685 182 C 735 178 770 185 792 181"
            stroke="url(#backdrop-dark-wave-fade)"
            strokeOpacity="0.1"
            strokeWidth="0.9"
            fill="none"
          />
          <path
            d="M 488 202 C 558 206 625 198 692 202 C 740 205 768 200 788 202"
            stroke="url(#backdrop-dark-wave-fade)"
            strokeOpacity="0.065"
            strokeWidth="0.85"
            fill="none"
          />
        </g>
      );

    case 'rain':
      return (
        <g opacity={opacityScale}>
          <defs>
            <linearGradient id="backdrop-rain-cone" x1="0.5" y1="0" x2="0.5" y2="1">
              <stop offset="0%" stopColor="#d69e54" stopOpacity="0.12" />
              <stop offset="55%" stopColor="#d69e54" stopOpacity="0.045" />
              <stop offset="100%" stopColor="#d69e54" stopOpacity="0" />
            </linearGradient>
            <radialGradient id="backdrop-rain-bulb" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#e8c387" stopOpacity="0.18" />
              <stop offset="65%" stopColor="#d69e54" stopOpacity="0.045" />
              <stop offset="100%" stopColor="#d69e54" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="backdrop-rain-desk" x1="470" y1="0" x2="785" y2="0" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#d69e54" stopOpacity="0" />
              <stop offset="30%" stopColor="#d69e54" stopOpacity="0.16" />
              <stop offset="70%" stopColor="#d69e54" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#d69e54" stopOpacity="0" />
            </linearGradient>
          </defs>
          {/* 从顶栏线下自然垂落的台灯细吊线与极简灯罩（x=594..670） */}
          <polygon points="598,48 666,48 784,224 480,224" fill="url(#backdrop-rain-cone)" />
          <circle cx="632" cy="56" r="46" fill="url(#backdrop-rain-bulb)" />
          <line x1="632" y1="0" x2="632" y2="24" stroke="#d69e54" strokeOpacity="0.26" strokeWidth="1" />
          <path
            d="M 594 48 C 602 29 616 24 632 24 C 648 24 662 29 670 48 Z"
            stroke="#d69e54"
            strokeOpacity="0.28"
            strokeWidth="1"
            fill="#d69e54"
            fillOpacity="0.05"
          />
          {/* 书案微光水平线与暖色浮尘微点 */}
          <line x1="472" y1="196" x2="782" y2="196" stroke="url(#backdrop-rain-desk)" strokeWidth="1" />
          <line x1="510" y1="210" x2="746" y2="210" stroke="url(#backdrop-rain-desk)" strokeOpacity="0.65" strokeWidth="0.8" />
          <circle cx="586" cy="112" r="1.2" fill="#e4c189" fillOpacity="0.24" />
          <circle cx="668" cy="138" r="1.1" fill="#e4c189" fillOpacity="0.2" />
          <circle cx="614" cy="164" r="1.25" fill="#e4c189" fillOpacity="0.18" />
        </g>
      );

    case 'theater':
      return (
        <g opacity={opacityScale}>
          <defs>
            <radialGradient id="backdrop-theater-spot" cx="620" cy="0" r="240" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#b291cf" stopOpacity="0.1" />
              <stop offset="60%" stopColor="#b291cf" stopOpacity="0.032" />
              <stop offset="100%" stopColor="#b291cf" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="backdrop-theater-curtain" x1="0" y1="0" x2="0" y2="215" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#b291cf" stopOpacity="0.085" />
              <stop offset="65%" stopColor="#b291cf" stopOpacity="0.03" />
              <stop offset="100%" stopColor="#b291cf" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="backdrop-theater-line" x1="0" y1="0" x2="0" y2="205" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#b291cf" stopOpacity="0.26" />
              <stop offset="72%" stopColor="#b291cf" stopOpacity="0.1" />
              <stop offset="100%" stopColor="#b291cf" stopOpacity="0" />
            </linearGradient>
          </defs>
          <circle cx="620" cy="0" r="240" fill="url(#backdrop-theater-spot)" />
          {/* 丝绒帷幕柔和折褶弧影与细线（x=685..785，底端顺滑消融无裁切边） */}
          <path
            d="M 692 0 C 700 66 680 132 712 215 L 785 215 L 785 0 Z"
            fill="url(#backdrop-theater-curtain)"
          />
          <path d="M 685 0 C 694 64 676 128 706 202" stroke="url(#backdrop-theater-line)" strokeWidth="1" fill="none" />
          <path
            d="M 726 0 C 734 68 716 134 744 205"
            stroke="url(#backdrop-theater-line)"
            strokeOpacity="0.82"
            strokeWidth="0.95"
            fill="none"
          />
          <path
            d="M 762 0 C 768 70 752 138 776 205"
            stroke="url(#backdrop-theater-line)"
            strokeOpacity="0.65"
            strokeWidth="0.9"
            fill="none"
          />
          {/* 聚光侧四芒星饰 */}
          <path
            d="M 592 54 L 594.5 60 L 600.5 62.5 L 594.5 65 L 592 71 L 589.5 65 L 583.5 62.5 L 589.5 60 Z"
            fill="#cfb7e6"
            fillOpacity="0.24"
          />
        </g>
      );
  }
}

function SwatchMotif({ theme }: { theme: ThemeId }) {
  switch (theme) {
    case 'paper':
      return (
        <g>
          {/* 避开右上角 x=70..78 的点缀圆点，框线收在 x=63，书签在 x=54..59 */}
          <path d="M 38 6 H 64 V 34" stroke="#9c5638" strokeOpacity="0.22" strokeWidth="0.8" fill="none" />
          <path
            d="M 54 6 V 20 L 56.5 17.8 L 59 20 V 6"
            stroke="#9c5638"
            strokeOpacity="0.34"
            strokeWidth="0.75"
            fill="#9c5638"
            fillOpacity="0.14"
          />
        </g>
      );

    case 'white':
      return (
        <g>
          <defs>
            <linearGradient id="swatch-white-beam" x1="0.85" y1="0" x2="0.15" y2="1">
              <stop offset="0%" stopColor="#2f5d8c" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#2f5d8c" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <polygon points="36,0 52,0 32,50 16,50" fill="url(#swatch-white-beam)" />
          <polygon points="56,0 72,0 52,50 36,50" fill="url(#swatch-white-beam)" />
          <line x1="22" y1="24" x2="66" y2="24" stroke="#2f5d8c" strokeOpacity="0.12" strokeWidth="0.7" />
        </g>
      );

    case 'green':
      return (
        <g>
          <ellipse cx="52" cy="14" rx="14" ry="8" transform="rotate(-12 52 14)" fill="#2f6b55" fillOpacity="0.09" />
          <ellipse cx="64" cy="34" rx="11" ry="7" transform="rotate(14 64 34)" fill="#2f6b55" fillOpacity="0.07" />
          <path
            d="M 64 2 C 58 14 52 24 44 34"
            stroke="#2f6b55"
            strokeOpacity="0.24"
            strokeWidth="0.8"
            fill="none"
          />
          <path
            d="M 54 21 C 48 18 44 21 43 26 C 48 27 52 25 54 21 Z"
            stroke="#2f6b55"
            strokeOpacity="0.24"
            strokeWidth="0.75"
            fill="none"
          />
        </g>
      );

    case 'dark':
      return (
        <g>
          <path
            d="M 56 8 A 5.5 5.5 0 1 0 62 15.5 A 4.4 4.4 0 1 1 56 8 Z"
            stroke="#92c0eb"
            strokeOpacity="0.48"
            strokeWidth="0.75"
            fill="#92c0eb"
            fillOpacity="0.15"
          />
          <path
            d="M 8 41 C 28 38 48 44 76 41"
            stroke="#78a9db"
            strokeOpacity="0.32"
            strokeWidth="0.8"
            fill="none"
          />
          <path
            d="M 18 45.5 C 38 47.5 56 43.5 78 45.5"
            stroke="#78a9db"
            strokeOpacity="0.2"
            strokeWidth="0.75"
            fill="none"
          />
        </g>
      );

    case 'rain':
      return (
        <g>
          <defs>
            <linearGradient id="swatch-rain-cone" x1="0.5" y1="0" x2="0.5" y2="1">
              <stop offset="0%" stopColor="#d69e54" stopOpacity="0.26" />
              <stop offset="100%" stopColor="#d69e54" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <polygon points="50,10 64,10 78,48 36,48" fill="url(#swatch-rain-cone)" />
          <path
            d="M 49 10 C 51 6.5 63 6.5 65 10 Z"
            stroke="#e0bb84"
            strokeOpacity="0.45"
            strokeWidth="0.8"
            fill="#d69e54"
            fillOpacity="0.16"
          />
        </g>
      );

    case 'theater':
      return (
        <g>
          <path
            d="M 60 0 C 62 16 58 32 64 50"
            stroke="#c8a9df"
            strokeOpacity="0.28"
            strokeWidth="0.8"
            fill="none"
          />
          <path
            d="M 67 0 C 69 16 65 32 71 50"
            stroke="#c8a9df"
            strokeOpacity="0.2"
            strokeWidth="0.8"
            fill="none"
          />
          <path
            d="M 8 0 C 6 16 10 32 4 50"
            stroke="#c8a9df"
            strokeOpacity="0.16"
            strokeWidth="0.8"
            fill="none"
          />
        </g>
      );
  }
}
