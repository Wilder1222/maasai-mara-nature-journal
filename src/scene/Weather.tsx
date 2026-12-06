import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three/webgpu'
import {
  abs, attribute, cameraPosition, cos, cross, exp, float, fract, length, mix, normalize, positionGeometry, positionWorld,
  sin, smoothstep, step, texture, time, uv, vec2, vec3,
} from 'three/tsl'
import { WEATHER } from './gpu/materials'
import { grainTexture } from './gpu/noise'
import type { Diorama } from './parse'
import type { Terrain } from './terrain'
import { useQuality, type Quality } from './quality'

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL node graphs are typed loosely here */
type Node = any

/**
 * Weather particles (plan 9.3), all moved by the GPU: every particle is one instance of a quad whose place is worked
 * out in the vertex shader from its own seed, the time and the weather uniforms, so the CPU only flips visibility.
 *   rain       streaks falling at a slant with the wind (uWindVec) onto the plates, each ending in a small splash
 *              ring where it lands on bare ground (none in the grass; rings on the water and in puddles come from
 *              their shaders)
 *   dust       soft ochre puffs and sand grains blown across the board (uDustIntensity)
 *   fireflies  glowing points dancing round the acacia crowns and along the banks after dark, each with a soft
 *              halo instead of a bloom pass
 *   mist       two thin sheets of golden mist over the water at sunrise
 * Counts follow the render tier (plan 4.13: rain 10,000 high / 3,000 lite).
 */
const COUNT: Record<Quality, { rain: number; dust: number; flies: number }> = {
  high: { rain: 10000, dust: 1400, flies: 2400 },
  lite: { rain: 3000, dust: 600, flies: 900 },
}
/** Rain: height of the column above the ground, seconds a splash lasts, slant per unit of wind. */
const RAIN_H = 4.2
const SPLASH_T = 0.32
const TILT = 1.6

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A quad for instancing: standing (x -0.5..0.5, y 0..1) or flat (x, z -0.5..0.5); uv 0..1. */
function quad(flat: boolean, name: string, data: Float32Array, count: number) {
  const g = new THREE.InstancedBufferGeometry()
  const p = flat ? [-0.5, 0, -0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5] : [-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0]
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2))
  g.setIndex([0, 1, 2, 2, 1, 3])
  g.setAttribute(name, new THREE.InstancedBufferAttribute(data, 4))
  g.instanceCount = count
  return g
}

function particles(geo: THREE.InstancedBufferGeometry, mat: THREE.Material, name: string, order: number) {
  const m = new THREE.Mesh(geo, mat)
  m.name = name
  m.frustumCulled = false   // placed by the shader: the quad's own bounds mean nothing
  m.renderOrder = order
  m.visible = false
  m.raycast = () => {}
  return m
}

/** Corner of a quad of `size` facing the camera at `c`: positionGeometry x -0.5..0.5, y 0..1 (centred here). */
function billboard(c: Node, size: Node) {
  const toCam = normalize(cameraPosition.sub(c))
  const right = normalize(cross(vec3(0, 1, 0), toCam))
  const up = cross(toCam, right)
  const q = positionGeometry
  return c.add(right.mul(q.x.mul(size))).add(up.mul(q.y.sub(0.5).mul(size)))
}

/** Where and when each drop falls: iDrop = (x, z, surface y, seed); seed < 0: no splash ring (water, or grass later). */
function rainDrops(terrain: Terrain, box: THREE.Box3, max: number) {
  const data = new Float32Array(max * 4)
  const r = rng(11)
  let n = 0
  for (let tries = 0; n < max && tries < max * 6; tries++) {
    const x = THREE.MathUtils.lerp(box.min.x, box.max.x, r()), z = THREE.MathUtils.lerp(box.min.z, box.max.z, r())
    const g = terrain.height(x, z)
    if (g === null) continue
    const w = terrain.waterLevel(x, z)
    const s = 0.02 + 0.96 * r()
    data.set([x, z, w !== null ? Math.max(w, g) : g, w !== null ? -s : s], n * 4)
    n++
  }
  return { data, n }
}

