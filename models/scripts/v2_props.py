"""v2 board props: put the M1 low-poly props (and a Blender-built baobab) into the prop slots.

Run inside the live Blender (Blender MCP) after v2_plates.py has built the plates:
    ns['v2pr'] = runpy.run_path(r'D:\\study\\projects\\maasai-mara\\models\\scripts\\v2_props.py')
    ns['v2pr']['build_props']()

The M1 props come from models/work/<short>/<short>_lo.glb (max side 1.9, feet at z=0, facing -Y) and sit
in the hidden collection PROP_SRC. Every placed object in PROPS is a linked duplicate (shared mesh) with
custom properties prop=<short> (which props/*.glb the app instances) and tile=<app tile id>.
Names follow the app contract in src/scene/parse.ts: tree_* can be cut, trap_* start hidden, fire_camp is
the campfire. Positions come from the stripped-object slots (k-means of the footprints, see slots.json).
Board units: the jeep is 0.6 tall, an elephant 0.95, a giraffe 1.5 (src/scene/Animals.tsx HEIGHT).
"""
import math
import os

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

ROOT = r'D:\study\projects\maasai-mara'
WORK = os.path.join(ROOT, 'models', 'work')
SRC = 'PROP_SRC'
COLL = 'PROPS'
SHORTS = ['acacia', 'kopje', 'termite', 'tent', 'campfire', 'stump', 'snare', 'signscope', 'balloon', 'jeep']

# name, source, tile, x, y, scale (s or (s_xy, s_z)), yaw (deg, or (tx, ty) to face a point),
# contact radius (lowest ground within it decides z), sink below that
PLACE = [
    # 4.2 清泉林地: four acacias around the spring (k-means of the stripped canopy footprint)
    ('tree_elephant_1', 'acacia', 'elephant', -5.60, 7.45, 1.35, 20, 0.15, 0.03),
    ('tree_elephant_2', 'acacia', 'elephant', -8.75, 6.30, 1.30, 110, 0.15, 0.03),
    ('tree_elephant_3', 'acacia', 'elephant', -5.55, 8.90, 1.55, 200, 0.15, 0.03),
    ('tree_elephant_4', 'acacia', 'elephant', -8.55, 8.65, 1.40, 290, 0.15, 0.03),
    # 4.6 高冠草原: tall umbrella acacias, the giraffe's table
    ('tree_giraffe_1', 'acacia', 'giraffe', -1.32, 5.48, (1.25, 1.75), 45, 0.15, 0.03),
    ('tree_giraffe_2', 'acacia', 'giraffe', -0.37, 4.60, (1.10, 1.55), 160, 0.15, 0.03),
    ('tree_giraffe_3', 'acacia', 'giraffe', 2.20, 5.60, (1.35, 1.80), 250, 0.15, 0.03),
    ('tree_giraffe_4', 'acacia', 'giraffe', -2.33, 9.00, (1.00, 1.40), 330, 0.15, 0.03),
    # 4.4 红土荆棘灌木: one low thorn tree
    ('tree_rhino_1', 'acacia', 'rhino', 2.45, -2.47, (1.05, 0.80), 70, 0.15, 0.03),
    # 4.1 雪山山麓: the leopard's old baobab and two acacias on the foothills
    ('baobab_leopard', 'baobab', 'leopard', 5.45, 6.25, 1.0, 30, 0.45, 0.05),
    ('tree_leopard_1', 'acacia', 'leopard', 7.90, 5.26, 1.15, 140, 0.15, 0.03),
    ('tree_leopard_2', 'acacia', 'leopard', 4.59, 8.48, 1.25, 260, 0.15, 0.03),
    # 4.3 狮岩: the granite kopje (squashed so it does not hide the plates behind it)
    ('rock_lion', 'kopje', 'lion', -0.60, 2.00, (1.75, 1.45), 15, 1.3, 0.12),
    # 4.8 白蚁丘草坡: one tall mound (the cheetah's lookout) and two small ones
    ('mound_cheetah_1', 'termite', 'cheetah', -0.30, -4.95, 1.0, 0, 0.45, 0.06),
    ('mound_cheetah_2', 'termite', 'cheetah', 0.41, -8.50, 0.62, 120, 0.3, 0.05),
    ('mound_cheetah_3', 'termite', 'cheetah', -1.90, -8.34, 0.72, 230, 0.3, 0.05),
    # 4.10 camp on the river bend: two canvas tents facing the campfire, and the sign
    ('tent_camp_1', 'tent', 'camp', 5.18, -4.98, 1.0, (6.76, -4.67), 0.7, 0.03),
    ('fire_camp', 'campfire', 'camp', 6.76, -4.67, 0.62, 0, 0.55, 0.02),
    ('tent_camp_2', 'tent', 'camp', 8.64, -5.90, 0.9, (6.76, -4.67), 0.7, 0.03),
    # P2 6.10 sign and binocular stand: between the tents, a lookout over the hippo river (flattest free spot
    # within 1.3 m of the water, 2.9 m off the road); 0.7 tall, a little over the jeep
    ('sign_camp', 'signscope', 'camp', 6.76, -6.27, 0.37, (4.75, -7.75), 0.3, 0.02),
]


def ensure_coll(name, parent=None, hide=False):
    c = bpy.data.collections.get(name)
    if not c:
        c = bpy.data.collections.new(name)
        (parent or bpy.data.scenes['Board'].collection).children.link(c)
    if hide:
        c.hide_render = True
        c.hide_viewport = True
    return c


