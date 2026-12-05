"""M5: split web export of the v2 board (scene 'Board' in models/mara_v2_studio.blend) to public/models.

Run inside the live Blender (Blender MCP):
    ns['v2x'] = runpy.run_path(r'D:\\study\\projects\\maasai-mara\\models\\scripts\\v2_export.py')
    ns['v2x']['export_all']()      # or export_plate('zebra'), export_road_water(), export_props(), export_scatter()

Files (names follow src/scene/parse.ts; the app puts every piece back under its tile_<id> root):
    plates/plate_NN.glb      tile_<id> root: ground_<id> (plate top), wall_<id>, stop_/poi_/herd_/perch_<id> empties
    road_and_water.glb       board_base, road_<id>*, route_line (loose edges), water_<id>
    props/<group>.glb        flora (tree_*, baobab, grass_zebra), rocks (kopje, termite mounds), traps (trap_*),
                             camp (tile_camp root: tents, fire_camp, stop/poi_camp), balloon, stump
    jeep.glb                 the jeep at the origin, nose on +Z (three.js), as Jeep.tsx drives it
    scatter.glb/.json/.bin   one grass tuft mesh + per instance: position xyz, quaternion xyzw, scale, tint rgb
    manifest.json            which file holds what, in loading order

Copies share the source mesh data, so nothing in the Board scene is moved; the copies live in a throw-away
scene 'Export' and are removed after each file. A copy needs its source's exact name (Blender would add .001,
which three.js turns into a different name), so the source is renamed '<name>~src' for as long as the copy
exists and gets its name back in _clear(). glTF-Transform 4.5.1 then turns textures into WebP (colour and
normal sizes per file) and compresses the geometry with meshopt; tools/ktx2.mjs last turns the maps into KTX2.
"""
import json
import os
import struct
import subprocess

import bpy

ROOT = r'D:\study\projects\maasai-mara'
WORK = os.path.join(ROOT, 'models', 'work', 'export')
OUT = os.path.join(ROOT, 'public', 'models')
EXP = 'Export'
# Plate numbers follow the road (road_path.json ROUTE without the camp).
PLATES = ['wildebeest', 'leopard', 'giraffe', 'elephant', 'lion', 'rhino', 'buffalo', 'zebra', 'cheetah', 'hippo']
# props/<group>.glb: object-name patterns
PROP_GROUPS = {
    'flora': ('tree_', 'baobab_', 'grass_'),
    'rocks': ('rock_', 'mound_'),
    'traps': ('trap_',),
    'balloon': ('balloon',),
    'signs': ('sign_',),
}
# (colour px, normal px, colour WebP quality)
TEX = {'plate': (2048, 1024, 78), 'board': (1024, 512, 80), 'prop': (1024, 512, 80), 'jeep': (1024, 512, 82)}


def _scene():
    sc = bpy.data.scenes.get(EXP) or bpy.data.scenes.new(EXP)
    return sc


# (source object, its name) for sources renamed while their copy holds the name
_RENAMED = []


def _clear(sc):
    for o in list(sc.collection.all_objects):
        bpy.data.objects.remove(o, do_unlink=True)
    while _RENAMED:
        src, name = _RENAMED.pop()
        src.name = name


def _take_name(name):
    """Frees `name` for a copy: the object holding it is renamed until _clear()."""
    holder = bpy.data.objects.get(name)
    if holder is not None:
        holder.name = name + '~src'
        _RENAMED.append((holder, name))


def _copy(sc, src, name, parent=None, world=None):
    """Object copy sharing src's data, at src's world transform (or `world`), optionally under parent."""
    o = src.copy() if src is not None else bpy.data.objects.new(name, None)
    _take_name(name)
    o.name = name
    if o.name != name:
        raise RuntimeError(f'export copy got the name {o.name!r} instead of {name!r}')
    o.animation_data_clear()
    o.parent = None
    sc.collection.objects.link(o)
    o.matrix_world = world if world is not None else (src.matrix_world.copy() if src else o.matrix_world)
    if parent is not None:
        mw = o.matrix_world.copy()
        o.parent = parent
        o.matrix_world = mw
    o.hide_viewport = o.hide_render = False
    return o