/**
 * Where the shell grass grows: a grid of `cell`-sized squares over `box`, set where the square's centre lies in a grass
 * face. Drops landing there make no splash ring: the carpet writes no depth, so a ring would float on top of it.
 */
function grassCover(grass: THREE.Object3D, box: THREE.Box3, cell = 0.08) {
  const nx = Math.max(1, Math.ceil((box.max.x - box.min.x) / cell)), nz = Math.max(1, Math.ceil((box.max.z - box.min.z) / cell))
  const grid = new Uint8Array(nx * nz)
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  const edge = (p: THREE.Vector3, q: THREE.Vector3, x: number, z: number) => (q.x - p.x) * (z - p.z) - (q.z - p.z) * (x - p.x)
  grass.updateMatrixWorld(true)
  grass.traverse(o => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    const pos = mesh.geometry.getAttribute('position'), index = mesh.geometry.getIndex()
    const n = index ? index.count : pos.count
    const at = (k: number) => (index ? index.getX(k) : k)
    for (let t = 0; t + 2 < n; t += 3) {
      a.fromBufferAttribute(pos, at(t)).applyMatrix4(mesh.matrixWorld)
      b.fromBufferAttribute(pos, at(t + 1)).applyMatrix4(mesh.matrixWorld)
      c.fromBufferAttribute(pos, at(t + 2)).applyMatrix4(mesh.matrixWorld)
      const i0 = Math.max(0, Math.ceil((Math.min(a.x, b.x, c.x) - box.min.x) / cell - 0.5))
      const i1 = Math.min(nx - 1, Math.floor((Math.max(a.x, b.x, c.x) - box.min.x) / cell - 0.5))
      const j0 = Math.max(0, Math.ceil((Math.min(a.z, b.z, c.z) - box.min.z) / cell - 0.5))
      const j1 = Math.min(nz - 1, Math.floor((Math.max(a.z, b.z, c.z) - box.min.z) / cell - 0.5))
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = box.min.x + (i + 0.5) * cell, z = box.min.z + (j + 0.5) * cell
        const e0 = edge(a, b, x, z), e1 = edge(b, c, x, z), e2 = edge(c, a, x, z)
        if ((e0 >= 0 && e1 >= 0 && e2 >= 0) || (e0 <= 0 && e1 <= 0 && e2 <= 0)) grid[j * nx + i] = 1
      }
    }
  })
  return (x: number, z: number) => {
    const i = Math.floor((x - box.min.x) / cell), j = Math.floor((z - box.min.z) / cell)
    return i >= 0 && j >= 0 && i < nx && j < nz && grid[j * nx + i] === 1
  }
}

/** Props the rain does not stop on: things in the air or that move, and the ground pieces the drops already use. */
const NO_COVER = /^(ground|water|road|wall|board|plate|grass|tuft|scatter|mist|weather|herd|jeep|animal|extra|balloon|fire|flame|smoke|trap|stump|sign)/i

/**
 * Tops of the props over the ground (tree crowns, tents, kopje rocks, termite mounds, logs): a `cell`-sized height grid
 * over `box`, the highest surface in each square. A drop over one stops there (and makes no splash ring) instead of
 * falling through to the ground.
 */
