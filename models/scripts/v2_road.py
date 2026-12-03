"""v2 road: one continuous sandy road through all 10 plates, and the stop_/poi_/herd_/perch_ points.

Run inside the live Blender (Blender MCP) after v2_plates.py and v2_props.py:
    ns['v2r'] = runpy.run_path(r'D:\\study\\projects\\maasai-mara\\models\\scripts\\v2_road.py')
    m = ns['v2r']['board_maps']();  path = ns['v2r']['plan'](m);  ns['v2r']['build_road'](path)

  board_maps   ground height, slope, water, seams and prop footprints on a 0.1 m grid over the board
  plan         A* between the stops (cost: slope, nearness to obstacles, running along a seam), then a
               smoothed centripetal Catmull-Rom through the simplified cell path
  build_road   ribbon mesh conformed to the ground (+0.02 m), tiling dirt texture with feathered edges
  points       stop_<tile> on the road, poi_<tile> / herd_<tile>_<n> / perch_<tile> beside it
  export_path  equally spaced samples -> models/work/board/road_path.json (three.js axes: x, z, -y)
"""
import heapq
import json
import math
import os

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ROOT = r'D:\study\projects\maasai-mara'
WORK = os.path.join(ROOT, 'models', 'work', 'board')
HALF = 10.0          # board half size (m)
RES = 0.1            # planning grid (m)
ROAD_W = 0.60        # opaque road width (m)
FEATHER = 0.12       # alpha fade on each side (m)
LIFT = 0.02          # road above the ground (m)
SLOPE_SIG = 0.2      # height blur before the slope (m): small bumps are graded away, only real banks block

# Route order (app tiles): the road leaves the camp northwards, winds round the board and comes back to
# the river bend beside the camp (hippo). The leopard's snowy mountain is too steep inside, so the road
# runs along its foot. Stops are on the road; the jeep waits there. Same order as the stops in VIA.
ROUTE = ['camp', 'wildebeest', 'leopard', 'giraffe', 'elephant', 'lion', 'rhino', 'buffalo', 'zebra',
         'cheetah', 'hippo']
# Hand-laid via points (x, y, stop tile or None), read off the cost map (board_maps + cost_map ASCII).
VIA = [
    (8.6, -4.1, 'camp'), (8.35, -3.1, None), (7.5, -0.8, None), (7.0, 0.6, 'wildebeest'), (6.0, 2.3, None),
    (5.1, 3.6, None), (4.75, 4.5, None), (4.35, 5.2, None), (4.1, 5.85, 'leopard'), (3.85, 6.5, None),
    (2.9, 7.2, None), (1.6, 7.3, None), (0.4, 7.45, 'giraffe'),
    (-1.5, 7.75, None), (-2.7, 7.85, None), (-3.75, 7.6, None), (-4.5, 6.65, None), (-4.1, 5.8, None),
    (-4.0, 4.9, 'elephant'),
    (-3.85, 3.8, None), (-3.65, 3.0, 'lion'), (-3.55, 1.5, None), (-2.95, 0.15, None), (-2.3, -0.85, None),
    (-3.0, -2.0, 'rhino'), (-4.0, -2.35, None), (-4.9, -2.85, 'buffalo'), (-5.05, -3.75, None),
    # the zebra meadow's own dry sandy wash (x ~ -5.1, y -3.6 .. -6.0) carries the road south
    (-5.1, -4.6, 'zebra'), (-5.15, -5.55, None), (-4.6, -6.35, None),
    (-3.2, -6.45, None), (-1.0, -6.6, None),
    (1.0, -6.5, 'cheetah'), (2.2, -6.75, None), (3.3, -6.7, None), (3.85, -6.55, 'hippo'),
]
STOPS = {t: (x, y) for x, y, t in VIA if t}
END = None           # the hippo stop is the end of the road


def _blur(a, sig):
    """Separable gaussian blur of a 2D grid (sigma in cells), edges padded."""
    r = max(1, int(math.ceil(3 * sig)))
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sig) ** 2)
    k /= k.sum()
    h, w = a.shape
    p = np.pad(a, r, mode='edge')
    tmp = sum(kk * p[:, i:i + w] for i, kk in enumerate(k))
    return sum(kk * tmp[j:j + h, :] for j, kk in enumerate(k))


def _smooth1(v, sig):
    """Gaussian smoothing of a 1D array (sigma in samples), ends padded."""
    r = max(1, int(math.ceil(3 * sig)))
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sig) ** 2)
    k /= k.sum()
    return np.convolve(np.pad(v, r, mode='edge'), k, mode='valid')


def _sstep(e0, e1, x):
    t = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


def frames(line):
    """Unit tangents and left normals of an (N, 2) polyline."""
    t = np.gradient(line, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    return t, np.stack([-t[:, 1], t[:, 0]], 1)


def is_top(o):
    return o.type == 'MESH' and o.name.startswith('plate_') and o.name.endswith('_top')


def _bvh(filter_fn):
    verts, polys, owner = [], [], []
    for o in bpy.data.collections['BOARD'].objects:
        if o.type != 'MESH' or not filter_fn(o):
            continue
        mw, base = o.matrix_world, len(verts)
        verts += [mw @ v.co for v in o.data.vertices]
        for p in o.data.polygons:
            polys.append([base + i for i in p.vertices])
            owner.append(o.name)
    return (BVHTree.FromPolygons(verts, polys), owner) if polys else (None, owner)


def board_maps(res=RES):
    """Grids (row = y, col = x) over the board: Z ground, plate id, water, slope, seam, props."""
    n = int(round(2 * HALF / res))
    xs = -HALF + res * (np.arange(n) + 0.5)
    ys = xs.copy()
    gb, gown = _bvh(lambda o: o.name.startswith('plate_') and o.name.endswith('_top'))
    wb, _ = _bvh(lambda o: o.name.startswith('water_'))
    Z = np.full((n, n), np.nan)
    P = np.full((n, n), -1, dtype=np.int32)
    Wz = np.full((n, n), np.nan)
    names = sorted({nm for nm in gown})
    pid = {nm: i for i, nm in enumerate(names)}
    down = Vector((0, 0, -1))
    for j, y in enumerate(ys):
        for i, x in enumerate(xs):
            h = gb.ray_cast(Vector((x, y, 50.0)), down)
            if h[0] is not None:
                Z[j, i] = h[0].z
                P[j, i] = pid[gown[h[2]]]
            if wb is not None:
                w = wb.ray_cast(Vector((x, y, 50.0)), down)
                if w[0] is not None:
                    Wz[j, i] = w[0].z
    miss = np.isnan(Z)
    Zf = Z.copy()
    for _ in range(4):   # fill the grooves from the neighbours
        m = np.isnan(Zf)
        if not m.any():
            break
        pad = np.pad(Zf, 1, mode='edge')
        nb = np.stack([pad[1 + dy:n + 1 + dy, 1 + dx:n + 1 + dx] for dy in (-1, 0, 1) for dx in (-1, 0, 1)])
        Zf[m] = np.nanmean(nb, axis=0)[m]
    Zf[np.isnan(Zf)] = np.nanmin(Zf)
    gy, gx = np.gradient(_blur(Zf, SLOPE_SIG / res), res)
    slope = np.hypot(gx, gy)
    water = ~np.isnan(Wz) & (Wz > Zf - 0.005)
    # seams: a different plate (or a miss) next door
    seam = miss.copy()
    for dy, dx in ((0, 1), (1, 0)):
        a = P[:n - dy, :n - dx]
        b = P[dy:, dx:]
        d = (a != b) & (a >= 0) & (b >= 0)
        seam[:n - dy, :n - dx] |= d
        seam[dy:, dx:] |= d
    props = prop_mask(xs, ys)
    return dict(xs=xs, ys=ys, res=res, Z=Zf, P=P, plates=names, water=water, slope=slope, seam=seam,
                props=props, miss=miss)


def prop_radius(o):
    """Keep-out radius of a placed prop, from its mesh footprint round its origin (not the rotated bounding
    box): rocks, mounds and tents their whole footprint; trees the trunk base and the low canopy edge."""
    me = o.data
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get('co', co)
    mw = np.array(o.matrix_world)
    w = co.reshape(-1, 3) @ mw[:3, :3].T + mw[:3, 3]
    d = np.hypot(w[:, 0] - o.location.x, w[:, 1] - o.location.y)
    z0 = w[:, 2].min()
    h = w[:, 2].max() - z0
    full = float(np.percentile(d, 98))
    low = w[:, 2] < z0 + min(0.3, 0.25 * h)
    base = float(np.percentile(d[low], 95)) if low.any() else full
    kind = o.get('prop', '')
    if kind == 'acacia':
        return max(0.55 * full, base + 0.1)
    if kind == 'baobab':
        return base + 0.15
    return full + 0.1


def prop_mask(xs, ys):
    bpy.context.view_layer.update()   # matrix_world of freshly moved props
    n = len(xs)
    M = np.zeros((n, n), dtype=bool)
    gx, gy = np.meshgrid(xs, ys)
    coll = bpy.data.collections.get('PROPS')
    for o in (coll.objects if coll else []):
        # hidden snares, the floating balloon, the jeep (it drives the road) and grass patches block nothing
        if o.name.startswith('trap_') or o.get('prop') in ('balloon', 'jeep', 'grass', 'snare'):
            continue
        r = prop_radius(o)
        M |= (gx - o.location.x) ** 2 + (gy - o.location.y) ** 2 < r * r
    return M


def dilate(m, k):
    out = m.copy()
    for _ in range(k):
        p = np.pad(out, 1)
        out = (p[1:-1, 1:-1] | p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]
               | p[:-2, :-2] | p[:-2, 2:] | p[2:, :-2] | p[2:, 2:])
    return out


