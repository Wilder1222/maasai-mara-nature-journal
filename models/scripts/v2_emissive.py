"""M5: night lights for the web board (doc: mat_emissive slot for headlights, tent windows, balloon burner and
campfire embers; the campfire loses its static flame, the app draws a shader flame instead).

Run inside the live Blender (Blender MCP):
    ns['v2e'] = runpy.run_path(r'D:\\study\\projects\\maasai-mara\\models\\scripts\\v2_emissive.py')
    ns['v2e']['build_all']()      # or campfire(), lights('jeep'), emission(0) before a daylight render

Each lit prop gets its own material mat_emissive_<prop>: a copy of its M1 material (same colour, normal and
roughness) plus an emission map, assigned on the object (slot link OBJECT), so the M1 meshes and materials in
PROP_SRC stay as they were. The emission map is a mask painted in UV space: every texel is traced back to its
point on the mesh (barycentric over its UV triangle) and lit by a rule on that point's position, normal and base
colour. One texture per prop, no extra draw call; the app scales emissiveIntensity with the time of day.

The campfire mesh becomes a copy (campfire_web) without the flame faces; the flame goes to flame_camp_static in
the collection RENDER_ONLY, which the Blender renders keep and the web export leaves out.
"""
import colorsys

import bmesh
import bpy
import numpy as np

SIZE = 512                      # emission map size (mostly black, so it compresses to a few KB)
PROPS = {                       # prop -> (objects, M1 material)
    'jeep': (('jeep',), 'MAT_jeep_lo'),
    'tent': (('tent_camp_1', 'tent_camp_2'), 'MAT_tent_lo'),
    'balloon': (('balloon',), 'MAT_balloon_lo'),
    'fire': (('fire_camp',), 'MAT_campfire_lo'),
}
# Jeep headlight lenses in the jeep mesh's own space (nose on -Y), found from the bright, grey lens texels.
LENSES = ((-0.293, -0.839, 0.481), (0.301, -0.840, 0.487))


def _smooth(x, a, b):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def _hsv(rgb):
    mx, mn = rgb.max(1), rgb.min(1)
    v = mx
    s = np.where(mx > 1e-6, (mx - mn) / np.maximum(mx, 1e-6), 0.0)
    r, g, b = rgb[:, 0], rgb[:, 1], rgb[:, 2]
    d = np.maximum(mx - mn, 1e-6)
    h = np.where(mx == r, ((g - b) / d) % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4)) / 6.0
    return np.stack([np.where(mx - mn > 1e-6, h, 0.0), s, v], 1)


def _basecolor_px(mat):
    img = next(n.image for n in mat.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image and 'basecolor' in n.image.name)
    w, h = img.size
    px = np.empty(w * h * 4, np.float32)
    img.pixels.foreach_get(px)
    return px.reshape(h, w, 4)[:, :, :3]


def raster(me, size=SIZE):
    """Face index, local position and face normal for every texel of a size x size map over me's active UVs
    (triangles only). Texels outside every UV triangle get face -1."""
    n = len(me.polygons)
    lt = np.empty(n, np.int32)
    me.polygons.foreach_get('loop_total', lt)
    if (lt != 3).any():
        raise ValueError(f'{me.name}: raster() needs a triangulated mesh')
    uv = np.empty(len(me.loops) * 2, np.float32)
    me.uv_layers.active.data.foreach_get('uv', uv)
    uv = uv.reshape(n, 3, 2) * size - 0.5
    vi = np.empty(len(me.loops), np.int32)
    me.loops.foreach_get('vertex_index', vi)
    co = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get('co', co)
    tri = co.reshape(-1, 3)[vi].reshape(n, 3, 3)
    fn = np.empty(n * 3, np.float32)
    me.polygons.foreach_get('normal', fn)
    fn = fn.reshape(n, 3)
    fid = np.full((size, size), -1, np.int32)
    bary = np.zeros((size, size, 3), np.float32)
    for f in range(n):
        a, b, c = uv[f]
        x0, x1 = int(np.floor(min(a[0], b[0], c[0]))), int(np.ceil(max(a[0], b[0], c[0])))
        y0, y1 = int(np.floor(min(a[1], b[1], c[1]))), int(np.ceil(max(a[1], b[1], c[1])))
        x0, y0 = max(x0, 0), max(y0, 0)
        x1, y1 = min(x1, size - 1), min(y1, size - 1)
        if x1 < x0 or y1 < y0:
            continue
        gx, gy = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
        den = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if abs(den) < 1e-12:
            continue
        w0 = ((b[1] - c[1]) * (gx - c[0]) + (c[0] - b[0]) * (gy - c[1])) / den
        w1 = ((c[1] - a[1]) * (gx - c[0]) + (a[0] - c[0]) * (gy - c[1])) / den
        w2 = 1 - w0 - w1
        inside = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
        if not inside.any():
            continue
        ys, xs = gy[inside], gx[inside]
        fid[ys, xs] = f
        bary[ys, xs] = np.stack([w0[inside], w1[inside], w2[inside]], 1)
    hit = fid >= 0
    pos = np.zeros((size, size, 3), np.float32)
    nor = np.zeros((size, size, 3), np.float32)
    t = tri[fid[hit]]
    pos[hit] = (t * bary[hit][:, :, None]).sum(1)
    nor[hit] = fn[fid[hit]]
    return fid, pos, nor


