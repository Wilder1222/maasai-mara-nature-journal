"""v2 board: turn each Hyper3D plate into a puzzle piece of the Master_Cutter partition.

Run inside the live Blender (Blender MCP), one plate at a time. Steps per plate:
  1. load_src: import the Hyper3D original, join, put its footprint centre at the origin, bottom at z=0.
  2. height_map: cast rays straight down on a grid -> plate-local height map (NaN = miss).
  3. fit: find scale / rotation / offset so the plate's top covers the piece outline.
  ... (top mesh, walls, bake: later steps)
"""
import json
import math
import os

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

ROOT = r'D:\study\projects\maasai-mara'
GEN = os.path.join(ROOT, 'models', 'gen', 'hyper3d')
WORK = os.path.join(ROOT, 'models', 'work', 'board')
PARTITION = os.path.join(WORK, 'partition.json')

# app tile id -> (doc plate, source glb)
PLATES = {
    'leopard': ('4.1', 'plate_01_kilimanjaro/base_basic_pbr.glb'),
    'elephant': ('4.2', 'plate_02_acacia_waterhole/base_basic_pbr.glb'),
    'lion': ('4.3', 'plate_03_kopje/base_basic_pbr.glb'),
    'rhino': ('4.4', 'plate_rhino/rodin_pbr.glb'),
    'buffalo': ('4.5', 'plate_05_mud/base_basic_pbr.glb'),
    'giraffe': ('4.6', 'plate_06_tall_acacia/base_basic_pbr.glb'),
    'zebra': ('4.7', 'plate_07_meadow_rift_pool/base_basic_pbr.glb'),
    'cheetah': ('4.8', 'plate_08_termite/base_basic_pbr.glb'),
    'wildebeest': ('4.9', 'plate_09_pale_grass/base_basic_pbr.glb'),
    'hippo': ('4.10', 'plate_10_camp_river/base_basic_pbr.glb'),
}


def collection(name, scene=None):
    scene = scene or bpy.context.scene
    col = bpy.data.collections.get(name) or bpy.data.collections.new(name)
    if col.name not in scene.collection.children:
        scene.collection.children.link(col)
    return col


def load_src(pid):
    """Import the Hyper3D plate as one mesh `src_<pid>` in collection SRC (footprint centred, bottom at z=0)."""
    old = bpy.data.objects.get(f'src_{pid}')
    if old:
        return old
    path = os.path.join(GEN, PLATES[pid][1])
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in new if o.type == 'MESH']
    for o in meshes:
        mw = o.matrix_world.copy(); o.parent = None; o.matrix_world = mw
    for o in new:
        if o.type != 'MESH':
            bpy.data.objects.remove(o, do_unlink=True)
    for o in meshes:
        o.data.transform(o.matrix_world); o.matrix_world = Matrix.Identity(4)
    if len(meshes) > 1:
        with bpy.context.temp_override(active_object=meshes[0], selected_editable_objects=meshes):
            bpy.ops.object.join()
    ob = meshes[0]
    co = np.empty(len(ob.data.vertices) * 3, dtype=np.float32)
    ob.data.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    mn, mx = co.min(0), co.max(0)
    ob.data.transform(Matrix.Translation(Vector((-(mn[0] + mx[0]) / 2, -(mn[1] + mx[1]) / 2, -mn[2]))))
    ob.name = ob.data.name = f'src_{pid}'
    src = collection('SRC')
    for c in list(ob.users_collection):
        c.objects.unlink(ob)
    src.objects.link(ob)
    return ob


