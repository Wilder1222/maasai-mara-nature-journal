"""Procedural PBR materials for the diorama (matte clay look, roughness 0.72-0.92)."""
import bpy


def hex_rgb(h):
    h = h.lstrip('#')
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return (*lin, 1.0)


def fresh(name):
    m = bpy.data.materials.get(name)
    if m is None:
        m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    out.location = (900, 0)
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    bsdf.location = (600, 0)
    nt.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])
    return m, nt, bsdf


def ramp(nt, stops, loc, interp='LINEAR'):
    r = nt.nodes.new('ShaderNodeValToRGB')
    r.location = loc
    r.color_ramp.interpolation = interp
    els = r.color_ramp.elements
    while len(els) > 1:
        els.remove(els[-1])
    els[0].position, els[0].color = stops[0][0], hex_rgb(stops[0][1])
    for pos, col in stops[1:]:
        e = els.new(pos)
        e.color = hex_rgb(col)
    return r


def noise_tex(nt, scale, detail, rough, loc, vector=None, dims='3D'):
    n = nt.nodes.new('ShaderNodeTexNoise')
    n.location = loc
    n.noise_dimensions = dims
    n.inputs['Scale'].default_value = scale
    n.inputs['Detail'].default_value = detail
    n.inputs['Roughness'].default_value = rough
    if vector is not None:
        nt.links.new(vector, n.inputs['Vector'])
    return n


def math_node(nt, op, a=None, b=None, loc=(0, 0), va=0.0, vb=0.0, clamp=False):
    m = nt.nodes.new('ShaderNodeMath')
    m.operation = op
    m.location = loc
    m.use_clamp = clamp
    if a is not None:
        nt.links.new(a, m.inputs[0])
    else:
        m.inputs[0].default_value = va
    if b is not None:
        nt.links.new(b, m.inputs[1])
    else:
        m.inputs[1].default_value = vb
    return m


TEX = r'D:\study\projects\maasai-mara\models\textures'


def image(path, colour=True):
    import os
    img = bpy.data.images.load(path, check_existing=True) if os.path.exists(path) else None
    if img is not None and not colour:
        img.colorspace_settings.name = 'Non-Color'
    return img


def pbr_layer(nt, tex_id, scale, loc=(-1700, -900)):
    """Scanned CC0 texture (Poly Haven), box-projected in object space. Returns (colour, normal, rough) or None."""
    base = f'{TEX}\\{tex_id}\\{tex_id}'
    diff, nor, rough = image(base + '_diffuse_2k.jpg'), image(base + '_nor_gl_2k.jpg', False), image(base + '_rough_2k.jpg', False)
    if not (diff and nor and rough):
        return None
    tc = nt.nodes.new('ShaderNodeTexCoord')
    tc.location = loc
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.location = (loc[0] + 200, loc[1])
    mp.inputs['Scale'].default_value = (scale, scale, scale)
    nt.links.new(tc.outputs['Object'], mp.inputs['Vector'])
    outs = []
    for k, img in enumerate((diff, nor, rough)):
        t = nt.nodes.new('ShaderNodeTexImage')
        t.location = (loc[0] + 420, loc[1] - 280 * k)
        t.image = img
        t.projection = 'BOX'
        t.projection_blend = 0.3
        nt.links.new(mp.outputs['Vector'], t.inputs['Vector'])
        outs.append(t)
    nm = nt.nodes.new('ShaderNodeNormalMap')
    nm.location = (loc[0] + 700, loc[1] - 280)
    nm.inputs['Strength'].default_value = 1.0
    nt.links.new(outs[1].outputs['Color'], nm.inputs['Color'])
    return outs[0].outputs['Color'], nm.outputs['Normal'], outs[2].outputs['Color']


