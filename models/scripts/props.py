"""Landmarks and props: Kilimanjaro, granite kopje, termite mounds, thorn scrub, rocks, safari camp, signs, snares."""
import bpy
import bmesh
import math
import random
from mathutils import Vector, Matrix, noise

BASE = r'D:\study\projects\maasai-mara\models\scripts'
M = {}
exec(open(BASE + r'\materials.py', encoding='utf-8').read(), M)
R = {}
exec(open(BASE + r'\roads.py', encoding='utf-8').read(), R)
V = {}
exec(open(BASE + r'\vegetation.py', encoding='utf-8').read(), V)
hex_rgb, fresh, ramp, noise_tex = M['hex_rgb'], M['fresh'], M['ramp'], M['noise_tex']


# ---------- materials -------------------------------------------------------------
def mat_simple(name, color, rough=0.85, metal=0.0, emit=None, strength=0.0):
    m, nt, bsdf = fresh(name)
    bsdf.inputs['Base Color'].default_value = hex_rgb(color)
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metal
    if emit:
        bsdf.inputs['Emission Color'].default_value = hex_rgb(emit)
        bsdf.inputs['Emission Strength'].default_value = strength
    return m


def mat_noisy(name, stops, scale=6.0, rough=0.85, bump=0.4, stretch=(1, 1, 1)):
    m, nt, bsdf = fresh(name)
    tc = nt.nodes.new('ShaderNodeTexCoord')
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = stretch
    nt.links.new(tc.outputs['Object'], mp.inputs['Vector'])
    n = noise_tex(nt, scale, 6, 0.6, (-600, 0), mp.outputs['Vector'])
    r = ramp(nt, stops, (-350, 0))
    nt.links.new(n.outputs['Fac'], r.inputs['Fac'])
    nt.links.new(r.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = rough
    b = nt.nodes.new('ShaderNodeBump')
    b.inputs['Strength'].default_value = bump
    n2 = noise_tex(nt, scale * 5, 4, 0.6, (-600, -300), mp.outputs['Vector'])
    nt.links.new(n2.outputs['Fac'], b.inputs['Height'])
    nt.links.new(b.outputs['Normal'], bsdf.inputs['Normal'])
    return m


def mat_mountain():
    m, nt, bsdf = fresh('MAT_Kilimanjaro')
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(tc.outputs['Object'], sep.inputs[0])
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    n = noise_tex(nt, 3.0, 6, 0.6, (-900, -200), tc.outputs['Object'])
    w = M['math_node'](nt, 'MULTIPLY_ADD', n.outputs['Fac'], None, (-700, -200), vb=0.35)
    w.inputs[2].default_value = -0.17
    z = M['math_node'](nt, 'ADD', sep.outputs['Z'], w.outputs[0], (-500, 0))
    nsep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(geo.outputs['Normal'], nsep.inputs[0])
    flat = M['math_node'](nt, 'MULTIPLY', nsep.outputs['Z'], None, (-500, -350), vb=0.25)
    zz = M['math_node'](nt, 'ADD', z.outputs[0], flat.outputs[0], (-300, 0))
    r = ramp(nt, [(0.0, '#6f7a3c'), (0.16, '#7f8546'), (0.24, '#8a7a5c'), (0.45, '#7c6d5d'), (0.6, '#6d6156'),
                  (0.66, '#9c948a'), (0.7, '#eeede9'), (1.0, '#fbfbf8')], (-100, 0))
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value = 0.0
    mr.inputs['From Max'].default_value = 2.85
    nt.links.new(zz.outputs[0], mr.inputs['Value'])
    nt.links.new(mr.outputs['Result'], r.inputs['Fac'])
    nt.links.new(r.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 0.88
    b = nt.nodes.new('ShaderNodeBump')
    b.inputs['Strength'].default_value = 0.45
    n2 = noise_tex(nt, 18.0, 5, 0.6, (-500, -600), tc.outputs['Object'])
    nt.links.new(n2.outputs['Fac'], b.inputs['Height'])
    nt.links.new(b.outputs['Normal'], bsdf.inputs['Normal'])
    return m


# ---------- helpers ---------------------------------------------------------------
def obj(name, me, col, parent=None, loc=(0, 0, 0), rot=(0, 0, 0), scale=1.0):
    ob = bpy.data.objects.new(name, me)
    bpy.data.collections[col].objects.link(ob)
    if parent is not None:
        ob.parent = parent
    ob.location = loc
    ob.rotation_euler = rot
    ob.scale = (scale, scale, scale) if isinstance(scale, (int, float)) else scale
    return ob


def bm_to_mesh(bm, name, mats, smooth=True):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    for p in me.polygons:
        p.use_smooth = smooth
    return me


def metaball_mesh(name, elements, res=0.03):
    mb = bpy.data.metaballs.new(name + '_mb')
    mb.resolution = mb.render_resolution = res
    for kind, co, radius, size, rot in elements:
        e = mb.elements.new(type=kind)
        e.co = co
        e.radius = radius
        if size:
            e.size_x, e.size_y, e.size_z = size
        if rot is not None:
            e.rotation = rot
    tmp = bpy.data.objects.new(name + '_tmp', mb)
    bpy.context.scene.collection.objects.link(tmp)
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
    bpy.data.objects.remove(tmp, do_unlink=True)
    bpy.data.metaballs.remove(mb)
    me.name = name
    return me


def rock_mesh(name, rng, size=(0.3, 0.25, 0.2), rough=0.18, subdiv=4):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=1.0)
    seed = rng.uniform(0, 100)
    for v in bm.verts:
        d = v.co.normalized()
        n1 = noise.noise(d * 1.4 + Vector((seed, 0, 0)))
        n2 = noise.noise(d * 4.0 + Vector((0, seed, 0)))
        v.co = Vector((d.x * size[0], d.y * size[1], d.z * size[2])) * (1 + rough * n1 + rough * 0.35 * n2)
        if v.co.z < -size[2] * 0.55:
            v.co.z = -size[2] * 0.55 + (v.co.z + size[2] * 0.55) * 0.25
    return bm


def ground():
    return R['ground_bvh']()


def gz(trees, x, y, default=0.0):
    z = R['height_at'](trees, x, y)
    return default if z is None else z


KOPJE_SCANS = ['namaqualand_boulder_04', 'namaqualand_boulder_06', 'namaqualand_boulder_03', 'boulder_01']
ROCK_SCANS = ['namaqualand_boulder_06', 'rock_07', 'namaqualand_boulder_03', 'boulder_01', 'namaqualand_boulder_04']


def scans():
    """rock_scans.py namespace when the scanned boulder library is in the file, else None (procedural rocks)."""
    lib = bpy.data.collections.get('LIB_RockScans')
    if lib is None or not all(bpy.data.meshes.get(f'SCAN_{s}') for s in set(KOPJE_SCANS + ROCK_SCANS)):
        return None
    ns = {}
    exec(open(BASE + r'\rock_scans.py', encoding='utf-8').read(), ns)
    return ns


def clear_col(name):
    for ob in list(bpy.data.collections[name].all_objects):
        bpy.data.objects.remove(ob, do_unlink=True)


# ---------- landmarks -------------------------------------------------------------
def kilimanjaro(made, trees):
    cx, cy, Rb, Hm = -2.35, 5.3, 1.8, 2.7
    bm = bmesh.new()
    rings, segs = 44, 120
    grid = []
    center = bm.verts.new((0, 0, Hm - 0.07))
    for i in range(1, rings + 1):
        r = Rb * i / rings
        row = []
        for j in range(segs):
            a = math.tau * j / segs
            t = r / Rb
            h = Hm * (1 - t) ** 1.5 * (1 + 1.2 * t)
            if t < 0.17:
                h = Hm * 0.93 - 0.08 * (1 - t / 0.17) ** 2 + 0.03 * (t / 0.17) ** 6
            gully = noise.noise(Vector((math.cos(a) * 2.2, math.sin(a) * 2.2, t * 3.0)))
            ridge = 1 - abs(noise.noise(Vector((a * 1.9, t * 2.5, 7.0))))
            h *= 1 + 0.06 * gully * t + 0.05 * (ridge - 0.5) * t
            h += 0.02 * noise.noise(Vector((math.cos(a) * r * 6, math.sin(a) * r * 6, 3.0)))
            rr = r * (1 + 0.07 * noise.noise(Vector((math.cos(a) * 1.5, math.sin(a) * 1.5, 1.0))))
            x, y = math.cos(a) * rr, math.sin(a) * rr
            base = gz(trees, cx + x, cy + y, 0.05)
            z = base - 0.03 + max(0.0, h)
            row.append(bm.verts.new((x, y, z)))
        grid.append(row)
    for j in range(segs):
        bm.faces.new((center, grid[0][j], grid[0][(j + 1) % segs]))
    for i in range(rings - 1):
        for j in range(segs):
            k = (j + 1) % segs
            bm.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][k], grid[i][k]))
    me = bm_to_mesh(bm, 'SM_Kilimanjaro', [mat_mountain()])
    obj('SM_Kilimanjaro', me, 'COL_Props', made['leopard'][0], (cx, cy, 0))


