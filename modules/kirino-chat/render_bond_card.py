#!/usr/bin/env python3
"""Render Kirino Bond & Impression Card via Typst 0.15 + circular QQ avatar."""
import json
import os
import re
import shutil
import sys
import tempfile
import typst
from PIL import Image, ImageDraw, ImageOps

TEMPLATE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "bond_card.typ")
EMOJI_RE = re.compile(r"[\U00010000-\U0010ffff\ufe0f\u200d]+")


def clean_str(s, limit=None):
    t = EMOJI_RE.sub("", str(s or "")).strip()
    t = re.sub(r"\s{2,}", " ", t)
    return t[:limit] if limit else t


def make_circle_avatar(src_path, dst_path, size=180):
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


def main():
    if len(sys.argv) < 3:
        sys.exit(2)
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        raw = json.load(f)

    work = tempfile.mkdtemp(prefix="kirino_bond_")
    try:
        shutil.copy2(TEMPLATE_PATH, os.path.join(work, "bond_card.typ"))
        av_file = ""
        if raw.get("avatarPath") and make_circle_avatar(raw["avatarPath"], os.path.join(work, "avatar.png")):
            av_file = "avatar.png"

        payload = {
            "name": clean_str(raw.get("name", "群友"), 16) or "群友",
            "tierLabel": clean_str(raw.get("tierLabel", "里世界熟人"), 16),
            "scopeLabel": clean_str(raw.get("scopeLabel", "本群互动档案"), 18),
            "accentHex": str(raw.get("accentHex", "#e85d3f")),
            "score": int(raw.get("score", 30)),
            "dailyDelta": int(raw.get("dailyDelta", 0)),
            "impression": int(raw.get("impression", 50)),
            "impressionLabel": clean_str(raw.get("impressionLabel", "正常"), 8) or "正常",
            "recentChanges": [clean_str(c, 22) for c in raw.get("recentChanges", []) if clean_str(c, 22)][:4],
            "msgs": int(raw.get("msgs", 0)),
            "days": int(raw.get("days", 1)),
            "otakuHits": int(raw.get("otakuHits", 0)),
            "tags": [clean_str(t, 12) for t in raw.get("tags", []) if clean_str(t, 12)][:4] or ["神秘水群人"],
            "verdict": clean_str(raw.get("verdict", "切 平时老在群里晃悠 勉强算个眼熟的家伙吧。"), 90),
            "updatedDate": str(raw.get("updatedDate", "")),
            "avatarFile": av_file,
        }
        with open(os.path.join(work, "data.json"), "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)

        png_bytes = typst.compile(
            os.path.join(work, "bond_card.typ"),
            root=work,
            format="png",
            ppi=170.0,
        )
        if isinstance(png_bytes, list):
            png_bytes = png_bytes[0]
        with open(sys.argv[2], "wb") as f:
            f.write(png_bytes)
        print(f"OK bond {os.path.getsize(sys.argv[2])}")
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
