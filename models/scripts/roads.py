"""Single winding sand road through every habitat, its centre line, stops and animal markers."""
import bpy
import bmesh
import math
from mathutils import Vector, noise
from mathutils.bvhtree import BVHTree

B = {}
exec(open(r'D:\study\projects\maasai-mara\models\scripts\board.py', encoding='utf-8').read(), B)
M = {}
exec(open(r'D:\study\projects\maasai-mara\models\scripts\materials.py', encoding='utf-8').read(), M)

# Control points (x, y, stop). Road order: camp → hippo → cheetah → zebra → buffalo → elephant
# → giraffe → leopard → rhino → lion → wildebeest.
ROUTE = [
    (4.4, -0.7, 'camp'), (5.0, -1.9, None), (5.9, -3.4, 'hippo'), (5.4, -4.9, None), (3.8, -5.4, None),
    (2.1, -4.6, 'cheetah'), (0.4, -3.6, None), (-1.3, -3.6, 'zebra'), (-3.3, -3.3, None), (-5.5, -3.2, 'buffalo'),
    (-5.5, -2.0, None), (-4.9, -0.8, 'elephant'), (-5.1, 1.2, None), (-6.1, 2.9, 'giraffe'), (-4.6, 3.4, None),
    (-2.9, 3.0, 'leopard'), (-1.7, 2.4, None), (-0.6, 1.4, 'rhino'), (0.6, 2.0, None), (1.7, 3.2, 'lion'),
    (3.4, 3.4, None), (4.9, 3.9, None), (6.1, 3.7, 'wildebeest'),
]
WIDTH = 0.44

# Animal spots: (x, y, yaw_degrees) where yaw 0 faces -Y (towards the front of the board).
POI = {
    'hippo': (7.55, -4.0, -60), 'cheetah': (2.75, -3.75, -35), 'zebra': (-3.8, -4.6, -20), 'buffalo': (-7.05, -4.15, -25),
    'elephant': (-6.0, 1.35, -40), 'giraffe': (-7.3, 4.4, -30), 'leopard': (-1.35, 3.95, -50), 'lion': (2.25, 4.0, -20),
    'rhino': (0.85, 0.55, -45), 'wildebeest': (7.25, 4.35, 60), 'camp': (5.0, 0.2, -30),
}
HERD = {
    'zebra': [(-4.3, -5.3, -10, 1.0), (-3.6, -5.85, 15, 0.95)],
    'buffalo': [(-7.7, -4.7, -40, 1.0), (-6.55, -4.85, 5, 0.95)],
    'elephant': [(-5.55, 0.95, -35, 0.55), (-7.9, 1.65, -10, 1.0)],
    'giraffe': [(-8.4, 3.55, -55, 0.95)],
    'lion': [(3.35, 4.05, -5, 0.85)],
    'wildebeest': [(7.0, 5.0, 70, 1.0), (7.75, 5.1, 55, 0.95), (6.75, 4.0, 80, 0.95), (7.95, 4.55, 65, 1.0)],
}
PERCH = {'cheetah': (3.4, -3.3, -30), 'leopard': (-0.75, 4.2, -40)}


def catmull(p0, p1, p2, p3, t):
    return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3)


def centre_line(step=0.05):
    P = [Vector((x, y)) for x, y, _ in ROUTE]
    pts = []
    for i in range(len(P) - 1):
        p0, p1, p2, p3 = P[max(0, i - 1)], P[i], P[i + 1], P[min(len(P) - 1, i + 2)]
        n = max(6, int((p2 - p1).length / step))
        for k in range(n):
            pts.append(catmull(p0, p1, p2, p3, k / n))
    pts.append(P[-1])
    return pts


def ground_bvh():
    trees = []
    dg = bpy.context.evaluated_depsgraph_get()
    for ob in bpy.data.collections['COL_Board'].all_objects:
        if ob.type == 'MESH':
            trees.append((ob, BVHTree.FromObject(ob, dg)))
    return trees


def height_at(trees, x, y):
    best = None
    for ob, t in trees:
        hit = t.ray_cast(Vector((x, y, 5.0)), Vector((0, 0, -1)))
        if hit[0] is not None and (best is None or hit[0].z > best):
            best = hit[0].z
    return best


