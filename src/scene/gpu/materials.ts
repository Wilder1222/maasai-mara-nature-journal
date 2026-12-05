import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, attribute, cameraViewMatrix, cos, cross, dFdx, dFdy, dot, exp, faceDirection, float, floor, fract, fwidth,
  length, luminance, materialColor, materialEmissive, materialRoughness, mix, modelScale, modelWorldMatrix,
  modelWorldMatrixInverse, normalGeometry, normalMap, normalView, normalWorld, normalize, positionGeometry,
  positionLocal, positionView, positionWorld, screenUV, sign, sin, smoothstep, texture, time, uniform, uv, vec2, vec3,
  vec4, viewportSharedTexture,
} from 'three/tsl'
import type { WaveField } from './waves'
import { grainTexture, leafTexture } from './noise'
import { caustics, charAmount, charColor, ecoMask, ecoMaskAt, emberGlow, FRESH, oilSheen } from '../eco'

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL node graphs are typed loosely here */
type Node = any

/** Shared wind: direction in the x/z plane and an overall strength the scene can ease. */
export const WIND = {
  dir: uniform(new THREE.Vector2(0.85, 0.53).normalize()),
  strength: uniform(1),
}

/**
 * Weather and time of day for the shaders (plan 9.3), eased every frame by Atmosphere.tsx:
 *   timeOfDay  uTimeOfDay, the hour on the sun track (0..24)
 *   rain       uRainIntensity (0..1): rain streaks and splashes, rings on the water
 *   wetness    uWetness (0..1): rises while it rains, dries within 30 s after; darker, glossier ground and rock
 *   dust       uDustIntensity (0..1): dust drifting with the wind
 *   windVec    uWindVec: wind direction times strength, in board units per second for the particles
 *   stars      stars and the Milky Way (0 by day, 1 on a clear night); fireflies (0..1); mist (morning, 0..1)
 *   light      how bright the scene light is now (1 at noon), for the unlit particles
 */
export const WEATHER = {
  timeOfDay: uniform(6.5).setName('uTimeOfDay'),
  rain: uniform(0).setName('uRainIntensity'),
  wetness: uniform(0).setName('uWetness'),
  dust: uniform(0).setName('uDustIntensity'),
  windVec: uniform(new THREE.Vector2(0.85, 0.53)).setName('uWindVec'),
  /** How far the wind has carried the air so far (the sum of windVec * dt): drifting dust and mist. */
  windTravel: uniform(new THREE.Vector2(0, 0)),
  stars: uniform(0),
  fireflies: uniform(0),
  mist: uniform(0),
  light: uniform(1),
  tint: uniform(new THREE.Color(1, 1, 1)),
}

/** Every enumerable property of a classic material onto a node material, as the renderer's own conversion does. */
function asNodeMaterial<T extends THREE.NodeMaterial>(m: T, src: THREE.Material): T {
  const skip = new Set(['uuid', 'id', 'type', 'version', 'userData', 'name', '_listeners'])
  for (const key in src) {
    if (skip.has(key) || key.startsWith('is')) continue
    ;(m as any)[key] = (src as any)[key]
  }
  m.name = src.name
  m.userData = { ...src.userData }
  return m
}

/** Rain rings: radius when a ring dies (board units, about 30 cm at the diorama's scale) and the widest crest drawn. */
const RING_R = 0.085
const RING_CREST = 0.012

/**
 * Rain on still water: rings that open where drops land, in two layers of cells, one ring per cell at a time. A ring
 * stays inside its cell (no cell edges show), so its centre keeps RING_R + RING_CREST from the cell's sides.
 * `pix` is the board units one pixel spans (taken outside, as derivatives need uniform control flow).
 * Returns (slope x, slope z, glint): the ripples' surface slope, radial (each ring is a small bump on the water),
 * and the light on the crests plus a dot where each drop lands. The bent reflections alone hardly change under an
 * even grey sky, so the glint is what shows the rings; it is anti-aliased, and far off (rings a few pixels wide)
 * only the dots are left, as a shimmer.
 */
