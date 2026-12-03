"""Natural seams between the plates (user request: 板块之间的拼接线要自然过渡).

The plate tops were built 5 cm inside each piece outline, which left a 10 cm dark groove between neighbours.
  extend_rims(pid)   moves the top's rim vertices along internal edges onto the shared outline (the outer board
                     edges keep their chamfer and strata wall), so neighbouring tops meet; planar UVs follow.
  seam_textures()    bakes the app's per-plate tint into the colour maps, then cross-fades colour and normal maps
                     across every internal edge: at the seam both plates show the same 50/50 mix (the share swings
                     with a noise along the seam), fading back to the plate's own map within ~0.3 m.
  groove_colour()    the board_base slab under the grooves goes soil brown, so any hairline left is not black.
  check_seams()      height mismatch across the seams (ray casts on both tops).

In Blender:  ns = bpy.app.driver_namespace; import runpy
             ns['v2s'] = runpy.run_path(r'D:\\study\\projects\\maasai-mara\\models\\scripts\\v2_seams.py')
             ns['v2s']['extend_all'](); ns['v2s']['seam_textures'](); ns['v2s']['check_seams']()
The original maps are kept in models/work/board/pre_seam/ (re-runs start from them).
"""
import json
import math
import os
import shutil

import bpy
import bmesh
import numpy as np

ROOT = r'D:\study\projects\maasai-mara'
WORK = os.path.join(ROOT, 'models', 'work', 'board')
BACKUP = os.path.join(WORK, 'pre_seam')
TILES = ('zebra', 'cheetah', 'hippo', 'buffalo', 'rhino', 'wildebeest', 'lion', 'elephant', 'giraffe', 'leopard')
# The app's colour-map tints (src/scene/look.ts PLATE_TINT, linear RGB) move into the maps here.
TINT = {
    'leopard': (1.15, 1.2, 1.25), 'elephant': (1.06, 1.05, 0.93), 'lion': (0.81, 0.86, 0.84), 'rhino': (0.84, 0.81, 0.75),
    'buffalo': (0.81, 0.98, 1.03), 'giraffe': (1.22, 1.17, 1.22), 'zebra': (0.89, 0.9, 0.77), 'cheetah': (0.85, 0.84, 0.75),
    'wildebeest': (1.0, 1.01, 0.85), 'hippo': (0.88, 1.01, 1.08),
}

_P = None


def plates():
    global _P
    if _P is None:
        with open(os.path.join(WORK, 'partition.json'), encoding='utf-8') as f:
            _P = json.load(f)['plates']
    return _P


def outline(pid):
    p = plates()[pid]
    return np.asarray(p['outline'], dtype=np.float64), np.asarray(p['outer'], dtype=bool)


def uv_box(pid):
    """Same planar mapping as v2_plates.uv_box: (u0, v0, size) over the piece bbox."""
    poly, _ = outline(pid)
    mn, mx = poly.min(0), poly.max(0)
    return float(mn[0]) - 0.01, float(mn[1]) - 0.01, float(max(mx - mn)) + 0.02


def inside(points, poly):
    """Even-odd point-in-polygon. points (M,2), poly (N,2) -> bool (M,)."""
    x, y = points[:, 0][:, None], points[:, 1][:, None]
    a, b = poly, np.roll(poly, -1, 0)
    ax, ay, bx, by = a[:, 0][None], a[:, 1][None], b[:, 0][None], b[:, 1][None]
    cross = ((ay > y) != (by > y)) & (x < (bx - ax) * (y - ay) / np.where(by - ay == 0, 1e-12, by - ay) + ax)
    return (cross.sum(1) % 2) == 1


def nearest_on_segments(pts, a, b, chunk=4096):
    """For each point (M,2): distance to the nearest of the segments a[i]-b[i] (N,2), the nearest point on it and
    the segment index. Chunked, so a 512x512 grid against ~800 segments stays small in memory."""
    d = np.empty(len(pts)); q = np.empty((len(pts), 2)); k = np.empty(len(pts), dtype=np.int64)
    ab = b - a
    L2 = np.maximum((ab * ab).sum(1), 1e-18)
    for s in range(0, len(pts), chunk):
        p = pts[s:s + chunk]
        t = np.clip(((p[:, None, :] - a[None]) * ab[None]).sum(2) / L2[None], 0.0, 1.0)
        c = a[None] + t[..., None] * ab[None]
        dd = ((p[:, None, :] - c) ** 2).sum(2)
        j = dd.argmin(1)
        r = np.arange(len(p))
        d[s:s + chunk] = np.sqrt(dd[r, j]); q[s:s + chunk] = c[r, j]; k[s:s + chunk] = j
    return d, q, k


