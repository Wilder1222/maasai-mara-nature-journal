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
    # elephant: its grass is darker than the beach sand (not a shadow to refill), and grass grew under the trees
    'elephant': dict(ex=1.0, obj_w=0.36, obj_thr=0.040, outer_blend=True, water=True, strip=True,
                     tex_dark=0.0, tex_guide='raw'),
    'lion': dict(ex=1.0, obj_w=0.80, obj_thr=0.120, outer_blend=True, water=False, strip=True,
                 despike=7, dome=0.75, flat=[(1.8, 1.5, 0.6), (2.05, 0.6, 0.35), (2.3, 1.0, 0.3)]),
    'rhino': dict(ex=1.0, obj_w=0.26, obj_thr=0.030, outer_blend=True, water=False, strip=True),
    'buffalo': dict(ex=1.0, obj_w=0.10, obj_thr=0.030, outer_blend=True, water=False, strip=False),
    'giraffe': dict(ex=1.0, obj_w=0.45, obj_thr=0.050, outer_blend=True, water=False, strip=True),
    'zebra': dict(ex=0.65, obj_w=0.10, obj_thr=0.030, outer_blend=False, water=True, strip=False,
                  water_sat=0.15, water_blue=0.05),
    'cheetah': dict(ex=1.0, obj_w=0.36, obj_thr=0.040, outer_blend=True, water=False, strip=True),
    'wildebeest': dict(ex=1.0, obj_w=0.10, obj_thr=0.020, outer_blend=True, water=False, strip=False),
    'hippo': dict(ex=1.0, obj_w=0.70, obj_thr=0.040, outer_blend=False, water=True, strip=True,
                  water_sat=0.15, water_blue=0.05),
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


def _seg_x(a, b, c, d):
    """Intersection point of segments ab and cd (2D) or None."""
    r = b - a; s = d - c
    den = r[0] * s[1] - r[1] * s[0]
    if abs(den) < 1e-12:
        return None
    t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den
    u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den
    if 0 <= t <= 1 and 0 <= u <= 1:
        return a + r * t
    return None


def clean_ring(poly, max_loop=40):
    """Cut out the small self-intersection loops an inward offset makes at tight concave corners."""
    p = [np.asarray(q, dtype=np.float64) for q in poly]
    for _ in range(200):  # bounded: each pass removes one loop
        n = len(p)
        found = None
        for i in range(n):
            a, b = p[i], p[(i + 1) % n]
            for k in range(2, min(max_loop, n - 1)):
                j = (i + k) % n
                c, d = p[j], p[(j + 1) % n]
                x = _seg_x(a, b, c, d)
                if x is not None:
                    found = (i, k, x)
                    break
            if found:
                break
        if not found:
            break
        i, k, x = found
        keep = [p[(i + m) % n] for m in range(k + 1, n + 1)]  # from j+1 around to i
        p = keep + [x]
    return np.array(p)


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


def is_water(col, sat_min=0.22, blue_min=0.08):
    r, g, b = col[..., 0], col[..., 1], col[..., 2]
    mx = np.maximum(np.maximum(r, g), b); mn = np.minimum(np.minimum(r, g), b)
    sat = (mx - mn) / np.maximum(mx, 1e-6)
    # blue-green water: blue and green both clearly above red
    return (b > r + blue_min) & (g > r + 0.04) & (sat > sat_min) & (mx > 0.25)


def sliding_median(a, k):
    """k x k median filter (edge padded)."""
    h = k // 2
    b = np.pad(a, ((h, k - 1 - h), (h, k - 1 - h)), mode='edge')
    return np.median(np.lib.stride_tricks.sliding_window_view(b, (k, k)), axis=(-2, -1))


def depth_in(mask, n):
    """Approximate distance (in cells, capped at n) of each mask cell from the mask border."""
    d = np.zeros(mask.shape)
    m = mask.copy()
    for _ in range(n):
        m = erode(m, 1)
        if not m.any():
            break
        d += m
    return d