def kopje(made, trees):
    granite = mat_noisy('MAT_Granite', [(0.3, '#93887a'), (0.5, '#ab9f8c'), (0.62, '#c1b6a2'), (0.75, '#8f8a66')], 3.0, 0.86, 0.5)
    rng = random.Random(21)
    cx, cy = 2.8, 4.9
    base = gz(trees, cx, cy, 0.1)
    layout = [  # dx, dy, rx, ry, rz, dz
        (-0.55, -0.35, 0.55, 0.45, 0.42, 0.0), (0.25, -0.5, 0.5, 0.45, 0.38, 0.0), (0.75, 0.15, 0.48, 0.42, 0.44, 0.0),
        (-0.15, 0.55, 0.62, 0.5, 0.5, 0.0), (-0.85, 0.35, 0.4, 0.36, 0.32, 0.0), (0.45, 0.75, 0.42, 0.4, 0.36, 0.0),
        (-0.1, -0.05, 0.5, 0.45, 0.45, 0.55), (0.45, 0.2, 0.38, 0.34, 0.34, 0.62), (-0.55, 0.15, 0.34, 0.3, 0.3, 0.5),
        (0.1, 0.25, 0.36, 0.3, 0.32, 1.02), (1.05, -0.35, 0.22, 0.2, 0.18, 0.0), (-1.1, -0.45, 0.2, 0.18, 0.15, 0.0),
    ]
    root = made['lion'][0]
    RS = scans()
    for k, (dx, dy, rx, ry, rz, dz) in enumerate(layout):
        loc = (cx + dx, cy + dy, base + rz * 0.5 + dz)
        rot = (rng.uniform(-0.25, 0.25), rng.uniform(-0.25, 0.25), rng.uniform(0, math.tau))
        if RS:
            sid = KOPJE_SCANS[k % len(KOPJE_SCANS)]
            mat = RS['variant_material'](sid, 'Granite', '#a89d8b', hue=0.3)
            RS['place'](f'SM_Kopje_Boulder_{k:02d}', sid, 'COL_Props', root, loc, (2.1 * rx, 2.1 * ry, 2.0 * rz), rot, mat)
            continue
        bm = rock_mesh(f'r{k}', rng, (rx, ry, rz), 0.1, 4)
        me = bm_to_mesh(bm, f'SM_Kopje_Boulder_{k:02d}', [granite])
        obj(f'SM_Kopje_Boulder_{k:02d}', me, 'COL_Props', root, loc, rot)