function coverTops(root: THREE.Object3D, box: THREE.Box3, cell = 0.04) {
  const nx = Math.max(1, Math.ceil((box.max.x - box.min.x) / cell)), nz = Math.max(1, Math.ceil((box.max.z - box.min.z) / cell))
  const top = new Float32Array(nx * nz).fill(-Infinity)
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  root.updateMatrixWorld(true)
  root.traverse(o => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return
    for (let it: THREE.Object3D | null = mesh; it && it !== root; it = it.parent) if (NO_COVER.test(it.name) || !it.visible) return
    const pos = mesh.geometry.getAttribute('position'), index = mesh.geometry.getIndex()
    const n = index ? index.count : pos.count
    const at = (k: number) => (index ? index.getX(k) : k)
    for (let t = 0; t + 2 < n; t += 3) {
      a.fromBufferAttribute(pos, at(t)).applyMatrix4(mesh.matrixWorld)
      b.fromBufferAttribute(pos, at(t + 1)).applyMatrix4(mesh.matrixWorld)
      c.fromBufferAttribute(pos, at(t + 2)).applyMatrix4(mesh.matrixWorld)
      const d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z)
      if (Math.abs(d) < 1e-12) continue
      const i0 = Math.max(0, Math.ceil((Math.min(a.x, b.x, c.x) - box.min.x) / cell - 0.5))
      const i1 = Math.min(nx - 1, Math.floor((Math.max(a.x, b.x, c.x) - box.min.x) / cell - 0.5))
      const j0 = Math.max(0, Math.ceil((Math.min(a.z, b.z, c.z) - box.min.z) / cell - 0.5))
      const j1 = Math.min(nz - 1, Math.floor((Math.max(a.z, b.z, c.z) - box.min.z) / cell - 0.5))
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = box.min.x + (i + 0.5) * cell, z = box.min.z + (j + 0.5) * cell
        const w1 = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / d
        const w2 = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / d
        const w3 = 1 - w1 - w2
        if (w1 < -1e-6 || w2 < -1e-6 || w3 < -1e-6) continue
        const y = w1 * a.y + w2 * b.y + w3 * c.y, k = j * nx + i
        if (y > top[k]) top[k] = y
      }
    }
  })
  return (x: number, z: number) => {
    const i = Math.floor((x - box.min.x) / cell), j = Math.floor((z - box.min.z) / cell)
    return i >= 0 && j >= 0 && i < nx && j < nz ? top[j * nx + i] : -Infinity
  }
}

/** The drop's clock: seconds since it left the cloud (t), seconds of falling (fall), its speed. */
function dropClock(d: Node) {
  const s = abs(d.w)
  const speed = mix(float(5.5), float(7.0), fract(s.mul(13.71)))
  const fall = float(RAIN_H).div(speed)
  const cycle = fall.add(SPLASH_T)
  const t = fract(time.div(cycle).add(s.mul(17.3))).mul(cycle)
  return { s, speed, fall, t }
}

function rainMaterial() {
  const m = new THREE.MeshBasicNodeMaterial()
  m.name = 'rain'
  m.transparent = true
  m.depthWrite = false
  m.side = THREE.DoubleSide
  const d = attribute('iDrop', 'vec4')
  const { speed, fall, t } = dropClock(d)
  const left = fall.sub(t)
  const vel = vec3(WEATHER.windVec.x.mul(TILT), speed.negate(), WEATHER.windVec.y.mul(TILT))
  const head = vec3(d.x, d.z, d.y).sub(vel.mul(left.max(0)))
  const axis = normalize(vel)
  const toCam = cameraPosition.sub(head)
  const side = normalize(cross(axis, toCam))
  // About a pixel wide at any distance (fov 32 deg, 900 px high), and as long as 50 ms of the fall.
  const width = length(toCam).mul(0.0009).max(0.004)
  const len = speed.mul(0.05)
  const q = positionGeometry
  const on = step(0, left).mul(step(0.02, WEATHER.rain))
  m.positionNode = head.add(axis.mul(q.y.mul(len)).negate().add(side.mul(q.x.mul(width))).mul(on))
  const v = uv()
  const a = float(1).sub(abs(v.x.sub(0.5)).mul(2)).mul(float(1).sub(v.y).mul(0.7).add(0.3))
  m.colorNode = vec3(0.8, 0.86, 0.93).mul(WEATHER.light.mul(0.75).add(0.25))
  m.opacityNode = a.mul(WEATHER.rain).mul(0.55)
  return m
}