def bvh_of(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    return BVHTree.FromObject(ob, dg)


def height_map(ob, step=0.0075, bvh=None):
    """Rays straight down over the footprint. Returns dict with H (z or NaN), NZ (hit normal z), x0, y0, step."""
    bvh = bvh or bvh_of(ob)
    co = np.empty(len(ob.data.vertices) * 3, dtype=np.float32)
    ob.data.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    mn, mx = co.min(0), co.max(0)
    xs = np.arange(mn[0], mx[0] + step, step)
    ys = np.arange(mn[1], mx[1] + step, step)
    H = np.full((len(ys), len(xs)), np.nan, dtype=np.float32)
    NZ = np.zeros_like(H)
    top = float(mx[2]) + 1.0
    down = Vector((0, 0, -1))
    for j, y in enumerate(ys):
        for i, x in enumerate(xs):
            loc, nrm, _, _ = bvh.ray_cast(Vector((x, y, top)), down)
            if loc is not None:
                H[j, i] = loc.z
                NZ[j, i] = nrm.z
    return {'H': H, 'NZ': NZ, 'x0': float(xs[0]), 'y0': float(ys[0]), 'step': step, 'zmax': float(mx[2])}


def save_hmap(pid, hm):
    os.makedirs(WORK, exist_ok=True)
    np.savez_compressed(os.path.join(WORK, f'hmap_{pid}.npz'), H=hm['H'], NZ=hm['NZ'],
                        meta=np.array([hm['x0'], hm['y0'], hm['step'], hm['zmax']], dtype=np.float64))


def load_hmap(pid):
    d = np.load(os.path.join(WORK, f'hmap_{pid}.npz'))
    x0, y0, step, zmax = d['meta']
    return {'H': d['H'], 'NZ': d['NZ'], 'x0': x0, 'y0': y0, 'step': step, 'zmax': zmax}


def partition():
    with open(PARTITION, encoding='utf-8') as f:
        return json.load(f)


def remove_src(pid):
    ob = bpy.data.objects.get(f'src_{pid}')
    if not ob:
        return
    me, mats = ob.data, list(ob.data.materials)
    imgs = [n.image for m in mats if m and m.node_tree for n in m.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image]
    bpy.data.objects.remove(ob, do_unlink=True)
    bpy.data.meshes.remove(me)
    for m in mats:
        if m and m.users == 0:
            bpy.data.materials.remove(m)
    for i in imgs:
        if i.users == 0:
            bpy.data.images.remove(i)


# ---------------------------------------------------------------------------------------------
# Fit: where each Hyper3D plate sits under its piece outline.

# ref: plate-local ground level (maps to the board surface z = 1.6)
# vmin: lowest plate-local height that still counts as usable top (notch ledges sit below it)
# feature: (plate-local direction of the plate's key feature, wanted world direction)
CFG = {
    'leopard': dict(ref=0.60, vmin=0.55, feature=((-1, 1), (1, 1))),
    'elephant': dict(ref=0.66, vmin=0.60),
    'lion': dict(ref=0.66, vmin=0.57),
    'rhino': dict(ref=0.655, vmin=0.60),
    'buffalo': dict(ref=0.79, vmin=0.72),
    'giraffe': dict(ref=0.84, vmin=0.78),
    'zebra': dict(ref=0.60, vmin=0.20, feature=('pool', (-1, -1))),
    'cheetah': dict(ref=1.00, vmin=0.93),
    'wildebeest': dict(ref=0.585, vmin=0.54),
    'hippo': dict(ref=0.84, vmin=0.74, feature=('river', (0.3, -1))),
}
SURFACE_Z = 1.6


def erode(mask, n):
    m = mask.copy()
    for _ in range(n):
        e = m.copy()
        e[1:, :] &= m[:-1, :]; e[:-1, :] &= m[1:, :]
        e[:, 1:] &= m[:, :-1]; e[:, :-1] &= m[:, 1:]
        m = e
    return m


def inside(points, poly):
    """Even-odd point-in-polygon. points (M,2), poly (N,2) -> bool (M,)."""
    a = poly
    b = np.roll(poly, -1, axis=0)
    res = np.zeros(len(points), dtype=bool)
    for k in range(0, len(points), 4000):
        p = points[k:k + 4000]
        py = p[:, 1:2]
        px = p[:, 0:1]
        ay, by_ = a[None, :, 1], b[None, :, 1]
        ax, bx = a[None, :, 0], b[None, :, 0]
        cond = (ay > py) != (by_ > py)
        with np.errstate(divide='ignore', invalid='ignore'):
            xint = (bx - ax) * (py - ay) / (by_ - ay) + ax
        res[k:k + 4000] = (np.count_nonzero(cond & (px < xint), axis=1) % 2) == 1
    return res


def outline_of(pid):
    return np.array(partition()['plates'][pid]['outline'], dtype=np.float64)


def centroid(poly):
    x, y = poly[:, 0], poly[:, 1]
    x1, y1 = np.roll(x, -1), np.roll(y, -1)
    cr = x * y1 - x1 * y
    A = cr.sum() / 2
    return np.array([((x + x1) * cr).sum() / (6 * A), ((y + y1) * cr).sum() / (6 * A)])


def sample_region(poly, edge_step=0.15, grid=0.3):
    seg = np.linalg.norm(np.diff(np.vstack([poly, poly[:1]]), axis=0), axis=1)
    acc = np.concatenate([[0], np.cumsum(seg)])
    keep = []
    nxt = 0.0
    for i, s in enumerate(acc[:-1]):
        if s >= nxt:
            keep.append(i)
            nxt = s + edge_step
    bpts = poly[keep]
    mn, mx = poly.min(0), poly.max(0)
    gx, gy = np.meshgrid(np.arange(mn[0], mx[0], grid), np.arange(mn[1], mx[1], grid))
    g = np.stack([gx.ravel(), gy.ravel()], 1)
    g = g[inside(g, poly)]
    return np.vstack([bpts, g])


def rot(deg):
    r = math.radians(deg)
    c, s = math.cos(r), math.sin(r)
    return np.array([[c, -s], [s, c]])


def fill_holes(valid):
    """Invalid pixels not connected to the image border are holes (tree sides, small pits): mark them valid."""
    bad = ~valid
    out = np.zeros_like(bad)
    out[0, :] = bad[0, :]; out[-1, :] = bad[-1, :]; out[:, 0] = bad[:, 0]; out[:, -1] = bad[:, -1]
    while True:
        g = out.copy()
        g[1:, :] |= out[:-1, :]; g[:-1, :] |= out[1:, :]
        g[:, 1:] |= out[:, :-1]; g[:, :-1] |= out[:, 1:]
        g &= bad
        if (g == out).all():
            break
        out = g
    return ~out


def valid_mask(pid, hm=None):
    """Usable plate top: a hit at or above vmin (notches and their lower ledges fall out), holes filled, edge eroded."""
    hm = hm or load_hmap(pid)
    H = hm['H']
    with np.errstate(invalid='ignore'):
        v = ~np.isnan(H) & (H >= CFG[pid]['vmin'])
    return erode(fill_holes(v), 3), hm


def feature_dir(pid, hm):
    f = CFG[pid].get('feature')
    if not f:
        return None
    local, world = f
    if isinstance(local, str):
        H = hm['H']
        with np.errstate(invalid='ignore'):
            if local == 'pool':
                m = (H > 0.18) & (H < 0.32)
            else:  # river: the low band of the camp plate
                m = (H > 0.70) & (H < 0.815)
        jj, ii = np.nonzero(m)
        xs = hm['x0'] + ii * hm['step']
        ys = hm['y0'] + jj * hm['step']
        local = (float(xs.mean()), float(ys.mean()))
    lv = np.array(local, dtype=float); lv /= np.linalg.norm(lv)
    wv = np.array(world, dtype=float); wv /= np.linalg.norm(wv)
    return lv, wv


def fit(pid, thr=0.997, ang_step=5, s_lo=2.0, s_hi=9.0):
    valid, hm = valid_mask(pid)
    Hh, Ww = valid.shape
    x0, y0, step = hm['x0'], hm['y0'], hm['step']
    poly = outline_of(pid)
    c = centroid(poly)
    q = sample_region(poly) - c
    tr = np.arange(-0.25, 0.2501, 0.025)
    T = np.stack(np.meshgrid(tr, tr), -1).reshape(-1, 2)

    def cov(qr, s):
        L = qr[None, :, :] / s + T[:, None, :]
        ii = np.rint((L[..., 0] - x0) / step).astype(np.int64)
        jj = np.rint((L[..., 1] - y0) / step).astype(np.int64)
        inb = (ii >= 0) & (ii < Ww) & (jj >= 0) & (jj < Hh)
        v = np.zeros(ii.shape, dtype=bool)
        v[inb] = valid[jj[inb], ii[inb]]
        cv = v.mean(1)
        k = int(np.argmax(cv))
        return float(cv[k]), T[k]

    out = []
    for th in range(0, 360, ang_step):
        qr = q @ rot(-th).T
        if cov(qr, s_hi)[0] < thr:
            continue
        lo, hi = s_lo, s_hi
        for _ in range(12):
            mid = (lo + hi) / 2
            if cov(qr, mid)[0] >= thr:
                hi = mid
            else:
                lo = mid
        cv, t = cov(qr, hi)
        out.append({'s': hi, 'theta': th, 't': [float(t[0]), float(t[1])], 'cov': cv})
    out.sort(key=lambda r: r['s'])
    fd = feature_dir(pid, hm)
    best = out[0]
    if fd and out:
        lv, wv = fd
        pool = [r for r in out if r['s'] <= out[0]['s'] * 1.06]
        best = max(pool, key=lambda r: float((rot(r['theta']) @ lv) @ wv))
    best = dict(best, centroid=[float(c[0]), float(c[1])])
    return best, out


# ---------------------------------------------------------------------------------------------
# Build: height grid -> top mesh -> bake -> walls.

GRID = 0.04  # world metres per height-grid cell

# Per plate build settings (plate-local units for obj_w / obj_thr; world metres elsewhere).
#   ex: vertical exaggeration on top of the uniform scale
#   obj_w / obj_thr: grey-opening window and height threshold that pick out fused objects
#   outer_blend: also level the outer board edge to the surface height
#   water: detect water by colour and give it a bed + a separate water surface
#   strip: cut the big objects (prop slots) out of the source before baking, so the bake sees the ground
BUILD = {
    'leopard': dict(ex=3.0, obj_w=0.30, obj_thr=0.045, outer_blend=True, water=False, strip=True),
    'elephant': dict(ex=1.0, obj_w=0.36, obj_thr=0.040, outer_blend=True, water=True, strip=True),
    'lion': dict(ex=1.0, obj_w=0.80, obj_thr=0.120, outer_blend=True, water=False, strip=True),
    'rhino': dict(ex=1.0, obj_w=0.26, obj_thr=0.030, outer_blend=True, water=False, strip=True),
    'buffalo': dict(ex=1.0, obj_w=0.10, obj_thr=0.030, outer_blend=True, water=False, strip=False),
    'giraffe': dict(ex=1.0, obj_w=0.45, obj_thr=0.050, outer_blend=True, water=False, strip=True),
    'zebra': dict(ex=0.65, obj_w=0.10, obj_thr=0.030, outer_blend=False, water=True, strip=False),
    'cheetah': dict(ex=1.0, obj_w=0.36, obj_thr=0.040, outer_blend=True, water=False, strip=True),
    'wildebeest': dict(ex=1.0, obj_w=0.10, obj_thr=0.020, outer_blend=True, water=False, strip=False),
    'hippo': dict(ex=1.0, obj_w=0.70, obj_thr=0.040, outer_blend=False, water=True, strip=True),
}


def load_fit(pid):
    with open(os.path.join(WORK, 'fits.json'), encoding='utf-8') as f:
        return json.load(f)[pid]


def to_local(xy, fit):
    """world xy (M,2) -> plate-local xy."""
    c, t, s = np.array(fit['centroid']), np.array(fit['t']), fit['s']
    return (xy - c) @ rot(-fit['theta']).T / s + t


def place_matrix(pid, fit=None):
    fit = fit or load_fit(pid)
    ex = BUILD[pid]['ex']
    s = fit['s']
    c, t = fit['centroid'], fit['t']
    return (Matrix.Translation((c[0], c[1], SURFACE_Z)) @ Matrix.Rotation(math.radians(fit['theta']), 4, 'Z')
            @ Matrix.Diagonal((s, s, s * ex, 1.0)) @ Matrix.Translation((-t[0], -t[1], -CFG[pid]['ref'])))


def offset_poly(poly, d):
    """Offset a CCW polygon inward by d (miter, capped)."""
    p = np.asarray(poly, dtype=np.float64)
    prv, nxt = np.roll(p, 1, 0), np.roll(p, -1, 0)
    e1 = p - prv; e2 = nxt - p
    e1 /= np.linalg.norm(e1, axis=1, keepdims=True); e2 /= np.linalg.norm(e2, axis=1, keepdims=True)
    n1 = np.stack([-e1[:, 1], e1[:, 0]], 1); n2 = np.stack([-e2[:, 1], e2[:, 0]], 1)
    n = n1 + n2
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    cos = np.clip((n * n1).sum(1), 0.5, 1.0)
    return p + n * (d / cos)[:, None]


def resample_closed(poly, step):
    p = np.vstack([poly, poly[:1]])
    seg = np.linalg.norm(np.diff(p, axis=0), axis=1)
    acc = np.concatenate([[0], np.cumsum(seg)])
    n = max(8, int(round(acc[-1] / step)))
    s = np.linspace(0, acc[-1], n, endpoint=False)
    return np.stack([np.interp(s, acc, p[:, 0]), np.interp(s, acc, p[:, 1])], 1)


def sliding(a, w, fn):
    """Separable sliding min/max with a square window of w cells (edge padded)."""
    if w < 2:
        return a
    h = w // 2
    out = a
    for axis in (0, 1):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (h, w - 1 - h)
        b = np.pad(out, pad, mode='edge')
        out = fn(np.lib.stride_tricks.sliding_window_view(b, w, axis=axis), axis=-1)
    return out


def blur(a, sigma_cells):
    if sigma_cells <= 0:
        return a
    r = int(math.ceil(sigma_cells * 3))
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma_cells) ** 2)
    k /= k.sum()
    out = a
    for axis in (0, 1):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (r, r)
        b = np.pad(out, pad, mode='edge')
        out = np.apply_along_axis(lambda v: np.convolve(v, k, mode='valid'), axis, b)
    return out


