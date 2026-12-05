"""Before/after sheets of the web and HD builds from tools/hd-check.mjs screenshots (models/work/hd/check).

    python tools/hd-sheet.py [view ...]     -> models/work/hd/check/sheet_<view>.jpg (default: every web_/hd_ pair)

Each sheet: web build | HD build, full frame on top, the middle third enlarged 2x underneath (where the focused
object is), with labels and the measured frames per second if a hd-check report is given via --report <log>.
"""
import glob
import json
import os
import re
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHECK = os.path.join(ROOT, 'models', 'work', 'hd', 'check')
FONT = 'C:/Windows/Fonts/msyhbd.ttc'


def fps_of(log):
    out = {}
    if not log or not os.path.exists(log):
        return out
    for line in open(log, encoding='utf-8', errors='replace'):
        if line.startswith('HD_CHECK '):
            r = json.loads(line[9:])
            for v, d in (r.get('views') or {}).items():
                if isinstance(d, dict) and 'shot' in d:
                    out[os.path.basename(d['shot'])] = d.get('fps')
    return out


def sheet(view, fps, width=2400):
    a, b = (os.path.join(CHECK, f'{k}_{view}.jpg') for k in ('web', 'hd'))
    if not (os.path.exists(a) and os.path.exists(b)):
        return None
    ims = [Image.open(p).convert('RGB') for p in (a, b)]
    w, h = ims[0].size
    half = width // 2
    top = [im.resize((half, half * h // w), Image.LANCZOS) for im in ims]
    # the middle third, 2x
    cw, ch = w // 3, h // 3
    box = (w // 2 - cw // 2, h // 2 - ch // 2, w // 2 + cw // 2, h // 2 + ch // 2)
    zoom = [im.crop(box).resize((half, half * ch // cw), Image.LANCZOS) for im in ims]
    pad = 8
    H = top[0].height + zoom[0].height + pad
    out = Image.new('RGB', (width + pad, H), (40, 36, 30))
    for i in range(2):
        out.paste(top[i], (i * (half + pad), 0))
        out.paste(zoom[i], (i * (half + pad), top[0].height + pad))
    d = ImageDraw.Draw(out)
    f = ImageFont.truetype(FONT, 34)
    s = ImageFont.truetype(FONT, 24)
    for i, (name, key) in enumerate((('压缩版（网页包）', f'web_{view}.jpg'), ('高精度版（原始模型）', f'hd_{view}.jpg'))):
        x = i * (half + pad) + 18
        label = name + (f'  {fps[key]:.0f} 帧/秒' if fps.get(key) else '')
        tw = d.textlength(label, font=f)
        d.rounded_rectangle((x - 8, 12, x + tw + 10, 60), 10, fill=(250, 244, 232))
        d.text((x, 14), label, font=f, fill=(58, 46, 30))
        d.rounded_rectangle((x - 8, top[0].height + pad + 10, x + 120, top[0].height + pad + 46), 8, fill=(250, 244, 232))
        d.text((x, top[0].height + pad + 12), '放大 2 倍', font=s, fill=(58, 46, 30))
    path = os.path.join(CHECK, f'sheet_{view}.jpg')
    out.save(path, quality=88)
    return path


def main(argv):
    log = None
    if '--report' in argv:
        i = argv.index('--report')
        log = argv[i + 1]
        argv = argv[:i] + argv[i + 2:]
    fps = fps_of(log)
    views = argv or sorted({re.sub(r'^web_|\.jpg$', '', os.path.basename(p)) for p in glob.glob(os.path.join(CHECK, 'web_*.jpg'))})
    for v in views:
        p = sheet(v, fps)
        if p:
            print(p)


if __name__ == '__main__':
    main(sys.argv[1:])