function splashMaterial() {
  const m = new THREE.MeshBasicNodeMaterial()
  m.name = 'rain_splash'
  m.transparent = true
  m.depthWrite = false
  m.side = THREE.DoubleSide
  const d = attribute('iDrop', 'vec4')
  const { fall, t } = dropClock(d)
  const age = t.sub(fall).div(SPLASH_T).clamp(0, 1)
  const on = step(fall, t).mul(step(0, d.w)).mul(step(0.02, WEATHER.rain))
  const size = mix(float(0.025), float(0.1), age.sqrt()).mul(on)
  const q = positionGeometry
  m.positionNode = vec3(d.x, d.z.add(0.006), d.y).add(vec3(q.x, 0, q.z).mul(size))
  const r = length(uv().sub(0.5)).mul(2)
  const ring = smoothstep(0.5, 0.78, r).mul(smoothstep(1.0, 0.86, r))
  const dot = smoothstep(0.45, 0.0, r).mul(float(1).sub(age.mul(3)).max(0))
  m.colorNode = vec3(0.86, 0.9, 0.95).mul(WEATHER.light.mul(0.7).add(0.3))
  m.opacityNode = ring.mul(0.7).add(dot.mul(0.8)).mul(float(1).sub(age)).mul(WEATHER.rain).mul(0.6)
  return m
}

/** Dust: iDust = (x, z, y, seed) anywhere over the board, carried along by the wind and wrapped round its edges. */
function dustData(box: THREE.Box3, max: number) {
  const data = new Float32Array(max * 4)
  const r = rng(29)
  for (let i = 0; i < max; i++) {
    const s = r()
    const grain = (s * 7.31) % 1 >= 0.55
    data.set([THREE.MathUtils.lerp(box.min.x, box.max.x, r()), THREE.MathUtils.lerp(box.min.z, box.max.z, r()),
      grain ? 1.72 + r() * 0.45 : 1.75 + r() * 0.85, s], i * 4)
  }
  return data
}

function dustMaterial(box: THREE.Box3) {
  const m = new THREE.MeshBasicNodeMaterial()
  m.name = 'dust'
  m.transparent = true
  m.depthWrite = false
  m.side = THREE.DoubleSide
  const d = attribute('iDust', 'vec4')
  const s = d.w
  const x0 = box.min.x, z0 = box.min.z, sx = box.max.x - box.min.x, sz = box.max.z - box.min.z
  // 45 % are grains of sand: small, quick and low; the rest are big soft puffs of haze.
  const grain = step(0.55, fract(s.mul(7.31)))
  const speed = mix(float(0.7), float(1.4), fract(s.mul(3.17))).mul(mix(float(1), float(2.2), grain))
  const drift = WEATHER.windTravel.mul(speed)
  const u = fract(d.x.sub(x0).add(drift.x).div(sx))
  const w = fract(d.y.sub(z0).add(drift.y).div(sz))
  const swirl = vec2(sin(time.mul(0.6).add(s.mul(23))), cos(time.mul(0.5).add(s.mul(31)))).mul(0.16)
  const c = vec3(u.mul(sx).add(x0).add(swirl.x), d.z.add(sin(time.mul(0.9).add(s.mul(40))).mul(0.05)), w.mul(sz).add(z0).add(swirl.y))
  // Faded out near the edges, where the particles wrap round to the other side.
  const edge = smoothstep(0, 0.06, u).mul(smoothstep(1, 0.94, u)).mul(smoothstep(0, 0.06, w)).mul(smoothstep(1, 0.94, w))
  const size = mix(mix(float(0.35), float(0.8), fract(s.mul(5.9))), mix(float(0.018), float(0.034), fract(s.mul(5.9))), grain)
  m.positionNode = billboard(c, size.mul(step(0.02, WEATHER.dust)))
  const r = length(uv().sub(0.5)).mul(2)
  const puff = exp(r.mul(r).mul(-3.2)).mul(float(1).sub(smoothstep(0.85, 1.0, r))).mul(0.13)
  const speck = smoothstep(1.0, 0.35, r).mul(0.55)
  const ochre = mix(vec3(0.86, 0.63, 0.4), vec3(0.95, 0.8, 0.6), grain)
  m.colorNode = ochre.mul(WEATHER.tint).mul(WEATHER.light.mul(0.8).add(0.2))
  m.opacityNode = mix(puff, speck, grain).mul(edge).mul(WEATHER.dust)
  return m
}

