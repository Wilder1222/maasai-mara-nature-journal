"""M4: rigged Hyper3D creatures -> web glbs with 4 named clips.

Run inside the live Blender (Blender MCP):
    ns['v2a'] = runpy.run_path(r'D:\\study\\projects\\maasai-mara\\models\\scripts\\v2_animals.py')
    ns['v2a']['process']('rhino')          # import, clean, keep 4 clips, export models/work/rhino/rhino_web_raw.glb
    ns['v2a']['pack']('rhino')             # -> public/models/animals/rhino.glb
    ns['v2a']['clip_sheet']('rhino')       # one render per clip -> models/work/shots

Source: models/work/<sp>/<sp>_rigged.glb from Hyper3D rodin_generate_rigging (uploaded <sp>_lo.glb, so the skin
sits on the M1 low-poly mesh). Each creature lives in its own collection RIG_<sp> in the scene 'Rig', away from
the board. Clip names follow src/scene/Animals.tsx findClips (idle / calm / angry / walk); creatures that are not
tapped (gazelle, vulture, explorers) keep the clips their role needs. Same export as the elephant pilot: ACTIONS
mode, 4 influences per vertex, no extra helper meshes; textures are resized and turned into WebP and the
geometry meshopt-compressed afterwards by glTF-Transform (pack()).
"""
import math
import os
import re
import subprocess

import bpy
from mathutils import Vector

ROOT = r'D:\study\projects\maasai-mara'
WORK = os.path.join(ROOT, 'models', 'work')
OUT = os.path.join(ROOT, 'public', 'models', 'animals')
SHOTS = os.path.join(WORK, 'shots')
SCENE = 'Rig'

H = 'heavyhooved_0000'
L = 'leanhooved_0000'
C = 'canine_0000'
# clip name -> Hyper3D animation id, chosen from the catalogue against 方案 2.3 (calm tap, angry triple tap) and
# the motions Animals.tsx MOVES plays with them.
CLIPS = {
    'rhino': {'idle': H + '23', 'calm': H + '07', 'angry': H + '02', 'walk': H + '13'},
    'hippo': {'idle': H + '23', 'calm': H + '07', 'angry': H + '19', 'walk': H + '13'},   # 25 (rearing) tears the jaw
    'buffalo': {'idle': H + '23', 'calm': H + '07', 'angry': H + '01', 'walk': H + '13'},
    'giraffe': {'idle': L + '14', 'calm': L + '07', 'angry': L + '06', 'walk': L + '13'},
    'zebra': {'idle': L + '14', 'calm': L + '01', 'angry': L + '00', 'walk': L + '13'},
    'wildebeest': {'idle': L + '14', 'calm': L + '07', 'angry': L + '02', 'walk': L + '13'},
    'gazelle': {'idle': L + '14', 'calm': L + '07', 'walk': L + '13', 'run': L + '05'},
    'lion': {'idle': C + '01', 'calm': C + '08', 'angry': C + '14', 'walk': C + '07'},
    # canine 20 (jump run) carries ~8 m of root motion even with in_place: not usable for a reaction
    'leopard': {'idle': C + '01', 'calm': C + '08', 'angry': C + '14', 'walk': C + '07'},
    'cheetah': {'idle': C + '01', 'calm': C + '08', 'angry': C + '33', 'walk': C + '07'},
    'crocodile': {'idle': 'lizard_000001', 'calm': 'lizard_000012', 'angry': 'lizard_000000', 'walk': 'lizard_000003'},
    'vulture': {'idle': 'bird_000004', 'walk': 'bird_000006', 'fly': 'bird_000001', 'glide': 'bird_000002'},
    'explorer_m': {'idle': 'human_000093', 'calm': 'human_000025', 'point': 'human_000041', 'walk': 'human_000089'},
    'explorer_f': {'idle': 'human_000093', 'calm': 'human_000025', 'point': 'human_000041', 'walk': 'human_000089'},
}
NORMAL_PX = 512      # normal map size (colour stays 1024): same as the elephant pilot
# Bone channels taken out of every clip before export, so those bones keep their bind pose. The explorers were
# modelled holding things: in the bind pose explorer_f holds her camera in both hands, with the bag strap over her
# shoulder, and explorer_m's backpack sits on his shoulders. The catalogue clips swing the arms through them
# (camera, strap and backpack tore and smeared), so their arms stay put while legs, spine and head move.
DROP = {
    'explorer_f': r'^(Left|Right)(Shoulder|Arm|ForeArm|Hand)',
    'explorer_m': r'^(Left|Right)(Shoulder|Arm|ForeArm|Hand)',
}
# Far-view meshes (target triangles), bound to the same armature and sharing the body's material: one skeleton
# and one texture set drive both, and the app shows <sp>_lod instead of <sp>_body far from the camera
# (方案 P2: gazelle and vulture LODs of about 500 faces).
LOD = {'gazelle': 500, 'vulture': 500}