def _dilate(img, hit, steps=3):
    """Spreads lit texels into the empty gutters around UV islands (no dark fringe in the mip chain)."""
    img = img.copy()
    filled = hit.copy()
    for _ in range(steps):
        acc = np.zeros_like(img)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            acc = np.maximum(acc, np.roll(np.roll(img, dy, 0), dx, 1))
        grow = ~filled & (acc.max(2) > 0)
        img[grow] = acc[grow]
        filled |= grow
    return img


# --- rules: (pos, normal, base colour sRGB, hsv) per texel -> emission sRGB --------------------------------

def _rule_jeep(p, n, c, hsv):
    out = np.zeros_like(c)
    lens = _smooth(hsv[:, 2], 0.42, 0.72) * (hsv[:, 1] < 0.4)
    for cx, cy, cz in LENSES:
        d = np.hypot(p[:, 0] - cx, p[:, 2] - cz)
        k = (1 - _smooth(d, 0.045, 0.062)) * (p[:, 1] < cy + 0.04) * (n[:, 1] < -0.2) * lens
        out = np.maximum(out, k[:, None] * np.array([1.0, 0.95, 0.82]))
    return out


def _rule_tent(p, n, c, hsv):
    ax = np.abs(p[:, 0])
    side = np.sign(p[:, 0])
    # Windows: dark texels of the outer canvas on the long walls, in the window band.
    wall = (ax > 0.42) & (ax < 0.47) & (n[:, 0] * side > 0.7) & (p[:, 1] > -0.3) & (p[:, 1] < 0.83)
    band = _smooth(p[:, 2], 0.40, 0.43) * (1 - _smooth(p[:, 2], 0.64, 0.67))
    dark = 1 - _smooth(hsv[:, 2], 0.30, 0.46)
    win = wall * band * dark
    # Lantern light inside (seen through the open door): inner faces of the walls and roof, softer.
    c0 = np.array([0.0, 0.27, 0.62])
    to_c = c0 - p
    to_c /= np.maximum(np.linalg.norm(to_c, axis=1, keepdims=True), 1e-6)
    inner = (ax < 0.425) & (p[:, 1] > -0.29) & (p[:, 1] < 0.83) & (p[:, 2] > 0.36) & ((n * to_c).sum(1) > 0.35)
    k = np.maximum(win, inner * 0.55)
    return k[:, None] * np.array([1.0, 0.72, 0.38])


def _rule_balloon(p, n, c, hsv):
    r = np.hypot(p[:, 0], p[:, 1])
    # The burner in the middle of the frame (the frame's corner posts stand at r 0.11-0.16 and stay dark).
    burner = (r < 0.095) & (p[:, 2] > 0.29) & (p[:, 2] < 0.41)
    hot = 0.45 + 0.55 * _smooth(c[:, 0] - c[:, 1], 0.05, 0.35)
    radial = np.stack([p[:, 0], p[:, 1], np.zeros(len(p))], 1) / np.maximum(r, 1e-6)[:, None]
    inward = ((n * -radial).sum(1) > 0.25) | (n[:, 2] < -0.3)
    mouth = (p[:, 2] > 0.45) & (p[:, 2] < 0.68) & (r < 0.55) & inward
    k = np.maximum(burner * hot, mouth * 0.3 * (1 - _smooth(p[:, 2], 0.47, 0.68)))
    return k[:, None] * np.array([1.0, 0.52, 0.16])


