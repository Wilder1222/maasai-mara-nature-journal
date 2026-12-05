"""HD build: the Hyper3D originals (about 500k triangles, 6144 colour map, 2048 normal map) in place of the M1
low-poly meshes (8k-12k triangles, 1024 baked maps) that the web build (public/models, <= 20 MB zip) uses.

The app is the same; `vite --config vite.hd.config.ts` serves hd/models/<file> in place of public/models/<file>
wherever an HD file exists (tools/vite-hd.mjs). This script writes the raw HD glbs (PNG textures, plain geometry)
to models/work/hd/out; tools/hd-pack.mjs then compresses the geometry (meshopt) and turns the textures into
KTX2 UASTC (stays compressed on the GPU: 6144 colour = 50 MB of video memory instead of 200 MB) in hd/models.

It runs in a background Blender, so the live Blender and models/mara_v2_studio.blend are never touched:

    blender -b --factory-startup --python-exit-code 1 -P models/scripts/v2_hd.py -- creature rhino [zebra ...]
    blender -b --factory-startup models/mara_v2_studio.blend --python-exit-code 1 -P models/scripts/v2_hd.py -- props

creature <sp>  rigged M1 creature (models/work/<sp>/<sp>_rigged.glb: armature, skin, Hyper3D clips) + the original
               mesh from the M1 work file (models/work/<asset>.blend, object <sp>_hi: same space as the M1 mesh).
               The skin weights go from the M1 mesh to the original (Data Transfer, nearest face, rest pose),
               then the same clips, names and export settings as v2_animals.py; gazelle and vulture keep their
               500-face far mesh. Saves models/work/hd/<sp>_hd.blend and a check render (compressed | HD | HD posed).
props          the board props (acacia, kopje, termite mounds, tents, campfire, stump, snares, sign, balloon, jeep)
               get the original meshes: each M1 mesh datablock is remapped to its original, so every placed copy
               follows. Night lights (v2_emissive.py rules) are painted again in the originals' UV space and the
               campfire loses its static flame the same way. Exported with v2_export.py's own functions (same
               files, names and loading order), saved as models/mara_v2_hd.blend (a new file).

Materials: the original colour and normal maps; metallic 0 and the M1 roughness (0.85) instead of the Hyper3D
metallic-roughness map (its plastic sheen was taken out of the M1 models on purpose). Names keep the app
contract (src/scene/World.tsx wetKind: MAT_kopje*, MAT_termite*; look.ts: mat_emissive_*).
"""
import json
import math
import os
import runpy
import sys
import time

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ROOT = r'D:\study\projects\maasai-mara'
SCRIPTS = os.path.join(ROOT, 'models', 'scripts')
WORK = os.path.join(ROOT, 'models', 'work')
HDWORK = os.path.join(WORK, 'hd')
RAW = os.path.join(HDWORK, 'out')          # raw HD glbs, same relative paths as public/models
SHOTS = os.path.join(HDWORK, 'shots')
HD_BLEND = os.path.join(ROOT, 'models', 'mara_v2_hd.blend')

# creature -> M1 work file (models/work/<file>.blend holds <sp>_hi and <sp>_lo)
CREATURES = {sp: f'animal_{sp}_01' for sp in (
    'elephant', 'giraffe', 'lion', 'rhino', 'leopard', 'zebra', 'cheetah', 'hippo', 'buffalo', 'wildebeest',
    'crocodile', 'gazelle', 'vulture')}
CREATURES.update({'explorer_f': 'char_explorer_female', 'explorer_m': 'char_explorer_male'})
# board prop -> M1 work file (the acacia on the board is the second generation, solid canopy)
PROPS = {'acacia': 'prop_acacia_02', 'kopje': 'prop_kopje_rocks_01', 'termite': 'prop_termite_mound_01',
         'tent': 'prop_tent_camp_01', 'campfire': 'prop_campfire_01', 'stump': 'prop_stump_sapling_01',
         'snare': 'prop_snare_01', 'signscope': 'prop_sign_scope_01', 'balloon': 'prop_balloon_01',
         'jeep': 'prop_jeep_01'}
# The elephant was the M4 pilot, before v2_animals.CLIPS: its web clips (angry 1.375 s, calm 3.458 s, idle 3.958 s,
# walk 1.042 s) are these catalogue ids of elephant_rigged.glb, the same set as the rhino's.
ELEPHANT_CLIPS = {'elephant': {'idle': 'heavyhooved_000023', 'calm': 'heavyhooved_000007',
                               'angry': 'heavyhooved_000002', 'walk': 'heavyhooved_000013'}}
