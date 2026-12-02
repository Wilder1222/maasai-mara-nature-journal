"""Scanned boulders from Poly Haven (CC0) as a shared rock library.

prepare() runs once after the models are imported with the MCP Poly Haven importer (1k): it decimates
each scan to ~30k triangles, centres it and scales its largest side to 1, saves the textures next to the
other scans as 8-bit files (EXR maps cost 4x the memory), and moves it into COL_Library/LIB_RockScans.
variant() then gives a tinted copy, so one scan can be grey granite on the kopje and sandstone elsewhere.
"""
import os
import bpy
import numpy as np

BASE = r'D:\study\projects\maasai-mara\models\scripts'
M = {}
exec(open(BASE + r'\materials.py', encoding='utf-8').read(), M)

SCANS = ['namaqualand_boulder_04', 'namaqualand_boulder_06', 'namaqualand_boulder_03', 'namaqualand_boulder_05',
         'boulder_01', 'rock_07']
TARGET_TRIS = 30000
TEXDIR = r'D:\study\projects\maasai-mara\models\textures\scans'


def library():
    lib = bpy.data.collections['COL_Library']
    c = bpy.data.collections.get('LIB_RockScans')
    if c is None:
        c = bpy.data.collections.new('LIB_RockScans')
        lib.children.link(c)
    return c


def _tris(me):
    return sum(len(p.vertices) - 2 for p in me.polygons)


def _decimate(ob):
    tris = _tris(ob.data)
    if tris <= TARGET_TRIS * 1.1:
        return tris
    mod = ob.modifiers.new('Dec', 'DECIMATE')
    mod.ratio = TARGET_TRIS / tris
    dg = bpy.context.evaluated_depsgraph_get()
    new = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    ob.modifiers.remove(mod)
    old = ob.data
    ob.data = new
    for m in old.materials:
        if m not in new.materials[:]:
            new.materials.append(m)
    bpy.data.meshes.remove(old)
    return _tris(new)


def _normalise(me):
    co = np.empty(len(me.vertices) * 3, dtype=np.float32)
    me.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    lo, hi = co.min(axis=0), co.max(axis=0)
    co = (co - (lo + hi) / 2) / float((hi - lo).max())
    me.vertices.foreach_set('co', co.ravel())
    me.update()
    return tuple(float(v) for v in (hi - lo) / (hi - lo).max())


def _externalise(img, path, data):
    """Write the image to `path` as an 8-bit file and return the reloaded image."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if img.packed_file is not None and path.endswith('.jpg'):
        with open(path, 'wb') as f:
            f.write(img.packed_file.data)
    else:
        w, h = img.size
        px = np.empty(w * h * 4, dtype=np.float32)
        img.pixels.foreach_get(px)
        tmp = bpy.data.images.new('tmp_' + os.path.basename(path), w, h, alpha=False, float_buffer=False)
        tmp.colorspace_settings.name = 'Non-Color'
        tmp.pixels.foreach_set(np.clip(px, 0, 1))
        tmp.filepath_raw = path
        tmp.file_format = 'PNG'
        tmp.save()
        bpy.data.images.remove(tmp)
    new = bpy.data.images.load(path, check_existing=True)
    if data:
        new.colorspace_settings.name = 'Non-Color'
    return new


def prepare():
    lib = library()
    report = {}
    for sid in SCANS:
        ob = bpy.data.objects.get(f'{sid}_LOD0') or bpy.data.objects.get(f'SCAN_{sid}')
        if ob is None:
            report[sid] = 'missing'
            continue
        tris = _decimate(ob) if ob.name.endswith('_LOD0') else _tris(ob.data)
        dims = _normalise(ob.data) if ob.name.endswith('_LOD0') else None
        old_cols = [c for c in ob.users_collection]
        for c in old_cols:
            c.objects.unlink(ob)
        lib.objects.link(ob)
        for c in old_cols:
            if c.name.endswith('_LOD0') and not c.objects and not c.children:
                bpy.data.collections.remove(c)
        ob.name = ob.data.name = f'SCAN_{sid}'
        mat = ob.data.materials[0]
        mat.name = f'MAT_Scan_{sid}'
        for n in mat.node_tree.nodes:
            if n.type == 'TEX_IMAGE' and n.image is not None and n.image.packed_file is not None:
                kind = 'diff' if '_diff' in n.image.name else 'nor_gl' if '_nor' in n.image.name else 'rough'
                ext = '.jpg' if kind == 'diff' else '.png'
                old = n.image
                n.image = _externalise(old, os.path.join(TEXDIR, sid, f'{sid}_{kind}_1k{ext}'), kind != 'diff')
                if old.users == 0:
                    bpy.data.images.remove(old)
        ob.data['scan_dims'] = dims or ob.data.get('scan_dims', (1, 1, 1))
        report[sid] = (tris, [round(d, 2) for d in ob.data['scan_dims']])
    return report


def scan_dims(sid):
    me = bpy.data.meshes.get(f'SCAN_{sid}')
    return tuple(me['scan_dims']) if me is not None and 'scan_dims' in me else None


def variant_material(sid, name, tint, hue=0.35):
    """Copy of the scan material that keeps the scan's detail but takes the art-directed `tint`."""
    base = bpy.data.meshes.get(f'SCAN_{sid}')
    if base is None:
        return None
    mat = bpy.data.materials.get(f'MAT_Scan_{sid}_{name}')
    if mat is None:
        mat = base.materials[0].copy()
        mat.name = f'MAT_Scan_{sid}_{name}'
        nt = mat.node_tree
        p = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
        diff = p.inputs['Base Color'].links[0].from_socket
        rgb = nt.nodes.new('ShaderNodeRGB')
        rgb.name = 'ScanTint'
        out = M['detail_mix'](nt, rgb.outputs['Color'], diff, hue=hue, contrast=(0.6, 1.3))
        nt.links.new(out, p.inputs['Base Color'])
    mat.node_tree.nodes['ScanTint'].outputs['Color'].default_value = M['hex_rgb'](tint)
    return mat


def place(name, sid, col, parent, loc, size, rot, mat):
    """Object that shares the scan mesh, scaled to `size` (full extents), with an object-level material."""
    me = bpy.data.meshes[f'SCAN_{sid}']
    dims = scan_dims(sid)
    ob = bpy.data.objects.new(name, me)
    bpy.data.collections[col].objects.link(ob)
    if parent is not None:
        ob.parent = parent
    ob.location = loc
    ob.rotation_euler = rot
    # Half-way between uniform (keeps the scan's shape) and an exact fit to `size` (keeps the layout).
    u = max(size)
    ob.scale = tuple((u ** 0.5) * (s / max(d, 1e-3)) ** 0.5 for s, d in zip(size, dims))
    ob.material_slots[0].link = 'OBJECT'
    ob.material_slots[0].material = mat
    return ob