def _empty(sc, name):
    o = bpy.data.objects.new(name, None)
    sc.collection.objects.link(o)
    return o


def _export(sc, path, objs):
    win = bpy.context.window
    old = win.scene
    win.scene = sc
    try:
        vl = bpy.context.view_layer
        for o in vl.objects:
            o.select_set(False)
        for o in objs:
            o.hide_set(False)
            o.select_set(True)
            # export_vertex_color='ACTIVE' needs an active render colour: without one the exporter writes a
            # white stand-in as COLOR_0 and the real colour as COLOR_1, which three.js ignores (white grass).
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
        win.scene = old
        _clear(sc)      # also gives the sources their names back if the export failed
    return path


def _run(cmd):
    for _ in range(2):      # the first npx call after an export sometimes exits 1 with no message
        r = subprocess.run(cmd, cwd=ROOT, capture_output=True, shell=True)
        if r.returncode == 0:
            return 0, ''
    return r.returncode, (r.stderr or r.stdout or b'').decode('utf-8', 'replace')[-300:]


def pack(raw, out, tex):
    """WebP colour (and alpha) at tex[0] px, normal maps at tex[1] px, meshopt geometry."""
    color_px, normal_px, q = tex
    t1, t2 = raw.replace('.raw.glb', '.t1.glb'), raw.replace('.raw.glb', '.t2.glb')
    cli = ['npx', '-y', '@gltf-transform/cli@4.5.1']
    steps = [
        cli + ['resize', raw, t1, '--width', str(color_px), '--height', str(color_px)],
        cli + ['resize', t1, t2, '--width', str(normal_px), '--height', str(normal_px), '--pattern', '*normal*'],
        cli + ['webp', t2, t1, '--slots', '{baseColorTexture,emissiveTexture}', '--quality', str(q)],
        cli + ['webp', t1, t2, '--slots', 'normalTexture', '--quality', '85'],
        cli + ['meshopt', t2, out],
        # KTX2 (ETC1S) for every map but the 2048 px plate tops and the wall strata (see the tool's header).
        ['node', 'tools/ktx2.mjs', out],
    ]
    errs = []
    os.makedirs(os.path.dirname(out), exist_ok=True)
    for cmd in steps:
        code, msg = _run(cmd)
        if code:
            errs.append((cmd[3] if len(cmd) > 3 else cmd[1], msg))
            break
    for t in (t1, t2):
        if os.path.exists(t):
            os.remove(t)
    return {'out': os.path.relpath(out, OUT).replace('\\', '/'), 'kb': os.path.getsize(out) // 1024 if os.path.exists(out) else None,
            'errors': errs}


def _raw(name):
    return os.path.join(WORK, name.replace('/', '_') + '.raw.glb')


def _points(tile):
    pts = bpy.data.collections['POINTS'].objects
    out = []
    for o in pts:
        n = o.name
        if n in (f'stop_{tile}', f'poi_{tile}', f'perch_{tile}') or n.startswith(f'herd_{tile}_'):
            out.append(o)
    return out


def export_plate(tile):
    sc = _scene()
    _clear(sc)
    root = _empty(sc, f'tile_{tile}')
    objs = [root]
    objs.append(_copy(sc, bpy.data.objects[f'plate_{tile}_top'], f'ground_{tile}', root))
    # Plates inside the board (rhino, lion) have no wall left after v2_seams.trim_walls: their seams are closed.
    wall = bpy.data.objects[f'plate_{tile}_wall']
    if len(wall.data.polygons):
        objs.append(_copy(sc, wall, f'wall_{tile}', root))
    points = _points(tile)
    for p in points:
        objs.append(_copy(sc, p, p.name, root))
    n = PLATES.index(tile) + 1
    name = f'plates/plate_{n:02d}'
    raw = _export(sc, _raw(name), objs)
    _clear(sc)
    r = pack(raw, os.path.join(OUT, name + '.glb'), TEX['plate'])
    r.update(tile=tile, points=len(points))
    return r