VIEW = (-0.86, -0.42, 0.26)      # target -> eye for the check renders (the models face -Y)
FOV = math.radians(26)
SHOT_PX = 560


# --- small helpers ----------------------------------------------------------------------------------------

def _tris(o):
    return sum(len(p.vertices) - 2 for p in o.data.polygons)


def _select(objs, active=None):
    vl = bpy.context.view_layer
    vl.update()
    for o in list(vl.objects):
        if o is not None:
            o.select_set(False)
    for o in objs:
        o.select_set(True)
    vl.objects.active = active or (objs[0] if objs else None)


def _apply_modifier(o, name):
    with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o], selected_editable_objects=[o]):
        bpy.ops.object.modifier_apply(modifier=name)


def _limit4(o):
    """4 skin weights per vertex, renormalised (three.js reads JOINTS_0 / WEIGHTS_0 only)."""
    _select([o])
    bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)
    return max(len(v.groups) for v in o.data.vertices)


def append_hi(blend, collection):
    """The <x>_hi object of an M1 work file (mesh, material and its packed images), linked into `collection`."""
    path = os.path.join(WORK, blend + '.blend')
    with bpy.data.libraries.load(path, link=False) as (src, dst):
        dst.objects = [n for n in src.objects if n.endswith('_hi')]
    if len(dst.objects) != 1:
        raise RuntimeError(f'{path}: expected one *_hi object, got {[o.name for o in dst.objects]}')
    o = dst.objects[0]
    o.parent = None
    collection.objects.link(o)
    return o


def hd_material(o, name, roughness=0.85):
    """The original's material: colour and normal maps kept, metallic 0 and a fixed roughness instead of the
    metallic-roughness map. Images renamed <name>_basecolor / _normal (v2_emissive finds 'basecolor')."""
    m = o.data.materials[0]
    m.name = name
    nt = m.node_tree
    b = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    for link in list(nt.links):
        if link.to_node == b and link.to_socket.name in ('Roughness', 'Metallic', 'Specular IOR Level'):
            nt.links.remove(link)
    b.inputs['Roughness'].default_value = roughness
    b.inputs['Metallic'].default_value = 0.0
    for n in list(nt.nodes):
        if n.type in ('SEPARATE_COLOR', 'SEPARATE_RGB'):
            nt.nodes.remove(n)
        elif n.type == 'TEX_IMAGE' and n.image and not n.outputs['Color'].is_linked:
            nt.nodes.remove(n)
    stem = name[4:] if name.startswith('MAT_') else name
    for n in nt.nodes:
        if n.type != 'TEX_IMAGE' or not n.image:
            continue
        to = {l.to_node.type for l in nt.links if l.from_node == n}
        n.image.name = f'{stem}_normal' if 'NORMAL_MAP' in to else f'{stem}_basecolor'
    return m


def _srgb2lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def _lin2srgb(c):
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(np.maximum(c, 0), 1 / 2.4) - 0.055)


def _base_image(mat):
    nt = mat.node_tree
    b = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    links = b.inputs['Base Color'].links
    node = links[0].from_node if links else None
    if node is None or node.type != 'TEX_IMAGE':
        raise RuntimeError(f'{mat.name}: Base Color is not a plain image texture')
    return node


def _pixels(img):
    w, h = img.size
    a = np.empty(w * h * 4, np.float32)
    img.pixels.foreach_get(a)
    return a.reshape(h, w, 4)


def _tri_arrays(me):
    me.calc_loop_triangles()
    n = len(me.loop_triangles)
    tv = np.empty(n * 3, np.int32)
    me.loop_triangles.foreach_get('vertices', tv)
    tl = np.empty(n * 3, np.int32)
    me.loop_triangles.foreach_get('loops', tl)
    co = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get('co', co)
    uv = np.empty(len(me.loops) * 2, np.float32)
    me.uv_layers.active.data.foreach_get('uv', uv)
    tp = np.empty(n, np.int32)
    me.loop_triangles.foreach_get('polygon_index', tp)
    return co.reshape(-1, 3)[tv.reshape(n, 3)], uv.reshape(-1, 2)[tl.reshape(n, 3)], tp


def _sample(px, uv):
    h, w = px.shape[:2]
    x = np.clip((uv[:, 0] % 1.0) * w, 0, w - 1).astype(np.int64)
    y = np.clip((uv[:, 1] % 1.0) * h, 0, h - 1).astype(np.int64)
    return px[y, x, :3]


