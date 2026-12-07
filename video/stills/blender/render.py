# Marketing stills from models/mara_v2_studio.blend (headless; the .blend is never saved):
#   blender -b models/mara_v2_studio.blend --python video/stills/blender/render.py -- <out_dir> <job> [<job> ...]
# jobs:
#   board_color   Board scene, app camera, textured, transparent background
#   board_clay    same view, every surface one matte white material (the white model)
#   board_top     orthographic top view, textured, transparent
#   animals       each species of the Rig scene alone, 3/4 front view, textured, transparent
#   elephant_wire the web elephant (10k faces) with its wireframe over it
#   elephant_raw  the Hyper3D source elephant (500k faces), same framing
import bpy, sys, os, math
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
OUT, JOBS = argv[0], argv[1:]
os.makedirs(OUT, exist_ok=True)
ROOT = os.path.dirname(os.path.dirname(bpy.data.filepath))
SAMPLES = int(os.environ.get('SAMPLES', '64'))


def setup(sc, w, h):
    r = sc.render
    r.resolution_x, r.resolution_y, r.resolution_percentage = w, h, 100
    r.film_transparent = True
    r.image_settings.file_format = 'PNG'
    r.image_settings.color_mode = 'RGBA'
    r.image_settings.color_depth = '8'
    sc.eevee.taa_render_samples = SAMPLES
    for attr in ('use_gtao', 'use_raytracing'):
        if hasattr(sc.eevee, attr):
            try:
                setattr(sc.eevee, attr, True)
            except Exception:
                pass
    bpy.context.window.scene = sc if bpy.context.window else sc


def render(sc, name):
    sc.render.filepath = os.path.join(OUT, name + '.png')
    with bpy.context.temp_override(scene=sc):
        bpy.ops.render.render(write_still=True, scene=sc.name)
    print('WROTE', sc.render.filepath)


def board_scene(clay=False):
    sc = bpy.data.scenes['Board']
    for c in sc.collection.children_recursive:
        if c.name in ('RENDER_ONLY', 'POINTS'):
            c.hide_render = True
    vl = sc.view_layers[0]
    if clay:
        m = bpy.data.materials.get('promo_clay') or bpy.data.materials.new('promo_clay')
        m.use_nodes = True
        bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        a = float(os.environ.get('CLAY', '0.40'))
        bsdf.inputs['Base Color'].default_value = (a, a, a * 0.97, 1)
        bsdf.inputs['Roughness'].default_value = 0.7
        vl.material_override = m
    else:
        vl.material_override = None
    return sc


def promo_scene(name):
    """An empty scene lit like the Rig scene (its world, its sun, its colour management), with a new camera."""
    rig = bpy.data.scenes['Rig']
    sc = bpy.data.scenes.new(name)
    sc.world = rig.world
    sc.collection.objects.link(bpy.data.objects['sun_rig'].copy())
    cam = bpy.data.objects.new(name + '_cam', bpy.data.cameras.new(name + '_cam'))
    sc.collection.objects.link(cam)
    sc.camera = cam
    sc.render.engine = rig.render.engine
    for k in ('view_transform', 'look', 'exposure', 'gamma'):
        setattr(sc.view_settings, k, getattr(rig.view_settings, k))
    return sc, cam


def frame_camera(cam, objs, direction, lens=50, pad=1.12, aspect=1.0):
    """Looks along -direction and fits the objects' bounding boxes to the frame (Blender's camera_fit_coords, so
    the render resolution must be set first), then backs off by `pad`."""
    sc = bpy.context.scene
    for s in bpy.data.scenes:
        if cam.name in s.objects:
            sc = s
    pts = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    d = Vector(direction).normalized()
    cam.data.type = 'PERSP'
    cam.data.lens = lens
    cam.data.sensor_fit = 'AUTO'
    cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
    centre = sum(pts, Vector()) / len(pts)
    cam.location = centre + d * 50
    # A camera made in this run is only in the depsgraph after an update (else the first fit comes back empty).
    sc.view_layers[0].update()
    deps = sc.view_layers[0].depsgraph
    flat = [v for p in pts for v in p]
    with bpy.context.temp_override(scene=sc):
        co, _ = cam.camera_fit_coords(deps, flat)
    dist = (Vector(co) - centre).dot(d)
    cam.location = Vector(co) + d * dist * (pad - 1)
    cam.data.clip_start = dist * 0.01
    cam.data.clip_end = dist * 20
    return centre, dist


