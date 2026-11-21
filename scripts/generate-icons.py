#!/usr/bin/env python3
"""生成 Mewse 应用图标（PNG + ICO + ICNS）。

造型：鼠尾草绿圆角底板 + 三道奶油色书脊竖线（倾斜 -4°），
与界面上 `Brand` 组件的 `.brand-symbol` 保持同一视觉语言。
运行：`python scripts/generate-icons.py`
"""

from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ICON_DIR = ROOT / "src-tauri" / "icons"

SAGE = (82, 108, 90, 255)  # --p-action #526c5a
CREAM = (251, 250, 245, 255)  # --paper  #fbfaf5

S = 1024  # 基准画布
SUPERSAMPLE = 4  # 先放大绘制再缩小，得到平滑边缘


def rounded_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def draw_symbol(size: int) -> Image.Image:
    """以 size×size 画布绘制图标（含透明留白与圆角底板）。"""
    canvas = size * SUPERSAMPLE
    image = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))

    # 底板：四周留 6% 透明边距，圆角约 22%，符合各平台图标的视觉重量。
    inset = round(canvas * 0.06)
    plate = rounded_mask(canvas - inset * 2, round(canvas * 0.22))
    plate_img = Image.new("RGBA", (canvas - inset * 2, canvas - inset * 2), SAGE)
    image.paste(plate_img, (inset, inset), plate)

    # 书脊三线：整体倾斜 -4°，从下往上递增高度的柱状条形。
    layer = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    bar_w = canvas * 0.072
    gap = canvas * 0.038
    heights = (0.26, 0.36, 0.20)  # 相对画布高度，与界面 Brand 三笔一致
    total_w = bar_w * 3 + gap * 2
    start_x = (canvas - total_w) / 2
    baseline = canvas * 0.655
    for index, ratio in enumerate(heights):
        x0 = start_x + index * (bar_w + gap)
        h = canvas * ratio
        d.rounded_rectangle(
            (x0, baseline - h, x0 + bar_w, baseline),
            radius=bar_w / 2,
            fill=CREAM,
        )

    layer = layer.rotate(-4, resample=Image.BICUBIC, center=(canvas / 2, canvas / 2))
    image = Image.alpha_composite(image, layer)

    return image.resize((size, size), Image.LANCZOS)


def main() -> None:
    ICON_DIR.mkdir(parents=True, exist_ok=True)
    master = draw_symbol(S)

    png_sizes = {
        "32x32.png": 32,
        "128x128.png": 128,
        "128x128@2x.png": 256,
        "icon.png": 512,
    }
    for name, size in png_sizes.items():
        master.resize((size, size), Image.LANCZOS).save(ICON_DIR / name)
        print(f"written {name} ({size}px)")

    # Windows .ico：多尺寸打包，保证任务栏/资源管理器/Alt-Tab 都清晰。
    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    master.save(ICON_DIR / "icon.ico", format="ICO", sizes=ico_sizes)
    print("written icon.ico")

    # macOS .icns：Pillow 直接写入多分辨率。
    try:
        master.save(ICON_DIR / "icon.icns", format="ICNS")
        print("written icon.icns")
    except Exception as exc:  # pragma: no cover - 仅当 Pillow 缺少 ICNS 支持
        print(f"skip icon.icns: {exc}")

    # Windows Store / MSIX 需要的方形 Logo 资源，顺带生成以免后续打包缺图。
    store_sizes = {
        "Square30x30Logo.png": 30,
        "Square44x44Logo.png": 44,
        "Square71x71Logo.png": 71,
        "Square89x89Logo.png": 89,
        "Square107x107Logo.png": 107,
        "Square142x142Logo.png": 142,
        "Square150x150Logo.png": 150,
        "Square284x284Logo.png": 284,
        "Square310x310Logo.png": 310,
        "StoreLogo.png": 50,
    }
    for name, size in store_sizes.items():
        master.resize((size, size), Image.LANCZOS).save(ICON_DIR / name)

    print(f"图标已输出到 {ICON_DIR}")


if __name__ == "__main__":
    main()
    _ = math  # 保留 math 以便后续调整旋转角算法
