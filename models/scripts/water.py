"""Water surfaces (river, waterhole, stepped rift pools) and the buffalo mud wallow."""
import bpy
import bmesh
import math
from mathutils import Vector

B = {}
exec(open(r'D:\study\projects\maasai-mara\models\scripts\board.py', encoding='utf-8').read(), B)
M = {}
exec(open(r'D:\study\projects\maasai-mara\models\scripts\materials.py', encoding='utf-8').read(), M)


# Clear blue-green water ("澄澈", "蓝绿水坑" in the design doc).
#   body:    colour that builds up in deep water (light scattered back by the water itself)
#   absorb:  absorption per metre of path (R, G, B) for light that reaches the bed and comes back
#   scatter: per-metre build-up of the body colour
#   flow:    ripple stretch along +Y (1 = still water, smaller = streaks along the river)
#   ripple:  bump height in metres
WATER = {
    'pond': dict(body='#246f6a', absorb=(14.0, 5.0, 5.5), scatter=4.0, flow=1.0, ripple=0.006),
    'river': dict(body='#2c7468', absorb=(12.0, 5.5, 7.0), scatter=4.5, flow=0.3, ripple=0.008),
}
SUN_PATH = 1.25   # path down to the bed in water depths (key sun is about 35 degrees up)
BED = '#6f5f45'   # wet riverbed colour of the top materials (materials.top, `wet`)


def water_material(kind='pond'):
    """Water whose colour follows the per-vertex 'depth' attribute.

    The bed shows through a transmissive surface tinted by Beer-Lambert absorption over the
    real path length (down to the bed, then up along the refracted view ray), and an opaque
    body colour takes over as the path gets longer. This stands in for a volume: a flat
    water sheet has no closed shell, and the shallow edge goes fully clear by itself."""
    cfg = WATER[kind]
    m, nt, clear = M['fresh']('MAT_Water_' + kind.capitalize())

    def op(o, a=None, b=None, loc=(0, 0), va=0.0, vb=0.0):
        return M['math_node'](nt, o, a, b, loc, va, vb).outputs[0]
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    geo.location = (-1900, 200)
    dep = nt.nodes.new('ShaderNodeAttribute')
    dep.attribute_type, dep.attribute_name = 'GEOMETRY', 'depth'
    dep.location = (-1900, -150)
    # Path length factor: SUN_PATH + 1 / cos(refracted view angle).
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    sep.location = (-1700, 200)
    nt.links.new(geo.outputs['Incoming'], sep.inputs[0])
    ci = op('ABSOLUTE', sep.outputs['Z'], loc=(-1550, 200))
    st2 = op('MULTIPLY', op('SUBTRACT', None, op('MULTIPLY', ci, ci, (-1400, 200)), (-1250, 200), va=1.0), None, (-1100, 200), vb=1 / 1.333 ** 2)
    ct = op('SQRT', op('SUBTRACT', None, st2, (-950, 200), va=1.0), loc=(-800, 200))
    k = op('ADD', op('DIVIDE', None, ct, (-650, 200), va=1.0), None, (-500, 200), vb=SUN_PATH)
    path = op('MULTIPLY', dep.outputs['Fac'], k, (-350, 100))
    tint = nt.nodes.new('ShaderNodeCombineColor')
    tint.location = (100, 350)
    for i, (ch, a) in enumerate(zip(('Red', 'Green', 'Blue'), cfg['absorb'])):
        nt.links.new(op('EXPONENT', op('MULTIPLY', path, None, (-200, 400 - 90 * i), vb=-a), loc=(-50, 400 - 90 * i)), tint.inputs[ch])
    opacity = op('SUBTRACT', None, op('EXPONENT', op('MULTIPLY', path, None, (-200, 50), vb=-cfg['scatter']), loc=(-50, 50)), (100, 50), va=1.0)

    # Ripples: a broad swell plus fine wind ripples, stretched along the river.
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.location = (-1700, -450)
    mp.inputs['Scale'].default_value = (1.0, cfg['flow'], 1.0)
    nt.links.new(geo.outputs['Position'], mp.inputs['Vector'])
    big = M['noise_tex'](nt, 5.0, 3, 0.5, (-1450, -400), mp.outputs['Vector'])
    big.inputs['Distortion'].default_value = 0.4
    fine = M['noise_tex'](nt, 24.0, 2, 0.45, (-1450, -700), mp.outputs['Vector'])
    height = op('ADD', big.outputs['Fac'], op('MULTIPLY', fine.outputs['Fac'], None, (-1200, -700), vb=0.35), (-1050, -500))
    bump = nt.nodes.new('ShaderNodeBump')
    bump.location = (-850, -500)
    bump.inputs['Strength'].default_value = 1.0
    bump.inputs['Distance'].default_value = cfg['ripple']
    nt.links.new(height, bump.inputs['Height'])
    body = nt.nodes.new('ShaderNodeBsdfPrincipled')
    body.location = (600, -450)
    body.inputs['Base Color'].default_value = M['hex_rgb'](cfg['body'])
    for s in (clear, body):
        s.inputs['Roughness'].default_value = 0.03
        s.inputs['IOR'].default_value = 1.333
        nt.links.new(bump.outputs['Normal'], s.inputs['Normal'])
    clear.inputs['Transmission Weight'].default_value = 1.0
    nt.links.new(tint.outputs['Color'], clear.inputs['Base Color'])
    mix = nt.nodes.new('ShaderNodeMixShader')
    mix.location = (900, -100)
    nt.links.new(opacity, mix.inputs['Fac'])
    nt.links.new(clear.outputs['BSDF'], mix.inputs[1])
    nt.links.new(body.outputs['BSDF'], mix.inputs[2])
    # Over tile seams the bed below is a gap with rounded tile rims. There the sheet turns opaque
    # and paints what a continuous bed would look like through the water: wet mud x tint, then body.
    seen = nt.nodes.new('ShaderNodeVectorMath')
    seen.operation = 'MULTIPLY'
    seen.location = (300, 600)
    seen.inputs[1].default_value = M['hex_rgb'](BED)[:3]
    nt.links.new(tint.outputs['Color'], seen.inputs[0])
    fill_col = nt.nodes.new('ShaderNodeMix')
    fill_col.data_type = 'RGBA'
    fill_col.location = (450, 600)
    ca, cb = [s for s in fill_col.inputs if s.type == 'RGBA'][:2]
    nt.links.new(opacity, fill_col.inputs[0])
    nt.links.new(seen.outputs['Vector'], ca)
    cb.default_value = M['hex_rgb'](cfg['body'])
    fill = nt.nodes.new('ShaderNodeBsdfPrincipled')
    fill.location = (600, 600)
    fill.inputs['Roughness'].default_value = 0.03
    fill.inputs['IOR'].default_value = 1.333
    nt.links.new(bump.outputs['Normal'], fill.inputs['Normal'])
    nt.links.new([s for s in fill_col.outputs if s.type == 'RGBA'][0], fill.inputs['Base Color'])
    seam = nt.nodes.new('ShaderNodeAttribute')
    seam.attribute_type, seam.attribute_name = 'GEOMETRY', 'seam'
    seam.location = (900, 300)
    mix2 = nt.nodes.new('ShaderNodeMixShader')
    mix2.location = (1100, -100)
    nt.links.new(seam.outputs['Fac'], mix2.inputs['Fac'])
    nt.links.new(mix.outputs['Shader'], mix2.inputs[1])
    nt.links.new(fill.outputs['BSDF'], mix2.inputs[2])
    out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
    out.location = (1300, -100)
    nt.links.new(mix2.outputs['Shader'], out.inputs['Surface'])
    return m


