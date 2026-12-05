import * as THREE from 'three/webgpu'
import {
  Fn, cos, dot, float, floor, fract, fwidth, instanceIndex, length, lights, max, mix, normalLocal, positionLocal,
  positionWorld, select, sin, smoothstep, step, texture, time, uniform, uv, varying, vec2, vec3,
} from 'three/tsl'
import { WIND } from './gpu/materials'
import { grainTexture } from './gpu/noise'
import { charAmount, charColor, ecoMask, emberGlow, FRESH } from './eco'
import { asset } from '../asset'

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL node graphs are typed loosely here */
type Node = any

/**
 * Shell grass: the fur-like carpet of golden grass on the meadow plates (reference plates 4.2, 4.3, 4.6, 4.7).
 * The grass faces of a plate top are drawn SHELLS times, each copy a little higher along the normal; a cell noise
 * cuts every copy into blade cross-sections that thin out with height, so the stack reads as blades. The blades
 * take the colour of the ground under them, darker at the root, and lean with the shared wind.
 * Where they grow and how tall: a small mask in the plate's UV space (models/scripts/v2_grass.py, ~20 KB a plate).
 */
export const GRASS = {
  /** Blade height at mask 1, in board units (the 3D tufts are 0.1-0.2). */
  height: uniform(0.1),
  /** Shells drawn (the instance count of each grass mesh follows it): fewer in the 'lite' tier. */
  shells: uniform(10),
}
/** Shells in the 'lite' render tier (src/scene/quality.ts). */
export const LITE_SHELLS = 6
/*
 * Cost (Intel Arc iGPU, 1600x900, WebGPU, zebra meadow filling the view): every shell runs the full lit shader,
 * so the light count and the shell count set the price. All 8 scene lights and 12 shells: 48 fps; the sky lights
 * only (sun with its shadow, fill, sky) and 10 shells: 66-70 fps, the same colour (Lab L 66.8 both). Lambert
 * shading saves another 10 fps but darkens the meadow by 10 L (it has no rough sheen), so it is not used.
 * Debug A/B: ?debug&shells=12&gmat=std|lambert&glights=all|sky.
 */
const Q = new URLSearchParams(location.search)
const DBG = Q.has('debug')
const SHELLS = DBG && Q.get('shells') ? Math.max(2, Number(Q.get('shells'))) : 10
GRASS.shells.value = SHELLS
const GMAT = (DBG && Q.get('gmat')) || 'std'
const GLIGHTS = (DBG && Q.get('glights')) || 'sky'

interface Mask { tex: THREE.Texture; px: Uint8ClampedArray; w: number; h: number }

async function loadMask(u: string): Promise<Mask> {
  const r = await fetch(asset(u))
  if (!r.ok) throw new Error(`${u}: ${r.status}`)
  const bmp = await createImageBitmap(await r.blob())
  const c = new OffscreenCanvas(bmp.width, bmp.height)
  const g = c.getContext('2d')!
  g.drawImage(bmp, 0, 0)
  const px = g.getImageData(0, 0, bmp.width, bmp.height).data
  const tex = new THREE.Texture(bmp)
  // glTF UVs: v = 0 is the top row of the image, as in the mask file.
  tex.flipY = false
  tex.colorSpace = THREE.NoColorSpace
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true
  return { tex, px, w: bmp.width, h: bmp.height }
}

/** A float copy of a (possibly quantised, normalised) attribute, so it can be transformed. */
function toFloat(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) {
  const k = a.itemSize, out = new Float32Array(a.count * k)
  const get = [a.getX, a.getY, a.getZ, a.getW]
  for (let i = 0; i < a.count; i++) for (let j = 0; j < k; j++) out[i * k + j] = get[j].call(a, i)
  return new THREE.BufferAttribute(out, k)
}

/** The ground's triangles that touch the mask, in `space`'s coordinates (float attributes). */
function grassFaces(ground: THREE.Mesh, mask: Mask, space: THREE.Object3D) {
  const src = ground.geometry
  const uvA = src.getAttribute('uv')
  const pos = src.getAttribute('position')
  const index = src.getIndex()
  if (!uvA || !src.getAttribute('normal')) return null
  const at = (i: number) => {
    const x = Math.min(mask.w - 1, Math.max(0, Math.floor(uvA.getX(i) * mask.w)))
    const y = Math.min(mask.h - 1, Math.max(0, Math.floor(uvA.getY(i) * mask.h)))
    return mask.px[(y * mask.w + x) * 4]
  }
  const n = index ? index.count : pos.count
  const keep: number[] = []
  for (let t = 0; t < n; t += 3) {
    const a = index ? index.getX(t) : t, b = index ? index.getX(t + 1) : t + 1, c = index ? index.getX(t + 2) : t + 2
    if (at(a) > 6 || at(b) > 6 || at(c) > 6) keep.push(a, b, c)
  }
  if (!keep.length) return null
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', toFloat(pos))
  geo.setAttribute('normal', toFloat(src.getAttribute('normal')))
  geo.setAttribute('uv', toFloat(uvA))
  geo.setIndex(keep)
  space.updateMatrixWorld(true)
  geo.applyMatrix4(new THREE.Matrix4().copy(space.matrixWorld).invert().multiply(ground.matrixWorld))
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return { geo, faces: keep.length / 3 }
}