const rainRings = Fn(([p, pix]: [Node, Node]) => {
  const layer = (q: Node, cell: number, rate: number, seed: number) => {
    const g = q.div(cell)
    const c = floor(g), f = fract(g)
    const h1 = fract(sin(dot(c, vec2(127.1 + seed, 311.7))).mul(43758.5453))
    const h2 = fract(sin(dot(c, vec2(269.5, 183.3 + seed))).mul(43758.5453))
    const edge = (RING_R + RING_CREST) / cell
    const centre = vec2(h1, h2).mul(1 - 2 * edge).add(edge)
    const age = fract(time.mul(rate).add(h1.mul(3.7)).add(h2.mul(1.3)))
    const d = f.sub(centre).mul(cell)                        // board units from the ring's centre
    const r = length(d)
    const x = r.sub(age.sqrt().mul(RING_R))                  // from the crest, which spreads fast, then slows
    const fade = float(1).sub(age).mul(float(1).sub(age)).mul(age.mul(12).min(1))
    const bump = exp(x.mul(x).mul(-2500)).mul(fade)
    const slope = d.div(r.max(1e-4)).mul(x.mul(-30).mul(bump))
    const crest = float(1).sub(smoothstep(0, pix.mul(1.2).clamp(0.004, RING_CREST), abs(x))).mul(fade)
    const drop = float(1).sub(smoothstep(0, pix.mul(1.4).max(0.01), r)).mul(float(1).sub(age.mul(7)).max(0))
    return vec3(slope, crest.mul(float(1).sub(smoothstep(0.008, 0.014, pix))).add(drop.mul(0.8)))
  }
  return layer(p, 0.34, 0.95, 0).add(layer(p.add(vec2(0.117, 0.071)), 0.42, 0.75, 13))
})

/** rainRings while it rains; dry, the branch on the uniform skips the work. */
const ringsInRain = Fn(([p, pix]: [Node, Node]) => {
  const px = pix.toVar()                    // evaluated before the branch
  const out = vec3(0, 0, 0).toVar()
  If(WEATHER.rain.greaterThan(0.01), () => { out.assign(rainRings(p, px)) })
  return out
})

/** Colour of the rings' glint, times the weather's light: a cool white, dim at night. */
const ringGlint = (glint: Node) => vec3(0.78, 0.84, 0.9).mul(glint.mul(WEATHER.rain).mul(WEATHER.light.mul(0.6).add(0.4)))

export type WetKind = 'ground' | 'road' | 'rock' | 'wall'
/**
 * Wet look per surface (plan 9.3: rocks, mud and the sandy road get darker, roughness 0.85 -> 0.25):
 * dark = colour factor when soaked, rough = roughness when soaked, relief = normal-map strength when soaked,
 * up = only the faces that catch the rain, puddles = flat spots that collect water (smooth, with rain rings).
 * The mud plates stop at 0.36 and lose half their relief: at 0.25-0.3 every crinkle of their normal map caught a
 * light panel of the studio environment map as a white glint, and the far banks read as snow.
 */
const WET: Record<WetKind, { dark: number; rough: number; relief: number; up: boolean; puddles: boolean }> = {
  ground: { dark: 0.6, rough: 0.36, relief: 0.5, up: true, puddles: true },
  road: { dark: 0.56, rough: 0.26, relief: 0.6, up: true, puddles: true },
  rock: { dark: 0.66, rough: 0.22, relief: 1, up: false, puddles: false },
  wall: { dark: 0.74, rough: 0.4, relief: 1, up: false, puddles: false },
}

/**
 * Plate tops, strata walls, the road, kopje rocks and termite mounds: their own material (colour and normal
 * maps) with uWetness on top. Dry (uWetness 0) it draws exactly as before.
 */