def road_material():
    m, nt, bsdf = M['fresh']('MAT_Road_Sand')
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    uv = nt.nodes.new('ShaderNodeUVMap')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(uv.outputs['UV'], sep.inputs[0])
    # Ruts: darker bands where u is near 0.28 and 0.72 across the road.
    rut = M['ramp'](nt, [(0.0, '#d8b67f'), (0.2, '#e8c995'), (0.27, '#c9a06c'), (0.32, '#e9cb98'), (0.68, '#e9cb98'),
                         (0.73, '#c9a06c'), (0.8, '#e8c995'), (1.0, '#d8b67f')], (-400, 0))
    nt.links.new(sep.outputs['X'], rut.inputs['Fac'])
    n = M['noise_tex'](nt, 14.0, 4, 0.6, (-400, -300), geo.outputs['Position'])
    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.blend_type = 'MULTIPLY'
    mix.inputs['Factor'].default_value = 0.35
    nt.links.new(rut.outputs['Color'], mix.inputs['A'])
    nt.links.new(n.outputs['Color'], mix.inputs['B'])
    bsdf.inputs['Roughness'].default_value = 0.92
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = 0.25
    nt.links.new(n.outputs['Fac'], bump.inputs['Height'])
    # Packed-dirt grain and cracks from the dry_mud_field_001 scan, kept to the sand palette.
    scan = M['pbr_layer'](nt, 'dry_mud_field_001', 2.2)
    if scan:
        nt.links.new(M['detail_mix'](nt, mix.outputs['Result'], scan[0], hue=0.25, contrast=(0.62, 1.2)), bsdf.inputs['Base Color'])
        nt.links.new(scan[1], bump.inputs['Normal'])
    else:
        nt.links.new(mix.outputs['Result'], bsdf.inputs['Base Color'])
    nt.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    # Broken edges: the outer ~10% of the width fades out in a noisy line, so the track blends into the soil.
    inv = M['math_node'](nt, 'SUBTRACT', None, sep.outputs['X'], (-400, -600), va=1.0)
    edge = M['math_node'](nt, 'MINIMUM', sep.outputs['X'], inv.outputs[0], (-250, -600))
    n2 = M['noise_tex'](nt, 9.0, 3, 0.6, (-400, -800), geo.outputs['Position'])
    jit = M['math_node'](nt, 'MULTIPLY_ADD', n2.outputs['Fac'], None, (-100, -800), vb=0.14)
    nt.links.new(edge.outputs[0], jit.inputs[2])
    alpha = nt.nodes.new('ShaderNodeMapRange')
    alpha.location = (100, -700)
    alpha.interpolation_type = 'SMOOTHSTEP'
    alpha.inputs['From Min'].default_value = 0.09
    alpha.inputs['From Max'].default_value = 0.17
    nt.links.new(jit.outputs[0], alpha.inputs['Value'])
    out = next(nd for nd in nt.nodes if nd.type == 'OUTPUT_MATERIAL')
    clear = nt.nodes.new('ShaderNodeBsdfTransparent')
    mix_s = nt.nodes.new('ShaderNodeMixShader')
    mix_s.name = 'EdgeFade'          # export_web bakes without it (glTF gets an opaque road)
    mix_s.location = (750, -200)
    nt.links.new(alpha.outputs['Result'], mix_s.inputs['Fac'])
    nt.links.new(clear.outputs['BSDF'], mix_s.inputs[1])
    nt.links.new(bsdf.outputs['BSDF'], mix_s.inputs[2])
    nt.links.new(mix_s.outputs['Shader'], out.inputs['Surface'])
    return m


def tile_at(outlines, x, y):
    for t, poly in outlines.items():
        if B['point_in'](poly, x, y):
            return t
    return None


