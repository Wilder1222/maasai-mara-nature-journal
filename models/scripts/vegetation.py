"""Grass, flowers, reeds and bushes (Geometry Nodes scatter) plus umbrella-thorn acacias."""
import bpy
import bmesh
import math
import random
from mathutils import Vector, noise
from mathutils.kdtree import KDTree

BASE = r'D:\study\projects\maasai-mara\models\scripts'
B = {}
exec(open(BASE + r'\board.py', encoding='utf-8').read(), B)
M = {}
exec(open(BASE + r'\materials.py', encoding='utf-8').read(), M)
R = {}
exec(open(BASE + r'\roads.py', encoding='utf-8').read(), R)
hex_rgb = M['hex_rgb']
smoothstep = B['smoothstep']

PALETTE = {
    'golden': ('#6f5f26', '#c19a45', '#e6cb7a'),
    'tall': ('#6a5622', '#b98f3d', '#e3c470'),
    'pale': ('#857344', '#cdb57a', '#ecdeb0'),
    'green': ('#3a4d20', '#6e8a3a', '#a9b85e'),
    'dry': ('#634f29', '#a3864a', '#cfb47d'),
    'reed': ('#334a1f', '#5d7a32', '#97a752'),
}
BIOME = {
    'zebra': ('golden', 52), 'giraffe': ('tall', 44), 'lion': ('golden', 30), 'wildebeest': ('pale', 46),
    'elephant': ('green', 40), 'camp': ('green', 30), 'hippo': ('green', 44), 'rhino': ('dry', 12),
    'cheetah': ('dry', 16), 'buffalo': ('dry', 18), 'leopard': ('dry', 20),
}
# Keep-out discs (x, y, r) for features added by props.py: kopje, mounds, volcano, tent deck.
KEEP_OUT = [(2.8, 4.9, 1.45), (3.4, -3.3, 0.55), (1.0, -6.0, 0.4), (4.25, -6.2, 0.45), (-2.35, 5.35, 1.7),
            (5.35, 0.95, 0.95), (4.6, 0.2, 0.35)]
TREES = {
    'elephant': [(-8.45, 1.45, 1.0), (-7.75, -0.95, 0.85), (-5.85, 2.05, 0.8), (-4.1, 1.35, 0.7)],
    'giraffe': [(-8.6, 5.35, 1.15), (-6.15, 5.7, 1.05), (-8.95, 2.95, 0.95)],
    'leopard': [(-0.75, 4.2, 1.15), (-4.3, 4.6, 0.7)],
    'camp': [(6.7, 1.75, 0.95), (3.95, 1.45, 0.8)],
    'rhino': [(-2.1, -0.4, 0.75), (2.3, 1.7, 0.65)],
    'lion': [(1.05, 5.65, 0.9)],
    'wildebeest': [(5.75, 5.6, 1.0)],
    'hippo': [(5.55, -5.9, 0.9)],
    'cheetah': [(0.85, -2.95, 0.7)],
    'zebra': [(-0.55, -6.0, 0.75)],
    'buffalo': [(-8.85, -6.0, 0.8)],
}


def library():
    lib = bpy.data.collections.get('COL_Library')
    if lib is None:
        lib = bpy.data.collections.new('COL_Library')
        bpy.context.scene.collection.children.link(lib)
    lib.hide_render = True
    lib.hide_viewport = True
    return lib