/** Wind offset (x/z, board units) of a blade point at relative height h: rolling gusts across the meadow. */
const windAt = Fn(([p, h]: [Node, Node]) => {
  const along = p.x.mul(WIND.dir.x).add(p.y.mul(WIND.dir.y))
  const gust = sin(along.mul(1.1).sub(time.mul(1.4))).mul(0.55)
    .add(sin(along.mul(2.9).sub(time.mul(2.6)).add(p.y.mul(1.7))).mul(0.25))
    .add(0.35)
  return WIND.dir.mul(gust.mul(h).mul(h).mul(GRASS.height).mul(0.6).mul(WIND.strength))
})

const rand = (c: Node, k: [number, number]) => fract(sin(dot(c, vec2(k[0], k[1]))).mul(43758.5453))

/**
 * One layer of blades on a cell grid of `cells` per board unit: x = 1 where shell height h cuts a blade,
 * y = that blade's random tone, z = h relative to that blade's height. Blades are rooted at a random point of
 * their cell, lean in a random direction, taper to a point, and are lo..hi (times the mask) tall. `px` (cells
 * per pixel) fattens them when they get small on screen, so far views show a soft carpet, not flickering dots.
 */
const blades = Fn(([q, h, mask, cells, lo, hi, rad, px]: Node[]) => {
  const g = q.mul(cells)
  const c = floor(g), f = fract(g)
  const r1 = rand(c, [127.1, 311.7]), r2 = rand(c, [269.5, 183.3]), r3 = rand(c, [419.2, 371.9])
  const lean = r3.mul(6.2832)
  const root = vec2(r1, r2).mul(0.6).add(0.2)
  const centre = root.add(vec2(cos(lean), sin(lean)).mul(h.mul(h).mul(0.25)))
  const tall = mix(lo, hi, r1.mul(0.6).add(r2.mul(0.4))).mul(mask)
  const far = smoothstep(0.25, 0.7, px)
  const top = mix(tall, mask.mul(0.72), far)
  const rel = h.div(top.max(0.001))
  const r = rad.mul(float(1).sub(rel.mul(0.85))).add(far.mul(0.75))
  const hit = step(length(f.sub(centre)), r).mul(step(h, top))
  return vec3(hit, r3, rel.clamp(0, 1))
})

