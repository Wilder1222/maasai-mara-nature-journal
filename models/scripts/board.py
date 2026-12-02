"""Masai Mara diorama board: 11 interlocking jigsaw tiles with rounded rims and strata walls.

Run inside Blender (MCP):  exec(open(r'<path>/board.py', encoding='utf-8').read())
Blender axes: X east, Y north, Z up. Board ~20 x 14, tile tops near Z=0, strata down to Z=-1.2.
"""
import bpy
import bmesh
import math
import random
from mathutils import Vector, noise
from mathutils.geometry import delaunay_2d_cdt
from mathutils.kdtree import KDTree

W, H, CORNER = 20.0, 14.0, 2.4
DEPTH = 1.5
GAP = 0.035          # each tile is inset by this, so seams are 7 cm wide
RIM = 0.07           # rounded top edge radius
GRID = 0.17          # interior point spacing of the top surface
WATER_Z = -0.065

SEEDS = {
    'giraffe': (-7.2, 4.4), 'leopard': (-2.4, 4.9), 'lion': (2.6, 4.5), 'wildebeest': (7.4, 4.6),
    'elephant': (-6.2, -0.1), 'rhino': (0.0, 0.3), 'camp': (6.3, 0.0),
    'buffalo': (-7.4, -4.6), 'zebra': (-2.5, -4.7), 'cheetah': (2.5, -4.5), 'hippo': (7.4, -4.4),
}
IDS = list(SEEDS)
BASE_H = {'giraffe': 0.02, 'leopard': 0.05, 'lion': 0.04, 'wildebeest': 0.0, 'elephant': 0.0, 'rhino': 0.03,
          'camp': 0.01, 'buffalo': -0.015, 'zebra': 0.0, 'cheetah': 0.03, 'hippo': -0.01}

# Mara River: enters in the north-east, bends past the camp, ends in the hippo shallows.
RIVER = [(8.7, 5.5), (8.3, 4.0), (7.7, 2.6), (8.2, 1.0), (8.0, -0.4), (7.3, -1.8), (7.9, -3.2), (7.3, -4.5), (7.7, -5.4)]
POND = ((-6.9, 0.5), 1.1)                     # elephant waterhole
TERRACES = [((-2.0, -5.7), 1.75, -0.10), ((-2.4, -5.95), 1.15, -0.19)]   # zebra stepped pools
WALLOW = ((-7.3, -4.3), 1.5)                  # buffalo mud


def v2(p):
    return Vector((p[0], p[1]))