def sub_collection(name):
    lib = library()
    c = bpy.data.collections.get(name)
    if c is None:
        c = bpy.data.collections.new(name)
        lib.children.link(c)
    for ob in list(c.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    return c


def vc_material(name, rough=0.8, two_sided=True, sss=0.0):
    m, nt, bsdf = M['fresh'](name)
    ca = nt.nodes.new('ShaderNodeVertexColor')
    ca.layer_name = 'Col'
    nt.links.new(ca.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = rough
    if sss:
        bsdf.inputs['Subsurface Weight'].default_value = sss
    m.use_backface_culling = not two_sided
    return m


def blades_mesh(name, palette, rng, blades=9, height=(0.1, 0.18), spread=0.05, width=0.011, curl=0.25):
    bm = bmesh.new()
    col = bm.loops.layers.float_color.new('Col')
    root, mid, tip = (Vector(hex_rgb(c)[:3]) for c in palette)
    for _ in range(blades):
        ang = rng.uniform(0, math.tau)
        lean = rng.uniform(0.12, 0.55)
        h = rng.uniform(*height)
        jit = rng.uniform(0.85, 1.15)
        dx, dy = math.cos(ang), math.sin(ang)
        base = Vector((dx * rng.uniform(0, spread), dy * rng.uniform(0, spread), 0))
        side = Vector((-dy, dx, 0))
        rows = []
        for s in range(4):
            t = s / 3
            off = h * (math.sin(lean) * t + curl * t * t)
            p = base + Vector((dx * off, dy * off, h * t * (1 - 0.18 * t * t)))
            w = width * (1 - t * 0.92)
            rows.append((bm.verts.new(p - side * w), bm.verts.new(p + side * w), t))
        for k in range(3):
            (a0, b0, t0), (a1, b1, t1) = rows[k], rows[k + 1]
            f = bm.faces.new((a0, b0, b1, a1))
            for loop in f.loops:
                t = t0 if loop.vert in (a0, b0) else t1
                c = root.lerp(mid, min(1, t * 1.6)) if t < 0.6 else mid.lerp(tip, (t - 0.6) / 0.4)
                loop[col] = (*(c * jit), 1.0)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def flower_mesh(name, petal, center, rng):
    bm = bmesh.new()
    col = bm.loops.layers.float_color.new('Col')
    stem = Vector(hex_rgb('#6f7f34')[:3])
    h = rng.uniform(0.08, 0.13)
    a, b = bm.verts.new((-0.003, 0, 0)), bm.verts.new((0.003, 0, 0))
    c, d = bm.verts.new((0.002, 0, h)), bm.verts.new((-0.002, 0, h))
    f = bm.faces.new((a, b, c, d))
    for loop in f.loops:
        loop[col] = (*stem, 1)
    cv = bm.verts.new((0, 0, h + 0.004))
    ring = [bm.verts.new((0.02 * math.cos(k * math.tau / 10) * (1 if k % 2 == 0 else 0.55),
                          0.02 * math.sin(k * math.tau / 10) * (1 if k % 2 == 0 else 0.55), h)) for k in range(10)]
    pc, cc = Vector(hex_rgb(petal)[:3]), Vector(hex_rgb(center)[:3])
    for k in range(10):
        f = bm.faces.new((cv, ring[k], ring[(k + 1) % 10]))
        for loop in f.loops:
            loop[col] = (*(cc if loop.vert is cv else pc), 1)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def bush_mesh(name, rng, size=0.22, lumps=5):
    mb = bpy.data.metaballs.new(name + '_mb')
    mb.resolution = 0.03
    mb.render_resolution = 0.03
    for _ in range(lumps):
        e = mb.elements.new(type='ELLIPSOID')
        a, r = rng.uniform(0, math.tau), rng.uniform(0, size * 0.7)
        e.co = (math.cos(a) * r, math.sin(a) * r, size * rng.uniform(0.55, 0.9))
        e.radius = size * rng.uniform(0.55, 0.8)
        e.size_x = e.size_y = 1.0
        e.size_z = rng.uniform(0.65, 0.85)
    tmp = bpy.data.objects.new(name + '_tmp', mb)
    bpy.context.scene.collection.objects.link(tmp)
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
    bpy.data.objects.remove(tmp, do_unlink=True)
    bpy.data.metaballs.remove(mb)
    me.name = name
    lumpy(me, 0.035, 9.0, rng.random() * 100)
    for p in me.polygons:
        p.use_smooth = True
    return me


def lumpy(me, amount, scale, seed):
    for v in me.vertices:
        n = noise.noise(Vector((v.co.x * scale + seed, v.co.y * scale, v.co.z * scale)))
        v.co += v.normal * n * amount


def leaf_material(name, colors, under):
    m, nt, bsdf = M['fresh'](name)
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    n = M['noise_tex'](nt, 7.0, 5, 0.6, (-900, 200), geo.outputs['Position'])
    r = M['ramp'](nt, [(0.35, colors[0]), (0.5, colors[1]), (0.68, colors[2])], (-650, 200))
    nt.links.new(n.outputs['Fac'], r.inputs['Fac'])
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(geo.outputs['Normal'], sep.inputs[0])
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value = -0.4
    mr.inputs['From Max'].default_value = 0.5
    nt.links.new(sep.outputs['Z'], mr.inputs['Value'])
    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.inputs['A'].default_value = hex_rgb(under)
    nt.links.new(mr.outputs['Result'], mix.inputs['Factor'])
    nt.links.new(r.outputs['Color'], mix.inputs['B'])
    nt.links.new(mix.outputs['Result'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 0.78
    bsdf.inputs['Subsurface Weight'].default_value = 0.08
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = 0.55
    n2 = M['noise_tex'](nt, 55.0, 3, 0.7, (-650, -300), geo.outputs['Position'])
    nt.links.new(n2.outputs['Fac'], bump.inputs['Height'])
    nt.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    return m


def bark_material():
    m, nt, bsdf = M['fresh']('MAT_Bark_Acacia')
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = (14, 14, 2.5)
    nt.links.new(geo.outputs['Position'], mp.inputs['Vector'])
    n = nt.nodes.new('ShaderNodeTexNoise')
    n.inputs['Scale'].default_value = 3.0
    n.inputs['Detail'].default_value = 8
    nt.links.new(mp.outputs['Vector'], n.inputs['Vector'])
    r = M['ramp'](nt, [(0.35, '#4a3f35'), (0.55, '#6b5b4b'), (0.75, '#8f7d68')], (-300, 0))
    nt.links.new(n.outputs['Fac'], r.inputs['Fac'])
    bsdf.inputs['Roughness'].default_value = 0.9
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = 0.6
    nt.links.new(n.outputs['Fac'], bump.inputs['Height'])
    scan = M['pbr_layer'](nt, 'bark_brown_02', 7.0)
    if scan:
        nt.links.new(M['detail_mix'](nt, r.outputs['Color'], scan[0], hue=0.35, contrast=(0.5, 1.4)), bsdf.inputs['Base Color'])
        nt.links.new(scan[1], bump.inputs['Normal'])
    else:
        nt.links.new(r.outputs['Color'], bsdf.inputs['Base Color'])
    nt.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    return m


LEAF_PALETTE = ('#3b4f22', '#4e662a', '#617a32', '#768c3f')


def pebble_mesh(name, rng, size=0.012):
    """Small flattened stone, about a third sunk below its origin (the ground)."""
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1.0)
    seed = rng.uniform(0, 100)
    sx, sy, sz = rng.uniform(0.85, 1.3), rng.uniform(0.7, 1.0), rng.uniform(0.4, 0.65)
    for v in bm.verts:
        d = v.co.normalized()
        n = noise.noise(d * 1.6 + Vector((seed, 0, 0))) + 0.4 * noise.noise(d * 4.0 + Vector((0, seed, 0)))
        v.co = Vector((d.x * sx, d.y * sy, d.z * sz)) * size * (1 + 0.2 * n)
    bmesh.ops.translate(bm, verts=bm.verts, vec=(0, 0, size * sz * 0.35))
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    return me


def pebble_material():
    """Stone colours picked per instance, with the rock_01 scan for grain and relief."""
    m, nt, bsdf = M['fresh']('MAT_Pebble')
    oi = nt.nodes.new('ShaderNodeObjectInfo')
    r = M['ramp'](nt, [(0.0, '#6c6258'), (0.3, '#857868'), (0.55, '#9a846c'), (0.8, '#a8977f'), (1.0, '#bfb29b')],
                  (-600, 200), 'CONSTANT')
    nt.links.new(oi.outputs['Random'], r.inputs['Fac'])
    bsdf.inputs['Roughness'].default_value = 0.82
    scan = M['pbr_layer'](nt, 'rock_01', 30.0)
    if scan:
        nt.links.new(M['detail_mix'](nt, r.outputs['Color'], scan[0], hue=0.15, contrast=(0.6, 1.3)), bsdf.inputs['Base Color'])
        nt.links.new(scan[1], bsdf.inputs['Normal'])
    else:
        nt.links.new(r.outputs['Color'], bsdf.inputs['Base Color'])
    return m


def tube(bm, pts, radii, sides=5):
    """Closed-ended tube through `pts` (bmesh), used for twigs."""
    rings = []
    for i, (p, r) in enumerate(zip(pts, radii)):
        t = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        u = t.cross(Vector((0, 0, 1)))
        u = u.normalized() if u.length > 1e-6 else Vector((1, 0, 0))
        w = t.cross(u)
        rings.append([bm.verts.new(p + (u * math.cos(a) + w * math.sin(a)) * r)
                      for a in (k * math.tau / sides for k in range(sides))])
    for a, b in zip(rings[:-1], rings[1:]):
        for k in range(sides):
            bm.faces.new((a[k], a[(k + 1) % sides], b[(k + 1) % sides], b[k]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])


def twig_mesh(name, rng, length=0.07, radius=0.0022):
    """Fallen twig lying on the ground, slightly bent, sometimes with a side shoot."""
    bm = bmesh.new()
    a = rng.uniform(0, math.tau)
    d = Vector((math.cos(a), math.sin(a), 0))
    side = Vector((-d.y, d.x, 0))
    bend = rng.uniform(-0.25, 0.25)
    pts = [d * length * (t - 0.5) + side * length * bend * (t - 0.5) ** 2 + Vector((0, 0, radius * 0.8)) for t in (0, 0.33, 0.66, 1.0)]
    tube(bm, pts, [radius, radius * 0.85, radius * 0.7, radius * 0.5])
    if rng.random() < 0.6:
        s0 = pts[1]
        s1 = s0 + (d * 0.5 + side * rng.choice((-1, 1))).normalized() * length * 0.35
        tube(bm, [s0, s0.lerp(s1, 0.5), s1], [radius * 0.6, radius * 0.5, radius * 0.35], 4)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def litter_mesh(name, rng, leaves=7, spread=0.016):
    """A few dry leaves lying flat in a small cluster (vertex colour 'Col')."""
    bm = bmesh.new()
    col = bm.loops.layers.float_color.new('Col')
    cols = [Vector(hex_rgb(c)[:3]) for c in ('#8a6f45', '#a3854f', '#6e5a3a', '#b59b66', '#7d7448')]
    for _ in range(leaves):
        c = Vector((rng.uniform(-spread, spread), rng.uniform(-spread, spread), rng.uniform(0.0005, 0.0025)))
        a = rng.uniform(0, math.tau)
        u, v = Vector((math.cos(a), math.sin(a), 0)), Vector((-math.sin(a), math.cos(a), 0))
        hl, hw = rng.uniform(0.004, 0.008), rng.uniform(0.002, 0.0035)
        curl = rng.uniform(-0.3, 0.3)
        ring = [bm.verts.new(c + u * math.cos(t) * hl + v * math.sin(t) * hw + Vector((0, 0, curl * hw * math.cos(t) ** 2)))
                for t in (k * math.tau / 6 for k in range(6))]
        f = bm.faces.new(ring)
        shade = cols[rng.randrange(len(cols))] * rng.uniform(0.85, 1.1)
        for loop in f.loops:
            loop[col] = (*shade, 1.0)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def debris_libraries(rng):
    """Pebbles, twigs and leaf litter for the ground scatter."""
    peb = sub_collection('LIB_Pebbles')
    pm = pebble_material()
    for k in range(6):
        me = pebble_mesh(f'SM_Pebble_{k}', rng, size=rng.uniform(0.007, 0.014))
        me.materials.append(pm)
        peb.objects.link(bpy.data.objects.new(me.name, me))
    tw = sub_collection('LIB_Twigs')
    bark = bpy.data.materials.get('MAT_Bark_Acacia') or bark_material()
    for k in range(5):
        me = twig_mesh(f'SM_Twig_{k}', rng, length=rng.uniform(0.045, 0.1), radius=rng.uniform(0.0016, 0.0028))
        me.materials.append(bark)
        tw.objects.link(bpy.data.objects.new(me.name, me))
    lit = sub_collection('LIB_Litter')
    lm = vc_material('MAT_Leaf_Litter', 0.85, True)
    for k in range(6):
        me = litter_mesh(f'SM_Litter_{k}', rng, leaves=rng.randint(5, 9))
        me.materials.append(lm)
        lit.objects.link(bpy.data.objects.new(me.name, me))
    return peb, tw, lit


def tuft_mesh(name, rng, leaves=16, radius=0.024, leaf=1.0, palette=LEAF_PALETTE):
    """Foliage clump: a flattened dome of small oval leaves, facing up and slightly out.

    At diorama scale a real leaf is below one pixel, so a clump this size is what the eye reads as foliage.
    """
    bm = bmesh.new()
    col = bm.loops.layers.float_color.new('Col')
    cols = [Vector(hex_rgb(c)[:3]) for c in palette]
    for _ in range(leaves):
        a = rng.uniform(0, math.tau)
        rr = math.sqrt(rng.random())
        c = Vector((math.cos(a) * rr * radius, math.sin(a) * rr * radius,
                    radius * 0.42 * math.sqrt(max(0.0, 1 - rr * rr)) * rng.uniform(0.6, 1.0)))
        n = Vector((math.cos(a) * rr * 0.9, math.sin(a) * rr * 0.9, 1.0)).normalized()
        h = Vector((math.cos(rng.uniform(0, math.tau)), math.sin(rng.uniform(0, math.tau)), 0))
        u = (h - n * h.dot(n)).normalized()
        v = n.cross(u)
        hl, hw = rng.uniform(0.0045, 0.007) * leaf, rng.uniform(0.0027, 0.004) * leaf
        ring = [bm.verts.new(c + u * math.cos(t) * hl + v * math.sin(t) * hw + n * 0.0015 * (1 - abs(math.cos(t))))
                for t in (k * math.tau / 6 for k in range(6))]
        f = bm.faces.new(ring)
        shade = cols[rng.randrange(len(cols))] * rng.uniform(0.85, 1.1) * (0.85 + 0.25 * (c.z / (radius * 0.42) if radius else 0))
        for loop in f.loops:
            loop[col] = (*shade, 1.0)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def tuft_material():
    """Vertex colour, varied per clump (Object Info > Random), with a little translucency for backlight."""
    m, nt, bsdf = M['fresh']('MAT_Leaf_Tufts')
    out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
    ca = nt.nodes.new('ShaderNodeVertexColor')
    ca.layer_name = 'Col'
    oi = nt.nodes.new('ShaderNodeObjectInfo')
    hsv = nt.nodes.new('ShaderNodeHueSaturation')
    for sock, lo, hi in (('Hue', 0.475, 0.525), ('Value', 0.78, 1.16), ('Saturation', 0.9, 1.08)):
        mr = nt.nodes.new('ShaderNodeMapRange')
        mr.inputs['To Min'].default_value = lo
        mr.inputs['To Max'].default_value = hi
        nt.links.new(oi.outputs['Random'], mr.inputs['Value'])
        nt.links.new(mr.outputs['Result'], hsv.inputs[sock])
    nt.links.new(ca.outputs['Color'], hsv.inputs['Color'])
    nt.links.new(hsv.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 0.6
    trans = nt.nodes.new('ShaderNodeBsdfTranslucent')
    nt.links.new(hsv.outputs['Color'], trans.inputs['Color'])
    mix = nt.nodes.new('ShaderNodeMixShader')
    mix.inputs['Fac'].default_value = 0.22
    nt.links.new(bsdf.outputs['BSDF'], mix.inputs[1])
    nt.links.new(trans.outputs['BSDF'], mix.inputs[2])
    nt.links.new(mix.outputs['Shader'], out.inputs['Surface'])
    m.use_backface_culling = False
    return m


def leaves_group(tufts, name='GN_Acacia_Leaves', density=1100.0):
    """Scatter foliage clumps over a canopy: top and sides only, in noisy patches, at different depths."""
    ng = bpy.data.node_groups.get(name)
    if ng:
        bpy.data.node_groups.remove(ng)
    ng = bpy.data.node_groups.new(name, 'GeometryNodeTree')
    ng.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    # Blender 5.3 modifiers take inputs from the group default (mod[identifier] = v is gone).
    dens = ng.interface.new_socket('Density', in_out='INPUT', socket_type='NodeSocketFloat')
    dens.default_value = density
    ng.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    N, L = ng.nodes, ng.links
    gi, go = N.new('NodeGroupInput'), N.new('NodeGroupOutput')
    nrm = N.new('GeometryNodeInputNormal')
    sep = N.new('ShaderNodeSeparateXYZ')
    L.new(nrm.outputs['Normal'], sep.inputs[0])
    gt = N.new('FunctionNodeCompare')
    gt.data_type = 'FLOAT'
    gt.operation = 'GREATER_THAN'
    gt.inputs[1].default_value = -0.35
    L.new(sep.outputs['Z'], gt.inputs[0])
    # Patchy density: gaps let the dark core show through, like light and shade between leaf masses.
    noise = N.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 2.6
    noise.inputs['Detail'].default_value = 2.0
    patch = N.new('ShaderNodeMapRange')
    patch.inputs['From Min'].default_value = 0.38
    patch.inputs['From Max'].default_value = 0.62
    patch.inputs['To Min'].default_value = 0.5
    patch.inputs['To Max'].default_value = 1.0
    L.new(noise.outputs['Fac'], patch.inputs['Value'])
    dmul = N.new('ShaderNodeMath')
    dmul.operation = 'MULTIPLY'
    L.new(gi.outputs[1], dmul.inputs[0])
    L.new(patch.outputs['Result'], dmul.inputs[1])
    dist = N.new('GeometryNodeDistributePointsOnFaces')
    dist.distribute_method = 'RANDOM'
    L.new(gi.outputs[0], dist.inputs['Mesh'])
    L.new(gt.outputs[0], dist.inputs['Selection'])
    L.new(dmul.outputs[0], dist.inputs['Density'])
    # Lift or sink each clump by up to 2 cm, so clumps overlap in layers and shade each other.
    depth = N.new('FunctionNodeRandomValue')
    depth.data_type = 'FLOAT'
    depth.inputs['Min'].default_value = -0.012
    depth.inputs['Max'].default_value = 0.02
    depth.inputs['Seed'].default_value = 3
    off = N.new('ShaderNodeVectorMath')
    off.operation = 'SCALE'
    L.new(dist.outputs['Normal'], off.inputs[0])
    L.new(depth.outputs['Value'], off.inputs['Scale'])
    setp = N.new('GeometryNodeSetPosition')
    L.new(dist.outputs['Points'], setp.inputs['Geometry'])
    L.new(off.outputs['Vector'], setp.inputs['Offset'])
    ci = N.new('GeometryNodeCollectionInfo')
    ci.inputs['Collection'].default_value = tufts
    ci.inputs['Separate Children'].default_value = True
    ci.inputs['Reset Children'].default_value = True
    iop = N.new('GeometryNodeInstanceOnPoints')
    L.new(setp.outputs['Geometry'], iop.inputs['Points'])
    L.new(ci.outputs[0], iop.inputs['Instance'])
    iop.inputs['Pick Instance'].default_value = True
    ri = N.new('FunctionNodeRandomValue')
    ri.data_type = 'INT'
    ri.inputs['Max'].default_value = max(0, len(tufts.objects) - 1)
    L.new(ri.outputs['Value'], iop.inputs['Instance Index'])
    # Face mostly up (layered umbrella), leaning towards the surface normal on the sides.
    up = N.new('ShaderNodeVectorMath')
    up.operation = 'ADD'
    up.inputs[1].default_value = (0.0, 0.0, 1.3)
    L.new(dist.outputs['Normal'], up.inputs[0])
    align = N.new('FunctionNodeAlignRotationToVector')
    align.axis = 'Z'
    L.new(up.outputs['Vector'], align.inputs['Vector'])
    L.new(align.outputs['Rotation'], iop.inputs['Rotation'])
    rot = N.new('GeometryNodeRotateInstances')
    L.new(iop.outputs['Instances'], rot.inputs['Instances'])
    rr = N.new('FunctionNodeRandomValue')
    rr.data_type = 'FLOAT_VECTOR'
    rr.inputs['Min'].default_value = (-0.3, -0.3, 0.0)
    rr.inputs['Max'].default_value = (0.3, 0.3, math.tau)
    L.new(rr.outputs['Value'], rot.inputs['Rotation'])
    rot.inputs['Local Space'].default_value = True
    rs = N.new('FunctionNodeRandomValue')
    rs.data_type = 'FLOAT'
    rs.inputs['Min'].default_value = 0.7
    rs.inputs['Max'].default_value = 1.4
    L.new(rs.outputs['Value'], iop.inputs['Scale'])
    join = N.new('GeometryNodeJoinGeometry')
    L.new(gi.outputs[0], join.inputs[0])
    L.new(rot.outputs['Instances'], join.inputs[0])
    L.new(join.outputs[0], go.inputs[0])
    return ng


# Leaf clump sets: (clump prefix, GN group, palette, clump radius, leaves per clump, leaf size, density, core material).
FOLIAGE = {
    'acacia': ('SM_LeafTuft', 'GN_Acacia_Leaves', LEAF_PALETTE, (0.03, 0.04), (34, 44), 1.0, 1100.0, 'MAT_Leaves_Acacia'),
    'thorn': ('SM_LeafThorn', 'GN_Thorn_Leaves', ('#55582a', '#6b6f37', '#7f8240', '#9a9450'), (0.018, 0.025), (22, 28), 0.8,
              2400.0, 'MAT_Leaves_Thorn'),
    'bush': ('SM_LeafBush', 'GN_Bush_Leaves', ('#3e5422', '#4f6a2a', '#66833a', '#86994a'), (0.022, 0.03), (26, 34), 0.9,
             1800.0, 'MAT_Leaves_Bush'),
}


def foliage_targets(kind):
    veg = bpy.data.collections['COL_Vegetation'].all_objects
    if kind == 'acacia':
        return [o for o in veg if o.type == 'MESH' and o.name.endswith('_canopy')]
    if kind == 'thorn':
        return [o for o in veg if o.type == 'MESH' and o.name.startswith('SM_Scrub_') and o.name.endswith('_Leaves')]
    lib = bpy.data.collections.get('LIB_Bushes')
    return [o for o in lib.objects if o.type == 'MESH'] if lib else []


def add_leaves():
    """Leaf clumps on acacia canopies, thorn scrub and bushes. Run after props.py (the scrub lives there)."""
    rng = random.Random(77)
    mat = tuft_material()
    counts = {}
    for kind, (prefix, group, palette, radius, leaves, leaf, density, core) in FOLIAGE.items():
        lib = sub_collection('LIB_LeafTufts' if kind == 'acacia' else f'LIB_LeafTufts_{kind.capitalize()}')
        for me in [me for me in bpy.data.meshes if me.name.startswith(prefix + '_')]:
            bpy.data.meshes.remove(me, do_unlink=True)
        for k in range(6):
            me = tuft_mesh(f'{prefix}_{k}', rng, leaves=rng.randint(*leaves), radius=rng.uniform(*radius), leaf=leaf,
                           palette=palette)
            me.materials.append(mat)
            lib.objects.link(bpy.data.objects.new(me.name, me))
        ng = leaves_group(lib, group, density)
        counts[kind] = 0
        for ob in foliage_targets(kind):
            for m in [m for m in ob.modifiers if m.name == 'Leaves']:
                ob.modifiers.remove(m)
            ob.modifiers.new('Leaves', 'NODES').node_group = ng
            counts[kind] += 1
    core_shade(1.0)
    return counts


def core_shade(fac=1.0):
    """Darken the foliage cores so they read as the shaded inside between clumps.

    The web export sets the factor to 0 while baking, because the app has no leaf clumps.
    """
    for kind in FOLIAGE:
        node = _core_shade_node(FOLIAGE[kind][7])
        if node is not None:
            next(s for s in node.inputs if s.name == 'Factor' and s.type == 'VALUE').default_value = fac


def _core_shade_node(mat_name):
    core = bpy.data.materials.get(mat_name)
    if core is None:
        return None
    nt = core.node_tree
    p = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    node = nt.nodes.get('CoreShade')
    if node is None:
        src = p.inputs['Base Color'].links[0].from_socket
        node = nt.nodes.new('ShaderNodeMix')
        node.name = 'CoreShade'
        node.data_type = 'RGBA'
        node.blend_type = 'MULTIPLY'
        a = next(s for s in node.inputs if s.name == 'A' and s.type == 'RGBA')
        b = next(s for s in node.inputs if s.name == 'B' and s.type == 'RGBA')
        b.default_value = hex_rgb('#6f7f62')
        nt.links.new(src, a)
        nt.links.new(next(s for s in node.outputs if s.type == 'RGBA'), p.inputs['Base Color'])
    return node


def acacia(seed, height=1.9, spread=2.3):
    """Umbrella thorn: skinned branching trunk + flat, lumpy canopy pads. Returns (trunk, canopy, stump) meshes."""
    rng = random.Random(seed)
    verts, edges, radii = [Vector((0, 0, 0))], [], [0.085]
    lean = Vector((rng.uniform(-0.18, 0.18), rng.uniform(-0.18, 0.18), 1)).normalized()
    trunk_h = height * rng.uniform(0.26, 0.34)
    for k in range(1, 5):
        p = lean * trunk_h * k / 4 + Vector((rng.uniform(-0.02, 0.02), rng.uniform(-0.02, 0.02), 0))
        verts.append(p)
        edges.append((len(verts) - 2, len(verts) - 1))
        radii.append(0.085 - 0.008 * k)
    fork = len(verts) - 1
    tips = []
    limbs = rng.choice((2, 3, 3, 4))
    a0 = rng.uniform(0, math.tau)
    for li in range(limbs):
        ang = a0 + math.tau * li / limbs + rng.uniform(-0.35, 0.35)
        out = Vector((math.cos(ang), math.sin(ang), 0))
        start = verts[fork].copy()
        L = spread * rng.uniform(0.3, 0.44)
        zt = height * rng.uniform(0.7, 0.8)
        prev = fork
        for s in range(1, 5):
            t = s / 4
            q = start + out * L * t + Vector((0, 0, (zt - start.z) * t ** 0.75))
            verts.append(q)
            edges.append((prev, len(verts) - 1))
            radii.append(0.058 * (1 - t) + 0.022)
            prev = len(verts) - 1
        for bi in range(rng.choice((2, 3))):
            ang2 = ang + rng.uniform(-1.0, 1.0)
            out2 = Vector((math.cos(ang2), math.sin(ang2), 0))
            src = len(verts) - 1 - rng.randint(0, 1)
            q0 = verts[src].copy()
            q1 = q0 + out2 * spread * rng.uniform(0.1, 0.2) + Vector((0, 0, height * rng.uniform(0.05, 0.12)))
            verts.append(q1)
            edges.append((src, len(verts) - 1))
            radii.append(0.014)
            tips.append(q1)
        tips.append(verts[prev].copy())
    me = bpy.data.meshes.new(f'acacia_{seed}_skel')
    me.from_pydata([tuple(v) for v in verts], edges, [])
    ob = bpy.data.objects.new(f'acacia_{seed}_skel', me)
    bpy.context.scene.collection.objects.link(ob)
    skin = ob.modifiers.new('Skin', 'SKIN')
    if not me.skin_vertices:
        bpy.context.view_layer.objects.active = ob
        bpy.ops.mesh.customdata_skin_add()
    for i, r in enumerate(radii):
        me.skin_vertices[0].data[i].radius = (r, r)
    me.skin_vertices[0].data[0].use_root = True
    sub = ob.modifiers.new('Sub', 'SUBSURF')
    sub.levels = sub.render_levels = 2
    dg = bpy.context.evaluated_depsgraph_get()
    trunk = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    bpy.data.objects.remove(ob, do_unlink=True)
    bpy.data.meshes.remove(me)
    lumpy(trunk, 0.006, 40.0, seed)
    trunk.name = f'SM_Acacia_{seed:02d}_Trunk'
    # Canopy pads around branch tips, flattened into an umbrella.
    mb = bpy.data.metaballs.new(f'acacia_{seed}_mb')
    mb.resolution = mb.render_resolution = 0.045
    top = max(t.z for t in tips)
    cx = sum(t.x for t in tips) / len(tips)
    cy = sum(t.y for t in tips) / len(tips)
    for t in tips:
        for _ in range(3):
            e = mb.elements.new(type='ELLIPSOID')
            j = Vector((rng.uniform(-0.15, 0.15), rng.uniform(-0.15, 0.15), 0))
            e.co = t + j + Vector((0, 0, 0.08 + (top - t.z) * 0.6))
            e.radius = spread * rng.uniform(0.19, 0.25)
            e.size_x, e.size_y = rng.uniform(0.95, 1.3), rng.uniform(0.95, 1.3)
            e.size_z = rng.uniform(0.26, 0.34)
    for k in range(9):
        e = mb.elements.new(type='ELLIPSOID')
        a = math.tau * k / 9 + rng.uniform(-0.2, 0.2)
        r = spread * rng.uniform(0.12, 0.36)
        e.co = (cx + math.cos(a) * r, cy + math.sin(a) * r, top + rng.uniform(0.02, 0.1))
        e.radius = spread * rng.uniform(0.18, 0.24)
        e.size_z = rng.uniform(0.26, 0.32)
    for _ in range(5):
        e = mb.elements.new(type='BALL')
        a, r = rng.uniform(0, math.tau), spread * rng.uniform(0.0, 0.3)
        e.co = (cx + math.cos(a) * r, cy + math.sin(a) * r, top + 0.14)
        e.radius = spread * 0.09
    tmp = bpy.data.objects.new('tmp_canopy', mb)
    bpy.context.scene.collection.objects.link(tmp)
    dg = bpy.context.evaluated_depsgraph_get()
    canopy = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
    bpy.data.objects.remove(tmp, do_unlink=True)
    bpy.data.metaballs.remove(mb)
    lumpy(canopy, 0.045, 6.5, seed * 3.1)
    lumpy(canopy, 0.015, 22.0, seed * 1.7)
    canopy.name = f'SM_Acacia_{seed:02d}_Canopy'
    for me2 in (trunk, canopy):
        for p in me2.polygons:
            p.use_smooth = True
    # Stump shown after the tree is cut down in the app.
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=14, radius1=0.09, radius2=0.075, depth=0.12)
    bmesh.ops.translate(bm, verts=bm.verts, vec=(0, 0, 0.06))
    for f in bm.faces:
        f.material_index = 1 if f.normal.z > 0.9 else 0
    stump = bpy.data.meshes.new(f'SM_Acacia_{seed:02d}_Stump')
    bm.to_mesh(stump)
    bm.free()
    return trunk, canopy, stump


STONY = {'rhino': 1.0, 'cheetah': 0.8, 'leopard': 0.9, 'lion': 0.6, 'buffalo': 0.25, 'zebra': 0.2, 'giraffe': 0.3,
         'wildebeest': 0.2, 'elephant': 0.3, 'camp': 0.3, 'hippo': 0.35}


def tree_spots():
    return [(x, y, s) for spots in TREES.values() for (x, y, s) in spots]


def density_attributes(made, road_line):
    """Per-vertex densities. Road distances are only a coarse pre-filter here (vertices are 17 cm apart);
    the exact road edge is applied per point in Geometry Nodes (scatter_group, `road`)."""
    kd = KDTree(len(road_line))
    for i, p in enumerate(road_line):
        kd.insert((p.x, p.y, 0), i)
    kd.balance()
    trees = tree_spots()
    for tile, (root, ground, outline) in made.items():
        me = ground.data
        kind, base = BIOME[tile]
        top = [False] * len(me.vertices)
        for poly in me.polygons:
            if poly.material_index == 0 and poly.normal.z > 0.55:
                for vi in poly.vertices:
                    top[vi] = True
        okd = KDTree(len(outline))
        for i, p in enumerate(outline):
            okd.insert((p.x, p.y, 0), i)
        okd.balance()
        attrs = {k: [0.0] * len(me.vertices) for k in ('grass', 'flowers', 'reeds', 'bush', 'pebbles', 'gravel', 'twigs', 'litter')}
        for v in me.vertices:
            if not top[v.index]:
                continue
            x, y, z = v.co
            d_road = kd.find((x, y, 0))[2]
            d_edge = okd.find((x, y, 0))[2]
            keep = smoothstep(0.02, 0.1, d_edge)
            for kx, ky, kr in KEEP_OUT:
                keep *= smoothstep(kr * 0.85, kr * 1.1, math.hypot(x - kx, y - ky))
            wet = z < -0.035
            dry = 0.0 if wet else keep
            # Ground debris: stony patches, gravel near the road, litter and twigs under the trees.
            stones = smoothstep(0.3, 0.75, 0.5 + 0.9 * noise.noise(Vector((x * 1.6, y * 1.6, 31.0))))
            attrs['pebbles'][v.index] = dry * STONY[tile] * (0.25 + 0.75 * stones)
            attrs['gravel'][v.index] = dry * (1.0 - smoothstep(0.35, 0.6, d_road))
            under = max((1 - smoothstep(0.3 * s, 0.95 * s, math.hypot(x - tx, y - ty)) for tx, ty, s in trees), default=0.0)
            attrs['litter'][v.index] = dry * under
            attrs['twigs'][v.index] = dry * (0.7 * under + 0.06 * stones)
            patch = smoothstep(0.25, 0.75, 0.5 + 0.9 * noise.noise(Vector((x * 0.7, y * 0.7, 11.0))))
            g = 0.0 if wet else keep * (0.35 + 0.65 * patch)
            if tile == 'buffalo':
                (mx, my), mr = B['WALLOW']
                g *= smoothstep(mr * 0.7, mr * 1.1, math.hypot(x - mx, (y - my) * 1.2))
            attrs['grass'][v.index] = g
            if tile in ('zebra', 'giraffe', 'camp', 'elephant'):
                f = smoothstep(0.45, 0.85, 0.5 + 0.9 * noise.noise(Vector((x * 1.3, y * 1.3, 4.0))))
                attrs['flowers'][v.index] = (0.0 if wet else keep) * f
            near_water = -0.06 < z < -0.012
            attrs['reeds'][v.index] = keep * (1.0 if near_water and tile in ('hippo', 'camp', 'wildebeest', 'elephant', 'zebra') else 0.0)
            attrs['bush'][v.index] = (0.0 if wet else keep) * smoothstep(0.55, 0.8, 0.5 + 0.8 * noise.noise(Vector((x * 0.9, y * 0.9, 21.0))))
        for k, vals in attrs.items():
            a = me.attributes.get(k) or me.attributes.new(k, 'FLOAT', 'POINT')
            a.data.foreach_set('value', vals)


# Road profiles for scatter layers: keep probability vs. distance d from the road centre line (half width ~0.22):
# rises from a to b, falls from c to e. Applied per point, so edges are exact despite the coarse ground mesh.
ROAD_KEEP = (0.19, 0.27, 98.0, 99.0)      # vegetation stops at the road edge, raggedly
ROAD_SHOULDER = (0.16, 0.2, 0.25, 0.36)   # gravel along both edges
ROAD_MEDIAN = (-1.0, -0.5, 0.01, 0.028)   # the grass strip between the wheel ruts
ROAD_OFF = (0.2, 0.23, 98.0, 99.0)        # debris that must not lie on the road


def _smooth(N, L, value, lo, hi, rising=True):
    mr = N.new('ShaderNodeMapRange')
    mr.interpolation_type = 'SMOOTHSTEP'
    mr.inputs['From Min'].default_value = lo
    mr.inputs['From Max'].default_value = hi
    mr.inputs['To Min'].default_value = 0.0 if rising else 1.0
    mr.inputs['To Max'].default_value = 1.0 if rising else 0.0
    L.new(value, mr.inputs['Value'])
    return mr.outputs['Result']


def road_distance(N, L, route, jitter=0.05):
    """Field: 2D distance from the evaluated point to the road centre line (route_line, loose edges)."""
    oi = N.new('GeometryNodeObjectInfo')
    oi.transform_space = 'RELATIVE'
    oi.inputs['Object'].default_value = route
    flat = N.new('GeometryNodeSetPosition')
    pos = N.new('GeometryNodeInputPosition')
    sep = N.new('ShaderNodeSeparateXYZ')
    L.new(pos.outputs['Position'], sep.inputs[0])
    xy = N.new('ShaderNodeCombineXYZ')
    L.new(sep.outputs['X'], xy.inputs['X'])
    L.new(sep.outputs['Y'], xy.inputs['Y'])
    L.new(oi.outputs['Geometry'], flat.inputs['Geometry'])
    L.new(xy.outputs['Vector'], flat.inputs['Position'])
    prox = N.new('GeometryNodeProximity')
    prox.target_element = 'EDGES'
    L.new(flat.outputs['Geometry'], prox.inputs[0])
    sample = next(s for s in prox.inputs if s.type == 'VECTOR')
    L.new(xy.outputs['Vector'], sample)
    # A little noise so edges are ragged, not ruled.
    nz = N.new('ShaderNodeTexNoise')
    nz.inputs['Scale'].default_value = 7.0
    jit = N.new('ShaderNodeMath')
    jit.operation = 'MULTIPLY_ADD'
    jit.inputs[1].default_value = jitter
    L.new(nz.outputs['Fac'], jit.inputs[0])
    L.new(prox.outputs['Distance'], jit.inputs[2])
    off = N.new('ShaderNodeMath')
    off.operation = 'SUBTRACT'
    off.inputs[1].default_value = jitter / 2
    L.new(jit.outputs[0], off.inputs[0])
    return off.outputs[0]


def road_filter(N, L, points, route, profile, seed):
    """Delete points by the road profile (a, b, c, e): keep probability rises a->b and falls c->e."""
    a, b, c, e = profile
    d = road_distance(N, L, route, 0.012 if profile is ROAD_MEDIAN else 0.05)
    up = _smooth(N, L, d, a, b, True)
    down = _smooth(N, L, d, c, e, False)
    p = N.new('ShaderNodeMath')
    p.operation = 'MULTIPLY'
    L.new(up, p.inputs[0])
    L.new(down, p.inputs[1])
    rnd = N.new('FunctionNodeRandomValue')
    rnd.data_type = 'FLOAT'
    rnd.inputs['Seed'].default_value = seed + 7
    gt = N.new('FunctionNodeCompare')
    gt.data_type = 'FLOAT'
    gt.operation = 'GREATER_THAN'
    L.new(next(s for s in rnd.outputs if s.type == 'VALUE'), gt.inputs[0])
    L.new(p.outputs[0], gt.inputs[1])
    dele = N.new('GeometryNodeDeleteGeometry')
    dele.domain = 'POINT'
    L.new(points, dele.inputs['Geometry'])
    L.new(gt.outputs[0], dele.inputs['Selection'])
    return dele.outputs['Geometry']


def scatter_group(name, layers, route=None):
    """layers: (attr, density, collection, scale min, scale max, tilt, seed[, road profile])."""
    ng = bpy.data.node_groups.get(name)
    if ng:
        bpy.data.node_groups.remove(ng)
    ng = bpy.data.node_groups.new(name, 'GeometryNodeTree')
    ng.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    ng.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    N, L = ng.nodes, ng.links
    gi, go = N.new('NodeGroupInput'), N.new('NodeGroupOutput')
    join = N.new('GeometryNodeJoinGeometry')
    L.new(gi.outputs[0], join.inputs[0])
    for k, layer in enumerate(layers):
        attr, dens, coll, smin, smax, tilt, seed = layer[:7]
        profile = layer[7] if len(layer) > 7 else None
        dist = N.new('GeometryNodeDistributePointsOnFaces')
        dist.distribute_method = 'RANDOM'
        L.new(gi.outputs[0], dist.inputs['Mesh'])
        na = N.new('GeometryNodeInputNamedAttribute')
        na.data_type = 'FLOAT'
        na.inputs['Name'].default_value = attr
        mul = N.new('ShaderNodeMath')
        mul.operation = 'MULTIPLY'
        mul.inputs[1].default_value = dens
        L.new(na.outputs['Attribute'], mul.inputs[0])
        L.new(mul.outputs[0], dist.inputs['Density'])
        dist.inputs['Seed'].default_value = seed
        points = dist.outputs['Points']
        if profile is not None and route is not None:
            points = road_filter(N, L, points, route, profile, seed)
        ci = N.new('GeometryNodeCollectionInfo')
        ci.inputs['Collection'].default_value = coll
        ci.inputs['Separate Children'].default_value = True
        ci.inputs['Reset Children'].default_value = True
        iop = N.new('GeometryNodeInstanceOnPoints')
        L.new(points, iop.inputs['Points'])
        L.new(ci.outputs[0], iop.inputs['Instance'])
        iop.inputs['Pick Instance'].default_value = True
        ri = N.new('FunctionNodeRandomValue')
        ri.data_type = 'INT'
        ri.inputs['Min'].default_value = 0
        ri.inputs['Max'].default_value = max(0, len(coll.objects) - 1)
        ri.inputs['Seed'].default_value = seed + 1
        L.new(ri.outputs['Value'], iop.inputs['Instance Index'])
        rr = N.new('FunctionNodeRandomValue')
        rr.data_type = 'FLOAT_VECTOR'
        rr.inputs['Min'].default_value = (-tilt, -tilt, 0)
        rr.inputs['Max'].default_value = (tilt, tilt, math.tau)
        rr.inputs['Seed'].default_value = seed + 2
        L.new(rr.outputs['Value'], iop.inputs['Rotation'])
        rs = N.new('FunctionNodeRandomValue')
        rs.data_type = 'FLOAT'
        rs.inputs['Min'].default_value = smin
        rs.inputs['Max'].default_value = smax
        rs.inputs['Seed'].default_value = seed + 3
        L.new(rs.outputs['Value'], iop.inputs['Scale'])
        L.new(iop.outputs['Instances'], join.inputs[0])
    L.new(join.outputs[0], go.inputs[0])
    return ng


def build_vegetation(made, road_line):
    rng = random.Random(4)
    grass_cols = {}
    for kind, pal in PALETTE.items():
        c = sub_collection(f'LIB_Grass_{kind}')
        mat = vc_material(f'MAT_Grass_{kind.capitalize()}', 0.78, True, 0.06)
        tall = kind in ('tall', 'reed')
        for v in range(4):
            me = blades_mesh(f'SM_Grass_{kind}_{v}', pal, rng, blades=rng.randint(14, 22),
                             height=(0.16, 0.3) if tall else (0.07, 0.15) if kind in ('pale', 'dry') else (0.09, 0.19),
                             width=0.006 if kind == 'reed' else 0.0058, curl=0.08 if kind == 'reed' else 0.22)
            me.materials.append(mat)
            ob = bpy.data.objects.new(me.name, me)
            c.objects.link(ob)
        grass_cols[kind] = c
    fl = sub_collection('LIB_Flowers')
    fmat = vc_material('MAT_Flowers', 0.6, True)
    for k, (petal, ctr) in enumerate([('#f2c94c', '#c77d1e'), ('#f6d35b', '#b8651b'), ('#f4efe2', '#e0b23c'), ('#e9a33d', '#8a4b16'), ('#c99be0', '#f2d05a')]):
        me = flower_mesh(f'SM_Flower_{k}', petal, ctr, rng)
        me.materials.append(fmat)
        fl.objects.link(bpy.data.objects.new(me.name, me))
    bu = sub_collection('LIB_Bushes')
    bmat = leaf_material('MAT_Leaves_Bush', ('#4f6a2a', '#66833a', '#86994a'), '#33441d')
    for k in range(4):
        me = bush_mesh(f'SM_Bush_{k}', rng, size=rng.uniform(0.14, 0.24))
        me.materials.append(bmat)
        bu.objects.link(bpy.data.objects.new(me.name, me))
    density_attributes(made, road_line)
    peb, tw, lit = debris_libraries(rng)
    route = bpy.data.objects.get('route_line')
    bush_off = (0.3, 0.42, 98.0, 99.0)
    for tile, (root, ground, outline) in made.items():
        kind, dens = BIOME[tile]
        layers = [('grass', dens, grass_cols[kind], 0.7, 1.35, 0.18, 10 + len(tile), ROAD_KEEP)]
        if tile in ('zebra', 'giraffe', 'camp', 'elephant'):
            layers.append(('flowers', 70 if tile == 'zebra' else 12, fl, 1.0, 1.6, 0.15, 50, ROAD_KEEP))
        layers.append(('reeds', 46, grass_cols['reed'], 0.8, 1.4, 0.12, 70, ROAD_KEEP))
        if tile in ('elephant', 'camp', 'hippo', 'leopard', 'giraffe'):
            layers.append(('bush', 1.4 if tile == 'elephant' else 0.6, bu, 0.7, 1.3, 0.1, 90, bush_off))
        # Ground debris and the road edges.
        layers.append(('pebbles', 120, peb, 0.6, 1.6, 0.6, 110, ROAD_OFF))
        layers.append(('gravel', 170, peb, 0.35, 0.9, 0.6, 120, ROAD_SHOULDER))
        layers.append(('gravel', 480, grass_cols[kind], 0.2, 0.38, 0.12, 130, ROAD_MEDIAN))
        layers.append(('twigs', 18, tw, 0.7, 1.3, 0.08, 140, ROAD_OFF))
        layers.append(('litter', 120, lit, 0.7, 1.3, 0.25, 150, ROAD_OFF))
        ng = scatter_group(f'GN_Scatter_{tile}', layers, route)
        for mod in list(ground.modifiers):
            ground.modifiers.remove(mod)
        mod = ground.modifiers.new('Scatter', 'NODES')
        mod.node_group = ng
    # Acacias.
    for ob in list(bpy.data.collections['COL_Vegetation'].all_objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    leaves = leaf_material('MAT_Leaves_Acacia', ('#566f2c', '#6d8a38', '#8fa14a'), '#33451e')
    bark = bark_material()
    cut, _, cut_bsdf = M['fresh']('MAT_Wood_Cut')
    cut_bsdf.inputs['Base Color'].default_value = hex_rgb('#cfae7e')
    cut_bsdf.inputs['Roughness'].default_value = 0.85
    variants = []
    for s in range(5):
        tr, ca, st = acacia(s + 1, height=1.3 + 0.1 * (s % 3), spread=1.6 + 0.2 * (s % 2))
        tr.materials.append(bark)
        ca.materials.append(leaves)
        st.materials.append(bark)
        st.materials.append(cut)
        variants.append((tr, ca, st))
    col = bpy.data.collections['COL_Vegetation']
    trees_bvh = R['ground_bvh']()
    count = 0
    for tile, spots in TREES.items():
        root = made[tile][0]
        for n, (x, y, s) in enumerate(spots, 1):
            tr, ca, st = variants[(count * 3 + n) % len(variants)]
            z = R['height_at'](trees_bvh, x, y) or 0.0
            name = f'tree_{tile}_{n:02d}'
            parent = bpy.data.objects.new(name, None)
            parent.empty_display_size = 0.3
            parent.location = (x, y, z - 0.015)
            parent.rotation_euler = (0, 0, rng.uniform(0, math.tau))
            parent.scale = (s, s, s)
            col.objects.link(parent)
            parent.parent = root
            for part, me in (('trunk', tr), ('canopy', ca), ('stump', st)):
                ob = bpy.data.objects.new(f'{name}_{part}', me)
                col.objects.link(ob)
                ob.parent = parent
                if part == 'stump':
                    ob.hide_render = True
                    ob.hide_viewport = True
            count += 1
    return count
