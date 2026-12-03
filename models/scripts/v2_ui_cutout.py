"""The three 2D UI images of the v2 plan (3.4: rain button, ranger toolbox, rare badge) cut out of their cream
reference backgrounds (models/refs/v2/7.8, 7.9, 7.10). Runs outside Blender (system Python: numpy, Pillow, scipy).

How: the background is a smooth cream gradient with a soft drop shadow, so each pixel is compared with a quadratic
fit of the border colour (CIE Lab). Pixels close to it, or of its hue and only darker (the shadow), and connected to
the border are background; the edge gets a 2-step soft ramp. Then crop with a margin, scale to SIZE px, WebP+alpha.

Outputs: public/art/ui/{rain_cloud,toolbox,ranger_badge}.webp, models/work/ui/<name>_preview.png (on a checkerboard)
Usage  : python v2_ui_cutout.py
"""
import os

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
REFS = os.path.join(ROOT, 'models', 'refs', 'v2')
OUT = os.path.join(ROOT, 'public', 'art', 'ui')
PREVIEW = os.path.join(ROOT, 'models', 'work', 'ui')
JOBS = {'rain_cloud': '7.8_ui_rain_cloud.jpg', 'toolbox': '7.9_ui_ranger_toolbox.jpg',
        'ranger_badge': '7.10_ui_ranger_badge.jpg'}
SIZE = 256


def lab(rgb):
    c = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    xyz = c @ np.array([[0.4124, 0.2126, 0.0193], [0.3576, 0.7152, 0.1192], [0.1805, 0.0722, 0.9505]])
    xyz /= np.array([0.9505, 1.0, 1.089])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def background_fit(L, border=24):
    """Quadratic fit (in x, y) of the border band's Lab colour, evaluated everywhere."""
    H, W, _ = L.shape
    yy, xx = np.mgrid[0:H, 0:W] / max(H, W)
    band = np.zeros((H, W), bool)
    band[:border], band[-border:], band[:, :border], band[:, -border:] = True, True, True, True
    A = np.stack([np.ones_like(xx), xx, yy, xx * xx, xx * yy, yy * yy], -1)
    coef, *_ = np.linalg.lstsq(A[band], L[band], rcond=None)
    return A @ coef


def cutout(name, file):
    im = Image.open(os.path.join(REFS, file)).convert('RGB')
    rgb = np.asarray(im, dtype=np.float32) / 255
    L = lab(rgb)
    bg = background_fit(L)
    d = L - bg
    dist = np.sqrt((d ** 2).sum(-1))
    chroma_shift = np.sqrt(d[..., 1] ** 2 + d[..., 2] ** 2)
    # background: near the fit, or the drop shadow (same hue, darker by up to 30 L, little chroma change)
    shadow = (d[..., 0] < 0) & (d[..., 0] > -30) & (chroma_shift < 6 + 0.25 * -d[..., 0])
    near = (dist < 7) | shadow
    lab_, n = ndimage.label(near)
    edge = np.unique(np.concatenate([lab_[0], lab_[-1], lab_[:, 0], lab_[:, -1]]))
    bgmask = np.isin(lab_, edge[edge > 0])
    # subject = the rest; fill holes so light areas inside the object stay; soft 2-px edge
    subject = ndimage.binary_fill_holes(~bgmask)
    subject = ndimage.binary_opening(subject, iterations=2)
    alpha = ndimage.gaussian_filter(subject.astype(np.float32), 0.8)
    ys, xs = np.nonzero(subject)
    m = 12
    y0, y1, x0, x1 = max(0, ys.min() - m), min(im.height, ys.max() + m), max(0, xs.min() - m), min(im.width, xs.max() + m)
    side = max(y1 - y0, x1 - x0)
    cy, cx = (y0 + y1) // 2, (x0 + x1) // 2
    y0, x0 = max(0, cy - side // 2), max(0, cx - side // 2)
    rgba = np.dstack([rgb, alpha])[y0:y0 + side, x0:x0 + side]
    out = Image.fromarray(np.clip(rgba * 255 + 0.5, 0, 255).astype(np.uint8), 'RGBA').resize((SIZE, SIZE), Image.LANCZOS)
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, f'{name}.webp')
    out.save(path, 'WEBP', quality=88, alpha_quality=90, method=6)
    # preview on a checkerboard
    os.makedirs(PREVIEW, exist_ok=True)
    chk = ((np.indices((SIZE, SIZE)) // 16).sum(0) % 2)[..., None] * 60 + 160
    a = np.asarray(out, dtype=np.float32)[..., 3:] / 255
    prev = np.asarray(out, dtype=np.float32)[..., :3] * a + chk * (1 - a)
    Image.fromarray(prev.astype(np.uint8)).save(os.path.join(PREVIEW, f'{name}_preview.png'))
    return {'kb': round(os.path.getsize(path) / 1024, 1), 'subject': round(float(subject.mean()), 3)}


if __name__ == '__main__':
    for k, v in JOBS.items():
        print(k, cutout(k, v), flush=True)