def termite_mounds(made, trees):
    clay = mat_noisy('MAT_Termite_Clay', [(0.3, '#7f3f22'), (0.5, '#9c5430'), (0.68, '#b8693d'), (0.8, '#8a4626')], 4.0, 0.9, 0.7, (2.5, 2.5, 0.6))
    rng = random.Random(33)
    spec = [('main', 3.4, -3.3, 1.4, 0.5), ('west', 1.0, -6.0, 0.95, 0.36), ('east', 4.25, -6.2, 1.15, 0.4)]
    root = made['cheetah'][0]
    tops = {}
    for name, x, y, h, r in spec:
        els = [('ELLIPSOID', (0, 0, 0.0), r, (1.0, 0.9, 0.55), None)]
        spires = [(0.0, 0.0, h, r * 0.42)] + [(rng.uniform(-r, r) * 0.55, rng.uniform(-r, r) * 0.55, h * rng.uniform(0.45, 0.75), r * 0.3) for _ in range(3)]
        for sx, sy, sh, sr in spires:
            steps = 16
            for s in range(steps):
                t = s / (steps - 1)
                els.append(('BALL', (sx * (1 - t * 0.3), sy * (1 - t * 0.3), sh * t), sr * (1 - t * 0.8) * 0.85 + 0.025, None, None))
        me = metaball_mesh(f'SM_Termite_Mound_{name}', els, 0.028)
        for v in me.vertices:
            n = noise.noise(Vector((v.co.x * 9, v.co.y * 9, v.co.z * 2.5)))
            v.co += v.normal * n * 0.035
        me.materials.append(clay)
        for p in me.polygons:
            p.use_smooth = True
        z = gz(trees, x, y, 0.1)
        obj(f'SM_Termite_Mound_{name}', me, 'COL_Props', root, (x, y, z - 0.04), (0, 0, rng.uniform(0, math.tau)))
        tops[name] = (x, y, z - 0.04 + r * 0.55 * 0.95)
    return tops


