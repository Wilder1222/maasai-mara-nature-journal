"""Export the diorama and jeep for the web app.

Procedural shaders do not survive glTF, so their colour is baked into a vertex colour attribute
(BakeCol) and a plain Principled material that reads it is swapped in for the export only.
The render materials are restored afterwards.
"""
import bpy
import json
import os
import time

OUT = r'D:\study\projects\maasai-mara\public\models'
SCRIPTS = r'D:\study\projects\maasai-mara\models\scripts'
EXPORT_COLS = ['COL_Board', 'COL_Road', 'COL_Water', 'COL_Vegetation', 'COL_Props', 'COL_Markers']
LIB_BAKE = ['LIB_Bushes', 'LIB_Pebbles', 'LIB_Twigs']
# Ground tops get a baked colour texture (1k per tile) instead of vertex colours: the ground mesh
# is only 17 cm between vertices, so vertex colours lose the scanned soil and grass detail.
TILE_TEX = 1024
# Keep every n-th debris instance in the web scatter (renders keep all of them).
WEB_THIN = {'SM_Pebble': 3, 'SM_Litter': 2}
# Light path through the water in water depths for the app camera (about 30 degrees above the
# board): SUN_PATH down to the bed plus 1 / cos(refracted view angle) back up, as in water.py.
WATER_VIEW_PATH = 2.5


def is_procedural(mat):
    if not mat or not mat.use_nodes:
        return False
    for n in mat.node_tree.nodes:
        if n.type == 'BSDF_PRINCIPLED':
            link = n.inputs['Base Color'].links
            if link and link[0].from_node.type != 'VERTEX_COLOR':
                return True
    return False


def principled(mat):
    return next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None) if mat and mat.use_nodes else None


def export_material(src, baked):
    name = 'MATX_' + src.name.replace('MAT_', '')
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    b = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(b.outputs['BSDF'], out.inputs['Surface'])
    p = principled(src)
    rough = p.inputs['Roughness'].default_value if p and not p.inputs['Roughness'].links else 0.86
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = p.inputs['Metallic'].default_value if p else 0.0
    if baked:
        ca = nt.nodes.new('ShaderNodeVertexColor')
        ca.layer_name = 'BakeCol'
        nt.links.new(ca.outputs['Color'], b.inputs['Base Color'])
    m.use_backface_culling = src.use_backface_culling
    return m


def water_material():
    """Export water: colour and alpha from the 'WaterCol' vertex colour (see water_colors), glossy.

    The alpha link makes the glTF exporter write alphaMode BLEND and an RGBA COLOR_0."""
    m = bpy.data.materials.get('MATX_Water') or bpy.data.materials.new('MATX_Water')
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    b = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(b.outputs['BSDF'], out.inputs['Surface'])
    ca = nt.nodes.new('ShaderNodeVertexColor')
    ca.layer_name = 'WaterCol'
    nt.links.new(ca.outputs['Color'], b.inputs['Base Color'])
    nt.links.new(ca.outputs['Alpha'], b.inputs['Alpha'])
    b.inputs['Roughness'].default_value = 0.08
    b.inputs['Metallic'].default_value = 0.0
    if hasattr(m, 'surface_render_method'):
        m.surface_render_method = 'BLENDED'
    return m