WATER_VIEW_PATH = 2.5   # light path in water depths for the app camera (as in export_web.py)


def water_colors():
    """RGBA vertex colour 'WaterCol' on each water_<id> sheet, the input of the app's water shader
    (src/scene/gpu/materials.ts waterMaterial): rgb what the water adds, a how much of the bed it hides.
    Depth is the sheet height above the plate top under each vertex; the colour model is water.py's pond
    (Beer-Lambert tint of the bed plus body build-up), evaluated as export_web.water_colors did for v1."""
    import math
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    W = {}
    exec(open(os.path.join(ROOT, 'models', 'scripts', 'water.py'), encoding='utf-8').read(), W)
    hex_rgb = W['M']['hex_rgb']
    bed = hex_rgb(W['BED'])[:3]
    cfg = W['WATER']['pond']
    body = hex_rgb(cfg['body'])[:3]
    verts, polys = [], []
    for o in bpy.data.collections['BOARD'].objects:
        if o.name.startswith('plate_') and o.name.endswith('_top'):
            mw, b = o.matrix_world, len(verts)
            verts += [mw @ v.co for v in o.data.vertices]
            polys += [[b + i for i in p.vertices] for p in o.data.polygons]
    bvh = BVHTree.FromPolygons(verts, polys)
    done = {}
    for ob in bpy.data.collections['BOARD'].objects:
        if not ob.name.startswith('water_') or ob.type != 'MESH':
            continue
        me, mw = ob.data, ob.matrix_world
        cols = []
        for v in me.vertices:
            p = mw @ v.co
            hit = bvh.ray_cast(Vector((p.x, p.y, 50.0)), Vector((0, 0, -1)))
            d = max(0.0, p.z - hit[0].z) if hit[0] is not None else 0.3
            path = d * WATER_VIEW_PATH
            tint = [math.exp(-a * path) for a in cfg['absorb']]
            o = 1.0 - math.exp(-cfg['scatter'] * path)
            t = sum(tint) / 3
            pre = [max(0.0, c * o + bb * (k - t) * (1.0 - o)) for c, bb, k in zip(body, bed, tint)]
            alpha = 1.0 - t * (1.0 - o)
            cols.extend([q / alpha if alpha > 1e-4 else 0.0 for q in pre] + [alpha])
        attr = me.color_attributes.get('WaterCol')
        if attr is not None:
            me.color_attributes.remove(attr)
        attr = me.color_attributes.new('WaterCol', 'FLOAT_COLOR', 'POINT')
        attr.data.foreach_set('color', cols)
        me.color_attributes.active_color = attr
        a = cols[3::4]
        done[ob.name] = (round(min(a), 3), round(max(a), 3))
    return done


def export_road_water():
    water_colors()
    sc = _scene()
    _clear(sc)
    objs = [_copy(sc, bpy.data.objects['board_base'], 'board_base')]
    for o in list(bpy.data.collections['ROAD'].objects):
        # route_line has only edges, which glTF drops (the app reads road_path.json instead).
        if o.type == 'MESH' and len(o.data.polygons):
            objs.append(_copy(sc, o, o.name))
    for o in bpy.data.collections['BOARD'].objects:
        if o.name.startswith('water_'):
            objs.append(_copy(sc, o, o.name))
    raw = _export(sc, _raw('road_and_water'), objs)
    _clear(sc)
    r = pack(raw, os.path.join(OUT, 'road_and_water.glb'), TEX['board'])
    r['objects'] = len(objs)
    return r


def export_prop_group(group):
    """One props/<group>.glb (PROP_GROUPS), e.g. export_prop_group('signs') after placing a new prop."""
    props = list(bpy.data.collections['PROPS'].objects)
    sc = _scene()
    _clear(sc)
    objs = [_copy(sc, o, o.name) for o in props if o.name.startswith(PROP_GROUPS[group])]
    raw = _export(sc, _raw(f'props/{group}'), objs)
    _clear(sc)
    r = pack(raw, os.path.join(OUT, 'props', group + '.glb'), TEX['prop'])
    r['objects'] = len(objs)
    return r