export function wetMaterial(src: THREE.Material, kind: WetKind) {
  const m = asNodeMaterial(new THREE.MeshStandardNodeMaterial(), src)
  const w = WET[kind]
  const up = normalWorld.y.clamp(0, 1)
  // Faces open to the sky soak first; walls and the flanks of rocks stay a little drier.
  const exposure = w.up ? smoothstep(0.2, 0.75, up) : mix(float(0.55), float(1), up)
  const wet = WEATHER.wetness.mul(exposure)
  let darken: Node = mix(float(1), float(w.dark), wet)
  let rough: Node = mix(materialRoughness, float(w.rough), wet)
  let glow: Node = null
  if (w.puddles) {
    // Puddles on flat ground, in patches about a metre across, once the ground is soaked; rain rings on them.
    const n = texture(grainTexture(), positionWorld.xz.div(1.6)).r
    const puddle = smoothstep(0.6, 0.67, n).mul(smoothstep(0.975, 0.995, up)).mul(smoothstep(0.45, 0.9, WEATHER.wetness))
    darken = darken.mul(mix(float(1), float(0.8), puddle))
    rough = mix(rough, float(0.08), puddle)
    const rings = ringsInRain(positionWorld.xz, length(fwidth(positionWorld.xz)))
    glow = materialEmissive.add(ringGlint(rings.z.mul(puddle).mul(0.3)))
  }
  if (m.normalMap && w.relief < 1) {
    // A film of water fills the fine relief as the ground soaks.
    const nm = normalMap(texture(m.normalMap), uniform(m.normalScale).mul(mix(float(1), float(w.relief), WEATHER.wetness)))
    nm.normalMapType = m.normalMapType
    m.normalNode = nm
  }
  const base = vec4(materialColor)
  let color: Node = base.rgb.mul(darken)
  if (kind === 'ground' || kind === 'road') {
    // Plan 9.1 eco mask: a wildfire chars the ground (ember line at its front), the regrowth greens it again.
    const e = ecoMask()
    const burnt = charAmount(e.r)
    color = mix(color, charColor(), burnt)
    color = mix(color, FRESH.mul(luminance(color).mul(0.8).add(0.35)), e.g.mul(0.5))
    rough = mix(rough, float(0.97), burnt)
    glow = (glow ?? materialEmissive).add(emberGlow(e.a, e.r))
  }
  if (glow) m.emissiveNode = glow
  m.colorNode = vec4(color, base.a)
  m.roughnessNode = rough
  return m
}

/**
 * Tufts of the wildfire meadow (MAT_grass_tuft): their own material, charred where the eco mask has burnt, with
 * the ember line on them while the fire spreads.
 */
export function charMaterial(src: THREE.Material) {
  const m = asNodeMaterial(new THREE.MeshStandardNodeMaterial(), src)
  const e = ecoMask()
  const base = vec4(materialColor)
  m.colorNode = vec4(mix(base.rgb, charColor(), charAmount(e.r)), base.a)
  m.emissiveNode = materialEmissive.add(emberGlow(e.a, e.r).mul(0.7))
  return m
}

/**
 * View-space normal bent by the screen-space gradient of a procedural height (Mikkelsen bump).
 * `height` is unitless; `strength` is its relief in board units (metres), so 0.01 = 1 cm bumps.
 */
const bumpNormal = Fn(([height, strength]: [Node, Node]) => {
  const n = normalView.mul(faceDirection).toVar()
  const dpdx = dFdx(positionView), dpdy = dFdy(positionView)
  const r1 = cross(dpdy, n), r2 = cross(n, dpdx)
  const det = dot(dpdx, r1)
  const grad = sign(det).mul(dFdx(height).mul(r1).add(dFdy(height).mul(r2)))
  return normalize(abs(det).mul(n).sub(grad.mul(strength)))
})

/** Triplanar texture sample with sharp blend weights (|n|^4), in the space of `p` and `n`. */
function triplanar(tex: THREE.Texture, p: Node, n: Node) {
  const a = abs(n), a2 = a.mul(a), w = a2.mul(a2)
  const ws = w.div(w.x.add(w.y).add(w.z).max(1e-4))
  return texture(tex, p.zy).mul(ws.x).add(texture(tex, p.xz).mul(ws.y)).add(texture(tex, p.xy).mul(ws.z))
}

function copyBasics(m: THREE.MeshStandardNodeMaterial, src: THREE.Material) {
  const s = src as THREE.MeshStandardMaterial
  m.name = src.name
  if (s.color) m.color.copy(s.color)
  m.roughness = s.roughness ?? 0.8
  m.metalness = s.metalness ?? 0
  m.vertexColors = s.vertexColors
  m.side = s.side
  m.map = s.map ?? null
  return m
}

/**
 * Water: FFT ripple normals, the bed seen through the surface (refracted copy of the frame behind
 * it), and the render's depth-driven colour from the export's RGBA vertex colour (rgb: what the
 * water adds, a: how much of the bed it hides). Reflections of sky and sun stay on top.
 * `materialColor` tints it (the pollution hazard turns it murky and less clear).
 */