def match_colour(hi, lo, out_png, samples=40000, seed=5):
    """Gives the original's colour map the colours of the M1 map. The M1 maps were baked from the originals but
    came out darker or lighter per model (the buffalo's is far darker), and the app's per-species albedo
    (Animals.tsx ALBEDO) and look were tuned on them, so the HD map takes their colour: points on the M1 surface
    (M1 UV -> M1 colour) are paired with the nearest point of the original (its UV -> original colour) and a
    gain and offset per linear channel is fitted (two passes, outliers dropped) and applied to the full map.
    Both objects in the same space, no modifiers on hi. Saves out_png and puts it in hi's material."""
    rng = np.random.default_rng(seed)
    lo_tri, lo_uv, _ = _tri_arrays(lo.data)
    area = 0.5 * np.linalg.norm(np.cross(lo_tri[:, 1] - lo_tri[:, 0], lo_tri[:, 2] - lo_tri[:, 0]), axis=1)
    f = rng.choice(len(area), samples, p=area / area.sum())
    r1, r2 = np.sqrt(rng.random(samples)), rng.random(samples)
    w = np.stack([1 - r1, r1 * (1 - r2), r1 * r2], 1).astype(np.float32)
    p = (lo_tri[f] * w[:, :, None]).sum(1)
    uv_lo = (lo_uv[f] * w[:, :, None]).sum(1)
    c_lo = _sample(_pixels(_base_image(lo.active_material).image), uv_lo)
    # nearest point of the original, its triangle and barycentric weights
    dg = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(hi, dg)
    to_hi = hi.matrix_world.inverted() @ lo.matrix_world
    hi_tri, hi_uv, hi_poly = _tri_arrays(hi.data)
    tri_of_poly = {int(pi): i for i, pi in enumerate(hi_poly)}
    q, fi, ok = np.zeros((samples, 3), np.float32), np.zeros(samples, np.int64), np.zeros(samples, bool)
    for i in range(samples):
        loc, _, idx, d = bvh.find_nearest(to_hi @ Vector(p[i]))
        if loc is not None and d < 0.01 and idx in tri_of_poly:
            q[i], fi[i], ok[i] = loc, tri_of_poly[idx], True
    a, b, c = hi_tri[fi, 0], hi_tri[fi, 1], hi_tri[fi, 2]
    v0, v1, v2 = b - a, c - a, q - a
    d00, d01, d11 = (v0 * v0).sum(1), (v0 * v1).sum(1), (v1 * v1).sum(1)
    d20, d21 = (v2 * v0).sum(1), (v2 * v1).sum(1)
    den = np.where(np.abs(d00 * d11 - d01 * d01) < 1e-20, 1e-20, d00 * d11 - d01 * d01)
    bv = (d11 * d20 - d01 * d21) / den
    bw = (d00 * d21 - d01 * d20) / den
    bary = np.stack([1 - bv - bw, bv, bw], 1)
    uv_hi = (hi_uv[fi] * bary[:, :, None]).sum(1)
    node = _base_image(hi.active_material)
    src = node.image
    px = _pixels(src)
    c_hi = _sample(px, uv_hi)
    x, y = _srgb2lin(c_hi[ok]), _srgb2lin(c_lo[ok])
    gain, off, res = [], [], []
    for ch in range(3):
        keep = np.ones(len(x), bool)
        for _ in range(2):
            A = np.stack([x[keep, ch], np.ones(keep.sum())], 1)
            (g, o), *_ = np.linalg.lstsq(A, y[keep, ch], rcond=None)
            r = y[:, ch] - (g * x[:, ch] + o)
            keep = np.abs(r) < 2.5 * r[keep].std()
        g = float(np.clip(g, 0.05, 5.0))
        gain.append(g)
        off.append(float(o))
        res.append(float(np.abs(r[keep]).mean()))
    lin = _srgb2lin(px[:, :, :3])
    for ch in range(3):
        lin[:, :, ch] = lin[:, :, ch] * gain[ch] + off[ch]
    px[:, :, :3] = _lin2srgb(np.clip(lin, 0.0, 1.0))
    del lin
    h, w_ = px.shape[:2]
    img = bpy.data.images.new(os.path.splitext(os.path.basename(out_png))[0], w_, h, alpha=False)
    img.pixels.foreach_set(px.ravel())
    os.makedirs(os.path.dirname(out_png), exist_ok=True)
    img.filepath_raw = out_png
    img.file_format = 'PNG'
    img.save()
    img.colorspace_settings.name = 'sRGB'
    name = src.name
    node.image = img
    if src.users == 0:
        bpy.data.images.remove(src)
    img.name = name
    mean = lambda v: [round(float(t), 3) for t in _lin2srgb(v.mean(0))]
    return {'paired': int(ok.sum()), 'gain': [round(g, 3) for g in gain], 'offset': [round(o, 4) for o in off],
            'residual': [round(r, 4) for r in res], 'mean_srgb_m1': mean(y), 'mean_srgb_original': mean(x),
            'map': out_png}