def thorn_bush(name, rng, mats):
    """Twiggy thorn scrub: skinned branches with a few small leaf tufts."""
    verts, edges, radii = [Vector((0, 0, 0))], [], [0.025]
    tips = []
    for b in range(rng.randint(6, 9)):
        a = rng.uniform(0, math.tau)
        lean = rng.uniform(0.35, 0.95)
        L = rng.uniform(0.22, 0.38)
        prev = 0
        for s in range(1, 4):
            t = s / 3
            p = Vector((math.cos(a) * math.sin(lean) * L * t, math.sin(a) * math.sin(lean) * L * t, math.cos(lean) * L * t + 0.02))
            p += Vector((rng.uniform(-0.02, 0.02), rng.uniform(-0.02, 0.02), rng.uniform(-0.01, 0.02)))
            verts.append(p)
            edges.append((prev, len(verts) - 1))
            radii.append(0.012 * (1 - t) + 0.004)
            prev = len(verts) - 1
        tips.append(verts[prev].copy())
    me = bpy.data.meshes.new(name + '_skel')
    me.from_pydata([tuple(v) for v in verts], edges, [])
    ob = bpy.data.objects.new(name + '_skel', me)
    bpy.context.scene.collection.objects.link(ob)
    ob.modifiers.new('Skin', 'SKIN')
    if not me.skin_vertices:
        bpy.context.view_layer.objects.active = ob
        bpy.ops.mesh.customdata_skin_add()
    for i, r in enumerate(radii):
        me.skin_vertices[0].data[i].radius = (r, r)
    me.skin_vertices[0].data[0].use_root = True
    sub = ob.modifiers.new('Sub', 'SUBSURF')
    sub.levels = sub.render_levels = 1
    dg = bpy.context.evaluated_depsgraph_get()
    twigs = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    bpy.data.objects.remove(ob, do_unlink=True)
    bpy.data.meshes.remove(me)
    twigs.name = name + '_Twigs'
    twigs.materials.append(mats[0])
    els = [('ELLIPSOID', tuple(t + Vector((rng.uniform(-0.03, 0.03), rng.uniform(-0.03, 0.03), 0.01 + 0.03 * k))), rng.uniform(0.07, 0.1), (1.25, 1.1, 0.42), None) for t in tips for k in range(2) if rng.random() < 0.8]
    leaves = metaball_mesh(name + '_Leaves', els, 0.02)
    V['lumpy'](leaves, 0.012, 30.0, rng.random() * 50)
    leaves.materials.append(mats[1])
    for p in leaves.polygons:
        p.use_smooth = True
    return twigs, leaves


def scrub(made, trees):
    bark = bpy.data.materials.get('MAT_Bark_Acacia') or mat_simple('MAT_Bark_Acacia', '#5f4c3c')
    leaves = V['leaf_material']('MAT_Leaves_Thorn', ('#6b6f37', '#7f8240', '#9a9450'), '#45472a')
    rng = random.Random(5)
    variants = [thorn_bush(f'SM_ThornBush_{k}', rng, (bark, leaves)) for k in range(4)]
    spots = {
        'rhino': [(-2.4, 1.1), (-1.9, -1.2), (-0.8, -1.6), (0.4, -1.4), (1.6, -0.9), (2.4, 0.2), (1.8, 1.0), (-0.4, 0.2),
                  (-2.6, -0.2), (0.9, 2.1), (-1.1, 2.0), (2.6, -1.6), (-0.3, -0.6), (1.2, -0.3)],
        'cheetah': [(0.6, -4.8), (2.0, -6.3), (4.6, -4.4), (1.6, -2.8)],
        'buffalo': [(-9.0, -3.4), (-5.6, -5.9), (-8.4, -2.8)],
        'leopard': [(-0.4, 3.0), (-4.1, 3.2), (0.0, 5.8)],
        'hippo': [(5.4, -2.8), (9.2, -5.6)],
    }
    count = 0
    for tile, pts in spots.items():
        for k, (x, y) in enumerate(pts):
            tw, lv = variants[(k + len(tile)) % len(variants)]
            z = gz(trees, x, y, 0.0)
            s = rng.uniform(0.85, 1.3)
            rot = (0, 0, rng.uniform(0, math.tau))
            o1 = obj(f'SM_Scrub_{tile}_{k:02d}', tw, 'COL_Vegetation', made[tile][0], (x, y, z - 0.01), rot, s)
            obj(f'SM_Scrub_{tile}_{k:02d}_Leaves', lv, 'COL_Vegetation', o1)
            count += 1
    return count