def _label(mask):
    """4-connected components of a boolean grid: (label grid, 0 = background, sizes[k - 1] of label k)."""
    lab = np.zeros(mask.shape, dtype=np.int32)
    sizes = []
    n0, n1 = mask.shape
    for j0, i0 in zip(*np.nonzero(mask)):
        if lab[j0, i0]:
            continue
        k = len(sizes) + 1
        lab[j0, i0] = k
        stack, cnt = [(j0, i0)], 0
        while stack:
            j, i = stack.pop()
            cnt += 1
            for dj, di in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                a, b = j + dj, i + di
                if 0 <= a < n0 and 0 <= b < n1 and mask[a, b] and not lab[a, b]:
                    lab[a, b] = k
                    stack.append((a, b))
        sizes.append(cnt)
    return lab, np.array(sizes, dtype=np.int64)


def dist_to(mask, kmax):
    """Chessboard-ish distance in cells (capped at kmax) from a mask."""
    d = np.full(mask.shape, kmax, dtype=np.float32)
    cur = mask.copy()
    d[cur] = 0
    for k in range(1, kmax):
        nxt = dilate(cur, 1)
        d[nxt & ~cur] = k
        cur = nxt
    return d


def cost_map(m, clear=0.55, soft=1.3, edge=0.7):
    res = m['res']
    n = len(m['xs'])
    block = m['water'] | m['props']
    k = int(math.ceil(soft / res)) + 1
    d = dist_to(block, k) * res
    cost = 1.0 + 4.0 * np.clip((soft - d) / max(1e-6, soft - clear), 0, 1) ** 2
    s = m['slope']
    cost += 30.0 * np.clip(s - 0.12, 0, None) ** 2 * 10
    # seams: crossing one is fine, running along one is not (the ribbon is cut at every plate edge)
    ds = dist_to(m['seam'], int(math.ceil(0.5 / res)) + 1) * res
    cost += 6.0 * (ds < 0.15) + 3.0 * np.clip((0.45 - ds) / 0.3, 0, 1)
    steep = s > 0.55
    # small steep blobs (a rock, a bump under 0.3 m2) are graded into the road bed, they do not block
    lab, sizes = _label(steep)
    small = np.zeros(len(sizes) + 1, dtype=bool)
    small[1:] = sizes * res * res < 0.3
    steep &= ~small[lab]
    imp = (d < clear) | steep
    e = int(round(edge / res))
    border = np.zeros((n, n), dtype=bool)
    border[:e, :] = border[-e:, :] = border[:, :e] = border[:, -e:] = True
    imp |= border
    cost[imp] = np.inf
    return cost


def cell_of(m, p):
    res = m['res']
    i = int(np.clip((p[0] + HALF) / res, 0, len(m['xs']) - 1))
    j = int(np.clip((p[1] + HALF) / res, 0, len(m['ys']) - 1))
    return j, i


def astar(cost, a, b):
    n0, n1 = cost.shape
    INF = float('inf')
    g = np.full(cost.shape, INF)
    came = -np.ones(cost.shape + (2,), dtype=np.int32)
    g[a] = 0
    hq = [(0.0, a)]
    steps = [(-1, 0, 1.0), (1, 0, 1.0), (0, -1, 1.0), (0, 1, 1.0),
             (-1, -1, 1.4142), (-1, 1, 1.4142), (1, -1, 1.4142), (1, 1, 1.4142)]
    while hq:
        f, cur = heapq.heappop(hq)
        if cur == b:
            break
        cy, cx = cur
        gc = g[cur]
        if f - math.hypot(cy - b[0], cx - b[1]) > gc + 1e-9:
            continue
        for dy, dx, w in steps:
            ny, nx = cy + dy, cx + dx
            if not (0 <= ny < n0 and 0 <= nx < n1):
                continue
            c = cost[ny, nx]
            if c == INF:
                continue
            ng = gc + w * 0.5 * (cost[cy, cx] + c)
            if ng < g[ny, nx]:
                g[ny, nx] = ng
                came[ny, nx] = (cy, cx)
                heapq.heappush(hq, (ng + math.hypot(ny - b[0], nx - b[1]), (ny, nx)))
    if g[b] == INF:
        return None
    path = [b]
    while path[-1] != a:
        cy, cx = path[-1]
        path.append(tuple(came[cy, cx]))
    return path[::-1]


def simplify(pts, tol):
    """Douglas-Peucker on an (N,2) array."""
    if len(pts) < 3:
        return pts
    a, b = pts[0], pts[-1]
    ab = b - a
    L = np.linalg.norm(ab)
    if L < 1e-9:
        d = np.linalg.norm(pts - a, axis=1)
    else:
        d = np.abs(np.cross(ab, pts - a)) / L
    k = int(np.argmax(d))
    if d[k] > tol:
        left = simplify(pts[:k + 1], tol)
        right = simplify(pts[k:], tol)
        return np.vstack([left[:-1], right])
    return np.vstack([a, b])


def catmull(pts, step=0.05, alpha=0.5):
    """Centripetal Catmull-Rom through pts (N,2), sampled about every `step` metres."""
    P = np.vstack([2 * pts[0] - pts[1], pts, 2 * pts[-1] - pts[-2]])
    out = []
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
        t0 = 0.0
        t1 = t0 + max(1e-6, np.linalg.norm(p1 - p0) ** alpha)
        t2 = t1 + max(1e-6, np.linalg.norm(p2 - p1) ** alpha)
        t3 = t2 + max(1e-6, np.linalg.norm(p3 - p2) ** alpha)
        seg = np.linalg.norm(p2 - p1)
        k = max(2, int(math.ceil(seg / step)))
        for t in np.linspace(t1, t2, k, endpoint=False):
            a1 = (t1 - t) / (t1 - t0) * p0 + (t - t0) / (t1 - t0) * p1
            a2 = (t2 - t) / (t2 - t1) * p1 + (t - t1) / (t2 - t1) * p2
            a3 = (t3 - t) / (t3 - t2) * p2 + (t - t2) / (t3 - t2) * p3
            b1 = (t2 - t) / (t2 - t0) * a1 + (t - t0) / (t2 - t0) * a2
            b2 = (t3 - t) / (t3 - t1) * a2 + (t - t1) / (t3 - t1) * a3
            out.append((t2 - t) / (t2 - t1) * b1 + (t - t1) / (t2 - t1) * b2)
    out.append(pts[-1])
    return np.array(out)


def resample(pts, step):
    d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))]
    s = np.arange(0, d[-1], step)
    s = np.r_[s, d[-1]] if d[-1] - s[-1] > step * 0.3 else s
    return np.stack([np.interp(s, d, pts[:, 0]), np.interp(s, d, pts[:, 1])], 1), s


def plan(m, tol=0.18, stops=None, end=END, route=None, cost=None):
    """Cell path through every stop in route order, simplified and smoothed. Returns dict."""
    stops = stops or STOPS
    route = route or ROUTE
    cost = cost_map(m) if cost is None else cost
    way = [stops[t] for t in route] + ([end] if end is not None else [])
    cells = []
    report = []
    # snap blocked waypoints to the nearest cheap passable cell (within 1.2 m)
    stops = dict(stops)
    for t in route:
        c = cell_of(m, stops[t])
        if np.isfinite(cost[c]) and cost[c] < 3:
            continue
        k = int(round(1.2 / m['res']))
        j0, i0 = c
        best = None
        for j in range(max(0, j0 - k), min(cost.shape[0], j0 + k + 1)):
            for i in range(max(0, i0 - k), min(cost.shape[1], i0 + k + 1)):
                if not np.isfinite(cost[j, i]):
                    continue
                d = math.hypot(j - j0, i - i0) * m['res']
                if d > 1.2:
                    continue
                score = d + 0.3 * cost[j, i]
                if best is None or score < best[0]:
                    best = (score, j, i)
        if best:
            p = (round(float(m['xs'][best[2]]), 2), round(float(m['ys'][best[1]]), 2))
            report.append(('snapped', t, stops[t], p))
            stops[t] = p
    way = [stops[t] for t in route] + ([end] if end is not None else [])
    for a, b in zip(way[:-1], way[1:]):
        ca, cb = cell_of(m, a), cell_of(m, b)
        for c in (ca, cb):
            if not np.isfinite(cost[c]):
                report.append(('blocked waypoint', (round(m['xs'][c[1]], 2), round(m['ys'][c[0]], 2))))
        seg = astar(cost, ca, cb)
        if seg is None:
            report.append(('no path', a, b))
            return dict(ok=False, report=report, cost=cost, stops=stops)
        cells += seg if not cells else seg[1:]
    xy = np.array([(m['xs'][i], m['ys'][j]) for j, i in cells])
    # keep the stops as fixed points of the simplification
    idx = [0]
    for p in way[1:]:
        idx.append(int(np.argmin(np.linalg.norm(xy - np.array(p), axis=1))))
    pts = [xy[0]]
    for a, b in zip(idx[:-1], idx[1:]):
        s = simplify(xy[a:b + 1], tol)
        pts += list(s[1:])
    pts = np.array(pts)
    curve = catmull(pts)
    line, s = resample(curve, 0.05)
    # clearance check on the smoothed line
    bad = []
    for k, p in enumerate(line):
        j, i = cell_of(m, p)
        if not np.isfinite(cost[j, i]):
            bad.append(k)
    return dict(ok=True, cells=xy, pts=pts, line=line, s=s, cost=cost, bad=bad, report=report, stops=stops,
                route=route, end=end)