def displacement(m, tex_id, scale, height, midlevel=0.5, extra=(), tex_weight=1.0):
    """True displacement from the scan's height map, box-projected like pbr_layer.

    `extra` is a list of (float socket, weight) blended into the height (e.g. strata bands).
    Cycles only shows it on objects with an adaptive Subdivision modifier (board.adaptive_subdivision).
    """
    img = image(f'{TEX}\\{tex_id}\\{tex_id}_disp_2k.png', False)
    if img is None:
        return None
    nt = m.node_tree
    for n in [n for n in nt.nodes if n.name.startswith('Disp_')]:
        nt.nodes.remove(n)
    out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
    tc = nt.nodes.new('ShaderNodeTexCoord')
    tc.name = 'Disp_TC'
    tc.location = (-200, -1300)
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.name = 'Disp_Map'
    mp.location = (0, -1300)
    mp.inputs['Scale'].default_value = (scale, scale, scale)
    nt.links.new(tc.outputs['Object'], mp.inputs['Vector'])
    t = nt.nodes.new('ShaderNodeTexImage')
    t.name = 'Disp_Tex'
    t.location = (200, -1300)
    t.image = img
    t.projection = 'BOX'
    t.projection_blend = 0.3
    nt.links.new(mp.outputs['Vector'], t.inputs['Vector'])
    h = t.outputs['Color']
    if extra:
        acc = math_node(nt, 'MULTIPLY', h, None, (450, -1300), vb=tex_weight)
        acc.name = 'Disp_W0'
        for k, (sock, w) in enumerate(extra):
            mul = math_node(nt, 'MULTIPLY_ADD', sock, None, (450 + 150 * (k + 1), -1450), vb=w)
            mul.name = f'Disp_W{k + 1}'
            nt.links.new(acc.outputs[0], mul.inputs[2])
            acc = mul
        h = acc.outputs[0]
    d = nt.nodes.new('ShaderNodeDisplacement')
    d.name = 'Disp_Node'
    d.location = (1000, -1300)
    d.inputs['Midlevel'].default_value = midlevel
    d.inputs['Scale'].default_value = height
    nt.links.new(h, d.inputs['Height'])
    nt.links.new(d.outputs['Displacement'], out.inputs['Displacement'])
    m.displacement_method = 'BOTH'
    return d


def detail_mix(nt, base_col, tex_col, hue=0.3, contrast=(0.55, 1.35), loc=(-200, 400)):
    """Keep the art-directed base colour but borrow the scan's structure (and a little of its hue)."""
    bw = nt.nodes.new('ShaderNodeRGBToBW')
    bw.location = loc
    nt.links.new(tex_col, bw.inputs['Color'])
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.location = (loc[0] + 180, loc[1])
    mr.inputs['From Min'].default_value = 0.08
    mr.inputs['From Max'].default_value = 0.55
    mr.inputs['To Min'].default_value, mr.inputs['To Max'].default_value = contrast
    nt.links.new(bw.outputs['Val'], mr.inputs['Value'])
    cx = nt.nodes.new('ShaderNodeCombineXYZ')
    cx.location = (loc[0] + 360, loc[1])
    for s in ('X', 'Y', 'Z'):
        nt.links.new(mr.outputs['Result'], cx.inputs[s])
    vm = nt.nodes.new('ShaderNodeVectorMath')
    vm.operation = 'MULTIPLY'
    vm.location = (loc[0] + 540, loc[1])
    nt.links.new(base_col, vm.inputs[0])
    nt.links.new(cx.outputs['Vector'], vm.inputs[1])
    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.location = (loc[0] + 720, loc[1])
    mix.inputs['Factor'].default_value = hue
    nt.links.new(vm.outputs['Vector'], mix.inputs['A'])
    nt.links.new(tex_col, mix.inputs['B'])
    return mix.outputs['Result']