def smoothstep(e0, e1, x):
    t = max(0.0, min(1.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


def rounded_rect(step=0.09):
    hw, hh, r = W / 2, H / 2, CORNER
    centers = [(hw - r, -hh + r), (hw - r, hh - r), (-hw + r, hh - r), (-hw + r, -hh + r)]
    starts = [-math.pi / 2, 0.0, math.pi / 2, math.pi]
    pts = []
    for k4 in range(4):
        (cx, cy), a0 = centers[k4], starts[k4]
        n = max(4, int(r * math.pi / 2 / step))
        for k in range(n):
            a = a0 + (math.pi / 2) * k / n
            pts.append(Vector((cx + r * math.cos(a), cy + r * math.sin(a))))
        a1 = a0 + math.pi / 2
        p0 = Vector((cx + r * math.cos(a1), cy + r * math.sin(a1)))
        (nx, ny), a2 = centers[(k4 + 1) % 4], starts[(k4 + 1) % 4]
        p1 = Vector((nx + r * math.cos(a2), ny + r * math.sin(a2)))
        m = max(1, int((p1 - p0).length / step))
        for k in range(m):
            pts.append(p0.lerp(p1, k / m))
    out = []
    n = len(pts)
    for i, p in enumerate(pts):
        t = (pts[(i + 1) % n] - pts[i - 1]).normalized()
        nrm = Vector((t.y, -t.x))
        w = 0.12 * noise.noise(Vector((p.x * 0.33, p.y * 0.33, 1.7)))
        out.append(p + nrm * w)
    return out


def bisector(i, j):
    si, sj = v2(SEEDS[i]), v2(SEEDS[j])
    d = sj - si
    return d, (sj.length_squared - si.length_squared) / 2


def clip(poly, i, j):
    d, c = bisector(i, j)
    res = []
    for a, b in zip(poly, poly[1:] + poly[:1]):
        fa, fb = a.dot(d) - c, b.dot(d) - c
        if fa <= 0:
            res.append(a)
        if (fa <= 0) != (fb <= 0):
            res.append(a.lerp(b, fa / (fa - fb)))
    return res


def on_bisector(p, i, j, eps=1e-6):
    d, c = bisector(i, j)
    return abs(p.dot(d) - c) < eps * d.length


def chaikin(pts, n=2):
    for _ in range(n):
        out = [pts[0]]
        for a, b in zip(pts[:-1], pts[1:]):
            out += [a.lerp(b, 0.25), a.lerp(b, 0.75)]
        out.append(pts[-1])
        pts = out
    return pts


def jigsaw(a, b, rng):
    """Shared boundary a->b: a gentle S-wave and, on long edges, one jigsaw knob."""
    L = (b - a).length
    u = (b - a) / L
    v = Vector((-u.y, u.x))
    phase = rng.uniform(0, math.tau)
    amp = min(0.2, 0.055 * L)

    def wave(s):
        return amp * math.sin(math.pi * s / L) * math.sin(math.tau * 0.9 * s / L + phase)

    if L > 2.0:
        k = max(0.85, min(1.25, L / 3.6))
        w, R, h = 0.18 * k, 0.33 * k, 0.45 * k
        m = L * rng.uniform(0.42, 0.58)
        side = rng.choice((-1, 1))
        phl = -(math.pi - math.acos(w / R))
        phr = -math.acos(w / R)
        neck = h + R * math.sin(phl)
        local = [(s * (m - w) / 12, 0.0) for s in range(12)]
        local += [(m - w, 0.0), (m - w, neck * 0.5)]
        for k2 in range(29):
            ph = phl + (phr - phl - math.tau) * k2 / 28
            local.append((m + R * math.cos(ph), h + R * math.sin(ph)))
        local += [(m + w, neck * 0.5), (m + w, 0.0)]
        local += [(m + w + (L - m - w) * s / 12, 0.0) for s in range(1, 13)]
        local = [(s, t * side) for s, t in local]
    else:
        n = max(4, int(L / 0.08))
        local = [(L * s / n, 0.0) for s in range(n + 1)]
    pts = [a + u * s + v * (t + wave(s)) for s, t in local]
    pts[0], pts[-1] = a.copy(), b.copy()
    pts = chaikin(pts, 2)
    pts[0], pts[-1] = a.copy(), b.copy()
    return pts


CURVES = {}


def cell_outlines(seed=11):
    rng = random.Random(seed)
    CURVES.clear()
    outline = rounded_rect()
    raw = {}
    for i in IDS:
        poly = outline
        for j in IDS:
            if j != i:
                poly = clip(poly, i, j)
        raw[i] = poly
    curves, cells = {}, {}
    for i in IDS:
        poly, out = raw[i], []
        n = len(poly)
        for k in range(n):
            a, b = poly[k], poly[(k + 1) % n]
            nb = next((j for j in IDS if j != i and on_bisector(a, i, j) and on_bisector(b, i, j)), None)
            if nb is None:
                out.append(a)
                continue
            key = tuple(sorted((i, nb)))
            if key not in curves:
                curves[key] = (i, jigsaw(a, b, rng))
            owner, pts = curves[key]
            out += (pts if owner == i else list(reversed(pts)))[:-1]
        cells[i] = out
    CURVES.update({k: pts for k, (_, pts) in curves.items()})
    return cells


def resample(poly, step):
    n0 = len(poly)
    per = [(poly[(k + 1) % n0] - poly[k]).length for k in range(n0)]
    total = sum(per)
    n = max(24, int(total / step))
    out, acc, k = [], 0.0, 0
    for m in range(n):
        target = total * m / n
        while k < n0 - 1 and acc + per[k] < target:
            acc += per[k]
            k += 1
        t = (target - acc) / per[k] if per[k] else 0.0
        out.append(poly[k].lerp(poly[(k + 1) % n0], t))
    return out


def area(poly):
    return 0.5 * sum(a.x * b.y - b.x * a.y for a, b in zip(poly, poly[1:] + poly[:1]))


def normals_in(poly):
    n = len(poly)
    raw = []
    for k in range(n):
        t = (poly[(k + 1) % n] - poly[k - 1]).normalized()
        raw.append(Vector((-t.y, t.x)))
    return [(raw[k - 1] + raw[k] * 2 + raw[(k + 1) % n]).normalized() for k in range(n)]


def point_in(poly, x, y):
    inside = False
    for a, b in zip(poly, poly[1:] + poly[:1]):
        if (a.y > y) != (b.y > y) and x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x:
            inside = not inside
    return inside


def seg_dist(p, pts):
    best = 1e9
    for a, b in zip(pts[:-1], pts[1:]):
        a, b = Vector(a), Vector(b)
        ab = b - a
        t = max(0.0, min(1.0, (p - a).dot(ab) / ab.length_squared))
        best = min(best, (a + ab * t - p).length)
    return best


def carve(x, y):
    """Water features cut across tile seams, so this part has no rim falloff."""
    p = Vector((x, y))
    d = seg_dist(p, RIVER)
    width = 0.34 + 0.22 * smoothstep(-1.5, -4.5, y)
    z = -0.13 * (1 - smoothstep(width * 0.55, width, d))
    return z


def relief(tile, x, y):
    z = 0.032 * noise.noise(Vector((x * 0.55, y * 0.55, 3.1))) + 0.01 * noise.noise(Vector((x * 2.4, y * 2.4, 8.0)))
    if tile == 'elephant':
        (cx, cy), r = POND
        d = math.hypot(x - cx, (y - cy) * 1.3)
        z -= 0.13 * (1 - smoothstep(r * 0.55, r, d))
    if tile == 'zebra':
        for (cx, cy), r, depth in TERRACES:
            d = math.hypot((x - cx) * 0.8, y - cy)
            z = min(z, depth + 0.012 * noise.noise(Vector((x * 3, y * 3, 2.0))) - 0.03 * (1 - smoothstep(0.0, r, d))) if d < r else z
    if tile == 'cheetah':
        z += 0.17 * smoothstep(-6.6, -2.6, y)
    if tile == 'lion':
        z += 0.1 * (1 - smoothstep(0.4, 2.2, math.hypot(x - 2.8, y - 4.9)))
    if tile == 'leopard':
        z += 0.12 * smoothstep(3.4, 6.6, y)
    if tile == 'buffalo':
        (cx, cy), r = WALLOW
        z -= 0.05 * (1 - smoothstep(r * 0.4, r, math.hypot(x - cx, (y - cy) * 1.2)))
    return z


def strata_offset(z, s):
    return 0.016 * math.sin(z * 31.0) + 0.011 * math.sin(z * 13.0 + 1.3) + 0.008 * noise.noise(Vector((s * 0.9, z * 4.0, 5.0)))


def build_tile(tile, outline, mats):
    o = resample(outline, 0.065)
    if area(o) < 0:
        o.reverse()
    nin = normals_in(o)
    o = [p + q * GAP for p, q in zip(o, nin)]
    nin = normals_in(o)
    base = BASE_H[tile]
    n = len(o)
    per = [0.0]
    for k in range(1, n + 1):
        per.append(per[-1] + (o[k % n] - o[k - 1]).length)
    total = per[-1]
    ztop = [base + carve(p.x, p.y) for p in o]

    bm = bmesh.new()
    uvl = bm.loops.layers.uv.new('UVMap')
    xs, ys = [p.x for p in o], [p.y for p in o]
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
    span = max(maxx - minx, maxy - miny)

    rings, ring_z = [], []
    for k in range(5):
        a = (math.pi / 2) * k / 4
        inset = RIM * (1 - math.sin(a))
        rings.append([o[i] + nin[i] * inset for i in range(n)])
        ring_z.append([ztop[i] - RIM + RIM * math.cos(a) for i in range(n)])
    for k in range(1, 27):
        t = k / 26
        zs = [ztop[i] - RIM + (-DEPTH + 0.05 - (ztop[i] - RIM)) * t for i in range(n)]
        rings.append([o[i] - nin[i] * strata_offset(zs[i], per[i]) for i in range(n)])
        ring_z.append(zs)
    rings.append([o[i] + nin[i] * 0.04 for i in range(n)])
    ring_z.append([-DEPTH] * n)
    verts = [[bm.verts.new((rings[r][i].x, rings[r][i].y, ring_z[r][i])) for i in range(n)] for r in range(len(rings))]

    # Top surface: constrained Delaunay inside the top boundary ring.
    top = rings[0]
    kd = KDTree(n)
    for i, p in enumerate(top):
        kd.insert((p.x, p.y, 0.0), i)
    kd.balance()
    jit = random.Random(sum(map(ord, tile)))
    interior = []
    y, row = miny + GRID / 2, 0
    while y < maxy:
        x = minx + GRID / 2 + (GRID / 2 if row % 2 else 0)
        while x < maxx:
            px, py = x + jit.uniform(-0.03, 0.03), y + jit.uniform(-0.03, 0.03)
            if kd.find((px, py, 0.0))[2] > GRID * 0.7 and point_in(top, px, py):
                interior.append(Vector((px, py)))
            x += GRID
        y += GRID * 0.866
        row += 1
    res = delaunay_2d_cdt(top + interior, [], [list(range(n))], 1, 1e-7, True)
    out_verts, out_faces, orig = res[0], res[2], res[3]
    tv = []
    for oi, p in enumerate(out_verts):
        src = next((s for s in orig[oi] if s < n), None)
        if src is not None:
            tv.append(verts[0][src])
        else:
            falloff = smoothstep(0.0, 0.55, kd.find((p.x, p.y, 0.0))[2])
            tv.append(bm.verts.new((p.x, p.y, base + carve(p.x, p.y) + relief(tile, p.x, p.y) * falloff)))
    for f in out_faces:
        try:
            face = bm.faces.new([tv[i] for i in f])
        except ValueError:
            continue
        face.material_index = 0
        for loop in face.loops:
            co = loop.vert.co
            loop[uvl].uv = ((co.x - minx) / span, (co.y - miny) / span * 0.74)

    for r in range(len(verts) - 1):
        a, b = verts[r], verts[r + 1]
        for i in range(n):
            j = (i + 1) % n
            try:
                face = bm.faces.new((a[i], b[i], b[j], a[j]))
            except ValueError:
                continue
            face.material_index = 0 if r < 2 else 1
            ui, uj = per[i] / total, per[i + 1] / total
            for loop in face.loops:
                vi = loop.vert
                is_i = vi is a[i] or vi is b[i]
                if face.material_index == 0:
                    co = vi.co
                    loop[uvl].uv = ((co.x - minx) / span, (co.y - miny) / span * 0.74)
                else:
                    loop[uvl].uv = (ui if is_i else uj, 0.76 + 0.235 * (vi.co.z + DEPTH) / (DEPTH + 0.25))
    try:
        cap = bm.faces.new(list(reversed(verts[-1])))
        cap.material_index = 1
    except ValueError:
        pass
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    me = bpy.data.meshes.new(f'ground_{tile}')
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mats[tile])
    me.materials.append(mats['strata'])
    for poly in me.polygons:
        poly.use_smooth = True
    return bpy.data.objects.new(f'ground_{tile}', me), o


def build_board(mats):
    col = bpy.data.collections['COL_Board']
    for ob in list(col.all_objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    cells = cell_outlines()
    made = {}
    for tile in IDS:
        root = bpy.data.objects.new(f'tile_{tile}', None)
        root.empty_display_type = 'PLAIN_AXES'
        root.empty_display_size = 0.3
        col.objects.link(root)
        ground, outline = build_tile(tile, cells[tile], mats)
        col.objects.link(ground)
        ground.parent = root
        made[tile] = (root, ground, outline)
    return made


def adaptive_subdivision(on=True, pixel=2.5):
    """Render-time micro-displacement for the ground tiles (Cycles adaptive subdivision, Blender 5).

    'SIMPLE' keeps the tile outlines and the strata edges sharp; the material's height map does the relief.
    The modifier has to be last, so it is re-added after the Geometry Nodes scatter.
    """
    sc = bpy.context.scene
    sc.cycles.dicing_rate = pixel
    sc.cycles.preview_dicing_rate = max(pixel * 4, 8.0)
    # Memory guard: 1.5 px with 12 levels and 6x off-screen dicing peaked at ~16 GB for one close-up.
    sc.cycles.offscreen_dicing_scale = 30.0
    sc.cycles.max_subdivisions = 5
    count = 0
    for ob in bpy.data.collections['COL_Board'].all_objects:
        if ob.type != 'MESH' or not ob.name.startswith('ground_'):
            continue
        for m in [m for m in ob.modifiers if m.name == 'Adaptive']:
            ob.modifiers.remove(m)
        if not on:
            continue
        m = ob.modifiers.new('Adaptive', 'SUBSURF')
        m.subdivision_type = 'SIMPLE'
        m.levels = 0
        m.render_levels = 1
        m.use_adaptive_subdivision = True
        m.adaptive_space = 'PIXEL'
        m.adaptive_pixel_size = pixel
        count += 1
    return count