def snap_point(m, cost, p, rmax=1.0):
    """Nearest cheap passable cell to p (x, y) when p is blocked, else p itself."""
    c = cell_of(m, p)
    if np.isfinite(cost[c]):
        return p, False
    k = int(round(rmax / m['res']))
    j0, i0 = c
    best = None
    for j in range(max(0, j0 - k), min(cost.shape[0], j0 + k + 1)):
        for i in range(max(0, i0 - k), min(cost.shape[1], i0 + k + 1)):
            if not np.isfinite(cost[j, i]):
                continue
            d = math.hypot(j - j0, i - i0) * m['res']
            if d > rmax:
                continue
            score = d + 0.3 * cost[j, i]
            if best is None or score < best[0]:
                best = (score, j, i)
    if not best:
        return p, False
    return (round(float(m['xs'][best[2]]), 2), round(float(m['ys'][best[1]]), 2)), True


def _blocked(m, cost, line):
    res = m['res']
    n = cost.shape[0]
    i = np.clip(((line[:, 0] + HALF) / res).astype(int), 0, n - 1)
    j = np.clip(((line[:, 1] + HALF) / res).astype(int), 0, n - 1)
    return ~np.isfinite(cost[j, i])


def relax(m, cost, line, fixed_pts, iters=2000, w=0.5, k=0.0015):
    """Laplacian smoothing of the sampled road (ends fixed) with a spring k back to the input curve: kinks
    are rounded over about sqrt(w / k) samples (0.9 m) and the shape the via points give is kept (tested
    k 0.01 / 0.003 / 0.0015: the last leaves no bend under r 0.8 m). A sample that would move into a
    blocked cell keeps its last position, so the smoothing never cuts a corner into a prop."""
    L0 = line.copy()
    L = line.copy()
    fixed = np.zeros(len(L), dtype=bool)
    fixed[[0, -1]] = True
    for p in fixed_pts:
        fixed[int(np.argmin(np.linalg.norm(L - p, axis=1)))] = True
    for _ in range(iters):
        nxt = L.copy()
        nxt[1:-1] = (1 - w) * L[1:-1] + w * 0.5 * (L[:-2] + L[2:]) + k * (L0[1:-1] - L[1:-1])
        nxt[fixed] = L[fixed]
        bad = _blocked(m, cost, nxt) & ~_blocked(m, cost, L)
        nxt[bad] = L[bad]
        L = nxt
    return L


def plan_via(m, via=None, tol=0.2, cost=None):
    """Road through hand-laid via points: A* between neighbours (so it bends round whatever is in the way),
    Douglas-Peucker with the stops kept, centripetal Catmull-Rom, 5 cm samples."""
    via = list(via or VIA)
    cost = cost_map(m) if cost is None else cost
    report = []
    pts_in = []
    for x, y, t in via:
        p, moved = snap_point(m, cost, (x, y))
        if moved:
            report.append(('snapped', t, (x, y), p))
        pts_in.append((p, t))
    cells = []
    marks = []   # index in cells of every via point
    for (a, _), (b, _) in zip(pts_in[:-1], pts_in[1:]):
        seg = astar(cost, cell_of(m, a), cell_of(m, b))
        if seg is None:
            report.append(('no path', a, b))
            return dict(ok=False, report=report, cost=cost, stops={t: p for p, t in pts_in if t})
        if not cells:
            marks.append(0)
            cells += seg
        else:
            cells += seg[1:]
        marks.append(len(cells) - 1)
    xy = np.array([(m['xs'][i], m['ys'][j]) for j, i in cells])
    keep = sorted(set([0, len(xy) - 1] + marks))   # every via point survives the simplification
    pts = [xy[0]]
    for a, b in zip(keep[:-1], keep[1:]):
        s = simplify(xy[a:b + 1], tol)
        pts += list(s[1:])
    pts = np.array(pts)
    line, s = resample(catmull(pts), 0.05)
    line = relax(m, cost, line, [])
    line, s = resample(line, 0.05)
    bad = [k for k, p in enumerate(line) if not np.isfinite(cost[cell_of(m, p)])]
    # the stops move with the road: nearest sample of the relaxed line
    stops = {}
    for p, t in pts_in:
        if t:
            k = int(np.argmin(np.linalg.norm(line - np.array(p), axis=1)))
            stops[t] = (round(float(line[k, 0]), 3), round(float(line[k, 1]), 3))
    # each stop: arc length of the nearest line sample
    stop_s = {t: float(s[int(np.argmin(np.linalg.norm(line - np.array(p), axis=1)))]) for t, p in stops.items()}
    return dict(ok=True, cells=xy, pts=pts, line=line, s=s, cost=cost, bad=bad, report=report, stops=stops,
                stop_s=stop_s)


TEX_LEN = 2.0        # metres of road per texture repeat


def _pnoise(rng, H, W, scale_px):
    """Tileable gaussian-filtered noise, unit std."""
    f = np.fft.rfft2(rng.standard_normal((H, W)))
    ky = np.fft.fftfreq(H)[:, None]
    kx = np.fft.rfftfreq(W)[None, :]
    k = np.sqrt(kx ** 2 + ky ** 2)
    n = np.fft.irfft2(f * np.exp(-(k * scale_px) ** 2), s=(H, W))
    return n / (n.std() + 1e-9)


