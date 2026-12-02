"""Rebuild the whole diorama scene from scratch (run in Blender through MCP)."""
import bpy
import time

BASE = r'D:\study\projects\maasai-mara\models\scripts'


def load(name):
    ns = {}
    exec(open(BASE + '\\' + name, encoding='utf-8').read(), ns)
    return ns


def build(stages=('board', 'water', 'road', 'vegetation', 'props', 'studio')):
    t0 = time.time()
    log = []
    M = load('materials.py')
    mats = M['build_materials']()
    B = load('board.py')
    made = B['build_board'](mats)
    log.append(('board', round(time.time() - t0, 1)))
    if 'water' in stages:
        load('water.py')['build_water'](made)
        log.append(('water', round(time.time() - t0, 1)))
    line = zline = None
    if 'road' in stages:
        line, zline = load('roads.py')['build_road'](made)
        log.append(('road', round(time.time() - t0, 1)))
    VG = load('vegetation.py')
    if 'vegetation' in stages and line is not None:
        VG['build_vegetation'](made, line)
        log.append(('vegetation', round(time.time() - t0, 1)))
    if 'props' in stages:
        load('props.py')['build_props'](made)
        log.append(('props', round(time.time() - t0, 1)))
    if 'vegetation' in stages:
        VG['add_leaves']()
        log.append(('leaves', round(time.time() - t0, 1)))
    # Render-time displacement; the Subdivision modifier must come after the scatter modifier.
    B['adaptive_subdivision'](True)
    if line is not None:
        J = load('jeep.py')
        J['build_jeep']()
        J['place_jeeps'](line, zline)
        log.append(('jeep', round(time.time() - t0, 1)))
    if 'studio' in stages:
        S = load('studio.py')
        S['build_sweep']()
        S['build_lights']()
        S['build_camera']()
        S['setup_render'](128)
        log.append(('studio', round(time.time() - t0, 1)))
    # Drop orphaned data from previous builds so the .blend stays small.
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.metaballs, bpy.data.node_groups, bpy.data.lights, bpy.data.cameras):
        for d in list(coll):
            if d.users == 0:
                coll.remove(d)
    bpy.ops.wm.save_mainfile()
    return made, log