def import_sources():
    """Import every <short>_lo.glb once into PROP_SRC (hidden)."""
    src = ensure_coll(SRC, hide=True)
    for nm in SHORTS:
        if bpy.data.objects.get(nm + '_lo'):
            continue
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=os.path.join(WORK, nm, nm + '_lo.glb'))
        for o in set(bpy.data.objects) - before:
            for c in list(o.users_collection):
                c.objects.unlink(o)
            src.objects.link(o)
    if not bpy.data.objects.get('baobab_lo'):
        src.objects.link(make_baobab())
    return src


def _mat(name, color, rough=0.85, attr=None):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Base Color'].default_value = (*color, 1)
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = 0.0
    if attr:
        vc = nt.nodes.new('ShaderNodeVertexColor')
        vc.layer_name = attr
        nt.links.new(vc.outputs['Color'], bsdf.inputs['Base Color'])
    return m


def _apply(o, keep_name=None):
    """Mesh of o with all modifiers applied (no operators), o and its old mesh removed."""
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
    old = o.data
    bpy.data.objects.remove(o)
    if old.users == 0:
        bpy.data.meshes.remove(old)
    if keep_name:
        me.name = keep_name
    return me


def _tris(me):
    return sum(len(p.vertices) - 2 for p in me.polygons)


def baobab_mesh(name='baobab_lo', seed=3):
    """Baobab geometry (~2k tris): a bottle trunk whose branches spread like roots (skin modifier),
    sparse lumpy leaf clumps at the branch tips. Material 0 bark, 1 leaves. 2.4 tall, trunk 0.95 across."""
    rng = np.random.default_rng(seed)
    scn = bpy.data.scenes['Board']
    verts = [(0, 0, -0.08), (0, 0, 0.30), (0.03, 0.01, 0.75), (0.01, 0.03, 1.15), (0, 0, 1.42)]
    radii = [0.49, 0.45, 0.42, 0.33, 0.22]
    edges = [(0, 1), (1, 2), (2, 3), (3, 4)]
    tips = []
    nb = 7
    for i in range(nb):
        a = 2 * math.pi * i / nb + rng.uniform(-0.25, 0.25)
        root = 4 if i % 2 == 0 else 3
        z0 = verts[root][2]
        L = rng.uniform(0.75, 1.05) * (0.85 if root == 3 else 1.0)
        up = rng.uniform(0.40, 0.70)
        b0 = len(verts)
        r0 = 0.24 if root == 3 else 0.12
        pts = [(math.cos(a) * r0, math.sin(a) * r0, z0 + 0.08),
               (math.cos(a) * L * 0.5, math.sin(a) * L * 0.5, z0 + up * 0.45),
               (math.cos(a + 0.15) * L * 0.8, math.sin(a + 0.15) * L * 0.8, z0 + up * 0.8),
               (math.cos(a + 0.25) * L, math.sin(a + 0.25) * L, z0 + up)]
        verts += pts
        radii += [0.13, 0.085, 0.055, 0.03]
        edges += [(root, b0), (b0, b0 + 1), (b0 + 1, b0 + 2), (b0 + 2, b0 + 3)]
        tips.append(pts[3])
        # a fork off the middle of the branch
        a2 = a - 0.55 if i % 2 else a + 0.55
        f1 = (math.cos(a2) * L * 0.72, math.sin(a2) * L * 0.72, z0 + up * 0.85)
        f2 = (math.cos(a2) * L * 0.9, math.sin(a2) * L * 0.9, z0 + up * 1.05)
        verts += [f1, f2]
        radii += [0.04, 0.025]
        edges += [(b0 + 1, len(verts) - 2), (len(verts) - 2, len(verts) - 1)]
        tips.append(f2)
    me = bpy.data.meshes.new(name + '_skel')
    me.from_pydata(verts, edges, [])
    o = bpy.data.objects.new(name + '_tmp', me)
    scn.collection.objects.link(o)
    sk = o.modifiers.new('skin', 'SKIN')
    sk.use_smooth_shade = True
    sv = me.skin_vertices[0].data
    for i, r in enumerate(radii):
        sv[i].radius = (r, r)
    sv[0].use_root = True
    o.modifiers.new('sub', 'SUBSURF').levels = 2
    trunk = _apply(o)
    # bark: lumpy folds, then down to ~900 tris
    bm = bmesh.new()
    bm.from_mesh(trunk)
    for v in bm.verts:
        n = math.sin(v.co.x * 9.1 + 0.7) * math.cos(v.co.y * 8.3) * math.sin(v.co.z * 6.7 + 1.3)
        fold = math.sin(math.atan2(v.co.y, v.co.x) * 9 + v.co.z * 2.0)
        w = max(0.0, 1.0 - v.co.z / 1.6)
        v.co += v.normal * (0.022 * n + 0.018 * fold * w)
    bm.to_mesh(trunk)
    bm.free()
    tmp = bpy.data.objects.new(name + '_tmp', trunk)
    scn.collection.objects.link(tmp)
    tmp.modifiers.new('dec', 'DECIMATE').ratio = min(1.0, 900 / max(1, _tris(trunk)))
    bark = _apply(tmp, name)
    # leaf clumps: two or three overlapping smooth lumps per tip
    bm = bmesh.new()
    bm.from_mesh(bark)
    for p in bm.faces:
        p.material_index = 0
        p.smooth = True
    for t in tips:
        for j in range(int(rng.integers(1, 3))):
            r = rng.uniform(0.12, 0.18)
            res = bmesh.ops.create_icosphere(bm, subdivisions=2, radius=r)
            off = Vector((rng.uniform(-0.12, 0.12), rng.uniform(-0.12, 0.12), rng.uniform(-0.02, 0.08)))
            for v in res['verts']:
                d = v.co.normalized()
                bump = 1 + 0.18 * math.sin(d.x * 7 + j) * math.sin(d.y * 6) * math.cos(d.z * 5)
                v.co = v.co * bump
                v.co.z *= 0.7
                v.co += Vector(t) + off
            for f in {f for v in res['verts'] for f in v.link_faces}:
                f.material_index = 1
                f.smooth = True
    bm.to_mesh(bark)
    bm.free()
    return bark