/** Fireflies: iFly = (anchor x, y, z, seed); anchors round the tree crowns and along the banks. */
function fireflyData(diorama: Diorama, terrain: Terrain, max: number) {
  const r = rng(53)
  const crowns: { c: THREE.Vector3; rx: number; ry: number }[] = []
  const box = new THREE.Box3()
  const trees: THREE.Object3D[] = diorama.hazards.filter(h => h.kind === 'tree').map(h => h.object)
  diorama.root.traverse(o => { if (/^baobab_/i.test(o.name)) trees.push(o) })
  for (const t of trees) {
    box.setFromObject(t)
    if (box.isEmpty()) continue
    const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3())
    crowns.push({ c: new THREE.Vector3(c.x, box.max.y - size.y * 0.28, c.z), rx: Math.max(size.x, size.z) * 0.5, ry: size.y * 0.3 })
  }
  const banks = terrain.bankPoints(3)
  const data = new Float32Array(max * 4)
  for (let i = 0; i < max; i++) {
    const s = r()
    let p: [number, number, number]
    if (crowns.length && (!banks.length || r() < 0.55)) {
      const k = crowns[Math.floor(r() * crowns.length)]
      // A point on a shell round the crown, a little outside it.
      const a = r() * Math.PI * 2, y = r() * 2 - 1, rr = 0.95 + r() * 0.35, q = Math.sqrt(1 - y * y)
      p = [k.c.x + Math.cos(a) * q * k.rx * rr, k.c.y + y * k.ry * rr, k.c.z + Math.sin(a) * q * k.rx * rr]
    } else if (banks.length) {
      const b = banks[Math.floor(r() * banks.length)]
      p = [b[0] + (r() - 0.5) * 0.3, b[1] + 0.06 + r() * 0.35, b[2] + (r() - 0.5) * 0.3]
    } else p = [0, 2, 0]
    data.set([...p, s], i * 4)
  }
  return data
}

function fireflyMaterial() {
  const m = new THREE.MeshBasicNodeMaterial()
  m.name = 'fireflies'
  m.transparent = true
  m.depthWrite = false
  m.blending = THREE.AdditiveBlending
  m.side = THREE.DoubleSide
  m.fog = false
  const d = attribute('iFly', 'vec4')
  const s = d.w
  const f = (k: number, lo: number, hi: number) => mix(float(lo), float(hi), fract(s.mul(k)))
  const wander = vec3(
    sin(time.mul(f(3.1, 0.3, 0.75)).add(s.mul(20))),
    sin(time.mul(f(4.7, 0.4, 0.9)).add(s.mul(31))).mul(0.5),
    cos(time.mul(f(6.3, 0.3, 0.7)).add(s.mul(47))),
  ).mul(f(5.3, 0.1, 0.3))
  const blink = smoothstep(0.15, 0.85, sin(time.mul(f(7.7, 1.1, 2.4)).add(s.mul(60))))
  m.positionNode = billboard(vec3(d.x, d.y, d.z).add(wander), float(0.075).mul(step(0.01, WEATHER.fireflies)))
  const r = length(uv().sub(0.5)).mul(2)
  const glow = exp(r.mul(r).mul(-30)).mul(2.6).add(exp(r.mul(r).mul(-4.5)).mul(0.28)).mul(float(1).sub(smoothstep(0.85, 1.0, r)))
  m.colorNode = vec3(0.82, 1.0, 0.32).mul(glow).mul(blink.mul(0.85).add(0.15)).mul(WEATHER.fireflies)
  m.opacityNode = float(1)
  return m
}