def grow(mask, n):
    m = mask.copy()
    for _ in range(n):
        g = m.copy(); g[1:] |= m[:-1]; g[:-1] |= m[1:]; g[:, 1:] |= m[:, :-1]; g[:, :-1] |= m[:, 1:]; m = g
    return m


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
    # thin twigs and dead bushes sample as random spikes on the 4 cm grid: clip them to the local median
    if cfg.get('despike'):
        med = sliding_median(raw, cfg['despike'])
        raw = np.where(raw - med > cfg.get('spike_h', 0.06), med, raw)
    # fused objects: grey opening removes bumps narrower than the window (first pass also gives the ground
    # estimate; extra passes with a smaller window and threshold catch bushes without flagging the terrain)
    obj = np.zeros(raw.shape, dtype=bool)
    opened = None
    for ow, othr in cfg.get('obj_passes', [(cfg['obj_w'], cfg['obj_thr'])]):
        w = max(3, int(round(ow * s / GRID)))
        op = sliding(sliding(raw, w, np.min), w, np.max)
        obj |= (raw - op) > othr * s * ex
        if opened is None:
            opened = op
    # grow the mask a little to take each object's skirt
    obj = grow(obj, 2)
    # objects worth keeping in the plate itself (e.g. a good boulder): drop their component from the mask
    if cfg.get('keep'):
        _c, lab_o = components(obj)
        for kx, ky in cfg['keep']:
            i = int(round((kx - xs[0]) / GRID)); j = int(round((ky - ys[0]) / GRID))
            if 0 <= j < G.shape[0] and 0 <= i < G.shape[1] and lab_o[j, i]:
                obj[lab_o == lab_o[j, i]] = False
    # circles (world x, y, r) to flatten without making a prop slot (bushes left as a texture on the ground)
    flat = np.zeros(raw.shape, dtype=bool)
    for fx, fy, fr in cfg.get('flat', []):
        flat |= (gx - fx) ** 2 + (gy - fy) ** 2 < fr * fr
    obj |= flat
    ground = blur(opened, 2.0)
    # under the objects: continue the surrounding terrain smoothly (propagate, then Laplace-smooth the hole)
    Gc = fill_nearest(raw, ~obj)
    for _ in range(300):
        nb = (np.roll(Gc, 1, 0) + np.roll(Gc, -1, 0) + np.roll(Gc, 1, 1) + np.roll(Gc, -1, 1)) / 4
        Gc = np.where(obj, nb, raw)
    Gc = np.where(obj, np.minimum(Gc, np.maximum(ground, raw.min())), raw) if cfg.get('fill_low') else Gc
    # props: one slot per large object blob inside the piece; only these get cut out of the source
    comps, lab = components(obj & ins & ~flat)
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
    # the Laplace fill under a wide object rises towards its rocky skirt (a dome): pull each big hole down
    # towards the ground level of a ring around it, more towards its middle
    if cfg.get('dome') and big.any():
        _c, lab_b = components(big)
        dep = blur(depth_in(big, 15), 3.0)
        for cid in range(1, lab_b.max() + 1):
            comp = lab_b == cid
            ring = grow(comp, 10) & ~obj
            if not ring.any():
                continue
            L = float(np.percentile(raw[ring], 40))
            f = cfg['dome'] * smoothstep(dep / 15.0)
            Gc = np.where(comp & (Gc > L), L + (Gc - L) * (1 - f), Gc)
    # water: blue-green colour, not under an object
    water = np.zeros_like(ins)
    wl = None
    if cfg['water']:
        water = is_water(col, cfg.get('water_sat', 0.22), cfg.get('water_blue', 0.08)) & hit & ins & ~obj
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
    # where water reaches the outer board edge, a thin rim at the water line keeps it in its basin
    if wl is not None and not cfg['outer_blend']:
        d_out = seg_dist(pts, poly, outer).reshape(G.shape)
        near = blur(water.astype(np.float64), 3.0) > 0.02
        rim = near & (d_out < 0.16)
        Gf = np.where(rim, np.maximum(Gf, wl + 0.015), Gf)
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
    ring = resample_closed(clean_ring(offset_poly(poly, TOP_INSET)), step)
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


def _gauss_img(a, sigma):
    """Separable Gaussian blur of an (H, W, C) array, via FFT-free box approximation (3 box passes)."""
    r = max(1, int(round(sigma)))
    out = a
    for _ in range(3):
        for axis in (0, 1):
            pad = [(0, 0)] * out.ndim
            pad[axis] = (r + 1, r)
            c = np.cumsum(np.pad(out, pad, mode='edge'), axis=axis)
            hi = np.take(c, np.arange(2 * r + 1, c.shape[axis]), axis=axis)
            lo = np.take(c, np.arange(0, c.shape[axis] - 2 * r - 1), axis=axis)
            out = (hi - lo) / (2 * r + 1)
    return out