def frame_camera_sphere(cam, objs, direction, lens=50, pad=1.12, aspect=1.0):
    pts = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    centre = (lo + hi) / 2
    radius = (hi - lo).length / 2
    cam.data.type = 'PERSP'
    cam.data.lens = lens
    fov = 2 * math.atan(cam.data.sensor_width / (2 * lens))
    if aspect < 1:
        fov *= aspect
    dist = radius * pad / math.sin(fov / 2)
    d = Vector(direction).normalized()
    cam.location = centre + d * dist
    cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
    cam.data.clip_start = dist * 0.01
    cam.data.clip_end = dist * 10
    return centre, radius


for job in JOBS:
    if job in ('board_color', 'board_clay'):
        sc = board_scene(clay=job == 'board_clay')
        print('VIEW', sc.view_settings.view_transform, sc.view_settings.look, sc.view_settings.exposure)
        # The app's camera direction, framed tight on the board (balloon and mountain included).
        app = bpy.data.objects['cam_app']
        cam = bpy.data.objects.get('promo_cam') or bpy.data.objects.new('promo_cam', bpy.data.cameras.new('promo_cam'))
        if cam.name not in sc.collection.objects:
            sc.collection.objects.link(cam)
        objs = [o for c in ('BOARD', 'PROPS') for o in bpy.data.collections[c].all_objects if o.type == 'MESH']
        sc.camera = cam
        setup(sc, 3840, 2160)
        frame_camera(cam, objs, app.matrix_world.to_3x3() @ Vector((0, 0, 1)), lens=50, pad=float(os.environ.get('PAD', '1.04')))
        render(sc, job)
    elif job == 'board_top':
        sc = board_scene()
        sc.camera = bpy.data.objects['cam_top']
        setup(sc, 2400, 2400)
        render(sc, job)
    elif job in ('animals', 'elephant_wire'):
        # The web animals (ANIM_SRC: <species>_lo, 10k-12k faces, facing -Y), one at a time in a studio scene.
        sc, cam = promo_scene('PromoAnimals')
        setup(sc, 1600, 1600)
        only = os.environ.get('ONLY', '').split(',') if os.environ.get('ONLY') else None
        for o in bpy.data.collections['ANIM_SRC'].objects:
            sp = o.name.replace('_lo', '')
            if job == 'elephant_wire' and sp != 'elephant':
                continue
            if job == 'animals' and only and sp not in only:
                continue
            sc.collection.objects.link(o)
            frame_camera(cam, [o], (0.75, -1.0, 0.42), lens=50, pad=1.06)
            extra = []
            if job == 'elephant_wire':
                dark = bpy.data.materials.new('promo_wire')
                dark.use_nodes = True
                b = next(n for n in dark.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
                b.inputs['Base Color'].default_value = (0.015, 0.015, 0.015, 1)
                b.inputs['Roughness'].default_value = 1
                w = o.copy()
                sc.collection.objects.link(w)
                mod = w.modifiers.new('wire', 'WIREFRAME')
                mod.thickness = max(o.dimensions) * float(os.environ.get('WIRE', '0.0012'))
                mod.use_replace = True
                mod.use_relative_offset = False
                for s in w.material_slots:
                    s.link = 'OBJECT'
                    s.material = dark
                extra.append(w)
            render(sc, f'animal_{sp}' if job == 'animals' else 'elephant_wire')
            for w in extra:
                bpy.data.objects.remove(w)
            sc.collection.objects.unlink(o)
    elif job == 'elephant_raw':
        # The Hyper3D source model imported into the same studio scene.
        sc, cam = promo_scene('PromoRaw')
        before = set(bpy.data.objects)
        with bpy.context.temp_override(scene=sc, view_layer=sc.view_layers[0], collection=sc.collection):
            bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, 'models/gen/hyper3d/animal_elephant_01/base_basic_pbr.glb'))
        new = [o for o in bpy.data.objects if o not in before]
        for o in new:
            if o.name not in sc.collection.all_objects:
                sc.collection.objects.link(o)
        meshes = [o for o in new if o.type == 'MESH']
        faces = sum(len(o.data.polygons) for o in meshes)
        print('RAW faces', faces, 'dims', [tuple(round(v, 2) for v in o.dimensions) for o in meshes], 'rot', [tuple(round(v, 2) for v in o.rotation_euler) for o in new if o.parent is None])
        rot = float(os.environ.get('RAW_ROT', '0'))
        if rot:
            for o in new:
                if o.parent is None:
                    o.rotation_mode = 'XYZ'
                    o.rotation_euler.z += math.radians(rot)
            bpy.context.view_layer.update()
        setup(sc, 1600, 1600)
        frame_camera(cam, meshes, (0.75, -1.0, 0.42), lens=50, pad=1.06)
        render(sc, 'elephant_raw')