def water_depth(ob, ground, deepest=0.16, fallback=0.06):
    """Store the water depth above the ground's base mesh per vertex as the float attribute 'depth'.

    Vertices under the bank get 0, so the sheet turns clear right where it meets the shore.
    Rays that miss the top surface (tile seams, the board edge) would read the tile bottom, so
    any hit deeper than `deepest` counts as a miss and takes the mean of its neighbours."""
    from mathutils.bvhtree import BVHTree
    bm = bmesh.new()
    bm.from_mesh(ground.data)
    tree = BVHTree.FromBMesh(bm)
    bm.free()
    me = ob.data
    down = Vector((0.0, 0.0, -1.0))
    vals = []
    for v in me.vertices:
        hit = tree.ray_cast(Vector((v.co.x, v.co.y, v.co.z + 1.0)), down, 3.0)[0]
        d = None if hit is None else max(0.0, v.co.z - hit.z)
        vals.append(d if d is not None and d < deepest else None)
    nbr = [[] for _ in vals]
    for e in me.edges:
        a, b = e.vertices
        nbr[a].append(b)
        nbr[b].append(a)
    # 'seam' marks the missed vertices (1) and a soft ring around them (0.5).
    seam = [1.0 if d is None else 0.0 for d in vals]
    seam = [s if s else (0.5 if any(seam[j] for j in nbr[i]) else 0.0) for i, s in enumerate(seam)]
    sa = me.attributes.get('seam') or me.attributes.new('seam', 'FLOAT', 'POINT')
    sa.data.foreach_set('value', seam)
    for _ in range(40):
        todo = [i for i, d in enumerate(vals) if d is None]
        if not todo:
            break
        for i in todo:
            ds = [vals[j] for j in nbr[i] if vals[j] is not None]
            if ds:
                vals[i] = sum(ds) / len(ds)
    vals = [fallback if d is None else d for d in vals]
    att = me.attributes.get('depth') or me.attributes.new('depth', 'FLOAT', 'POINT')
    att.data.foreach_set('value', vals)
    return round(max(vals), 3) if vals else 0.0