def rocks(made, trees):
    stone = mat_noisy('MAT_Rock_Sandstone', [(0.3, '#7d6e5e'), (0.52, '#9a8a76'), (0.7, '#b3a38c')], 5.0, 0.9, 0.55)
    rng = random.Random(12)
    spots = [('leopard', -1.45, 3.95, (0.42, 0.32, 0.2)), ('leopard', -0.95, 3.6, (0.2, 0.17, 0.12)), ('leopard', -3.9, 4.1, (0.26, 0.2, 0.16)),
             ('leopard', -0.3, 4.6, (0.3, 0.24, 0.22)), ('leopard', -4.2, 5.6, (0.32, 0.25, 0.2)), ('cheetah', 2.3, -2.7, (0.16, 0.13, 0.1)),
             ('rhino', -1.4, 0.6, (0.14, 0.12, 0.08)), ('buffalo', -6.2, -6.2, (0.18, 0.15, 0.1)), ('zebra', -0.8, -5.0, (0.15, 0.12, 0.09)),
             ('zebra', -3.0, -6.5, (0.2, 0.15, 0.11)), ('elephant', -7.6, 0.0, (0.15, 0.13, 0.09)), ('wildebeest', 9.0, 3.4, (0.18, 0.15, 0.1)),
             ('giraffe', -7.6, 6.2, (0.2, 0.16, 0.12)), ('camp', 8.9, -0.9, (0.16, 0.13, 0.1)), ('hippo', 8.6, -2.6, (0.2, 0.16, 0.12))]
    ledge = None
    RS = scans()
    for k, (tile, x, y, size) in enumerate(spots):
        z = gz(trees, x, y, 0.0)
        loc = (x, y, z + size[2] * 0.35)
        rot = (0, 0, rng.uniform(0, math.tau))
        if RS:
            # The first rock is the leopard's ledge: the flat scan. The rest cycle through the others.
            sid = 'namaqualand_boulder_05' if k == 0 else ROCK_SCANS[k % len(ROCK_SCANS)]
            mat = RS['variant_material'](sid, 'Sandstone', '#9e8d77', hue=0.4)
            RS['place'](f'SM_Rock_{tile}_{k:02d}', sid, 'COL_Props', made[tile][0], loc, tuple(2.0 * s for s in size), rot, mat)
        else:
            bm = rock_mesh(f'rk{k}', rng, size, 0.16 if k else 0.08, 3)
            me = bm_to_mesh(bm, f'SM_Rock_{tile}_{k:02d}', [stone])
            obj(f'SM_Rock_{tile}_{k:02d}', me, 'COL_Props', made[tile][0], loc, rot)
        if k == 0:
            ledge = (x, y, z + size[2] * 0.35 + size[2] * 0.9)
    return ledge


