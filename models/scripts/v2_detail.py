"""M5 option B (plate detail) at no download cost: small-scale ambient occlusion from the baked normal maps,
multiplied into the plate colour maps. Runs outside Blender (system Python with numpy and Pillow).

Why: the 12k-triangle plate tops lost the Hyper3D originals' small shapes (bushes, grass rows, cracks, pebbles).
Their slopes survive in the 2048 tangent-space normal map, but the colour map is a pure albedo bake (DIFFUSE,
COLOR pass), so nothing darkens the gaps between those shapes. A 2048 normal map in the glb was tried first: it
sharpened close-ups only a little for +3 MB, so it was dropped.

How, per plate:
  1. Integrate the normal map into a height field (Frankot-Chellappa, FFT; texel units, since the top's UVs are
     one planar projection with square texels), high-passed so broad tilts give no occlusion.
  2. Horizon scan on that field: 12 directions, radii up to R texels; AO = 1 - mean sin(horizon angle).
     Larger shapes are real geometry and get the app's GTAO at run time, so R stays small (about 15 cm).
  3. Fade the AO out near internal seams (the colour there is a cross-fade of two plates, see v2_seams.py), so the
     two sides of a seam still match.
  4. colour (linear) *= 1 - strength * (1 - AO).

Inputs : models/work/board/pre_ao/plate_<id>_color.png (the first run copies the current colour maps there;
         if v2_seams.py bakes the colour maps again, delete pre_ao first, or this script reads stale maps)
         models/work/board/plate_<id>_normal.png, models/work/board/seams_geo.json (outlines and internal seam
         segments, dumped from v2_seams.outline / internal_edges / uv_box)
Outputs: models/work/board/plate_<id>_color.png, models/work/board/plate_<id>_ao.png (grey preview)
Then in Blender: reload the plate_<id>_color images and re-export the plates (v2_export.queue_all).
Usage  : python v2_detail.py [ids...] [--strength 0.55] [--radius 48]
"""
import argparse
import json
import os
import shutil

import numpy as np
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
WORK = os.path.join(ROOT, 'models', 'work', 'board')
PRE = os.path.join(WORK, 'pre_ao')