def export_props():
    res = {group: export_prop_group(group) for group in PROP_GROUPS}
    props = list(bpy.data.collections['PROPS'].objects)
    sc = _scene()
    # The camp: tents and campfire with its stop and animal-free poi, under tile_camp.
    _clear(sc)
    root = _empty(sc, 'tile_camp')
    objs = [root] + [_copy(sc, o, o.name, root) for o in props if o.name.startswith(('tent_', 'fire_'))]
    objs += [_copy(sc, o, o.name, root) for o in list(bpy.data.collections['POINTS'].objects) if o.name.endswith('_camp')]
    raw = _export(sc, _raw('props/camp'), objs)
    _clear(sc)
    res['camp'] = pack(raw, os.path.join(OUT, 'props', 'camp.glb'), TEX['prop'])
    res['camp']['objects'] = len(objs)
    # What stays of a felled acacia, at the origin (the app scales it to the tree).
    from mathutils import Matrix
    for name, src, k in (('stump', 'stump_lo', 1.0),):
        _clear(sc)
        o = _copy(sc, bpy.data.objects[src], name, world=Matrix.Scale(k, 4))
        raw = _export(sc, _raw(f'props/{name}'), [o])
        _clear(sc)
        res[name] = pack(raw, os.path.join(OUT, 'props', name + '.glb'), TEX['prop'])
    return res


def export_jeep():
    """Jeep at the origin with its board scale; the mesh nose is -Y in Blender = +Z in three.js."""
    from mathutils import Matrix
    src = bpy.data.objects['jeep']
    s = src.matrix_world.to_scale()
    sc = _scene()
    _clear(sc)
    o = _copy(sc, src, 'jeep', world=Matrix.Diagonal((s.x, s.y, s.z, 1.0)))
    raw = _export(sc, _raw('jeep'), [o])
    _clear(sc)
    return pack(raw, os.path.join(OUT, 'jeep.glb'), TEX['jeep'])