def fit_error(src, dst, samples=4000):
    """Distance from src's vertices (world) to dst's surface: (mean, 95th percentile, max), in board model units."""
    dg = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(dst, dg)
    inv = dst.matrix_world.inverted()
    verts = src.data.vertices
    step = max(1, len(verts) // samples)
    mw = src.matrix_world
    d = np.array([bvh.find_nearest(inv @ (mw @ verts[i].co))[3] for i in range(0, len(verts), step)])
    return round(float(d.mean()), 5), round(float(np.percentile(d, 95)), 5), round(float(d.max()), 5)


def transfer_weights(lo, hi, arm):
    """Skin weights of the rigged M1 mesh onto the original mesh, both in the rest pose."""
    arm.data.pose_position = 'REST'
    bpy.context.view_layer.update()
    hi.vertex_groups.clear()
    for vg in lo.vertex_groups:
        hi.vertex_groups.new(name=vg.name)
    dt = hi.modifiers.new('hd_weights', 'DATA_TRANSFER')
    dt.object = lo
    dt.use_vert_data = True
    dt.data_types_verts = {'VGROUP_WEIGHTS'}
    dt.vert_mapping = 'POLYINTERP_NEAREST'
    dt.layers_vgroup_select_src = 'ALL'
    dt.layers_vgroup_select_dst = 'NAME'
    dt.mix_mode = 'REPLACE'
    dt.mix_factor = 1.0
    _apply_modifier(hi, dt.name)
    arm.data.pose_position = 'POSE'
    bpy.context.view_layer.update()


# --- check renders ----------------------------------------------------------------------------------------

def shot_scene(sc):
    """EEVEE studio like v2_compare.py: warm grey world, one sun from the upper left, a floor, a camera."""
    eng = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items]
    sc.render.engine = 'BLENDER_EEVEE' if 'BLENDER_EEVEE' in eng else 'BLENDER_EEVEE_NEXT'
    sc.eevee.taa_render_samples = 32
    sc.view_settings.view_transform = 'AgX'
    sc.render.resolution_x = sc.render.resolution_y = SHOT_PX
    sc.render.image_settings.file_format = 'PNG'
    sc.render.fps = 30
    w = sc.world or bpy.data.worlds.new('HDWorld')
    sc.world = w
    w.use_nodes = True
    bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs['Color'].default_value = (0.93, 0.87, 0.77, 1)
    bg.inputs['Strength'].default_value = 0.65
    sun = bpy.data.objects.get('HDSun') or bpy.data.objects.new('HDSun', bpy.data.lights.new('HDSun', 'SUN'))
    if sun.name not in sc.collection.objects:
        sc.collection.objects.link(sun)
    sun.data.energy = 3.2
    sun.data.color = (1.0, 0.94, 0.85)
    sun.data.angle = math.radians(9)
    sun.rotation_euler = Vector((-0.55, -0.45, 0.7)).to_track_quat('Z', 'Y').to_euler()
    cam = bpy.data.objects.get('HDCam') or bpy.data.objects.new('HDCam', bpy.data.cameras.new('HDCam'))
    if cam.name not in sc.collection.objects:
        sc.collection.objects.link(cam)
    cam.data.lens_unit = 'FOV'
    cam.data.angle = FOV
    sc.camera = cam
    floor = bpy.data.objects.get('HDFloor')
    if floor is None:
        me = bpy.data.meshes.new('HDFloor')
        me.from_pydata([(-1, -1, 0), (1, -1, 0), (1, 1, 0), (-1, 1, 0)], [], [(0, 1, 2, 3)])
        fm = bpy.data.materials.new('HDFloor')
        fm.use_nodes = True
        b = next(n for n in fm.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        b.inputs['Base Color'].default_value = (0.93, 0.87, 0.77, 1)
        b.inputs['Roughness'].default_value = 0.95
        me.materials.append(fm)
        floor = bpy.data.objects.new('HDFloor', me)
    if floor.name not in sc.collection.objects:
        sc.collection.objects.link(floor)
    return sc


def bounds(objs):
    pts = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    return Vector([min(p[i] for p in pts) for i in range(3)]), Vector([max(p[i] for p in pts) for i in range(3)])


def head_box(objs):
    """Close-up region: the front of a long creature (faces -Y), the top of an upright one."""
    lo, hi = bounds(objs)
    size = hi - lo
    if size.z > size.y:
        return Vector((lo.x, lo.y, hi.z - 0.3 * size.z)), hi
    return Vector((lo.x, lo.y, lo.z + 0.35 * size.z)), Vector((hi.x, lo.y + 0.38 * size.y, hi.z))


def frame(sc, objs, view=VIEW, margin=0.95, box=None):
    lo, hi = box or bounds(objs)
    c, r = (lo + hi) / 2, (hi - lo).length / 2
    d = Vector(view).normalized()
    cam = sc.camera
    cam.location = c + d * (r * margin / math.sin(FOV / 2))
    cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
    cam.data.clip_start, cam.data.clip_end = r * 0.02, r * 40
    floor = bpy.data.objects['HDFloor']
    flo, fhi = bounds(objs)
    big = max(r, (fhi - flo).length / 2) * 400
    floor.location = (c.x, c.y, flo.z - 0.001 * r)
    floor.scale = (big, big, 1)
    cam.data.clip_end = big


def shoot(sc, path):
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True, scene=sc.name)
    return path