def seam_band(ob, poly, inner=0.1, outer=0.17):
    """Raise 'seam' to 1 within `inner` of the tile outline, fading out by `outer`, for water that crosses a seam."""
    ring = [(p.x, p.y) for p in poly] + [(poly[0].x, poly[0].y)]
    att = ob.data.attributes['seam']
    for v, s in zip(ob.data.vertices, att.data):
        d = B['seg_dist'](Vector((v.co.x, v.co.y)), ring)
        s.value = max(s.value, 1.0 - B['smoothstep'](inner, outer, d))


def mud_material():
    m, nt, bsdf = M['fresh']('MAT_Mud_Wet')
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    n = M['noise_tex'](nt, 3.0, 5, 0.6, (-600, 0), geo.outputs['Position'])
    r = M['ramp'](nt, [(0.35, '#231912'), (0.6, '#30241a'), (0.8, '#3f3022')], (-350, 0))
    nt.links.new(n.outputs['Fac'], r.inputs['Fac'])
    nt.links.new(r.outputs['Color'], bsdf.inputs['Base Color'])
    rr = nt.nodes.new('ShaderNodeMapRange')
    rr.inputs['To Min'].default_value = 0.5
    rr.inputs['To Max'].default_value = 0.8
    nt.links.new(n.outputs['Fac'], rr.inputs['Value'])
    nt.links.new(rr.outputs['Result'], bsdf.inputs['Roughness'])
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = 0.5
    n2 = M['noise_tex'](nt, 14.0, 4, 0.6, (-600, -300), geo.outputs['Position'])
    nt.links.new(n2.outputs['Fac'], bump.inputs['Height'])
    nt.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    return m


def grid_shape(inside, bounds, z, step=0.08, clip=None):
    """Flat grid faces whose centres satisfy inside(x, y).

    Corners that fall outside the shape are pulled onto its outline (bisection toward the kept
    cells around them), so the sheet ends on the curve instead of a staircase of grid cells.
    With a tile outline as `clip`, a cell is kept when any corner lies in the outline and the
    corners outside are moved onto it. Pieces of one water body then meet along the tile seam
    with a clean edge instead of a staircase."""
    (x0, y0), (x1, y1) = bounds
    bm = bmesh.new()
    nx, ny = int((x1 - x0) / step) + 1, int((y1 - y0) / step) + 1
    vs = {}
    inc = {}
    kept = set()

    def vert(i, j):
        if (i, j) not in vs:
            vs[(i, j)] = bm.verts.new((x0 + i * step, y0 + j * step, z))
        return vs[(i, j)]

    def corner_in(i, j):
        if (i, j) not in inc:
            inc[(i, j)] = B['point_in'](clip, x0 + i * step, y0 + j * step)
        return inc[(i, j)]
    for i in range(nx):
        for j in range(ny):
            cx, cy = x0 + (i + 0.5) * step, y0 + (j + 0.5) * step
            if not inside(cx, cy):
                continue
            if clip is not None and not any(corner_in(i + a, j + b) for a, b in ((0, 0), (1, 0), (1, 1), (0, 1))):
                continue
            bm.faces.new((vert(i, j), vert(i + 1, j), vert(i + 1, j + 1), vert(i, j + 1)))
            kept.add((i, j))
    def edge_point(ax, ay, bx, by):
        """Point on the outline between (ax, ay) inside and (bx, by) outside."""
        lo, hi = 0.0, 1.0
        for _ in range(14):
            mid = (lo + hi) / 2
            if inside(ax + (bx - ax) * mid, ay + (by - ay) * mid):
                lo = mid
            else:
                hi = mid
        return ax + (bx - ax) * lo, ay + (by - ay) * lo
    # Every corner on the sheet's border goes onto the outline: corners outside are pulled in
    # toward the kept cells around them, corners inside are pushed out away from them.
    for (i, j), v in vs.items():
        cs = [(x0 + (i - a + 0.5) * step, y0 + (j - b + 0.5) * step) for a in (0, 1) for b in (0, 1) if (i - a, j - b) in kept]
        if len(cs) == 4:
            continue
        x, y = v.co.x, v.co.y
        cx, cy = sum(c[0] for c in cs) / len(cs), sum(c[1] for c in cs) / len(cs)
        if not inside(x, y):
            if inside(cx, cy):
                v.co.x, v.co.y = edge_point(cx, cy, x, y)
            continue
        dx, dy = x - cx, y - cy
        k = step / max(1e-9, math.hypot(dx, dy))
        ox, oy = x + dx * k, y + dy * k
        if not inside(ox, oy):
            v.co.x, v.co.y = edge_point(x, y, ox, oy)
    if clip is not None:
        ring = [Vector((p.x, p.y)) for p in clip]
        edges = list(zip(ring, ring[1:] + ring[:1]))
        for v in bm.verts:
            if B['point_in'](clip, v.co.x, v.co.y):
                continue
            p = Vector((v.co.x, v.co.y))
            best, q = 1e9, p
            for a, b in edges:
                ab = b - a
                c = a + ab * max(0.0, min(1.0, (p - a).dot(ab) / ab.length_squared))
                if (c - p).length < best:
                    best, q = (c - p).length, c
            v.co.x, v.co.y = q.x, q.y
    return bm