def export_scatter():
    """SCATTER tufts as instances of their shared mesh: 11 float32 each, three.js space
    (x, z, -y), quaternion (x, z, -y, w), uniform scale, then the object colour (linear rgb) as the tint."""
    groups = {}
    for o in bpy.data.collections['SCATTER'].objects:
        if o.type != 'MESH':
            continue
        loc, rot, scl = o.matrix_world.decompose()
        groups.setdefault(o.data.name, []).append(
            (loc.x, loc.z, -loc.y, rot.x, rot.z, -rot.y, rot.w, (scl.x + scl.y + scl.z) / 3, *o.color[:3]))
    index, offset = {}, 0
    with open(os.path.join(OUT, 'scatter.bin'), 'wb') as f:
        for name, items in sorted(groups.items()):
            for it in items:
                f.write(struct.pack('<11f', *it))
            index[name] = {'offset': offset, 'count': len(items)}
            offset += len(items)
    with open(os.path.join(OUT, 'scatter.json'), 'w', encoding='utf-8') as f:
        json.dump({'stride': 11, 'tint': True, 'meshes': index}, f, indent=1)
    # Library meshes at the origin, one node per mesh named after it.
    from mathutils import Matrix
    sc = _scene()
    _clear(sc)
    objs = []
    for name in groups:
        _take_name(name)    # scatter.json keys must match the node names
        o = bpy.data.objects.new(name, bpy.data.meshes[name])
        if o.name != name:
            raise RuntimeError(f'scatter node got the name {o.name!r} instead of {name!r}')
        sc.collection.objects.link(o)
        o.matrix_world = Matrix.Identity(4)
        objs.append(o)
    raw = _export(sc, _raw('scatter'), objs)
    _clear(sc)
    r = pack(raw, os.path.join(OUT, 'scatter.glb'), TEX['prop'])
    r.update(instances=offset, meshes=len(groups), bin_kb=os.path.getsize(os.path.join(OUT, 'scatter.bin')) // 1024)
    return r


def write_manifest():
    """Loading order for the app: first screen (plates, road, water, camp, jeep), then props, animals, scatter."""
    m = {
        'version': 2,
        # grass: the shell-grass mask of a meadow plate (v2_grass.py writes it next to the plate).
        'plates': [dict({'tile': t, 'url': f'/models/plates/plate_{i + 1:02d}.glb'},
                        **({'grass': f'/models/plates/grass_{i + 1:02d}.webp'}
                           if os.path.exists(os.path.join(OUT, 'plates', f'grass_{i + 1:02d}.webp')) else {}))
                   for i, t in enumerate(PLATES)],
        # Trees are on the first screen (most of the board's look, and the felling hazard).
        'board': ['/models/road_and_water.glb', '/models/props/camp.glb', '/models/props/flora.glb'],
        'jeep': '/models/jeep.glb',
        'road_path': '/models/road_path.json',
        'props': [f'/models/props/{g}.glb' for g in PROP_GROUPS if g != 'flora'],
        # The sapling is the felled acacia itself at a fifth of its size (no second copy of its texture).
        'repair': {'stump': '/models/props/stump.glb'},
        'animals': ['elephant', 'giraffe', 'lion', 'rhino', 'leopard', 'zebra', 'cheetah', 'hippo', 'buffalo', 'wildebeest'],
        'extras': {'wildebeest_lod': '/models/animals/wildebeest_lod.glb', 'vulture': '/models/animals/vulture.glb',
                   'gazelle': '/models/animals/gazelle.glb', 'crocodile': '/models/animals/crocodile.glb',
                   'explorer_m': '/models/animals/explorer_m.glb', 'explorer_f': '/models/animals/explorer_f.glb'},
        'scatter': '/models/scatter.glb',
    }
    with open(os.path.join(OUT, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(m, f, indent=1, ensure_ascii=False)
    return m


def export_all():
    rep = {'plates': [export_plate(t) for t in PLATES], 'road_and_water': export_road_water(),
           'props': export_props(), 'jeep': export_jeep(), 'scatter': export_scatter(), 'manifest': write_manifest()}
    with open(os.path.join(WORK, '_export_report.json'), 'w', encoding='utf-8') as f:
        json.dump(rep, f, indent=1, ensure_ascii=False)
    return rep


def queue_all(names=None):
    """export_all() in steps on a bpy.app.timers timer (one file group per tick, the whole run takes minutes).
    `names` limits it to some jobs (e.g. ['props', 'scatter']).
    Progress and results go to models/work/export/_export_report.json; poll it until 'done' is true."""
    import time
    jobs = [(f'plate_{t}', lambda t=t: export_plate(t)) for t in PLATES] + [
        ('road_and_water', export_road_water), ('props', export_props), ('jeep', export_jeep),
        ('scatter', export_scatter), ('manifest', write_manifest)]
    if names:
        jobs = [j for j in jobs if j[0] in names]
    rep = {'done': False, 'started': time.strftime('%H:%M:%S'), 'steps': {}}
    path = os.path.join(WORK, '_export_report.json')
    os.makedirs(WORK, exist_ok=True)

    def save():
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(rep, f, indent=1, ensure_ascii=False, default=str)

    def tick():
        if not jobs:
            rep['done'] = True
            rep['finished'] = time.strftime('%H:%M:%S')
            save()
            return None
        name, fn = jobs.pop(0)
        t0 = time.time()
        try:
            rep['steps'][name] = {'result': fn(), 's': round(time.time() - t0, 1)}
        except Exception as e:      # keep going; the report shows what failed
            restore()
            rep['steps'][name] = {'error': repr(e), 's': round(time.time() - t0, 1)}
        save()
        return 0.2

    save()
    bpy.app.timers.register(tick, first_interval=0.2)
    return path


def restore():
    """Gives renamed sources their names back (after an interrupted export)."""
    _clear(_scene())
