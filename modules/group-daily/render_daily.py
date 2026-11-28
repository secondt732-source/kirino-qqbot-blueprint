#!/usr/bin/env python3
"""Render Kirino-themed QQ Group Daily Report + WordCloud Poster (PNG).
Usage: render_daily.py <payload_json_path> <out_png_path>
"""
import json
import os
import re
import sys
import jieba
from PIL import Image, ImageDraw, ImageFont, ImageOps
from wordcloud import WordCloud

FONT_PATH = "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc"
STOPWORDS = {
    "的", "了", "是", "我", "你", "他", "她", "它", "们", "在", "就", "都", "也", "和", "有",
    "不", "这", "那", "啊", "吧", "呢", "吗", "嘛", "哈", "哈哈", "哈哈哈", "哈哈哈哈",
    "一个", "什么", "怎么", "就是", "还是", "但是", "可以", "没有", "不是", "这个", "那个",
    "感觉", "真的", "现在", "今天", "其实", "应该", "觉得", "可能", "已经", "一下", "一点",
    "出来", "时候", "因为", "所以", "如果", "虽然", "不过", "然后", "或者", "图片", "表情",
    "表情包", "语音", "回复", "引用", "转发", "消息", "撤回", "文件", "视频", "分享",
    "https", "http", "www", "com", "cn", "bot", "kirino", "桐乃",
}


def load_font(size):
    try:
        return ImageFont.truetype(FONT_PATH, size)
    except Exception:
        return ImageFont.load_default()


def circle_avatar(path, size):
    if path and os.path.exists(path):
        im = ImageOps.fit(Image.open(path).convert("RGBA"), (size, size), Image.Resampling.LANCZOS)
    else:
        im = Image.new("RGBA", (size, size), (235, 160, 120, 255))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(im, (0, 0), mask)
    return out


def wrap_lines(draw, text, font, max_w, max_lines=3):
    lines = []
    cur = ""
    for ch in str(text or "").replace("\n", " "):
        if draw.textlength(cur + ch, font=font) <= max_w:
            cur += ch
        else:
            if cur:
                lines.append(cur)
            cur = ch
            if len(lines) >= max_lines:
                break
    if cur and len(lines) < max_lines:
        lines.append(cur)
    return lines[:max_lines]


def build_wordcloud(texts, width, height):
    freq = {}
    for line in texts:
        cleaned = re.sub(r"https?://\S+|\[[^\]]+\]|@\S+", " ", str(line))
        for w in jieba.cut(cleaned):
            w = w.strip()
            if len(w) < 2 or len(w) > 12:
                continue
            if w.lower() in STOPWORDS or w.isdigit():
                continue
            freq[w] = freq.get(w, 0) + 1
    if not freq:
        freq = {"水群": 10, "二次元": 8, "桐乃": 7, "今日无事": 5}
    wc = WordCloud(
        font_path=FONT_PATH,
        width=width,
        height=height,
        background_color="#fffaf5",
        max_words=65,
        colormap="magma",
        prefer_horizontal=0.85,
        margin=4,
    ).generate_from_frequencies(freq)
    return wc.to_image().convert("RGBA")