def sheet(paths, out):
    """Side-by-side strip of equally sized PNG renders (Blender's own image IO, no extra Python packages)."""
    tiles = []
    for p in paths:
        im = bpy.data.images.load(p)
        w, h = im.size
        px = np.empty(w * h * 4, np.float32)
        im.pixels.foreach_get(px)
        tiles.append(px.reshape(h, w, 4))
        bpy.data.images.remove(im)
    strip = np.concatenate(tiles, axis=1)
    im = bpy.data.images.new('_hd_sheet', strip.shape[1], strip.shape[0], alpha=True)
    im.pixels.foreach_set(strip.ravel())
    im.filepath_raw = out
    im.file_format = 'PNG'
    im.save()
    bpy.data.images.remove(im)
    for p in paths:
        os.remove(p)
    return out


# --- creatures --------------------------------------------------------------------------------------------

def creature(sp):
    """HD creature: rigged M1 armature and clips driving the original mesh. Writes RAW/animals/<sp>.glb."""
    t0 = time.time()
    A = runpy.run_path(os.path.join(SCRIPTS, 'v2_animals.py'))
    picks = {**ELEPHANT_CLIPS, **A['CLIPS']}[sp]
    bpy.ops.wm.read_homefile(use_empty=True)
    sc = bpy.context.scene
    sc.name = 'HD'
    sc.render.fps = 30
    col = bpy.data.collections.new(f'HD_{sp}')
    sc.collection.children.link(col)
    bpy.context.view_layer.active_layer_collection = bpy.context.view_layer.layer_collection.children[col.name]

    # 1. The rigged M1 creature, cleaned like v2_animals.process (same clips and NLA tracks).
    before_o, before_a = set(bpy.data.objects), set(bpy.data.actions)
    bpy.ops.import_scene.gltf(filepath=os.path.join(WORK, sp, f'{sp}_rigged.glb'))
    new = [o for o in bpy.data.objects if o not in before_o]
    acts = [a for a in bpy.data.actions if a not in before_a]
    arm = next(o for o in new if o.type == 'ARMATURE')
    skinned = [o for o in new if o.type == 'MESH' and o.vertex_groups and any(m.type == 'ARMATURE' for m in o.modifiers)]
    for o in new:
        if o.type == 'MESH' and o not in skinned:
            me = o.data
            bpy.data.objects.remove(o, do_unlink=True)
            if me.users == 0:
                bpy.data.meshes.remove(me)
    lo = max(skinned, key=lambda o: len(o.data.polygons))
    by_id = {A['_base'](a.name): a for a in acts}
    keep = {}
    for clip, aid in picks.items():
        if aid in by_id:
            a = by_id[aid]
            a.name = f'{sp}_{clip}'
            a.use_fake_user = False
            keep[clip] = a
    missing = [c for c in picks if c not in keep]
    for a in acts:
        if a not in keep.values():
            bpy.data.actions.remove(a)
    ad = arm.animation_data or arm.animation_data_create()
    for t in list(ad.nla_tracks):
        ad.nla_tracks.remove(t)
    for clip, a in keep.items():
        tr = ad.nla_tracks.new()
        tr.name = a.name
        st = tr.strips.new(a.name, int(a.frame_range[0]), a)
        st.name = a.name
        tr.mute = True
    ad.action = keep.get('idle') or next(iter(keep.values()))
    _limit4(lo)

    # 2. The original mesh (already in the M1 mesh's space), checked against it.
    hi = append_hi(CREATURES[sp], col)
    hi.matrix_world = lo.matrix_world.copy()     # both meshes' own coordinates are the M1 space
    arm.data.pose_position = 'REST'
    bpy.context.view_layer.update()
    fit = fit_error(lo, hi)
    if fit[0] > 0.01:
        raise RuntimeError(f'{sp}: the original does not sit on the M1 mesh (mean distance {fit[0]})')

    # 3. Material (the M1 colours on the original map), skin weights, armature.
    rough = next((n.inputs['Roughness'].default_value for n in lo.active_material.node_tree.nodes
                  if n.type == 'BSDF_PRINCIPLED'), 0.85) if lo.active_material else 0.85
    hd_material(hi, f'MAT_{sp}_hd', rough)
    colour = match_colour(hi, lo, os.path.join(HDWORK, 'maps', f'{sp}_hd_basecolor.png'))
    transfer_weights(lo, hi, arm)
    maxw = _limit4(hi)
    mw = hi.matrix_world.copy()
    hi.parent = arm
    hi.matrix_world = mw
    mod = hi.modifiers.new('Armature', 'ARMATURE')
    mod.object = arm
    parts = [hi]
    if sp in A['LOD']:
        lod = A['_make_lod'](lo, col, A['LOD'][sp], f'{sp}_lod')
        _limit4(lod)
        parts.append(lod)
    lo_me = lo.data
    bpy.data.objects.remove(lo, do_unlink=True)
    if lo_me.users == 0:
        bpy.data.meshes.remove(lo_me)
    hi.name = hi.data.name = f'{sp}_body'
    arm.name = f'{sp}_rig'
    dropped = A['_drop_channels'](arm, keep.values(), A['DROP'].get(sp))

    # 4. Export (v2_animals.process settings).
    raw = os.path.join(RAW, 'animals', f'{sp}.glb')
    os.makedirs(os.path.dirname(raw), exist_ok=True)
    _select([arm] + parts, arm)
    bpy.ops.export_scene.gltf(filepath=raw, export_format='GLB', use_selection=True, use_active_scene=True,
                              export_apply=False, export_animations=True, export_animation_mode='ACTIONS',
                              export_anim_single_armature=False, export_skins=True, export_influence_nb=4,
                              export_morph=False, export_yup=True, export_texcoords=True, export_normals=True,
                              export_tangents=False, export_cameras=False, export_lights=False)
    t_export = time.time()

    # 5. Check render: compressed (M1 mesh, 1024 maps) | HD rest pose | HD in the middle of its angry/point clip.
    os.makedirs(SHOTS, exist_ok=True)
    shot_scene(sc)
    with bpy.data.libraries.load(os.path.join(WORK, CREATURES[sp] + '.blend'), link=False) as (src, dst):
        dst.objects = [n for n in src.objects if n.endswith('_lo')]
    ref = dst.objects[0]
    ref.parent = None
    sc.collection.objects.link(ref)
    arm.data.pose_position = 'REST'
    bpy.context.view_layer.update()
    shots = []
    for view, box in (('full', None), ('head', head_box([hi]))):
        frame(sc, [hi], box=box)
        for name, show in (('low', [ref]), ('hd', parts[:1])):
            for o in [ref] + parts:
                o.hide_render = o not in show
            shots.append(shoot(sc, os.path.join(SHOTS, f'_{sp}_{view}_{name}.png')))
    frame(sc, [hi])
    arm.data.pose_position = 'POSE'
    pose = keep.get('angry') or keep.get('point') or keep.get('run') or keep.get('walk')
    if pose is not None:
        ad.action = pose
        f0, f1 = pose.frame_range
        sc.frame_set(int(f0 + (f1 - f0) * 0.45))
        shots.append(shoot(sc, os.path.join(SHOTS, f'_{sp}_pose.png')))
        ad.action = keep.get('idle') or next(iter(keep.values()))
        sc.frame_set(1)
    check = sheet(shots, os.path.join(SHOTS, f'creature_{sp}.png'))
    bpy.data.objects.remove(ref, do_unlink=True)
    for o in parts:
        o.hide_render = False

    os.makedirs(HDWORK, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HDWORK, f'{sp}_hd.blend'), compress=False)
    imgs = sorted({(n.image.name, tuple(n.image.size)) for m in hi.data.materials if m and m.use_nodes
                   for n in m.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image})
    return dict(sp=sp, tris=[_tris(p) for p in parts], verts=len(hi.data.vertices), bones=len(arm.data.bones),
                clips={c: round(a.frame_range[1] - a.frame_range[0], 1) for c, a in keep.items()}, missing=missing,
                fit_mean_p95_max=fit, colour=colour, max_weights=maxw, dropped_curves=dropped, images=imgs,
                height=round(hi.dimensions.z, 3), raw=raw, raw_mb=round(os.path.getsize(raw) / 1048576, 1),
                check=check, s_export=round(t_export - t0, 1), s_total=round(time.time() - t0, 1))