# ---------- camp ------------------------------------------------------------------
def tent(root, trees):
    canvas = mat_noisy('MAT_Canvas_Tent', [(0.35, '#cbbb93'), (0.55, '#d8c9a3'), (0.7, '#e2d5b2')], 9.0, 0.9, 0.15)
    roofm = mat_noisy('MAT_Canvas_Roof', [(0.35, '#a99a70'), (0.55, '#b9aa80'), (0.7, '#c6b88f')], 9.0, 0.9, 0.15)
    dark = mat_simple('MAT_Tent_Inside', '#3b3127', 0.95)
    wood = mat_noisy('MAT_Wood_Deck', [(0.3, '#7a5a3c'), (0.5, '#8f6b47'), (0.7, '#a37c55')], 4.0, 0.8, 0.3, (1, 8, 1))
    rope = mat_simple('MAT_Rope', '#e8dcc0', 0.9)
    x0, y0 = 5.35, 0.95
    z0 = max(gz(trees, x0 + dx, y0 + dy, 0.0) for dx in (-0.7, 0, 0.7) for dy in (-0.5, 0, 0.5))
    grp = bpy.data.objects.new('SM_Camp_Tent_Group', None)
    bpy.data.collections['COL_Props'].objects.link(grp)
    grp.parent = root
    grp.location = (x0, y0, z0)
    grp.rotation_euler = (0, 0, math.radians(-30))
    # Deck with plank seams.
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(1.55, 1.2, 0.06), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(0, -0.08, 0.05), verts=bm.verts)
    obj('SM_Camp_Deck', bm_to_mesh(bm, 'SM_Camp_Deck', [wood], False), 'COL_Props', grp)
    for sx in (-0.7, 0.7):
        for sy in (-0.6, 0.45):
            bm = bmesh.new()
            bmesh.ops.create_cone(bm, cap_ends=True, segments=8, radius1=0.03, radius2=0.03, depth=0.12)
            obj('SM_Camp_DeckLeg', bm_to_mesh(bm, 'SM_Camp_DeckLeg', [wood]), 'COL_Props', grp, (sx, sy, 0.0))
    # Tent body with a gable roof that overhangs and sags slightly.
    L, Wd, wall, ridge = 1.1, 0.8, 0.36, 0.62
    bm = bmesh.new()
    hl, hw = L / 2, Wd / 2
    z = 0.08
    pts = [(-hl, -hw), (hl, -hw), (hl, hw), (-hl, hw)]
    low = [bm.verts.new((x, y, z)) for x, y in pts]
    high = [bm.verts.new((x, y, z + wall)) for x, y in pts]
    for i in range(4):
        j = (i + 1) % 4
        bm.faces.new((low[i], low[j], high[j], high[i]))
    g1, g2 = bm.verts.new((-hl, 0, z + ridge)), bm.verts.new((hl, 0, z + ridge))
    bm.faces.new((high[3], high[0], g1))
    bm.faces.new((high[1], high[2], g2))
    body = bm_to_mesh(bm, 'SM_Camp_Tent_Body', [canvas], False)
    obj('SM_Camp_Tent_Body', body, 'COL_Props', grp)
    bm = bmesh.new()
    over = 0.09
    segs = 10
    for side in (-1, 1):
        rows = []
        for i in range(segs + 1):
            t = i / segs
            x = -hl - over + (L + 2 * over) * t
            sag = 0.02 * math.sin(math.pi * t)
            rows.append((bm.verts.new((x, 0, z + ridge + 0.01 - sag * 0.5)),
                         bm.verts.new((x, side * (hw + over), z + wall - 0.04 - sag))))
        for i in range(segs):
            a0, b0 = rows[i]
            a1, b1 = rows[i + 1]
            bm.faces.new((a0, a1, b1, b0) if side > 0 else (a0, b0, b1, a1))
    roof = bm_to_mesh(bm, 'SM_Camp_Tent_Roof', [roofm])
    obj('SM_Camp_Tent_Roof', roof, 'COL_Props', grp)
    # Porch fly in front (towards -Y) on two poles, and a dark doorway.
    bm = bmesh.new()
    a = bm.verts.new((-0.42, -hw, z + wall + 0.06))
    b = bm.verts.new((0.42, -hw, z + wall + 0.06))
    c = bm.verts.new((0.46, -hw - 0.42, z + wall - 0.06))
    d = bm.verts.new((-0.46, -hw - 0.42, z + wall - 0.06))
    bm.faces.new((a, b, c, d))
    obj('SM_Camp_Tent_Fly', bm_to_mesh(bm, 'SM_Camp_Tent_Fly', [roofm], False), 'COL_Props', grp)
    for px in (-0.44, 0.44):
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, segments=6, radius1=0.008, radius2=0.008, depth=wall + 0.02)
        obj('SM_Camp_Pole', bm_to_mesh(bm, 'SM_Camp_Pole', [wood]), 'COL_Props', grp, (px, -hw - 0.4, z + (wall + 0.02) / 2 - 0.04))
    bm = bmesh.new()
    door = [bm.verts.new(p) for p in ((-0.2, -hw - 0.002, z), (0.2, -hw - 0.002, z), (0.14, -hw - 0.002, z + wall + 0.05), (-0.14, -hw - 0.002, z + wall + 0.05))]
    bm.faces.new(door)
    obj('SM_Camp_Tent_Door', bm_to_mesh(bm, 'SM_Camp_Tent_Door', [dark], False), 'COL_Props', grp)
    for px in (-0.24, 0.24):
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, segments=10, radius1=0.035, radius2=0.03, depth=wall * 0.8)
        obj('SM_Camp_Tent_Flap', bm_to_mesh(bm, 'SM_Camp_Tent_Flap', [canvas]), 'COL_Props', grp, (px, -hw - 0.03, z + wall * 0.45))
    # Guy ropes from the roof corners to pegs.
    for cx_, cy_ in ((-hl - over, -hw - over), (hl + over, -hw - over), (-hl - over, hw + over), (hl + over, hw + over)):
        p0 = Vector((cx_, cy_, z + wall - 0.05))
        p1 = Vector((cx_ * 1.45, cy_ * 1.6, 0.06))
        d = p1 - p0
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=False, segments=5, radius1=0.004, radius2=0.004, depth=d.length)
        ob = obj('SM_Camp_GuyRope', bm_to_mesh(bm, 'SM_Camp_GuyRope', [rope]), 'COL_Props', grp, tuple((p0 + p1) / 2))
        ob.rotation_euler = d.to_track_quat('Z', 'Y').to_euler()
    # Two safari chairs and a table with a lantern on the deck.
    lantern = mat_simple('MAT_Lantern_Glow', '#ffd58a', 0.3, emit='#ffb24d', strength=6.0)
    seat = mat_simple('MAT_Chair_Canvas', '#7b5a3a', 0.9)
    for k, (px, py, rz) in enumerate(((-0.45, -0.62, 0.4), (0.05, -0.68, -0.25))):
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(0.16, 0.15, 0.02), verts=bm.verts)
        bmesh.ops.translate(bm, vec=(0, 0, 0.17), verts=bm.verts)
        back = bmesh.ops.create_cube(bm, size=1.0)['verts']
        bmesh.ops.scale(bm, vec=(0.16, 0.02, 0.13), verts=back)
        bmesh.ops.translate(bm, vec=(0, 0.075, 0.25), verts=back)
        for lx in (-0.07, 0.07):
            for ly in (-0.06, 0.06):
                leg = bmesh.ops.create_cone(bm, cap_ends=True, segments=5, radius1=0.006, radius2=0.006, depth=0.16)['verts']
                bmesh.ops.translate(bm, vec=(lx, ly, 0.16), verts=leg)
        obj(f'SM_Camp_Chair_{k}', bm_to_mesh(bm, f'SM_Camp_Chair_{k}', [seat], False), 'COL_Props', grp, (px, py, 0.0), (0, 0, rz))
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=16, radius1=0.1, radius2=0.1, depth=0.02)
    bmesh.ops.translate(bm, vec=(0, 0, 0.2), verts=bm.verts)
    leg = bmesh.ops.create_cone(bm, cap_ends=True, segments=6, radius1=0.012, radius2=0.012, depth=0.12)['verts']
    bmesh.ops.translate(bm, vec=(0, 0, 0.14), verts=leg)
    obj('SM_Camp_Table', bm_to_mesh(bm, 'SM_Camp_Table', [wood]), 'COL_Props', grp, (-0.2, -0.82, 0.0))
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=10, radius1=0.022, radius2=0.018, depth=0.05)
    obj('SM_Camp_Lantern', bm_to_mesh(bm, 'SM_Camp_Lantern', [lantern]), 'COL_Props', grp, (-0.2, -0.82, 0.24))
    return grp