def strata():
    m, nt, bsdf = fresh('MAT_Strata')
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    geo.location = (-1400, 0)
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    sep.location = (-1200, 0)
    nt.links.new(geo.outputs['Position'], sep.inputs[0])
    n1 = noise_tex(nt, 1.6, 3, 0.55, (-1200, -250), geo.outputs['Position'])
    n2 = noise_tex(nt, 9.0, 4, 0.6, (-1200, -500), geo.outputs['Position'])
    w1 = math_node(nt, 'MULTIPLY_ADD', n1.outputs['Fac'], None, (-950, -250), vb=0.07)
    w1.inputs[2].default_value = -0.035
    w2 = math_node(nt, 'MULTIPLY_ADD', n2.outputs['Fac'], None, (-950, -500), vb=0.022)
    w2.inputs[2].default_value = -0.011
    z = math_node(nt, 'ADD', sep.outputs['Z'], w1.outputs[0], (-750, 0))
    z = math_node(nt, 'ADD', z.outputs[0], w2.outputs[0], (-600, 0))
    fac = math_node(nt, 'MULTIPLY_ADD', z.outputs[0], None, (-450, 0), vb=1 / 1.3)
    fac.inputs[2].default_value = 1.25 / 1.3
    bands = ramp(nt, [
        (0.00, '#4e3626'), (0.06, '#6b4a33'), (0.10, '#a87b52'), (0.18, '#c39468'), (0.22, '#d9b88d'),
        (0.30, '#b68657'), (0.36, '#8a5f3e'), (0.46, '#a6774c'), (0.52, '#d0a97a'), (0.60, '#b48254'),
        (0.66, '#c99f70'), (0.74, '#7d553a'), (0.80, '#b08355'), (0.86, '#d6b384'), (0.91, '#8b6240'),
        (0.95, '#6e4c34'), (1.0, '#5a3f2c'),
    ], (-250, 0))
    nt.links.new(fac.outputs[0], bands.inputs['Fac'])
    # Thin laminations inside each band.
    wave = nt.nodes.new('ShaderNodeTexWave')
    wave.location = (-250, -260)
    wave.wave_type = 'BANDS'
    wave.bands_direction = 'Z'
    wave.inputs['Scale'].default_value = 7.0
    wave.inputs['Distortion'].default_value = 3.0
    wave.inputs['Detail'].default_value = 3.0
    nt.links.new(geo.outputs['Position'], wave.inputs['Vector'])
    lam = ramp(nt, [(0.0, '#c9c0b4'), (0.5, '#ffffff'), (1.0, '#e4dccf')], (0, -260))
    nt.links.new(wave.outputs['Fac'], lam.inputs['Fac'])
    mix0 = nt.nodes.new('ShaderNodeMix')
    mix0.data_type = 'RGBA'
    mix0.blend_type = 'MULTIPLY'
    mix0.location = (150, 100)
    mix0.inputs['Factor'].default_value = 1.0
    nt.links.new(bands.outputs['Color'], mix0.inputs['A'])
    nt.links.new(lam.outputs['Color'], mix0.inputs['B'])
    # Grain: speckle variation across the face.
    grain = noise_tex(nt, 38.0, 2, 0.5, (-250, -520), geo.outputs['Position'])
    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.blend_type = 'MULTIPLY'
    mix.location = (350, 100)
    mix.inputs['Factor'].default_value = 0.25
    nt.links.new(mix0.outputs['Result'], mix.inputs['A'])
    nt.links.new(grain.outputs['Color'], mix.inputs['B'])
    bsdf.inputs['Roughness'].default_value = 0.9
    bump = nt.nodes.new('ShaderNodeBump')
    bump.location = (350, -300)
    bump.inputs['Strength'].default_value = 0.35
    bump.inputs['Distance'].default_value = 0.02
    nt.links.new(n2.outputs['Fac'], bump.inputs['Height'])
    scan = pbr_layer(nt, 'rock_06', 0.8)
    if scan:
        col, nrm, rough = scan
        nt.links.new(detail_mix(nt, mix.outputs['Result'], col, hue=0.1, contrast=(0.72, 1.22)), bsdf.inputs['Base Color'])
        nt.links.new(nrm, bump.inputs['Normal'])
        rr = nt.nodes.new('ShaderNodeMapRange')
        rr.inputs['To Min'].default_value, rr.inputs['To Max'].default_value = 0.78, 0.97
        nt.links.new(rough, rr.inputs['Value'])
        nt.links.new(rr.outputs['Result'], bsdf.inputs['Roughness'])
    else:
        nt.links.new(mix.outputs['Result'], bsdf.inputs['Base Color'])
    nt.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    # Relief: pale (harder) bands stand out, laminations add ridges, the rock scan breaks it all up.
    bw = nt.nodes.new('ShaderNodeRGBToBW')
    bw.location = (-50, -900)
    nt.links.new(bands.outputs['Color'], bw.inputs['Color'])
    hard = nt.nodes.new('ShaderNodeMapRange')
    hard.location = (100, -900)
    hard.inputs['From Min'].default_value = 0.05
    hard.inputs['From Max'].default_value = 0.45
    nt.links.new(bw.outputs['Val'], hard.inputs['Value'])
    displacement(m, 'rock_06', 0.8, 0.06, extra=[(hard.outputs['Result'], 0.45), (wave.outputs['Fac'], 0.15)],
                 tex_weight=0.4)
    return m