/** A float copy of a (possibly quantised) attribute, so it can be transformed. */
function toFloat(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) {
  const k = a.itemSize, out = new Float32Array(a.count * k)
  const get = [a.getX, a.getY, a.getZ, a.getW]
  for (let i = 0; i < a.count; i++) for (let j = 0; j < k; j++) out[i * k + j] = get[j].call(a, i)
  return new THREE.BufferAttribute(out, k)
}

/** Golden morning mist: thin sheets over the water (plan 9.3, 清晨金雾), thinning towards the shore. */
function mistSheets(diorama: Diorama) {
  const sheets: THREE.Mesh[] = []
  const g = grainTexture()
  const layer = (lift: number, scale: number, strength: number, i: number) => {
    const m = new THREE.MeshBasicNodeMaterial()
    m.name = `mist_${i}`
    m.transparent = true
    m.depthWrite = false
    m.side = THREE.DoubleSide
    const wp = positionWorld.xz
    const n1 = texture(g, wp.mul(scale).add(WEATHER.windTravel.mul(0.06))).r
    const n2 = texture(g, wp.mul(scale * 2.3).add(vec2(0.31, 0.77)).sub(WEATHER.windTravel.mul(0.09))).g
    const density = smoothstep(0.32, 0.72, n1.mul(0.6).add(n2.mul(0.4)))
    const depth = attribute('color', 'vec4').a
    m.colorNode = vec3(1.0, 0.86, 0.64).mul(WEATHER.tint).mul(WEATHER.light.mul(0.6).add(0.4))
    m.opacityNode = density.mul(smoothstep(0.0, 0.3, depth)).mul(WEATHER.mist).mul(strength)
    return { m, lift }
  }
  const layers = [layer(0.05, 0.2, 0.4, 0), layer(0.17, 0.12, 0.22, 1)]
  diorama.root.updateMatrixWorld(true)
  diorama.root.traverse(o => {
    const w = o as THREE.Mesh
    if (!w.isMesh || !/^water_/i.test(w.name) && !/^water_/i.test(w.parent?.name ?? '')) return
    if (!w.geometry.getAttribute('color')) return
    for (const { m, lift } of layers) {
      // Own copies of every attribute: disposing the sheet must not free the water's buffers.
      const src = w.geometry
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', toFloat(src.getAttribute('position')))
      geo.setAttribute('color', toFloat(src.getAttribute('color')))
      const count = src.getAttribute('position').count
      geo.setAttribute('uv', src.getAttribute('uv') ? toFloat(src.getAttribute('uv')) : new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2))
      geo.setAttribute('normal', src.getAttribute('normal') ? toFloat(src.getAttribute('normal')) : new THREE.Float32BufferAttribute(new Float32Array(count * 3).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3))
      if (src.index) geo.setIndex(src.index.clone())
      geo.applyMatrix4(w.matrixWorld)
      geo.translate(0, lift, 0)
      geo.computeBoundingSphere()
      const sheet = new THREE.Mesh(geo, m)
      sheet.name = `mist_${w.name}`
      sheet.renderOrder = 2
      sheet.visible = false
      sheet.raycast = () => {}
      sheets.push(sheet)
    }
  })
  return sheets
}

