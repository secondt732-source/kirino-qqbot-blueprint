#!/usr/bin/env python3
"""Render SXP-Simon-inspired Magazine Group Daily Report using Typst 0.15 + Jieba/WordCloud + Pillow.
Usage: render_daily_v2.py <payload_json_path> <out_png_path>
"""
import json
import os
import re
import shutil
import sys
import tempfile
import jieba
import typst
from PIL import Image, ImageDraw, ImageFont, ImageOps
from wordcloud import WordCloud

FONT_PATH = "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc"
TEMPLATE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "report_template.typ")

STOPWORDS = {
    "的", "了", "是", "我", "你", "他", "她", "它", "们", "在", "就", "都", "也", "和", "有",
    "不", "这", "那", "啊", "吧", "呢", "吗", "嘛", "哈", "哈哈", "哈哈哈", "哈哈哈哈",
    "一个", "什么", "怎么", "就是", "还是", "但是", "可以", "没有", "不是", "这个", "那个",
    "感觉", "真的", "现在", "今天", "其实", "应该", "觉得", "可能", "已经", "一下", "一点",
    "出来", "时候", "因为", "所以", "如果", "虽然", "不过", "然后", "或者", "图片", "表情",
    "表情包", "语音", "回复", "引用", "转发", "消息", "撤回", "文件", "视频", "分享",
    "动画表情", "合并转发", "https", "http", "www", "com", "cn", "bot", "kirino", "桐乃",
}


EMOJI_RE = re.compile(r"[\U00010000-\U0010ffff\ufe0f\u200d]+")


def clean_text(s, limit=None):
    t = EMOJI_RE.sub("", str(s or "")).strip()
    t = re.sub(r"\s{2,}", " ", t)
    return t[:limit] if limit else t


def build_wordcloud_img(texts, width=820, height=300):
    freq = {}
    for line in texts:
        cleaned = re.sub(r"https?://\S+|\[[^\]]+\]|@\S+", " ", clean_text(line))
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
        background_color="#ffffff",
        max_words=75,
        max_font_size=86,
        min_font_size=14,
        relative_scaling=0.45,
        colormap="inferno",
        prefer_horizontal=1.0,
        margin=6,
    ).generate_from_frequencies(freq)
    return wc.to_image().convert("RGB")