def internal_edges(pid):
    """Internal segments of a plate's outline: start, end, and the plate on the other side of each."""
    poly, outer = outline(pid)
    a, b = poly, np.roll(poly, -1, 0)
    keep = ~outer
    a, b = a[keep], b[keep]
    mid = (a + b) / 2
    tng = b - a
    tng /= np.maximum(np.linalg.norm(tng, axis=1, keepdims=True), 1e-12)
    out = np.stack([tng[:, 1], -tng[:, 0]], 1)
    # outward for a CCW outline; flip if the outline runs clockwise
    area = (poly[:, 0] * np.roll(poly[:, 1], -1) - np.roll(poly[:, 0], -1) * poly[:, 1]).sum() / 2
    if area < 0:
        out = -out
    probe = mid + out * 0.02
    nb = np.full(len(a), -1, dtype=np.int64)
    for i, other in enumerate(TILES):
        if other == pid:
            continue
        nb[inside(probe, outline(other)[0])] = i
    return a, b, nb


def outer_edges(pid):
    poly, outer = outline(pid)
    return poly[outer], np.roll(poly, -1, 0)[outer]


def extend_rims(pid, reach=0.09, end_clear=0.10):
    """Move the top's boundary vertices that sit along an internal edge (within `reach` of it, nearer to it than
    to the board edge, and more than `end_clear` from the board edge) onto that edge. z is kept: the tops are
    levelled to the board surface (or graded by the road) near the seams already. Then planar UVs again."""
    top = bpy.data.objects[f'plate_{pid}_top']
    me = top.data
    bm = bmesh.new(); bm.from_mesh(me)
    idx = sorted({v.index for e in bm.edges if e.is_boundary for v in e.verts})
    bm.free()
    co = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    pts = co[idx, :2]
    a, b, _nb = internal_edges(pid)
    d_in, q, _k = nearest_on_segments(pts, a, b)
    oa, ob = outer_edges(pid)
    d_out = nearest_on_segments(pts, oa, ob)[0] if len(oa) else np.full(len(pts), 1e9)
    move = (d_in < reach) & (d_in < d_out - 0.005) & (d_out > end_clear)
    sel = np.asarray(idx)[move]
    shift = d_in[move]
    co[sel, :2] = q[move]
    me.vertices.foreach_set('co', co.ravel())
    u0, v0, size = uv_box(pid)
    li = np.empty(len(me.loops), dtype=np.int64); me.loops.foreach_get('vertex_index', li)
    uv = np.stack([(co[li, 0] - u0) / size, (co[li, 1] - v0) / size], 1).ravel()
    me.uv_layers['UVMap'].data.foreach_set('uv', uv)
    me.update()
    return {'boundary': len(idx), 'moved': int(move.sum()), 'max_shift': round(float(shift.max()) if len(shift) else 0.0, 4),
            'mean_shift': round(float(shift.mean()) if len(shift) else 0.0, 4)}


def extend_all(pids=TILES):
    return {pid: extend_rims(pid) for pid in pids}


def groove_colour(rgb=(0.20, 0.13, 0.075)):
    """board_base (MAT_groove) from near-black to a dark soil brown (linear RGB)."""
    m = bpy.data.materials['MAT_groove']
    p = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    p.inputs['Base Color'].default_value = (*rgb, 1.0)
    return tuple(p.inputs['Base Color'].default_value)