def water_colors():
    """Write the render's water look into the RGBA vertex colour 'WaterCol' of every water sheet.

    The app has no depth-aware water shader, so the model of water.water_material is evaluated
    per vertex from the 'depth' and 'seam' attributes for the app's view: the bed seen through
    Beer-Lambert tint, with the body colour building up as the path gets longer. Alpha is how much
    of the bed the water hides and the colour is what the water adds, so a plain alpha blend over
    the bed comes close to the render and fades out where the sheet meets the shore. Over tile
    seams the sheet is opaque and paints a continuous bed, like the render's fill shader."""
    import math
    W = {}
    exec(open(os.path.join(SCRIPTS, 'water.py'), encoding='utf-8').read(), W)
    hex_rgb = W['M']['hex_rgb']
    bed = hex_rgb(W['BED'])[:3]
    done = {}
    for ob in bpy.data.collections['COL_Water'].all_objects:
        me = ob.data if ob.type == 'MESH' else None
        if me is None or 'depth' not in me.attributes:
            continue
        cfg = W['WATER']['river' if ob.name.endswith('_river') else 'pond']
        body = hex_rgb(cfg['body'])[:3]
        depth = [a.value for a in me.attributes['depth'].data]
        seam = [a.value for a in me.attributes['seam'].data] if 'seam' in me.attributes else [0.0] * len(depth)
        cols = []
        for d, s in zip(depth, seam):
            path = max(0.0, d) * WATER_VIEW_PATH
            tint = [math.exp(-a * path) for a in cfg['absorb']]
            o = 1.0 - math.exp(-cfg['scatter'] * path)
            t = sum(tint) / 3
            # Premultiplied colour over a bed of colour BED: body build-up plus the tint's
            # deviation from its mean, which a single alpha cannot carry.
            pre = [max(0.0, c * o + b * (k - t) * (1.0 - o)) for c, b, k in zip(body, bed, tint)]
            alpha = 1.0 - t * (1.0 - o)
            s = min(1.0, max(0.0, s))
            fill = [b * k * (1.0 - o) + c * o for c, b, k in zip(body, bed, tint)]
            pre = [p * (1.0 - s) + f * s for p, f in zip(pre, fill)]
            alpha = alpha * (1.0 - s) + s
            cols.extend([p / alpha if alpha > 1e-4 else 0.0 for p in pre] + [alpha])
        attr = me.color_attributes.get('WaterCol')
        if attr is not None and (attr.domain != 'POINT' or attr.data_type != 'FLOAT_COLOR'):
            me.color_attributes.remove(attr)
            attr = None
        attr = attr or me.color_attributes.new('WaterCol', 'FLOAT_COLOR', 'POINT')
        attr.data.foreach_set('color', cols)
        alphas = cols[3::4]
        done[ob.name] = (round(min(alphas), 3), round(max(alphas), 3))
    return done


def mesh_objects(cols):
    seen, out = set(), []
    for cn in cols:
        for ob in bpy.data.collections[cn].all_objects:
            if ob.type == 'MESH' and ob.data.name not in seen:
                seen.add(ob.data.name)
                out.append(ob)
    return out


def unhide_all(cols):
    state = []
    for ob in bpy.data.objects:
        state.append((ob, ob.hide_viewport, ob.hide_render, ob.hide_get()))
        ob.hide_viewport = False
        ob.hide_render = False
        ob.hide_set(False)
    cstate = []
    for c in bpy.data.collections:
        cstate.append((c, c.hide_viewport, c.hide_render))
        if c.name in cols or c.name.startswith('LIB_') or c.name == 'COL_Library':
            c.hide_viewport = False
            c.hide_render = False
    lc = []

    def walk(l):
        for ch in l.children:
            lc.append((ch, ch.exclude, ch.hide_viewport))
            ch.exclude = False
            ch.hide_viewport = False
            walk(ch)
    walk(bpy.context.view_layer.layer_collection)
    return state, cstate, lc


def restore(state, cstate, lc):
    for ob, hv, hr, hs in state:
        ob.hide_viewport, ob.hide_render = hv, hr
        ob.hide_set(hs)
    for c, hv, hr in cstate:
        c.hide_viewport, c.hide_render = hv, hr
    for ch, ex, hv in lc:
        ch.exclude, ch.hide_viewport = ex, hv


def bake(objs):
    baked = []
    for _ in bake_steps(objs, baked):
        pass
    return baked