def fill_nearest(a, known, iters=400):
    """Fill unknown cells by repeatedly averaging known neighbours (diffusion fill)."""
    a = np.where(known, a, 0.0)
    w = known.astype(np.float64)
    out = a.copy()
    k = known.copy()
    for _ in range(iters):
        if k.all():
            break
        s = np.zeros_like(out); c = np.zeros_like(out)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            sh = np.roll(np.where(k, out, 0.0), (dy, dx), (0, 1))
            shk = np.roll(k, (dy, dx), (0, 1)).astype(np.float64)
            s += sh; c += shk
        new = (~k) & (c > 0)
        out[new] = s[new] / c[new]
        k = k | new
    return out


def seg_dist(points, poly, mask_edges=None):
    """Distance from points (M,2) to the closed polyline (optionally only edges where mask_edges)."""
    a = poly
    b = np.roll(poly, -1, 0)
    if mask_edges is not None:
        a, b = a[mask_edges], b[mask_edges]
    if len(a) == 0:
        return np.full(len(points), np.inf)
    best = np.full(len(points), np.inf)
    for k in range(0, len(a), 48):
        A = a[k:k + 48][None]; B = b[k:k + 48][None]
        P = points[:, None, :]
        ab = B - A
        t = np.clip(((P - A) * ab).sum(-1) / np.maximum((ab * ab).sum(-1), 1e-12), 0, 1)
        d = np.linalg.norm(P - (A + ab * t[..., None]), axis=-1).min(1)
        best = np.minimum(best, d)
    return best