def _mix(nt, a, b, fac, blend='MIX'):
    m = nt.nodes.new('ShaderNodeMix')
    m.data_type = 'RGBA'
    m.blend_type = blend
    for sock, val in ((0, fac), (6, a), (7, b)):
        if isinstance(val, (int, float)):
            m.inputs[sock].default_value = val
        elif isinstance(val, tuple):
            m.inputs[sock].default_value = val
        else:
            nt.links.new(val, m.inputs[sock])
    return m.outputs[2]


def _proc_bark(nt, out_color, out_height):
    """Procedural baobab bark: smooth grey-brown skin, faint vertical streaks, soft horizontal wrinkles
    and a few thin fissures (linear albedo about 0.12-0.27, like dry bark)."""
    N = nt.nodes
    tc = N.new('ShaderNodeTexCoord').outputs['Object']
    noise = N.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 4.0
    noise.inputs['Detail'].default_value = 6.0
    nt.links.new(tc, noise.inputs['Vector'])
    stretch = N.new('ShaderNodeMapping')
    stretch.inputs['Scale'].default_value = (6.0, 6.0, 0.8)
    nt.links.new(tc, stretch.inputs['Vector'])
    streak = N.new('ShaderNodeTexNoise')
    streak.inputs['Scale'].default_value = 3.0
    streak.inputs['Detail'].default_value = 3.0
    nt.links.new(stretch.outputs['Vector'], streak.inputs['Vector'])
    wave = N.new('ShaderNodeTexWave')
    wave.wave_type = 'BANDS'
    wave.bands_direction = 'Z'
    wave.inputs['Scale'].default_value = 14.0
    wave.inputs['Distortion'].default_value = 12.0
    wave.inputs['Detail'].default_value = 6.0
    nt.links.new(tc, wave.inputs['Vector'])
    cells = N.new('ShaderNodeMapping')
    cells.inputs['Scale'].default_value = (1.0, 1.0, 0.3)   # long vertical cells
    nt.links.new(tc, cells.inputs['Vector'])
    vor = N.new('ShaderNodeTexVoronoi')
    vor.feature = 'DISTANCE_TO_EDGE'
    vor.inputs['Scale'].default_value = 5.0
    nt.links.new(cells.outputs['Vector'], vor.inputs['Vector'])
    crack = N.new('ShaderNodeMapRange')
    crack.inputs['From Max'].default_value = 0.03
    crack.inputs['To Min'].default_value = 0.55
    nt.links.new(vor.outputs['Distance'], crack.inputs['Value'])
    c = _mix(nt, (0.14, 0.115, 0.10, 1), (0.27, 0.23, 0.20, 1), noise.outputs['Fac'])
    c = _mix(nt, c, streak.outputs['Color'], 0.15, 'MULTIPLY')
    c = _mix(nt, c, wave.outputs['Color'], 0.08, 'MULTIPLY')
    c = _mix(nt, c, crack.outputs['Result'], 1.0, 'MULTIPLY')
    nt.links.new(c, out_color)
    h = N.new('ShaderNodeMath')
    h.operation = 'MULTIPLY_ADD'
    h.inputs[1].default_value = 0.3
    nt.links.new(wave.outputs['Fac'], h.inputs[0])
    nt.links.new(crack.outputs['Result'], h.inputs[2])
    nt.links.new(h.outputs[0], out_height)


def _proc_leaves(nt, out_color, out_height):
    """Procedural leaf clumps: small leaf cells, darker gaps, clump-scale light and dark masses."""
    N = nt.nodes
    tc = N.new('ShaderNodeTexCoord')
    vor = N.new('ShaderNodeTexVoronoi')
    vor.inputs['Scale'].default_value = 60.0
    nt.links.new(tc.outputs['Object'], vor.inputs['Vector'])
    edge = N.new('ShaderNodeTexVoronoi')
    edge.feature = 'DISTANCE_TO_EDGE'
    edge.inputs['Scale'].default_value = 60.0
    nt.links.new(tc.outputs['Object'], edge.inputs['Vector'])
    noise = N.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 8.0
    nt.links.new(tc.outputs['Object'], noise.inputs['Vector'])
    ramp = N.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = (0.07, 0.10, 0.02, 1)
    ramp.color_ramp.elements[1].color = (0.27, 0.31, 0.06, 1)
    mix = N.new('ShaderNodeMath')
    mix.operation = 'MULTIPLY_ADD'
    mix.inputs[1].default_value = 0.5
    nt.links.new(vor.outputs['Color'], mix.inputs[0])
    nt.links.new(noise.outputs['Fac'], mix.inputs[2])
    nt.links.new(mix.outputs[0], ramp.inputs['Fac'])
    gap = N.new('ShaderNodeMapRange')
    gap.inputs['From Max'].default_value = 0.12
    gap.inputs['To Min'].default_value = 0.35
    nt.links.new(edge.outputs['Distance'], gap.inputs['Value'])
    col = N.new('ShaderNodeMix')
    col.data_type = 'RGBA'
    col.blend_type = 'MULTIPLY'
    col.inputs[0].default_value = 1.0
    nt.links.new(ramp.outputs['Color'], col.inputs[6])
    nt.links.new(gap.outputs['Result'], col.inputs[7])
    nt.links.new(col.outputs[2], out_color)
    nt.links.new(gap.outputs['Result'], out_height)