def _rule_fire(p, n, c, hsv):
    r = np.hypot(p[:, 0], p[:, 1])
    # Fire-lit log faces: the bright orange to yellow texels round the hearth glow in their own colour.
    lit = (r < 0.24) & (p[:, 2] < 0.32) & (hsv[:, 0] > 0.02) & (hsv[:, 0] < 0.17) & (hsv[:, 1] > 0.3)
    k = lit * _smooth(hsv[:, 2], 0.6, 0.9)
    out = k[:, None] * c
    # Coals in the middle of the hearth.
    coal = (1 - _smooth(r, 0.06, 0.15)) * (p[:, 2] < 0.16)
    return np.maximum(out, coal[:, None] * np.array([1.0, 0.34, 0.07]))


RULES = {'jeep': _rule_jeep, 'tent': _rule_tent, 'balloon': _rule_balloon, 'fire': _rule_fire}


def emission_map(prop, size=SIZE):
    """Paints <prop>_emissive (size x size, sRGB, packed) from its rule; returns (image, lit texel share)."""
    objs, mat_name = PROPS[prop]
    me = bpy.data.objects[objs[0]].data
    fid, pos, nor = raster(me, size)
    hit = fid >= 0
    base = _basecolor_px(bpy.data.materials[mat_name])
    bh, bw = base.shape[:2]
    ys, xs = np.nonzero(hit)
    col = base[np.clip((ys + 0.5) * bh / size, 0, bh - 1).astype(int), np.clip((xs + 0.5) * bw / size, 0, bw - 1).astype(int)]
    em = np.zeros((size, size, 3), np.float32)
    em[hit] = np.clip(RULES[prop](pos[hit], nor[hit], col, _hsv(col)), 0, 1)
    em = _dilate(em, hit)
    name = f'{prop}_emissive'
    img = bpy.data.images.get(name)
    if img is not None and tuple(img.size) != (size, size):
        bpy.data.images.remove(img)
        img = None
    if img is None:
        img = bpy.data.images.new(name, size, size, alpha=False)
    img.colorspace_settings.name = 'sRGB'
    rgba = np.concatenate([em, np.ones((size, size, 1), np.float32)], 2)
    img.pixels.foreach_set(rgba.ravel())
    img.update()
    img.pack()
    return img, float((em.max(2) > 0.02).mean())


def material(prop):
    """mat_emissive_<prop>: the M1 material plus the emission map (strength 1), on the prop's objects."""
    objs, mat_name = PROPS[prop]
    src = bpy.data.materials[mat_name]
    name = f'mat_emissive_{prop}'
    m = bpy.data.materials.get(name)
    if m is None:
        m = src.copy()
        m.name = name
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    tex = nt.nodes.get('emission_map') or nt.nodes.new('ShaderNodeTexImage')
    tex.name = tex.label = 'emission_map'
    tex.image = bpy.data.images[f'{prop}_emissive']
    tex.location = (bsdf.location.x - 420, bsdf.location.y - 520)
    uv_src = next((l.from_node for l in nt.links if l.to_node.type == 'TEX_IMAGE' and l.to_socket.name == 'Vector'), None)
    if uv_src is not None and not tex.inputs['Vector'].is_linked:
        nt.links.new(uv_src.outputs[0], tex.inputs['Vector'])
    nt.links.new(tex.outputs['Color'], bsdf.inputs['Emission Color'])
    bsdf.inputs['Emission Strength'].default_value = 1.0
    for on in objs:
        o = bpy.data.objects[on]
        slot = o.material_slots[0]
        slot.link = 'OBJECT'
        slot.material = m
    return m


def emission(k):
    """Emission strength of every mat_emissive_* (1 for the export and night renders, 0 for daylight renders)."""
    for m in bpy.data.materials:
        if m.name.startswith('mat_emissive_') and m.use_nodes:
            b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
            b.inputs['Emission Strength'].default_value = k