def src_arrays(ob):
    """numpy views of the source mesh for UV / colour lookups at ray hits."""
    me = ob.data
    nv = len(me.vertices)
    co = np.empty(nv * 3, dtype=np.float64); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    np_ = len(me.polygons)
    tri = np.empty(np_ * 3, dtype=np.int64); me.polygons.foreach_get('vertices', tri); tri = tri.reshape(-1, 3)
    uv = np.empty(np_ * 3 * 2, dtype=np.float64); me.uv_layers.active.data.foreach_get('uv', uv); uv = uv.reshape(-1, 3, 2)
    return co, tri, uv


def base_color_small(ob, size=1024):
    """Base colour image of the source, downscaled copy as numpy (H, W, 3) float."""
    for m in ob.data.materials:
        if not m or not m.node_tree:
            continue
        b = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        s = b and next(x for x in b.inputs if x.identifier == 'Base Color')
        if s and s.links and s.links[0].from_node.type == 'TEX_IMAGE':
            img = s.links[0].from_node.image
            cp = img.copy(); cp.scale(size, size)
            px = np.empty(size * size * 4, dtype=np.float32); cp.pixels.foreach_get(px)
            bpy.data.images.remove(cp)
            return px.reshape(size, size, 4)[..., :3]
    return None


def height_grid(pid, src, bvh, fit):
    """World-space height grid over the piece bbox. Returns dict with G, hit, col (sRGB 0-1), xs, ys."""
    poly = outline_of(pid)
    mn, mx = poly.min(0) - GRID, poly.max(0) + GRID
    xs = np.arange(mn[0], mx[0] + GRID, GRID)
    ys = np.arange(mn[1], mx[1] + GRID, GRID)
    gx, gy = np.meshgrid(xs, ys)
    world = np.stack([gx.ravel(), gy.ravel()], 1)
    local = to_local(world, fit)
    valid, hm = valid_mask(pid)
    ii = np.rint((local[:, 0] - hm['x0']) / hm['step']).astype(np.int64)
    jj = np.rint((local[:, 1] - hm['y0']) / hm['step']).astype(np.int64)
    inb = (ii >= 0) & (ii < valid.shape[1]) & (jj >= 0) & (jj < valid.shape[0])
    ok = np.zeros(len(local), dtype=bool)
    ok[inb] = valid[jj[inb], ii[inb]]
    top = hm['zmax'] + 1.0
    down = Vector((0, 0, -1))
    hz = np.full(len(local), np.nan)
    face = np.full(len(local), -1, dtype=np.int64)
    hitp = np.zeros((len(local), 3))
    for k in np.nonzero(ok)[0]:
        loc, nrm, fi, _ = bvh.ray_cast(Vector((local[k, 0], local[k, 1], top)), down)
        if loc is not None:
            hz[k] = loc.z; face[k] = fi; hitp[k] = loc
    hit = ~np.isnan(hz)
    # colour at hits (for water detection)
    co, tri, uv = src_arrays(src)
    img = base_color_small(src)
    col = np.zeros((len(local), 3))
    if img is not None and hit.any():
        f = face[hit]; p = hitp[hit]
        A, B, C = co[tri[f, 0]], co[tri[f, 1]], co[tri[f, 2]]
        v0, v1, v2 = B - A, C - A, p - A
        d00 = (v0 * v0).sum(1); d01 = (v0 * v1).sum(1); d11 = (v1 * v1).sum(1)
        d20 = (v2 * v0).sum(1); d21 = (v2 * v1).sum(1)
        den = np.maximum(d00 * d11 - d01 * d01, 1e-18)
        wv = (d11 * d20 - d01 * d21) / den; ww = (d00 * d21 - d01 * d20) / den; wu = 1 - wv - ww
        u = uv[f, 0] * wu[:, None] + uv[f, 1] * wv[:, None] + uv[f, 2] * ww[:, None]
        sz = img.shape[0]
        px = np.clip((u[:, 0] % 1.0) * sz, 0, sz - 1).astype(np.int64)
        py = np.clip((u[:, 1] % 1.0) * sz, 0, sz - 1).astype(np.int64)
        col[hit] = img[py, px]  # Image.pixels of a byte image holds the stored sRGB values
    s, ex, ref = fit['s'], BUILD[pid]['ex'], CFG[pid]['ref']
    G = SURFACE_Z + (hz - ref) * s * ex
    shp = gx.shape
    return {'G': G.reshape(shp), 'hit': hit.reshape(shp), 'col': col.reshape(shp + (3,)), 'xs': xs, 'ys': ys}