def make_baobab(name='baobab_lo', size=1024):
    """Low-poly baobab with a baked texture set, so it sits with the Hyper3D props (one material,
    basecolor + tangent normal like the M1 props). Textures: models/work/baobab/baobab_{basecolor,normal}.png."""
    scn = bpy.data.scenes['Board']
    me = baobab_mesh(name)
    o = bpy.data.objects.new(name, me)
    scn.collection.objects.link(o)
    # UVs
    for oo in bpy.context.view_layer.objects:
        oo.select_set(False)
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    with bpy.context.temp_override(active_object=o, object=o, selected_objects=[o], selected_editable_objects=[o]):
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.01)
        bpy.ops.object.mode_set(mode='OBJECT')
    out = os.path.join(WORK, 'baobab')
    os.makedirs(out, exist_ok=True)
    imgs = {}
    for kind in ('basecolor', 'normal'):
        im = bpy.data.images.get('baobab_' + kind) or bpy.data.images.new('baobab_' + kind, size, size, alpha=False)
        if kind == 'normal':
            im.colorspace_settings.name = 'Non-Color'
        imgs[kind] = im
    # bake materials: procedural bark / leaves, each with the target image node active
    bake_mats = []
    for i, proc in enumerate((_proc_bark, _proc_leaves)):
        m = bpy.data.materials.new(f'_bake_baobab_{i}')
        m.use_nodes = True
        nt = m.node_tree
        bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
        bump = nt.nodes.new('ShaderNodeBump')
        bump.inputs['Strength'].default_value = 0.6 if i == 0 else 0.8
        bump.inputs['Distance'].default_value = 0.01
        proc(nt, bsdf.inputs['Base Color'], bump.inputs['Height'])
        nt.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
        bsdf.inputs['Roughness'].default_value = 0.9
        tex = nt.nodes.new('ShaderNodeTexImage')
        nt.nodes.active = tex
        bake_mats.append((m, tex))
    # (materials.clear() drops the material_index attribute, so keep and restore it)
    mi = np.zeros(len(me.polygons), dtype=np.int32)
    me.polygons.foreach_get('material_index', mi)
    me.materials.clear()
    for m, _ in bake_mats:
        me.materials.append(m)
    me.polygons.foreach_set('material_index', mi)
    me.update()
    eng = scn.render.engine
    scn.render.engine = 'CYCLES'
    scn.cycles.device = 'CPU'
    scn.cycles.samples = 4
    try:
        for kind, btype in (('basecolor', 'DIFFUSE'), ('normal', 'NORMAL')):
            for _, tex in bake_mats:
                tex.image = imgs[kind]
            with bpy.context.temp_override(active_object=o, object=o, selected_objects=[o], selected_editable_objects=[o]):
                if btype == 'DIFFUSE':
                    bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, margin=8, use_clear=True)
                else:
                    bpy.ops.object.bake(type='NORMAL', normal_space='TANGENT', margin=8, use_clear=True)
            imgs[kind].filepath_raw = os.path.join(out, f'baobab_{kind}.png')
            imgs[kind].file_format = 'PNG'
            imgs[kind].save()
    finally:
        scn.render.engine = eng
    # final material, like the M1 props
    me.materials.clear()
    for m, _ in bake_mats:
        bpy.data.materials.remove(m)
    for p in me.polygons:
        p.material_index = 0
    m = bpy.data.materials.get('MAT_baobab_lo') or bpy.data.materials.new('MAT_baobab_lo')
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        if n.type not in ('BSDF_PRINCIPLED', 'OUTPUT_MATERIAL'):
            nt.nodes.remove(n)
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Roughness'].default_value = 0.88
    bsdf.inputs['Metallic'].default_value = 0.0
    tc = nt.nodes.new('ShaderNodeTexImage')
    tc.image = imgs['basecolor']
    nt.links.new(tc.outputs['Color'], bsdf.inputs['Base Color'])
    tn = nt.nodes.new('ShaderNodeTexImage')
    tn.image = imgs['normal']
    nm = nt.nodes.new('ShaderNodeNormalMap')
    nt.links.new(tn.outputs['Color'], nm.inputs['Color'])
    nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
    me.materials.append(m)
    scn.collection.objects.unlink(o)
    return o


def plate_bvh():
    verts, polys = [], []
    for o in bpy.data.collections['BOARD'].objects:
        if not (o.name.startswith('plate_') and o.name.endswith('_top')):
            continue
        mw, base = o.matrix_world, len(verts)
        verts += [mw @ v.co for v in o.data.vertices]
        polys += [[base + i for i in p.vertices] for p in o.data.polygons]
    return BVHTree.FromPolygons(verts, polys)


def water_bvh():
    verts, polys = [], []
    for o in bpy.data.collections['BOARD'].objects:
        if not o.name.startswith('water_'):
            continue
        mw, base = o.matrix_world, len(verts)
        verts += [mw @ v.co for v in o.data.vertices]
        polys += [[base + i for i in p.vertices] for p in o.data.polygons]
    return BVHTree.FromPolygons(verts, polys) if polys else None


def ground_z(bvh, x, y):
    hit = bvh.ray_cast(Vector((x, y, 50.0)), Vector((0, 0, -1)))
    return hit[0].z if hit[0] is not None else None


def in_water(wbvh, gbvh, x, y):
    if wbvh is None:
        return False
    w = wbvh.ray_cast(Vector((x, y, 50.0)), Vector((0, 0, -1)))
    g = ground_z(gbvh, x, y)
    return w[0] is not None and g is not None and w[0].z > g