def finish(bm, name, mat, col='COL_Water', parent=None):
    if not bm.faces:
        bm.free()
        return None
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    bpy.data.collections[col].objects.link(ob)
    if parent:
        ob.parent = parent
    return ob


def build_water(made):
    for ob in list(bpy.data.collections['COL_Water'].all_objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    wmat, rmat, mmat = water_material('pond'), water_material('river'), mud_material()
    outlines = {t: made[t][2] for t in made}
    roots = {t: made[t][0] for t in made}
    point_in, seg_dist, smoothstep = B['point_in'], B['seg_dist'], B['smoothstep']
    WZ = B['WATER_Z']
    out = []
    # River, split along tile seams. The pieces are clipped to the raw (shared) cell outlines, so
    # they meet in the middle of the 7 cm seam and the sheet runs on over the gap.
    cells = B['cell_outlines']()
    for tile in ('wildebeest', 'camp', 'hippo'):
        def inside(x, y):
            width = 0.34 + 0.22 * smoothstep(-1.5, -4.5, y)
            return seg_dist(Vector((x, y)), B['RIVER']) < width * 0.86
        bm = grid_shape(inside, ((5.5, -6.5), (10.0, 6.5)), WZ, 0.06, clip=cells[tile])
        out.append(finish(bm, f'water_{tile}_river', rmat, parent=roots[tile]))
    # Elephant waterhole.
    (cx, cy), r = B['POND']
    bm = grid_shape(lambda x, y: math.hypot(x - cx, (y - cy) * 1.3) < r * 0.86, ((cx - r, cy - r), (cx + r, cy + r)), WZ, 0.05)
    out.append(finish(bm, 'water_elephant_pond', wmat, parent=roots['elephant']))
    # Zebra stepped rift pools: upper ring and lower basin.
    (ax, ay), ar, ad = B['TERRACES'][0]
    (bx, by), br, bd = B['TERRACES'][1]
    poly = outlines['zebra']
    ring = [(p.x, p.y) for p in poly] + [(poly[0].x, poly[0].y)]

    def in_board(x, y):
        # Stop 8 cm short of the board edge so the sheet ends under the rim, not out of the strata wall.
        return point_in(poly, x, y) and seg_dist(Vector((x, y)), ring) > 0.08
    # Each sheet runs one ground grid cell past its terrace wall, so the wall hides the sheet's edge.
    reach = B['GRID']
    upper = lambda x, y: math.hypot((x - ax) * 0.8, y - ay) < ar + reach and math.hypot((x - bx) * 0.8, y - by) >= br and in_board(x, y)
    lower = lambda x, y: math.hypot((x - bx) * 0.8, y - by) < br + reach and in_board(x, y)
    bm = grid_shape(upper, ((ax - 2.4, ay - 2.0), (ax + 2.4, ay + 2.0)), ad + 0.028, 0.05)
    out.append(finish(bm, 'water_zebra_upper', wmat, parent=roots['zebra']))
    bm = grid_shape(lower, ((bx - 1.6, by - 1.3), (bx + 1.6, by + 1.3)), bd + 0.03, 0.05)
    out.append(finish(bm, 'water_zebra_lower', wmat, parent=roots['zebra']))
    # Buffalo wallow: wet mud, not drinking water.
    (mx, my), mr = B['WALLOW']
    bm = grid_shape(lambda x, y: math.hypot(x - mx, (y - my) * 1.2) < mr * 0.62, ((mx - mr, my - mr), (mx + mr, my + mr)), -0.04, 0.05)
    out.append(finish(bm, 'SM_Mud_Wallow', mmat, col='COL_Props', parent=roots['buffalo']))
    for ob in out:
        if ob and ob.name.startswith('water_'):
            # Depth drives the colour; no shadow, so sunlight reaches the bed (Cycles has no refractive caustics here).
            tile = ob.parent.name[len('tile_'):]
            ob['max_depth'] = water_depth(ob, bpy.data.objects['ground_' + tile])
            if ob.name.endswith('_river'):
                seam_band(ob, outlines[tile])
            ob.visible_shadow = False
    return [o.name for o in out if o]