def _srgb_to_lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def _lin_to_srgb(c):
    c = np.clip(c, 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


def _smoothstep(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3 - 2 * x)


def _noise(x, y, seed):
    """Smooth 0..1 noise over the board (a few crossed sines), to vary the cross-fade along a seam."""
    return np.clip(0.5 + 0.28 * np.sin(1.9 * x + 0.7 * seed + 0.6 * np.sin(1.3 * y + seed)) * np.sin(2.3 * y + 1.3 * seed)
                   + 0.22 * np.sin(3.7 * (0.6 * x + 0.8 * y) + 2.1 * seed), 0.0, 1.0)


def _backup(pid):
    os.makedirs(BACKUP, exist_ok=True)
    for kind in ('color', 'normal'):
        src, dst = os.path.join(WORK, f'plate_{pid}_{kind}.png'), os.path.join(BACKUP, f'plate_{pid}_{kind}.png')
        if not os.path.exists(dst):
            shutil.copy2(src, dst)


def _load_rgb(path):
    """Stored (encoded) RGB of a PNG as float32 (rows from the bottom, like Image.pixels)."""
    im = bpy.data.images.load(path, check_existing=False)
    w, h = im.size
    px = np.empty(w * h * 4, dtype=np.float32); im.pixels.foreach_get(px)
    bpy.data.images.remove(im)
    return px.reshape(h, w, 4)[..., :3].copy()


def _bilinear(img, fr, fc):
    """Sample img (H, W, C) at fractional pixel rows/cols (pixel centres at integers)."""
    H, W = img.shape[:2]
    fr = np.clip(fr, 0, H - 1.001); fc = np.clip(fc, 0, W - 1.001)
    r0, c0 = np.floor(fr).astype(np.int64), np.floor(fc).astype(np.int64)
    tr, tc = (fr - r0)[:, None], (fc - c0)[:, None]
    a, b = img[r0, c0].astype(np.float32), img[r0, c0 + 1].astype(np.float32)
    c, d = img[r0 + 1, c0].astype(np.float32), img[r0 + 1, c0 + 1].astype(np.float32)
    return (a * (1 - tc) + b * tc) * (1 - tr) + (c * (1 - tc) + d * tc) * tr


def _save(name, rgb, path):
    img = bpy.data.images[name]
    h, w = rgb.shape[:2]
    if tuple(img.size) != (w, h):
        img.scale(w, h)
    rgba = np.concatenate([rgb.astype(np.float32), np.ones((h, w, 1), dtype=np.float32)], 2)
    img.pixels.foreach_set(rgba.ravel())
    img.filepath_raw = path; img.file_format = 'PNG'; img.save()


_CACHE = {}


def _maps(pid):
    """The plate's original maps (from pre_seam/): tinted linear colour and decoded normal, float16."""
    if pid not in _CACHE:
        _backup(pid)
        c = _load_rgb(os.path.join(BACKUP, f'plate_{pid}_color.png'))
        lin = np.clip(_srgb_to_lin(c) * np.asarray(TINT[pid], dtype=np.float32), 0.0, 1.0).astype(np.float16)
        n = (_load_rgb(os.path.join(BACKUP, f'plate_{pid}_normal.png')) * 2 - 1).astype(np.float16)
        _CACHE[pid] = (lin, n)
    return _CACHE[pid]


def seam_texture(pid, D=0.30, share_swing=0.22, grid=512):
    """Tint + cross-fade one plate's colour and normal maps across its internal edges (see module doc).
    At distance d from the seam the neighbour's map, mirrored across the seam, weighs share * (1 - smoothstep(d / D')),
    D' = D * (0.7 .. 1.3) and share = 0.5 +- share_swing, both from a noise of the seam point."""
    lin_a, nrm_a = _maps(pid)
    H, W = lin_a.shape[:2]
    u0, v0, size = uv_box(pid)
    a, b, nb = internal_edges(pid)
    g = (np.arange(grid) + 0.5) / grid * size
    GX, GY = np.meshgrid(u0 + g, v0 + g)          # rows = y, like the image rows from the bottom
    d, q, k = nearest_on_segments(np.stack([GX.ravel(), GY.ravel()], 1), a, b)
    d = d.reshape(grid, grid); q = q.reshape(grid, grid, 2); nbk = nb[k].reshape(grid, grid)
    band = d < D * 1.35 + 2 * size / grid
    f = H // grid
    rr, cc = np.nonzero(np.repeat(np.repeat(band, f, 0), f, 1))
    gr, gc = (rr + 0.5) / H * grid - 0.5, (cc + 0.5) / W * grid - 0.5
    r0 = np.clip(np.floor(gr).astype(np.int64), 0, grid - 2); c0 = np.clip(np.floor(gc).astype(np.int64), 0, grid - 2)
    tr, tc = np.clip(gr - r0, 0, 1), np.clip(gc - c0, 0, 1)

    def bil(A):
        return (A[r0, c0] * (1 - tc) + A[r0, c0 + 1] * tc) * (1 - tr) + (A[r0 + 1, c0] * (1 - tc) + A[r0 + 1, c0 + 1] * tc) * tr

    dd, qx, qy = bil(d), bil(q[..., 0]), bil(q[..., 1])
    nbi = nbk[np.clip(np.rint(gr).astype(np.int64), 0, grid - 1), np.clip(np.rint(gc).astype(np.int64), 0, grid - 1)]
    X, Y = u0 + (cc + 0.5) / W * size, v0 + (rr + 0.5) / H * size
    fall = 1 - _smoothstep(dd / (D * (0.7 + 0.6 * _noise(qx, qy, 1.0))))
    col = lin_a.astype(np.float32)
    nrm = nrm_a.astype(np.float32)
    stats = {}
    for bi in np.unique(nbi[(fall > 1e-3) & (nbi >= 0)]):
        other = TILES[int(bi)]
        m = (fall > 1e-3) & (nbi == bi)
        s = 1.0 if pid < other else -1.0
        w = ((0.5 + s * share_swing * (2 * _noise(qx[m] * 1.7, qy[m] * 1.7, 4.0) - 1)) * fall[m]).astype(np.float32)[:, None]
        lin_b, nrm_b = _maps(other)
        ub, vb, sb = uv_box(other)
        HB, WB = lin_b.shape[:2]
        px_, py_ = 2 * qx[m] - X[m], 2 * qy[m] - Y[m]
        fr, fc = (py_ - vb) / sb * HB - 0.5, (px_ - ub) / sb * WB - 0.5
        ri, ci = rr[m], cc[m]
        col[ri, ci] = (1 - w) * col[ri, ci] + w * _bilinear(lin_b, fr, fc)
        nrm[ri, ci] = (1 - w) * nrm[ri, ci] + w * _bilinear(nrm_b, fr, fc)
        stats[other] = int(m.sum())
    # untouched texels keep the tint only; renormalise the normals that were mixed
    nl = np.linalg.norm(nrm, axis=2, keepdims=True)
    nrm = nrm / np.maximum(nl, 1e-6)
    _save(f'plate_{pid}_color', _lin_to_srgb(col), os.path.join(WORK, f'plate_{pid}_color.png'))
    _save(f'plate_{pid}_normal', nrm * 0.5 + 0.5, os.path.join(WORK, f'plate_{pid}_normal.png'))
    return {'texels': {k_: v for k_, v in stats.items()}, 'band': int(len(rr))}


def seam_textures(pids=TILES, **kw):
    out = {pid: seam_texture(pid, **kw) for pid in pids}
    _CACHE.clear()
    return out


def check_seams(step=0.05, off=0.012):
    """Along every internal edge: is there top surface just inside each side, and how far apart are the two
    heights? Returns per plate pair: samples, holes (no surface on a side), max and mean |dz| (m)."""
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    bvh = {}
    for pid in TILES:
        o = bpy.data.objects[f'plate_{pid}_top']
        bm = bmesh.new(); bm.from_mesh(o.data); bm.transform(o.matrix_world)
        bvh[pid] = BVHTree.FromBMesh(bm); bm.free()
    down = Vector((0, 0, -1))
    res = {}
    for pid in TILES:
        a, b, nb = internal_edges(pid)
        for i in range(len(a)):
            if nb[i] < 0:
                continue
            other = TILES[int(nb[i])]
            if other < pid:
                continue                      # each pair once
            L = float(np.linalg.norm(b[i] - a[i]))
            n = max(1, int(L / step))
            t = (b[i] - a[i]) / max(L, 1e-9)
            out = np.array([t[1], -t[0]])
            for j in range(n):
                p = a[i] + (b[i] - a[i]) * (j + 0.5) / n
                za = bvh[pid].ray_cast(Vector((p[0] - out[0] * off, p[1] - out[1] * off, 20)), down)[0]
                zb = bvh[other].ray_cast(Vector((p[0] + out[0] * off, p[1] + out[1] * off, 20)), down)[0]
                if za is None or zb is None:   # outward may point the other way: try the swap
                    za = za or bvh[pid].ray_cast(Vector((p[0] + out[0] * off, p[1] + out[1] * off, 20)), down)[0]
                    zb = zb or bvh[other].ray_cast(Vector((p[0] - out[0] * off, p[1] - out[1] * off, 20)), down)[0]
                r = res.setdefault(f'{pid}|{other}', [0, 0, 0.0, 0.0])
                r[0] += 1
                if za is None or zb is None:
                    r[1] += 1
                    continue
                dz = abs(za.z - zb.z)
                r[2] = max(r[2], dz); r[3] += dz
    return {k: {'n': v[0], 'holes': v[1], 'max_dz': round(v[2], 4), 'mean_dz': round(v[3] / max(1, v[0] - v[1]), 4)} for k, v in res.items()}


def _project(pts, a, b):
    """Nearest point parameter on the closed outline (segments a[i]-b[i]): distance, segment index, t in [0, 1]."""
    ab = b - a
    L2 = np.maximum((ab * ab).sum(1), 1e-18)
    t = np.clip(((pts[:, None, :] - a[None]) * ab[None]).sum(2) / L2[None], 0.0, 1.0)
    c = a[None] + t[..., None] * ab[None]
    dd = ((pts[:, None, :] - c) ** 2).sum(2)
    k = dd.argmin(1)
    r = np.arange(len(pts))
    return np.sqrt(dd[r, k]), k, t[r, k]


def zip_rim(pid, tol=0.002, max_insert=40):
    """After extend_rims: where two consecutive boundary vertices both sit on an internal edge, put every outline
    vertex between them into the boundary (a fan to the boundary face's third vertex). The boundary then runs
    through the outline vertices themselves, which neighbouring plates share, so the seam closes without slivers
    where a long boundary edge cut across a curve."""
    top = bpy.data.objects[f'plate_{pid}_top']
    me = top.data
    poly, outer = outline(pid)
    n = len(poly)
    a, b = poly, np.roll(poly, -1, 0)
    bm = bmesh.new(); bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    bnd = [e for e in bm.edges if e.is_boundary]
    vids = sorted({v.index for e in bnd for v in e.verts})
    xy = np.array([[bm.verts[i].co.x, bm.verts[i].co.y] for i in vids])
    d, k, t = _project(xy, a, b)
    info = {vid: (float(d[j]), int(k[j]), float(t[j])) for j, vid in enumerate(vids)}
    inserted = faces = 0
    for e in bnd:
        if len(e.link_faces) != 1:
            continue
        f = e.link_faces[0]
        if len(f.verts) != 3:
            continue
        lp = next(l for l in f.loops if l.edge == e)
        u, v = lp.vert, lp.link_loop_next.vert
        w = lp.link_loop_next.link_loop_next.vert
        du, ku, tu = info[u.index]; dv, kv, tv = info[v.index]
        if du > tol or dv > tol or outer[ku] or outer[kv]:
            continue
        su, sv = ku + tu, kv + tv
        span = (sv - su) % n
        if span <= 0 or span > n / 4:
            continue
        js = []
        j = int(math.floor(su)) + 1
        for _ in range(max_insert + 1):
            jj = j % n
            sj = float(j)
            if (sj - su) % n >= span - 1e-6:
                break
            if outer[jj] or outer[(jj - 1) % n]:
                js = None
                break
            pj = poly[jj]
            if min(math.hypot(pj[0] - u.co.x, pj[1] - u.co.y), math.hypot(pj[0] - v.co.x, pj[1] - v.co.y)) > 0.003:
                js.append(jj)
            j += 1
        if not js or len(js) > max_insert:
            continue
        zs = [u.co.z + (v.co.z - u.co.z) * (((jj - su) % n) / span) for jj in js]
        new = [bm.verts.new((float(poly[jj][0]), float(poly[jj][1]), float(z))) for jj, z in zip(js, zs)]
        smooth = f.smooth
        mat = f.material_index
        bm.faces.remove(f)
        chain = [u] + new + [v]
        for p0, p1 in zip(chain[:-1], chain[1:]):
            nf = bm.faces.new((p0, p1, w))
            nf.smooth = smooth; nf.material_index = mat
            faces += 1
        inserted += len(new)
    bm.normal_update()
    bm.to_mesh(me); bm.free()
    co = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    u0, v0, size = uv_box(pid)
    li = np.empty(len(me.loops), dtype=np.int64); me.loops.foreach_get('vertex_index', li)
    me.uv_layers['UVMap'].data.foreach_set('uv', np.stack([(co[li, 0] - u0) / size, (co[li, 1] - v0) / size], 1).ravel())
    me.update()
    return {'inserted': inserted, 'faces': faces, 'tris': len(me.polygons)}


def _seam_verts(pid, tol=0.002):
    """Boundary vertices of the plate top that lie on an internal edge: indices, coordinates, neighbour plate."""
    me = bpy.data.objects[f'plate_{pid}_top'].data
    bm = bmesh.new(); bm.from_mesh(me)
    vids = np.asarray(sorted({v.index for e in bm.edges if e.is_boundary for v in e.verts}), dtype=np.int64)
    bm.free()
    co = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    a, b, nb = internal_edges(pid)
    d, _q, k = nearest_on_segments(co[vids, :2], a, b)
    keep = d < tol
    return vids[keep], co[vids[keep]], nb[k[keep]]


def _tops_bvh():
    from mathutils.bvhtree import BVHTree
    bm = bmesh.new()
    for pid in TILES:
        o = bpy.data.objects[f'plate_{pid}_top']
        t = bmesh.new(); t.from_mesh(o.data); t.transform(o.matrix_world)
        tmp = bpy.data.meshes.new('_seam_tmp'); t.to_mesh(tmp); t.free()
        bm.from_mesh(tmp); bpy.data.meshes.remove(tmp)
    tree = BVHTree.FromBMesh(bm); bm.free()
    return tree


def _riders():
    """Things that sit on the plate tops and must follow a height change: road pieces (vertices) and the
    stop / poi / herd / perch points. Returns (kind, object, index or None, x, y, height above the tops)."""
    from mathutils import Vector
    tree, down = _tops_bvh(), Vector((0, 0, -1))
    out = []
    for o in bpy.data.objects:
        if o.type == 'MESH' and o.name.startswith('road_'):
            M = o.matrix_world
            for v in o.data.vertices:
                w = M @ v.co
                h = tree.ray_cast(Vector((w.x, w.y, 30)), down)[0]
                if h is not None:
                    out.append(('road', o, v.index, w.x, w.y, w.z - h.z))
        elif o.type == 'EMPTY' and o.name.split('_')[0] in ('stop', 'poi', 'herd', 'perch'):
            w = o.matrix_world.translation
            h = tree.ray_cast(Vector((w.x, w.y, 30)), down)[0]
            if h is not None:
                out.append(('point', o, None, w.x, w.y, w.z - h.z))
    return out


def level_seams(R=0.25, tol=0.002):
    """Both sides of every seam to the same height: each seam vertex moves half way to the neighbour's surface
    there, the change fading out over R into the plate; road pieces and points on the tops keep their height
    above the ground. Run after extend_rims and zip_rim."""
    from mathutils import Vector
    from mathutils.kdtree import KDTree
    riders = _riders()
    data = {pid: _seam_verts(pid, tol) for pid in TILES}
    trees = {}
    for pid, (vids, co, _nb) in data.items():
        kd = KDTree(max(1, len(vids)))
        for i, c in enumerate(co):
            kd.insert((float(c[0]), float(c[1]), 0.0), i)
        kd.balance()
        trees[pid] = kd

    def h_at(pid, x, y):
        _v, co, _n = data[pid]
        hits = trees[pid].find_n((x, y, 0.0), 2)
        if not hits or hits[0][2] > 0.03:
            return None
        if len(hits) == 1 or hits[0][2] < 1e-5:
            return float(co[hits[0][1]][2])
        (_p0, i0, d0), (_p1, i1, d1) = hits[0], hits[1]
        w = d0 / (d0 + d1)
        return float(co[i0][2]) * (1 - w) + float(co[i1][2]) * w

    delta = {}
    for pid, (vids, co, nbs) in data.items():
        dz = np.zeros(len(vids))
        for i in range(len(vids)):
            hb = h_at(TILES[int(nbs[i])], float(co[i][0]), float(co[i][1]))
            if hb is not None:
                dz[i] = (hb - float(co[i][2])) / 2
        delta[pid] = dz
    stats = {}
    for pid, (vids, co, _nb) in data.items():
        me = bpy.data.objects[f'plate_{pid}_top'].data
        allco = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', allco); allco = allco.reshape(-1, 3)
        dz = delta[pid]
        if not len(vids):
            continue
        for vi in range(len(allco)):
            _p, i, d = trees[pid].find((float(allco[vi][0]), float(allco[vi][1]), 0.0))
            if i is None or d >= R:
                continue
            allco[vi][2] += dz[i] * (1 - float(_smoothstep(np.array(d / R))))
        allco[vids, 2] = co[:, 2] + dz
        me.vertices.foreach_set('co', allco.ravel()); me.update()
        stats[pid] = {'seam_verts': len(vids), 'max_dz': round(float(np.abs(dz).max()), 4), 'mean_dz': round(float(np.abs(dz).mean()), 4)}
    # riders back onto the new surface
    tree, down = _tops_bvh(), Vector((0, 0, -1))
    moved = {'road': 0, 'point': 0}
    roads = {}
    for kind, o, vi, x, y, off in riders:
        h = tree.ray_cast(Vector((x, y, 30)), down)[0]
        if h is None:
            continue
        z = h.z + off
        if kind == 'road':
            roads.setdefault(o.name, (o, []))[1].append((vi, z))
        else:
            mw = o.matrix_world.copy()
            if abs(mw.translation.z - z) > 1e-5:
                mw.translation.z = z; o.matrix_world = mw; moved['point'] += 1
    for name, (o, items) in roads.items():
        inv = o.matrix_world.inverted()
        M = o.matrix_world
        for vi, z in items:
            w = M @ o.data.vertices[vi].co
            if abs(w.z - z) > 1e-5:
                w.z = z; o.data.vertices[vi].co = inv @ w; moved['road'] += 1
        o.data.update()
    stats['riders_moved'] = moved
    return stats


def trim_walls(pid, keep_out=0.14, snap_tol=0.004):
    """The strata wall used to run round the whole old top rim. Along internal edges it now sits under the
    neighbours' joined tops (and pokes through where level_seams lowered a top), so those faces go; only the
    walls on the board edge stay, plus the short notch where two plates meet the board edge (keep_out).
    First the kept wall's rim and chamfer follow the top's rim height again (level_seams moved it a little)."""
    from mathutils.kdtree import KDTree
    wall = bpy.data.objects[f'plate_{pid}_wall']
    me = wall.data
    top = bpy.data.objects[f'plate_{pid}_top'].data
    bm = bmesh.new(); bm.from_mesh(top)
    bidx = sorted({v.index for e in bm.edges if e.is_boundary for v in e.verts})
    bm.free()
    tco = np.empty(len(top.vertices) * 3); top.vertices.foreach_get('co', tco); tco = tco.reshape(-1, 3)
    kd = KDTree(len(bidx))
    for i in bidx:
        kd.insert((float(tco[i][0]), float(tco[i][1]), 0.0), i)
    kd.balance()
    co = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    n = len(co) // 3
    layout = len(co) % 3 == 0 and float(np.abs(co[:n, :2] - co[n:2 * n, :2]).max()) < 0.05 and float(np.abs(co[2 * n:, 2]).max()) < 1e-4
    snapped = 0
    if layout:
        for i in range(n):
            _p, j, d = kd.find((float(co[i][0]), float(co[i][1]), 0.0))
            if j is not None and d < snap_tol:
                dz = tco[j][2] - co[i][2]
                if abs(dz) > 1e-6:
                    co[i][2] += dz; co[n + i][2] += dz; snapped += 1
        me.vertices.foreach_set('co', co.ravel()); me.update()
    a, b, _nb = internal_edges(pid)
    oa, ob = outer_edges(pid)
    bm = bmesh.new(); bm.from_mesh(me); bm.faces.ensure_lookup_table()
    cen = np.array([tuple(f.calc_center_median())[:2] for f in bm.faces])
    d_in = nearest_on_segments(cen, a, b)[0]
    d_out = nearest_on_segments(cen, oa, ob)[0] if len(oa) else np.full(len(cen), 1e9)
    dead = np.nonzero((d_in < 0.07) & (d_in < d_out) & (d_out > keep_out))[0]
    n0 = len(bm.faces)
    bmesh.ops.delete(bm, geom=[bm.faces[i] for i in dead], context='FACES')
    bm.to_mesh(me); bm.free(); me.update()
    return {'layout': layout, 'snapped': snapped, 'faces': f'{n0} -> {len(me.polygons)}'}
