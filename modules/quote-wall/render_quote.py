#!/usr/bin/env python3
"""Make-it-a-Quote dark cinematic poster renderer (800x420 PNG).
Usage: render_quote.py <avatar_path> <out_path> <quote_text> <author_name> [date_str]
"""
import os
import sys
from PIL import Image, ImageDraw, ImageEnhance, ImageFont, ImageOps

FONT_PATHS = [
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


def load_font(size):
    for p in FONT_PATHS:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


def wrap_text(draw, text, font, max_w, max_lines=6):
    lines = []
    for para in text.strip().splitlines():
        cur = ""
        for ch in para:
            test = cur + ch
            if draw.textlength(test, font=font) <= max_w:
                cur = test
            else:
                if cur:
                    lines.append(cur)
                cur = ch
                if len(lines) >= max_lines:
                    break
        if cur and len(lines) < max_lines:
            lines.append(cur)
        if len(lines) >= max_lines:
            break
    return lines[:max_lines]


def render_quote(avatar_path, out_path, quote_text, author_name, date_str=""):
    W, H = 840, 420
    BG = (11, 12, 16)
    canvas = Image.new("RGBA", (W, H), (*BG, 255))

    # Left monochrome avatar with smooth horizontal fade into pure dark background
    av_w = 420
    av = ImageOps.fit(Image.open(avatar_path).convert("RGB"), (av_w, H), Image.Resampling.LANCZOS)
    av = ImageOps.grayscale(av).convert("RGB")
    av = ImageEnhance.Contrast(av).enhance(1.18)
    av = ImageEnhance.Brightness(av).enhance(0.92)
    av = av.convert("RGBA")

    # Build horizontal gradient alpha mask (100% left -> 0% right)
    mask = Image.new("L", (av_w, H), 255)
    md = ImageDraw.Draw(mask)
    fade_start = int(av_w * 0.28)
    for x in range(fade_start, av_w):
        t = (x - fade_start) / float(av_w - fade_start)
        alpha = int(255 * ((1.0 - t) ** 1.65))
        md.line([(x, 0), (x, H)], fill=alpha)
    av.putalpha(mask)
    canvas.alpha_composite(av, (0, 0))

    d = ImageDraw.Draw(canvas)
    # Subtle big decorative quotation mark
    d.text((345, 22), "“", font=load_font(120), fill=(255, 255, 255, 26))

    # Right text area
    text_left = 365
    text_right = W - 44
    max_w = text_right - text_left
    q = quote_text.strip()
    if len(q) > 110:
        q = q[:107] + "..."

    # Pick adaptive font size based on length
    for fsize in (36, 32, 28, 24, 21):
        font = load_font(fsize)
        lines = wrap_text(d, q, font, max_w, max_lines=6)
        line_h = int(fsize * 1.42)
        if len(lines) * line_h <= 250:
            break

    total_h = len(lines) * line_h
    start_y = max(56, (H - 85 - total_h) // 2 + 12)
    cx = (text_left + text_right) // 2

    for i, ln in enumerate(lines):
        w = d.textlength(ln, font=font)
        d.text((cx - w / 2, start_y + i * line_h), ln, font=font, fill=(246, 248, 252, 255))

    # Author attribution line
    author_font = load_font(22)
    author_str = f"—— {author_name.strip()[:18]}"
    aw = d.textlength(author_str, font=author_font)
    ay = min(H - 68, start_y + total_h + 26)
    d.text((cx - aw / 2, ay), author_str, font=author_font, fill=(178, 184, 198, 255))

    # Subtle watermark at bottom right
    wm = f"入典语录 · {date_str}" if date_str else "入典语录"
    wm_font = load_font(14)
    wm_w = d.textlength(wm, font=wm_font)
    d.text((W - wm_w - 24, H - 28), wm, font=wm_font, fill=(105, 112, 128, 255))

    # Thin elegant border line
    d.rectangle((0, 0, W - 1, H - 1), outline=(42, 46, 58, 255), width=2)

    canvas.convert("RGB").save(out_path, format="PNG", optimize=True)
    print(f"OK {os.path.getsize(out_path)}")


if __name__ == "__main__":
    if len(sys.argv) < 5:
        print("Usage: render_quote.py <avatar_path> <out_path> <quote_text> <author_name> [date_str]", file=sys.stderr)
        sys.exit(2)
    render_quote(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5] if len(sys.argv) > 5 else "")
