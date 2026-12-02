"""Stylised safari jeep (pop-top roof, snorkel, roof rack). Front faces -Y, origin on the ground at the centre.

Built once into the hidden library collection LIB_Jeep; the diorama shows collection instances of it,
and export_web writes the library copy to /models/jeep.glb.
"""
import bpy
import bmesh
import math
from mathutils import Vector, Matrix

BASE = r'D:\study\projects\maasai-mara\models\scripts'
M = {}
exec(open(BASE + r'\materials.py', encoding='utf-8').read(), M)
P = {}
exec(open(BASE + r'\props.py', encoding='utf-8').read(), P)
hex_rgb = M['hex_rgb']


def paint(name, color, rough=0.55, metal=0.0, emit=None, strength=0.0):
    return P['mat_simple'](name, color, rough, metal, emit, strength)


def box(bm, size, loc, bevel=0.0, segs=3):
    geom = bmesh.ops.create_cube(bm, size=1.0)
    vs = geom['verts']
    bmesh.ops.scale(bm, vec=size, verts=vs)
    bmesh.ops.translate(bm, vec=loc, verts=vs)
    if bevel:
        edges = list({e for v in vs for e in v.link_edges})
        bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=segs, profile=0.5, affect='EDGES')
    return vs


def tube(bm, p0, p1, r, segs=8):
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    vs = bmesh.ops.create_cone(bm, cap_ends=True, segments=segs, radius1=r, radius2=r, depth=d.length)['verts']
    rot = d.to_track_quat('Z', 'Y').to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=Matrix.Translation((p0 + p1) / 2) @ rot, verts=vs)
    return vs


def mesh(name, bm, mats, smooth=True, angle=0.6):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    for p in me.polygons:
        p.use_smooth = smooth
    return me


def tyre_mesh(name, r=0.088, w=0.07, mats=()):
    bm = bmesh.new()
    segs, rings = 28, 10
    rows = []
    for i in range(rings + 1):
        a = math.pi * i / rings          # around the tyre cross-section
        rr = r - 0.018 + 0.018 * math.sin(a)
        x = -w / 2 + w * (1 - math.cos(a)) / 2
        rows.append((x, rr))
    grid = []
    for j in range(segs):
        b = math.tau * j / segs
        tread = 1.0 + (0.035 if j % 2 == 0 else 0.0) * math.sin(math.pi * 0.5)
        grid.append([bm.verts.new((x, math.cos(b) * rr * (tread if 2 < i < rings - 2 else 1), math.sin(b) * rr * (tread if 2 < i < rings - 2 else 1))) for i, (x, rr) in enumerate(rows)])
    for j in range(segs):
        k = (j + 1) % segs
        for i in range(rings):
            bm.faces.new((grid[j][i], grid[k][i], grid[k][i + 1], grid[j][i + 1]))
    for side in (0, rings):
        bm.faces.new([grid[j][side] for j in range(segs)][::(-1 if side == 0 else 1)])
    me = mesh(name, bm, [mats[0]])
    # Hub: rim disc + cap on the outer face.
    bm = bmesh.new()
    for sx in (-1, 1):
        vs = bmesh.ops.create_cone(bm, cap_ends=True, segments=20, radius1=r * 0.58, radius2=r * 0.5, depth=0.012)['verts']
        bmesh.ops.transform(bm, matrix=Matrix.Translation((sx * (w / 2 + 0.002), 0, 0)) @ Matrix.Rotation(math.radians(90), 4, 'Y'), verts=vs)
        vs = bmesh.ops.create_cone(bm, cap_ends=True, segments=12, radius1=r * 0.18, radius2=r * 0.12, depth=0.016)['verts']
        bmesh.ops.transform(bm, matrix=Matrix.Translation((sx * (w / 2 + 0.01), 0, 0)) @ Matrix.Rotation(math.radians(90), 4, 'Y'), verts=vs)
    hub = mesh(name + '_Hub', bm, [mats[1]])
    return me, hub