def bake_steps(objs, baked):
    """Bake procedural colour into BakeCol, one object per step; successes are appended to `baked`.

    Water is skipped: its export colour comes from water_colors."""
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    old_samples = sc.cycles.samples
    sc.cycles.samples = 1
    sc.render.bake.target = 'VERTEX_COLORS'
    try:
        for ob in objs:
            if not any(is_procedural(m) and not m.name.startswith('MAT_Water') for m in ob.data.materials):
                continue
            me = ob.data
            old = me.color_attributes.get('BakeCol')
            if old is not None and old.domain != 'POINT':
                me.color_attributes.remove(old)
            attr = me.color_attributes.get('BakeCol') or me.color_attributes.new('BakeCol', 'FLOAT_COLOR', 'POINT')
            me.color_attributes.active_color = attr
            bpy.ops.object.select_all(action='DESELECT')
            ob.select_set(True)
            bpy.context.view_layer.objects.active = ob
            # Bake without the scatter modifier so only the ground itself receives colour.
            mods = [(m, m.show_render, m.show_viewport) for m in ob.modifiers]
            for m, _, _ in mods:
                m.show_render = m.show_viewport = False
            try:
                bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, target='VERTEX_COLORS', margin=0)
                baked.append(ob)
            except RuntimeError as e:
                print('bake failed', ob.name, e)
            for m, r, v in mods:
                m.show_render, m.show_viewport = r, v
            yield 'bake ' + ob.name
    finally:
        sc.cycles.samples = old_samples


def quiet_scene():
    """Turn off scatter / leaf Geometry Nodes and adaptive subdivision on every object; return the old state.

    Each bake call makes Cycles sync the whole scene. With grass, debris and render-time
    displacement on, one call takes tens of seconds; without them, about a second."""
    state = []
    for ob in bpy.data.objects:
        for m in getattr(ob, 'modifiers', []):
            if m.type == 'NODES' or m.name == 'Adaptive':
                state.append((m, m.show_viewport, m.show_render))
                m.show_viewport = m.show_render = False
    return state


def restore_mods(state):
    for m, v, r in state:
        m.show_viewport, m.show_render = v, r


def tile_uvs(ob, top, margin=0.004):
    """Write a top-down layout into the ground's UV map for baking and export; return the old UVs.

    Top faces fill the 0-1 square over the tile's bounding box. Side (strata) faces collapse to a
    point outside it, so they bake nothing; the strata keeps its vertex colours."""
    import numpy as np
    me = ob.data
    uv = me.uv_layers.get('UVMap') or me.uv_layers.new(name='UVMap')
    old = np.empty(len(me.loops) * 2, dtype=np.float32)
    uv.data.foreach_get('uv', old)
    co = np.empty(len(me.vertices) * 3, dtype=np.float32)
    me.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    lo, hi = co[:, :2].min(axis=0), co[:, :2].max(axis=0)
    span = (hi - lo) * (1 + 2 * margin)
    lv = np.empty(len(me.loops), dtype=np.int32)
    me.loops.foreach_get('vertex_index', lv)
    new = (co[lv, :2] - (lo + hi) / 2) / span + 0.5
    mi = np.empty(len(me.polygons), dtype=np.int32)
    me.polygons.foreach_get('material_index', mi)
    start = np.empty(len(me.polygons), dtype=np.int32)
    me.polygons.foreach_get('loop_start', start)
    total = np.empty(len(me.polygons), dtype=np.int32)
    me.polygons.foreach_get('loop_total', total)
    # Per-loop mask of side faces (a polygon's loops are loop_start .. loop_start + loop_total).
    offs = np.arange(total.sum()) - np.repeat(np.cumsum(total) - total, total)
    side = np.zeros(len(me.loops), dtype=bool)
    side[np.repeat(start, total) + offs] = np.repeat(~np.isin(mi, top), total)
    new[side] = (-1.0, -1.0)
    uv.data.foreach_set('uv', new.astype(np.float32).ravel())
    return old


def bake_textures(objs, res=TILE_TEX):
    """Bake each ground's top material (diffuse colour, no light) into its own image. Returns {mesh: (image, old uvs)}."""
    done = {}
    for _ in bake_texture_steps(objs, done, res):
        pass
    return done


