#!/usr/bin/env python3
"""Generate launcher icons for the generated APK.

Usage: make_icon.py <input_image|-> <res_dir>

If input is "-", a default gradient "</>" icon is rendered.
Writes ic_launcher.png into mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}.
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

DENSITIES = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}
MASTER = 512
FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


def make_default_icon() -> Image.Image:
    # Diagonal gradient: indigo -> violet -> fuchsia (built small, upscaled smooth)
    w = h = 64
    grad = Image.new("RGB", (w, h))
    c1, c2, c3 = (79, 70, 229), (139, 92, 246), (217, 70, 239)
    px = grad.load()
    for y in range(h):
        for x in range(w):
            t = (x + y) / (w + h - 2)
            if t < 0.55:
                k = t / 0.55
                r = int(c1[0] + (c2[0] - c1[0]) * k)
                g = int(c1[1] + (c2[1] - c1[1]) * k)
                b = int(c1[2] + (c2[2] - c1[2]) * k)
            else:
                k = (t - 0.55) / 0.45
                r = int(c2[0] + (c3[0] - c2[0]) * k)
                g = int(c2[1] + (c3[1] - c2[1]) * k)
                b = int(c2[2] + (c3[2] - c2[2]) * k)
            px[x, y] = (r, g, b)
    grad = grad.resize((MASTER, MASTER), Image.BICUBIC)

    # Rounded-square mask
    mask = Image.new("L", (MASTER, MASTER), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, MASTER - 1, MASTER - 1], radius=int(MASTER * 0.22), fill=255
    )
    icon = Image.new("RGBA", (MASTER, MASTER), (0, 0, 0, 0))
    icon.paste(grad, (0, 0), mask)

    # "</>" glyph
    draw = ImageDraw.Draw(icon)
    font = None
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            font = ImageFont.truetype(path, int(MASTER * 0.34))
            break
    text = "</>"
    if font is not None:
        draw.text((MASTER / 2, MASTER / 2 - MASTER * 0.01), text, font=font, fill=(255, 255, 255, 255), anchor="mm")
    else:
        # Fallback: draw chevrons + slash manually
        lw = int(MASTER * 0.055)
        cx, cy, s = MASTER / 2, MASTER / 2, MASTER * 0.16
        draw.line([(cx - s, cy - s), (cx - 2 * s, cy), (cx - s, cy + s)], fill="white", width=lw, joint="curve")
        draw.line([(cx + s, cy - s), (cx + 2 * s, cy), (cx + s, cy + s)], fill="white", width=lw, joint="curve")
        draw.line([(cx + s * 0.55, cy - s * 1.1), (cx - s * 0.55, cy + s * 1.1)], fill="white", width=lw)
    return icon


def make_custom_icon(input_path: str) -> Image.Image:
    img = Image.open(input_path)
    w, h = img.size
    if w * h > 40_000_000:
        raise ValueError("image is too large (max 40 megapixels)")
    img = img.convert("RGBA")
    side = min(w, h)
    left = (w - side) // 2
    top = (h - side) // 2
    img = img.crop((left, top, left + side, top + side))
    return img.resize((MASTER, MASTER), Image.LANCZOS)


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: make_icon.py <input|-> <res_dir>", file=sys.stderr)
        return 2
    src, res_dir = sys.argv[1], sys.argv[2]
    try:
        master = make_default_icon() if src == "-" else make_custom_icon(src)
    except Exception as exc:
        print(f"icon error: {exc}", file=sys.stderr)
        return 1
    for density, size in DENSITIES.items():
        d = os.path.join(res_dir, f"mipmap-{density}")
        os.makedirs(d, exist_ok=True)
        out = master.resize((size, size), Image.LANCZOS)
        out.save(os.path.join(d, "ic_launcher.png"), "PNG", optimize=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