# --- board props ------------------------------------------------------------------------------------------

def _export_bg(sc, path, objs):
    """v2_export._export for a background Blender (no window to switch scenes): same exporter settings."""
    vl = sc.view_layers[0]
    try:
        with bpy.context.temp_override(scene=sc, view_layer=vl):
            vl.update()
            for o in vl.objects:
                o.select_set(False, view_layer=vl)
            for o in objs:
                o.hide_set(False, view_layer=vl)
                o.select_set(True, view_layer=vl)
                ca = getattr(o.data, 'color_attributes', None)
                if ca is not None and len(ca) and ca.render_color_index < 0:
                    ca.render_color_index = ca.active_color_index = 0
            os.makedirs(os.path.dirname(path), exist_ok=True)
            bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, use_active_scene=True,
                                      export_apply=True, export_animations=False, export_skins=False, export_morph=False,
                                      export_yup=True, export_texcoords=True, export_normals=True, export_tangents=False,
                                      export_attributes=True, export_vertex_color='ACTIVE', export_extras=False,
                                      export_cameras=False, export_lights=False, export_image_format='AUTO',
                                      export_materials='EXPORT')
    finally:
        X['_clear'](sc)
    return path


def _keep_raw(raw, out, tex):
    """In place of v2_export.pack: the raw glb (original texture sizes) goes to RAW; tools/hd-pack.mjs packs it."""
    os.makedirs(os.path.dirname(out), exist_ok=True)
    os.replace(raw, out)
    return {'out': os.path.relpath(out, RAW).replace('\\', '/'), 'mb': round(os.path.getsize(out) / 1048576, 1)}