def make_circle_avatar_png(src_path, dst_path, size=144):
    if not src_path or not os.path.exists(src_path):
        return False
    try:
        im = ImageOps.fit(Image.open(src_path).convert("RGBA"), (size, size), Image.Resampling.LANCZOS)
        mask = Image.new("L", (size, size), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
        out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        out.paste(im, (0, 0), mask)
        out.save(dst_path, format="PNG")
        return True
    except Exception:
        return False


def render_standalone_wordcloud(data, out_path):
    W, H = 860, 560
    canvas = Image.new("RGB", (W, H), (255, 250, 245))
    d = ImageDraw.Draw(canvas)
    try:
        f_title = ImageFont.truetype(FONT_PATH, 28)
        f_sub = ImageFont.truetype(FONT_PATH, 18)
    except Exception:
        f_title = f_sub = ImageFont.load_default()
    d.rectangle((0, 0, W, 86), fill=(235, 94, 61))
    d.text((28, 22), f"{data.get('groupName', '本群')} · 词云 ({data.get('date', '')})", font=f_title, fill=(255, 255, 255))
    d.text((W - 210, 32), f"共 {data.get('stats', {}).get('totalMsgs', 0)} 条消息", font=f_sub, fill=(255, 236, 224))
    wc = build_wordcloud_img(data.get("texts", []), W - 48, H - 122)
    canvas.paste(wc, (24, 102))
    canvas.save(out_path, format="PNG", optimize=True)
    print(f"OK wordcloud {os.path.getsize(out_path)}")


def render_typst_report(data, out_path):
    work = tempfile.mkdtemp(prefix="kirino_typst_")
    try:
        shutil.copy2(TEMPLATE_PATH, os.path.join(work, "report_template.typ"))

        # Render wordcloud image inside work dir
        wc_name = "wordcloud.png"
        wc_img = build_wordcloud_img(data.get("texts", []), 1200, 380)
        wc_img.save(os.path.join(work, wc_name), format="PNG", optimize=True)

        # Prepare circular PNG avatars for titled users inside work dir
        titles_clean = []
        for idx, u in enumerate(data.get("titles", [])):
            av_name = ""
            src_av = u.get("avatarPath", "")
            if src_av:
                cand = f"av_{idx}.png"
                if make_circle_avatar_png(src_av, os.path.join(work, cand)):
                    av_name = cand
            titles_clean.append({
                "name": clean_text(u.get("name", "群友"), 14) or "群友",
                "title": clean_text(u.get("title", "活跃群友"), 14),
                "mbti": clean_text(u.get("mbti", ""), 8),
                "metrics": clean_text(u.get("metrics", ""), 40),
                "reason": clean_text(u.get("reason", ""), 90),
                "avatarFile": av_name,
            })

        stats_clean = dict(data.get("stats", {}))
        stats_clean["topSpeakerName"] = clean_text(stats_clean.get("topSpeakerName", "无"), 8) or "群友"

        q_raw = data.get("quality")
        quality_clean = None
        if isinstance(q_raw, dict):
            quality_clean = {
                "title": clean_text(q_raw.get("title", "今日群聊质量分析"), 18),
                "subtitle": clean_text(q_raw.get("subtitle", ""), 28),
                "summary": clean_text(q_raw.get("summary", ""), 110),
                "dimensions": [
                    {
                        "name": clean_text(d.get("name", ""), 10),
                        "percentage": int(d.get("percentage", 25)),
                        "comment": clean_text(d.get("comment", ""), 55),
                    }
                    for d in q_raw.get("dimensions", [])
                ],
            }

        topics_clean = [
            {
                "title": clean_text(tp.get("title", ""), 22),
                "contributors": [clean_text(c, 12) for c in tp.get("contributors", []) if clean_text(c, 12)],
                "detail": clean_text(tp.get("detail", ""), 130),
            }
            for tp in data.get("topics", [])
        ]

        quotes_clean = [
            {
                "content": clean_text(q.get("content", ""), 70),
                "sender": clean_text(q.get("sender", "群友"), 16) or "群友",
                "reason": clean_text(q.get("reason", ""), 55),
            }
            for q in data.get("quotes", [])
        ]

        typst_data = {
            "groupName": clean_text(data.get("groupName", "本群"), 24) or "本群",
            "date": str(data.get("date", "")),
            "stats": stats_clean,
            "hourly": [int(x) for x in data.get("hourly", [0] * 24)][:24],
            "quality": quality_clean,
            "topics": topics_clean,
            "titles": titles_clean,
            "quotes": quotes_clean,
            "wordcloudFile": wc_name,
            "verdict": clean_text(data.get("verdict", "切 一群人水了一天群也没聊出个所以然 明天早点睡吧！"), 110),
        }

        with open(os.path.join(work, "data.json"), "w", encoding="utf-8") as f:
            json.dump(typst_data, f, ensure_ascii=False)

        png_bytes = typst.compile(
            os.path.join(work, "report_template.typ"),
            root=work,
            format="png",
            ppi=160.0,
        )
        # typst.compile returns bytes (single page) or list[bytes] (multi-page)
        if isinstance(png_bytes, list):
            png_bytes = png_bytes[0]
        with open(out_path, "wb") as f:
            f.write(png_bytes)
        print(f"OK typst {os.path.getsize(out_path)}")
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main():
    if len(sys.argv) < 3:
        sys.exit(2)
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        data = json.load(f)
    if data.get("mode") == "wordcloud":
        render_standalone_wordcloud(data, sys.argv[2])
    else:
        render_typst_report(data, sys.argv[2])


if __name__ == "__main__":
    main()
