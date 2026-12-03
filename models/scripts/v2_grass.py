"""M5 option C (vegetation): where the app grows its dense shell grass, per plate, as a small mask in the plate's
UV space. Runs outside Blender (system Python with numpy and Pillow).

Why: the reference plates (4.2, 4.3, 4.6, 4.7 ...) are covered with a fur-like carpet of golden grass. The plate tops
carry it only as a baked texture, which looks smeared up close. The app draws short grass blades over the grass
areas as stacked shells of the plate top (src/scene/grass.ts); this mask says where and how tall.

Mask per texel = plate density x grass colour (gold hue, saturated, not dark) x blade texture (the Hyper3D grass
bakes as fine streaks, paths and sand bake smooth) x clear of the road and of the water beds, then cleaned up
(opening, blur). 0 = bare ground, 1 = full height.

Inputs : models/work/board/pre_ao/plate_<id>_color.png (colour before the AO pass), seams_geo.json (outline, UV box),
         public/models/road_path.json (road centre line)
Outputs: public/models/plates/grass_<nn>.webp (lossless, 512 px), models/work/board/grass_<id>_preview.jpg
Usage  : python v2_grass.py [ids...]
"""
import argparse
import json
import os

import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
WORK = os.path.join(ROOT, 'models', 'work', 'board')
PUB = os.path.join(ROOT, 'public', 'models', 'plates')
NUM = {'wildebeest': '01', 'leopard': '02', 'giraffe': '03', 'elephant': '04', 'lion': '05', 'rhino': '06',
       'buffalo': '07', 'zebra': '08', 'cheetah': '09', 'hippo': '10'}
# How much carpet each plate gets, after its reference (4.x): meadows full, dry and red plates a little.
DENSITY = {'zebra': 1.0, 'giraffe': 1.0, 'elephant': 0.85, 'lion': 0.75, 'leopard': 0.6}   # the rest: bare (tufts only)
SIZE = 512
ROAD_CLEAR = (0.40, 0.58)     # no grass within 0.40 m of the road centre, full from 0.58 m


def smooth(x, a, b):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def hsv(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx, mn = rgb.max(-1), rgb.min(-1)
    d = mx - mn + 1e-6
    h = np.where(mx == r, ((g - b) / d) % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4)) * 60
    return h, d / (mx + 1e-6), mx


def blur(a, r):
    im = Image.fromarray(np.clip(a * 255, 0, 255).astype(np.uint8), 'L').filter(ImageFilter.GaussianBlur(r))
    return np.asarray(im, dtype=np.float32) / 255


def texel_xy(geo, n):
    """Blender (x, y) of each texel centre, rows from the bottom (V up)."""
    u0, v0, size = geo['uv_box']
    g = (np.arange(n) + 0.5) / n * size
    return np.meshgrid(u0 + g, v0 + g)


def road_distance(X, Y, road):
    """Distance in metres from each point to the road polyline (Blender x, y)."""
    a, b = road[:-1], road[1:]
    ab = b - a
    L2 = np.maximum((ab * ab).sum(1), 1e-12)
    pts = np.stack([X.ravel(), Y.ravel()], 1)
    d = np.full(len(pts), np.inf)
    for s in range(0, len(pts), 2048):
        p = pts[s:s + 2048]
        t = np.clip(((p[:, None, :] - a[None]) * ab[None]).sum(2) / L2[None], 0, 1)
        c = a[None] + t[..., None] * ab[None]
        d[s:s + 2048] = np.sqrt(((p[:, None, :] - c) ** 2).sum(2).min(1))
    return d.reshape(X.shape)


