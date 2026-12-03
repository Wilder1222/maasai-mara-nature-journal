"""Quality check asked for in M5: the same asset as the Hyper3D original (about 500k triangles, 6144 colour map)
and as the compressed board version (8k-15k triangles, 1024/2048 baked maps), rendered side by side with the same
camera and light, next to the reference picture and the web app's own view.

Run inside the live Blender (Blender MCP):
    ns['v2c'] = runpy.run_path(r'D:\\study\\projects\\maasai-mara\\models\\scripts\\v2_compare.py')
    ns['v2c']['render_work']('elephant')     # animals and props: <x>_hi / <x>_lo from models/work/<file>.blend
    ns['v2c']['render_plate']('hippo')       # plates: the Hyper3D plate placed like the board piece / the board piece

Images go to models/work/compare/<asset>_<orig|low>.png. Only data appended for a render is removed afterwards.
"""
import math
import os
import runpy

import bpy
from mathutils import Matrix, Vector

ROOT = r'D:\study\projects\maasai-mara'
OUT = os.path.join(ROOT, 'models', 'work', 'compare')
SCENE = 'Compare'
SIZE = 900
FOV = math.radians(26)
# asset -> (work .blend, hi object, lo object, view direction from the target to the eye)
WORK = {
    'elephant': ('animal_elephant_01', 'elephant_hi', 'elephant_lo', (-0.86, -0.42, 0.26)),
    'zebra': ('animal_zebra_01', 'zebra_hi', 'zebra_lo', (-0.86, -0.42, 0.26)),
    'lion': ('animal_lion_01', 'lion_hi', 'lion_lo', (-0.86, -0.42, 0.26)),
    'giraffe': ('animal_giraffe_01', 'giraffe_hi', 'giraffe_lo', (-0.86, -0.42, 0.22)),
    'jeep': ('prop_jeep_01', 'jeep_hi', 'jeep_lo', (-0.7, -0.62, 0.38)),
    'tent': ('prop_tent_camp_01', 'tent_hi', 'tent_lo', (-0.62, -0.62, 0.48)),
    'acacia': ('prop_acacia_02', 'acacia_hi', 'acacia_lo', (-0.7, -0.66, 0.3)),
}


def scene():
    sc = bpy.data.scenes.get(SCENE)
    if sc is None:
        sc = bpy.data.scenes.new(SCENE)
        sc.render.engine = 'BLENDER_EEVEE'
        sc.eevee.taa_render_samples = 32
        sc.eevee.use_shadows = True
        sc.view_settings.view_transform = 'AgX'
        sc.render.film_transparent = False
        sc.render.resolution_x = sc.render.resolution_y = SIZE
        sc.render.image_settings.file_format = 'PNG'
        w = bpy.data.worlds.new('CompareWorld')
        w.use_nodes = True
        bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
        bg.inputs['Color'].default_value = (0.93, 0.87, 0.77, 1)
        bg.inputs['Strength'].default_value = 0.65
        sc.world = w
        sun = bpy.data.lights.new('CompareSun', 'SUN')
        sun.energy = 3.2
        sun.color = (1.0, 0.94, 0.85)
        sun.angle = math.radians(9)
        so = bpy.data.objects.new('CompareSun', sun)
        sc.collection.objects.link(so)
        # Key light from the upper left, in front of the subject (like the reference studio shots).
        so.rotation_euler = Vector((-0.55, -0.45, 0.7)).to_track_quat('Z', 'Y').to_euler()
        cam = bpy.data.cameras.new('CompareCam')
        cam.lens_unit = 'FOV'
        cam.angle = FOV
        co = bpy.data.objects.new('CompareCam', cam)
        sc.collection.objects.link(co)
        sc.camera = co
        floor_me = bpy.data.meshes.new('CompareFloor')
        floor_me.from_pydata([(-1, -1, 0), (1, -1, 0), (1, 1, 0), (-1, 1, 0)], [], [(0, 1, 2, 3)])
        fm = bpy.data.materials.new('CompareFloor')
        fm.use_nodes = True
        b = next(n for n in fm.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        b.inputs['Base Color'].default_value = (0.93, 0.87, 0.77, 1)
        b.inputs['Roughness'].default_value = 0.95
        floor_me.materials.append(fm)
        fo = bpy.data.objects.new('CompareFloor', floor_me)
        sc.collection.objects.link(fo)
    return sc


def _bounds(objs):
    pts = [o.matrix_world @ Vector(c) for o in objs if o.type == 'MESH' for c in o.bound_box]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return lo, hi


def frame(sc, objs, view, margin=0.8):
    """Camera along `view` (target -> eye) so the objects' bounding sphere fills the frame; floor under them."""
    lo, hi = _bounds(objs)
    c = (lo + hi) / 2
    r = (hi - lo).length / 2
    d = Vector(view).normalized()
    cam = sc.camera
    cam.location = c + d * (r * margin / math.sin(FOV / 2))
    cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
    cam.data.clip_start = r * 0.02
    cam.data.clip_end = r * 40
    floor = bpy.data.objects['CompareFloor']
    floor.location = (c.x, c.y, lo.z - 0.001 * r)
    floor.scale = (r * 400, r * 400, 1)
    return c, r


def shoot(sc, path):
    win = bpy.context.window
    old = win.scene
    win.scene = sc
    try:
        sc.render.filepath = path
        bpy.ops.render.render(write_still=True)
    finally:
        win.scene = old
    return path


def _new_ids(before):
    out = []
    for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.armatures, bpy.data.actions):
        out += [i for i in coll if i not in before]
    return out


def _snapshot():
    s = set()
    for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.armatures, bpy.data.actions):
        s |= set(coll)
    return s