export function waterMaterial(src: THREE.Material, waves: WaveField, river: boolean) {
  const m = new THREE.MeshPhysicalNodeMaterial()
  m.name = src.name
  m.roughness = 0.06
  m.metalness = 0
  m.ior = 1.333
  m.transparent = true
  m.depthWrite = false
  m.side = THREE.DoubleSide

  const rgba = attribute('color', 'vec4')
  const alpha = rgba.a
  const L = waves.size
  const wp = positionWorld.xz
  // The river runs along z; its ripples are stretched and carried downstream (as in the render).
  const stretch = river ? vec2(1.0, 0.32) : vec2(1.0, 1.0)
  const drift = river ? vec2(0.0, -0.09) : vec2(0.0, 0.0)
  const uvA = wp.mul(stretch).div(L).add(drift.mul(time))
  const rot = vec2(wp.x.mul(0.8).sub(wp.y.mul(0.6)), wp.x.mul(0.6).add(wp.y.mul(0.8)))
  const uvB = rot.mul(stretch).div(L * 0.41).add(vec2(0.37, 0.71)).add(drift.mul(time.mul(1.6)))
  const sA = texture(waves.texture, uvA).yz
  const sB = texture(waves.texture, uvB).yz
  const far = float(1).sub(smoothstep(0.8, 3.0, fwidth(uvA).length().mul(waves.resolution)))
  const shore = smoothstep(0.02, 0.3, alpha)
  const rings = ringsInRain(wp, length(fwidth(wp))).toVar()
  // Plan 9.1 eco mask: b = the oil film of a polluted pool (ragged edge from the grain noise), a = the cyan wave of
  // the purifying, g = the clear-water sparkle behind it.
  const eco = ecoMask()
  const grain = texture(grainTexture(), wp.div(0.7)).r
  const oil = smoothstep(grain.sub(0.15), grain.add(0.15), eco.b.mul(1.1))
  const slope = sA.mul(river ? 0.16 : 0.11).add(sB.mul(river ? 0.07 : 0.05)).mul(far.mul(0.75).add(0.25))
    .add(rings.xy.mul(WEATHER.rain).mul(far))
    .mul(shore)
    // An oil film calms the ripples.
    .mul(float(1).sub(oil.mul(0.75)))
  const nWorld = normalize(vec3(slope.x.negate(), 1, slope.y.negate()))
  const nView = normalize(cameraViewMatrix.mul(vec4(nWorld, 0)).xyz)
  m.normalNode = nView
  // Thin-film colours on the oil (by view angle and noise), the purifying wave, both dimmed at night.
  const sheen = oilSheen(grain.mul(1.7).add(float(1).sub(nView.z).mul(1.3)).add(time.mul(0.03)))
    .mul(vec3(0.7, 1.0, 0.55)).mul(oil.mul(0.035))
  // Only over the oil it clears (a fire front nearby never tints the pool).
  const wave = vec3(0.25, 0.9, 1.0).mul(eco.a.mul(eco.a).mul(smoothstep(0, 0.06, eco.b)).mul(2.4))
  m.emissiveNode = ringGlint(rings.z.mul(shore).mul(0.35))
    .add(sheen.mul(WEATHER.light))
    .add(wave.mul(WEATHER.light.mul(0.5).add(0.5)))

  m.colorNode = vec4(mix(rgba.rgb.mul(materialColor.rgb), vec3(0.02, 0.045, 0.015), oil.mul(0.9)), 1)
  // The viewport copy runs in its node's updateBefore, which needs a live render pass: keep it out of compileAsync.
  m.userData.viewportCopy = true
  // Bed behind the surface, bent by the ripples more where the water is deeper; caustics of the sun on the shallow
  // bed (brighter right after a purifying), hidden under oil.
  const bed = viewportSharedTexture(screenUV.add(nView.xy.mul(0.022).mul(alpha))).rgb
  const shine = caustics().mul(float(0.16).add(eco.g.mul(1.3))).mul(float(1).sub(oil)).mul(float(1).sub(alpha)).mul(WEATHER.light)
  m.backdropNode = bed.mul(shine.add(1))
  m.backdropAlphaNode = float(1).sub(alpha).mul(luminance(materialColor.rgb).clamp(0, 1)).mul(float(1).sub(oil.mul(0.85)))
  return m
}

export type SwayKind = 'grass' | 'reed' | 'flower' | 'bush'
const SWAY: Record<SwayKind, number> = { grass: 0.16, reed: 0.2, flower: 0.12, bush: 0.035 }

/**
 * Grass, reeds, flowers and bushes drawn as InstancedMesh: wind bends each instance from its base.
 * Needs the per-instance attribute iBase = (world x, y, z of the instance origin, world height).
 * In three r181 the instance matrix is applied before positionNode, so positionLocal is world space here.
 */