def inside(X, Y, poly):
    x, y = X.ravel()[:, None], Y.ravel()[:, None]
    a, b = poly, np.roll(poly, -1, 0)
    ax, ay, bx, by = a[:, 0][None], a[:, 1][None], b[:, 0][None], b[:, 1][None]
    m = np.zeros(len(x), dtype=bool)
    for s in range(0, len(x), 8192):
        xs, ys = x[s:s + 8192], y[s:s + 8192]
        dy = np.where(by - ay == 0, 1e-12, by - ay)
        cross = ((ay > ys) != (by > ys)) & (xs < (bx - ax) * (ys - ay) / dy + ax)
        m[s:s + 8192] = (cross.sum(1) % 2) == 1
    return m.reshape(X.shape)


def mask(pid, geo, road):
    im = Image.open(os.path.join(WORK, 'pre_ao', f'plate_{pid}_color.png')).convert('RGB')
    full = np.asarray(im, dtype=np.float32)[::-1] / 255          # rows from the bottom
    # blade texture: fine luminance detail at the full 2048 px, pooled to the mask size
    lum = full @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    k = full.shape[0] // SIZE
    hp = np.abs(lum - blur(lum, 2.0))
    energy = hp.reshape(SIZE, k, SIZE, k).mean((1, 3))
    small = full.reshape(SIZE, k, SIZE, k, 3).mean((1, 3))
    h, s, v = hsv(small)
    colour = smooth(h, 28, 36) * (1 - smooth(h, 58, 70)) * smooth(s, 0.30, 0.42) * smooth(v, 0.30, 0.45)
    blades = smooth(blur(energy, 1.5), 0.010, 0.022)
    X, Y = texel_xy(geo, SIZE)
    clear = smooth(road_distance(X, Y, road), *ROAD_CLEAR)
    m = colour * blades * clear * inside(X, Y, np.asarray(geo['poly']))
    # clean up: an opening drops specks under about 7 cm, then soft edges
    im = Image.fromarray(np.clip(m * 255, 0, 255).astype(np.uint8), 'L')
    im = im.filter(ImageFilter.MinFilter(5)).filter(ImageFilter.MaxFilter(5))
    m = np.minimum(blur(np.asarray(im, dtype=np.float32) / 255, 2.0), clear)
    m = smooth(m, 0.12, 0.6) * DENSITY.get(pid, 0.0)
    return m, small, dict(colour=round(float(colour.mean()), 3), blades=round(float(blades.mean()), 3),
                          cover=round(float((m > 0.1).mean()), 3), mean=round(float(m.mean()), 3))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('ids', nargs='*')
    a = ap.parse_args()
    with open(os.path.join(WORK, 'seams_geo.json')) as f:
        G = json.load(f)
    with open(os.path.join(ROOT, 'public', 'models', 'road_path.json')) as f:
        R = json.load(f)
    road = np.array([[p[0], -p[2]] for p in R['points']], dtype=np.float64)   # three.js -> Blender (x, y)
    for pid in a.ids or G['tiles']:
        out = os.path.join(PUB, f'grass_{NUM[pid]}.webp')
        rep = None
        if DENSITY.get(pid, 0) > 0:
            m, small, rep = mask(pid, G['plates'][pid], road)
        if rep is None or rep['cover'] < 0.01:
            if os.path.exists(out):
                os.remove(out)
            print(pid, 'no grass', rep or '')
            continue
        img = Image.fromarray(np.clip(m[::-1] * 255 + 0.5, 0, 255).astype(np.uint8), 'L')
        img.save(out, 'WEBP', lossless=True, quality=100, method=6)
        # preview: colour | mask over colour
        c = np.clip(small[::-1] * 255, 0, 255).astype(np.uint8)
        over = (c * (1 - 0.65 * m[::-1, :, None]) + np.array([40, 220, 60]) * 0.65 * m[::-1, :, None]).astype(np.uint8)
        Image.fromarray(np.concatenate([c, over], 1)).save(os.path.join(WORK, f'grass_{pid}_preview.jpg'), quality=88)
        rep['kb'] = os.path.getsize(out) // 1024
        print(pid, rep, flush=True)


if __name__ == '__main__':
    main()