def yaw_of(spec_yaw, x, y):
    """Yaw (rad) about Z. A (tx, ty) target turns the prop's -Y front towards that point."""
    if isinstance(spec_yaw, (tuple, list)):
        dx, dy = spec_yaw[0] - x, spec_yaw[1] - y
        return math.atan2(dx, -dy)
    return math.radians(spec_yaw)


def place(spec, gbvh, wbvh, coll):
    name, short, tile, x, y, s, yaw, r, sink = spec
    src = bpy.data.objects[short + '_lo']
    sxy, sz = (s, s) if isinstance(s, (int, float)) else s
    ring = [(x + r * math.cos(a), y + r * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 16, endpoint=False)]
    zs = [ground_z(gbvh, px, py) for px, py in ring + [(x, y)]]
    zs = [z for z in zs if z is not None]
    wet = sum(in_water(wbvh, gbvh, px, py) for px, py in ring + [(x, y)])
    o = bpy.data.objects.get(name)
    if o is None:
        o = bpy.data.objects.new(name, src.data)
        coll.objects.link(o)
    o.data = src.data
    o.location = (x, y, min(zs) - sink)
    o.rotation_euler = (0, 0, yaw_of(yaw, x, y))
    o.scale = (sxy, sxy, sz)
    o['prop'] = short
    o['tile'] = tile
    return o, (max(zs) - min(zs)), wet


def build_props(place_list=None):
    import_sources()
    coll = ensure_coll(COLL)
    gbvh, wbvh = plate_bvh(), water_bvh()
    report = []
    for spec in (place_list or PLACE):
        o, relief, wet = place(spec, gbvh, wbvh, coll)
        report.append((o.name, round(o.location.z, 3), round(relief, 3), wet))
    return report


# ------------------------------------------------------------------------------------------ animal stand-ins
# Animals.tsx HEIGHT (board units); the M1 static animals stand in for the rigged ones (M4) in the renders.
HEIGHT = {'elephant': 0.95, 'giraffe': 1.5, 'lion': 0.45, 'rhino': 0.56, 'leopard': 0.36, 'zebra': 0.5,
          'cheetah': 0.38, 'hippo': 0.42, 'buffalo': 0.5, 'wildebeest': 0.48}
STAGE_SRC, STAGE = 'ANIM_SRC', 'ANIMALS_STAGE'


def stage_animals():
    """Linked duplicates of <sp>_lo.glb (feet at z = 0, facing -Y) on every poi_ / herd_ Empty in POINTS,
    scaled to the app's height. Render stand-ins only: not exported, M4 swaps in the rigged animals."""
    import re
    src = ensure_coll(STAGE_SRC, hide=True)
    for sp in HEIGHT:
        if bpy.data.objects.get(sp + '_lo'):
            continue
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=os.path.join(WORK, sp, sp + '_lo.glb'))
        for o in set(bpy.data.objects) - before:
            for c in list(o.users_collection):
                c.objects.unlink(o)
            src.objects.link(o)
    st = ensure_coll(STAGE)
    for o in list(st.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    made = {}
    for e in sorted(bpy.data.collections['POINTS'].objects, key=lambda o: o.name):
        m = re.match(r'^(poi|herd)_([a-z]+)', e.name)
        if not m or m.group(2) not in HEIGHT:
            continue
        sp = m.group(2)
        s = bpy.data.objects[sp + '_lo']
        z = np.empty(len(s.data.vertices) * 3)
        s.data.vertices.foreach_get('co', z)
        z = z.reshape(-1, 3)[:, 2]
        k = HEIGHT[sp] * e.scale.x / float(z.max() - z.min())
        o = bpy.data.objects.new('stage_' + e.name, s.data)
        st.objects.link(o)
        o.location = e.location
        o.rotation_euler = (0.0, 0.0, e.rotation_euler.z)
        o.scale = (k, k, k)
        made[sp] = made.get(sp, 0) + 1
    return made


# -------------------------------------------------------------------------- P1 extras and the grass tuft
JEEP_H, BALLOON_H, SNARE_H = 0.6, 2.0, 0.3        # board heights (m)
BALLOON_AT = (6.5, 3.0, 5.0)                      # over the wildebeest plain, in the sky of the HOME view
# 方案 2.4: snares turn up at the edges of the rhino and elephant plates. Hints, snapped by snare_spot().
SNARES = [('trap_rhino_1', 'rhino', (-3.9, -1.4)), ('trap_rhino_2', 'rhino', (-1.9, 0.3)),
          ('trap_elephant_1', 'elephant', (-3.3, 6.6))]
GRASS_HAZARD = ('grass_zebra', 'zebra', (-6.0, -5.9))   # 草甸野火: the meadow patch beside the zebras
GOLD = ('#5e4a22', '#b08a3e', '#e2c982')          # tuft root, middle, tip (sRGB)
TUFT_DENSITY = {'zebra': 1.0, 'giraffe': 1.0, 'elephant': 0.9, 'lion': 0.8, 'wildebeest': 0.7,
                'leopard': 0.6, 'hippo': 0.6, 'rhino': 0.25, 'cheetah': 0.25, 'buffalo': 0.15}
SCATTER = 'SCATTER'


def _lin(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]


def _fresh(name):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])
    bsdf.inputs['Roughness'].default_value = 0.85
    bsdf.inputs['Metallic'].default_value = 0.0
    m.use_backface_culling = False
    return m, nt, bsdf