def campfire(root, trees):
    stone = bpy.data.materials.get('MAT_Granite')
    logs = bpy.data.materials.get('MAT_Bark_Acacia')
    ember = mat_simple('MAT_Embers', '#3a1d10', 0.6, emit='#ff6a1a', strength=3.0)
    ash = mat_simple('MAT_Ash', '#4b4540', 0.95)
    x, y = 4.6, 0.2
    z = gz(trees, x, y, 0.0)
    grp = bpy.data.objects.new('fire_camp', None)
    bpy.data.collections['COL_Props'].objects.link(grp)
    grp.parent = root
    grp.location = (x, y, z)
    rng = random.Random(3)
    bm = bmesh.new()
    bmesh.ops.create_circle(bm, cap_ends=True, segments=16, radius=0.17)
    bmesh.ops.translate(bm, vec=(0, 0, 0.006), verts=bm.verts)
    obj('fire_camp_ash', bm_to_mesh(bm, 'SM_Fire_Ash', [ash], False), 'COL_Props', grp)
    for k in range(10):
        a = math.tau * k / 10
        rb = rock_mesh('s', rng, (0.05, 0.04, 0.035), 0.15, 2)
        obj(f'fire_camp_stone_{k}', bm_to_mesh(rb, 'SM_Fire_Stone', [stone]), 'COL_Props', grp, (math.cos(a) * 0.19, math.sin(a) * 0.19, 0.02), (0, 0, a))
    for k in range(4):
        a = math.tau * k / 4 + 0.3
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, segments=8, radius1=0.022, radius2=0.018, depth=0.26)
        ob = obj(f'fire_camp_log_{k}', bm_to_mesh(bm, 'SM_Fire_Log', [logs]), 'COL_Props', grp, (math.cos(a) * 0.04, math.sin(a) * 0.04, 0.05))
        ob.rotation_euler = (math.radians(70), 0, a)
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=2, radius=0.06)
    bmesh.ops.scale(bm, vec=(1.3, 1.3, 0.4), verts=bm.verts)
    obj('fire_camp_embers', bm_to_mesh(bm, 'SM_Fire_Embers', [ember]), 'COL_Props', grp, (0, 0, 0.02))
    return grp


