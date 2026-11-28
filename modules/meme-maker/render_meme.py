#!/usr/bin/env python3
"""Lightweight QQ avatar meme generator inspired by MeetWq/meme-generator.
Uses Pillow + wqy-microhei CJK font to render crisp animated GIFs and static PNGs.
Usage: render_meme.py <template> <avatar_path> <out_path> [extra_text]
"""
import math
import os
import sys
from PIL import Image, ImageDraw, ImageFont, ImageOps

FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]

ALIASES = {
    "敲打": "bonk", "锤": "bonk", "bonk": "bonk",
    "摸头": "pet", "rua": "pet", "pet": "pet",
    "旋转": "spin", "转圈": "spin", "spin": "spin",
    "丢出去": "throw", "扔": "throw", "throw": "throw",
    "爬": "crawl", "crawl": "crawl",
    "垃圾桶": "trash", "trash": "trash",
    "逮捕": "arrest", "抓起来": "arrest", "arrest": "arrest",
    "膜拜": "worship", "worship": "worship",
    "问号": "question", "question": "question",
    "禁止": "forbid", "forbid": "forbid",
    "嫌弃": "disgust", "disgust": "disgust",
    "举牌": "sign", "sign": "sign",
}

GIF_TEMPLATES = {"bonk", "pet", "spin", "throw", "crawl"}


def find_font_path():
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            return p
    return None


def load_font(size):
    p = find_font_path()
    if p:
        try:
            return ImageFont.truetype(p, size)
        except Exception:
            pass
    return ImageFont.load_default()


def circle_avatar(img, size, border=0, border_color=(255, 255, 255, 255)):
    im = ImageOps.fit(img.convert("RGBA"), (size, size), Image.Resampling.LANCZOS)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(im, (0, 0), mask)
    if border > 0:
        canvas = Image.new("RGBA", (size + border * 2, size + border * 2), (0, 0, 0, 0))
        d = ImageDraw.Draw(canvas)
        d.ellipse((0, 0, size + border * 2 - 1, size + border * 2 - 1), fill=border_color)
        canvas.paste(out, (border, border), out)
        return canvas
    return out


def draw_centered_text(draw, xy, text, font, fill=(30, 30, 30, 255), stroke_width=2, stroke_fill=(255, 255, 255, 255)):
    cx, cy = xy
    bbox = draw.textbbox((0, 0), text, font=font, stroke_width=stroke_width)
    w = bbox[2] - bbox[0]
    h = bbox[3] - bbox[1]
    draw.text((cx - w / 2, cy - h / 2), text, font=font, fill=fill, stroke_width=stroke_width, stroke_fill=stroke_fill)


def wrap_cjk(text, max_chars_per_line=7):
    text = text.strip()
    if not text:
        return []
    lines = []
    for raw in text.splitlines():
        cur = ""
        for ch in raw:
            cur += ch
            if len(cur) >= max_chars_per_line:
                lines.append(cur)
                cur = ""
        if cur:
            lines.append(cur)
    return lines[:5]


def save_gif(frames, out_path, duration=75):
    pal_frames = [f.convert("RGB").quantize(colors=256, method=Image.Quantize.MEDIANCUT) for f in frames]
    pal_frames[0].save(
        out_path,
        format="GIF",
        save_all=True,
        append_images=pal_frames[1:],
        duration=duration,
        loop=0,
        optimize=False,
    )