def tuft_materials():
    """MAT_grass_tuft: the vertex colour only (what the glTF carries, COLOR_0). MAT_grass_tuft_scene: the same
    times the object colour, so every placed tuft takes the tint of the ground under it in the renders
    (the app gets the same tint per instance from scatter.bin)."""
    m, nt, bsdf = _fresh('MAT_grass_tuft')
    vc = nt.nodes.new('ShaderNodeVertexColor')
    vc.layer_name = 'Col'
    nt.links.new(vc.outputs['Color'], bsdf.inputs['Base Color'])
    s, nt, bsdf = _fresh('MAT_grass_tuft_scene')
    vc = nt.nodes.new('ShaderNodeVertexColor')
    vc.layer_name = 'Col'
    oi = nt.nodes.new('ShaderNodeObjectInfo')
    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type, mix.blend_type = 'RGBA', 'MULTIPLY'
    mix.inputs['Factor'].default_value = 1.0
    nt.links.new(vc.outputs['Color'], mix.inputs['A'])
    nt.links.new(oi.outputs['Color'], mix.inputs['B'])
    nt.links.new(mix.outputs['Result'], bsdf.inputs['Base Color'])
    return m, s


def make_tuft(name='SM_Grass_tuft', blades=50, seed=3):
    """The Blender low-poly grass tuft (方案 8.1 / 9.4: one ~300-tri tuft, InstancedMesh in the app): 50 curved
    blades of 3 quads, root-to-tip vertex colour 'Col', normals bent upwards so the thin blades light like a
    tuft, origin at the root, about 0.2 m tall. Named SM_Grass_* so the app's wind sway picks it up."""
    import random
    rng = random.Random(seed)
    bm = bmesh.new()
    col = bm.loops.layers.float_color.new('Col')
    root, mid, tip = (Vector(_lin(h)) for h in GOLD)
    for _ in range(blades):
        ang = rng.uniform(0, math.tau)
        lean = rng.uniform(0.15, 0.6)
        h = rng.uniform(0.09, 0.21)
        jit = rng.uniform(0.85, 1.12)
        dx, dy = math.cos(ang), math.sin(ang)
        r0 = rng.uniform(0, 0.055)
        base = Vector((dx * r0, dy * r0, 0))
        side = Vector((-dy, dx, 0))
        rows = []
        for s in range(4):
            t = s / 3
            off = h * (math.sin(lean) * t + 0.22 * t * t)
            p = base + Vector((dx * off, dy * off, h * t * (1 - 0.18 * t * t)))
            w = 0.008 * (1 - 0.9 * t)
            rows.append((bm.verts.new(p - side * w), bm.verts.new(p + side * w), t))
        for k in range(3):
            (a0, b0, t0), (a1, b1, t1) = rows[k], rows[k + 1]
            f = bm.faces.new((a0, b0, b1, a1))
            for loop in f.loops:
                t = t0 if loop.vert in (a0, b0) else t1
                c = root.lerp(mid, min(1.0, t / 0.6)) if t < 0.6 else mid.lerp(tip, (t - 0.6) / 0.4)
                loop[col] = (*(c * jit), 1.0)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    me = bpy.data.meshes.get(name) or bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    up = Vector((0, 0, 1))
    nrm = []
    for p in me.polygons:
        n = (p.normal * 0.35 + up).normalized()
        nrm += [tuple(n)] * len(p.vertices)
    me.normals_split_custom_set(nrm)
    me.materials.clear()
    me.materials.append(tuft_materials()[0])
    o = bpy.data.objects.get(name) or bpy.data.objects.new(name, me)
    o.data = me
    src = ensure_coll(SRC, hide=True)
    if o.name not in src.objects:
        for c in list(o.users_collection):
            c.objects.unlink(o)
        src.objects.link(o)
    return o, len(me.polygons)


def _scaled(short, height):
    s = bpy.data.objects[short + '_lo']
    z = np.empty(len(s.data.vertices) * 3)
    s.data.vertices.foreach_get('co', z)
    z = z.reshape(-1, 3)[:, 2]
    return height / float(z.max() - z.min())


def _put(name, short, tile, loc, yaw, k, coll):
    o = bpy.data.objects.get(name)
    if o is None:
        o = bpy.data.objects.new(name, bpy.data.objects[short + '_lo'].data)
        coll.objects.link(o)
    o.data = bpy.data.objects[short + '_lo'].data
    o.location, o.rotation_euler, o.scale = loc, (0.0, 0.0, yaw), (k, k, k)
    o['prop'], o['tile'] = short, tile
    return o


def animal_mask(v2r, m, pad=0.12):
    """Cells under the animals (poi_ / herd_ Empties in POINTS) and the ground their reactions cover."""
    M = np.zeros(m['Z'].shape, dtype=bool)
    for e in bpy.data.collections['POINTS'].objects:
        kind, _, t = e.name.partition('_')
        t = t.split('_')[0]
        if kind not in ('poi', 'herd') or t not in v2r['ANIMAL']:
            continue
        h, r, reach, mk = v2r['ANIMAL'][t]
        a = e.rotation_euler.z
        f = np.array([math.sin(a), -math.cos(a)])
        r *= e.scale.x
        if kind == 'herd' and t not in v2r['HERD_MOVES']:
            reach = 0.0
        M[v2r['cells_near'](m, v2r['reach_pts'](e.location[:2], f, reach, mk), r + pad)] = True
    return M