def smoothstep(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3 - 2 * x)


def components(mask):
    """4-connected components of a bool grid -> list of index arrays (flat)."""
    lab = np.zeros(mask.shape, dtype=np.int32)
    H, W = mask.shape
    comps = []
    todo = np.argwhere(mask)
    for j, i in todo:
        if lab[j, i]:
            continue
        cid = len(comps) + 1
        stack = [(j, i)]
        lab[j, i] = cid
        cells = []
        while stack:
            y, x = stack.pop()
            cells.append(y * W + x)
            for yy, xx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                if 0 <= yy < H and 0 <= xx < W and mask[yy, xx] and not lab[yy, xx]:
                    lab[yy, xx] = cid
                    stack.append((yy, xx))
        comps.append(np.array(cells))
    return comps, lab


def is_water(col):
    r, g, b = col[..., 0], col[..., 1], col[..., 2]
    mx = np.maximum(np.maximum(r, g), b); mn = np.minimum(np.minimum(r, g), b)
    sat = (mx - mn) / np.maximum(mx, 1e-6)
    # blue-green water: blue and green both clearly above red
    return (b > r + 0.08) & (g > r + 0.04) & (sat > 0.22) & (mx > 0.25)


def process_grid(pid, hg, fit):
    """Fill misses, pull fused objects out, carve water beds, level the seams. Adds keys to hg."""
    cfg = BUILD[pid]
    G, hit, col, xs, ys = hg['G'], hg['hit'], hg['col'], hg['xs'], hg['ys']
    gx, gy = np.meshgrid(xs, ys)
    pts = np.stack([gx.ravel(), gy.ravel()], 1)
    poly = outline_of(pid)
    ins = inside(pts, poly).reshape(G.shape)
    raw = fill_nearest(G, hit)
    s, ex = fit['s'], cfg['ex']
    # fused objects: grey opening removes bumps narrower than the window
    w = max(3, int(round(cfg['obj_w'] * s / GRID)))
    opened = sliding(sliding(raw, w, np.min), w, np.max)
    thr = cfg['obj_thr'] * s * ex
    obj = (raw - opened) > thr
    # grow the mask a little to take each object's skirt
    for _ in range(2):
        g = obj.copy(); g[1:] |= obj[:-1]; g[:-1] |= obj[1:]; g[:, 1:] |= obj[:, :-1]; g[:, :-1] |= obj[:, 1:]; obj = g
    ground = blur(opened, 2.0)
    Gc = np.where(obj, ground, raw)
    # props: one slot per large object blob inside the piece; only these get cut out of the source
    comps, lab = components(obj & ins)
    slots = []
    big = np.zeros(obj.size, dtype=bool)
    for cells in comps:
        hgt = float((raw.ravel()[cells] - ground.ravel()[cells]).max())
        if len(cells) * GRID * GRID < cfg.get('slot_area', 0.15) or hgt < cfg.get('slot_h', 0.25):
            continue
        big[cells] = True
        jj, ii = cells // G.shape[1], cells % G.shape[1]
        slots.append({'x': float(xs[ii].mean()), 'y': float(ys[jj].mean()), 'area': round(len(cells) * GRID * GRID, 3),
                      'height': round(hgt, 3), 'z': float(ground.ravel()[cells].mean()),
                      'rx': float(np.ptp(xs[ii]) / 2 + GRID), 'ry': float(np.ptp(ys[jj]) / 2 + GRID)})
    big = big.reshape(obj.shape)
    # water: blue-green colour, not under an object
    water = np.zeros_like(ins)
    wl = None
    if cfg['water']:
        water = is_water(col) & hit & ins & ~obj
        # keep sizeable bodies only
        comps_w, _ = components(water)
        keep = np.zeros(water.size, dtype=bool)
        for cells in comps_w:
            if len(cells) * GRID * GRID >= 0.3:
                keep[cells] = True
        water = keep.reshape(water.shape)
        if water.any():
            wl = float(np.median(Gc[water]))
            bed = blur(water.astype(np.float64), 2.0)
            Gc = Gc - 0.15 * np.clip(bed * 1.6, 0, 1)
    # level the seams: blend to the surface height near internal edges (and outer edges if asked)
    outer = np.array(partition()['plates'][pid]['outer'], dtype=bool)
    d_in = seg_dist(pts, poly, ~outer).reshape(G.shape)
    wgt = smoothstep(d_in / 0.45)
    if cfg['outer_blend']:
        d_out = seg_dist(pts, poly, outer).reshape(G.shape)
        wgt = np.minimum(wgt, smoothstep(d_out / 0.35))
    Gf = SURFACE_Z + (Gc - SURFACE_Z) * wgt
    Gf = np.maximum(Gf, 0.2)
    hg.update(Gf=Gf, Gc=Gc, raw=raw, obj=obj, big=big, ins=ins, water=water, wl=wl, slots=slots,
              blend_dev=float(np.abs(Gf - Gc)[ins].max()))
    return hg


def bilinear(hg, key, xy):
    A = hg[key]
    xs, ys = hg['xs'], hg['ys']
    fx = np.clip((xy[:, 0] - xs[0]) / GRID, 0, len(xs) - 1.001)
    fy = np.clip((xy[:, 1] - ys[0]) / GRID, 0, len(ys) - 1.001)
    i0, j0 = np.floor(fx).astype(np.int64), np.floor(fy).astype(np.int64)
    tx, ty = fx - i0, fy - j0
    return (A[j0, i0] * (1 - tx) * (1 - ty) + A[j0, i0 + 1] * tx * (1 - ty)
            + A[j0 + 1, i0] * (1 - tx) * ty + A[j0 + 1, i0 + 1] * tx * ty)


TOP_INSET = 0.05   # top surface edge, inset from the piece outline
WALL_INSET = 0.03  # wall face, inset from the piece outline (6 cm groove between neighbours)
CHAMFER = 0.02


def uv_box(pid):
    poly = outline_of(pid)
    mn, mx = poly.min(0), poly.max(0)
    size = float(max(mx - mn)) + 0.02
    return float(mn[0]) - 0.01, float(mn[1]) - 0.01, size