export function swayMaterial(src: THREE.Material, kind: SwayKind) {
  const m = copyBasics(new THREE.MeshStandardNodeMaterial(), src)
  m.side = THREE.DoubleSide
  const base = attribute('iBase', 'vec4')
  const p = positionLocal
  const h = p.y.sub(base.y).div(base.w.max(0.001)).clamp(0, 1)
  const bend = h.mul(h)
  const along = base.x.mul(WIND.dir.x).add(base.z.mul(WIND.dir.y))
  const gust = sin(along.mul(1.5).sub(time.mul(1.7))).mul(0.5)
    .add(sin(along.mul(3.9).sub(time.mul(3.1)).add(base.z.mul(2.3))).mul(0.22))
    .add(0.4)
  const flutter = sin(time.mul(6.3).add(base.x.mul(17.3)).add(base.z.mul(11.1))).mul(0.14)
  const amt = gust.add(flutter).mul(bend).mul(base.w).mul(SWAY[kind]).mul(WIND.strength)
  // Eco mask: a tuft the wildfire reached burns down to stubble (and grows back with the regrowth wave).
  const stub = float(1).sub(ecoMaskAt(base.xz).r.mul(0.72))
  const grown = base.xyz.add(p.sub(base.xyz).mul(vec3(1, stub, 1)))
  m.positionNode = grown.add(vec3(WIND.dir.x.mul(amt), abs(amt).mul(bend).mul(-0.35), WIND.dir.y.mul(amt)).mul(stub))
  const e = ecoMask()
  const tone = vec4(materialColor)
  const burnt = mix(tone.rgb, charColor(), charAmount(e.r))
  m.colorNode = vec4(mix(burnt, FRESH, e.g.mul(0.45)), tone.a)
  return m
}

/** Board units covered by one leaf texture tile (16 x 16 leaves): leaves about 3 cm long. */
const LEAF_TILE = 0.48
/** Leaf colour relative to the smooth hull's vertex colour: deeper, richer green (as in the Blender leaf cards). */
const LEAF_TONE = vec3(0.6, 0.72, 0.52)

/**
 * Per-vertex height within its canopy (0 at the bottom, 1 at the top) for the wind bend, from the
 * geometry's own bounds. Shared geometries get it once; merged batches compute it per part first.
 */
export function addLeafTop(geometry: THREE.BufferGeometry) {
  if (geometry.getAttribute('leafTop')) return
  const pos = geometry.getAttribute('position')
  geometry.computeBoundingBox()
  const { min, max } = geometry.boundingBox!
  const span = Math.max(1e-6, max.y - min.y)
  const top = new Float32Array(pos.count)
  for (let i = 0; i < pos.count; i++) top[i] = (pos.getY(i) - min.y) / span
  geometry.setAttribute('leafTop', new THREE.BufferAttribute(top, 1))
}

/**
 * Leafy canopies and thorn scrub: the export's smooth leaf hull is shaded as thousands of small
 * leaves (a triplanar leaf-cell texture: dark crevices, a dome and a random brightness and hue per
 * leaf, darker and lighter clumps) and sways in the wind, more at the top.
 * Works in object space, so it sticks to the canopy: positions of the exported meshes are
 * quantised to [-1, 1] (modelScale restores board units); merged batches have an identity transform.
 * Needs the leafTop attribute (addLeafTop).
 */
export function leafMaterial(src: THREE.Material) {
  const m = copyBasics(new THREE.MeshStandardNodeMaterial(), src)
  m.side = THREE.DoubleSide
  const p = positionGeometry.mul(modelScale.x).div(LEAF_TILE)
  const t = triplanar(leafTexture(), p, normalGeometry)
  const shade = mix(float(0.4), float(1.15), t.r)
  const clump = mix(float(0.74), float(1.12), t.a)
  const hue = mix(vec3(1.08, 1.05, 0.78), vec3(0.88, 1.0, 1.06), t.b)
  m.colorNode = materialColor.rgb.mul(LEAF_TONE.mul(hue).mul(shade.mul(clump)))
  m.normalNode = bumpNormal(t.g, float(0.005))
  m.roughness = Math.max(0.72, m.roughness)

  // Wind: the whole crown leans and swings (phase by position along the wind), leaves rustle.
  const rest = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz
  const along = rest.x.mul(WIND.dir.x).add(rest.z.mul(WIND.dir.y))
  const sway = sin(along.mul(0.8).sub(time.mul(1.05))).mul(0.6).add(sin(along.mul(2.3).sub(time.mul(2.2))).mul(0.25))
  const top = attribute('leafTop', 'float')
  const rustle = vec3(
    sin(time.mul(5.1).add(rest.x.mul(23.0)).add(rest.z.mul(17.0))),
    0,
    cos(time.mul(4.3).add(rest.z.mul(21.0)).add(rest.x.mul(13.0))),
  ).mul(0.0022)
  const offset = vec3(WIND.dir.x, 0, WIND.dir.y).mul(sway.mul(0.011).mul(top)).add(rustle).mul(WIND.strength)
  m.positionNode = positionLocal.add(modelWorldMatrixInverse.mul(vec4(offset, 0)).xyz)
  return m
}