def snare_spot(v2r, m, pl, tile, hint, avoid, snap=0.7):
    """Cell near hint on the tile's plate: 0.15-0.6 m in from its edge, 0.55-1.6 m from the road centre,
    clear of props, water, animals; flat."""
    pi = m['plates'].index(f'plate_{tile}_top')
    res = m['res']
    ds = v2r['dist_to'](m['seam'], int(round(0.8 / res)) + 1) * res
    best = None
    for p in v2r['_cands'](m, np.asarray(hint, float), 0.0, snap):
        j, i = v2r['cell_of'](m, p)
        fp = v2r['cells_near'](m, [p], 0.14)
        if np.any(m['P'][fp] != pi) or np.any(m['props'][fp]) or np.any(m['water'][fp]) or np.any(avoid[fp]):
            continue
        if not 0.15 <= ds[j, i] <= 0.6 or m['slope'][j, i] > 0.35:
            continue
        dr = float(np.min(np.linalg.norm(pl['line'] - p, axis=1)))
        if not 0.55 <= dr <= 1.6:
            continue
        sc = abs(ds[j, i] - 0.3) + 0.5 * abs(dr - 0.9) + float(np.linalg.norm(p - np.asarray(hint)))
        if best is None or sc < best[0]:
            best = (sc, p)
    return None if best is None else best[1]


def place_extras(v2r, m, pl):
    """The P1 props not placed yet: the jeep at the camp stop facing down the road, the balloon in the sky,
    the hidden snares (trap_*). Returns a report."""
    import_sources()
    coll = ensure_coll(COLL)
    gbvh = plate_bvh()
    rep = {}
    st = bpy.data.objects['stop_camp']
    o = _put('jeep', 'jeep', 'camp', st.location, st.rotation_euler.z, _scaled('jeep', JEEP_H), coll)
    rep['jeep'] = tuple(round(v, 3) for v in o.location)
    o = _put('balloon', 'balloon', 'camp', BALLOON_AT, math.radians(20), _scaled('balloon', BALLOON_H), coll)
    rep['balloon'] = BALLOON_AT
    avoid = animal_mask(v2r, m)
    k = _scaled('snare', SNARE_H)
    for name, tile, hint in SNARES:
        p = snare_spot(v2r, m, pl, tile, hint, avoid)
        if p is None:
            rep[name] = None
            continue
        z = ground_z(gbvh, p[0], p[1])
        yaw = math.atan2(p[0] - hint[0], -(p[1] - hint[1])) if np.linalg.norm(p - np.asarray(hint)) > 0.05 else 0.0
        _put(name, 'snare', tile, (float(p[0]), float(p[1]), z - 0.01), yaw, k, coll)
        rep[name] = (round(float(p[0]), 2), round(float(p[1]), 2))
        avoid[v2r['cells_near'](m, [p], 0.4)] = True
    return rep


def _tufts_mesh(name, pts, origin):
    """One mesh of several tufts (a clickable meadow patch): the tuft copied to pts (x, y, z, yaw, scale),
    relative to origin (the object's location)."""
    src = bpy.data.objects['SM_Grass_tuft'].data
    bm = bmesh.new()
    ox, oy, oz = origin
    for x, y, z, yaw, s in pts:
        tmp = bmesh.new()
        tmp.from_mesh(src)
        bmesh.ops.transform(tmp, matrix=Matrix.Translation((x - ox, y - oy, z - oz)) @ Matrix.Rotation(yaw, 4, 'Z')
                            @ Matrix.Scale(s, 4), verts=tmp.verts[:])
        me_t = bpy.data.meshes.new('_tmp_tuft')
        tmp.to_mesh(me_t)
        tmp.free()
        bm.from_mesh(me_t)
        bpy.data.meshes.remove(me_t)
    me = bpy.data.meshes.get(name) or bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.clear()
    me.materials.append(bpy.data.materials['MAT_grass_tuft'])
    return me