def top_mesh(pid, hg, tris=11000, step=0.05):
    """Constrained Delaunay top surface on the height grid, decimated to `tris` with the rim locked."""
    from mathutils.geometry import delaunay_2d_cdt
    poly = outline_of(pid)
    ring = resample_closed(offset_poly(poly, TOP_INSET), step)
    xs, ys = hg['xs'], hg['ys']
    gx, gy = np.meshgrid(xs, ys)
    pts = np.stack([gx.ravel(), gy.ravel()], 1)
    ip = pts[inside(pts, offset_poly(poly, TOP_INSET + 0.03))]
    nb = len(ring)
    verts2d = [Vector((float(x), float(y))) for x, y in ring] + [Vector((float(x), float(y))) for x, y in ip]
    edges = [(i, (i + 1) % nb) for i in range(nb)]
    vco, _e, fcs, orig_v, _oe, _of = delaunay_2d_cdt(verts2d, edges, [list(range(nb))], 1, 1e-7)
    xy = np.array([[v.x, v.y] for v in vco])
    z = bilinear(hg, 'Gf', xy)
    rim = np.array([any(o < nb for o in ov) for ov in orig_v])
    name = f'plate_{pid}_top'
    old = bpy.data.objects.get(name)
    if old:
        me_old = old.data; bpy.data.objects.remove(old, do_unlink=True); bpy.data.meshes.remove(me_old)
    me = bpy.data.meshes.new(name)
    me.from_pydata([(float(x), float(y), float(zz)) for (x, y), zz in zip(xy, z)], [], [list(f) for f in fcs])
    me.update()
    ob = bpy.data.objects.new(name, me)
    collection('BOARD').objects.link(ob)
    vg = ob.vertex_groups.new(name='rim')
    vg.add([int(i) for i in np.nonzero(rim)[0]], 1.0, 'REPLACE')
    n0 = len(me.polygons)
    mod = ob.modifiers.new('dec', 'DECIMATE')
    mod.decimate_type = 'COLLAPSE'; mod.ratio = min(1.0, tris / max(1, n0)); mod.use_collapse_triangulate = True
    mod.vertex_group = 'rim'; mod.invert_vertex_group = True; mod.vertex_group_factor = 100.0
    with bpy.context.temp_override(object=ob, active_object=ob):
        bpy.ops.object.modifier_apply(modifier='dec')
    for p in me.polygons:
        p.use_smooth = True
    # planar UVs over the piece bbox
    u0, v0, size = uv_box(pid)
    uvl = me.uv_layers.new(name='UVMap')
    co = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    li = np.empty(len(me.loops), dtype=np.int64); me.loops.foreach_get('vertex_index', li)
    uv = np.stack([(co[li, 0] - u0) / size, (co[li, 1] - v0) / size], 1).ravel()
    uvl.data.foreach_set('uv', uv)
    return ob, n0, len(me.polygons)


def sock(node, ident):
    return next(s for s in node.inputs if s.identifier == ident)


def strip_objects(pid, src, hg):
    """Delete source faces of the big fused objects (prop slots), above the ground estimate."""
    if not BUILD[pid].get('strip') or not hg['big'].any():
        return 0
    me = src.data
    co = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    M = np.array(src.matrix_world)
    wco = co @ M[:3, :3].T + M[:3, 3]
    xs, ys = hg['xs'], hg['ys']
    ii = np.clip(np.rint((wco[:, 0] - xs[0]) / GRID).astype(np.int64), 0, len(xs) - 1)
    jj = np.clip(np.rint((wco[:, 1] - ys[0]) / GRID).astype(np.int64), 0, len(ys) - 1)
    mark = hg['big'][jj, ii] & (wco[:, 2] > hg['Gc'][jj, ii] + 0.06)
    tri = np.empty(len(me.polygons) * 3, dtype=np.int64); me.polygons.foreach_get('vertices', tri); tri = tri.reshape(-1, 3)
    dead = mark[tri].all(1)
    bm = bmesh.new(); bm.from_mesh(me); bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.faces[i] for i in np.nonzero(dead)[0]], context='FACES')
    bm.to_mesh(me); bm.free()
    return int(dead.sum())


def plate_material(pid, size=2048):
    name = f'MAT_plate_{pid}'
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    try:
        m.use_nodes = True
    except Exception:
        pass
    nt = m.node_tree
    for n in list(nt.nodes):
        if n.type not in ('BSDF_PRINCIPLED', 'OUTPUT_MATERIAL'):
            nt.nodes.remove(n)
    p = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    sock(p, 'Roughness').default_value = 0.88
    sock(p, 'Metallic').default_value = 0.0
    imgs = {}
    for kind, fill, cs in (('color', (1, 0, 1, 1), 'sRGB'), ('normal', (0.5, 0.5, 1.0, 1), 'Non-Color')):
        iname = f'plate_{pid}_{kind}'
        old = bpy.data.images.get(iname)
        if old:
            bpy.data.images.remove(old)
        img = bpy.data.images.new(iname, size, size, alpha=False)
        img.generated_color = fill
        img.colorspace_settings.name = cs
        imgs[kind] = img
    tc = nt.nodes.new('ShaderNodeTexImage'); tc.image = imgs['color']; tc.name = 'TEX_color'
    tn = nt.nodes.new('ShaderNodeTexImage'); tn.image = imgs['normal']; tn.name = 'TEX_normal'
    nm = nt.nodes.new('ShaderNodeNormalMap'); nm.name = 'NRM'
    return m, imgs


def link_material(m):
    nt = m.node_tree
    p = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    nt.links.new(nt.nodes['TEX_color'].outputs['Color'], sock(p, 'Base Color'))
    nt.links.new(nt.nodes['TEX_normal'].outputs['Color'], nt.nodes['NRM'].inputs['Color'])
    nt.links.new(nt.nodes['NRM'].outputs['Normal'], sock(p, 'Normal'))