/**
 * Ground tops: the baked 1k colour texture plus fine grain and micro relief from a tileable noise
 * texture (two scales, the fine one turned so the tiles do not line up), so close views do not go
 * soft. Vertex colours are ignored here: GLTFLoader turns them on for every primitive with COLOR_0,
 * and the tops carry the same colour again, which would square it.
 */
export function groundMaterial(src: THREE.Material, keepVertexColors = false) {
  const m = copyBasics(new THREE.MeshStandardNodeMaterial(), src)
  m.vertexColors = keepVertexColors && m.vertexColors
  const map = (src as THREE.MeshStandardMaterial).map
  m.map = null
  if (!map) return m
  const g = grainTexture()
  const wp = positionWorld.xz
  // Coarse patches about 0.2 units across, fine grain about 2.5 cm.
  const coarse = texture(g, wp.div(0.8)).r.sub(0.5)
  const turned = vec2(wp.x.mul(0.8).sub(wp.y.mul(0.6)), wp.x.mul(0.6).add(wp.y.mul(0.8)))
  const fineTex = texture(g, turned.mul(4.75))
  const fine = fineTex.g.sub(0.5)
  const grit = fineTex.b
  const grain = coarse.mul(0.15).add(fine.mul(0.13)).sub(grit.mul(0.06))
  m.colorNode = texture(map).mul(grain.add(1))
  m.normalNode = bumpNormal(fine.add(coarse.mul(0.5)).add(grit.mul(0.3)), float(0.0015))
  return m
}

/** Shared flame brightness: the scene raises it after dark, when the flames light the camp. */
export const FLAME = { glow: uniform(1) }

/**
 * Campfire and wildfire flames: a camera-facing card (uv.y = 0 at the foot) shaded from two layers of the
 * ground-grain noise scrolling upwards. The noise bends the flame more towards the top, licks tongues out
 * of its tip and drives the colour from deep red at the edges through orange to a pale yellow core.
 * `seed` shifts the noise, so neighbouring flames do not move in step.
 */
export function flameMaterial(seed: number) {
  const m = new THREE.MeshBasicNodeMaterial()
  m.name = 'flame'
  m.transparent = true
  m.depthWrite = false
  m.side = THREE.DoubleSide
  m.fog = false
  const g = grainTexture()
  const s = float(seed)
  const p = uv()
  const t = time.mul(0.55)
  // Only the coarse fBm channel: the fine one drew a hatch of streaks through the flame.
  const n1 = texture(g, vec2(p.x.mul(0.45).add(s.mul(0.37)), p.y.mul(0.35).sub(t).add(s.mul(0.11)))).r
  const n2 = texture(g, vec2(p.x.mul(0.8).add(s.mul(0.71)).add(0.37), p.y.mul(0.6).sub(t.mul(1.7)))).r
  const n = n1.mul(0.6).add(n2.mul(0.4)).sub(0.5)
  const y = p.y
  const x = p.x.sub(0.5).add(n.mul(0.42).mul(y))
  const width = float(0.46).mul(float(1).sub(y).max(0).pow(0.6)).mul(smoothstep(0.0, 0.18, y).mul(0.45).add(0.55))
  const body = smoothstep(width, width.mul(0.25), abs(x))
  const tongues = smoothstep(0.98, 0.5, y.add(n.mul(0.7)))
  const foot = smoothstep(0.0, 0.07, y)
  const a = body.mul(tongues).mul(foot).clamp(0, 1)
  const heat = a.mul(float(1).sub(y.mul(0.6)))
  // Saturated core: AgX turns anything near white into white, and the flames then read as smoke.
  const deep = mix(vec3(0.9, 0.18, 0.02), vec3(1.0, 0.45, 0.07), smoothstep(0.08, 0.42, heat))
  m.colorNode = mix(deep, vec3(1.0, 0.8, 0.35), smoothstep(0.5, 0.9, heat)).mul(FLAME.glow)
  // A solid body with soft rims; a linear alpha left the flame a pale wisp over the ash.
  m.opacityNode = a.pow(0.6)
  return m
}