def build_road(made):
    for name in ('COL_Road', 'COL_Markers'):
        for ob in list(bpy.data.collections[name].all_objects):
            bpy.data.objects.remove(ob, do_unlink=True)
    outlines = {t: made[t][2] for t in made}
    roots = {t: made[t][0] for t in made}
    trees = ground_bvh()
    line = centre_line()
    mat = road_material()
    n = len(line)
    # Cross section: soft edges sit slightly lower so the road blends into the soil.
    across = [(-0.5, -0.009), (-0.36, -0.005), (-0.2, -0.003), (0.0, -0.002), (0.2, -0.003), (0.36, -0.005), (0.5, -0.009)]
    rows, zline = [], []
    last = 0.0
    for i, p in enumerate(line):
        t = (line[min(n - 1, i + 1)] - line[max(0, i - 1)]).normalized()
        side = Vector((-t.y, t.x))
        wob = 1 + 0.08 * noise.noise(Vector((p.x * 0.8, p.y * 0.8, 4.0)))
        row = []
        for u, dz in across:
            q = p + side * (u * WIDTH * wob)
            z = height_at(trees, q.x, q.y)
            row.append((q, (last if z is None else z) + 0.012 + dz))
        zc = height_at(trees, p.x, p.y)
        last = zc if zc is not None else last
        rows.append(row)
        zline.append(last + 0.02)
    per_tile = {}
    for i in range(n - 1):
        mid = (line[i] + line[i + 1]) / 2
        t = tile_at(outlines, mid.x, mid.y) or 'rhino'
        per_tile.setdefault(t, []).append(i)
    for t, idx in per_tile.items():
        bm = bmesh.new()
        uvl = bm.loops.layers.uv.new('UVMap')
        cache = {}

        def vert(i, k):
            key = (i, k)
            if key not in cache:
                q, z = rows[i][k]
                cache[key] = bm.verts.new((q.x, q.y, z))
            return cache[key]
        for i in idx:
            for k in range(len(across) - 1):
                f = bm.faces.new((vert(i, k), vert(i, k + 1), vert(i + 1, k + 1), vert(i + 1, k)))
                us = [(across[k][0] + 0.5), (across[k + 1][0] + 0.5)]
                for loop, (uu, vv) in zip(f.loops, ((us[0], i * 0.05), (us[1], i * 0.05), (us[1], (i + 1) * 0.05), (us[0], (i + 1) * 0.05))):
                    loop[uvl].uv = (uu, vv)
                f.smooth = True
        me = bpy.data.meshes.new(f'road_{t}')
        bm.to_mesh(me)
        bm.free()
        me.materials.append(mat)
        ob = bpy.data.objects.new(f'road_{t}', me)
        bpy.data.collections['COL_Road'].objects.link(ob)
        ob.parent = roots[t]
    # Centre line as loose edges for the web app.
    bm = bmesh.new()
    vs = [bm.verts.new((p.x, p.y, z)) for p, z in zip(line[::3], zline[::3])]
    for a, b in zip(vs[:-1], vs[1:]):
        bm.edges.new((a, b))
    me = bpy.data.meshes.new('route_line')
    bm.to_mesh(me)
    bm.free()
    rl = bpy.data.objects.new('route_line', me)
    bpy.data.collections['COL_Road'].objects.link(rl)
    rl.hide_render = True
    # Stops and animal markers.
    markers = bpy.data.collections['COL_Markers']

    def empty(name, x, y, yaw=0.0, scale=1.0, size=0.25, z=None):
        e = bpy.data.objects.new(name, None)
        e.empty_display_type = 'SINGLE_ARROW' if name.startswith(('poi', 'herd', 'perch')) else 'CIRCLE'
        e.empty_display_size = size
        zz = height_at(trees, x, y) if z is None else z
        e.location = (x, y, (zz or 0.0) + 0.005)
        # Blender -Y is the animal's forward; yaw rotates it about Z.
        e.rotation_euler = (0, 0, math.radians(yaw))
        e.scale = (scale, scale, scale)
        markers.objects.link(e)
        t = tile_at(outlines, x, y)
        if t:
            e.parent = roots[t]
        return e
    for x, y, stop in ROUTE:
        if stop:
            empty(f'stop_{stop}', x, y)
    for t, (x, y, yaw) in POI.items():
        empty(f'poi_{t}', x, y, yaw)
    for t, lst in HERD.items():
        for k, (x, y, yaw, s) in enumerate(lst, 1):
            empty(f'herd_{t}_{k:02d}', x, y, yaw, s)
    return line, zline