export function Weather({ diorama, terrain, grass }: { diorama: Diorama; terrain: Terrain; grass: THREE.Object3D | null }) {
  const tier = useQuality(s => s.quality)
  const parts = useMemo(() => {
    const box = new THREE.Box3()
    diorama.root.traverse(o => { if (/^ground_/i.test(o.name)) box.expandByObject(o) })
    if (box.isEmpty()) box.copy(diorama.bounds)
    const max = COUNT.high
    const drops = rainDrops(terrain, box, max.rain)
    const dropGeo = quad(false, 'iDrop', drops.data, drops.n)
    const splashGeo = quad(true, 'iDrop', drops.data, drops.n)
    return {
      box,
      drops: drops.n,
      rain: particles(dropGeo, rainMaterial(), 'weather_rain', 4),
      splash: particles(splashGeo, splashMaterial(), 'weather_splash', 4),
      dust: particles(quad(false, 'iDust', dustData(box, max.dust), max.dust), dustMaterial(box), 'weather_dust', 3),
      flies: particles(quad(false, 'iFly', fireflyData(diorama, terrain, max.flies), max.flies), fireflyMaterial(), 'weather_fireflies', 5),
      mist: mistSheets(diorama),
    }
  }, [diorama, terrain])

  // Fewer particles in the 'lite' tier: the first n of each (they are in random order, so still spread evenly).
  useEffect(() => {
    const n = COUNT[tier]
    ;(parts.rain.geometry as THREE.InstancedBufferGeometry).instanceCount = Math.min(parts.drops, n.rain)
    ;(parts.splash.geometry as THREE.InstancedBufferGeometry).instanceCount = Math.min(parts.drops, n.rain)
    ;(parts.dust.geometry as THREE.InstancedBufferGeometry).instanceCount = n.dust
    ;(parts.flies.geometry as THREE.InstancedBufferGeometry).instanceCount = n.flies
  }, [tier, parts])

  // Once stage 2 is in (the shell grass and the last props): drops into the grass lose their splash ring (the streaks
  // share the data but ignore the sign), and drops over a tree crown, a tent or a rock stop on top of it.
  useEffect(() => {
    if (!grass) return
    const inGrass = grassCover(grass, parts.box)
    const cover = coverTops(diorama.root, parts.box)
    const drops = parts.rain.geometry.getAttribute('iDrop') as THREE.InstancedBufferAttribute
    const attr = parts.splash.geometry.getAttribute('iDrop') as THREE.InstancedBufferAttribute
    const a = attr.array as Float32Array
    let covered = 0
    for (let i = 0; i < parts.drops; i++) {
      const k = i * 4, y = cover(a[k], a[k + 1])
      if (y > a[k + 2] + 0.03) { a[k + 2] = y; if (a[k + 3] > 0) a[k + 3] *= -1; covered++ }
      else if (a[k + 3] > 0 && inGrass(a[k], a[k + 1])) a[k + 3] *= -1
    }
    if (drops.array !== a) (drops.array as Float32Array).set(a)
    drops.needsUpdate = true
    attr.needsUpdate = true
    if (location.search.includes('debug')) console.info(`rain: ${covered} of ${parts.drops} drops stop on props`)
  }, [grass, parts, diorama])

  useEffect(() => () => {
    for (const m of [parts.rain, parts.splash, parts.dust, parts.flies, ...parts.mist]) {
      m.geometry.dispose()
      ;(m.material as THREE.Material).dispose()
    }
  }, [parts])

  // Hidden whenever their weather is off: no draw at all.
  useFrame(() => {
    const rain = WEATHER.rain.value > 0.02
    parts.rain.visible = rain
    parts.splash.visible = rain
    parts.dust.visible = WEATHER.dust.value > 0.02
    parts.flies.visible = WEATHER.fireflies.value > 0.01
    const mist = WEATHER.mist.value > 0.02
    for (const m of parts.mist) m.visible = mist
  })

  return <>
    <primitive object={parts.rain} />
    <primitive object={parts.splash} />
    <primitive object={parts.dust} />
    <primitive object={parts.flies} />
    {parts.mist.map(m => <primitive key={m.uuid} object={m} />)}
  </>
}