def _islands(me):
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    lab = np.full(len(bm.faces), -1, np.int32)
    k = 0
    for f0 in bm.faces:
        if lab[f0.index] >= 0:
            continue
        stack = [f0]
        lab[f0.index] = k
        while stack:
            f = stack.pop()
            for e in f.edges:
                for g in e.link_faces:
                    if lab[g.index] < 0:
                        lab[g.index] = k
                        stack.append(g)
        k += 1
    bm.free()
    return lab


def _face_colours(me, base):
    h, w = base.shape[:2]
    n = len(me.polygons)
    uv = np.empty(len(me.loops) * 2, np.float32)
    me.uv_layers.active.data.foreach_get('uv', uv)
    uv = uv.reshape(n, 3, 2)
    acc = np.zeros((n, 3), np.float32)
    for u in (uv.mean(1), uv[:, 0], uv[:, 1], uv[:, 2]):
        x = np.clip((u[:, 0] % 1.0) * w, 0, w - 1).astype(int)
        y = np.clip((u[:, 1] % 1.0) * h, 0, h - 1).astype(int)
        acc += base[y, x]
    return acc / 4


def flame_faces(me):
    """The static flame of the Hyper3D campfire: islands of bright fire colour over the hearth, and anything
    above the tops of the logs (z 0.30 in the mesh's space)."""
    base = _basecolor_px(bpy.data.materials['MAT_campfire_lo'])
    hsv = _hsv(_face_colours(me, base))
    cen = np.empty(len(me.polygons) * 3, np.float32)
    me.polygons.foreach_get('center', cen)
    cen = cen.reshape(-1, 3)
    r = np.hypot(cen[:, 0], cen[:, 1])
    lab = _islands(me)
    bright = hsv[:, 2] > 0.85
    k = lab.max() + 1
    cnt = np.bincount(lab, minlength=k)
    frac = np.bincount(lab, bright.astype(np.float64), k) / cnt
    mean_r = np.bincount(lab, r.astype(np.float64), k) / cnt
    top = np.full(k, -1e9)
    np.maximum.at(top, lab, cen[:, 2])
    pure = (frac >= 0.85) & (mean_r < 0.2) & (top > 0.17)
    return pure[lab] | ((cen[:, 2] > 0.30) & (r < 0.3))


def campfire():
    """fire_camp on its own mesh without the static flame; the flame kept as flame_camp_static (renders only)."""
    o = bpy.data.objects['fire_camp']
    if bpy.data.objects.get('flame_camp_static') is not None:
        return {'skipped': 'flame already split off'}
    if o.data.name != 'campfire_web':
        me = o.data.copy()
        me.name = 'campfire_web'
        o.data = me
    me = o.data
    flame = flame_faces(me)
    # The flame as its own object, same transform, in RENDER_ONLY (not exported).
    fm = me.copy()
    fm.name = 'flame_camp_static'
    bm = bmesh.new()
    bm.from_mesh(fm)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if not flame[f.index]], context='FACES')
    bm.to_mesh(fm)
    bm.free()
    fo = bpy.data.objects.new('flame_camp_static', fm)
    fo.matrix_world = o.matrix_world.copy()
    col = bpy.data.collections.get('RENDER_ONLY')
    if col is None:
        col = bpy.data.collections.new('RENDER_ONLY')
        bpy.data.scenes['Board'].collection.children.link(col)
    col.objects.link(fo)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if flame[f.index]], context='FACES')
    bm.to_mesh(me)
    bm.free()
    me.update()
    return {'flame_faces': int(flame.sum()), 'campfire_faces': len(me.polygons)}


def _move_faces(src_me, dst_obj, mask):
    """Moves the faces in `mask` from src_me into dst_obj's mesh (same object space)."""
    part = src_me.copy()
    bm = bmesh.new()
    bm.from_mesh(part)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if not mask[f.index]], context='FACES')
    dst = bmesh.new()
    dst.from_mesh(dst_obj.data)
    tmp = bpy.data.meshes.new('_part')
    bm.to_mesh(tmp)
    bm.free()
    dst.from_mesh(tmp)       # appends
    dst.to_mesh(dst_obj.data)
    dst.free()
    bpy.data.meshes.remove(tmp)
    bpy.data.meshes.remove(part)
    bm = bmesh.new()
    bm.from_mesh(src_me)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if mask[f.index]], context='FACES')
    bm.to_mesh(src_me)
    bm.free()