def _fcurves(action):
    """(owner, fcurve) pairs of an action. Blender 5 keeps the f-curves of a layered action in channel bags;
    owner.fcurves.remove(fc) deletes one."""
    out = []
    for layer in getattr(action, 'layers', []):
        for st in layer.strips:
            for cb in st.channelbags:
                out.extend((cb, fc) for fc in cb.fcurves)
    if not out and hasattr(action, 'fcurves'):
        out = [(action, fc) for fc in action.fcurves]
    return out


def _drop_channels(arm, actions, pattern):
    """Delete the f-curves of the bones matching `pattern` and put those bones in their rest pose (so a sampled
    export bakes the rest pose, not whatever pose another clip left). Returns the number of curves removed."""
    if not pattern:
        return 0
    rx = re.compile(pattern)
    n = 0
    for a in actions:
        for owner, fc in _fcurves(a):
            m = re.match(r'pose\.bones\["([^"]+)"\]', fc.data_path)
            if m and rx.match(m.group(1)):
                owner.fcurves.remove(fc)
                n += 1
    for pb in arm.pose.bones:
        if rx.match(pb.name):
            pb.location = (0, 0, 0)
            pb.rotation_quaternion = (1, 0, 0, 0)
            pb.rotation_euler = (0, 0, 0)
            pb.scale = (1, 1, 1)
    return n


def _make_lod(mesh, col, tris, name):
    """A far-view copy of the skinned body: Collapse decimation to about `tris` triangles, symmetric left/right
    (the creature faces -Y). Vertex groups follow the collapse; same material, armature and parent."""
    lod = mesh.copy()
    lod.data = mesh.data.copy()
    lod.name = lod.data.name = name
    col.objects.link(lod)
    n0 = sum(len(p.vertices) - 2 for p in lod.data.polygons)
    dec = lod.modifiers.new('lod', 'DECIMATE')
    dec.decimate_type = 'COLLAPSE'
    dec.ratio = min(1.0, tris / max(1, n0))
    dec.use_collapse_triangulate = True
    dec.use_symmetry = True
    dec.symmetry_axis = 'X'
    with bpy.context.temp_override(object=lod, active_object=lod, selected_objects=[lod], selected_editable_objects=[lod]):
        bpy.ops.object.modifier_move_to_index(modifier='lod', index=0)
        bpy.ops.object.modifier_apply(modifier='lod')
    return lod


def rig_scene():
    sc = bpy.data.scenes.get(SCENE) or bpy.data.scenes.new(SCENE)
    sc.render.engine = 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in [
        e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items] else 'BLENDER_EEVEE'
    sc.render.fps = 30
    return sc


def _base(name):
    """heavyhooved_000023.002 -> heavyhooved_000023"""
    return name.split('.')[0]


def clear(sp):
    """Remove an earlier import of sp (collection, objects, its meshes, armature and actions)."""
    col = bpy.data.collections.get(f'RIG_{sp}')
    if not col:
        return
    for o in list(col.objects):
        data = o.data
        if o.animation_data and o.animation_data.action:
            o.animation_data.action = None
        bpy.data.objects.remove(o, do_unlink=True)
        if data is not None and data.users == 0:
            if isinstance(data, bpy.types.Mesh):
                bpy.data.meshes.remove(data)
            elif isinstance(data, bpy.types.Armature):
                bpy.data.armatures.remove(data)
    for a in list(bpy.data.actions):
        if a.get('rig_sp') == sp:
            bpy.data.actions.remove(a)
    bpy.data.collections.remove(col)