def scatter_tufts(v2r, m, pl, ti=None, n=260, seed=11, attempts=20000):
    """Grass tufts (linked duplicates of SM_Grass_tuft in SCATTER): rings round the prop bases, a fringe along
    the road edges, then the open grassland by plate density; tinted by the ground colour under each one.
    Off the road, water, seams, steep or snowy ground, the snares and the animals' spots and reactions.
    Also builds grass_zebra, the meadow patch the fire hazard uses. Returns counts."""
    from mathutils.kdtree import KDTree
    import random
    rng = random.Random(seed)
    tuft, tris = make_tuft()
    scene_mat = bpy.data.materials['MAT_grass_tuft_scene']
    ti = ti or v2r['top_index']()
    soil = v2r['Soil'](ti)
    res = m['res']
    ds = v2r['dist_to'](m['seam'], 3) * res
    avoid = animal_mask(v2r, m, pad=0.08)
    for o in bpy.data.collections['PROPS'].objects:
        if o.name.startswith('trap_'):
            avoid[v2r['cells_near'](m, [tuple(o.location[:2])], 0.3)] = True
    kd = KDTree(len(pl['line']))
    for k, (x, y) in enumerate(pl['line']):
        kd.insert((x, y, 0.0), k)
    kd.balance()
    names = [nm[len('plate_'):-len('_top')] for nm in m['plates']]
    mid = np.array(_lin(GOLD[1]))
    placed = []
    grid = {}

    def ok(x, y, spacing=0.17):
        if abs(x) > 9.85 or abs(y) > 9.85:
            return None
        j, i = v2r['cell_of'](m, (x, y))
        if m['P'][j, i] < 0 or m['water'][j, i] or m['miss'][j, i] or ds[j, i] < 0.06 or avoid[j, i]:
            return None
        if m['slope'][j, i] > 0.4 or kd.find((x, y, 0.0))[2] < ROAD_CLEAR:
            return None
        plate = names[m['P'][j, i]]
        if plate == 'leopard' and m['Z'][j, i] > 2.25:
            return None
        gx, gy = int(x // spacing), int(y // spacing)
        for a in (-1, 0, 1):
            for b in (-1, 0, 1):
                for q in grid.get((gx + a, gy + b), ()):
                    if (q[0] - x) ** 2 + (q[1] - y) ** 2 < spacing * spacing:
                        return None
        h = ground_hit_z(ti, x, y)
        if h is None:
            return None
        return plate, h

    def add(x, y, plate, z, s):
        placed.append((x, y, z, rng.uniform(0, math.tau), s, plate))
        grid.setdefault((int(x // 0.17), int(y // 0.17)), []).append((x, y))

    def ground_hit_z(ti_, x, y):
        h = v2r['ground_hit'](ti_, x, y)
        return None if h is None else h[0]

    # the meadow fire patch: 7 tufts in a 0.35 m cluster, one object
    hx, hy = GRASS_HAZARD[2]
    pts = []
    for a in range(7):
        r = 0.0 if a == 0 else rng.uniform(0.12, 0.32)
        ang = a * math.tau / 6 + rng.uniform(-0.3, 0.3)
        x, y = hx + r * math.cos(ang), hy + r * math.sin(ang)
        z = ground_hit_z(ti, x, y)
        if z is not None:
            pts.append((x, y, z - 0.005, rng.uniform(0, math.tau), rng.uniform(0.95, 1.35)))
    coll = ensure_coll(COLL)
    org = (hx, hy, min(p[2] for p in pts))
    me = _tufts_mesh(GRASS_HAZARD[0], pts, org)
    g = bpy.data.objects.get(GRASS_HAZARD[0]) or bpy.data.objects.new(GRASS_HAZARD[0], me)
    g.data = me
    g.location = org
    if g.name not in coll.objects:
        coll.objects.link(g)
    g['prop'], g['tile'] = 'grass', GRASS_HAZARD[1]
    for x, y, _, _, _ in pts:
        grid.setdefault((int(x // 0.17), int(y // 0.17)), []).append((x, y))
    avoid[v2r['cells_near'](m, [(hx, hy)], 0.55)] = True
    # 1. rings round the prop bases (trunk, mound, rock and deck feet)
    for o in bpy.data.collections['PROPS'].objects:
        if o.get('prop') in ('balloon', 'jeep', 'snare', 'grass') or o.type != 'MESH':
            continue
        co = np.array([o.matrix_world @ v.co for v in o.data.vertices])
        z0 = co[:, 2].min()
        low = co[co[:, 2] < z0 + 0.12]
        R = float(np.percentile(np.hypot(low[:, 0] - o.location.x, low[:, 1] - o.location.y), 90))
        k = int(np.clip(round(math.tau * R / 0.45), 3, 7))
        for a in range(k):
            ang = (a + rng.uniform(-0.3, 0.3)) * math.tau / k
            rr = R * rng.uniform(0.92, 1.18) + 0.03
            x, y = o.location.x + rr * math.cos(ang), o.location.y + rr * math.sin(ang)
            got = ok(x, y, 0.14)
            if got:
                add(x, y, got[0], got[1], rng.uniform(0.8, 1.25))
    n_ring = len(placed)
    # 2. fringe along the road edges
    L = pl['line']
    t, nrm = v2r['frames'](L)
    for k in range(0, len(L), 9):
        for sd in (-1, 1):
            j, i = v2r['cell_of'](m, L[k])
            dens = TUFT_DENSITY.get(names[m['P'][j, i]], 0.3) if m['P'][j, i] >= 0 else 0
            if rng.random() > 0.8 * dens:
                continue
            off = sd * rng.uniform(0.47, 0.75)
            x, y = L[k] + nrm[k] * off + t[k] * rng.uniform(-0.15, 0.15)
            got = ok(float(x), float(y))
            if got:
                add(float(x), float(y), got[0], got[1], rng.uniform(0.7, 1.1))
    n_road = len(placed) - n_ring
    # 3. open grassland by plate density
    for _ in range(attempts):
        if len(placed) >= n:
            break
        x, y = rng.uniform(-9.8, 9.8), rng.uniform(-9.8, 9.8)
        j, i = v2r['cell_of'](m, (x, y))
        if m['P'][j, i] < 0 or rng.random() > TUFT_DENSITY.get(names[m['P'][j, i]], 0.3):
            continue
        got = ok(x, y, 0.3)
        if got:
            add(x, y, got[0], got[1], rng.uniform(0.75, 1.3))
    # objects, tinted by the ground colour (soil / tuft middle colour, softened)
    sc = ensure_coll(SCATTER)
    for o in list(sc.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for k, (x, y, z, yaw, s, plate) in enumerate(placed):
        c = soil.at(x, y)
        tint = np.clip(1 + 0.75 * ((np.asarray(c) if c is not None else mid) / mid - 1), 0.45, 1.9)
        o = bpy.data.objects.new(f'tuft_{k:03d}', tuft.data)
        sc.objects.link(o)
        o.location, o.rotation_euler, o.scale = (x, y, z - 0.005), (0, 0, yaw), (s, s, s)
        o.color = (*tint, 1.0)
        o.material_slots[0].link = 'OBJECT'
        o.material_slots[0].material = scene_mat
    gz = bpy.data.objects[GRASS_HAZARD[0]]
    if gz.material_slots:
        gz.material_slots[0].link = 'DATA'
    return dict(tuft_tris=tris, rings=n_ring, road=n_road, open=len(placed) - n_ring - n_road, total=len(placed),
                hazard_tufts=len(pts))


ROAD_CLEAR = 0.44    # tufts start just past the road's feathered edge (ROAD_W / 2 + FEATHER = 0.42)
