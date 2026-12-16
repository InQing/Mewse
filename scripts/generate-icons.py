#!/usr/bin/env python3
"""生成 Mewse 应用图标（PNG + ICO + ICNS + Windows Store 方形资源）。

以 `scripts/mewse-icon.svg`（流金折页猫耳 M）为单一矢量源，使用 `rsvg-convert`
按每个目标尺寸直接从矢量原尺寸渲染抗锯齿透明 PNG，并以纯标准库打包
多分辨率 `icon.ico` 与 `icon.icns`，无需任何第三方 Python 包。

运行：`pnpm icons` 或 `python scripts/generate-icons.py`
"""

from __future__ import annotations

import os
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SVG_SOURCE = ROOT / "scripts" / "mewse-icon.svg"
ICON_DIR = ROOT / "src-tauri" / "icons"


def find_rsvg_convert() -> str:
    """定位 rsvg-convert 可执行文件（自动兼容 Windows MSYS2 路径）。"""
    for name in ("rsvg-convert", "rsvg-convert.exe"):
        found = shutil.which(name)
        if found:
            return found
    for candidate in (
        Path(r"C:\msys64\ucrt64\bin\rsvg-convert.exe"),
        Path(r"C:\msys64\mingw64\bin\rsvg-convert.exe"),
    ):
        if candidate.exists():
            return str(candidate)
    raise RuntimeError(
        "未找到 rsvg-convert，请确保已安装 librsvg（Windows 下位于 C:\\msys64\\ucrt64\\bin）"
    )


def render_svg_png(rsvg: str, svg_path: Path, size: int, out_png: Path) -> bytes:
    """用 rsvg-convert 将 SVG 直接渲染为 size×size 透明 PNG 并返回字节流。"""
    env = os.environ.copy()
    rsvg_dir = str(Path(rsvg).parent)
    if rsvg_dir not in env.get("PATH", ""):
        env["PATH"] = f"{rsvg_dir}{os.pathsep}{env.get('PATH', '')}"

    subprocess.run(
        [
            rsvg,
            "-w",
            str(size),
            "-h",
            str(size),
            str(svg_path),
            "-o",
            str(out_png),
        ],
        check=True,
        env=env,
    )
    return out_png.read_bytes()


def write_ico(path: Path, frames: list[tuple[int, bytes]]) -> None:
    """按 Windows PNG-in-ICO 规范写入多分辨率 .ico（支持 16–256px 无损 RGBA）。"""
    header = struct.pack("<HHH", 0, 1, len(frames))
    offset = 6 + 16 * len(frames)
    entries = bytearray()
    payload = bytearray()
    for size, png_bytes in frames:
        dim = 0 if size >= 256 else size
        entries += struct.pack(
            "<BBBBHHII",
            dim,
            dim,
            0,
            0,
            1,
            32,
            len(png_bytes),
            offset,
        )
        payload += png_bytes
        offset += len(png_bytes)
    path.write_bytes(header + entries + payload)


def write_icns(path: Path, chunks: list[tuple[bytes, bytes]]) -> None:
    """按 Apple ICNS 规范写入多分辨率 .icns（含 TOC 索引与 PNG 帧）。"""
    toc_entries = b"".join(
        struct.pack(">4sI", tag, len(data) + 8) for tag, data in chunks
    )
    toc_chunk = struct.pack(">4sI", b"TOC ", len(toc_entries) + 8) + toc_entries
    body = toc_chunk + b"".join(
        struct.pack(">4sI", tag, len(data) + 8) + data for tag, data in chunks
    )
    path.write_bytes(struct.pack(">4sI", b"icns", len(body) + 8) + body)


def main() -> None:
    if not SVG_SOURCE.exists():
        raise FileNotFoundError(f"缺少矢量源文件: {SVG_SOURCE}")

    rsvg = find_rsvg_convert()
    ICON_DIR.mkdir(parents=True, exist_ok=True)

    # 所有需要生成的独立分辨率缓存（避免同一尺寸重复调用 rsvg-convert）
    output_pngs = {
        "32x32.png": 32,
        "128x128.png": 128,
        "128x128@2x.png": 256,
        "icon.png": 512,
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
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    icns_spec = [
        (b"ic11", 32),   # 16@2x
        (b"ic12", 64),   # 32@2x
        (b"ic07", 128),  # 128x128
        (b"ic13", 256),  # 128@2x
        (b"ic08", 256),  # 256x256
        (b"ic14", 512),  # 256@2x
        (b"ic09", 512),  # 512x512
        (b"ic10", 1024), # 512@2x / 1024x1024
    ]

    needed_sizes = sorted(
        set(output_pngs.values())
        | set(ico_sizes)
        | {size for _, size in icns_spec}
    )

    rendered: dict[int, bytes] = {}
    with tempfile.TemporaryDirectory(prefix="mewse-icons-") as tmp_dir:
        tmp = Path(tmp_dir)
        for size in needed_sizes:
            rendered[size] = render_svg_png(
                rsvg, SVG_SOURCE, size, tmp / f"mewse-{size}.png"
            )

    for name, size in output_pngs.items():
        (ICON_DIR / name).write_bytes(rendered[size])
        print(f"written {name} ({size}px)")

    write_ico(ICON_DIR / "icon.ico", [(s, rendered[s]) for s in ico_sizes])
    print("written icon.ico")

    write_icns(ICON_DIR / "icon.icns", [(tag, rendered[s]) for tag, s in icns_spec])
    print("written icon.icns")

    print(f"全平台图标已从 {SVG_SOURCE.name} 输出到 {ICON_DIR}")


if __name__ == "__main__":
    main()