def texel_mask(pid, hg, key, size):
    """Bool (size, size) texel mask for a world-grid mask hg[key], through the planar UV box."""
    u0, v0, box = uv_box(pid)
    c = (np.arange(size) + 0.5) / size * box
    X = u0 + c[None, :]
    Y = v0 + c[:, None]
    ii = np.clip(np.rint((X - hg['xs'][0]) / GRID).astype(np.int64), 0, len(hg['xs']) - 1)
    jj = np.clip(np.rint((Y - hg['ys'][0]) / GRID).astype(np.int64), 0, len(hg['ys']) - 1)
    ii = np.broadcast_to(ii, (size, size)); jj = np.broadcast_to(jj, (size, size))
    return hg[key][jj, ii]


LUMW = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)


def _down(a, k):
    """Mean-pool an (H, W[, C]) array by k (H and W divisible by k)."""
    H, W = a.shape[:2]
    return a.reshape((H // k, k, W // k, k) + a.shape[2:]).mean((1, 3))


def _geo_grow(seed, allow, n):
    """Grow `seed` by up to n 4-neighbour steps, only through `allow` cells."""
    m = seed & allow
    for _ in range(n):
        g = m.copy(); g[1:] |= m[:-1]; g[:-1] |= m[1:]; g[:, 1:] |= m[:, :-1]; g[:, :-1] |= m[:, 1:]
        g &= allow
        if np.array_equal(g, m):
            break
        m = g
    return m


def _smooth_target(a, w, sigmas=(40, 120, 360), lam=(1.0, 0.1, 0.01)):
    """Low-frequency colour of the weighted pixels as a mixture of normalized blurs: the finest scale wins wherever
    it has support, coarser scales take over smoothly deep inside big holes (no seams between the scales)."""
    num, den = 0.0, 0.0
    for s, l in zip(sigmas, lam):
        num = num + l * _gauss_img((a * w[..., None]).astype(np.float32), s)
        den = den + l * _gauss_img(w[..., None].astype(np.float32), s)
    gm = a[w > 0].mean(0) if (w > 0).any() else a.reshape(-1, a.shape[-1]).mean(0)
    return np.where(den > 1e-7, num / np.maximum(den, 1e-7), gm)


def clean_object_texture(pid, hg, imgs, patch=112, seed=7):
    """Under the removed big objects the bake shows trunk stubs, holes, dark skirts and contact shadows. Refill
    those texels by texture bombing: jittered Hann-windowed patches of clean ground near the hole, picked to match
    the local ground colour and blended with a variance-preserving sum (overlaps keep their contrast) on top of a
    smooth low-frequency colour taken from the clean ground around the hole.
    BUILD keys: tex_pocket (m2, ground pockets boxed in by objects that get refilled too), tex_dark (dark ground
    joined to the hole below this fraction of the median ground luminance is refilled), tex_tol (donor colour
    tolerance), tex_guide='raw' (target colour from the raw bake's hue instead of the clean ground around the
    hole)."""
    cfg = BUILD[pid]
    if not cfg.get('strip') or not hg['big'].any():
        return 0
    img, nimg = imgs['color'], imgs['normal']
    size = img.size[0]
    # grid masks: the objects with their skirt (~0.3 m), plus small pockets of ground boxed in between them
    bt = grow(hg['big'], 7)
    watg = grow(hg['water'], 3)
    pockets, _ = components(~bt & hg['ins'] & ~watg)
    for cells in pockets:
        if len(cells) * GRID * GRID < cfg.get('tex_pocket', 1.5):
            bt.flat[cells] = True
    hg['big_tex'] = bt
    # not a donor and not part of the target colour: small objects, water, and the wet / bluish shore (~0.4 m)
    hg['busy_tex'] = grow(hg['obj'], 3) | grow(hg['water'], 10)
    hg['water_tex'] = watg
    M = texel_mask(pid, hg, 'big_tex', size)
    if not M.any():
        return 0
    INS = texel_mask(pid, hg, 'ins', size)
    BUSY = texel_mask(pid, hg, 'busy_tex', size)
    WAT = texel_mask(pid, hg, 'water_tex', size)
    px = np.empty(size * size * 4, dtype=np.float32); img.pixels.foreach_get(px)
    a = px.reshape(size, size, 4)
    rgb = a[..., :3].copy()
    npx = np.empty(size * size * 4, dtype=np.float32); nimg.pixels.foreach_get(npx)
    nrm = npx.reshape(size, size, 4)[..., :3] * 2.0 - 1.0
    lum = rgb @ LUMW
    clean = erode(INS, 12) & ~M & ~BUSY
    if not clean.any():
        return -1
    # dark ground joined to the hole (contact shadow / dark skirt baked into the source colours): refill it too
    k4 = 4
    ref = float(np.median(lum[clean]))
    lb4 = _gauss_img(_down(lum, k4)[..., None], 3)[..., 0]
    dark4 = (lb4 < cfg.get('tex_dark', 0.8) * ref) & (_down(INS.astype(np.float32), k4) > 0.5) \
        & (_down(WAT.astype(np.float32), k4) < 0.5)
    M4 = _down(M.astype(np.float32), k4) > 0.5
    sh4 = _geo_grow(grow(M4, 1), dark4, 40) & ~M4
    # ground pockets the shadow ring has closed off (texel level this time)
    ins4 = (_down(INS.astype(np.float32), k4) > 0.5) & (_down(WAT.astype(np.float32), k4) < 0.5)
    m4 = M4 | sh4
    tex_m2 = (k4 * uv_box(pid)[2] / size) ** 2
    for cells in components(~m4 & ins4)[0]:
        if len(cells) * tex_m2 < cfg.get('tex_pocket', 1.5):
            sh4.flat[cells] = True
    if sh4.any():
        M |= np.repeat(np.repeat(sh4, k4, 0), k4, 1)
        clean &= ~M
    hg['tex_M4'] = _down(M.astype(np.float32), k4) > 0.5
    dark = np.repeat(np.repeat(dark4, k4, 0), k4, 1)
    # donor centres: the whole patch window is clean (integral image), on a coarse grid; their mean colours
    P, h = patch, patch // 2
    ci = np.pad(np.cumsum(np.cumsum(clean.astype(np.int32), 0), 1), ((1, 0), (1, 0)))
    st = 8
    cy, cx = np.meshgrid(np.arange(h, size - h, st), np.arange(h, size - h, st), indexing='ij')
    win = ci[cy + h, cx + h] - ci[cy - h, cx + h] - ci[cy + h, cx - h] + ci[cy - h, cx - h]
    ok = win == P * P
    dy_, dx_ = cy[ok], cx[ok]
    if len(dy_) < 8:
        return -1
    cr = np.pad(np.cumsum(np.cumsum(rgb.astype(np.float64), 0), 1), ((1, 0), (1, 0), (0, 0)))
    mu = ((cr[dy_ + h, dx_ + h] - cr[dy_ - h, dx_ + h] - cr[dy_ + h, dx_ - h] + cr[dy_ - h, dx_ - h])
          / (P * P)).astype(np.float32)
    del cr
    # the colour the hole should have: smooth blend of the clean, not shadowed ground around it
    T = _smooth_target(rgb, (INS & ~M & ~BUSY & ~dark).astype(np.float32)).astype(np.float32)
    if cfg.get('tex_guide') == 'raw':
        # when the clean ground is not what lay under the objects (a beach beside a canopy that grew on grass), let
        # the raw bake's low-pass colour pick, away from the hole's rim, the nearer of two clean-ground colours
        X = rgb[clean][::37]
        cc = np.array([np.percentile(X, 25, 0), np.percentile(X, 75, 0)])
        for _ in range(12):
            lab = ((X[:, None, :] - cc[None]) ** 2).sum(-1).argmin(1)
            cc = np.array([X[lab == k].mean(0) if (lab == k).any() else cc[k] for k in range(len(cc))])
        G4 = _gauss_img(_down(rgb, k4), 6)
        lab4 = ((G4[..., None, :] - cc[None, None]) ** 2).sum(-1).argmin(-1)
        Tg4 = _gauss_img(cc[lab4].astype(np.float32), 15)
        Tg = _gauss_img(np.repeat(np.repeat(Tg4, k4, 0), k4, 1), 3)
        deep = smoothstep((_gauss_img(M.astype(np.float32)[..., None], 40) - 0.5) / 0.4)
        T = (T * (1 - deep) + Tg * deep).astype(np.float32)
    rng = np.random.default_rng(seed)
    acc = np.zeros((size, size, 3), dtype=np.float32)
    nacc = np.zeros((size, size, 3), dtype=np.float32)
    e2 = np.zeros((size, size), dtype=np.float32)
    w1 = np.zeros((size, size), dtype=np.float32)
    wy = np.sin(np.pi * (np.arange(P) + 0.5) / P) ** 2
    W2 = (wy[:, None] * wy[None, :]).astype(np.float32)
    jj, ii = np.nonzero(M)
    y0, y1 = max(h, jj.min() - P), min(size - h, jj.max() + P)
    x0, x1 = max(h, ii.min() - P), min(size - h, ii.max() + P)
    Mi = np.pad(np.cumsum(np.cumsum(M.astype(np.int32), 0), 1), ((1, 0), (1, 0)))
    jit, tol = P // 8, cfg.get('tex_tol', 0.10)
    n_patch = n_far = 0
    for ty in range(y0, y1 + 1, h):
        for tx in range(x0, x1 + 1, h):
            oy, ox = rng.integers(-jit, jit + 1, 2)
            qy, qx = int(min(max(ty + oy, h), size - h)), int(min(max(tx + ox, h), size - h))
            ya, yb, xa, xb = max(0, qy - P), min(size, qy + P), max(0, qx - P), min(size, qx + P)
            if Mi[yb, xb] - Mi[ya, xb] - Mi[yb, xa] + Mi[ya, xa] == 0:
                continue  # this patch and its neighbours never touch the hole
            t = T[qy, qx]
            err = np.abs(mu - t).sum(1) / max(float(t.sum()), 1e-3)
            d2 = (dy_ - qy) ** 2 + (dx_ - qx) ** 2
            # deep inside a big hole draw from a wider ring of donors, so one nearby ground type does not take over
            K = int(min(len(d2), np.clip(60 + 0.5 * math.sqrt(float(d2.min())), 60, 400)))
            near = np.argpartition(d2, K - 1)[:K]
            pick = near[err[near] < tol]
            if len(pick) < 6:  # no donor of the wanted colour close by: the nearest ones of that colour anywhere
                good = np.nonzero(err < tol)[0]
                if len(good) >= 6:
                    pick = good[np.argpartition(d2[good], min(40, len(good) - 1))[:40]]
                    n_far += 1
                else:
                    pick = np.argpartition(err, 5)[:6]
            kk = pick[rng.integers(len(pick))]
            sy, sx = int(dy_[kk]), int(dx_[kk])
            dst = (slice(qy - h, qy + h), slice(qx - h, qx + h))
            d = rgb[sy - h:sy + h, sx - h:sx + h] - mu[kk]
            acc[dst] += d * W2[..., None]
            e2[dst] += (d * d).sum(-1) * W2
            ns = nrm[sy - h:sy + h, sx - h:sx + h]
            nacc[dst] += (ns - ns.mean((0, 1))) * W2[..., None]
            w1[dst] += W2
            n_patch += 1
    have = w1 > 1e-3
    w1s = np.maximum(w1, 1e-3)
    avg = acc / w1s[..., None]
    # overlaps of unrelated patches average their detail away: restore the mean detail energy of the patches that
    # met there (gain ~1 where one patch dominates, up to ~2 where four overlap evenly)
    e_patch = _gauss_img((e2 / w1s)[..., None], 6)[..., 0]
    e_avg = _gauss_img((avg * avg).sum(-1)[..., None], 6)[..., 0]
    gain = np.where(have, np.clip(np.sqrt(e_patch / np.maximum(e_avg, 1e-6)), 1.0, 2.0), 1.0)[..., None]
    fill = T + np.where(have[..., None], avg * gain, 0.0)
    nfill = np.where(have[..., None], nacc / w1s[..., None] * gain, 0.0) + np.array([0.0, 0.0, 1.0], dtype=np.float32)
    nfill /= np.maximum(np.linalg.norm(nfill, axis=-1, keepdims=True), 1e-6)
    soft = np.clip(_gauss_img(M.astype(np.float32)[..., None], 6)[..., 0] * 2.0, 0.0, 1.0)
    soft = np.where(M, 1.0, soft)[..., None]
    out = rgb * (1 - soft) + fill * soft
    a[..., :3] = np.clip(out, 0, 1).astype(np.float32)
    img.pixels.foreach_set(a.ravel())
    nout = nrm * (1 - soft) + nfill * soft
    nout /= np.maximum(np.linalg.norm(nout, axis=-1, keepdims=True), 1e-6)
    n4 = npx.reshape(size, size, 4)
    n4[..., :3] = (nout * 0.5 + 0.5).astype(np.float32)
    nimg.pixels.foreach_set(n4.ravel())
    hg['tex_patches'], hg['tex_far'] = n_patch, n_far
    return int(M.sum())


def reclean(pid, **kw):
    """Re-run clean_object_texture from the saved raw bake (plate_<pid>_<kind>_raw.png), no re-bake."""
    hg = bpy.app.driver_namespace['v2_hg'][pid]
    imgs = {}
    for kind in ('color', 'normal'):
        img = bpy.data.images[f'plate_{pid}_{kind}']
        raw = bpy.data.images.load(os.path.join(WORK, f'plate_{pid}_{kind}_raw.png'), check_existing=False)
        px = np.empty(raw.size[0] * raw.size[1] * 4, dtype=np.float32); raw.pixels.foreach_get(px)
        bpy.data.images.remove(raw)
        img.pixels.foreach_set(px)
        imgs[kind] = img
    n = clean_object_texture(pid, hg, imgs, **kw)
    for kind, img in imgs.items():
        img.filepath_raw = os.path.join(WORK, f'plate_{pid}_{kind}.png'); img.file_format = 'PNG'; img.save()
    return n


def bake_top(pid, top, src, hg, size=2048, samples=8, cage=0.2, ray=0.5):
    g = bake_top_gen(pid, top, src, hg, size, samples, cage, ray)
    try:
        while True:
            next(g)
    except StopIteration as e:
        return e.value


def bake_top_gen(pid, top, src, hg, size=2048, samples=8, cage=0.2, ray=0.5):
    """bake_top as a generator: yields after each bake so a timer can run it in steps."""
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
    yield 'color'
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    src.select_set(True); top.select_set(True); bpy.context.view_layer.objects.active = top
    nt.nodes.active = nt.nodes['TEX_normal']; t0 = _t.time()
    bpy.ops.object.bake(type='NORMAL', normal_space='TANGENT', use_selected_to_active=True, cage_extrusion=cage,
                        max_ray_distance=ray, margin=4, margin_type='EXTEND', use_clear=False)
    t['normal'] = round(_t.time() - t0, 1)
    yield 'normal'
    t['miss_px'] = inpaint_image(imgs['color'])
    os.makedirs(WORK, exist_ok=True)
    if BUILD[pid].get('strip'):  # the bake before the object clean-up, so reclean() can redo it without a bake
        for kind, img in imgs.items():
            img.filepath_raw = os.path.join(WORK, f'plate_{pid}_{kind}_raw.png'); img.file_format = 'PNG'; img.save()
    t['object_px'] = clean_object_texture(pid, hg, imgs)
    link_material(mat)
    for kind, img in imgs.items():
        img.filepath_raw = os.path.join(WORK, f'plate_{pid}_{kind}.png'); img.file_format = 'PNG'; img.save()
    return t


WALL_TEX_W = 4.0   # metres of wall per strata texture repeat
WALL_TEX_H = 1.6   # metres of wall per texture height, measured down from the rim (layers follow the terrain)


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


STRATA_PNG = os.path.join(WORK, 'wall_strata.png')


def make_strata_texture(side_png, box, out_png=STRATA_PNG, size=(1024, 512), fade=0.15):
    """Crop the soil-layer band (box = x0, y0, x1, y1 in image pixels, y from the top) out of a flat-lit side
    render of a Hyper3D plate and make it tile both ways (cross-fade the far end into the start)."""
    im = bpy.data.images.load(side_png, check_existing=False)
    w, h = im.size
    px = np.empty(w * h * 4, dtype=np.float32); im.pixels.foreach_get(px)
    bpy.data.images.remove(im)
    a = px.reshape(h, w, 4)[::-1, :, :3]  # top row first
    x0, y0, x1, y1 = box
    b = a[y0:y1, x0:x1]
    for axis in (1, 0):
        n = b.shape[axis]
        f = int(n * fade)
        keep = n - f
        t = (np.arange(f) / f).reshape((1, f, 1) if axis == 1 else (f, 1, 1))
        head = np.take(b, np.arange(f), axis=axis)
        tail = np.take(b, np.arange(keep, n), axis=axis)
        b = np.take(b, np.arange(keep), axis=axis).copy()
        if axis == 1:
            b[:, :f] = head * t + tail * (1 - t)
        else:
            b[:f] = head * t + tail * (1 - t)
    # resample to the output size (bilinear, separable)
    W, H = size
    yi = np.linspace(0, b.shape[0] - 1, H); xi = np.linspace(0, b.shape[1] - 1, W)
    y0i = np.floor(yi).astype(int); y1i = np.minimum(y0i + 1, b.shape[0] - 1); ty = (yi - y0i)[:, None, None]
    b = b[y0i] * (1 - ty) + b[y1i] * ty
    x0i = np.floor(xi).astype(int); x1i = np.minimum(x0i + 1, b.shape[1] - 1); tx = (xi - x0i)[None, :, None]
    b = b[:, x0i] * (1 - tx) + b[:, x1i] * tx
    out = bpy.data.images.new('wall_strata', W, H, alpha=False)
    rgba = np.concatenate([b[::-1], np.ones((H, W, 1))], 2).astype(np.float32)
    out.pixels.foreach_set(rgba.ravel())
    out.filepath_raw = out_png; out.file_format = 'PNG'; out.save()
    return out


def strata_material():
    m = bpy.data.materials.get('MAT_strata') or bpy.data.materials.new('MAT_strata')
    try:
        m.use_nodes = True
    except Exception:
        pass
    nt = m.node_tree
    p = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    sock(p, 'Roughness').default_value = 0.9
    sock(p, 'Metallic').default_value = 0.0
    img = bpy.data.images.get('wall_strata')
    if img is None and os.path.exists(STRATA_PNG):
        img = bpy.data.images.load(STRATA_PNG); img.name = 'wall_strata'
    if img is not None:
        tex = nt.nodes.get('TEX_strata') or nt.nodes.new('ShaderNodeTexImage')
        tex.name = 'TEX_strata'; tex.image = img
        nt.links.new(tex.outputs['Color'], sock(p, 'Base Color'))
    else:
        sock(p, 'Base Color').default_value = (0.42, 0.30, 0.20, 1)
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
            uvs.append((u / WALL_TEX_W, 1.0 - (ring[k, 2] - verts[vi][2]) / WALL_TEX_H))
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
    """Flat water plane over the water mask, grown ~0.4 m under the banks: the terrain hides the plane wherever
    it is higher, so the visible shore is the smooth line where plane and bank meet."""
    if hg['wl'] is None:
        return None
    W = hg['water'].copy()
    for _ in range(10):
        g = W.copy(); g[1:] |= W[:-1]; g[:-1] |= W[1:]; g[:, 1:] |= W[:, :-1]; g[:, :-1] |= W[:, 1:]; W = g
    # stay inside the piece walls
    xs, ys = hg['xs'], hg['ys']
    gx, gy = np.meshgrid(xs, ys)
    pts = np.stack([gx.ravel(), gy.ravel()], 1)
    W &= inside(pts, offset_poly(outline_of(pid), WALL_INSET + 0.02)).reshape(W.shape)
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
            verts.append((float(xs[0] + i * k * GRID), float(ys[0] + j * k * GRID), hg['wl'] - 0.01))
        return vid[key]

    cm = W[:Hc * k, :Wc * k].reshape(Hc, k, Wc, k).all((1, 3))  # whole cells only: never past the walls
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
    g = build_plate_gen(pid, tris, size)
    try:
        while True:
            next(g)
    except StopIteration as e:
        return e.value


def build_plate_gen(pid, tris=11000, size=2048):
    """build_plate as a generator (one yield per heavy stage) for run_jobs."""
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
    yield 'grid'
    top, n0, n1 = top_mesh(pid, hg, tris=tris)
    T['mesh'] = round(_t.time() - t0, 1)
    src.matrix_world = place_matrix(pid, fit)
    bpy.context.view_layer.update()
    T['stripped'] = strip_objects(pid, src, hg)
    yield 'mesh'
    cage = max(0.2, hg['blend_dev'] + 0.08)
    bg = bake_top_gen(pid, top, src, hg, size=size, cage=cage, ray=cage + 0.35)
    try:
        while True:
            yield next(bg)
    except StopIteration as e:
        T['bake'] = e.value
    wall = build_walls(pid, top)
    water = build_water(pid, hg)
    save_slots(pid, hg, fit)
    remove_src(pid)
    T['total'] = round(_t.time() - t0, 1)
    T.update(top_tris=n1, wall_tris=len(wall.data.polygons) * 2, water=bool(water), slots=len(hg['slots']),
             blend_dev=round(hg['blend_dev'], 3), z=(round(float(hg['Gf'][hg['ins']].min()), 2), round(float(hg['Gf'][hg['ins']].max()), 2)))
    bpy.app.driver_namespace.setdefault('v2_hg', {})[pid] = hg
    return T


def rebake_gen(pid, size=2048):
    """Bake the existing top again from a fresh source (big objects stripped): rewrites the raw and the cleaned
    textures, keeps the meshes. Needs the plate's grid in driver_namespace['v2_hg']."""
    import time as _t
    t0 = _t.time()
    hg = bpy.app.driver_namespace['v2_hg'][pid]
    top = bpy.data.objects[f'plate_{pid}_top']
    remove_src(pid)
    src = load_src(pid)
    src.matrix_world = place_matrix(pid, load_fit(pid))
    bpy.context.view_layer.update()
    T = {'stripped': strip_objects(pid, src, hg)}
    yield 'strip'
    cage = max(0.2, hg['blend_dev'] + 0.08)
    bg = bake_top_gen(pid, top, src, hg, size=size, cage=cage, ray=cage + 0.35)
    try:
        while True:
            yield next(bg)
    except StopIteration as e:
        T['bake'] = e.value
    remove_src(pid)
    T['total'] = round(_t.time() - t0, 1)
    return T


def _ui_override():
    wm = bpy.context.window_manager
    win = wm.windows[0] if wm and wm.windows else None
    if not win:
        return {}
    area = next((a for a in win.screen.areas if a.type == 'VIEW_3D'), win.screen.areas[0])
    return dict(window=win, screen=win.screen, area=area)


def run_jobs(pids, save=True, gen=None):
    """Build plates one stage per timer tick (each stage < ~2 min), saving the .blend after each plate.
    gen: the per-plate generator (default build_plate_gen; rebake_gen for textures only).
    Progress in bpy.app.driver_namespace['v2_jobs'] ('log', 'done')."""
    gen = gen or build_plate_gen
    import time as _t
    ns = bpy.app.driver_namespace
    J = {'queue': list(pids), 'log': [], 'gen': None, 'pid': None, 'done': False, 't0': 0.0}
    ns['v2_jobs'] = J

    def tick():
        if J['done']:
            return None
        with bpy.context.temp_override(**_ui_override()):
            try:
                if J['gen'] is None:
                    if not J['queue']:
                        J['done'] = True
                        return None
                    J['pid'] = J['queue'].pop(0)
                    J['gen'] = gen(J['pid'])
                    J['t0'] = _t.time()
                stage = next(J['gen'])
                J['log'].append((J['pid'], stage, round(_t.time() - J['t0'], 1)))
            except StopIteration as e:
                J['log'].append((J['pid'], 'done', e.value))
                J['gen'] = None
                if save:
                    bpy.ops.wm.save_mainfile()
            except Exception as e:  # keep going with the next plate, report the error
                import traceback
                J['log'].append((J['pid'], 'error', traceback.format_exc()[-1500:]))
                J['gen'] = None
        return 0.2

    bpy.app.timers.register(tick, first_interval=0.2)
    return J


def build_base(half=10.0, inset=0.06, top=0.30, bottom=-0.02):
    """Dark slab under the whole board, hidden behind the outer walls: the 6 cm grooves between plates show
    it as a thin dark seam instead of the background."""
    name = 'board_base'
    old = bpy.data.objects.get(name)
    if old:
        me_old = old.data; bpy.data.objects.remove(old, do_unlink=True); bpy.data.meshes.remove(me_old)
    h = half - inset
    vs = [(-h, -h, bottom), (h, -h, bottom), (h, h, bottom), (-h, h, bottom),
          (-h, -h, top), (h, -h, top), (h, h, top), (-h, h, top)]
    fs = [(4, 5, 6, 7), (0, 3, 2, 1), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    me = bpy.data.meshes.new(name); me.from_pydata(vs, [], fs); me.update()
    m = bpy.data.materials.get('MAT_groove') or bpy.data.materials.new('MAT_groove')
    try:
        m.use_nodes = True
    except Exception:
        pass
    p = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    sock(p, 'Base Color').default_value = (0.035, 0.026, 0.02, 1)
    sock(p, 'Roughness').default_value = 1.0
    me.materials.append(m)
    ob = bpy.data.objects.new(name, me)
    collection('BOARD').objects.link(ob)
    return ob