def _smooth(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


TEX_BASE = 0.80      # texture brightness; the dirt colour itself is the vertex colour RoadTint (x TEX_BASE)
DIRT = (0.50, 0.34, 0.18)    # linear base colour of the packed sand (sRGB ~ #BC9E76)
TINT_CHROMA = 0.30   # share of the local soil hue the road takes on
TINT_LUMA = 0.25     # how far the road follows the local soil brightness


def road_textures(W=256, H=1024, seed=5, out=WORK):
    """Dirt track detail texture (u across the whole ribbon incl. the feather, v along TEX_LEN metres),
    neutral in hue: brightness grain, two compacted wheel ruts, sparse grass on the crown, pebbles and a
    ragged edge in alpha. The colour comes from the vertex colour (base colour = texture x RoadTint)."""
    rng = np.random.default_rng(seed)
    total = ROAD_W + 2 * FEATHER
    u = (np.arange(W) + 0.5) / W
    U = np.broadcast_to(((u - 0.5) * total)[None, :], (H, W))   # metres from the centre line
    a = np.abs(U)
    nL, nM, nF = _pnoise(rng, H, W, 40), _pnoise(rng, H, W, 10), _pnoise(rng, H, W, 2.5)
    eB, eF = _pnoise(rng, H, W, 30), _pnoise(rng, H, W, 4)
    # ragged edge: broad bites (5-10 cm) and a little grain, faded over the feather
    alpha = 1.0 - _smooth(ROAD_W / 2 - 0.04, total / 2 - 0.02, a + 0.045 * eB + 0.008 * eF)
    rut = np.exp(-((a - 0.23) / 0.05) ** 2) * (0.75 + 0.25 * np.tanh(nM))
    crown = np.exp(-(U / 0.08) ** 2)
    col = np.ones((H, W, 3)) * (TEX_BASE * (1 + 0.10 * nL + 0.05 * nM + 0.04 * nF))[..., None]
    col *= (1 - 0.25 * rut)[..., None]                         # darker, compacted wheel tracks
    gw = (0.4 * crown * np.clip(0.4 + 0.7 * nM, 0, 1))[..., None]
    col = col * (1 - gw) + col * np.array([0.86, 0.97, 0.62]) * gw   # sparse dry grass on the crown
    col *= (1 - 0.06 * (1 - alpha))[..., None]
    h = -0.6 * rut + 0.25 * crown + 0.10 * nM + 0.03 * nF
    # pebbles (periodic along v), round in metres: a v pixel is shorter than a u pixel
    asp = (total / W) / (TEX_LEN / H)
    K = 420
    pu = rng.uniform(0, W, K)
    pv = rng.uniform(0, H, K)
    pr = rng.uniform(1.0, 2.6, K)
    pk = rng.choice([0.75, 0.85, 1.12, 1.2], K)
    for x0, y0, r0, k0 in zip(pu, pv, pr, pk):
        ry = r0 * asp
        y_lo, y_hi = int(y0 - ry - 2), int(y0 + ry + 3)
        x_lo, x_hi = max(0, int(x0 - r0 - 2)), min(W, int(x0 + r0 + 3))
        ys = np.arange(y_lo, y_hi) % H
        dy = ((np.arange(y_lo, y_hi) - y0) / asp)[:, None]
        dx = (np.arange(x_lo, x_hi) - x0)[None, :]
        w = np.clip(1 - np.sqrt(dx * dx + dy * dy) / r0, 0, 1)
        if not w.any():
            continue
        sl = (ys[:, None], np.arange(x_lo, x_hi)[None, :])
        col[sl] = col[sl] * (1 - w[..., None]) + col[sl] * k0 * w[..., None]
        h[sl] += 0.3 * w ** 0.7
    col = np.clip(col, 0, 1)
    # normal from height (tangent space: +x across, +y along)
    gy, gx = np.gradient(h)
    s = 1.2
    nrm = np.stack([-gx * s, -gy * s, np.ones_like(h)], -1)
    nrm /= np.linalg.norm(nrm, axis=-1, keepdims=True)
    rgba = np.concatenate([col, alpha[..., None]], -1).astype(np.float32)
    nmap = np.concatenate([nrm * 0.5 + 0.5, np.ones((H, W, 1))], -1).astype(np.float32)
    imgs = {}
    for name, data, cs in (('road_color', rgba, 'sRGB'), ('road_normal', nmap, 'Non-Color')):
        im = bpy.data.images.get(name)
        if im and tuple(im.size) != (W, H):
            bpy.data.images.remove(im)
            im = None
        if im is None:
            im = bpy.data.images.new(name, W, H, alpha=(name == 'road_color'), float_buffer=False)
        im.colorspace_settings.name = cs
        if cs == 'sRGB':
            # linear -> sRGB bytes
            c = data.copy()
            c[..., :3] = np.where(c[..., :3] <= 0.0031308, 12.92 * c[..., :3],
                                  1.055 * np.power(np.clip(c[..., :3], 0, 1), 1 / 2.4) - 0.055)
            data = c
        im.pixels.foreach_set(data.ravel())
        im.filepath_raw = os.path.join(out, name + '.png')
        im.file_format = 'PNG'
        im.save()
        imgs[name] = im
    return imgs


def road_material(imgs):
    m = bpy.data.materials.get('MAT_road') or bpy.data.materials.new('MAT_road')
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        if n.type not in ('BSDF_PRINCIPLED', 'OUTPUT_MATERIAL'):
            nt.nodes.remove(n)
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Roughness'].default_value = 0.9
    bsdf.inputs['Metallic'].default_value = 0.0
    tc = nt.nodes.new('ShaderNodeTexImage')
    tc.image = imgs['road_color']
    # base colour = detail texture x vertex colour (the glTF exporter writes COLOR_0 for this pattern)
    va = nt.nodes.new('ShaderNodeVertexColor')
    va.layer_name = 'RoadTint'
    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.blend_type = 'MULTIPLY'
    mix.inputs['Factor'].default_value = 1.0
    ins = [s for s in mix.inputs if s.type == 'RGBA']
    out = [s for s in mix.outputs if s.type == 'RGBA'][0]
    nt.links.new(tc.outputs['Color'], ins[0])
    nt.links.new(va.outputs['Color'], ins[1])
    nt.links.new(out, bsdf.inputs['Base Color'])
    nt.links.new(tc.outputs['Alpha'], bsdf.inputs['Alpha'])
    tn = nt.nodes.new('ShaderNodeTexImage')
    tn.image = imgs['road_normal']
    nm = nt.nodes.new('ShaderNodeNormalMap')
    nt.links.new(tn.outputs['Color'], nm.inputs['Color'])
    nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
    if hasattr(m, 'surface_render_method'):
        m.surface_render_method = 'BLENDED'
    if hasattr(m, 'use_transparency_overlap'):
        m.use_transparency_overlap = False
    return m


def top_index():
    """One BVH over all plate tops, with object and local polygon index per BVH polygon."""
    objs = [o for o in bpy.data.collections['BOARD'].objects if is_top(o)]
    verts, polys, oi, li = [], [], [], []
    for n, o in enumerate(objs):
        mw, base = o.matrix_world, len(verts)
        verts += [mw @ v.co for v in o.data.vertices]
        for p in o.data.polygons:
            polys.append([base + i for i in p.vertices])
            oi.append(n)
            li.append(p.index)
    return dict(bvh=BVHTree.FromPolygons(verts, polys), objs=objs, oi=np.array(oi), li=np.array(li))


def ground_hit(ti, x, y):
    """(z, object index, local polygon, hit location) of the plate top under (x, y), None in a groove."""
    h = ti['bvh'].ray_cast(Vector((x, y, 50.0)), Vector((0, 0, -1)))
    if h[0] is None:
        return None
    return h[0].z, int(ti['oi'][h[2]]), int(ti['li'][h[2]]), h[0]


def _srgb_to_lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


class Soil:
    """Linear base colour of the plate top under a point (its colour texture at the hit UV, 4x pooled)."""

    def __init__(self, ti, pool=4):
        self.ti, self.pool, self.cache = ti, pool, {}

    def _img(self, n):
        if n not in self.cache:
            o = self.ti['objs'][n]
            bs = next(nd for nd in o.data.materials[0].node_tree.nodes if nd.type == 'BSDF_PRINCIPLED')
            im = bs.inputs['Base Color'].links[0].from_node.image
            W, H = im.size
            px = np.empty(W * H * 4, dtype=np.float32)
            im.pixels.foreach_get(px)
            px = px.reshape(H, W, 4)[..., :3]
            q = self.pool
            px = px[:H // q * q, :W // q * q].reshape(H // q, q, W // q, q, 3).mean((1, 3))
            if not im.is_float:
                px = _srgb_to_lin(px)
            uv = np.empty(len(o.data.loops) * 2, dtype=np.float32)
            o.data.uv_layers[0].data.foreach_get('uv', uv)
            self.cache[n] = (px, uv.reshape(-1, 2))
        return self.cache[n]

    def at(self, x, y):
        from mathutils.interpolate import poly_3d_calc
        h = ground_hit(self.ti, x, y)
        if h is None:
            return None
        _, n, fi, loc = h
        px, uv = self._img(n)
        o = self.ti['objs'][n]
        poly = o.data.polygons[fi]
        mw = o.matrix_world
        w = poly_3d_calc([mw @ o.data.vertices[v].co for v in poly.vertices], loc)
        uvp = sum(wi * uv[l] for wi, l in zip(w, poly.loop_indices))
        H, W = px.shape[:2]
        return px[int(np.clip(uvp[1] * H, 0, H - 1)), int(np.clip(uvp[0] * W, 0, W - 1))]


def dirt_tint(C):
    """Road colour (linear) from the local soil colour C (N, 3): the base dirt with some of the soil's hue
    (at the dirt's brightness) and a little of its brightness."""
    D = np.array(DIRT)
    Y = np.array([0.2126, 0.7152, 0.0722])
    yc = np.maximum(C @ Y, 1e-4)
    yd = D @ Y
    col = D[None, :] * (1 - TINT_CHROMA) + C * (yd / yc)[:, None] * TINT_CHROMA
    col *= np.clip(1 + TINT_LUMA * (yc / yd - 1), 0.75, 1.3)[:, None]
    return np.clip(col, 0, 1)


def road_tint(line, s, ti=None, sigma=0.6):
    """Smoothed road colour along the line (N, 3): soil under the road and just beside it, gaussian along it."""
    ti = ti or top_index()
    soil = Soil(ti)
    t, nrm = frames(line)
    step = float(np.median(np.diff(s)))
    stride = max(1, int(round(0.1 / step)))
    idx = np.arange(0, len(line), stride)
    C = np.full((len(idx), 3), np.nan)
    for r, i in enumerate(idx):
        got = [soil.at(*(line[i] + nrm[i] * o)) for o in (-0.6, -0.3, 0.0, 0.3, 0.6)]
        got = [g for g in got if g is not None]
        if got:
            C[r] = np.mean(got, axis=0)
    ok = ~np.isnan(C[:, 0])
    for c in range(3):
        C[~ok, c] = np.interp(idx[~ok], idx[ok], C[ok, c])
        C[:, c] = _smooth1(C[:, c], sigma / (step * stride))
    T = dirt_tint(C)
    return np.stack([np.interp(np.arange(len(line)), idx, T[:, c]) for c in range(3)], 1)


def profile(pl, ti=None, sigma=0.35, xsig=0.6, cross_keep=0.6, xmax=0.25):
    """Graded road bed along the line: the ground height across the road (mean of 5 samples over
    +-0.4 m), smoothed along it (sigma), with a gentle cross slope (cross_keep of the smoothed ground
    cross slope, at most xmax)."""
    ti = ti or top_index()
    line, s = pl['line'], pl['s']
    step = float(np.median(np.diff(s)))
    t, nrm = frames(line)
    offs = np.array([-0.4, -0.2, 0.0, 0.2, 0.4])
    Z = np.full((len(line), len(offs)), np.nan)
    for i, (p, n) in enumerate(zip(line, nrm)):
        for k, o in enumerate(offs):
            h = ground_hit(ti, p[0] + n[0] * o, p[1] + n[1] * o)
            if h:
                Z[i, k] = h[0]
    idx = np.arange(len(line))
    for k in range(len(offs)):
        ok = ~np.isnan(Z[:, k])
        Z[~ok, k] = np.interp(idx[~ok], idx[ok], Z[ok, k])
    zm = Z.mean(1)
    X = ((Z - zm[:, None]) * offs[None, :]).sum(1) / (offs ** 2).sum()
    return dict(line=line, s=s, t=t, nrm=nrm, Zt=_smooth1(zm, sigma / step), Zm=zm,
                X=np.clip(_smooth1(X, xsig / step), -xmax, xmax) * cross_keep)


def _boundary_verts(me):
    bm = bmesh.new()
    bm.from_mesh(me)
    out = np.array([v.index for v in bm.verts if v.is_boundary], dtype=np.int64)
    bm.free()
    return out


def restore_grade(path=None):
    """Put the plate tops and walls back as they were before grade() (the backup it was given)."""
    path = path or os.path.join(WORK, 'grade_backup.npz')
    bk = np.load(path)
    for name in bk.files:
        o = bpy.data.objects.get(name)
        if o is not None and len(o.data.vertices) * 3 == bk[name].size:
            o.data.vertices.foreach_set('co', bk[name])
            o.data.update()
    return len(bk.files)


def grade(prof, m=None, inner=ROAD_W / 2 + FEATHER + 0.08, outer=0.30, wclear=(0.15, 0.45), cut=0.10, fill=0.25):
    """Road bed: pull the plate tops within inner + outer of the line onto the graded profile (full weight
    inside inner, a little wider than the ribbon, smoothstep falloff to 0 at inner + outer, none close to
    water), and move each wall's rim and chamfer with the top rim it was built from. Outside inner a bank
    is cut by at most `cut` (a shallow cut, not a notch) and a hollow filled by at most `fill`.
    Returns per plate (moved verts, max |dz|)."""
    from mathutils.kdtree import KDTree
    line, s, t, nrm, Zt, X = (prof[k] for k in ('line', 's', 't', 'nrm', 'Zt', 'X'))
    n = len(line)
    kd = KDTree(n)
    for i, p in enumerate(line):
        kd.insert((float(p[0]), float(p[1]), 0.0), i)
    kd.balance()
    reach = inner + outer
    dW = None
    if m is not None:
        dW = dist_to(m['water'], int(math.ceil(wclear[1] / m['res'])) + 2) * m['res']
    stats = {}
    for o in [o for o in bpy.data.collections['BOARD'].objects if is_top(o)]:
        me = o.data
        nv = len(me.vertices)
        co = np.empty(nv * 3)
        me.vertices.foreach_get('co', co)
        co = co.reshape(-1, 3)
        mw = np.array(o.matrix_world)
        wc = co @ mw[:3, :3].T + mw[:3, 3]
        dz = np.zeros(nv)
        for vi in range(nv):
            x, y, z = wc[vi]
            _, q, d = kd.find((x, y, 0.0))
            if d > reach + 0.06:
                continue
            dx, dy = x - line[q, 0], y - line[q, 1]
            off = dx * nrm[q, 0] + dy * nrm[q, 1]
            a = dx * t[q, 0] + dy * t[q, 1]
            r = abs(off)
            if (q == 0 and a < 0) or (q == n - 1 and a > 0):
                r = math.hypot(off, a)
            w = 1.0 - _sstep(inner, reach, r)
            if w <= 0:
                continue
            if dW is not None:
                j, i = cell_of(m, (x, y))
                w *= _sstep(wclear[0], wclear[1], dW[j, i])
            sv = s[q] + a
            target = float(np.interp(sv, s, Zt) + np.interp(sv, s, X) * off)
            pull = target - z
            if r > inner:
                pull = min(fill, max(-cut, pull))
            dz[vi] = w * pull
        moved = np.abs(dz) > 1e-5
        if not moved.any():
            continue
        wc[:, 2] += dz
        inv = np.linalg.inv(mw)
        loc = wc @ inv[:3, :3].T + inv[:3, 3]
        me.vertices.foreach_set('co', loc.ravel())
        me.update()
        # the wall was built from this top's rim: rim and chamfer rows follow the rim, the foot stays
        wall = bpy.data.objects.get(o.name[:-len('_top')] + '_wall')
        if wall is not None:
            rim = _boundary_verts(me)   # all of the rim, so every wall vertex finds its own rim vertex
            if len(rim) and np.abs(dz[rim]).max() > 1e-5:
                kr = KDTree(len(rim))
                for vi in rim:
                    kr.insert((float(wc[vi, 0]), float(wc[vi, 1]), 0.0), int(vi))
                kr.balance()
                wme = wall.data
                wco = np.empty(len(wme.vertices) * 3)
                wme.vertices.foreach_get('co', wco)
                wco = wco.reshape(-1, 3)
                wmw = np.array(wall.matrix_world)
                ww = wco @ wmw[:3, :3].T + wmw[:3, 3]
                for wi in range(len(ww)):
                    if ww[wi, 2] < 1e-3:
                        continue
                    hit = kr.find((ww[wi, 0], ww[wi, 1], 0.0))
                    if hit[1] is not None and hit[2] < 0.035:
                        ww[wi, 2] += dz[hit[1]]
                winv = np.linalg.inv(wmw)
                wme.vertices.foreach_set('co', (ww @ winv[:3, :3].T + winv[:3, 3]).ravel())
                wme.update()
        stats[o.name] = (int(moved.sum()), round(float(np.abs(dz).max()), 3))
    return stats


def build_road(pl, step=0.08, fine=0.01, coll='ROAD', ti=None):
    """Ribbon per plate (road_<plate>) along the planned line, conformed to the plate tops (+ lift), cut
    clean at each plate edge so the grooves between the plates run across the road like everywhere else.
    Columns across: frayed edge, rut, centre, rut, edge; the outer columns sit lower so the alpha fringe
    meets the ground. UV v runs on with the arc length over the seams; vertex colour RoadTint is the
    local dirt colour. Returns {object name: triangles}."""
    ti = ti or top_index()
    line, sd = resample(pl['line'], fine)
    t, nrm = frames(line)
    total = ROAD_W + 2 * FEATHER
    offs = np.array([-total / 2, -ROAD_W / 2, -0.23, 0.0, 0.23, ROAD_W / 2, total / 2])
    lift = np.array([0.006, 0.016, LIFT, LIFT, LIFT, 0.016, 0.006])
    uu = (offs + total / 2) / total
    K, N = len(offs), len(line)
    P = line[:, None, :] + nrm[:, None, :] * offs[None, :, None]
    Z = np.full((N, K), np.nan)
    O = np.full((N, K), -1, dtype=np.int32)
    for i in range(N):
        for k in range(K):
            h = ground_hit(ti, P[i, k, 0], P[i, k, 1])
            if h:
                Z[i, k], O[i, k] = h[0], h[1]
    tint = road_tint(line, sd, ti) / TEX_BASE
    S = max(1, int(round(step / fine)))
    imgs = road_textures()
    mat = road_material(imgs)
    c = bpy.data.collections.get(coll)
    if c is None:
        c = bpy.data.collections.new(coll)
        bpy.data.scenes['Board'].collection.children.link(c)
    for ob in list(c.objects):
        if ob.name == 'road' or ob.name.startswith('road_'):
            me_old = ob.data
            bpy.data.objects.remove(ob, do_unlink=True)
            if me_old and me_old.users == 0:
                bpy.data.meshes.remove(me_old)
    # runs of the centre column on one plate
    runs, i = [], 0
    while i < N:
        p = O[i, 3]
        j = i
        while j + 1 < N and O[j + 1, 3] == p:
            j += 1
        if p >= 0 and (j - i + 1) * fine >= 0.12:
            runs.append((int(p), i, j))
        i = j + 1
    pieces = {}
    for p, c0, c1 in runs:
        a, b = np.zeros(K, dtype=np.int64), np.zeros(K, dtype=np.int64)
        ok = True
        for k in range(K):
            col = O[:, k]
            i0 = c0
            if col[i0] == p:
                while i0 > 0 and col[i0 - 1] == p and c0 - i0 < 200:
                    i0 -= 1
            else:
                while i0 < c1 and col[i0] != p:
                    i0 += 1
            i1 = c1
            if col[i1] == p:
                while i1 < N - 1 and col[i1 + 1] == p and i1 - c1 < 200:
                    i1 += 1
            else:
                while i1 > c0 and col[i1] != p:
                    i1 -= 1
            if i1 <= i0:
                ok = False
            a[k], b[k] = i0, i1
        if not ok:
            continue
        # rows on the regular grid, each column clamped to its own [a_k, b_k]: where the road meets the
        # plate edge at a slant, the columns already on the plate step on and the others wait at the edge
        rows = [a.copy()]
        for g in range((int(a.min()) // S + 1) * S, int(b.max()), S):
            row = np.clip(g, a, b)
            if np.any(row != rows[-1]):
                rows.append(row)
        if np.any(b != rows[-1]):
            rows.append(b.copy())
        if len(rows) < 2:
            continue
        # heights: own plate only, gaps (a grazed groove) interpolated along the column
        Zp = np.full((len(rows), K), np.nan)
        for r, row in enumerate(rows):
            for k in range(K):
                if O[row[k], k] == p:
                    Zp[r, k] = Z[row[k], k]
        for k in range(K):
            col = Zp[:, k]
            bad = np.isnan(col)
            if bad.all():
                ok = False
                break
            if bad.any():
                rr = np.arange(len(rows))
                col[bad] = np.interp(rr[bad], rr[~bad], col[~bad])
        if not ok:
            continue
        core = Zp[:, 1:6]
        Zp[:, 1:6] = np.maximum(core, core.mean(axis=1, keepdims=True))
        # the feather never dives into a hollow beside the road
        Zp[:, 0] = np.maximum(Zp[:, 0], Zp[:, 1] - 0.03)
        Zp[:, 6] = np.maximum(Zp[:, 6], Zp[:, 5] - 0.03)
        verts, uvs_v, cols_v = [], [], []
        for r, row in enumerate(rows):
            for k in range(K):
                ii = int(row[k])
                verts.append((float(P[ii, k, 0]), float(P[ii, k, 1]), float(Zp[r, k] + lift[k])))
                uvs_v.append((float(uu[k]), float(sd[ii] / TEX_LEN)))
                cols_v.append(tuple(float(v) for v in np.clip(tint[ii], 0, 1)) + (1.0,))
        faces = []
        for r in range(len(rows) - 1):
            for k in range(K - 1):
                va, vb, vc, vd = r * K + k, (r + 1) * K + k, (r + 1) * K + k + 1, r * K + k + 1
                mk, mk1 = rows[r + 1][k] != rows[r][k], rows[r + 1][k + 1] != rows[r][k + 1]
                if mk and mk1:
                    faces.append((va, vb, vc, vd))
                elif mk:
                    faces.append((va, vb, vd))       # column k + 1 waits at the plate edge
                elif mk1:
                    faces.append((va, vc, vd))       # column k waits
        if not faces:
            continue
        used = sorted({v for f in faces for v in f})
        remap = {v: n for n, v in enumerate(used)}
        verts = [verts[v] for v in used]
        uvs_v = [uvs_v[v] for v in used]
        cols_v = [cols_v[v] for v in used]
        faces = [tuple(remap[v] for v in f) for f in faces]
        pname = ti['objs'][p].name[len('plate_'):-len('_top')]
        name = f'road_{pname}'
        if name in pieces:
            name = f'{name}_{sum(1 for k in pieces if k.startswith(name))}'
        me = bpy.data.meshes.new(name)
        me.from_pydata(verts, [], faces)
        uv = me.uv_layers.new(name='UVMap')
        loop_uv = np.array([uvs_v[v] for f in faces for v in f], dtype=np.float32)
        uv.data.foreach_set('uv', loop_uv.ravel())
        ca = me.color_attributes.new('RoadTint', 'FLOAT_COLOR', 'POINT')
        ca.data.foreach_set('color', np.array(cols_v, dtype=np.float32).ravel())
        me.polygons.foreach_set('use_smooth', [True] * len(faces))
        me.materials.append(mat)
        me.update()
        ob = bpy.data.objects.new(name, me)
        c.objects.link(ob)
        ob['tile'] = pname
        ob['s0'] = float(sd[int(a.min())])
        ob['s1'] = float(sd[int(b.max())])
        pieces[name] = sum(len(f) - 2 for f in faces)
    return pieces


def debug_image(m, pl, path):
    """Top view: slope shading, water blue, props red, seams dark, road yellow, stops white."""
    n = len(m['xs'])
    sh = np.clip(1.0 - m['slope'] * 1.5, 0.25, 1.0)
    img = np.stack([sh * 0.85, sh * 0.80, sh * 0.70, np.ones_like(sh)], -1)
    img[m['seam']] = (0.2, 0.2, 0.2, 1)
    img[m['water']] = (0.2, 0.5, 0.9, 1)
    img[m['props']] = (0.85, 0.2, 0.15, 1)
    imp = ~np.isfinite(pl['cost'])
    img[imp & ~m['water'] & ~m['props']] = (0.3, 0.27, 0.25, 1)
    up = 4
    big = np.repeat(np.repeat(img, up, 0), up, 1)
    def dot(p, col, r):
        cx = (p[0] + HALF) / m['res'] * up
        cy = (p[1] + HALF) / m['res'] * up
        y0, y1 = int(max(0, cy - r)), int(min(big.shape[0], cy + r + 1))
        x0, x1 = int(max(0, cx - r)), int(min(big.shape[1], cx + r + 1))
        big[y0:y1, x0:x1] = col
    # metre grid (every 2 m darker)
    for k in range(-9, 10):
        c = int((k + HALF) / m['res'] * up)
        col = (0.35, 0.35, 0.6, 1) if k % 2 == 0 else (0.6, 0.6, 0.75, 1)
        big[:, c] = col
        big[c, :] = col
    if pl.get('line') is not None:
        for p in pl['line']:
            dot(p, (1.0, 0.85, 0.1, 1), 2)
        for k in pl['bad']:
            dot(pl['line'][k], (1.0, 0.0, 1.0, 1), 3)
    for t, p in (pl.get('stops') or STOPS).items():
        dot(p, (1, 1, 1, 1), 6)
    H, W = big.shape[:2]
    im = bpy.data.images.new('_road_dbg', W, H, alpha=False)
    im.pixels.foreach_set(big.astype(np.float32).ravel())
    im.filepath_raw = path
    im.file_format = 'PNG'
    im.save()
    bpy.data.images.remove(im)


# ------------------------------------------------------------------------------------------------ points
# App cameras (src/scene/CameraRig.tsx) in Blender axes (three (x, y, z) -> Blender (x, -z, y)): the HOME
# eye, and the offset the arrival framing adds behind the stop.
HOME_EYE = np.array([-15.5, -22.5, 15.5])
ARRIVE_OFF = np.array([-1.2, -1.8, 3.1])
# Each animal on the board: height (Animals.tsx HEIGHT), footprint radius, and the ground its reactions
# cover (Animals.tsx MOVES): 'line' = charge / step that far forward, 'loop' = the zebra's circle or the
# cheetah's sprint loop of that radius in front of it. The legs (0.75 r) need near-flat ground; along the
# reactions the app follows the ground (M5), so that ground only has to be clear and free of steps.
# Radii: about 0.85 x the half body length of the M1 models at that height (elephant 1.61 m long, rhino
# 1.06, hippo and buffalo 0.87, lion 0.75, leopard 0.71, cheetah, zebra and wildebeest about 0.6).
ANIMAL = {
    'elephant': (0.95, 0.70, 0.7, 'line'), 'giraffe': (1.50, 0.45, 0.0, 'line'),
    'lion': (0.45, 0.34, 0.0, 'line'), 'rhino': (0.56, 0.48, 1.2, 'line'),
    'leopard': (0.36, 0.31, 0.0, 'line'), 'zebra': (0.50, 0.30, 0.45, 'loop'),
    'cheetah': (0.38, 0.30, 1.4, 'loop'), 'hippo': (0.42, 0.40, 0.0, 'line'),
    'buffalo': (0.50, 0.40, 0.35, 'line'), 'wildebeest': (0.48, 0.30, 0.8, 'line'),
}
HERD_MOVES = {'zebra', 'buffalo', 'wildebeest'}   # their herd repeats the lead's reaction (move.herd)
# Spot hints (x, y) read off the top view; points() moves each to the best clear, flat cell within `snap`.
# herd: scales of the extra animals (v1 counts); water: stands in the shallows; ledge: prefers a raised spot.
SPOTS = {
    'wildebeest': dict(at=(8.1, 0.9), herd=(1.0, 0.95, 0.95, 1.0)),
    # the mountain's foot round the stop is steep or hidden behind the road bank: the one flat, raised spot
    # both app cameras see is this lobe south of the stop (scan of every cell within 3 m of it)
    'leopard': dict(at=(3.95, 4.6), ledge=True, snap=0.3),
    'giraffe': dict(at=(-1.55, 8.45), herd=(0.95,)),
    'elephant': dict(at=(-5.3, 5.3), herd=(0.55, 1.0)),
    'lion': dict(at=(-2.9, 2.6), herd=(0.85,), snap=1.0),
    'rhino': dict(at=(-1.9, -2.1)),
    'buffalo': dict(at=(-5.7, -2.3), herd=(1.0, 0.95)),
    'zebra': dict(at=(-6.3, -4.9), herd=(1.0, 0.95)),
    # its 1.4 m sprint loop needs open ground; it hops onto the tall mound, so it waits close to it
    'cheetah': dict(at=(0.5, -5.4), snap=1.6, near=('mound_cheetah_1', 1.2)),
    'hippo': dict(at=(4.6, -7.7), water=True),
}
CAMP_SPOT = 'fire_camp'                    # the camp is framed on its campfire
PERCH = {'cheetah': 'mound_cheetah_1', 'leopard': 'baobab_leopard'}
HERD_TURN = (0.35, -0.45, 0.6, -0.25)      # herd yaw offsets from the lead (rad)


def _mesh_bvh(objs):
    verts, polys = [], []
    for o in objs:
        mw, base = o.matrix_world, len(verts)
        verts += [mw @ v.co for v in o.data.vertices]
        polys += [[base + i for i in p.vertices] for p in o.data.polygons]
    return BVHTree.FromPolygons(verts, polys) if polys else None


def occluders():
    """BVH over everything that can hide an animal from the app cameras: plate tops and walls, props."""
    objs = [o for o in bpy.data.collections['BOARD'].objects if o.type == 'MESH' and not o.name.startswith('water_')]
    objs += [o for o in bpy.data.collections['PROPS'].objects if o.type == 'MESH' and not o.name.startswith('trap_')]
    return _mesh_bvh(objs)


def _seen(bvh, eye, target, margin=0.12):
    d = Vector(target) - Vector(eye)
    return bvh.ray_cast(Vector(eye), d.normalized(), d.length - margin)[0] is None


def arrive_eye(p, z, stop):
    """CameraRig arrival eye for an animal at p (x, y) on ground z, its stop (x, y, z)."""
    look = np.array([p[0] + (stop[0] - p[0]) * 0.35, p[1] + (stop[1] - p[1]) * 0.35, z + 0.35])
    d = np.array([stop[0] - p[0], stop[1] - p[1]])
    n = float(np.linalg.norm(d))
    d = d / n if n > 0.1 else np.array([-0.6, -1.0]) / math.hypot(0.6, 1.0)
    return look + np.array([d[0], d[1], 0.0]) * 4.6 + ARRIVE_OFF


def facing(p, z, stop):
    """Unit (x, y) an animal at p looks along: at the arrival camera, turned a little to the HOME camera."""
    a = arrive_eye(p, z, stop)[:2] - np.asarray(p)
    b = HOME_EYE[:2] - np.asarray(p)
    f = 0.65 * a / np.linalg.norm(a) + 0.35 * b / np.linalg.norm(b)
    return f / np.linalg.norm(f)


def yaw_of(f):
    """Blender Z rotation that turns an Empty's -Y (the app's forward, three.js +Z) to direction f (x, y)."""
    return math.atan2(f[0], -f[1])


def _turn(f, a):
    c, s = math.cos(a), math.sin(a)
    return np.array([c * f[0] - s * f[1], s * f[0] + c * f[1]])


def cells_near(m, pts, r):
    """Grid cells (rows, cols) within r of any point of pts (K, 2), cell-centred."""
    res, n = m['res'], len(m['xs'])
    k = int(math.ceil(r / res))
    dj, di = np.mgrid[-k:k + 1, -k:k + 1]
    keep = (dj * res) ** 2 + (di * res) ** 2 <= r * r + 1e-9
    dj, di = dj[keep], di[keep]
    pts = np.atleast_2d(np.asarray(pts, float))
    i0 = np.clip(((pts[:, 0] + HALF) / res).astype(int), 0, n - 1)
    j0 = np.clip(((pts[:, 1] + HALF) / res).astype(int), 0, n - 1)
    u = np.unique(np.clip(j0[:, None] + dj[None], 0, n - 1).ravel() * n + np.clip(i0[:, None] + di[None], 0, n - 1).ravel())
    return u // n, u % n


def reach_pts(p, f, reach, kind):
    """Ground an animal's reactions cover (its home included), as sample points."""
    p, f = np.asarray(p, float), np.asarray(f, float)
    if reach <= 0:
        return p[None]
    if kind == 'line':
        return p[None] + f[None] * np.linspace(0, reach, max(2, int(reach / 0.1) + 1))[:, None]
    side = np.array([-f[1], f[0]])
    a = np.linspace(0, 2 * math.pi, 25)
    return p[None] + side[None] * (np.sin(a) * reach)[:, None] + f[None] * ((1 - np.cos(a)) * reach * 0.8)[:, None]


def spot_check(m, ctx, tile, p, r, reach, kind, f=None, water=False, vis=0.0):
    """Base score of an animal of footprint r standing at p (x, y): None where it may not stand (off its plate,
    on a seam, prop or the road, in or out of water, uneven ground under it or under its reactions, or less
    than `vis` of it seen from either app camera)."""
    pi, stop = ctx['pidx'][tile], ctx['stop3'][tile]
    h = ANIMAL[tile][0]
    j, i = cell_of(m, p)
    z = float(m['Z'][j, i])
    f = facing(p, z, stop) if f is None else f
    fp = cells_near(m, [p], r + 0.08)
    if np.any(m['P'][fp] != pi) or np.any(m['seam'][fp]) or np.any(m['miss'][fp]):
        return None
    if np.any(m['props'][cells_near(m, [p], r)]):
        return None
    wet = m['water'][fp]
    if (water and not wet.all()) or (not water and wet.any()):
        return None
    if float(np.min(np.linalg.norm(ctx['line'] - np.asarray(p), axis=1))) < ROAD_W / 2 + FEATHER + 0.6 * r:
        return None
    zf = m['Z'][cells_near(m, [p], 0.75 * r)]
    rng_fp = float(zf.max() - zf.min())
    pc = cells_near(m, reach_pts(p, f, reach, kind), 0.7 * r)
    rng_path = float(np.abs(m['Z'][pc] - z).max())
    if np.any(m['props'][pc]) or (not water and np.any(m['water'][pc])):
        return None
    if rng_fp > 0.10 or rng_path > 0.30:
        return None
    score = 10 * rng_fp + 3 * rng_path + 5 * max(0.0, float(m['slope'][j, i]) - 0.25)
    eye = arrive_eye(p, z, stop)
    tops = [(p[0], p[1], z + h * k) for k in (0.35, 0.7, 1.0)]
    vis_home = sum(_seen(ctx['occ'], HOME_EYE, t) for t in tops) / 3
    vis_arr = sum(_seen(ctx['occ'], eye, t) for t in tops) / 3
    if min(vis_home, vis_arr) < vis:
        return None
    score += 3 * (1 - vis_home) + 3 * (1 - vis_arr)
    info = dict(z=z, f=f, flat=round(rng_fp, 3), path=round(rng_path, 3), home=round(vis_home, 2),
                arrive=round(vis_arr, 2))
    if water:
        hw = ctx['wbvh'].ray_cast(Vector((p[0], p[1], 50.0)), Vector((0, 0, -1)))
        if hw[0] is None:
            return None
        depth = hw[0].z - z
        if not 0.06 <= depth <= 0.35:
            return None
        score += 5 * abs(depth - 0.15)
        info['depth'] = round(depth, 3)
    return score, info


def _cands(m, c, r0, r1):
    rows, cols = cells_near(m, [c], r1)
    xy = np.stack([m['xs'][cols], m['ys'][rows]], 1)
    d = np.linalg.norm(xy - np.asarray(c), axis=1)
    return xy[d >= r0]


TURNS = (0.0, 0.44, -0.44, 0.87, -0.87)    # facing tried: at the cameras, then up to 50 deg either way


def place_poi(m, ctx, tile, spec, snap=0.8):
    """Best cell within `snap` of the hint: clear, flat, seen; near its stop (and spec['near'] = (prop, d))."""
    h, r, reach, kind = ANIMAL[tile]
    hint, stop = np.asarray(spec['at'], float), ctx['stop3'][tile]
    near = spec.get('near')
    best = None
    for p in _cands(m, hint, 0.0, spec.get('snap', snap)):
        j, i = cell_of(m, p)
        f0 = facing(p, float(m['Z'][j, i]), stop)
        got = None
        for a in TURNS:
            g = spot_check(m, ctx, tile, p, r, reach, kind, f=_turn(f0, a), water=spec.get('water', False), vis=0.6)
            if g is not None and (got is None or g[0] + 1.2 * abs(a) < got[0]):
                got = (g[0] + 1.2 * abs(a), g[1])
        if got is None:
            continue
        sc, info = got
        ds = math.hypot(p[0] - stop[0], p[1] - stop[1])
        sc += 1.5 * float(np.linalg.norm(p - hint)) + 1.5 * max(0.0, ds - 2.4) + 3 * max(0.0, 1.0 - ds)
        if near:
            o = bpy.data.objects[near[0]]
            sc += 3 * max(0.0, math.hypot(p[0] - o.location.x, p[1] - o.location.y) - near[1])
        if spec.get('ledge'):
            ring = cells_near(m, [p], 0.9)
            d = np.hypot(m['xs'][ring[1]] - p[0], m['ys'][ring[0]] - p[1])
            prom = info['z'] - float(m['Z'][ring][d > 0.5].mean())
            sc -= 4 * min(0.35, max(0.0, prom))
            info['prom'] = round(prom, 3)
        if best is None or sc < best[0]:
            best = (sc, p, info)
    return best


def place_herd(m, ctx, tile, lead, scales):
    """Extra herd animals round the lead: beside or behind it (not in its reaction path), spaced apart."""
    h, r, reach, kind = ANIMAL[tile]
    lp, lf = lead[1], lead[2]['f']
    lead_path = reach_pts(lp, lf, reach, kind)
    hr = reach * 0.8 if tile in HERD_MOVES else 0.0
    placed, out = [(lp, r)], []
    for n, sc_k in enumerate(scales):
        rk = r * sc_k
        fk = _turn(lf, HERD_TURN[n % len(HERD_TURN)])
        best = None
        for q in _cands(m, lp, 0.5, 1.7):
            if any(np.linalg.norm(q - pj) < 0.95 * (rj + rk) for pj, rj in placed):
                continue
            if float(np.min(np.linalg.norm(lead_path - q, axis=1))) < rk + 0.6 * r:
                continue
            got = spot_check(m, ctx, tile, q, rk, hr, kind, f=fk)
            if got is None:
                continue
            sc, info = got
            v = q - lp
            dv = float(np.linalg.norm(v))
            sc += 2 * max(0.0, float(np.dot(v / dv, lf)) - 0.2) + abs(dv - (r + rk) * 1.25)
            if best is None or sc < best[0]:
                best = (sc, q, dict(info, f=fk, scale=sc_k))
        if best is None:
            out.append(None)
            continue
        out.append(best)
        placed.append((best[1], rk))
    return out


def mound_top(o, step=0.03, flat=0.08, k=2):
    """Highest flat patch (height range under `flat` within k cells) on a termite mound, (x, y, z). The
    Hyper3D mound's flanks are steep all the way up (ranges 0.27-0.33 m over 12 cm), so this is its summit."""
    bvh = _mesh_bvh([o])
    co = np.array([o.matrix_world @ v.co for v in o.data.vertices])
    x0, y0 = co[:, :2].min(0)
    x1, y1 = co[:, :2].max(0)
    xs, ys = np.arange(x0, x1, step), np.arange(y0, y1, step)
    Z = np.full((len(ys), len(xs)), np.nan)
    for j, y in enumerate(ys):
        for i, x in enumerate(xs):
            hit = bvh.ray_cast(Vector((x, y, 50.0)), Vector((0, 0, -1)))
            if hit[0] is not None:
                Z[j, i] = hit[0].z
    best = None
    for j in range(k, len(ys) - k):
        for i in range(k, len(xs) - k):
            w = Z[j - k:j + k + 1, i - k:i + k + 1]
            if np.isnan(w).any() or w.max() - w.min() > flat:
                continue
            if best is None or Z[j, i] > best[2]:
                best = (float(xs[i]), float(ys[j]), float(Z[j, i]))
    return best


def crown_spot(o, eye, frac=0.7):
    """Point on a tree crown's surface facing eye (x, y, z): the leopard hides there and shows its eyes."""
    co = np.array([o.matrix_world @ v.co for v in o.data.vertices])
    z0, z1 = co[:, 2].min(), co[:, 2].max()
    c = co[co[:, 2] > z0 + frac * (z1 - z0)].mean(0)
    d = Vector(c) - Vector(eye)
    hit = _mesh_bvh([o]).ray_cast(Vector(eye), d.normalized(), d.length + 1.0)
    p = np.array(hit[0]) if hit[0] is not None else c
    back = np.asarray(eye) - p
    return p + back / np.linalg.norm(back) * 0.04 - np.array([0, 0, 0.1])


def _road_bvh():
    return _mesh_bvh([o for o in bpy.data.collections['ROAD'].objects if o.type == 'MESH' and o.name.startswith('road_')])


def road_surface(pl, spacing=0.05):
    """Road centre on the road surface at equal 3D arc-length steps: (Q (N, 3), s (N,), map 2D -> 3D arc
    length, samples interpolated over the grooves)."""
    line, d2 = resample(pl['line'], 0.01)
    bvh = _road_bvh()
    z = np.full(len(line), np.nan)
    for k, (x, y) in enumerate(line):
        hit = bvh.ray_cast(Vector((x, y, 50.0)), Vector((0, 0, -1)))
        if hit[0] is not None:
            z[k] = hit[0].z
    ok = ~np.isnan(z)
    idx = np.arange(len(line))
    z[~ok] = np.interp(idx[~ok], idx[ok], z[ok])
    P = np.c_[line, z]
    d3 = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    s = np.arange(0, d3[-1], spacing)
    s = np.r_[s, d3[-1]] if d3[-1] - s[-1] > spacing * 0.3 else s
    Q = np.stack([np.interp(s, d3, P[:, c]) for c in range(3)], 1)
    return Q, s, (lambda a: np.interp(a, d2, d3)), int((~ok).sum())


def _empty(name, coll, loc, yaw=0.0, scale=1.0, size=0.2, shape='SINGLE_ARROW'):
    o = bpy.data.objects.get(name) or bpy.data.objects.new(name, None)
    for c in list(o.users_collection):
        c.objects.unlink(o)
    coll.objects.link(o)
    o.empty_display_type, o.empty_display_size = shape, size
    o.location = tuple(float(v) for v in loc)
    o.rotation_euler = (0.0, 0.0, float(yaw))
    o.scale = (float(scale),) * 3
    return o


def points(pl, m, ti=None, spots=None, coll='POINTS'):
    """stop_<tile> on the road, poi_<tile> / herd_<tile>_<n> / perch_<tile> beside it (Empties, -Y = the
    animal's forward), plus route_line (the road centre as one open edge chain). Returns the placement report."""
    spots = spots or SPOTS
    ti = ti or top_index()
    c = bpy.data.collections.get(coll)
    if c is None:
        c = bpy.data.collections.new(coll)
        bpy.data.scenes['Board'].collection.children.link(c)
    for o in list(c.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    Q, s, to3, gaps = road_surface(pl)
    t_all, _ = frames(Q[:, :2])
    stop3, out = {}, {}
    for t, (x, y) in pl['stops'].items():
        k = int(np.argmin(np.hypot(Q[:, 0] - x, Q[:, 1] - y)))
        stop3[t] = Q[k]
        _empty(f'stop_{t}', c, Q[k], yaw_of(t_all[k]), shape='CONE', size=0.12)
        out[t] = dict(stop=tuple(np.round(Q[k], 3)), s=round(float(s[k]), 3))
    names = m['plates']
    ctx = dict(pidx={t: names.index(f'plate_{t}_top') for t in spots}, stop3=stop3, line=pl['line'],
               occ=occluders(), wbvh=_mesh_bvh([o for o in bpy.data.collections['BOARD'].objects
                                                if o.name.startswith('water_')]))
    for t, spec in spots.items():
        got = place_poi(m, ctx, t, spec)
        if got is None:
            out[t]['poi'] = None
            continue
        sc, p, info = got
        z = ground_hit(ti, p[0], p[1])[0]
        _empty(f'poi_{t}', c, (p[0], p[1], z), yaw_of(info['f']))
        out[t].update(poi=(round(float(p[0]), 2), round(float(p[1]), 2), round(z, 3)), score=round(sc, 2),
                      **{k: v for k, v in info.items() if k not in ('z', 'f')})
        herd = place_herd(m, ctx, t, got, spec.get('herd', ()))
        out[t]['herd'] = []
        for n, hb in enumerate(herd, 1):
            if hb is None:
                out[t]['herd'].append(None)
                continue
            q = hb[1]
            zq = ground_hit(ti, q[0], q[1])[0]
            _empty(f'herd_{t}_{n:02d}', c, (q[0], q[1], zq), yaw_of(hb[2]['f']), hb[2]['scale'])
            out[t]['herd'].append((round(float(q[0]), 2), round(float(q[1]), 2), hb[2]['scale'], hb[2]['flat']))
    # the camp: framed on its campfire, looking at the camp stop
    fire = bpy.data.objects.get(CAMP_SPOT)
    if fire and 'camp' in stop3:
        p = np.array(fire.location[:2])
        f = stop3['camp'][:2] - p
        _empty('poi_camp', c, (p[0], p[1], ground_hit(ti, p[0], p[1])[0]), yaw_of(f / np.linalg.norm(f)))
        out['camp']['poi'] = (round(float(p[0]), 2), round(float(p[1]), 2))
    # perches
    for t, prop in PERCH.items():
        o = bpy.data.objects.get(prop)
        poi = bpy.data.objects.get(f'poi_{t}')
        if o is None or poi is None:
            continue
        if t == 'leopard':
            eye = arrive_eye(np.array(poi.location[:2]), poi.location.z, stop3[t])
            p = crown_spot(o, eye)
        else:
            p = mound_top(o)
        if p is None:
            continue
        _empty(f'perch_{t}', c, p, poi.rotation_euler.z, shape='SPHERE', size=0.06)
        out[t]['perch'] = tuple(round(float(v), 3) for v in p)
    # route_line: the road centre on the road surface, one open chain of loose edges
    old = bpy.data.objects.get('route_line')
    if old:
        me_old = old.data
        bpy.data.objects.remove(old, do_unlink=True)
        if me_old.users == 0:
            bpy.data.meshes.remove(me_old)
    me = bpy.data.meshes.new('route_line')
    me.from_pydata([tuple(v) for v in Q], [(k, k + 1) for k in range(len(Q) - 1)], [])
    ob = bpy.data.objects.new('route_line', me)
    bpy.data.collections['ROAD'].objects.link(ob)
    ob.hide_render = True
    out['_road'] = dict(length=round(float(s[-1]), 3), samples=len(Q), groove_samples=gaps)
    return out


def export_path(pl, spacing=0.05, path=None):
    """road_path.json: equally spaced samples on the road surface (three.js axes: x, z, -y), the stops' arc
    lengths, the road pieces' arc-length ranges and every point Empty (stop/poi/herd/perch)."""
    path = path or os.path.join(WORK, 'road_path.json')
    Q, s, to3, gaps = road_surface(pl, spacing)
    v3 = lambda p: [round(float(p[0]), 3), round(float(p[2]), 3), round(float(-p[1]), 3)]
    order = [t for _, _, t in VIA if t]
    stops = {}
    for t in order:
        x, y = pl['stops'][t]
        stops[t] = round(float(s[int(np.argmin(np.hypot(Q[:, 0] - x, Q[:, 1] - y)))]), 3)
    pieces = [dict(name=o.name, tile=o['tile'], s0=round(float(to3(o['s0'])), 3), s1=round(float(to3(o['s1'])), 3))
              for o in bpy.data.collections['ROAD'].objects if o.name.startswith('road_') and 's0' in o]
    pieces.sort(key=lambda d: d['s0'])
    spot = lambda o: dict(p=v3(o.location), yaw=round(o.rotation_euler.z, 4), scale=round(o.scale.x, 3))
    pc = bpy.data.collections.get('POINTS')
    objs = sorted(pc.objects, key=lambda o: o.name) if pc else []
    data = dict(
        version=2, units='m', axes='three.js (x, y up, z = -Blender y); yaw about +y, 0 = facing +z',
        spacing=spacing, length=round(float(s[-1]), 3), count=len(Q), order=order, stops=stops, pieces=pieces,
        points=[v3(p) for p in Q],
        poi={o.name[4:]: spot(o) for o in objs if o.name.startswith('poi_')},
        herd={t: [spot(o) for o in objs if o.name.startswith(f'herd_{t}_')]
              for t in order if any(o.name.startswith(f'herd_{t}_') for o in objs)},
        perch={o.name[6:]: spot(o) for o in objs if o.name.startswith('perch_')},
    )
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as fh:
        json.dump(data, fh, separators=(',', ':'))
    return dict(path=path, bytes=os.path.getsize(path), count=len(Q), length=data['length'], groove_samples=gaps)