def bake_texture_steps(objs, done, res=TILE_TEX):
    """bake_textures one ground per step, filling `done` as it goes."""
    sc = bpy.context.scene
    old_samples = sc.cycles.samples
    sc.cycles.samples = 1
    sc.render.bake.target = 'IMAGE_TEXTURES'
    sc.render.bake.margin = 4
    sc.render.bake.use_clear = True
    try:
        for ob in objs:
            if not ob.name.startswith('ground_'):
                continue
            me = ob.data
            top = [i for i, m in enumerate(me.materials) if m and m.name.startswith('MAT_Top')]
            if not top:
                continue
            old_uv = tile_uvs(ob, top)
            img = bpy.data.images.get('BAKE_' + ob.name)
            if img is not None:
                bpy.data.images.remove(img)
            img = bpy.data.images.new('BAKE_' + ob.name, res, res, alpha=False)
            targets = []
            for m in {m for m in me.materials if m}:
                n = m.node_tree.nodes.new('ShaderNodeTexImage')
                n.image = img
                m.node_tree.nodes.active = n
                targets.append((m, n))
            bpy.ops.object.select_all(action='DESELECT')
            ob.select_set(True)
            bpy.context.view_layer.objects.active = ob
            mods = [(m, m.show_render, m.show_viewport) for m in ob.modifiers]
            for m, _, _ in mods:
                m.show_render = m.show_viewport = False
            try:
                bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, target='IMAGE_TEXTURES', margin=4, use_clear=True)
                img.pack()
                done[me.name] = (img, old_uv)
            except RuntimeError as e:
                print('texture bake failed', ob.name, e)
                me.uv_layers['UVMap'].data.foreach_set('uv', old_uv)
                bpy.data.images.remove(img)
            finally:
                for m, r, v in mods:
                    m.show_render, m.show_viewport = r, v
                for m, n in targets:
                    m.node_tree.nodes.remove(n)
            yield 'texture ' + ob.name
    finally:
        sc.render.bake.target = 'VERTEX_COLORS'
        sc.cycles.samples = old_samples


def unbake_textures(done):
    """Put the render UVs back and drop the baked images."""
    for me_name, (img, old_uv) in done.items():
        bpy.data.meshes[me_name].uv_layers['UVMap'].data.foreach_set('uv', old_uv)
        bpy.data.images.remove(img)


def texture_material(src, img):
    """Export material for a ground top: baked colour texture on UV 0, the render roughness."""
    name = 'MATX_' + src.name.replace('MAT_', '')
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    b = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(b.outputs['BSDF'], out.inputs['Surface'])
    p = principled(src)
    b.inputs['Roughness'].default_value = p.inputs['Roughness'].default_value if p and not p.inputs['Roughness'].links else 0.86
    t = nt.nodes.new('ShaderNodeTexImage')
    t.image = img
    t.interpolation = 'Linear'
    nt.links.new(t.outputs['Color'], b.inputs['Base Color'])
    return m


def swap_materials(objs, baked, cols=EXPORT_COLS, textures=None):
    saved = []
    bset = {o.data.name for o in baked}
    textures = textures or {}
    for ob in objs:
        me = ob.data
        orig = list(me.materials)
        saved.append((me, orig))
        for i, m in enumerate(orig):
            if m is None:
                continue
            if m.name.startswith('MAT_Water'):
                me.materials[i] = water_material()
            elif me.name in textures and m.name.startswith('MAT_Top'):
                me.materials[i] = texture_material(m, textures[me.name][0])
            elif me.name in bset and is_procedural(m):
                me.materials[i] = export_material(m, True)
    # Scanned rocks tint their shared mesh per object; the export uses the mesh's baked material instead.
    links = []
    for cn in cols:
        for ob in bpy.data.collections[cn].all_objects:
            for slot in getattr(ob, 'material_slots', []):
                if slot.link == 'OBJECT':
                    links.append(slot)
                    slot.link = 'DATA'
    return saved, links


def unswap(saved):
    saved, links = saved
    for me, orig in saved:
        for i, m in enumerate(orig):
            me.materials[i] = m
    for slot in links:
        slot.link = 'OBJECT'


def select_tree(cols):
    bpy.ops.object.select_all(action='DESELECT')
    for cn in cols:
        for ob in bpy.data.collections[cn].all_objects:
            ob.select_set(True)