def top(name, colors, scale=1.4, patch=None, patch_amount=0.0, wet='#6f5f45', rough=0.86, speck=None,
        scan=None, scan_scale=1.0, scan_hue=0.3, disp=0.012):
    """Top soil/grass: three-tone noise, optional patches, scanned detail, wet riverbed below Z=-0.035."""
    m, nt, bsdf = fresh(name)
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    geo.location = (-1400, 0)
    n1 = noise_tex(nt, scale * 2.2, 6, 0.62, (-1100, 150), geo.outputs['Position'])
    base = ramp(nt, [(0.32, colors[0]), (0.5, colors[1]), (0.68, colors[2])], (-850, 150))
    nt.links.new(n1.outputs['Fac'], base.inputs['Fac'])
    fine = noise_tex(nt, 32.0, 3, 0.6, (-1100, 400), geo.outputs['Position'])
    fr = ramp(nt, [(0.35, '#d6d0c6'), (0.65, '#ffffff')], (-850, 400))
    nt.links.new(fine.outputs['Fac'], fr.inputs['Fac'])
    gm = nt.nodes.new('ShaderNodeMix')
    gm.data_type = 'RGBA'
    gm.blend_type = 'MULTIPLY'
    gm.location = (-650, 250)
    gm.inputs['Factor'].default_value = 1.0
    nt.links.new(base.outputs['Color'], gm.inputs['A'])
    nt.links.new(fr.outputs['Color'], gm.inputs['B'])
    col = gm.outputs['Result']
    if patch:
        n2 = noise_tex(nt, scale * 0.7, 3, 0.5, (-1100, -150), geo.outputs['Position'])
        pr = nt.nodes.new('ShaderNodeMapRange')
        pr.location = (-850, -150)
        pr.inputs['From Min'].default_value = 0.6 - patch_amount * 0.15
        pr.inputs['From Max'].default_value = 0.74 - patch_amount * 0.15
        pr.inputs['To Max'].default_value = 0.75
        nt.links.new(n2.outputs['Fac'], pr.inputs['Value'])
        mix = nt.nodes.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        mix.location = (-600, 0)
        mix.inputs['B'].default_value = hex_rgb(patch)
        nt.links.new(pr.outputs['Result'], mix.inputs['Factor'])
        nt.links.new(col, mix.inputs['A'])
        col = mix.outputs['Result']
    if speck:
        n3 = noise_tex(nt, 60.0, 1, 0.5, (-1100, -400), geo.outputs['Position'])
        sr = nt.nodes.new('ShaderNodeMapRange')
        sr.location = (-850, -400)
        sr.inputs['From Min'].default_value = 0.66
        sr.inputs['From Max'].default_value = 0.7
        nt.links.new(n3.outputs['Fac'], sr.inputs['Value'])
        mix = nt.nodes.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        mix.location = (-400, -100)
        mix.inputs['B'].default_value = hex_rgb(speck)
        nt.links.new(sr.outputs['Result'], mix.inputs['Factor'])
        nt.links.new(col, mix.inputs['A'])
        col = mix.outputs['Result']
    layer = pbr_layer(nt, scan, scan_scale) if scan else None
    if layer:
        col = detail_mix(nt, col, layer[0], hue=scan_hue)
    # Wet riverbed / pond floor where the surface dips below the water line.
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    sep.location = (-1100, -650)
    nt.links.new(geo.outputs['Position'], sep.inputs[0])
    wr = nt.nodes.new('ShaderNodeMapRange')
    wr.location = (-850, -650)
    wr.inputs['From Min'].default_value = -0.02
    wr.inputs['From Max'].default_value = -0.055
    nt.links.new(sep.outputs['Z'], wr.inputs['Value'])
    wmix = nt.nodes.new('ShaderNodeMix')
    wmix.data_type = 'RGBA'
    wmix.location = (-200, -200)
    wmix.inputs['B'].default_value = hex_rgb(wet)
    nt.links.new(wr.outputs['Result'], wmix.inputs['Factor'])
    nt.links.new(col, wmix.inputs['A'])
    nt.links.new(wmix.outputs['Result'], bsdf.inputs['Base Color'])
    rr = nt.nodes.new('ShaderNodeMapRange')
    rr.location = (200, -400)
    rr.inputs['To Min'].default_value = rough
    rr.inputs['To Max'].default_value = 0.45
    nt.links.new(wr.outputs['Result'], rr.inputs['Value'])
    nt.links.new(rr.outputs['Result'], bsdf.inputs['Roughness'])
    bump = nt.nodes.new('ShaderNodeBump')
    bump.location = (350, -250)
    bump.inputs['Strength'].default_value = 0.3
    bump.inputs['Distance'].default_value = 0.015
    n4 = noise_tex(nt, 24.0, 4, 0.6, (100, -600), geo.outputs['Position'])
    nt.links.new(n4.outputs['Fac'], bump.inputs['Height'])
    if layer:
        nt.links.new(layer[1], bump.inputs['Normal'])
    nt.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    if scan and disp:
        displacement(m, scan, scan_scale, disp)
    return m