def make_bonk(avatar, text):
    W, H = 320, 320
    sq = ImageOps.fit(avatar.convert("RGBA"), (150, 150), Image.Resampling.LANCZOS)
    font = load_font(28)
    label = (text or "敲醒你！").strip()[:12]
    frames = []
    # (squash_y, hammer_angle, hit)
    steps = [
        (1.00, -45, False),
        (1.00, -25, False),
        (0.62, 18, True),
        (0.55, 24, True),
        (0.82, -5, False),
        (1.05, -35, False),
    ]
    for sy, ang, hit in steps:
        bg = Image.new("RGBA", (W, H), (255, 250, 242, 255))
        d = ImageDraw.Draw(bg)
        aw = int(146 * (1.0 + (1.0 - sy) * 0.45))
        ah = max(55, int(146 * sy))
        av = circle_avatar(sq, 146, border=4, border_color=(60, 60, 60, 255)).resize((aw, ah), Image.Resampling.LANCZOS)
        ax = 96 - aw // 2 + 20
        ay = 252 - ah
        bg.paste(av, (ax, ay), av)

        # Draw wooden bonk mallet on an overlay and rotate
        mallet = Image.new("RGBA", (220, 220), (0, 0, 0, 0))
        md = ImageDraw.Draw(mallet)
        # handle
        md.rounded_rectangle((110, 95, 205, 118), radius=8, fill=(198, 142, 82, 255), outline=(92, 58, 28, 255), width=3)
        # mallet head
        md.rounded_rectangle((62, 55, 122, 145), radius=14, fill=(235, 178, 92, 255), outline=(92, 58, 28, 255), width=4)
        md.ellipse((74, 70, 110, 130), fill=(252, 212, 132, 255))
        rot = mallet.rotate(-ang, resample=Image.Resampling.BICUBIC, expand=False)
        bg.paste(rot, (98, 12), rot)

        if hit:
            # Red impact star lines
            for deg in (-150, -120, -90, -60, -30):
                r1, r2 = 34, 62
                cx, cy = 128, ay + 12
                x1, y1 = cx + r1 * math.cos(math.radians(deg)), cy + r1 * math.sin(math.radians(deg))
                x2, y2 = cx + r2 * math.cos(math.radians(deg)), cy + r2 * math.sin(math.radians(deg))
                d.line((x1, y1, x2, y2), fill=(235, 64, 52, 255), width=5)
            draw_centered_text(d, (160, 40), "BONK!!", load_font(34), fill=(225, 45, 45, 255), stroke_width=3)

        draw_centered_text(d, (W // 2, H - 28), label, font, fill=(45, 35, 30, 255), stroke_width=3)
        frames.append(bg)
    return frames, 80


def make_pet(avatar, text):
    W, H = 260, 260
    sq = ImageOps.fit(avatar.convert("RGBA"), (150, 150), Image.Resampling.LANCZOS)
    font = load_font(22)
    label = (text or "乖 摸摸头").strip()[:12]
    frames = []
    squishes = [(1.0, 1.0, 0), (1.08, 0.88, 12), (1.16, 0.78, 20), (1.10, 0.86, 14), (0.98, 1.03, 4)]
    for sx, sy, hy in squishes:
        bg = Image.new("RGBA", (W, H), (255, 245, 248, 255))
        d = ImageDraw.Draw(bg)
        aw, ah = int(144 * sx), int(144 * sy)
        av = circle_avatar(sq, 144, border=4, border_color=(255, 175, 195, 255)).resize((aw, ah), Image.Resampling.LANCZOS)
        ax = (W - aw) // 2
        ay = 212 - ah
        bg.paste(av, (ax, ay), av)

        # Cute cartoon petting hand above head
        hx, hy_pos = W // 2 - 48, 18 + hy
        d.rounded_rectangle((hx, hy_pos + 16, hx + 96, hy_pos + 52), radius=20, fill=(255, 224, 196, 255), outline=(145, 92, 72, 255), width=3)
        for fx in (hx + 16, hx + 38, hx + 60, hx + 78):
            d.line((fx, hy_pos + 36, fx, hy_pos + 50), fill=(145, 92, 72, 255), width=2)
        # Cute little sparkle
        d.text((W - 44, 34 + hy // 2), "♥", font=load_font(24), fill=(255, 105, 145, 255))
        draw_centered_text(d, (W // 2, H - 22), label, font, fill=(170, 55, 95, 255), stroke_width=2)
        frames.append(bg)
    return frames, 70


def make_spin(avatar, text):
    W, H = 260, 260
    circ = circle_avatar(avatar, 180, border=5, border_color=(70, 140, 245, 255))
    font = load_font(22)
    label = (text or "原地起飞").strip()[:12]
    frames = []
    for i in range(12):
        bg = Image.new("RGBA", (W, H), (242, 248, 255, 255))
        d = ImageDraw.Draw(bg)
        rot = circ.rotate(-i * 30, resample=Image.Resampling.BICUBIC)
        bg.paste(rot, ((W - rot.width) // 2, 18), rot)
        if label:
            draw_centered_text(d, (W // 2, H - 24), label, font, fill=(35, 70, 140, 255), stroke_width=2)
        frames.append(bg)
    return frames, 55


def make_throw(avatar, text):
    W, H = 320, 240
    circ = circle_avatar(avatar, 120, border=4, border_color=(80, 80, 80, 255))
    font = load_font(24)
    label = (text or "给我飞出去！").strip()[:12]
    frames = []
    for i in range(8):
        t = i / 7.0
        bg = Image.new("RGBA", (W, H), (232, 246, 255, 255))
        d = ImageDraw.Draw(bg)
        # sky & horizon
        d.rectangle((0, 178, W, H), fill=(195, 232, 175, 255))
        # trajectory arc
        size = max(24, int(116 * (1.0 - 0.72 * t)))
        x = int(20 + 250 * t)
        y = int(120 - 95 * math.sin(math.pi * t) - 18 * t)
        # motion streaks
        for s in range(1, 4):
            sx = x - s * 16
            sy = y + s * 6
            d.line((sx, sy + size // 2, sx - 18, sy + size // 2 + 5), fill=(130, 175, 225, 255), width=3)
        av = circ.resize((size, size), Image.Resampling.LANCZOS).rotate(-i * 55, resample=Image.Resampling.BICUBIC)
        bg.paste(av, (x - size // 2, y), av)
        draw_centered_text(d, (W // 2, H - 24), label, font, fill=(40, 55, 80, 255), stroke_width=2)
        frames.append(bg)
    return frames, 75


def make_crawl(avatar, text):
    W, H = 320, 220
    circ = circle_avatar(avatar, 110, border=3, border_color=(70, 70, 70, 255))
    font = load_font(26)
    label = (text or "给爷爬").strip()[:12]
    frames = []
    for i in range(6):
        bg = Image.new("RGBA", (W, H), (252, 248, 240, 255))
        d = ImageDraw.Draw(bg)
        d.line((15, 165, W - 15, 165), fill=(160, 145, 125, 255), width=4)
        dx = 175 - i * 24
        dy = 52 + (6 if i % 2 == 0 else -4)
        tilt = 12 if i % 2 == 0 else -10
        av = circ.rotate(tilt, resample=Image.Resampling.BICUBIC)
        bg.paste(av, (dx, dy), av)
        # dust puffs behind
        for p in range(3):
            px = dx + 108 + p * 18 + (i % 2) * 5
            py = 140 - p * 8
            r = 12 - p * 2
            d.ellipse((px - r, py - r, px + r, py + r), fill=(215, 208, 198, 255))
        draw_centered_text(d, (W // 2, H - 24), label, font, fill=(55, 40, 35, 255), stroke_width=3)
        frames.append(bg)
    return frames, 85


def make_trash(avatar, text):
    W, H = 360, 390
    bg = Image.new("RGBA", (W, H), (248, 250, 252, 255))
    d = ImageDraw.Draw(bg)
    # Tilted trash lid behind
    d.polygon([(70, 92), (248, 52), (258, 78), (80, 118)], fill=(120, 134, 150, 255), outline=(55, 65, 78, 255))
    d.rounded_rectangle((140, 52, 188, 72), radius=6, fill=(100, 112, 126, 255), outline=(55, 65, 78, 255), width=3)
    # Avatar peeking out of bin
    av = circle_avatar(avatar, 154, border=4, border_color=(255, 255, 255, 255))
    bg.paste(av, (W // 2 - 81, 86), av)
    # Bin front body (trapezoid)
    d.polygon([(86, 174), (274, 174), (252, 326), (108, 326)], fill=(142, 158, 176, 255), outline=(55, 65, 78, 255))
    d.rounded_rectangle((76, 162, 284, 184), radius=8, fill=(116, 132, 150, 255), outline=(55, 65, 78, 255), width=3)
    for rx in (134, 180, 226):
        d.line((rx, 198, rx, 308), fill=(95, 108, 124, 255), width=6)
    draw_centered_text(d, (W // 2, 252), "不可回收", load_font(22), fill=(255, 255, 255, 255), stroke_width=2, stroke_fill=(55, 65, 78, 255))
    label = (text or "精准分类完毕").strip()[:14]
    draw_centered_text(d, (W // 2, 358), label, load_font(28), fill=(40, 45, 55, 255), stroke_width=3)
    return bg


def make_arrest(avatar, text):
    W, H = 360, 410
    bg = Image.new("RGBA", (W, H), (242, 244, 248, 255))
    d = ImageDraw.Draw(bg)
    # Height chart stripes
    for y in range(25, 330, 30):
        d.line((20, y, W - 20, y), fill=(205, 212, 224, 255), width=2)
        d.text((24, y - 14), f"{200 - (y - 25) // 2}", font=load_font(12), fill=(130, 140, 155, 255))
    av = ImageOps.fit(avatar.convert("RGBA"), (190, 190), Image.Resampling.LANCZOS)
    bg.paste(av, ((W - 190) // 2, 58), av)
    d.rectangle(((W - 190) // 2, 58, (W + 190) // 2, 248), outline=(50, 55, 65, 255), width=4)
    # Prison bars
    for bx in range(44, W - 30, 54):
        d.rectangle((bx, 0, bx + 9, 340), fill=(52, 58, 68, 195))
    # Mugshot placard
    d.rounded_rectangle((62, 260, W - 62, 332), radius=8, fill=(28, 32, 40, 255), outline=(230, 230, 230, 255), width=3)
    draw_centered_text(d, (W // 2, 282), "CASE #2026-ACG", load_font(16), fill=(200, 210, 225, 255), stroke_width=0)
    label = (text or "已抓捕归案").strip()[:12]
    draw_centered_text(d, (W // 2, 309), label, load_font(24), fill=(255, 220, 90, 255), stroke_width=0)
    draw_centered_text(d, (W // 2, 372), "警察叔叔就是这个人！", load_font(24), fill=(195, 35, 35, 255), stroke_width=2)
    return bg


def make_worship(avatar, text):
    W, H = 360, 390
    bg = Image.new("RGBA", (W, H), (255, 249, 228, 255))
    d = ImageDraw.Draw(bg)
    cx, cy = W // 2, 165
    # Golden rays
    for deg in range(0, 360, 20):
        a1 = math.radians(deg)
        a2 = math.radians(deg + 9)
        pts = [
            (cx, cy),
            (cx + 240 * math.cos(a1), cy + 240 * math.sin(a1)),
            (cx + 240 * math.cos(a2), cy + 240 * math.sin(a2)),
        ]
        d.polygon(pts, fill=(255, 228, 130, 255))
    d.ellipse((cx - 102, cy - 102, cx + 102, cy + 102), fill=(255, 205, 65, 255), outline=(218, 145, 20, 255), width=5)
    av = circle_avatar(avatar, 176, border=4, border_color=(255, 255, 255, 255))
    bg.paste(av, (cx - 92, cy - 92), av)
    # Banner
    d.rounded_rectangle((36, 308, W - 36, 366), radius=14, fill=(196, 36, 36, 255), outline=(245, 195, 65, 255), width=4)
    label = (text or "大佬受我一拜").strip()[:12]
    draw_centered_text(d, (W // 2, 337), label, load_font(28), fill=(255, 232, 128, 255), stroke_width=1, stroke_fill=(120, 20, 20, 255))
    return bg


def make_question(avatar, text):
    W, H = 360, 380
    bg = Image.new("RGBA", (W, H), (248, 248, 252, 255))
    d = ImageDraw.Draw(bg)
    av = circle_avatar(avatar, 186, border=5, border_color=(55, 55, 65, 255)).rotate(8, resample=Image.Resampling.BICUBIC)
    bg.paste(av, ((W - av.width) // 2, 92), av)
    draw_centered_text(d, (72, 72), "?", load_font(62), fill=(235, 62, 72, 255), stroke_width=4)
    draw_centered_text(d, (180, 46), "?", load_font(72), fill=(48, 125, 235, 255), stroke_width=4)
    draw_centered_text(d, (288, 78), "?", load_font(58), fill=(245, 165, 35, 255), stroke_width=4)
    label = (text or "你礼貌吗？？？").strip()[:14]
    draw_centered_text(d, (W // 2, 336), label, load_font(28), fill=(35, 35, 45, 255), stroke_width=3)
    return bg


def make_forbid(avatar, text):
    W, H = 340, 380
    bg = Image.new("RGBA", (W, H), (255, 255, 255, 255))
    d = ImageDraw.Draw(bg)
    av = circle_avatar(avatar, 224)
    bg.paste(av, ((W - 224) // 2, 38), av)
    # Red prohibition ring and diagonal slash
    cx, cy, r = W // 2, 150, 122
    d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=(222, 32, 38, 255), width=22)
    d.line((cx - 86, cy - 86, cx + 86, cy + 86), fill=(222, 32, 38, 255), width=22)
    label = (text or "禁止发癫").strip()[:14]
    draw_centered_text(d, (W // 2, 328), label, load_font(30), fill=(210, 28, 34, 255), stroke_width=3)
    return bg


def make_disgust(avatar, text):
    W, H = 380, 400
    bg = Image.new("RGBA", (W, H), (235, 238, 246, 255))
    d = ImageDraw.Draw(bg)
    # Manga gloom vertical lines at top
    for x in range(16, W - 16, 14):
        ln = 45 + (x * 13) % 55
        d.line((x, 0, x, ln), fill=(110, 118, 145, 255), width=3)
    av = ImageOps.fit(avatar.convert("RGBA"), (210, 210), Image.Resampling.LANCZOS)
    bg.paste(av, ((W - 210) // 2, 92), av)
    d.rectangle(((W - 210) // 2, 92, (W + 210) // 2, 302), outline=(65, 70, 88, 255), width=5)
    label = (text or "切 真是受不了").strip()[:14]
    draw_centered_text(d, (W // 2, 350), label, load_font(28), fill=(48, 52, 68, 255), stroke_width=3)
    return bg


def make_sign(avatar, text):
    W, H = 400, 380
    bg = Image.new("RGBA", (W, H), (255, 248, 236, 255))
    d = ImageDraw.Draw(bg)
    # Avatar peeking at top
    av = circle_avatar(avatar, 126, border=4, border_color=(255, 160, 115, 255))
    bg.paste(av, ((W - av.width) // 2, 14), av)
    # Wooden stick + cream board
    d.rectangle((W // 2 - 12, 320, W // 2 + 12, 376), fill=(185, 130, 78, 255), outline=(110, 72, 38, 255), width=3)
    d.rounded_rectangle((36, 126, W - 36, 330), radius=16, fill=(255, 255, 250, 255), outline=(228, 122, 68, 255), width=6)
    # Little hands holding top edge of board
    d.ellipse((104, 114, 138, 142), fill=(255, 224, 198, 255), outline=(140, 88, 65, 255), width=3)
    d.ellipse((W - 138, 114, W - 104, 142), fill=(255, 224, 198, 255), outline=(140, 88, 65, 255), width=3)

    content = (text or "今晚别熬夜").strip()[:35]
    lines = wrap_cjk(content, max_chars_per_line=8)
    fsize = 36 if len(lines) <= 2 else (30 if len(lines) == 3 else 24)
    font = load_font(fsize)
    line_h = fsize + 10
    total_h = len(lines) * line_h
    start_y = 228 - total_h // 2 + line_h // 2
    for idx, ln in enumerate(lines):
        draw_centered_text(d, (W // 2, start_y + idx * line_h), ln, font, fill=(45, 35, 30, 255), stroke_width=0)
    return bg


def main():
    if len(sys.argv) < 4:
        print("Usage: render_meme.py <template> <avatar_path> <out_path> [extra_text]", file=sys.stderr)
        sys.exit(2)
    raw_tpl = sys.argv[1].strip().lower()
    tpl = ALIASES.get(raw_tpl) or ALIASES.get(sys.argv[1].strip())
    if not tpl:
        print(f"Unknown template: {raw_tpl}", file=sys.stderr)
        sys.exit(3)

    avatar_path = sys.argv[2]
    out_path = sys.argv[3]
    extra_text = sys.argv[4] if len(sys.argv) > 4 else ""

    avatar = Image.open(avatar_path).convert("RGBA")

    if tpl in GIF_TEMPLATES:
        fn = {
            "bonk": make_bonk,
            "pet": make_pet,
            "spin": make_spin,
            "throw": make_throw,
            "crawl": make_crawl,
        }[tpl]
        frames, dur = fn(avatar, extra_text)
        save_gif(frames, out_path, duration=dur)
    else:
        fn = {
            "trash": make_trash,
            "arrest": make_arrest,
            "worship": make_worship,
            "question": make_question,
            "forbid": make_forbid,
            "disgust": make_disgust,
            "sign": make_sign,
        }[tpl]
        img = fn(avatar, extra_text)
        img.convert("RGB").save(out_path, format="PNG", optimize=True)

    print(f"OK {tpl} {os.path.getsize(out_path)}")


if __name__ == "__main__":
    main()