function shellMaterial(groundMat: THREE.MeshStandardMaterial, mask: THREE.Texture, sky: THREE.Light[]) {
  const m = GMAT === 'lambert' ? new THREE.MeshLambertNodeMaterial() : new THREE.MeshStandardNodeMaterial()
  m.name = `grass_${groundMat.name}`
  if (m instanceof THREE.MeshStandardNodeMaterial) { m.roughness = 0.92; m.metalness = 0 }
  if (GLIGHTS === 'sky' && sky.length) m.lightsNode = lights(sky)
  m.side = THREE.FrontSide
  // No depth writes: GTAO reads the depth buffer, and thousands of blade edges in it come out as dark speckles.
  // The grass is drawn after the other opaque objects (renderOrder 1), so it still hides behind animals and
  // props and in front of their feet, and its shells go bottom first (instance 0), each painting over the last.
  m.depthWrite = false
  const level = varying(float(instanceIndex).add(1).div(GRASS.shells), 'vGrassLevel')
  m.positionNode = Fn(() => {
    const p = positionLocal.add(normalLocal.mul(GRASS.height.mul(level)))
    const w = windAt(p.xz, level)
    return p.add(vec3(w.x, 0, w.y))
  })()
  const wp = positionWorld.xz
  const q = wp.sub(windAt(wp, level))        // where this point's blade is rooted
  // Clumps about 10 cm across: taller and lighter, with lower, darker grass between them (what reads from afar).
  const g = grainTexture()
  const clump = smoothstep(0.32, 0.68, texture(g, q.div(0.45)).r.mul(0.7).add(texture(g, q.div(0.26).add(0.31)).g.mul(0.3)))
  // Eco mask (plan 9.1): where the wildfire burnt, the blades are stubble; the regrowth wave raises them again.
  const eco = ecoMask()
  const burnt = charAmount(eco.r)
  const k = texture(mask, uv()).r.mul(mix(float(0.5), float(1.05), clump)).mul(float(1).sub(burnt.mul(0.85)))
  const qb = vec2(q.x.mul(0.8).sub(q.y.mul(0.6)), q.x.mul(0.6).add(q.y.mul(0.8))).add(17.3)
  const a = blades(q, level, k, float(52), float(0.55), float(1.0), float(0.48), fwidth(q.x).mul(52))
  const b = blades(qb, level, k, float(83), float(0.3), float(0.8), float(0.42), fwidth(q.x).mul(83))
  const hit = max(a.x, b.x)
  const onA = a.x.greaterThan(0.5)
  const tone = select(onA, a.y, b.y)
  const rel = select(onA, a.z, b.z)            // height within its own blade: short blades get light tips too
  // The ground colour of the area, blurred (a coarse mip): the baked streaks of the flattened Hyper3D grass would
  // show through the blades otherwise; the blades bring their own detail.
  const base = groundMat.map
    ? mix(texture(groundMat.map, uv()).rgb, texture(groundMat.map, uv()).level(float(5)).rgb, 0.75)
    : vec3(groundMat.color.r, groundMat.color.g, groundMat.color.b)
  // Darker deep in the carpet (absolute height) and at each blade's root (relative height).
  const shade = mix(float(0.82), float(1.0), level).mul(mix(float(0.82), float(1.15), rel))
    .mul(tone.mul(0.18).add(0.91)).mul(mix(float(0.86), float(1.1), clump))
  const warm = mix(vec3(1, 1, 1), vec3(1.02, 1.04, 0.8), level)   // tips a little more straw-yellow
  const blade = mix(base.mul(warm), charColor(), burnt)
  m.colorNode = mix(blade, FRESH.mul(1.1), eco.g.mul(0.6)).mul(shade)
  // The burning front glows through the stubble.
  if (m instanceof THREE.MeshStandardNodeMaterial) m.emissiveNode = emberGlow(eco.a, eco.r).mul(0.6)
  m.opacityNode = hit
  m.alphaTest = 0.5
  return m
}

/**
 * Builds the grass for every plate with a mask (manifest plates[].grass). Returns a hidden group: the caller
 * shows it once its pipelines are compiled.
 */
export async function loadGrass(root: THREE.Object3D, plates: { tile: string; grass?: string }[], scene: THREE.Object3D) {
  const group = new THREE.Group()
  group.name = 'grass'
  group.visible = false
  // The sun, the fill and the sky light; the camp, campfire and jeep lights are off most of the time and far from
  // the meadows. A meadow with a wildfire spot (grass_<tile>) also takes that fire's light.
  const sky: THREE.Light[] = []
  const fires = new Map<string, THREE.Light>()
  scene.traverse(o => {
    if ((o as THREE.DirectionalLight).isDirectionalLight || (o as THREE.HemisphereLight).isHemisphereLight) sky.push(o as THREE.Light)
    const f = /^firelight_grass_([a-z]+)/.exec(o.name)
    if (f && (o as THREE.Light).isLight) fires.set(f[1], o as THREE.Light)
  })
  const jobs = plates.filter(p => p.grass).map(async p => {
    const ground = root.getObjectByName(`ground_${p.tile}`) as THREE.Mesh | undefined
    const mat = ground?.material as THREE.MeshStandardMaterial | undefined
    if (!ground?.isMesh || !mat || Array.isArray(mat)) return
    const mask = await loadMask(p.grass!)
    const faces = grassFaces(ground, mask, root)
    if (!faces) return
    const fire = fires.get(p.tile)
    const inst = new THREE.InstancedMesh(faces.geo, shellMaterial(mat, mask.tex, fire ? [...sky, fire] : sky) as unknown as THREE.Material, SHELLS)
    inst.name = `grass_${p.tile}`
    inst.renderOrder = 1
    inst.receiveShadow = true
    inst.castShadow = false
    inst.raycast = () => {}   // grass never blocks clicks
    inst.computeBoundingSphere()
    group.add(inst)
  })
  await Promise.all(jobs.map(j => j.catch(err => console.warn('grass', err))))
  return group.children.length ? group : null
}

/** Draws n shells (at most the count the meshes were built with) spread over the full blade height. */
export function setGrassShells(group: THREE.Object3D | null, n: number) {
  const k = Math.max(2, Math.min(SHELLS, Math.round(n)))
  GRASS.shells.value = k
  group?.children.forEach(c => { if ((c as THREE.InstancedMesh).isInstancedMesh) (c as THREE.InstancedMesh).count = k })
}