def build_materials():
    mats = {'strata': strata()}
    # Scan sets per ground type; disp = displacement height in metres (bare stony ground gets the most).
    G = dict(scan='grass_ground', scan_hue=0.25, disp=0.01)
    D = dict(scan='dry_ground_rocks', scan_hue=0.22, disp=0.02)
    S = dict(scan='sparse_grass', scan_hue=0.28, disp=0.01)
    F = dict(scan='forest_ground_04', scan_hue=0.22, disp=0.012)
    mats['zebra'] = top('MAT_Top_GoldMeadow', ['#b8923e', '#c9a44b', '#d9bd6c'], patch='#8c8a3e', patch_amount=0.4, **G)
    mats['giraffe'] = top('MAT_Top_GoldGrass', ['#ae8a3b', '#c39f4a', '#d4b562'], patch='#9a8a44', patch_amount=0.3, **G)
    mats['wildebeest'] = top('MAT_Top_PaleGrass', ['#c7b06e', '#d9c58a', '#e6d6a2'], patch='#bfa565', patch_amount=0.2, **G)
    mats['elephant'] = top('MAT_Top_Woodland', ['#58702e', '#6e8a3a', '#8e9c48'], patch='#9c7b50', patch_amount=0.25, wet='#5e5a3c', **S)
    mats['rhino'] = top('MAT_Top_Laterite', ['#a24a28', '#b9562f', '#cc6d3f'], speck='#6f3a22', patch='#a5703c', patch_amount=0.15, **D)
    mats['buffalo'] = top('MAT_Top_Mud', ['#3f3226', '#4a3b2e', '#5c4936'], patch='#7e7a3c', patch_amount=0.35, wet='#2f261e', rough=0.6, **F)
    mats['cheetah'] = top('MAT_Top_Clay', ['#a9683a', '#c07a43', '#d29055'], patch='#c9a44b', patch_amount=0.35, speck='#8a4f2c', **D)
    mats['lion'] = top('MAT_Top_KopjeGrass', ['#b8964f', '#cdae6c', '#dcc283'], patch='#9e8d55', patch_amount=0.25, **G)
    mats['leopard'] = top('MAT_Top_Foothill', ['#7a6e3e', '#8e8a4a', '#a0985a'], patch='#9b8f7a', patch_amount=0.35, **D)
    mats['camp'] = top('MAT_Top_CampGrass', ['#7f8a40', '#8c9446', '#a9a05a'], patch='#d9be8a', patch_amount=0.15, **S)
    mats['hippo'] = top('MAT_Top_Riverbank', ['#6f8240', '#7e8e44', '#98a050'], patch='#6b5640', patch_amount=0.2, **S)
    return mats