def inpaint_image(img, key_rgb=(1, 0, 1)):
    """Fill pixels left at the key colour (bake misses) from their neighbours, multi-scale."""
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32); img.pixels.foreach_get(px)
    a = px.reshape(h, w, 4)
    miss = (np.abs(a[..., 0] - key_rgb[0]) < 0.02) & (np.abs(a[..., 1] - key_rgb[1]) < 0.02) & (np.abs(a[..., 2] - key_rgb[2]) < 0.02)
    n_miss = int(miss.sum())
    if n_miss == 0:
        return 0
    known = ~miss
    rgb = a[..., :3].astype(np.float64)
    # pull-push: average known pixels down a pyramid to 1x1, then fill misses top-down with smoothed upsampling
    levels = [(rgb * known[..., None], known.astype(np.float64))]
    while levels[-1][1].shape[0] > 1:
        c, k = levels[-1]
        H2, W2 = max(1, c.shape[0] // 2), max(1, c.shape[1] // 2)
        c2 = c[:H2 * 2, :W2 * 2].reshape(H2, 2, W2, 2, 3).sum((1, 3))
        k2 = k[:H2 * 2, :W2 * 2].reshape(H2, 2, W2, 2).sum((1, 3))
        levels.append((c2, k2))

    def box3(x):
        p = np.pad(x, ((1, 1), (1, 1), (0, 0)), mode='edge')
        return (p[:-2, :-2] + p[:-2, 1:-1] + p[:-2, 2:] + p[1:-1, :-2] + p[1:-1, 1:-1] + p[1:-1, 2:]
                + p[2:, :-2] + p[2:, 1:-1] + p[2:, 2:]) / 9.0

    fill = None
    for c, k in reversed(levels):
        avg = c / np.maximum(k[..., None], 1e-9)
        if fill is None:
            fill = np.where(k[..., None] > 0, avg, rgb[known].mean(0))
            continue
        up = np.repeat(np.repeat(fill, 2, 0), 2, 1)
        up = np.pad(up, ((0, max(0, avg.shape[0] - up.shape[0])), (0, max(0, avg.shape[1] - up.shape[1])), (0, 0)), mode='edge')
        up = box3(up[:avg.shape[0], :avg.shape[1]])
        fill = np.where(k[..., None] > 0, avg, up)
    out = np.where(miss[..., None], fill, rgb)
    a[..., :3] = out.astype(np.float32)
    img.pixels.foreach_set(a.ravel())
    return n_miss


def bake_top(pid, top, src, hg, size=2048, samples=8, cage=0.2, ray=0.5):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = samples
    for m in src.data.materials:
        if not m or not m.node_tree:
            continue
        for hp in [n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED']:
            s = sock(hp, 'Metallic')
            for l in list(s.links):
                m.node_tree.links.remove(l)
            s.default_value = 0.0
    mat, imgs = plate_material(pid, size)
    top.data.materials.clear(); top.data.materials.append(mat)
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    src.select_set(True); top.select_set(True); bpy.context.view_layer.objects.active = top
    nt = mat.node_tree
    t = {}
    import time as _t
    nt.nodes.active = nt.nodes['TEX_color']; t0 = _t.time()
    bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, use_selected_to_active=True, cage_extrusion=cage,
                        max_ray_distance=ray, margin=4, margin_type='EXTEND', use_clear=False)
    t['color'] = round(_t.time() - t0, 1)
    nt.nodes.active = nt.nodes['TEX_normal']; t0 = _t.time()
    bpy.ops.object.bake(type='NORMAL', normal_space='TANGENT', use_selected_to_active=True, cage_extrusion=cage,
                        max_ray_distance=ray, margin=4, margin_type='EXTEND', use_clear=False)
    t['normal'] = round(_t.time() - t0, 1)
    t['miss_px'] = inpaint_image(imgs['color'])
    link_material(mat)
    os.makedirs(WORK, exist_ok=True)
    for kind, img in imgs.items():
        img.filepath_raw = os.path.join(WORK, f'plate_{pid}_{kind}.png'); img.file_format = 'PNG'; img.save()
    return t


WALL_TEX_W = 2.8   # metres of wall per strata texture repeat
WALL_TEX_H = 1.6   # metres of wall per texture height (z = 0 .. surface)


def boundary_loops(me):
    """All boundary loops as vertex-index lists, walked edge by edge (each boundary edge used once)."""
    bm = bmesh.new(); bm.from_mesh(me)
    bm.verts.ensure_lookup_table(); bm.edges.ensure_lookup_table()
    adj = {}
    for e in bm.edges:
        if e.is_boundary:
            a, b = e.verts[0].index, e.verts[1].index
            adj.setdefault(a, []).append((b, e.index)); adj.setdefault(b, []).append((a, e.index))
    co = {i: tuple(bm.verts[i].co) for i in adj}
    bm.free()
    used = set()
    loops = []
    for a in adj:
        for b, ei in adj[a]:
            if ei in used:
                continue
            loop = [a]
            used.add(ei)
            cur = b
            for _ in range(len(adj) + 1):  # hard bound: never longer than the boundary
                if cur == a:
                    break
                loop.append(cur)
                nxt = [(v, k) for v, k in adj[cur] if k not in used]
                if not nxt:
                    break
                v, k = nxt[0]
                used.add(k)
                cur = v
            loops.append(loop)
    return loops, co


def boundary_loop(me):
    """The outer boundary loop (largest area), counter-clockwise, as (n, 3) coordinates."""
    loops, co = boundary_loops(me)
    best, best_a = None, -1.0
    for lp in loops:
        p = np.array([co[i] for i in lp])
        x, y = p[:, 0], p[:, 1]
        a = (x * np.roll(y, -1) - np.roll(x, -1) * y).sum() / 2
        if abs(a) > best_a:
            best, best_a = (p if a > 0 else p[::-1]), abs(a)
    return best, len(loops)


def strata_material():
    m = bpy.data.materials.get('MAT_strata')
    if m:
        return m
    m = bpy.data.materials.new('MAT_strata')
    try:
        m.use_nodes = True
    except Exception:
        pass
    p = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    sock(p, 'Base Color').default_value = (0.42, 0.30, 0.20, 1)
    sock(p, 'Roughness').default_value = 0.9
    return m


def build_walls(pid, top):
    """Chamfer band + vertical wall from the top surface rim down to z = 0, strata UVs by arc length and height."""
    ring, n_loops = boundary_loop(top.data)   # top rim (inset TOP_INSET)
    if n_loops != 1:
        print(f'[walls] {pid}: top has {n_loops} boundary loops, using the outer one')
    xy = ring[:, :2]
    prv, nxt = np.roll(xy, 1, 0), np.roll(xy, -1, 0)
    tng = nxt - prv
    tng /= np.maximum(np.linalg.norm(tng, axis=1, keepdims=True), 1e-9)
    out = np.stack([tng[:, 1], -tng[:, 0]], 1)  # outward for a CCW loop
    d = TOP_INSET - WALL_INSET
    cham = np.column_stack([xy + out * d, ring[:, 2] - CHAMFER])
    bot = np.column_stack([xy + out * d, np.zeros(len(xy))])
    n = len(ring)
    verts = np.vstack([ring, cham, bot])
    faces = []
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))            # chamfer band
        faces.append((n + i, n + j, 2 * n + j, 2 * n + i))  # wall
    name = f'plate_{pid}_wall'
    old = bpy.data.objects.get(name)
    if old:
        me_old = old.data; bpy.data.objects.remove(old, do_unlink=True); bpy.data.meshes.remove(me_old)
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, v)) for v in verts], [], faces)
    me.update()
    # UVs: u = arc length along the wall, v = height
    seg = np.linalg.norm(np.diff(np.vstack([cham[:, :2], cham[:1, :2]]), axis=0), axis=1)
    arc = np.concatenate([[0], np.cumsum(seg)])  # n+1 values, last closes the loop
    uvl = me.uv_layers.new(name='UVMap')
    uvs = []
    for f, (a, b, c, e) in zip(me.polygons, faces):
        for vi in (a, b, c, e):
            k = vi % n
            u = arc[k]
            if (vi in (b, c)) and k == 0:
                u = arc[n]  # seam: the closing segment ends at the full length
            uvs.append((u / WALL_TEX_W, verts[vi][2] / WALL_TEX_H))
    uvl.data.foreach_set('uv', np.array(uvs).ravel())
    me.materials.append(strata_material())
    ob = bpy.data.objects.new(name, me)
    collection('BOARD').objects.link(ob)
    return ob