def signs(made, trees):
    wood = bpy.data.materials.get('MAT_Wood_Deck')
    paint = mat_simple('MAT_Sign_Paint', '#e9dcbd', 0.8)
    count = 0
    for x, y, stop in R['ROUTE']:
        if not stop:
            continue
        sx, sy = x + 0.32, y + 0.28
        z = gz(trees, sx, sy, 0.0)
        bm = bmesh.new()
        post = bmesh.ops.create_cone(bm, cap_ends=True, segments=6, radius1=0.016, radius2=0.014, depth=0.32)['verts']
        bmesh.ops.translate(bm, vec=(0, 0, 0.16), verts=post)
        board = bmesh.ops.create_cube(bm, size=1.0)['verts']
        bmesh.ops.scale(bm, vec=(0.2, 0.025, 0.07), verts=board)
        bmesh.ops.translate(bm, vec=(0.05, 0, 0.27), verts=board)
        me = bm_to_mesh(bm, f'SM_Sign_{stop}', [wood], False)
        tile = R['tile_at']({t: made[t][2] for t in made}, sx, sy) or stop
        ob = obj(f'SM_Sign_{stop}', me, 'COL_Props', made[tile][0], (sx, sy, z), (0, 0, math.radians(30)))
        bm = bmesh.new()
        plate = bmesh.ops.create_cube(bm, size=1.0)['verts']
        bmesh.ops.scale(bm, vec=(0.16, 0.004, 0.035), verts=plate)
        bmesh.ops.translate(bm, vec=(0.05, -0.0145, 0.27), verts=plate)
        obj(f'SM_Sign_{stop}_Plate', bm_to_mesh(bm, f'SM_Sign_{stop}_Plate', [paint], False), 'COL_Props', ob)
        count += 1
    return count


def snares(made, trees):
    wire = mat_simple('MAT_Snare_Wire', '#6d6a63', 0.35, metal=0.9)
    stake = bpy.data.materials.get('MAT_Bark_Acacia')
    for name, tile, x, y in (('trap_rhino_01', 'rhino', -2.6, 0.9), ('trap_elephant_01', 'elephant', -4.0, -1.6), ('trap_rhino_02', 'rhino', 2.2, -1.2)):
        z = gz(trees, x, y, 0.0)
        grp = bpy.data.objects.new(name, None)
        bpy.data.collections['COL_Props'].objects.link(grp)
        grp.parent = made[tile][0]
        grp.location = (x, y, z)
        for sx in (-0.09, 0.09):
            bm = bmesh.new()
            v = bmesh.ops.create_cone(bm, cap_ends=True, segments=6, radius1=0.012, radius2=0.006, depth=0.14)['verts']
            bmesh.ops.translate(bm, vec=(sx, 0, 0.06), verts=v)
            obj(f'{name}_stake', bm_to_mesh(bm, 'SM_Snare_Stake', [stake]), 'COL_Props', grp)
        bm = bmesh.new()
        segs = 24
        ring = []
        for k in range(segs):
            a = math.tau * k / segs
            ring.append(Vector((0.09 * math.cos(a), 0.0, 0.08 + 0.065 * math.sin(a))))
        for k in range(segs):
            p0, p1 = ring[k], ring[(k + 1) % segs]
            d = p1 - p0
            v = bmesh.ops.create_cone(bm, cap_ends=False, segments=4, radius1=0.003, radius2=0.003, depth=d.length)['verts']
            rot = d.to_track_quat('Z', 'Y').to_matrix().to_4x4()
            bmesh.ops.transform(bm, matrix=Matrix.Translation((p0 + p1) / 2) @ rot, verts=v)
        obj(f'{name}_wire', bm_to_mesh(bm, 'SM_Snare_Wire', [wire]), 'COL_Props', grp)
        grp.hide_render = True
        for ch in grp.children:
            ch.hide_render = True


def build_props(made):
    clear_col('COL_Props')
    trees = ground()
    kilimanjaro(made, trees)
    kopje(made, trees)
    tops = termite_mounds(made, trees)
    trees = ground()
    n_scrub = scrub(made, trees)
    ledge = rocks(made, trees)
    camp_root = made['camp'][0]
    tent(camp_root, trees)
    campfire(camp_root, trees)
    n_signs = signs(made, trees)
    snares(made, trees)
    # Perches for the app: leopard on its rock ledge / tree, cheetah on the mound shoulder.
    markers = bpy.data.collections['COL_Markers']
    for name, (x, y, z), yaw, tile in (('perch_cheetah', tops['main'], -30, 'cheetah'), ('perch_leopard', (-0.75, 4.2, 1.2), -40, 'leopard')):
        e = bpy.data.objects.get(name) or bpy.data.objects.new(name, None)
        if e.name not in markers.objects:
            markers.objects.link(e)
        e.empty_display_type = 'SINGLE_ARROW'
        e.location = (x, y, z)
        e.rotation_euler = (0, 0, math.radians(yaw))
        e.parent = made[tile][0]
    poi = bpy.data.objects.get('poi_leopard')
    if poi and ledge:
        poi.location = (ledge[0] + 0.05, ledge[1], ledge[2] - 0.02)
    return {'scrub': n_scrub, 'signs': n_signs}