def scatter_export(path_bin, path_json, path_glb):
    """Grass, flowers, reeds and bushes from the Geometry Nodes scatter, as instance buffers per mesh.

    Each instance is 8 float32 in three.js space: position xyz, quaternion xyzw, uniform scale.
    The source meshes go to a small glb (one node per mesh) that the app turns into InstancedMeshes.
    """
    import struct
    dg = bpy.context.evaluated_depsgraph_get()
    groups = {}
    for inst in dg.object_instances:
        if not inst.is_instance or inst.parent is None or not inst.parent.name.startswith('ground_'):
            continue
        src = inst.object.original
        mw = inst.matrix_world
        loc, rot, scl = mw.decompose()
        tile = inst.parent.original.name[len('ground_'):]
        groups.setdefault(src.name, []).append((loc.x, loc.z, -loc.y, rot.x, rot.z, -rot.y, rot.w, (scl.x + scl.y + scl.z) / 3, tile))
    for name in list(groups):
        step = next((n for prefix, n in WEB_THIN.items() if name.startswith(prefix)), 1)
        if step > 1:
            groups[name] = groups[name][::step]
    index, offset = {}, 0
    with open(path_bin, 'wb') as f:
        for name, items in sorted(groups.items()):
            for it in items:
                f.write(struct.pack('<8f', *it[:8]))
            tiles = {}
            for k, it in enumerate(items):
                tiles.setdefault(it[8], [k, 0])[1] += 1
            index[name] = {'offset': offset, 'count': len(items)}
            offset += len(items)
    json.dump({'stride': 8, 'meshes': index}, open(path_json, 'w', encoding='utf-8'), indent=1)
    # Library meshes at the origin.
    bpy.ops.object.select_all(action='DESELECT')
    for name in groups:
        ob = bpy.data.objects[name]
        ob.select_set(True)
    gltf(path_glb)
    return {'instances': offset, 'meshes': len(groups)}


def web_lods(objs, limit=6000, ratio=0.35):
    """Swap heavy meshes for decimated copies. One copy per mesh, so shared meshes stay shared in the glb."""
    swaps, lods = [], {}
    for ob in objs:
        if ob.type != 'MESH' or ob.name.startswith('ground_'):
            continue
        me = ob.data
        lod = lods.get(me.name)
        if lod is None:
            tris = sum(len(p.vertices) - 2 for p in me.polygons)
            if tris <= limit:
                continue
            tmp = bpy.data.objects.new('tmp_web_lod', me)
            bpy.context.scene.collection.objects.link(tmp)
            mod = tmp.modifiers.new('WebDecimate', 'DECIMATE')
            mod.ratio = max(0.08, min(1.0, ratio * limit / tris * 2.0))
            lod = bpy.data.meshes.new_from_object(tmp.evaluated_get(bpy.context.evaluated_depsgraph_get()))
            lod.name = me.name + '_web'
            bpy.data.objects.remove(tmp, do_unlink=True)
            lods[me.name] = lod
        swaps.append((ob, me))
        ob.data = lod
    return swaps, lods


def unswap_lods(state):
    swaps, lods = state
    for ob, me in swaps:
        ob.data = me
    # The user count stays above zero after the swap back (runtime references), so check objects instead.
    used = {o.data for o in bpy.data.objects if o.type == 'MESH'}
    for lod in lods.values():
        if lod not in used:
            bpy.data.meshes.remove(lod, do_unlink=True)


def gltf(path, extra=None):
    kw = dict(filepath=path, export_format='GLB', use_selection=True, export_apply=True, export_yup=True,
              export_animations=False, export_cameras=False, export_lights=False, export_extras=False,
              export_vertex_color='MATERIAL', export_gpu_instances=False, use_mesh_edges=True,
              export_texcoords=False, export_meshopt_compression_enable=False, export_image_format='WEBP')
    kw.update(extra or {})
    props = bpy.ops.export_scene.gltf.get_rna_type().properties.keys()
    kw = {k: v for k, v in kw.items() if k in props}
    bpy.ops.export_scene.gltf(**kw)
    return os.path.getsize(path)


def edge_fades(on):
    """Road edges fade out through a Transparent BSDF in renders; bake and export them opaque."""
    for mat in bpy.data.materials:
        nt = mat.node_tree if mat.use_nodes else None
        node = nt.nodes.get('EdgeFade') if nt else None
        if node is None:
            continue
        out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
        p = principled(mat)
        nt.links.new(node.outputs['Shader'] if on else p.outputs['BSDF'], out.inputs['Surface'])