def water_material():
    m = bpy.data.materials.get('MAT_water')
    if m:
        return m
    m = bpy.data.materials.new('MAT_water')
    try:
        m.use_nodes = True
    except Exception:
        pass
    p = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    sock(p, 'Base Color').default_value = (0.10, 0.42, 0.45, 1)
    sock(p, 'Roughness').default_value = 0.08
    return m


def build_water(pid, hg, cell=0.12):
    """Flat water surface over the water mask (grown 2 grid cells under the banks)."""
    if hg['wl'] is None:
        return None
    W = hg['water'].copy()
    for _ in range(2):
        g = W.copy(); g[1:] |= W[:-1]; g[:-1] |= W[1:]; g[:, 1:] |= W[:, :-1]; g[:, :-1] |= W[:, 1:]; W = g
    W &= hg['ins']
    xs, ys = hg['xs'], hg['ys']
    k = max(1, int(round(cell / GRID)))
    Hc, Wc = W.shape[0] // k, W.shape[1] // k
    cm = W[:Hc * k, :Wc * k].reshape(Hc, k, Wc, k).any((1, 3))
    vid = {}
    verts, faces = [], []

    def v(j, i):
        key = (j, i)
        if key not in vid:
            vid[key] = len(verts)
            verts.append((float(xs[0] + i * k * GRID), float(ys[0] + j * k * GRID), hg['wl']))
        return vid[key]

    for j in range(Hc):
        for i in range(Wc):
            if cm[j, i]:
                faces.append((v(j, i), v(j, i + 1), v(j + 1, i + 1), v(j + 1, i)))
    name = f'water_{pid}'
    old = bpy.data.objects.get(name)
    if old:
        me_old = old.data; bpy.data.objects.remove(old, do_unlink=True); bpy.data.meshes.remove(me_old)
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces); me.update()
    me.materials.append(water_material())
    ob = bpy.data.objects.new(name, me)
    collection('BOARD').objects.link(ob)
    return ob


def save_slots(pid, hg, fit):
    path = os.path.join(WORK, 'slots.json')
    data = {}
    if os.path.exists(path):
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
    data[pid] = {'slots': hg['slots'], 'water_level': hg['wl'], 'fit': fit}
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=1)


def build_plate(pid, tris=11000, size=2048):
    import time as _t
    T = {}
    t0 = _t.time()
    remove_src(pid)
    src = load_src(pid)
    fit = load_fit(pid)
    bvh = bvh_of(src)
    hg = height_grid(pid, src, bvh, fit)
    hg = process_grid(pid, hg, fit)
    T['grid'] = round(_t.time() - t0, 1)
    top, n0, n1 = top_mesh(pid, hg, tris=tris)
    T['mesh'] = round(_t.time() - t0, 1)
    src.matrix_world = place_matrix(pid, fit)
    bpy.context.view_layer.update()
    T['stripped'] = strip_objects(pid, src, hg)
    cage = max(0.2, hg['blend_dev'] + 0.08)
    T['bake'] = bake_top(pid, top, src, hg, size=size, cage=cage, ray=cage + 0.35)
    wall = build_walls(pid, top)
    water = build_water(pid, hg)
    save_slots(pid, hg, fit)
    remove_src(pid)
    T['total'] = round(_t.time() - t0, 1)
    T.update(top_tris=n1, wall_tris=len(wall.data.polygons) * 2, water=bool(water), slots=len(hg['slots']),
             blend_dev=round(hg['blend_dev'], 3), z=(round(float(hg['Gf'][hg['ins']].min()), 2), round(float(hg['Gf'][hg['ins']].max()), 2)))
    bpy.app.driver_namespace.setdefault('v2_hg', {})[pid] = hg
    return T