def campfire_finish():
    """After campfire(): the flame tongues left on the logs go to flame_camp_static too, and the hole the
    flame leaves in the hearth bed is closed by a low mound of ash (textured from the bed's inner rim)."""
    import math
    o = bpy.data.objects['fire_camp']
    me = o.data
    if me.get('hearth'):
        return {'skipped': 'hearth already built'}
    base = _basecolor_px(bpy.data.materials['MAT_campfire_lo'])
    hsv = _hsv(_face_colours(me, base))
    cen = np.empty(len(me.polygons) * 3, np.float32)
    me.polygons.foreach_get('center', cen)
    cen = cen.reshape(-1, 3)
    r = np.hypot(cen[:, 0], cen[:, 1])
    shard = (hsv[:, 2] > 0.86) & (hsv[:, 0] > 0.095) & (r < 0.3) & (cen[:, 2] > 0.06)
    _move_faces(me, bpy.data.objects['flame_camp_static'], shard)
    # Bed rim: up-facing low faces round the hole, with their UV centroids.
    nrm = np.empty(len(me.polygons) * 3, np.float32)
    me.polygons.foreach_get('normal', nrm)
    nrm = nrm.reshape(-1, 3)
    cen = np.empty(len(me.polygons) * 3, np.float32)
    me.polygons.foreach_get('center', cen)
    cen = cen.reshape(-1, 3)
    r = np.hypot(cen[:, 0], cen[:, 1])
    uv = np.empty(len(me.loops) * 2, np.float32)
    me.uv_layers.active.data.foreach_get('uv', uv)
    uv = uv.reshape(-1, 3, 2).mean(1)
    rim = (cen[:, 2] < 0.1) & (r > 0.15) & (r < 0.3) & (nrm[:, 2] > 0.5)
    rim_xy, rim_uv = cen[rim, :2], uv[rim]

    def rim_uv_at(ang):
        q = np.array([0.21 * math.cos(ang), 0.21 * math.sin(ang)])
        return rim_uv[np.argmin(((rim_xy - q) ** 2).sum(1))]

    # Mound: centre, a middle ring and a rim ring tucked under the bed (z from the bed's height round the hole).
    n_seg = 28
    rng = np.random.default_rng(7)
    bm = bmesh.new()
    bm.from_mesh(me)
    uvl = bm.loops.layers.uv.active
    centre = bm.verts.new((0.0, 0.0, 0.100))
    mid, out = [], []
    for k in range(n_seg):
        a = 2 * math.pi * k / n_seg
        j = 1 + 0.08 * rng.standard_normal()
        mid.append(bm.verts.new((0.11 * j * math.cos(a), 0.11 * j * math.sin(a), 0.090 + 0.004 * rng.standard_normal())))
        out.append(bm.verts.new((0.26 * math.cos(a), 0.26 * math.sin(a), 0.072)))
    faces = []
    for k in range(n_seg):
        k1 = (k + 1) % n_seg
        faces.append(bm.faces.new((centre, mid[k], mid[k1])))
        faces.append(bm.faces.new((mid[k], out[k], out[k1])))
        faces.append(bm.faces.new((mid[k], out[k1], mid[k1])))
    for f in faces:
        f.material_index = 0
        f.smooth = True
        # One texel per face (the bed rim in the same direction): a UV triangle across the atlas would smear.
        c = f.calc_center_median()
        t = rim_uv_at(math.atan2(c.y, c.x))
        for loop in f.loops:
            loop[uvl].uv = t
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    me['hearth'] = 1
    me.update()
    return {'shards_moved': int(shard.sum()), 'mound_faces': len(faces), 'campfire_faces': len(me.polygons)}


def lights(prop):
    img, share = emission_map(prop)
    material(prop)
    return {'image': img.name, 'lit': round(share, 4)}


def build_all():
    rep = {'campfire': campfire(), 'hearth': campfire_finish()}
    for prop in PROPS:
        rep[prop] = lights(prop)
    return rep