X = {}      # v2_export.py globals, patched for the HD export (see board_props)


def board_props(emission_px=2048):
    """Original meshes for the board props in models/mara_v2_studio.blend, saved as models/mara_v2_hd.blend."""
    import bmesh
    t0 = time.time()
    if not bpy.data.filepath.lower().endswith('mara_v2_studio.blend'):
        raise RuntimeError('open models/mara_v2_studio.blend first (blender -b ... mara_v2_studio.blend -P v2_hd.py -- props)')
    # From here on a save can only go to the HD file: the studio file stays as it is.
    bpy.ops.wm.save_as_mainfile(filepath=HD_BLEND, compress=False)
    board = bpy.data.scenes['Board']
    hold = bpy.data.collections.get('HD_SRC') or bpy.data.collections.new('HD_SRC')
    if hold.name not in bpy.context.scene.collection.children:
        bpy.context.scene.collection.children.link(hold)      # in a scene, so fit_error can evaluate it
    rep = {'props': {}, 'scene': bpy.context.scene.name}
    for short, blend in PROPS.items():
        lo = bpy.data.objects[f'{short}_lo']
        lo_me = lo.data
        hi = append_hi(blend, hold)
        hi.matrix_world = lo.matrix_world.copy()
        fit = fit_error(lo, hi)
        if fit[0] > 0.01:
            raise RuntimeError(f'{short}: the original does not sit on the M1 mesh (mean distance {fit[0]})')
        rough = next((n.inputs['Roughness'].default_value for n in lo_me.materials[0].node_tree.nodes
                      if n.type == 'BSDF_PRINCIPLED'), 0.85)
        hd_material(hi, f'MAT_{short}_hd', rough)
        colour = match_colour(hi, lo, os.path.join(HDWORK, 'maps', f'{short}_hd_basecolor.png'))
        hi.data.name = f'{short}_hd'
        users = [o.name for o in bpy.data.objects if o.data == lo_me]
        lo_me.user_remap(hi.data)           # every placed copy (and the PROP_SRC object) now shows the original
        bpy.data.objects.remove(hi, do_unlink=True)
        rep['props'][short] = {'fit_mean_p95_max': fit, 'colour': colour, 'tris': len(lo.data.polygons), 'objects': users}
    bpy.context.scene.collection.children.unlink(hold)
    bpy.data.collections.remove(hold)

    # Night lights and the campfire, as v2_emissive.py did for the M1 meshes, on the originals.
    E = runpy.run_path(os.path.join(SCRIPTS, 'v2_emissive.py'))
    for g in (E['emission_map'].__globals__,):
        base_px = g['_basecolor_px']
        g['_basecolor_px'] = lambda mat, f=base_px: f(bpy.data.materials.get(mat.name.replace('_lo', '_hd')) or mat)
        g['PROPS'] = {p: (objs, m.replace('_lo', '_hd')) for p, (objs, m) in g['PROPS'].items()}
    fire = bpy.data.objects['fire_camp']
    web = bpy.data.objects['campfire_lo'].data.copy()
    web.name = 'campfire_web_hd'
    fire.data = web
    flame = E['flame_faces'](web)
    bm = bmesh.new()
    bm.from_mesh(web)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if flame[f.index]], context='FACES')
    bm.to_mesh(web)
    bm.free()
    web.update()
    rep['campfire'] = {'flame_faces': int(flame.sum()), 'hearth': E['campfire_finish']()}
    for prop in E['PROPS']:
        old = bpy.data.materials.get(f'mat_emissive_{prop}')
        if old is not None:
            old.name = f'mat_emissive_{prop}_m1'
        img, share = E['emission_map'](prop, emission_px)
        E['material'](prop)
        rep[f'lights_{prop}'] = {'image': img.name, 'px': emission_px, 'lit': round(share, 4)}
    bpy.ops.wm.save_as_mainfile(filepath=HD_BLEND, compress=False)

    # Export with v2_export.py's own functions: same files, objects and names; raw glbs go to RAW.
    ns = runpy.run_path(os.path.join(SCRIPTS, 'v2_export.py'))
    g = ns['export_props'].__globals__
    X.update(g)
    g.update(OUT=RAW, WORK=os.path.join(HDWORK, 'export'), _export=_export_bg, pack=_keep_raw)
    rep['export'] = {'props': g['export_props'](), 'jeep': g['export_jeep']()}
    rep['s'] = round(time.time() - t0, 1)
    return rep