def _remove(ids):
    """Removes the given datablocks (objects first, then their data); already removed ones are skipped."""
    order = ((bpy.types.Object, bpy.data.objects), (bpy.types.Mesh, bpy.data.meshes), (bpy.types.Armature, bpy.data.armatures),
             (bpy.types.Material, bpy.data.materials), (bpy.types.Image, bpy.data.images), (bpy.types.Action, bpy.data.actions))
    for t, coll in order:
        for x in ids:
            try:
                if isinstance(x, t):
                    coll.remove(x)
            except (ReferenceError, RuntimeError):
                pass


def render_work(asset):
    """Hyper3D original and compressed model of one animal or prop, from its M1 work file (both share one space)."""
    blend, hi, lo, view = WORK[asset]
    sc = scene()
    os.makedirs(OUT, exist_ok=True)
    before = _snapshot()
    with bpy.data.libraries.load(os.path.join(ROOT, 'models', 'work', blend + '.blend'), link=False) as (src, dst):
        dst.objects = [hi, lo]
    ids = _new_ids(before)
    objs = [o for o in ids if isinstance(o, bpy.types.Object)]
    for o in objs:
        o.parent = None if o.parent not in objs else o.parent
        sc.collection.objects.link(o)
        o.hide_render = False
    ob_hi = next(o for o in objs if o.name.startswith(hi))
    ob_lo = next(o for o in objs if o.name.startswith(lo))
    res = {}
    try:
        frame(sc, [ob_hi], view)
        for name, show in (('orig', ob_hi), ('low', ob_lo)):
            for o in objs:
                o.hide_render = o is not show
            res[name] = shoot(sc, os.path.join(OUT, f'{asset}_{name}.png'))
        res['tris'] = {n: sum(len(p.vertices) - 2 for p in o.data.polygons) for n, o in (('orig', ob_hi), ('low', ob_lo))}
        res['maps'] = {n: sorted({f'{t.image.size[0]}' for t in o.active_material.node_tree.nodes if t.type == 'TEX_IMAGE' and t.image})
                       for n, o in (('orig', ob_hi), ('low', ob_lo))}
    finally:
        for o in objs:
            if o.name in sc.collection.objects:
                sc.collection.objects.unlink(o)
        _remove(ids)
    return res


# Board objects that stand on each plate (the props that replace the plate's fused trees, rocks and tents).
PLATE_PROPS = {
    'hippo': ('tent_camp_1', 'tent_camp_2', 'fire_camp', 'flame_camp_static', 'water_hippo'),
    'lion': ('rock_lion',),
    'zebra': ('grass_zebra', 'water_zebra'),
    'elephant': ('tree_elephant_1', 'tree_elephant_2', 'tree_elephant_3', 'tree_elephant_4', 'water_elephant'),
}
PLATE_VIEW = {'hippo': (-0.55, -0.7, 0.62), 'lion': (-0.55, -0.7, 0.62), 'zebra': (-0.55, -0.7, 0.62), 'elephant': (-0.55, -0.7, 0.62)}


def render_plate(pid, view=None):
    """The Hyper3D plate placed where the board piece is (v2_plates.place_matrix) and the board piece itself
    (top, wall, its props, water and scatter), same camera."""
    P = runpy.run_path(os.path.join(ROOT, 'models', 'scripts', 'v2_plates.py'))
    sc = scene()
    os.makedirs(OUT, exist_ok=True)
    win = bpy.context.window
    old = win.scene
    before = _snapshot()
    win.scene = sc
    try:
        src = P['load_src'](pid)
    finally:
        win.scene = old
    src.matrix_world = P['place_matrix'](pid)
    ids = _new_ids(before)
    low = [bpy.data.objects[n] for n in (f'plate_{pid}_top', f'plate_{pid}_wall') + PLATE_PROPS.get(pid, ()) if n in bpy.data.objects]
    top = low[0]
    inv = top.matrix_world.inverted()
    for o in bpy.data.collections['SCATTER'].objects:
        # Only the tufts that stand on this plate's top (the bounding box also covers the neighbours' tabs).
        p = o.matrix_world.translation
        hit, loc, _, _ = top.ray_cast(inv @ (p + Vector((0, 0, 3))), (inv.to_3x3() @ Vector((0, 0, -1))).normalized())
        if hit and abs((top.matrix_world @ loc).z - p.z) < 0.05 and o not in low:
            low.append(o)
    col = bpy.data.collections.new('CMP_low')
    sc.collection.children.link(col)
    for o in low:
        col.objects.link(o)
    # SRC is hidden for renders in the board file, so the original gets its own collection here.
    col_src = bpy.data.collections.new('CMP_orig')
    sc.collection.children.link(col_src)
    col_src.objects.link(src)
    res = {}
    hidden = {o: o.hide_render for o in low}
    v = view or PLATE_VIEW.get(pid, (-0.55, -0.7, 0.62))
    try:
        # Same view direction; each framed on its own bounds (the Hyper3D plate is larger than the piece).
        frame(sc, [src], v)
        src.hide_render = False
        for o in low:
            o.hide_render = True
        res['orig'] = shoot(sc, os.path.join(OUT, f'plate_{pid}_orig.png'))
        frame(sc, low[:2], v)
        src.hide_render = True
        for o in low:
            o.hide_render = hidden[o]
        res['low'] = shoot(sc, os.path.join(OUT, f'plate_{pid}_low.png'))
        res['tris'] = {'orig': sum(len(p.vertices) - 2 for p in src.data.polygons),
                       'low': sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in low[:2])}
    finally:
        for o in low:
            o.hide_render = hidden[o]
        bpy.data.collections.remove(col)
        bpy.data.collections.remove(col_src)
        P['remove_src'](pid)
        _remove(ids)
    return res