def build_jeep():
    lib = bpy.data.collections.get('COL_Library')
    col = bpy.data.collections.get('LIB_Jeep')
    if col is None:
        col = bpy.data.collections.new('LIB_Jeep')
        lib.children.link(col)
    for ob in list(col.all_objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    body = paint('MAT_Jeep_Paint', '#9c8f5c', 0.5)
    trim = paint('MAT_Jeep_Trim', '#4f4c3c', 0.7)
    canvas = P['mat_noisy']('MAT_Jeep_Canvas', [(0.4, '#c2b48c'), (0.6, '#cfc29c')], 12.0, 0.9, 0.12)
    rubber = paint('MAT_Tyre', '#2e2d29', 0.85)
    rim = paint('MAT_Jeep_Rim', '#d8cfb4', 0.45, 0.3)
    chrome = paint('MAT_Jeep_Chrome', '#c9c6bd', 0.25, 1.0)
    glass = paint('MAT_Jeep_Glass', '#26332f', 0.05, 0.2)
    lamp = paint('MAT_Jeep_Headlamp', '#fff1c4', 0.2, emit='#ffe3a0', strength=0.0)
    seat = paint('MAT_Jeep_Seat', '#6b4f36', 0.8)
    jerry = paint('MAT_Jeep_Jerrycan', '#6f7a3c', 0.6)
    root = bpy.data.objects.new('jeep', None)
    root.empty_display_size = 0.4
    col.objects.link(root)

    def add(name, me):
        ob = bpy.data.objects.new(name, me)
        col.objects.link(ob)
        ob.parent = root
        return ob

    W, L, R = 0.44, 0.96, 0.1
    zc = R + 0.012
    # Lower body + bonnet + rear tub.
    bm = bmesh.new()
    box(bm, (W, L * 0.94, 0.15), (0, 0, zc + 0.08), 0.03)
    box(bm, (W * 0.94, 0.3, 0.08), (0, -L * 0.33, zc + 0.19), 0.03)
    for sx in (-1, 1):
        box(bm, (0.035, 0.46, 0.13), (sx * (W / 2 - 0.0175), 0.17, zc + 0.215), 0.012)
    box(bm, (W, 0.035, 0.13), (0, L * 0.45, zc + 0.215), 0.012)
    add('jeep_body', mesh('SM_Jeep_Body', bm, [body]))
    # Dark wheel arches, sills, grille and bumpers.
    bm = bmesh.new()
    for sy in (-0.28, 0.28):
        for sx in (-1, 1):
            box(bm, (0.06, 0.24, 0.04), (sx * (W / 2 + 0.005), sy, zc + 0.1), 0.012)
    box(bm, (W * 0.8, 0.012, 0.07), (0, -L * 0.47 - 0.004, zc + 0.16), 0.004)
    box(bm, (W + 0.04, 0.05, 0.05), (0, -L * 0.5, zc + 0.04), 0.015)
    box(bm, (W + 0.02, 0.05, 0.045), (0, L * 0.5, zc + 0.04), 0.015)
    for sx in (-1, 1):
        box(bm, (0.035, L * 0.5, 0.025), (sx * (W / 2 + 0.012), 0, zc + 0.012), 0.008)
    add('jeep_trim', mesh('SM_Jeep_Trim', bm, [trim]))
    # Bull bar, snorkel, roll cage posts.
    bm = bmesh.new()
    y0 = -L * 0.52
    for sx in (-0.15, 0.15):
        tube(bm, (sx, y0, zc + 0.03), (sx, y0 - 0.01, zc + 0.2), 0.011)
    tube(bm, (-0.17, y0 - 0.01, zc + 0.2), (0.17, y0 - 0.01, zc + 0.2), 0.011)
    tube(bm, (0.18, -0.14, zc + 0.24), (0.2, -0.12, zc + 0.5), 0.014)
    tube(bm, (0.2, -0.12, zc + 0.5), (0.2, -0.17, zc + 0.52), 0.014)
    for sy in (-0.06, 0.4):
        for sx in (-1, 1):
            tube(bm, (sx * (W / 2 - 0.02), sy, zc + 0.27), (sx * (W / 2 - 0.03), sy + 0.01, zc + 0.52), 0.01)
    add('jeep_bars', mesh('SM_Jeep_Bars', bm, [chrome]))
    # Windscreen frame + glass.
    bm = bmesh.new()
    box(bm, (W * 0.92, 0.018, 0.012), (0, -0.165, zc + 0.395), 0.004)
    for sx in (-1, 1):
        tube(bm, (sx * W * 0.45, -0.2, zc + 0.25), (sx * W * 0.45, -0.165, zc + 0.4), 0.008)
    add('jeep_frame', mesh('SM_Jeep_Frame', bm, [trim]))
    bm = bmesh.new()
    vs = [bm.verts.new(p) for p in ((-W * 0.44, -0.2, zc + 0.255), (W * 0.44, -0.2, zc + 0.255), (W * 0.44, -0.168, zc + 0.39), (-W * 0.44, -0.168, zc + 0.39))]
    bm.faces.new(vs)
    add('jeep_glass', mesh('SM_Jeep_Glass', bm, [glass], False))
    # Pop-top canvas roof and roof rack with jerry cans.
    bm = bmesh.new()
    box(bm, (W + 0.02, 0.56, 0.028), (0, 0.17, zc + 0.535), 0.012)
    box(bm, (W * 0.84, 0.46, 0.05), (0, 0.17, zc + 0.57), 0.02)
    add('jeep_roof', mesh('SM_Jeep_Roof', bm, [canvas]))
    bm = bmesh.new()
    for k, sy in enumerate((0.33, 0.39)):
        box(bm, (0.1, 0.045, 0.07), (-0.12 + k * 0.03, sy, zc + 0.633), 0.008)
    add('jeep_cans', mesh('SM_Jeep_Cans', bm, [jerry]))
    # Seats.
    bm = bmesh.new()
    for sx in (-0.1, 0.1):
        box(bm, (0.14, 0.13, 0.04), (sx, -0.06, zc + 0.25), 0.012)
        box(bm, (0.14, 0.035, 0.12), (sx, 0.0, zc + 0.31), 0.012)
    box(bm, (W * 0.78, 0.13, 0.04), (0, 0.24, zc + 0.27), 0.012)
    box(bm, (W * 0.78, 0.035, 0.12), (0, 0.31, zc + 0.33), 0.012)
    add('jeep_seats', mesh('SM_Jeep_Seats', bm, [seat]))
    # Headlamps.
    bm = bmesh.new()
    for sx in (-0.14, 0.14):
        vs = bmesh.ops.create_cone(bm, cap_ends=True, segments=16, radius1=0.026, radius2=0.026, depth=0.012)['verts']
        bmesh.ops.transform(bm, matrix=Matrix.Translation((sx, -L * 0.475 - 0.006, zc + 0.165)) @ Matrix.Rotation(math.radians(90), 4, 'X'), verts=vs)
    add('jeep_headlamps', mesh('SM_Jeep_Headlamps', bm, [lamp]))
    # Wheels (separate so the app can spin them) and the spare on the tailgate.
    tyre, hub = tyre_mesh('SM_Jeep_Tyre', R, 0.07, (rubber, rim))
    for name, x, y in (('wheel_FL', -W / 2 + 0.01, -0.28), ('wheel_FR', W / 2 - 0.01, -0.28), ('wheel_RL', -W / 2 + 0.01, 0.28), ('wheel_RR', W / 2 - 0.01, 0.28)):
        w = add(name, tyre)
        w.location = (x, y, R)
        h = bpy.data.objects.new(name + '_hub', hub)
        col.objects.link(h)
        h.parent = w
    sp = add('jeep_spare', tyre)
    sp.location = (0, L * 0.52 + 0.02, zc + 0.2)
    sp.rotation_euler = (0, 0, math.radians(90))
    h = bpy.data.objects.new('jeep_spare_hub', hub)
    col.objects.link(h)
    h.parent = sp
    return root, col


def place_jeeps(line, zline):
    """Show two jeeps in the diorama render: one on the road near the zebra stop, one parked at camp."""
    vcol = bpy.data.collections['COL_Vehicles']
    for ob in list(vcol.all_objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    lib = bpy.data.collections['LIB_Jeep']
    spots = []
    n = len(line)
    for frac in (0.31, 0.04):
        i = int(n * frac)
        p, q = line[i], line[min(n - 1, i + 3)]
        d = (q - p).normalized()
        yaw = math.atan2(d.x, -d.y)
        spots.append((p.x, p.y, zline[i] - 0.02, yaw))
    for k, (x, y, z, yaw) in enumerate(spots):
        inst = bpy.data.objects.new(f'SM_Jeep_Instance_{k}', None)
        inst.instance_type = 'COLLECTION'
        inst.instance_collection = lib
        inst.location = (x, y, z)
        inst.rotation_euler = (0, 0, yaw)
        vcol.objects.link(inst)
    return spots
