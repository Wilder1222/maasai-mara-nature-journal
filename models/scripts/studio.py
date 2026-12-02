"""Warm ivory studio sweep, soft key/fill/rim lights and the overview camera."""
import bpy
import math
from mathutils import Vector


def link(ob, col):
    for c in ob.users_collection:
        c.objects.unlink(ob)
    bpy.data.collections[col].objects.link(ob)


def clear(col):
    for ob in list(bpy.data.collections[col].all_objects):
        bpy.data.objects.remove(ob, do_unlink=True)


def sweep_material():
    M = {}
    exec(open(r'D:\study\projects\maasai-mara\models\scripts\materials.py', encoding='utf-8').read(), M)
    m, nt, bsdf = M['fresh']('MAT_Studio_Ivory')
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    n = M['noise_tex'](nt, 0.6, 2, 0.5, (-600, 0), geo.outputs['Position'])
    r = M['ramp'](nt, [(0.35, '#e9dcc8'), (0.65, '#f3e8d8')], (-350, 0))
    nt.links.new(n.outputs['Fac'], r.inputs['Fac'])
    nt.links.new(r.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 0.95
    return m


def build_sweep(floor_z=-1.5):
    clear('COL_Studio')
    import bmesh
    bm = bmesh.new()
    # Floor that curves up into a back wall (cyclorama), centred behind the board.
    ys = [-60 + 3 * i for i in range(30)]          # floor towards the back wall
    rad = 18.0
    pts = [(y, floor_z) for y in ys if y < 30]
    for k in range(1, 17):
        a = (math.pi / 2) * k / 16
        pts.append((30 + rad * math.sin(a), floor_z + rad * (1 - math.cos(a))))
    pts.append((30 + rad, floor_z + rad + 30))
    xs = [-70, 70]
    rows = [[bm.verts.new((x, y, z)) for (y, z) in pts] for x in xs]
    for i in range(len(pts) - 1):
        bm.faces.new((rows[0][i], rows[1][i], rows[1][i + 1], rows[0][i + 1]))
    me = bpy.data.meshes.new('SM_Studio_Sweep')
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(sweep_material())
    ob = bpy.data.objects.new('SM_Studio_Sweep', me)
    # Rotate so the wall sits behind the board as seen from the south-west camera.
    ob.rotation_euler = (0, 0, math.radians(-35))
    bpy.data.collections['COL_Studio'].objects.link(ob)
    return ob


def light(name, kind, loc, energy, color, size=None, angle=None, rot=None, target=None):
    data = bpy.data.lights.get(name) or bpy.data.lights.new(name, kind)
    data.type = kind
    data.energy = energy
    data.color = color
    if kind == 'AREA':
        data.shape = 'DISK'
        data.size = size or 5
    if kind == 'SUN' and angle is not None:
        data.angle = math.radians(angle)
    ob = bpy.data.objects.new(name, data)
    ob.location = loc
    bpy.data.collections['COL_Lights'].objects.link(ob)
    if target is not None:
        d = Vector(target) - Vector(loc)
        ob.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    elif rot is not None:
        ob.rotation_euler = rot
    return ob


KEY_SUN = (-15.0, 5.5, 11.0)   # west-north-west, ~35 deg up: side light for the south-west camera
HDRI = r'D:\study\projects\maasai-mara\models\textures\hdri\syferfontein_18d_clear_2k.hdr'
IVORY = (0.86, 0.79, 0.70, 1)


def build_lights():
    clear('COL_Lights')
    # A small sun angle gives crisp, readable shadows; the HDRI sky does the fill.
    light('LGT_Key_Sun', 'SUN', KEY_SUN, 5.5, (1.0, 0.9, 0.76), angle=3, target=(0, 0, 0))
    light('LGT_Fill_Area', 'AREA', (12, -20, 8), 1200, (0.86, 0.9, 1.0), size=14, target=(0, 0, -0.5))
    light('LGT_Rim_Area', 'AREA', (6, 18, 10), 4000, (1.0, 0.85, 0.7), size=10, target=(0, 0, 0))
    build_world()


def hdri_sun_rotation(img, key=KEY_SUN):
    """Z rotation that puts the HDRI's brightest pixel (its sun) in the key light's direction."""
    import numpy as np
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    lum = px.reshape(h, w, 4)[..., :3].sum(axis=2)
    row, col = np.unravel_index(int(lum.argmax()), lum.shape)
    a = ((col + 0.5) / w - 0.5) * math.tau          # Blender: atan2(d.y, -d.x) = (u - 0.5) * tau
    sun_az = math.pi - a
    return sun_az - math.atan2(key[1], key[0])


def build_world(path=HDRI, strength=1.2, clamp=2.0):
    """HDRI sky for light and reflections, with its sun clamped away (the key lamp is the sun).

    Camera rays still see the warm ivory studio colour, so the backdrop look is unchanged.
    """
    w = bpy.data.worlds.get('WLD_Studio') or bpy.data.worlds.new('WLD_Studio')
    w.use_nodes = True
    nt = w.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputWorld')
    img = bpy.data.images.load(path, check_existing=True)
    tc = nt.nodes.new('ShaderNodeTexCoord')
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.name = 'HDRI_Mapping'
    mp.inputs['Rotation'].default_value = (0, 0, hdri_sun_rotation(img))
    env = nt.nodes.new('ShaderNodeTexEnvironment')
    env.image = img
    cl = nt.nodes.new('ShaderNodeVectorMath')
    cl.name = 'SunClamp'
    cl.operation = 'MINIMUM'
    cl.inputs[1].default_value = (clamp, clamp, clamp)
    sky = nt.nodes.new('ShaderNodeBackground')
    sky.name = 'Sky'
    sky.inputs['Strength'].default_value = strength
    ivory = nt.nodes.new('ShaderNodeBackground')
    ivory.inputs['Color'].default_value = IVORY
    ivory.inputs['Strength'].default_value = 0.38
    lp = nt.nodes.new('ShaderNodeLightPath')
    mix = nt.nodes.new('ShaderNodeMixShader')
    nt.links.new(tc.outputs['Generated'], mp.inputs['Vector'])
    nt.links.new(mp.outputs['Vector'], env.inputs['Vector'])
    nt.links.new(env.outputs['Color'], cl.inputs[0])
    nt.links.new(cl.outputs['Vector'], sky.inputs['Color'])
    nt.links.new(lp.outputs['Is Camera Ray'], mix.inputs['Fac'])
    nt.links.new(sky.outputs['Background'], mix.inputs[1])
    nt.links.new(ivory.outputs['Background'], mix.inputs[2])
    nt.links.new(mix.outputs['Shader'], out.inputs['Surface'])
    bpy.context.scene.world = w
    return w


def build_camera():
    clear('COL_Cameras')
    tgt = bpy.data.objects.new('EMPTY_CamTarget_Board', None)
    tgt.location = (0.6, 0.9, -0.75)
    bpy.data.collections['COL_Cameras'].objects.link(tgt)
    cam_data = bpy.data.cameras.new('CAM_Overview')
    cam_data.lens = 48
    cam_data.clip_end = 400
    cam = bpy.data.objects.new('CAM_Overview', cam_data)
    cam.location = (-18.4, -27.0, 17.6)
    bpy.data.collections['COL_Cameras'].objects.link(cam)
    c = cam.constraints.new('TRACK_TO')
    c.target = tgt
    c.track_axis = 'TRACK_NEGATIVE_Z'
    c.up_axis = 'UP_Y'
    # Shallow focus on the board centre: the miniature (tilt-shift) cue.
    cam_data.dof.use_dof = True
    cam_data.dof.focus_object = tgt
    cam_data.dof.aperture_fstop = 1.4
    bpy.context.scene.camera = cam
    return cam


def setup_render(samples=128):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.cycles.max_bounces = 6
    sc.view_settings.view_transform = 'AgX'
    sc.view_settings.look = 'AgX - Medium High Contrast'
    sc.view_settings.exposure = 0.0
    sc.render.resolution_x, sc.render.resolution_y = 1600, 900
    sc.render.film_transparent = False
    build_compositor()


# Post: soft fog-glow bloom on the sunlit highlights, a light warm-highlight / cool-shadow
# split grade, and a gentle vignette. The compositor works on scene-linear data before AgX.
GRADE = dict(glare=0.3, threshold=1.0, lift=(0.997, 1.0, 1.004), gain=(1.03, 1.0, 0.97), vignette=0.3)


def build_compositor(g=GRADE):
    """Blender 5 compositor: a node group with an Image output, set as scene.compositing_node_group."""
    sc = bpy.context.scene
    ng = bpy.data.node_groups.get('CMP_Mara') or bpy.data.node_groups.new('CMP_Mara', 'CompositorNodeTree')
    for n in list(ng.nodes):
        ng.nodes.remove(n)
    if not any(i.item_type == 'SOCKET' and i.in_out == 'OUTPUT' for i in ng.interface.items_tree):
        ng.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
    N, L = ng.nodes, ng.links
    rl = N.new('CompositorNodeRLayers')
    rl.location = (-900, 0)
    gl = N.new('CompositorNodeGlare')
    gl.location = (-650, 0)
    gl.inputs['Type'].default_value = 'Fog Glow'
    gl.inputs['Quality'].default_value = 'High'
    gl.inputs['Threshold'].default_value = g['threshold']
    gl.inputs['Strength'].default_value = g['glare']
    gl.inputs['Size'].default_value = 0.6
    cb = N.new('CompositorNodeColorBalance')
    cb.location = (-400, 0)
    cb.inputs['Type'].default_value = 'Lift/Gamma/Gain'
    cb.inputs[4].default_value = (*g['lift'], 1.0)
    cb.inputs[8].default_value = (*g['gain'], 1.0)
    em = N.new('CompositorNodeEllipseMask')
    em.location = (-650, -350)
    em.inputs['Size'].default_value = (0.85, 0.8)
    bl = N.new('CompositorNodeBlur')
    bl.location = (-400, -350)
    bl.inputs['Size'].default_value = (300, 300)
    vg = N.new('ShaderNodeMix')
    vg.location = (-150, 0)
    vg.data_type, vg.blend_type = 'RGBA', 'MULTIPLY'
    va, vb = [s for s in vg.inputs if s.type == 'RGBA'][:2]
    vg.inputs[0].default_value = g['vignette']
    out = N.new('NodeGroupOutput')
    out.location = (100, 0)
    L.new(rl.outputs['Image'], gl.inputs['Image'])
    L.new(gl.outputs['Image'], cb.inputs['Image'])
    L.new(cb.outputs['Image'], va)
    L.new(em.outputs['Mask'], bl.inputs['Image'])
    L.new(bl.outputs['Image'], vb)
    L.new([s for s in vg.outputs if s.type == 'RGBA'][0], out.inputs[0])
    sc.compositing_node_group = ng
    sc.render.use_compositing = True
    return ng


def final_render(path, cam='CAM_Overview', samples=256, res=(1600, 900), threshold=0.008):
    """Final still: adaptive sampling, OIDN denoise, compositor on. Restores the scene settings."""
    import os
    import time
    sc = bpy.context.scene
    r, c = sc.render, sc.cycles
    keep = (sc.camera, r.resolution_x, r.resolution_y, r.resolution_percentage, c.samples, c.adaptive_threshold,
            r.filepath, r.image_settings.file_format, c.use_denoising)
    try:
        sc.camera = bpy.data.objects[cam]
        r.resolution_x, r.resolution_y = res
        r.resolution_percentage = 100
        c.samples, c.adaptive_threshold = samples, threshold
        c.use_adaptive_sampling = c.use_denoising = True
        r.image_settings.file_format = 'PNG'
        r.filepath = path
        os.makedirs(os.path.dirname(path), exist_ok=True)
        t0 = time.time()
        bpy.ops.render.render(write_still=True)
        return path, round(time.time() - t0, 1)
    finally:
        (sc.camera, r.resolution_x, r.resolution_y, r.resolution_percentage, c.samples, c.adaptive_threshold,
         r.filepath, r.image_settings.file_format, c.use_denoising) = keep