def board_plates():
    """The 10 plates and road_and_water.glb with their maps at full size, lossless until tools/hd-pack.mjs (the
    web build cuts the plate normal maps to 1024 and the road and wall maps to 1024 / 512, then WebP / ETC1S).
    The plate tops are the board's own rebuilt pieces (v2_plates.py fits each Hyper3D plate into its puzzle
    piece), not a Hyper3D original, so their geometry stays. Run on models/mara_v2_hd.blend."""
    t0 = time.time()
    if not bpy.data.filepath.lower().endswith('mara_v2_hd.blend'):
        raise RuntimeError('open models/mara_v2_hd.blend first')
    ns = runpy.run_path(os.path.join(SCRIPTS, 'v2_export.py'))
    g = ns['export_plate'].__globals__
    X.update(g)
    g.update(OUT=RAW, WORK=os.path.join(HDWORK, 'export'), _export=_export_bg, pack=_keep_raw)
    rep = {'plates': [g['export_plate'](t) for t in g['PLATES']], 'road_and_water': g['export_road_water']()}
    rep['s'] = round(time.time() - t0, 1)
    return rep


def _report(name, data):
    os.makedirs(HDWORK, exist_ok=True)
    path = os.path.join(HDWORK, f'_report_{name}.json')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=1, ensure_ascii=False, default=str)
    print('HD_REPORT', path)
    print(json.dumps(data, ensure_ascii=False, default=str))


def main(argv):
    if not argv:
        raise SystemExit(__doc__)
    cmd, args = argv[0], argv[1:]
    if cmd == 'creature':
        for sp in args or list(CREATURES):
            try:
                _report(f'creature_{sp}', creature(sp))
            except Exception as e:      # keep going with the next creature; the report says what failed
                import traceback
                traceback.print_exc()
                _report(f'creature_{sp}', {'sp': sp, 'error': repr(e)})
    elif cmd == 'props':
        _report('props', board_props())
    elif cmd == 'plates':
        _report('plates', board_plates())
    else:
        raise SystemExit(f'unknown command {cmd!r}')


if __name__ == '__main__':
    main(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