def render_poster(data, out_path):
    mode = data.get("mode", "full")
    texts = data.get("texts", [])

    if mode == "wordcloud":
        W, H = 820, 560
        canvas = Image.new("RGBA", (W, H), (255, 250, 245, 255))
        d = ImageDraw.Draw(canvas)
        d.rectangle((0, 0, W, 86), fill=(242, 114, 72, 255))
        d.text((28, 22), f"今日群聊词云 · {data.get('date', '')}", font=load_font(30), fill=(255, 255, 255, 255))
        d.text((W - 220, 32), f"共 {data.get('totalMsgs', 0)} 条消息", font=load_font(20), fill=(255, 236, 224, 255))
        wc_img = build_wordcloud(texts, W - 48, H - 122)
        canvas.paste(wc_img, (24, 102), wc_img)
        canvas.convert("RGB").save(out_path, format="PNG", optimize=True)
        print(f"OK wordcloud {os.path.getsize(out_path)}")
        return

    W, H = 840, 1180
    canvas = Image.new("RGBA", (W, H), (252, 247, 242, 255))
    d = ImageDraw.Draw(canvas)

    # Header banner (Kirino warm coral-orange)
    d.rectangle((0, 0, W, 138), fill=(238, 106, 66, 255))
    d.ellipse((W - 180, -60, W + 40, 160), fill=(250, 138, 92, 120))
    d.text((34, 24), "KIRINO DAILY · 本群今日日报", font=load_font(34), fill=(255, 255, 255, 255))
    sub = f"日期：{data.get('date', '')}   ｜   总消息：{data.get('totalMsgs', 0)} 条   ｜   活跃：{data.get('activeUsers', 0)} 人   ｜   高峰：{data.get('peakHour', '--')}:00"
    d.text((34, 82), sub, font=load_font(19), fill=(255, 240, 230, 255))

    y = 162
    # Section 1: 龙王榜 Top 3
    d.rounded_rectangle((28, y, W - 28, y + 188), radius=18, fill=(255, 255, 255, 255), outline=(240, 224, 212, 255), width=2)
    d.text((48, y + 16), "🏆 今日话痨龙王榜", font=load_font(23), fill=(216, 82, 42, 255))
    top_users = data.get("topUsers", [])[:3]
    medals = [("👑 NO.1", (245, 178, 35, 255)), ("🥈 NO.2", (150, 162, 178, 255)), ("🥉 NO.3", (205, 132, 78, 255))]
    card_w = (W - 96) // 3
    for i, u in enumerate(top_users):
        cx = 44 + i * (card_w + 8)
        cy = y + 58
        d.rounded_rectangle((cx, cy, cx + card_w - 6, cy + 114), radius=14, fill=(255, 248, 242, 255), outline=(245, 226, 212, 255), width=1)
        av = circle_avatar(u.get("avatarPath", ""), 64)
        canvas.paste(av, (cx + 14, cy + 25), av)
        badge_txt, badge_col = medals[i]
        d.text((cx + 88, cy + 18), badge_txt, font=load_font(16), fill=badge_col)
        name = str(u.get("name", "神秘群友"))[:9]
        d.text((cx + 88, cy + 44), name, font=load_font(19), fill=(40, 35, 35, 255))
        d.text((cx + 88, cy + 74), f"{u.get('count', 0)} 条发言", font=load_font(16), fill=(130, 118, 112, 255))
    y += 208

    # Section 2: 今日热门话题
    d.rounded_rectangle((28, y, W - 28, y + 216), radius=18, fill=(255, 255, 255, 255), outline=(240, 224, 212, 255), width=2)
    d.text((48, y + 16), "🔥 今日核心话题", font=load_font(23), fill=(216, 82, 42, 255))
    topics = data.get("topics", [])[:3] or ["今天大家聊得太散，连桐乃都懒得总结了"]
    ty = y + 56
    tfont = load_font(19)
    for idx, tp in enumerate(topics):
        lines = wrap_lines(d, f"{idx + 1}. {tp}", tfont, W - 104, max_lines=2)
        for ln in lines:
            d.text((50, ty), ln, font=tfont, fill=(52, 46, 44, 255))
            ty += 26
        ty += 4
    y += 234

    # Section 3: 今日最抽象金句
    d.rounded_rectangle((28, y, W - 28, y + 114), radius=18, fill=(255, 245, 236, 255), outline=(245, 198, 168, 255), width=2)
    d.text((48, y + 14), "💬 今日最抽象发言", font=load_font(21), fill=(200, 72, 36, 255))
    qfont = load_font(19)
    qlines = wrap_lines(d, data.get("bestQuote", "今天大家都挺正常的，居然没人发癫。"), qfont, W - 104, max_lines=2)
    for idx, ln in enumerate(qlines):
        d.text((50, y + 48 + idx * 27), ln, font=qfont, fill=(68, 48, 38, 255))
    y += 132

    # Section 4: WordCloud
    d.rounded_rectangle((28, y, W - 28, y + 318), radius=18, fill=(255, 255, 255, 255), outline=(240, 224, 212, 255), width=2)
    d.text((48, y + 14), "☁️ 本群高频词云", font=load_font(22), fill=(216, 82, 42, 255))
    wc_img = build_wordcloud(texts, W - 92, 252)
    canvas.paste(wc_img, (46, y + 52), wc_img)
    y += 336

    # Section 5: Kirino Verdict
    d.rounded_rectangle((28, y, W - 28, H - 22), radius=18, fill=(42, 38, 48, 255))
    d.text((48, y + 14), "⚡ 高坂桐乃的毒舌锐评", font=load_font(20), fill=(255, 178, 118, 255))
    vfont = load_font(19)
    vlines = wrap_lines(d, data.get("verdict", "切 一群人水了一天群也没聊出个所以然 明天记得早点睡别熬夜！"), vfont, W - 104, max_lines=2)
    for idx, ln in enumerate(vlines):
        d.text((50, y + 46 + idx * 26), ln, font=vfont, fill=(244, 240, 236, 255))

    canvas.convert("RGB").save(out_path, format="PNG", optimize=True)
    print(f"OK full {os.path.getsize(out_path)}")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(2)
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        payload = json.load(f)
    render_poster(payload, sys.argv[2])