def leaf_clumps(on):
    """Leaf clumps (canopies, scrub, bushes) are render-only: hide them and the core darkening for the web."""
    for ob in bpy.data.objects:
        m = ob.modifiers.get('Leaves') if ob.type == 'MESH' else None
        if m is not None:
            m.show_viewport = m.show_render = on
    for mat in bpy.data.materials:
        node = mat.node_tree.nodes.get('CoreShade') if mat.use_nodes and mat.node_tree else None
        if node is not None:
            next(s for s in node.inputs if s.name == 'Factor' and s.type == 'VALUE').default_value = 1.0 if on else 0.0


def run():
    """Export everything in one call. Blender is busy until it returns (several minutes)."""
    report = {}
    for _ in _steps(report):
        pass
    return report


def run_async(interval=0.05):
    """Export in small steps on a Blender timer, so Blender and the MCP socket stay responsive.

    Poll bpy.app.driver_namespace['mara_export']: 'state' is running, done or error; 'step' names
    the last finished step; 'report' fills in as run() would return it."""
    status = {'state': 'running', 'step': 'start', 'report': {}, 'error': None}
    bpy.app.driver_namespace['mara_export'] = status
    gen = _steps(status['report'])

    def tick():
        try:
            status['step'] = next(gen)
            return interval
        except StopIteration:
            status['state'] = 'done'
        except Exception:
            import traceback
            status['state'] = 'error'
            status['error'] = traceback.format_exc()
        return None
    bpy.app.timers.register(tick, first_interval=interval)
    return status


def _steps(report):
    t0 = time.time()
    os.makedirs(OUT, exist_ok=True)
    leaf_clumps(False)
    edge_fades(False)
    try:
        yield from _export_steps(report)
    finally:
        leaf_clumps(True)
        edge_fades(True)
    write_manifest()
    report['seconds'] = round(time.time() - t0, 1)


def _export_steps(report):
    state = unhide_all(EXPORT_COLS + LIB_BAKE + ['LIB_Jeep'])
    try:
        objs = mesh_objects(EXPORT_COLS + LIB_BAKE)
        baked, textures = [], {}
        try:
            quiet = quiet_scene()
            try:
                yield from bake_steps(objs, baked)
                yield from bake_texture_steps(objs, textures)
            finally:
                restore_mods(quiet)
            report['baked'] = len(baked)
            report['textures'] = len(textures)
            report['water'] = water_colors()
            saved = swap_materials(objs, baked, textures=textures)
            try:
                yield 'materials swapped'
                report['scatter'] = scatter_export(os.path.join(OUT, 'scatter.bin'), os.path.join(OUT, 'scatter.json'),
                                                   os.path.join(OUT, 'scatter.raw.glb'))
                yield 'scatter'
                scatter_mods = []
                for ob in bpy.data.collections['COL_Board'].all_objects:
                    for m in ob.modifiers:
                        if m.type == 'NODES' or m.name == 'Adaptive':
                            scatter_mods.append((m, m.show_viewport, m.show_render))
                            m.show_viewport = m.show_render = False
                lods = web_lods([o for c in EXPORT_COLS for o in bpy.data.collections[c].all_objects])
                try:
                    select_tree(EXPORT_COLS)
                    report['diorama_bytes'] = gltf(os.path.join(OUT, 'diorama.raw.glb'), {'export_texcoords': True})
                finally:
                    unswap_lods(lods)
                    for m, v, r in scatter_mods:
                        m.show_viewport, m.show_render = v, r
                yield 'diorama'
                select_tree(['LIB_Jeep'])
                report['jeep_bytes'] = gltf(os.path.join(OUT, 'jeep.raw.glb'))
            finally:
                unswap(saved)
        finally:
            unbake_textures(textures)
    finally:
        restore(*state)


def write_manifest():
    manifest_path = os.path.join(OUT, 'manifest.json')
    try:
        manifest = json.load(open(manifest_path, encoding='utf-8'))
    except Exception:
        manifest = {}
    manifest.update({'diorama': '/models/diorama.glb', 'jeep': '/models/jeep.glb', 'scatter': '/models/scatter.glb'})
    manifest.setdefault('animals', [])
    json.dump(manifest, open(manifest_path, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