def process(sp, picks=None):
    """Import <sp>_rigged.glb into RIG_<sp>, drop helper meshes and unused clips, rename the kept clips,
    4 weights per vertex, export <sp>_web_raw.glb. Returns a report."""
    picks = picks or CLIPS[sp]
    sc = rig_scene()
    bpy.context.window.scene = sc
    clear(sp)
    col = bpy.data.collections.new(f'RIG_{sp}')
    sc.collection.children.link(col)
    bpy.context.view_layer.active_layer_collection = bpy.context.view_layer.layer_collection.children[col.name]
    before_o, before_a = set(bpy.data.objects), set(bpy.data.actions)
    bpy.ops.import_scene.gltf(filepath=os.path.join(WORK, sp, f'{sp}_rigged.glb'))
    new = [o for o in bpy.data.objects if o not in before_o]
    acts = [a for a in bpy.data.actions if a not in before_a]
    arm = next(o for o in new if o.type == 'ARMATURE')
    skinned = [o for o in new if o.type == 'MESH' and o.vertex_groups and
               any(m.type == 'ARMATURE' for m in o.modifiers)]
    # Hyper3D adds a small bone-display sphere (no skin): not part of the animal
    for o in new:
        if o.type == 'MESH' and o not in skinned:
            me = o.data
            bpy.data.objects.remove(o, do_unlink=True)
            if me.users == 0:
                bpy.data.meshes.remove(me)
    mesh = max(skinned, key=lambda o: len(o.data.polygons))
    by_id = {_base(a.name): a for a in acts}
    missing = [k for k, v in picks.items() if v not in by_id]
    keep = {}
    for clip, aid in picks.items():
        if aid in by_id:
            a = by_id[aid]
            a.name = f'{sp}_{clip}'
            a['rig_sp'] = sp
            a.use_fake_user = False
            keep[clip] = a
    for a in acts:
        if a not in keep.values():
            bpy.data.actions.remove(a)
    # the exporter (ACTIONS mode) takes every action the armature can play; tie each to it with an NLA strip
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
    # 4 skin weights per vertex, renormalised (three.js reads JOINTS_0 / WEIGHTS_0 only)
    bpy.ops.object.select_all(action='DESELECT')
    mesh.select_set(True)
    bpy.context.view_layer.objects.active = mesh
    maxw0 = max(len(v.groups) for v in mesh.data.vertices)
    bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)
    maxw = max(len(v.groups) for v in mesh.data.vertices)
    mesh.name = f'{sp}_body'
    arm.name = f'{sp}_rig'
    dropped = _drop_channels(arm, keep.values(), DROP.get(sp))
    parts = [mesh]
    if sp in LOD:
        lod = _make_lod(mesh, col, LOD[sp], f'{sp}_lod')
        bpy.ops.object.select_all(action='DESELECT')
        lod.select_set(True)
        bpy.context.view_layer.objects.active = lod
        bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
        bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)
        parts.append(lod)
    # images in the material
    imgs = sorted({n.image for m in mesh.data.materials if m and m.use_nodes
                   for n in m.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image}, key=lambda i: i.name)
    raw = os.path.join(WORK, sp, f'{sp}_web_raw.glb')
    bpy.ops.object.select_all(action='DESELECT')
    arm.select_set(True)
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.export_scene.gltf(filepath=raw, export_format='GLB', use_selection=True, use_active_scene=True, export_apply=False,
                              export_animations=True, export_animation_mode='ACTIONS',
                              export_anim_single_armature=False, export_skins=True, export_influence_nb=4,
                              export_morph=False, export_yup=True, export_texcoords=True, export_normals=True,
                              export_tangents=False, export_cameras=False, export_lights=False)
    h = mesh.dimensions.z
    tri = lambda o: sum(len(p.vertices) - 2 for p in o.data.polygons)
    return dict(sp=sp, tris=[tri(p) for p in parts], bones=len(arm.data.bones),
                clips={c: round(a.frame_range[1] - a.frame_range[0], 1) for c, a in keep.items()},
                missing=missing, weights=(maxw0, maxw), dropped_curves=dropped,
                images=[(i.name, tuple(i.size)) for i in imgs],
                height=round(h, 3), raw=raw, raw_kb=os.path.getsize(raw) // 1024)


def pack(sp, out=None, color_q=80, normal_q=85):
    """glTF-Transform 4.5.1: normal map to NORMAL_PX, colour 1024, both WebP, meshopt geometry; then
    tools/ktx2.mjs turns both maps into KTX2 (ETC1S), which stays compressed in GPU memory."""
    raw = os.path.join(WORK, sp, f'{sp}_web_raw.glb')
    out = out or os.path.join(OUT, f'{sp}.glb')
    tmp1, tmp2 = raw.replace('_web_raw', '_t1'), raw.replace('_web_raw', '_t2')
    cli = ['npx', '-y', '@gltf-transform/cli@4.5.1']
    steps = [
        cli + ['resize', raw, tmp1, '--width', '1024', '--height', '1024'],
        cli + ['resize', tmp1, tmp2, '--width', str(NORMAL_PX), '--height', str(NORMAL_PX), '--pattern', '*normal*'],
        cli + ['webp', tmp2, tmp1, '--slots', 'baseColorTexture', '--quality', str(color_q)],
        cli + ['webp', tmp1, tmp2, '--slots', 'normalTexture', '--quality', str(normal_q)],
        cli + ['meshopt', tmp2, out],
        ['node', 'tools/ktx2.mjs', out],
    ]
    log = []
    for cmd in steps:
        for _ in range(2):      # the first npx call after an export sometimes exits 1 with no message
            r = subprocess.run(cmd, cwd=ROOT, capture_output=True, shell=True)
            if r.returncode == 0:
                break
        msg = (r.stderr or r.stdout or b'').decode('utf-8', 'replace')
        log.append((cmd[3] if len(cmd) > 3 else cmd[1], r.returncode, msg[-300:]))
        if r.returncode:
            break
    for t in (tmp1, tmp2):
        if os.path.exists(t):
            os.remove(t)
    return dict(out=out, kb=os.path.getsize(out) // 1024 if os.path.exists(out) else None,
                log=[l for l in log if l[1]])


def _rig_cam(sc, mesh):
    cam = bpy.data.objects.get('cam_rig')
    if cam is None:
        cam = bpy.data.objects.new('cam_rig', bpy.data.cameras.new('cam_rig'))
    if cam.name not in sc.collection.objects:
        sc.collection.objects.link(cam)
    sun = bpy.data.objects.get('sun_rig')
    if sun is None:
        sun = bpy.data.objects.new('sun_rig', bpy.data.lights.new('sun_rig', 'SUN'))
        sun.data.energy = 3.5
        sun.rotation_euler = (math.radians(50), 0, math.radians(-35))
    if sun.name not in sc.collection.objects:
        sc.collection.objects.link(sun)
    if sc.world is None:
        sc.world = bpy.data.worlds.new('rig_world')
    sc.world.use_nodes = True
    bg = next(n for n in sc.world.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs['Color'].default_value = (0.82, 0.78, 0.72, 1)
    bg.inputs['Strength'].default_value = 0.9
    bb = [mesh.matrix_world @ Vector(c) for c in mesh.bound_box]
    lo = Vector([min(v[i] for v in bb) for i in range(3)])
    hi = Vector([max(v[i] for v in bb) for i in range(3)])
    c = (lo + hi) / 2
    r = max((hi - lo).length * 0.5, 0.3)
    d = Vector((1.0, -1.3, 0.55)).normalized()   # front-right, model faces -Y
    cam.location = c + d * r * 3.2
    cam.rotation_euler = (c - cam.location).to_track_quat('-Z', 'Y').to_euler()
    cam.data.lens = 50
    sc.camera = cam
    return cam


def clip_sheet(sp, frac=0.45, res=(420, 360)):
    """Render each kept clip at frac of its length (the idle at 0) and save one strip image per creature."""
    import numpy as np
    sc = rig_scene()
    bpy.context.window.scene = sc
    os.makedirs(SHOTS, exist_ok=True)
    col = bpy.data.collections[f'RIG_{sp}']
    for other in sc.collection.children:
        other.hide_render = other is not col
    arm = next(o for o in col.objects if o.type == 'ARMATURE')
    mesh = next(o for o in col.objects if o.type == 'MESH' and o.name.endswith('_body'))
    _rig_cam(sc, mesh)
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = 'PNG'
    ad = arm.animation_data
    acts = [t.strips[0].action for t in ad.nla_tracks]
    tiles = []
    for a in acts:
        ad.action = a
        f0, f1 = a.frame_range
        sc.frame_set(int(f0 + (f1 - f0) * (0 if a.name.endswith('_idle') else frac)))
        p = os.path.join(SHOTS, f'_rig_{a.name}.png')
        sc.render.filepath = p
        bpy.ops.render.render(write_still=True)
        im = bpy.data.images.load(p)
        px = np.array(im.pixels[:], dtype=np.float32).reshape(res[1], res[0], 4)
        bpy.data.images.remove(im)
        os.remove(p)
        tiles.append(px)
    ad.action = next((a for a in acts if a.name.endswith('_idle')), acts[0])
    strip = np.concatenate(tiles, axis=1)
    out = os.path.join(SHOTS, f'm4_{sp}_clips.png')
    im = bpy.data.images.new('_strip', strip.shape[1], strip.shape[0], alpha=True)
    im.pixels.foreach_set(strip.ravel())
    im.filepath_raw = out
    im.file_format = 'PNG'
    im.save()
    bpy.data.images.remove(im)
    for other in sc.collection.children:
        other.hide_render = False
    return out, [a.name for a in acts]