def srgb_to_lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lin_to_srgb(c):
    c = np.clip(c, 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


def smoothstep(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3 - 2 * x)


def load(path):
    """PNG as float32 0..1, rows from the bottom (V up), like Blender's Image.pixels."""
    im = Image.open(path)
    a = np.asarray(im, dtype=np.float32) / (65535.0 if im.mode.startswith('I;16') else 255.0)
    return np.ascontiguousarray(a[::-1]), im.mode


def save(path, a, mode):
    a = np.clip(a[::-1] * 255.0 + 0.5, 0, 255).astype(np.uint8)
    Image.fromarray(a, mode).save(path, optimize=False, compress_level=6)


def height_from_normals(n, sigma):
    """Frankot-Chellappa: height whose gradient best fits the normal map's slopes, minus its Gaussian blur."""
    nz = np.clip(n[..., 2], 0.25, 1.0)
    p = -n[..., 0] / nz            # dh/du per texel (columns)
    q = -n[..., 1] / nz            # dh/dv per texel (rows, bottom-up)
    H, W = p.shape
    # mirror to 2H x 2W so the FFT's wrap-around has no step at the borders
    P = np.block([[p, -p[:, ::-1]], [p[::-1], -p[::-1, ::-1]]])
    Q = np.block([[q, q[:, ::-1]], [-q[::-1], -q[::-1, ::-1]]])
    wx = 2 * np.pi * np.fft.fftfreq(2 * W)[None, :]
    wy = 2 * np.pi * np.fft.fftfreq(2 * H)[:, None]
    den = wx * wx + wy * wy
    den[0, 0] = 1.0
    Z = (-1j * wx * np.fft.fft2(P) - 1j * wy * np.fft.fft2(Q)) / den
    Z[0, 0] = 0
    Z *= 1.0 - np.exp(-0.5 * den * sigma * sigma)     # high-pass: drop shapes much wider than sigma
    return np.real(np.fft.ifft2(Z))[:H, :W].astype(np.float32)


def horizon_ao(h, radius=48, dirs=12, steps=9):
    """1 - mean over directions of sin(max horizon angle), samples within `radius` texels, with distance falloff."""
    H, W = h.shape
    radii = np.unique(np.round(np.geomspace(1.5, radius, steps), 1))
    pad = int(np.ceil(radius)) + 1
    hp = np.pad(h, pad, mode='edge')
    acc = np.zeros_like(h)
    for k in range(dirs):
        a = 2 * np.pi * (k + 0.5) / dirs
        best = np.zeros_like(h)
        for r in radii:
            ox, oy = int(round(np.cos(a) * r)), int(round(np.sin(a) * r))
            d = float(np.hypot(ox, oy))
            if d == 0:
                continue
            s = hp[pad + oy:pad + oy + H, pad + ox:pad + ox + W]
            fall = 1.0 - (d / (radius + 1.0)) ** 2
            np.maximum(best, (s - h) / d * fall, out=best)
        acc += best / np.sqrt(1.0 + best * best)
    return 1.0 - acc / dirs


def seam_distance(geo, shape, grid=512):
    """Distance in metres from each texel to the plate's nearest internal seam segment (inf if it has none)."""
    u0, v0, size = geo['uv_box']
    a, b = np.asarray(geo['a'], dtype=np.float64), np.asarray(geo['b'], dtype=np.float64)
    if not len(a):
        return np.full(shape, np.inf, dtype=np.float32)
    g = (np.arange(grid) + 0.5) / grid * size
    GX, GY = np.meshgrid(u0 + g, v0 + g)
    pts = np.stack([GX.ravel(), GY.ravel()], 1)
    ab = b - a
    L2 = np.maximum((ab * ab).sum(1), 1e-18)
    d = np.empty(len(pts))
    for s in range(0, len(pts), 4096):
        p = pts[s:s + 4096]
        t = np.clip(((p[:, None, :] - a[None]) * ab[None]).sum(2) / L2[None], 0.0, 1.0)
        c = a[None] + t[..., None] * ab[None]
        d[s:s + 4096] = np.sqrt(((p[:, None, :] - c) ** 2).sum(2).min(1))
    d = d.reshape(grid, grid)
    # bilinear up to the texture size
    H, W = shape
    gr = np.clip((np.arange(H) + 0.5) / H * grid - 0.5, 0, grid - 1.001)
    gc = np.clip((np.arange(W) + 0.5) / W * grid - 0.5, 0, grid - 1.001)
    r0, c0 = gr.astype(np.int64), gc.astype(np.int64)
    tr, tc = (gr - r0)[:, None], (gc - c0)[None, :]
    top = d[r0][:, c0] * (1 - tc) + d[r0][:, c0 + 1] * tc
    bot = d[r0 + 1][:, c0] * (1 - tc) + d[r0 + 1][:, c0 + 1] * tc
    return (top * (1 - tr) + bot * tr).astype(np.float32)


def inside_mask(geo, shape, grid=512):
    """Texels inside the plate outline (even-odd test on a grid, nearest upsampling)."""
    u0, v0, size = geo['uv_box']
    poly = np.asarray(geo['poly'], dtype=np.float64)
    g = (np.arange(grid) + 0.5) / grid * size
    GX, GY = np.meshgrid(u0 + g, v0 + g)
    x, y = GX.ravel()[:, None], GY.ravel()[:, None]
    a, b = poly, np.roll(poly, -1, 0)
    ax, ay, bx, by = a[:, 0][None], a[:, 1][None], b[:, 0][None], b[:, 1][None]
    m = np.zeros(len(x), dtype=bool)
    for s in range(0, len(x), 8192):
        xs, ys = x[s:s + 8192], y[s:s + 8192]
        cross = ((ay > ys) != (by > ys)) & (xs < (bx - ax) * (ys - ay) / np.where(by - ay == 0, 1e-12, by - ay) + ax)
        m[s:s + 8192] = (cross.sum(1) % 2) == 1
    m = m.reshape(grid, grid)
    H, W = shape
    return m[(np.arange(H) * grid // H)][:, (np.arange(W) * grid // W)]


def detail(pid, geo, strength=0.55, radius=48, sigma=40.0, gamma=1.3, fade=(0.03, 0.18)):
    os.makedirs(PRE, exist_ok=True)
    src = os.path.join(WORK, f'plate_{pid}_color.png')
    pre = os.path.join(PRE, f'plate_{pid}_color.png')
    if not os.path.exists(pre):
        shutil.copy2(src, pre)
    col, mode = load(pre)
    nrm, _ = load(os.path.join(WORK, f'plate_{pid}_normal.png'))
    n = nrm[..., :3] * 2 - 1
    h = height_from_normals(n, sigma)
    ao = np.clip(horizon_ao(h, radius), 0.0, 1.0) ** gamma
    raw = 1.0 - strength * (1.0 - ao)
    f = smoothstep((seam_distance(geo, ao.shape) - fade[0]) / (fade[1] - fade[0]))   # 0 at internal seams
    inner = inside_mask(geo, ao.shape) & (f > 0.99)
    C = float(raw[inner].mean()) if inner.any() else float(raw.mean())
    # Divide by the plate's mean, so occlusion adds contrast and not darkness (the look was tuned on these
    # albedos); towards a seam blend to that mean, so the result there is exactly 1 on both sides.
    mul = np.clip((f * raw + (1.0 - f) * C) / C, 0.0, 1.2)
    out = col.copy()
    out[..., :3] = lin_to_srgb(srgb_to_lin(col[..., :3]) * mul[..., None])
    save(src, out, mode)
    save(os.path.join(WORK, f'plate_{pid}_ao.png'), mul, 'L')
    return {'C': round(C, 3), 'mul_p5': round(float(np.percentile(mul[inner], 5)), 3),
            'mul_p95': round(float(np.percentile(mul[inner], 95)), 3), 'mul_mean': round(float(mul[inner].mean()), 3)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('ids', nargs='*')
    ap.add_argument('--strength', type=float, default=0.55)
    ap.add_argument('--radius', type=float, default=48)
    ap.add_argument('--sigma', type=float, default=40.0)
    ap.add_argument('--gamma', type=float, default=1.3)
    a = ap.parse_args()
    with open(os.path.join(WORK, 'seams_geo.json')) as f:
        G = json.load(f)
    for pid in a.ids or G['tiles']:
        print(pid, detail(pid, G['plates'][pid], a.strength, a.radius, a.sigma, a.gamma), flush=True)


if __name__ == '__main__':
    main()
