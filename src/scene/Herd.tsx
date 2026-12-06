import { useEffect, useMemo, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three/webgpu'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import {
  Fn, If, Loop, Return, abs, atan, attribute, cos, dot, exp, float, floor, fract, instanceIndex, int, ivec2, length, max, min,
  mix, normalLocal, normalize, select, sin, smoothstep, sqrt, step, storage, texture, textureLoad, time, uint, uniform,
  uniformArray, vec2, vec3, vec4, vertexIndex,
} from 'three/tsl'
import type { Diorama, Route } from './parse'
import type { Terrain } from './terrain'
import { albedoFor } from './Animals'
import { tintExtra } from './Extras'
import { precompile } from './World'
import { animalTaps, herdProbe, herdState, jeepState, loadShared, spawnEffect } from './runtime'
import { useQuality } from './quality'
import { useGame } from '../store/game'
import { sfx } from '../audio/sound'
import { asset } from '../asset'

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL node graphs are typed loosely here */
type Node = any

/**
 * The migration herd (plan 9.2 item 3, bonus 3): a few hundred small blue wildebeest with Thomson's gazelles among
 * them, steered as Boids. Nothing of it loads until the 大迁徙 button (store `migration`; Experience.tsx imports this
 * module only then): the far meshes are fetched, the herd is built on the wildebeest plate's pasture, the camera
 * frames the crossing and one lap runs: off in a long column to the Mara River on the hippo plate, gather on the
 * bank until the crowd is big enough, plunge in and swim across, walk along the far bank, gather again and cross
 * back, and return to graze. Each press after that runs another lap; 结束 frees it all. Three taps (or the lead
 * wildebeest or the cheetah getting angry nearby) scatter them; the jeep, the lead animals, the hippo and the
 * crocodile are kept clear.
 *
 * WebGPU: the flock lives in storage buffers and two compute passes a frame move it (steer: neighbours, route, walls,
 * fear; move: integrate, follow the ground, walk cycle, route progress), 300 boids, so the CPU only sets uniforms.
 * WebGL2: 15 boids by the same rules on the CPU (plan 9.2: "15 CPU path animals"), drawn the same way.
 * Drawing: one instanced draw per species from the far meshes (wildebeest_lod.glb, 600 faces; the gazelle's 500-face
 * LOD), animated by a vertex animation texture baked here from their own idle / walk / run clips; the legs follow
 * the ground speed.
 * Where they may go: a 6 cm grid over the two plates (ground height, water depth, distance to the nearest prop,
 * cliff or plate edge); the route is found on it with A* through two fixed fords.
 */
type Kind = 'wildebeest' | 'gazelle'
const KINDS: Kind[] = ['wildebeest', 'gazelle']
const COUNT: Record<'high' | 'lite' | 'cpu', Record<Kind, number>> = {
  high: { wildebeest: 240, gazelle: 60 },
  lite: { wildebeest: 120, gazelle: 30 },
  cpu: { wildebeest: 12, gazelle: 3 },
}
/** Height on the board. Smaller than the lead wildebeest (0.48), so a few hundred fit on two plates. */
const HEIGHT: Record<Kind, number> = { wildebeest: 0.27, gazelle: 0.17 }
/** Body radius, for spacing. */
const BODY: Record<Kind, number> = { wildebeest: 0.075, gazelle: 0.055 }
/** Board units one walk cycle covers: the legs follow the ground speed. */
const STRIDE: Record<Kind, number> = { wildebeest: 0.12, gazelle: 0.1 }
/** Speeds (board units / s); in water times waterK, gazelles times gazelleK. */
const SPEED = { graze: 0.06, trek: 0.3, flee: 0.75, waterK: 0.7, gazelleK: 1.15 }
const NEIGH = 0.42
/**
 * Spacing: a neighbour's distance along this animal's heading counts `along` times (bodies are longer than wide), and
 * besides steering away, crowded animals are pushed apart at up to `max` units/s (`push` per unit of overlap). The push
 * moves them without turning them or driving the walk cycle, so a packed crowd at a ford never sinks into itself.
 */
const SEP = { along: 0.55, push: 0.35, max: 0.12 }
/** Width of the migrating column: each animal keeps to its own lane across the route (narrowed by walls and crowding). */
const LANE = 0.34
const CELL = 0.06
/** The herd keeps this far from the ground the jeep drives over (an animal's mesh reaches ~0.17 from its centre). */
const ROAD_KEEP = 0.2
const TILES = new Set(['wildebeest', 'hippo'])
const GRAZE_R = 1.5
const WP_MAX = 96
const REP_MAX = 12
/**
 * The two fords, by x range on the hippo plate (the river runs along x there, the far bank is a strip by the board's
 * edge): out across the eastern one, back across the western one, clear of the hippo's pool further west.
 */
const FORDS: [number, number][] = [[8.0, 9.3], [5.5, 6.6]]
/**
 * Each ford's gate opens when `crowd` of those still to cross wait on the bank (at least 4) or `wait` s after the
 * first got there, and then stays open for the rest of the lap. The far bank is a narrow strip, so the way back
 * gathers less.
 */
const GATE = [{ crowd: 0.35, wait: 6 }, { crowd: 0.15, wait: 3 }]
/**
 * The release spread of a lap, and the wait from the button (or the herd showing up) to the first animal leaving.
 * (Holding the herd on the far bank until a second press was tried: the strip there is too narrow for 300, and the
 * queue backed up into the river.)
 */
const LAP = { spread: { gpu: 12, cpu: 6 }, first: 2.5 }

const SAY = {
  calm: '大迁徙：每年约 130 万头角马带着斑马和瞪羚，追着雨水和青草，在塞伦盖蒂和马赛马拉之间绕一大圈。',
  angry: '兽群受惊散开！渡马拉河时，它们先在岸边挤成一团，再一头接一头跳进河里。',
}

/**
 * What a lap of the migration is doing now (the 大迁徙 button shows it) and the line told when it starts. The
 * order is the order of a lap; a phase is told once a lap.
 */
const PHASES = {
  set: { label: '出发', say: '大迁徙开始：角马群离开草场，排成长队走向马拉河。' },
  gather: { label: '岸边集结', say: '角马挤在河岸上，谁也不敢先下水……' },
  cross: { label: '渡河', say: '第一头角马跳进马拉河，整群跟着冲了下去！鳄鱼正盯着它们。' },
  far: { label: '对岸', say: '过河了！兽群沿着对岸走向西边的渡口。' },
  back: { label: '回渡', say: '兽群再一次跳进马拉河，往草场游回去。' },
  home: { label: '回草场', say: '兽群爬上岸，回到草场。' },
  done: { label: '完成', say: '大迁徙走完一圈。点「再迁徙一次」可以再看。' },
} as const
export type MigrationPhase = keyof typeof PHASES

// ------------------------------------------------------------------------------------------------------- field

interface Field {
  x0: number; z0: number; W: number; H: number
  height: Float32Array; depth: Float32Array; dist: Float32Array; walk: Uint8Array
  texture: THREE.DataTexture
}

/** Walkable grid over the wildebeest and hippo plates (see the header), and its texture: r height, g water depth, b distance. */
function buildField(t: Terrain): Field | null {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (let x = -10.5; x <= 10.5; x += 0.1) for (let z = -10.5; z <= 10.5; z += 0.1) {
    const tile = t.tileAt(x, z)
    if (!tile || !TILES.has(tile)) continue
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
  }
  if (!Number.isFinite(minX)) return null
  const x0 = minX - 0.2, z0 = minZ - 0.2
  const W = Math.ceil((maxX - minX + 0.4) / CELL), H = Math.ceil((maxZ - minZ + 0.4) / CELL), n = W * H
  const height = new Float32Array(n), depth = new Float32Array(n), dist = new Float32Array(n), walk = new Uint8Array(n)
  const known = new Uint8Array(n)
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i, x = x0 + (i + 0.5) * CELL, z = z0 + (j + 0.5) * CELL
    const h = t.height(x, z)
    if (h === null) continue
    height[k] = h
    known[k] = 1
    const lvl = t.waterLevel(x, z)
    depth[k] = lvl !== null ? Math.max(0, lvl - h) : 0
    const tile = t.tileAt(x, z)
    // Not on the jeep's road either (the herd's way never crosses it): it walks beside it.
    walk[k] = tile && TILES.has(tile) && t.free(x, z, 0.04) && t.roadGap(x, z) > ROAD_KEEP ? 1 : 0
  }
  // Off the board: the height of the nearest known cell, so a bilinear read at the edge does not dip.
  for (let pass = 0; pass < 4; pass++) for (let k = 0; k < n; k++) {
    if (known[k]) continue
    const i = k % W, j = (k - i) / W
    let best = -Infinity
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = i + di, b = j + dj
      if (a >= 0 && b >= 0 && a < W && b < H && known[b * W + a] === 1) best = Math.max(best, height[b * W + a])
    }
    if (best > -Infinity) { height[k] = best; known[k] = 2 }
  }
  // Cliffs (the strata steps, the kopje's foot): too steep to walk.
  const open = walk.slice()
  for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
    const k = j * W + i
    if (!walk[k]) continue
    for (const d of [1, -1, W, -W]) if (known[k + d] === 1 && Math.abs(height[k + d] - height[k]) > 0.07) { open[k] = 0; break }
  }
  walk.set(open)
  // Distance to the nearest blocked cell (two-pass chamfer), in board units, capped at 1.
  const D = CELL, DD = CELL * Math.SQRT2
  for (let k = 0; k < n; k++) dist[k] = walk[k] ? 1 : 0
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i
    if (!walk[k]) continue
    if (i === 0 || j === 0 || i === W - 1 || j === H - 1) { dist[k] = 0; continue }
    dist[k] = Math.min(dist[k], dist[k - 1] + D, dist[k - W] + D, dist[k - W - 1] + DD, dist[k - W + 1] + DD)
  }
  for (let j = H - 1; j >= 0; j--) for (let i = W - 1; i >= 0; i--) {
    const k = j * W + i
    if (!walk[k] || i === 0 || j === 0 || i === W - 1 || j === H - 1) continue
    dist[k] = Math.min(dist[k], dist[k + 1] + D, dist[k + W] + D, dist[k + W + 1] + DD, dist[k + W - 1] + DD)
  }
  const half = new Uint16Array(n * 4)
  const f16 = THREE.DataUtils.toHalfFloat
  for (let k = 0; k < n; k++) {
    half[k * 4] = f16(height[k]); half[k * 4 + 1] = f16(depth[k]); half[k * 4 + 2] = f16(dist[k]); half[k * 4 + 3] = 0x3c00
  }
  const tex = new THREE.DataTexture(half, W, H, THREE.RGBAFormat, THREE.HalfFloatType)
  tex.magFilter = tex.minFilter = THREE.LinearFilter
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return { x0, z0, W, H, height, depth, dist, walk, texture: tex }
}

/** Bilinear read of the field at (x, z) (texel centres as on the GPU). */
function sampleField(f: Field, x: number, z: number) {
  const fx = Math.min(f.W - 1.001, Math.max(0, (x - f.x0) / CELL - 0.5)), fz = Math.min(f.H - 1.001, Math.max(0, (z - f.z0) / CELL - 0.5))
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * f.W + i
  const bl = (a: Float32Array) => (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + f.W] * (1 - u) + a[k + f.W + 1] * u) * v
  return { h: bl(f.height), depth: bl(f.depth), dist: bl(f.dist) }
}

const cellOf = (f: Field, x: number, z: number) => {
  const i = Math.floor((x - f.x0) / CELL), j = Math.floor((z - f.z0) / CELL)
  return i < 0 || j < 0 || i >= f.W || j >= f.H ? -1 : j * f.W + i
}
const centreOf = (f: Field, k: number) => {
  const i = k % f.W
  return [f.x0 + (i + 0.5) * CELL, f.z0 + ((k - i) / f.W + 0.5) * CELL] as const
}

/** Shortest walk from cell a to cell b; through water only if `wade`. Kept away from props and edges. */
function astar(f: Field, a: number, b: number, wade: boolean): number[] | null {
  const n = f.W * f.H, g = new Float32Array(n).fill(Infinity), from = new Int32Array(n).fill(-1), done = new Uint8Array(n)
  const heap: [number, number][] = []
  const push = (e: [number, number]) => {
    heap.push(e)
    for (let c = heap.length - 1; c > 0;) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p }
  }
  const pop = () => {
    const top = heap[0], last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      for (let c = 0; ;) {
        const l = c * 2 + 1, r = l + 1
        let m = c
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r
        if (m === c) break
        ;[heap[m], heap[c]] = [heap[c], heap[m]]
        c = m
      }
    }
    return top
  }
  const [bx, bz] = centreOf(f, b)
  const hOf = (k: number) => { const [x, z] = centreOf(f, k); return Math.hypot(x - bx, z - bz) }
  g[a] = 0
  push([hOf(a), a])
  const steps = [[1, 0, CELL], [-1, 0, CELL], [0, 1, CELL], [0, -1, CELL], [1, 1, CELL * Math.SQRT2], [1, -1, CELL * Math.SQRT2], [-1, 1, CELL * Math.SQRT2], [-1, -1, CELL * Math.SQRT2]]
  while (heap.length) {
    const [, k] = pop()
    if (done[k]) continue
    done[k] = 1
    if (k === b) break
    const i = k % f.W, j = (k - i) / f.W
    for (const [di, dj, len] of steps) {
      const x = i + di, y = j + dj
      if (x < 0 || y < 0 || x >= f.W || y >= f.H) continue
      const q = y * f.W + x
      if (done[q] || (!f.walk[q] && q !== b)) continue
      const wet = f.depth[q] > 0.03
      if (wet && !wade) continue
      const c = len * (1 + 2.5 * Math.max(0, 0.3 - f.dist[q]) / 0.3) * (wet ? 1.5 : 1)
      if (g[k] + c < g[q]) { g[q] = g[k] + c; from[q] = k; push([g[q] + hOf(q), q]) }
    }
  }
  if (!done[b]) return null
  const path = [b]
  for (let k = b; from[k] >= 0; k = from[k]) path.push(from[k])
  return path.reverse()
}

interface RouteData {
  home: THREE.Vector2
  /** The loop; the last point is home, reached anywhere inside the pasture. */
  points: THREE.Vector2[]
  /** Waypoint index of each gathering point on the bank (the herd waits there before it crosses). */
  gates: [number, number]
  /** Dry land beyond this z (on the hippo plate) is the far bank. */
  farZ: number
  length: number
}

/** Home pasture, the two fords and the loop through them (see the header). */
function planRoute(f: Field, t: Terrain, d: Diorama, route: Route): RouteData | null {
  const lead = d.pois.get('wildebeest')?.position
  const tmp = new THREE.Vector3()
  // Home: open grass on the wildebeest plate, off the road and away from the lead animals.
  let home: [number, number] | null = null, best = -Infinity
  for (let k = 0; k < f.W * f.H; k += 3) {
    if (!f.walk[k] || f.dist[k] < 0.3 || f.depth[k] > 0) continue
    const [x, z] = centreOf(f, k)
    if (t.tileAt(x, z) !== 'wildebeest') continue
    let open = 0
    for (let a = 0; a < 16; a++) for (const r of [0.6, 1.2]) {
      const q = cellOf(f, x + Math.sin(a * 0.39) * r, z + Math.cos(a * 0.39) * r)
      if (q >= 0 && f.walk[q] && f.depth[q] === 0) open++
    }
    const road = route.nearest(tmp.set(x, 0, z)).distance
    const s = open - (lead ? 12 * Math.max(0, 2.2 - Math.hypot(x - lead.x, z - lead.z)) : 0) - 10 * Math.max(0, 0.9 - road)
    if (s > best) { best = s; home = [x, z] }
  }
  if (!home) return null
  // Fords: the most open bank cell on each side of the river within the ford's x range.
  const bank = (lo: number, hi: number, side: 1 | -1) => {
    let pick = -1, score = -Infinity
    for (let k = 0; k < f.W * f.H; k++) {
      if (!f.walk[k] || f.depth[k] > 0 || f.dist[k] < 0.1) continue
      const [x, z] = centreOf(f, k)
      if (x < lo || x > hi || t.tileAt(x, z) !== 'hippo') continue
      // Water just beyond this cell on the river side (+z: the far bank lies at larger z).
      const w = [0.12, 0.2, 0.28].some(o => { const q = cellOf(f, x, z + side * o); return q >= 0 && f.depth[q] > 0.03 })
      if (!w) continue
      const s = f.dist[k] - Math.abs(x - (lo + hi) / 2) * 0.2
      if (s > score) { score = s; pick = k }
    }
    return pick
  }
  const [A, B, C, D, E] = [cellOf(f, home[0], home[1]), bank(...FORDS[0], 1), bank(...FORDS[0], -1), bank(...FORDS[1], -1), bank(...FORDS[1], 1)]
  if ([A, B, C, D, E].some(k => k < 0)) return null
  const legs: [number, number, boolean][] = [[A, B, false], [B, C, true], [C, D, false], [D, E, true], [E, A, false]]
  const points: THREE.Vector2[] = []
  const gates: number[] = []
  let total = 0
  const homeV = new THREE.Vector2(...home)
  for (const [a, b, wade] of legs) {
    const path = astar(f, a, b, wade)
    if (!path) return null
    let last = points.length ? points[points.length - 1] : new THREE.Vector2(...centreOf(f, a))
    for (let m = 1; m < path.length; m++) {
      const p = new THREE.Vector2(...centreOf(f, path[m]))
      const end = m === path.length - 1
      if (p.distanceTo(last) >= 0.45 || end) {
        // The loop leaves from and comes back to the edge of the pasture.
        if ((a === A || b === A) && !end && p.distanceTo(homeV) < GRAZE_R * 0.8) continue
        total += p.distanceTo(last)
        points.push(p)
        last = p
      }
    }
    if (b === B || b === D) gates.push(points.length - 1)
  }
  if (points.length > WP_MAX) return null
  const farZ = Math.min(centreOf(f, C)[1], centreOf(f, D)[1]) - 0.15
  return { home: homeV, points, gates: [gates[0], gates[1]], farZ, length: total }
}

// --------------------------------------------------------------------------------------- vertex animation

interface Clip { start: number; frames: number; dur: number }
/** reach: how far the mesh goes from the animal's centre on the ground (its nose, its tail), board units. */
interface Vat { tex: THREE.DataTexture; rows: number; idle: Clip; walk: Clip; run: Clip | null; geometry: THREE.InstancedBufferGeometry; material: THREE.MeshStandardMaterial; reach: number }

/**
 * Bakes the far mesh's idle, walk and (if any) run clips into a texture: x = vertex, y = frame; the first half of
 * the rows hold positions, the second half normals. Positions are model space, scaled to `height`, feet at y = 0,
 * facing +z (as the creatures elsewhere).
 */
function bakeVat(src: GLTF, meshName: string, kind: Kind, clips: { idle: string; walk: string; run?: string }): Vat | null {
  const model = cloneSkinned(src.scene)
  let mesh: THREE.SkinnedMesh | null = null
  model.getObjectByName(meshName)?.traverse(o => { if (!mesh && (o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh })
  const sk = mesh as THREE.SkinnedMesh | null
  if (!sk) return null
  const find = (name: string) => src.animations.find(a => a.name === name || a.name.endsWith(`_${name}`)) ?? null
  const list: [keyof typeof clips, THREE.AnimationClip, number][] = []
  for (const [key, name, frames] of [['idle', clips.idle, 40], ['walk', clips.walk, 24], ['run', clips.run, 12]] as const) {
    const c = name ? find(name) : null
    if (c) list.push([key, c, frames])
  }
  if (!list.some(l => l[0] === 'idle') || !list.some(l => l[0] === 'walk')) return null
  const geo = sk.geometry
  const P = geo.getAttribute('position'), N = geo.getAttribute('normal'), SI = geo.getAttribute('skinIndex'), SW = geo.getAttribute('skinWeight')
  const nv = P.count, total = list.reduce((s, l) => s + l[2], 0)
  const pos = new Float32Array(nv * total * 3), nrm = new Float32Array(nv * total * 3)
  const mixer = new THREE.AnimationMixer(model)
  const bones = sk.skeleton.bones, inv = sk.skeleton.boneInverses
  const mats = bones.map(() => new THREE.Matrix4())
  const v = new THREE.Vector3(), nn = new THREE.Vector3(), a = new THREE.Vector3(), an = new THREE.Vector3(), tv = new THREE.Vector3(), tn = new THREE.Vector3()
  const out: Record<string, Clip> = {}
  let row = 0
  for (const [key, clip, frames] of list) {
    mixer.stopAllAction()
    const act = mixer.clipAction(clip)
    act.play()
    out[key] = { start: row, frames, dur: clip.duration }
    for (let fr = 0; fr < frames; fr++, row++) {
      act.time = (clip.duration * fr) / frames
      mixer.update(0)
      model.updateMatrixWorld(true)
      for (let b = 0; b < bones.length; b++) mats[b].multiplyMatrices(bones[b].matrixWorld, inv[b])
      for (let k = 0; k < nv; k++) {
        v.fromBufferAttribute(P, k).applyMatrix4(sk.bindMatrix)
        nn.fromBufferAttribute(N, k).transformDirection(sk.bindMatrix)
        a.set(0, 0, 0); an.set(0, 0, 0)
        for (let c = 0; c < 4; c++) {
          const w = SW.getComponent(k, c)
          if (w === 0) continue
          const m = mats[SI.getComponent(k, c)]
          a.addScaledVector(tv.copy(v).applyMatrix4(m), w)
          an.addScaledVector(tn.copy(nn).transformDirection(m), w)
        }
        an.normalize()
        const o = (row * nv + k) * 3
        pos[o] = a.x; pos[o + 1] = a.y; pos[o + 2] = a.z
        nrm[o] = an.x; nrm[o + 1] = an.y; nrm[o + 2] = an.z
      }
    }
  }
  mixer.stopAllAction()
  mixer.uncacheRoot(model)
  // Scale and place from the first idle frame.
  const box = new THREE.Box3()
  for (let k = 0; k < nv; k++) box.expandByPoint(v.fromArray(pos, k * 3))
  const s = HEIGHT[kind] / Math.max(1e-4, box.max.y - box.min.y)
  const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2
  let reach = 0
  for (let r = 0; r < total; r++) for (let k = 0; k < nv; k++) { const o = (r * nv + k) * 3; reach = Math.max(reach, Math.hypot(pos[o] - cx, pos[o + 2] - cz) * s) }
  const half = new Uint16Array(nv * total * 2 * 4)
  const f16 = THREE.DataUtils.toHalfFloat
  for (let r = 0; r < total; r++) for (let k = 0; k < nv; k++) {
    const o = (r * nv + k) * 3, ph = (r * nv + k) * 4, nh = ((r + total) * nv + k) * 4
    half[ph] = f16((pos[o] - cx) * s); half[ph + 1] = f16((pos[o + 1] - box.min.y) * s); half[ph + 2] = f16((pos[o + 2] - cz) * s); half[ph + 3] = 0x3c00
    half[nh] = f16(nrm[o]); half[nh + 1] = f16(nrm[o + 1]); half[nh + 2] = f16(nrm[o + 2]); half[nh + 3] = 0
  }
  const tex = new THREE.DataTexture(half, nv, total * 2, THREE.RGBAFormat, THREE.HalfFloatType)
  tex.magFilter = tex.minFilter = THREE.NearestFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  const g = new THREE.InstancedBufferGeometry()
  g.setIndex(geo.getIndex())
  for (const name of ['position', 'normal', 'uv']) { const at = geo.getAttribute(name); if (at) g.setAttribute(name, at) }
  g.instanceCount = 0
  return { tex, rows: total, idle: out.idle, walk: out.walk, run: out.run ?? null, geometry: g, material: sk.material as THREE.MeshStandardMaterial, reach }
}

/** Per-instance boid data for the material: position + heading, velocity + walk phase + speed, kind + body + seed. */
interface AgentNodes { pos: Node; vel: Node; info: Node }

/** Far mesh posed from the vertex animation texture by each boid's speed and walk phase, turned to its heading. */
function herdMaterial(vat: Vat, kind: Kind, agent: () => AgentNodes) {
  const src = vat.material
  const m = new THREE.MeshStandardNodeMaterial()
  m.name = `herd_${kind}`
  m.map = src.map ?? null
  m.color.copy(src.color ?? new THREE.Color(1, 1, 1))
  if (kind === 'wildebeest') m.color.multiplyScalar(albedoFor('wildebeest'))
  m.roughness = 0.9
  m.metalness = 0
  const clip = (c: Clip, t: Node) => {
    const f = t.mul(c.frames), f0 = floor(f), w = f.sub(f0)
    const r0 = int(f0.mod(c.frames)).add(c.start), r1 = int(f0.add(1).mod(c.frames)).add(c.start)
    const x = int(vertexIndex)
    const at = (r: Node) => textureLoad(vat.tex, ivec2(x, r)).xyz
    return { p: mix(at(r0), at(r1), w), n: mix(at(r0.add(vat.rows)), at(r1.add(vat.rows)), w) }
  }
  m.positionNode = Fn(() => {
    const { pos: P, vel: V, info: I } = agent()
    const sp = V.w
    const idle = clip(vat.idle, fract(time.div(vat.idle.dur).add(I.z.mul(13.7))))
    const walk = clip(vat.walk, V.z)
    const wWalk = smoothstep(0.01, 0.05, sp)
    let p: Node = mix(idle.p, walk.p, wWalk), n: Node = mix(idle.n, walk.n, wWalk)
    if (vat.run) {
      const run = clip(vat.run, fract(time.div(vat.run.dur).add(I.z.mul(5.3))))
      const wRun = smoothstep(0.34, 0.5, sp)
      p = mix(p, run.p, wRun)
      n = mix(n, run.n, wRun)
    }
    const k = float(0.92).add(fract(I.z.mul(3.1)).mul(0.16))
    const c = cos(P.w), s = sin(P.w)
    const turn = (q: Node) => vec3(q.x.mul(c).add(q.z.mul(s)), q.y, q.z.mul(c).sub(q.x.mul(s)))
    normalLocal.assign(turn(normalize(n)))
    return turn(p.mul(k)).add(P.xyz)
  })()
  return m
}

// ------------------------------------------------------------------------------------------------ simulation

/** What the controller sets every frame (uniforms on the GPU, plain numbers for the CPU twin). */
interface Control {
  dt: number; time: number; lap: number; lapStart: number; span: number; lite: number
  /** waypoint index of gate 0 and 1, gate 0 and 1 open (0/1) */
  gates: [number, number, number, number]
  /** x, z, radius, strength 0..1 */
  fear: [number, number, number, number]
  /** x, z, r, strength per entry */
  reps: Float32Array
  /**
   * The jeep's box: centre x, z, heading, on (1/0); half width and half length; and how far the wildebeest and the
   * gazelle meshes reach from their centres. No step ends with a mesh inside the box.
   */
  jeep: [number, number, number, number]
  jeepHalf: [number, number, number, number]
  /** The lane ahead of the jeep: from x, z to x, z, half width, strength (0: off). */
  lane: [number, number, number, number, number, number]
}

interface Sim {
  gpu: boolean
  N: number
  /** Latest positions (x, y, z, heading) and states (waypoint, migrating, lap, -) on the CPU (the GPU's are read back). */
  pos: Float32Array
  st: Float32Array
  step(c: Control): void
  /** GPU: refreshes pos / st from the GPU now and then. */
  sync(): void
  agent(kind: Kind, offset: number): () => AgentNodes
  dispose(): void
}

/** Agents: kind (0 wildebeest, 1 gazelle), body radius, seed, in the 'lite' subset (1/0); start places round home. */
function seedAgents(f: Field, r: RouteData, counts: Record<Kind, number>, liteCounts: Record<Kind, number>) {
  const N = counts.wildebeest + counts.gazelle
  const info = new Float32Array(N * 4), pos = new Float32Array(N * 4), vel = new Float32Array(N * 4), st = new Float32Array(N * 4)
  let s = 977
  const rnd = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646 }
  const placed: [number, number][] = []
  let i = 0
  for (const kind of KINDS) for (let m = 0; m < counts[kind]; m++, i++) {
    info.set([kind === 'gazelle' ? 1 : 0, BODY[kind], rnd(), m < liteCounts[kind] ? 1 : 0], i * 4)
    let x = r.home.x, z = r.home.y
    for (let tries = 0; tries < 200; tries++) {
      const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * GRAZE_R * (1 + tries / 100)
      const px = r.home.x + Math.sin(a) * d, pz = r.home.y + Math.cos(a) * d
      const k = cellOf(f, px, pz)
      if (k < 0 || !f.walk[k] || f.dist[k] < 0.1 || f.depth[k] > 0) continue
      if (placed.some(([qx, qz]) => (qx - px) ** 2 + (qz - pz) ** 2 < 0.11 ** 2)) continue
      x = px; z = pz
      break
    }
    placed.push([x, z])
    pos.set([x, sampleField(f, x, z).h, z, rnd() * Math.PI * 2], i * 4)
    vel.set([0, 0, rnd(), 0], i * 4)
  }
  return { N, info, pos, vel, st }
}

/** WebGPU: the flock in storage buffers, two compute passes a frame. */
function gpuSim(gl: THREE.WebGPURenderer, f: Field, r: RouteData, a: ReturnType<typeof seedAgents>): Sim & { warm(): Promise<void> } {
  const N = a.N
  const posA = new THREE.StorageBufferAttribute(a.pos, 4), velA = new THREE.StorageBufferAttribute(a.vel, 4)
  const nextA = new THREE.StorageBufferAttribute(new Float32Array(N * 4), 4), stA = new THREE.StorageBufferAttribute(a.st, 4)
  const infoA = new THREE.StorageBufferAttribute(a.info, 4)
  const pos = storage(posA, 'vec4', N), vel = storage(velA, 'vec4', N), next = storage(nextA, 'vec4', N), st = storage(stA, 'vec4', N)
  const info = storage(infoA, 'vec4', N).toReadOnly()
  const U = {
    dt: uniform(0), time: uniform(0), lap: uniform(0), lapStart: uniform(-1e6), span: uniform(LAP.spread.gpu), lite: uniform(0),
    gates: uniform(new THREE.Vector4(r.gates[0], r.gates[1], 0, 0)), fear: uniform(new THREE.Vector4(0, 0, 1, 0)),
    home: uniform(new THREE.Vector3(r.home.x, r.home.y, GRAZE_R)),
    jeep: uniform(new THREE.Vector4()), jeepHalf: uniform(new THREE.Vector4(0.28, 0.555, 0.17, 0.12)),
    laneA: uniform(new THREE.Vector4()), laneK: uniform(new THREE.Vector2(1, 0)),
  }
  const nWp = r.points.length
  const wps = uniformArray(Array.from({ length: WP_MAX }, (_, k) => { const p = r.points[Math.min(k, nWp - 1)]; return new THREE.Vector4(p.x, p.y, 0, 0) }), 'vec4')
  const repVals = Array.from({ length: REP_MAX }, () => new THREE.Vector4())
  const reps = uniformArray(repVals, 'vec4')
  const fo = vec2(f.x0, f.z0), fs = vec2(f.W * CELL, f.H * CELL)
  const at = (q: Node) => texture(f.texture, q.sub(fo).div(fs)).level(float(0))
  const on = (I: Node) => U.lite.lessThan(0.5).or(I.w.greaterThan(0.5))
  const wpAt = (x: Node) => wps.element(min(max(int(x), int(0)), int(nWp - 1)))
  const held = (S: Node) => S.y.greaterThan(0.5).and(S.x.equal(U.gates.x).and(U.gates.z.lessThan(0.5)).or(S.x.equal(U.gates.y).and(U.gates.w.lessThan(0.5))))

  const steer = Fn(() => {
    const i = instanceIndex
    If(i.greaterThanEqual(uint(N)), () => { Return() })
    const I = info.element(i)
    If(on(I).not(), () => { Return() })
    const P = pos.element(i), V = vel.element(i), S = st.element(i)
    const p = P.xz.toVar(), v = V.xy.toVar()
    const sep = vec2(0, 0).toVar(), ali = vec2(0, 0).toVar(), coh = vec2(0, 0).toVar(), n = float(0).toVar()
    const fwd = vec2(sin(P.w), cos(P.w))
    Loop({ start: 0, end: N, type: 'uint', condition: '<' }, ({ i: j }: { i: Node }) => {
      const J = info.element(j)
      If(j.notEqual(i).and(on(J)), () => {
        const d = pos.element(j).xz.sub(p).toVar()
        const d2 = dot(d, d)
        If(d2.lessThan(NEIGH * NEIGH), () => {
          n.addAssign(1)
          coh.addAssign(d)
          ali.addAssign(vel.element(j).xy)
          const rr = sqrt(d2).max(0.001)
          const al = dot(d, fwd)
          const re = sqrt(d2.sub(al.mul(al)).max(0).add(al.mul(al).mul(SEP.along * SEP.along)))
          const reach = I.y.add(J.y).mul(1.5)
          If(re.lessThan(reach), () => {
            const k = float(1).sub(re.div(reach))
            sep.subAssign(d.div(rr).mul(k.mul(k)))
          })
        })
      })
    })
    const F = at(p)
    const e = CELL
    const grad = vec2(at(p.add(vec2(e, 0))).z.sub(at(p.sub(vec2(e, 0))).z), at(p.add(vec2(0, e))).z.sub(at(p.sub(vec2(0, e))).z))
    const water = F.y.greaterThan(0.03)
    const migrating = S.y.greaterThan(0.5)
    const kSpec = mix(float(1), float(SPEED.gazelleK), I.x)
    const fd = p.sub(U.fear.xy), fl = length(fd).max(0.001)
    const fearK = U.fear.w.mul(float(1).sub(smoothstep(U.fear.z.mul(0.4), U.fear.z, fl)))
    // The jeep's lane (the road just ahead of it while it drives): pushed out across it, away from its middle line,
    // and free to hurry (a grazer too) while in it.
    const la = U.laneA.xy, ab = U.laneA.zw.sub(la)
    const tt = max(min(dot(p.sub(la), ab).div(dot(ab, ab).max(1e-6)), float(1)), float(0))
    const ld = p.sub(la.add(ab.mul(tt))), ll = length(ld).max(0.001)
    const laneW = select(U.laneK.y.greaterThan(0), max(float(1).sub(ll.div(U.laneK.x)), float(0)), float(0))
    const vmax = max(mix(select(migrating, float(SPEED.trek), float(SPEED.graze)).mul(select(water, float(SPEED.waterK), float(1))), float(SPEED.flee), fearK).mul(kSpec),
      laneW.mul(SPEED.trek * 1.3))
    // Grazing: now and then a few steps (go), drawn back once outside the pasture.
    const toHome = U.home.xy.sub(p), dh = length(toHome).max(0.001)
    const outside = smoothstep(U.home.z.mul(0.75), U.home.z, dh)
    const go = step(fract(U.time.mul(0.09).add(I.z.mul(7.31))), 0.4)
    const wander = vec2(sin(U.time.mul(0.31).add(I.z.mul(41))), cos(U.time.mul(0.27).add(I.z.mul(23))))
    const grazeV = toHome.div(dh).mul(outside).add(wander.mul(go.mul(float(1).sub(outside)))).mul(SPEED.graze)
    // Migrating: on to the next waypoint (each in its own lane of the column); at a closed gate, stop on the bank.
    const W0 = wpAt(S.x), Wp = wpAt(S.x.sub(1))
    const dir = normalize(W0.xy.sub(Wp.xy).add(vec2(1e-5, 0)))
    const W = W0.xy.add(vec2(dir.y.negate(), dir.x).mul(fract(I.z.mul(5.13)).sub(0.5).mul(LANE)))
    const toW = W.sub(p), dw = length(toW).max(0.001)
    const arrive = select(held(S), smoothstep(0.05, 0.7, dw), float(1))
    const desired = select(migrating, toW.div(dw).mul(vmax).mul(arrive), grazeV)
    const acc = desired.sub(v).mul(2.2).toVar()
    acc.addAssign(sep.mul(1.6))
    If(n.greaterThan(0), () => {
      acc.addAssign(ali.div(n).sub(v).mul(select(migrating, float(0.8), float(0.2))))
      acc.addAssign(coh.div(n).mul(select(migrating, float(0.5), float(0.12))))
    })
    const wall = float(1).sub(smoothstep(0, 0.22, F.z))
    acc.addAssign(normalize(grad.add(vec2(1e-5, 0))).mul(wall.mul(wall).mul(3)))
    acc.addAssign(fd.div(fl).mul(fearK.mul(4)))
    Loop(REP_MAX, ({ i: k }: { i: Node }) => {
      const R = reps.element(k)
      const d = p.sub(R.xy), l = length(d).max(0.001), reach = R.z.add(I.y).add(0.08)
      If(l.lessThan(reach).and(R.w.greaterThan(0)), () => { acc.addAssign(d.div(l).mul(float(1).sub(l.div(reach)).mul(R.w.mul(3)))) })
    })
    acc.addAssign(ld.div(ll).mul(laneW.mul(U.laneK.y.mul(3))))
    const nv = v.add(acc.mul(U.dt)).toVar()
    If(migrating.not().and(go.lessThan(0.5)).and(fearK.lessThan(0.05)).and(laneW.lessThan(0.01)), () => { nv.mulAssign(exp(U.dt.mul(-3))) })
    const sp = length(nv)
    If(sp.greaterThan(vmax), () => { nv.mulAssign(vmax.div(sp)) })
    const push = sep.mul(SEP.push).toVar()
    const pl = length(push)
    If(pl.greaterThan(SEP.max), () => { push.mulAssign(float(SEP.max).div(pl)) })
    next.element(i).assign(vec4(nv, push))
  })().compute(N)

  const move = Fn(() => {
    const i = instanceIndex
    If(i.greaterThanEqual(uint(N)), () => { Return() })
    const I = info.element(i)
    If(on(I).not(), () => { Return() })
    const P = pos.element(i), V = vel.element(i)
    const Nx = next.element(i)
    const v = Nx.xy.toVar()
    const p0 = P.xz
    const p1 = p0.add(v.add(Nx.zw).mul(U.dt)).toVar()
    If(at(p1).z.lessThan(0.01), () => { p1.assign(p0) })
    // The jeep is solid: a step that ends inside its box (grown by the animal's body) ends on the box's nearer side.
    If(U.jeep.w.greaterThan(0.5), () => {
      const cs = cos(U.jeep.z), sn = sin(U.jeep.z), jd = p1.sub(U.jeep.xy)
      const lx = jd.x.mul(cs).sub(jd.y.mul(sn)), lz = jd.x.mul(sn).add(jd.y.mul(cs))
      const reach = mix(U.jeepHalf.z, U.jeepHalf.w, I.x).add(0.02)
      const ex = U.jeepHalf.x.add(reach), ez = U.jeepHalf.y.add(reach)
      If(abs(lx).lessThan(ex).and(abs(lz).lessThan(ez)), () => {
        const side = ex.sub(abs(lx)).lessThan(ez.sub(abs(lz)))
        const nx = select(side, select(lx.lessThan(0), ex.negate(), ex), lx), nz = select(side, lz, select(lz.lessThan(0), ez.negate(), ez))
        p1.assign(U.jeep.xy.add(vec2(nx.mul(cs).add(nz.mul(sn)), nz.mul(cs).sub(nx.mul(sn)))))
      })
    })
    const F = at(p1)
    const sp = length(v)
    const dh = atan(v.x, v.y).sub(P.w)
    const head = P.w.add(atan(sin(dh), cos(dh)).mul(float(1).sub(exp(U.dt.mul(-6)))).mul(step(0.012, sp)))
    const rate = min(sp.div(mix(float(STRIDE.wildebeest), float(STRIDE.gazelle), I.x)), 2.4)
    const phase = fract(V.z.add(rate.mul(U.dt)))
    const speed = mix(V.w, sp, float(1).sub(exp(U.dt.mul(-5))))
    const s = st.element(i).toVar()
    // Joins the lap at its own moment of the release spread.
    If(s.y.lessThan(0.5).and(s.z.lessThan(U.lap)).and(U.time.greaterThan(U.lapStart.add(fract(I.z.mul(7.77)).mul(U.span)))), () => {
      s.assign(vec4(0, 1, U.lap, 0))
    })
    If(s.y.greaterThan(0.5), () => {
      const W = wpAt(s.x), dW = length(W.xy.sub(p1))
      const passed = length(wpAt(s.x.add(1)).xy.sub(p1)).lessThan(dW.sub(0.05)).and(s.x.lessThan(nWp - 1.5))
      If(held(s).not().and(dW.lessThan(0.45).or(passed)), () => { s.assign(vec4(s.x.add(1), s.y, s.z, s.w)) })
      // Home again (anywhere in the pasture): grazing until the next lap.
      const home = s.x.greaterThan(nWp - 1.5).and(length(U.home.xy.sub(p1)).lessThan(GRAZE_R * 0.9))
      If(s.x.greaterThan(nWp - 0.5).or(home), () => { s.assign(vec4(0, 0, s.z, 0)) })
    })
    pos.element(i).assign(vec4(p1.x, F.x, p1.y, head))
    vel.element(i).assign(vec4(v, phase, speed))
    st.element(i).assign(s)
  })().compute(N)

  const snap = { pos: new Float32Array(a.pos), st: new Float32Array(a.st) }
  let pending = false
  return {
    gpu: true, N, pos: snap.pos, st: snap.st,
    async warm() {
      U.dt.value = 0
      await gl.computeAsync([steer, move])
    },
    step(c) {
      U.dt.value = c.dt; U.time.value = c.time; U.lap.value = c.lap; U.lapStart.value = c.lapStart; U.span.value = c.span; U.lite.value = c.lite
      U.gates.value.set(...c.gates)
      U.fear.value.set(...c.fear)
      U.jeep.value.set(...c.jeep)
      U.jeepHalf.value.set(...c.jeepHalf)
      U.laneA.value.set(c.lane[0], c.lane[1], c.lane[2], c.lane[3])
      U.laneK.value.set(c.lane[4], c.lane[5])
      for (let k = 0; k < REP_MAX; k++) repVals[k].fromArray(c.reps, k * 4)
      gl.compute([steer, move])
    },
    sync() {
      if (pending) return
      pending = true
      Promise.all([gl.getArrayBufferAsync(posA), gl.getArrayBufferAsync(stA)]).then(([p, s]) => {
        snap.pos.set(new Float32Array(p).subarray(0, N * 4))
        snap.st.set(new Float32Array(s).subarray(0, N * 4))
      }).catch(() => {}).finally(() => { pending = false })
    },
    agent(_kind, offset) {
      return () => {
        const k = instanceIndex.add(uint(offset))
        return {
          pos: storage(posA, 'vec4', N).toReadOnly().element(k),
          vel: storage(velA, 'vec4', N).toReadOnly().element(k),
          info: storage(infoA, 'vec4', N).toReadOnly().element(k),
        }
      }
    },
    dispose() {},
  }
}

/** WebGL2: the same rules on the CPU for a small flock; its arrays feed the instanced attributes directly. */
function cpuSim(f: Field, r: RouteData, a: ReturnType<typeof seedAgents>): Sim & { attrs: Record<Kind, Record<'iPos' | 'iVel' | 'iInfo', THREE.InstancedBufferAttribute>> } {
  const N = a.N, { info, pos, vel, st } = a
  const next = new Float32Array(N * 4)
  const nWp = r.points.length
  const nw = info.reduce((s, _, k) => (k % 4 === 0 && info[k] === 0 ? s + 1 : s), 0)
  const view = (arr: Float32Array, kind: Kind) => new THREE.InstancedBufferAttribute(kind === 'wildebeest' ? arr.subarray(0, nw * 4) : arr.subarray(nw * 4), 4)
  const attrs = Object.fromEntries(KINDS.map(k => [k, { iPos: view(pos, k), iVel: view(vel, k), iInfo: view(info, k) }])) as Record<Kind, Record<'iPos' | 'iVel' | 'iInfo', THREE.InstancedBufferAttribute>>
  const ss = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }
  const fract = (x: number) => x - Math.floor(x)
  const held = (k: number, c: Control) => st[k + 1] > 0.5 && ((st[k] === c.gates[0] && c.gates[2] < 0.5) || (st[k] === c.gates[1] && c.gates[3] < 0.5))
  const wp = (x: number) => r.points[Math.min(Math.max(Math.floor(x), 0), nWp - 1)]
  return {
    gpu: false, N, pos, st, attrs,
    step(c) {
      const dt = c.dt
      for (let i = 0; i < N; i++) {
        const k = i * 4, px = pos[k], pz = pos[k + 2], vx = vel[k], vz = vel[k + 1], body = info[k + 1], seed = info[k + 2]
        let sx = 0, sz = 0, ax = 0, az = 0, cx = 0, cz = 0, n = 0
        const fx = Math.sin(pos[k + 3]), fz = Math.cos(pos[k + 3])
        for (let j = 0; j < N; j++) {
          if (j === i) continue
          const q = j * 4, dx = pos[q] - px, dz = pos[q + 2] - pz, d2 = dx * dx + dz * dz
          if (d2 >= NEIGH * NEIGH) continue
          n++; cx += dx; cz += dz; ax += vel[q]; az += vel[q + 1]
          const rr = Math.max(0.001, Math.sqrt(d2)), reach = (body + info[q + 1]) * 1.5
          const al = dx * fx + dz * fz, re = Math.sqrt(Math.max(0, d2 - al * al) + al * al * SEP.along * SEP.along)
          if (re < reach) { const w = (1 - re / reach) ** 2; sx -= (dx / rr) * w; sz -= (dz / rr) * w }
        }
        const F = sampleField(f, px, pz)
        const gx = sampleField(f, px + CELL, pz).dist - sampleField(f, px - CELL, pz).dist
        const gz = sampleField(f, px, pz + CELL).dist - sampleField(f, px, pz - CELL).dist
        const water = F.depth > 0.03, migrating = st[k + 1] > 0.5
        const kSpec = info[k] > 0.5 ? SPEED.gazelleK : 1
        const fdx = px - c.fear[0], fdz = pz - c.fear[1], fl = Math.max(0.001, Math.hypot(fdx, fdz))
        const fearK = c.fear[3] * (1 - ss(c.fear[2] * 0.4, c.fear[2], fl))
        const base = (migrating ? SPEED.trek : SPEED.graze) * (water ? SPEED.waterK : 1)
        // The jeep's lane (as on the GPU).
        const la = c.lane, lbx = la[2] - la[0], lbz = la[3] - la[1]
        const tt = Math.min(1, Math.max(0, ((px - la[0]) * lbx + (pz - la[1]) * lbz) / Math.max(1e-6, lbx * lbx + lbz * lbz)))
        const ldx = px - la[0] - lbx * tt, ldz = pz - la[1] - lbz * tt, ll = Math.max(0.001, Math.hypot(ldx, ldz))
        const laneW = la[5] > 0 ? Math.max(0, 1 - ll / la[4]) : 0
        const vmax = Math.max((base + (SPEED.flee - base) * fearK) * kSpec, laneW * SPEED.trek * 1.3)
        let dx: number, dz: number
        const go = fract(c.time * 0.09 + seed * 7.31) < 0.4 ? 1 : 0
        if (migrating) {
          const W0 = wp(st[k]), Wp = wp(st[k] - 1), ex = W0.x - Wp.x + 1e-5, ez = W0.y - Wp.y, el = Math.hypot(ex, ez)
          const lane = (fract(seed * 5.13) - 0.5) * LANE
          const W = { x: W0.x - (ez / el) * lane, y: W0.y + (ex / el) * lane }
          const tx = W.x - px, tz = W.y - pz, dw = Math.max(0.001, Math.hypot(tx, tz))
          const arrive = held(k, c) ? ss(0.05, 0.7, dw) : 1
          dx = (tx / dw) * vmax * arrive; dz = (tz / dw) * vmax * arrive
        } else {
          const hx = r.home.x - px, hz = r.home.y - pz, dh = Math.max(0.001, Math.hypot(hx, hz)), out = ss(GRAZE_R * 0.75, GRAZE_R, dh)
          const wx = Math.sin(c.time * 0.31 + seed * 41), wz = Math.cos(c.time * 0.27 + seed * 23)
          dx = ((hx / dh) * out + wx * go * (1 - out)) * SPEED.graze; dz = ((hz / dh) * out + wz * go * (1 - out)) * SPEED.graze
        }
        let accx = (dx - vx) * 2.2 + sx * 1.6, accz = (dz - vz) * 2.2 + sz * 1.6
        if (n > 0) {
          const ka = migrating ? 0.8 : 0.2, kc = migrating ? 0.5 : 0.12
          accx += (ax / n - vx) * ka + (cx / n) * kc; accz += (az / n - vz) * ka + (cz / n) * kc
        }
        const wall = (1 - ss(0, 0.22, F.dist)) ** 2 * 3, gl = Math.hypot(gx + 1e-5, gz) || 1
        accx += ((gx + 1e-5) / gl) * wall + (fdx / fl) * fearK * 4; accz += (gz / gl) * wall + (fdz / fl) * fearK * 4
        for (let m = 0; m < REP_MAX; m++) {
          const R = m * 4
          if (c.reps[R + 3] <= 0) continue
          const ddx = px - c.reps[R], ddz = pz - c.reps[R + 1], l = Math.max(0.001, Math.hypot(ddx, ddz)), reach = c.reps[R + 2] + body + 0.08
          if (l < reach) { const w = (1 - l / reach) * c.reps[R + 3] * 3; accx += (ddx / l) * w; accz += (ddz / l) * w }
        }
        if (laneW > 0) { const w = laneW * la[5] * 3; accx += (ldx / ll) * w; accz += (ldz / ll) * w }
        let nx = vx + accx * dt, nz = vz + accz * dt
        if (!migrating && !go && fearK < 0.05 && laneW < 0.01) { const d = Math.exp(-3 * dt); nx *= d; nz *= d }
        const sp = Math.hypot(nx, nz)
        if (sp > vmax) { nx *= vmax / sp; nz *= vmax / sp }
        let ux = sx * SEP.push, uz = sz * SEP.push
        const ul = Math.hypot(ux, uz)
        if (ul > SEP.max) { ux *= SEP.max / ul; uz *= SEP.max / ul }
        next.set([nx, nz, ux, uz], i * 4)
      }
      for (let i = 0; i < N; i++) {
        const k = i * 4, vx = next[k], vz = next[k + 1]
        let px = pos[k] + (vx + next[k + 2]) * dt, pz = pos[k + 2] + (vz + next[k + 3]) * dt
        if (sampleField(f, px, pz).dist < 0.01) { px = pos[k]; pz = pos[k + 2] }
        // The jeep is solid (as on the GPU): out of its box, grown by the body, on the nearer side.
        if (c.jeep[3] > 0.5) {
          const cs = Math.cos(c.jeep[2]), sn = Math.sin(c.jeep[2]), jx = px - c.jeep[0], jz = pz - c.jeep[1]
          let lx = jx * cs - jz * sn, lz = jx * sn + jz * cs
          const reach = (info[k] > 0.5 ? c.jeepHalf[3] : c.jeepHalf[2]) + 0.02
          const ex = c.jeepHalf[0] + reach, ez = c.jeepHalf[1] + reach
          if (Math.abs(lx) < ex && Math.abs(lz) < ez) {
            if (ex - Math.abs(lx) < ez - Math.abs(lz)) lx = lx < 0 ? -ex : ex; else lz = lz < 0 ? -ez : ez
            px = c.jeep[0] + lx * cs + lz * sn; pz = c.jeep[1] + lz * cs - lx * sn
          }
        }
        const sp = Math.hypot(vx, vz)
        if (sp > 0.012) { const d = Math.atan2(vx, vz) - pos[k + 3]; pos[k + 3] += Math.atan2(Math.sin(d), Math.cos(d)) * (1 - Math.exp(-6 * dt)) }
        const stride = info[k] > 0.5 ? STRIDE.gazelle : STRIDE.wildebeest
        vel[k] = vx; vel[k + 1] = vz
        vel[k + 2] = fract(vel[k + 2] + Math.min(sp / stride, 2.4) * dt)
        vel[k + 3] += (sp - vel[k + 3]) * (1 - Math.exp(-5 * dt))
        pos[k] = px; pos[k + 1] = sampleField(f, px, pz).h; pos[k + 2] = pz
        if (st[k + 1] < 0.5 && st[k + 2] < c.lap && c.time > c.lapStart + fract(info[k + 2] * 7.77) * c.span) { st[k] = 0; st[k + 1] = 1; st[k + 2] = c.lap }
        if (st[k + 1] > 0.5) {
          const W = wp(st[k]), dW = Math.hypot(W.x - px, W.y - pz), Wn = wp(st[k] + 1)
          const passed = Math.hypot(Wn.x - px, Wn.y - pz) < dW - 0.05 && st[k] < nWp - 1.5
          if (!held(k, c) && (dW < 0.45 || passed)) st[k] += 1
          const home = st[k] > nWp - 1.5 && Math.hypot(r.home.x - px, r.home.y - pz) < GRAZE_R * 0.9
          if (st[k] > nWp - 0.5 || home) { st[k] = 0; st[k + 1] = 0 }
        }
      }
      for (const kind of KINDS) { attrs[kind].iPos.needsUpdate = true; attrs[kind].iVel.needsUpdate = true }
    },
    sync() {},
    agent() { return () => ({ pos: attribute('iPos', 'vec4'), vel: attribute('iVel', 'vec4'), info: attribute('iInfo', 'vec4') }) },
    dispose() {},
  }
}

// ------------------------------------------------------------------------------------------------ controller

interface Built { field: Field; route: RouteData; vats: Record<Kind, Vat> }

class HerdWorld {
  readonly group = new THREE.Group()
  readonly meshes: Partial<Record<Kind, THREE.Mesh>> = {}
  readonly hits: THREE.Mesh[] = []
  readonly counts: Record<Kind, number>
  private c: Control
  private lapState: 'graze' | 'migrate' = 'graze'
  /** Laps asked for (the button) and when the next may start. */
  private wanted = 0
  private nextLap = Infinity
  private phase: MigrationPhase | null = null
  /** Called when the lap's phase changes, and with 'done' when everyone is back. */
  onPhase: (p: MigrationPhase) => void = () => {}
  private gate = [0, 1].map(() => ({ open: false, until: 0, first: -1 }))
  private stats = { migrating: 0, waiting: [0, 0], pending: [0, 0], swimming: 0, farBank: 0, active: 0, back: 0, swimOut: 0, swimBack: 0 }
  private fearDecay = 0
  private syncT = 0
  private rippleT = 0
  private splashT = 0
  private swimmers: [number, number, number][] = []
  /** x, z of every animal on the board now (for the jeep, herdState.boids). */
  private xz = new Float32Array(0)
  private repObjs: { o: THREE.Object3D; r: number; k: number }[] = []
  private lastTap = new THREE.Vector3()
  private hasTap = false
  private liteCounts: Record<Kind, number>

  constructor(readonly sim: Sim, private b: Built, private scene: THREE.Object3D, counts: Record<Kind, number>, liteCounts: Record<Kind, number>) {
    this.counts = counts
    this.liteCounts = liteCounts
    this.c = { dt: 0, time: 0, lap: 0, lapStart: -1e6, span: sim.gpu ? LAP.spread.gpu : LAP.spread.cpu, lite: 0, gates: [b.route.gates[0], b.route.gates[1], 0, 0], fear: [0, 0, 1, 0], reps: new Float32Array(REP_MAX * 4),
      jeep: [0, 0, 0, 0], jeepHalf: [jeepState.hx, jeepState.hz, b.vats.wildebeest.reach, b.vats.gazelle.reach], lane: [0, 0, 0, 0, 1, 0] }
    herdState.reach = Math.max(b.vats.wildebeest.reach, b.vats.gazelle.reach)
    this.group.name = 'herd'
    let offset = 0
    for (const kind of KINDS) {
      const vat = b.vats[kind], n = counts[kind]
      if (n > 0) {
        const geo = vat.geometry
        if (!sim.gpu) for (const [name, at] of Object.entries((sim as ReturnType<typeof cpuSim>).attrs[kind])) geo.setAttribute(name, at)
        geo.instanceCount = n
        const mesh = new THREE.Mesh(geo, herdMaterial(vat, kind, sim.agent(kind, offset)))
        mesh.name = `herd_${kind}`
        mesh.frustumCulled = false   // placed by the shader
        mesh.castShadow = true
        mesh.receiveShadow = true
        mesh.raycast = () => {}
        this.group.add(mesh)
        this.meshes[kind] = mesh
      }
      offset += n
    }
    // Taps land on a few boxes over the densest parts of the herd (the boids themselves are only on the GPU).
    const box = new THREE.BoxGeometry(0.8, 0.35, 0.8), mat = new THREE.MeshBasicMaterial()
    for (let k = 0; k < 36; k++) {
      const h = new THREE.Mesh(box, mat)
      h.visible = false
      h.userData = { pick: { kind: 'animal', id: 'herd' }, pickAlways: false }
      h.position.y = -50
      this.hits.push(h)
      this.group.add(h)
    }
    const names = ['animal_wildebeest', 'animal_wildebeest_1', 'animal_wildebeest_2', 'animal_wildebeest_3', 'animal_wildebeest_4', 'animal_hippo', 'extra_crocodile', 'animal_cheetah']
    this.find = () => {
      this.repObjs = names.map(n => scene.getObjectByName(n)).filter((o): o is THREE.Object3D => !!o)
        .map(o => ({ o, r: /hippo|crocodile/.test(o.name) ? 0.3 : 0.14, k: 1 }))
    }
  }
  private find: () => void

  setLite(lite: boolean) {
    if (!this.sim.gpu) return
    this.c.lite = lite ? 1 : 0
    for (const kind of KINDS) { const m = this.meshes[kind]; if (m) (m.geometry as THREE.InstancedBufferGeometry).instanceCount = lite ? this.liteCounts[kind] : this.counts[kind] }
    for (const m of Object.values(this.meshes)) if (m) m.castShadow = !lite
  }

  /** A tap: one startles the nearest few; three (or an angry lead wildebeest / cheetah nearby) scatter the herd. */
  react(angry: boolean, at?: THREE.Vector3) {
    const p = at ?? (this.hasTap ? this.lastTap : null) ?? this.centre()
    if (!p) return
    this.c.fear = [p.x, p.z, angry ? 2.2 : 0.9, 1]
    this.fearDecay = angry ? 1 / 3.5 : 1 / 1.4
    if (angry) spawnEffect({ kind: 'burst', position: new THREE.Vector3(p.x, sampleField(this.b.field, p.x, p.z).h + 0.05, p.z), color: '#d9b77a', count: 40, size: 0.03, spread: 1.6, duration: 1.4 })
  }

  noteTap(p: THREE.Vector3) { this.lastTap.copy(p); this.hasTap = true }

  /** Centre (x, ground height, z) and radius of the route with the pasture, for the camera. */
  extent() {
    const r = this.b.route, pts = [...r.points, r.home]
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.y); z1 = Math.max(z1, p.y) }
    const x = (x0 + x1) / 2, z = (z0 + z1) / 2
    return { x, z, y: sampleField(this.b.field, x, z).h, r: Math.max(1.5, Math.hypot(x1 - x0, z1 - z0) / 2 + GRAZE_R * 0.3) }
  }

  /** Asks for lap `n` (the button's count); it starts LAP.first s later, or once the lap under way is over. */
  request(n: number) {
    if (n <= this.wanted) return
    this.wanted = n
    if (this.lapState === 'graze' && this.c.lap < this.lapsWanted()) this.nextLap = this.c.time + LAP.first
  }

  private lapsWanted() { return this.wanted }

  /**
   * Where the lap stands, from the counts readStats() just made. The column is long (the last animals leave the
   * pasture as the first reach the far bank), so a phase is where most of the herd is: past the first ford, past
   * the second, home. Before most have crossed: in the water as soon as the first jump in.
   */
  private phaseNow(): MigrationPhase {
    const s = this.stats, n = Math.max(1, s.active)
    if (this.lapState === 'graze') return 'done'
    const pastFirst = s.migrating - s.pending[0] + s.back, pastSecond = s.migrating - s.pending[1] + s.back
    if (s.back >= n / 2) return 'home'
    if (pastSecond >= n * 0.35) return 'back'
    if (pastFirst >= n * 0.6) return 'far'
    if (s.swimOut > 0 || pastFirst > 0) return 'cross'
    return s.waiting[0] > 0 ? 'gather' : 'set'
  }

  centre() {
    const { pos, N } = this.sim
    let x = 0, y = 0, z = 0, n = 0
    for (let i = 0; i < N; i++) if (this.isActive(i)) { x += pos[i * 4]; y += pos[i * 4 + 1]; z += pos[i * 4 + 2]; n++ }
    return n ? new THREE.Vector3(x / n, y / n, z / n) : null
  }

  private isActive(i: number) {
    if (!this.sim.gpu || !this.c.lite) return true
    let o = 0
    for (const kind of KINDS) { if (i < o + this.counts[kind]) return i - o < this.liteCounts[kind]; o += this.counts[kind] }
    return false
  }

  private readStats() {
    const { pos, st, N } = this.sim, r = this.b.route, s = this.stats
    s.migrating = 0; s.waiting = [0, 0]; s.pending = [0, 0]; s.swimming = 0; s.farBank = 0; s.active = 0; s.back = 0; s.swimOut = 0; s.swimBack = 0
    this.swimmers.length = 0
    const farZ = r.farZ
    if (this.xz.length < N * 2) this.xz = new Float32Array(N * 2)
    for (let i = 0; i < N; i++) {
      if (!this.isActive(i)) continue
      const k = i * 4, x = pos[k], z = pos[k + 2]
      this.xz[s.active * 2] = x; this.xz[s.active * 2 + 1] = z
      s.active++
      // Joined this lap and home again.
      if (this.c.lap > 0 && st[k + 1] < 0.5 && st[k + 2] === this.c.lap) s.back++
      if (st[k + 1] > 0.5 && st[k + 2] === this.c.lap) {
        s.migrating++
        for (const g of [0, 1]) {
          const gw = r.gates[g]
          if (st[k] <= gw) s.pending[g]++
          if (st[k] === gw && r.points[gw].distanceTo(new THREE.Vector2(x, z)) < 0.9) s.waiting[g]++
        }
      }
      const F = sampleField(this.b.field, x, z)
      if (F.depth > 0.03) {
        s.swimming++; this.swimmers.push([x, pos[k + 1] + F.depth, z])
        // This lap's swimmers, on the way out (between the fords' waypoints) or back.
        if (st[k + 1] > 0.5 && st[k + 2] === this.c.lap) { if (st[k] > r.gates[1]) s.swimBack++; else s.swimOut++ }
      }
      else if (z > farZ && x > 4) s.farBank++
    }
  }

  private placeHits() {
    const { pos, N } = this.sim
    const cells = new Map<number, [number, number, number, number]>()
    for (let i = 0; i < N; i++) {
      if (!this.isActive(i)) continue
      const x = pos[i * 4], y = pos[i * 4 + 1], z = pos[i * 4 + 2]
      const key = Math.floor(x / 0.7) * 1000 + Math.floor(z / 0.7)
      const c = cells.get(key) ?? [0, 0, 0, 0]
      c[0] += x; c[1] += y; c[2] += z; c[3]++
      cells.set(key, c)
    }
    const list = [...cells.values()].filter(c => c[3] >= 2).sort((a, b) => b[3] - a[3])
    this.hits.forEach((h, k) => {
      const c = list[k]
      h.userData.pickAlways = !!c
      if (c) h.position.set(c[0] / c[3], c[1] / c[3] + 0.12, c[2] / c[3])
      else h.position.y = -50
    })
  }

  update(dt: number, now: number) {
    const c = this.c
    c.dt = dt
    c.time = now
    // Kept clear of the jeep, the lead animals, the hippo and the crocodile. The jeep is two circles along its body
    // (and the move pass puts anyone inside its box back out). While it drives, the road just ahead of it is a lane
    // they are pushed out of across it (harder while it waits for them), so the column parts in front of it.
    if (!this.repObjs.length) this.find()
    c.reps.fill(0)
    const w = new THREE.Vector3()
    const put = (k: number, x: number, z: number, r: number, s: number) => c.reps.set([x, z, r, s], k * 4)
    const J = jeepState, fx = Math.sin(J.yaw), fz = Math.cos(J.yaw), a = J.hz - J.hx
    const jr = J.hx + herdState.reach + 0.05
    put(0, J.position.x - fx * a, J.position.z - fz * a, jr, 1.6)
    put(1, J.position.x + fx * a, J.position.z + fz * a, jr, 1.6)
    this.repObjs.slice(0, REP_MAX - 2).forEach((e, k) => { e.o.getWorldPosition(w); put(k + 2, w.x, w.z, e.r, e.o.visible ? e.k : 0) })
    if (J.moving) {
      const L = J.hz + 0.8
      c.lane = [J.position.x, J.position.z, J.position.x + J.forward.x * L, J.position.z + J.forward.z * L, J.hx + herdState.reach + 0.08, J.waiting ? 2.4 : 1.2]
    } else c.lane[5] = 0
    c.jeep = [J.position.x, J.position.z, J.yaw, 1]
    c.jeepHalf[0] = J.hx; c.jeepHalf[1] = J.hz
    if (c.fear[3] > 0) c.fear[3] = Math.max(0, c.fear[3] - dt * this.fearDecay)
    // Laps only when asked for (the 大迁徙 button); between them the herd grazes in the pasture.
    if (this.lapState === 'graze' && c.lap < this.lapsWanted() && now >= this.nextLap) {
      c.lap++
      c.lapStart = now
      this.lapState = 'migrate'
      this.phase = null
      this.gate.forEach(g => { g.open = false; g.first = -1 })
    } else if (this.lapState === 'migrate' && now > c.lapStart + c.span + 6 && (this.stats.migrating === 0 || this.stats.back >= this.stats.active * 0.9)) {
      // Done once nine in ten are home: the last stragglers (held up at the fords) finish the walk on their own.
      this.lapState = 'graze'
      this.nextLap = c.lap < this.lapsWanted() ? now + LAP.first : Infinity
    }
    // Gates: open once a crowd has gathered on the bank (or someone has waited a while), for a few seconds; then
    // gather again.
    this.gate.forEach((g, i) => {
      const s = this.stats, G = GATE[i]
      if (!g.open) {
        if (s.waiting[i] > 0 && g.first < 0) g.first = now
        // Once the first have plunged in, the rest keep following until the lap is over (no second wait on the bank).
        if (s.pending[i] > 0 && (s.waiting[i] >= Math.max(4, G.crowd * s.pending[i]) || (g.first >= 0 && now - g.first > G.wait))) { g.open = true; g.until = Infinity }
      } else if (now > g.until) { g.open = false; g.first = -1 }
      c.gates[2 + i] = g.open ? 1 : 0
    })
    this.sim.step(c)
    if ((this.syncT -= dt) <= 0) {
      this.syncT = 0.4
      this.sim.sync()
      this.readStats()
      this.placeHits()
      herdState.boids = this.xz.subarray(0, this.stats.active * 2)
      herdState.crossing = this.swimmers.length ? this.swimmers.reduce((a, p) => a.set(a.x + p[0] / this.swimmers.length, 0, a.z + p[2] / this.swimmers.length), new THREE.Vector3()) : null
      herdState.centre = this.centre()
      if (c.lap > 0) {
        const p = this.phaseNow()
        // Phases only move forward within a lap (a straggler in the water does not take 'far' back to 'cross').
        const order = Object.keys(PHASES) as MigrationPhase[]
        if (p !== this.phase && (this.phase === null || order.indexOf(p) > order.indexOf(this.phase))) { this.phase = p; this.onPhase(p) }
      }
    }
    // A scatter (wide radius) counts fully, a startle of the nearest few half.
    herdState.fear = c.fear[3] * (c.fear[2] > 1.5 ? 1 : 0.5)
    // Rings on the water where they swim, and a splash now and then.
    if (this.swimmers.length && (this.rippleT -= dt) <= 0) {
      this.rippleT = 0.5
      const p = this.swimmers[Math.floor(Math.random() * this.swimmers.length)]
      spawnEffect({ kind: 'ripple', position: new THREE.Vector3(p[0], p[1] + 0.005, p[2]), color: '#dff6ff', radius: 0.22, count: 2, duration: 1.3 })
    }
    if (this.swimmers.length >= 6 && (this.splashT -= dt) <= 0) { this.splashT = 5; sfx.splash() }
  }

  probe(ready: boolean) {
    const r = this.b.route, s = this.stats
    return {
      ready, backend: this.sim.gpu ? 'gpu' : 'cpu', count: s.active, kinds: this.c.lite ? this.liteCounts : this.counts, lap: this.c.lap, phase: this.lapState,
      step: this.phase, wanted: this.wanted, t: +this.c.time.toFixed(1), back: s.back,
      gates: this.gate.map(g => g.open), migrating: s.migrating, waiting: s.waiting, swimming: s.swimming, farBank: s.farBank,
      fear: +this.c.fear[3].toFixed(2), home: [+r.home.x.toFixed(2), +r.home.y.toFixed(2)], route: { points: r.points.length, gates: r.gates, length: +r.length.toFixed(1) },
      hits: this.hits.filter(h => h.userData.pickAlways).length,
    }
  }

  /** Waypoints and agent positions, for the debug map. */
  dump() {
    return { route: this.b.route.points.map(p => [+p.x.toFixed(2), +p.y.toFixed(2)]), gates: this.b.route.gates, home: [this.b.route.home.x, this.b.route.home.y], pos: [...this.sim.pos].map(v => +v.toFixed(2)), st: [...this.sim.st] }
  }

  dispose() {
    this.sim.dispose()
    for (const m of Object.values(this.meshes)) if (m) (m.material as THREE.Material).dispose()
    for (const kind of KINDS) { this.b.vats[kind].tex.dispose() }
    this.b.field.texture.dispose()
  }
}

const nextFrame = () => new Promise<void>(r => setTimeout(r, 0))

/**
 * Turns the camera to the whole route (pasture, both fords, the far bank), keeping the user's compass direction
 * and coming down to a 55° view, with a smooth move. The follow and balloon views give way to the free view first.
 */
function frameCrossing(world: HerdWorld, get: () => { controls: unknown; camera: THREE.Camera }) {
  const ctl = get().controls as { setLookAt?: (...a: (number | boolean)[]) => Promise<void> } | null
  if (!ctl?.setLookAt) return
  const g = useGame.getState()
  if (g.view !== 'orbit') g.setView('orbit')
  const { x, y, z, r } = world.extent()
  const cam = get().camera as THREE.PerspectiveCamera
  const az = Math.atan2(cam.position.x - x, cam.position.z - z)
  const polar = THREE.MathUtils.degToRad(55)
  const d = r / Math.sin(THREE.MathUtils.degToRad((cam.fov ?? 32) / 2)) * 1.05
  void ctl.setLookAt(x + d * Math.sin(polar) * Math.sin(az), y + d * Math.cos(polar), z + d * Math.sin(polar) * Math.cos(az), x, y, z, true)
}

export function Herd({ diorama, route, terrain, urls }: { diorama: Diorama; route: Route; terrain: Terrain; urls?: Record<string, string> }) {
  const gl = useThree(s => s.gl) as unknown as THREE.WebGPURenderer
  const scene = useThree(s => s.scene)
  const get = useThree(s => s.get)
  const lite = useQuality(s => s.quality === 'lite')
  const reaction = useGame(s => s.reaction)
  const run = useGame(s => s.migrationRun)
  const [world, setWorld] = useState<HerdWorld | null>(null)
  const [ready, setReady] = useState(false)
  const holder = useMemo(() => { const g = new THREE.Group(); g.name = 'herd_root'; g.visible = false; return g }, [])

  // Mounted by the 大迁徙 button (Experience.tsx): fetch, build, report the progress on the button.
  useEffect(() => {
    const game = useGame.getState()
    const progress = (k: number) => useGame.setState({ migrationLoad: k })
    const fail = (why: string) => { game.stopMigration(); game.say(why, 'warn') }
    // A/B switch, as World.tsx's ?sc: ?sc=-herd leaves the herd out.
    const sc = new URLSearchParams(location.search).get('sc')
    if (!urls?.wildebeest_lod || !urls.gazelle || sc === 'off' || sc?.split(',').includes('-herd')) { fail('这个版本没有迁徙兽群。'); return }
    let alive = true, made: HerdWorld | null = null
    ;(async () => {
      // The gazelle's far mesh comes with the P2 gazelles' file (already loaded in the background, most times).
      let got = 0
      const one = (p: Promise<GLTF>) => p.then(g => { progress(0.1 + 0.3 * ++got / 2); return g })
      progress(0.05)
      const [wb, gz] = await Promise.all([one(loadShared(asset(urls.wildebeest_lod))), one(loadShared(asset(urls.gazelle), g => tintExtra('gazelle', g)))])
      if (!alive) return
      const field = buildField(terrain)
      progress(0.5); await nextFrame()
      const plan = field && planRoute(field, terrain, diorama, route)
      progress(0.6); await nextFrame()
      const vw = bakeVat(wb, 'wildebeest_lod', 'wildebeest', { idle: 'idle', walk: 'walk' })
      progress(0.65); await nextFrame()
      const vg = bakeVat(gz, 'gazelle_lod', 'gazelle', { idle: 'idle', walk: 'walk', run: 'run' })
      progress(0.7)
      if (!alive) return
      if (!field || !plan || !vw || !vg) { console.warn('herd: no field, route or far mesh', { field: !!field, plan: !!plan, vw: !!vw, vg: !!vg }); fail('兽群没能加载出来。'); return }
      const gpu = (gl as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend?.isWebGPUBackend === true
      const counts = gpu ? COUNT.high : COUNT.cpu
      const liteCounts = gpu ? COUNT.lite : COUNT.cpu
      const agents = seedAgents(field, plan, counts, liteCounts)
      const sim = gpu ? gpuSim(gl, field, plan, agents) : cpuSim(field, plan, agents)
      if (gpu) await (sim as ReturnType<typeof gpuSim>).warm().catch(err => console.warn('herd compute', err))
      if (!alive) { sim.dispose(); return }
      progress(0.85)
      made = new HerdWorld(sim, { field, route: plan, vats: { wildebeest: vw, gazelle: vg } }, scene, counts, liteCounts)
      setWorld(made)
    })().catch(err => { console.warn('herd', err); if (alive) fail('兽群没能加载出来。') })
    return () => { alive = false; made?.dispose() }
  }, [urls, terrain, diorama, route, gl, scene])

  // Pipelines are built before the herd shows (as for the P2 creatures); then the camera frames the crossing.
  useEffect(() => {
    if (!world) return
    holder.add(world.group)
    let alive = true
    precompile(gl, scene, get().camera).catch(() => {}).finally(() => {
      if (!alive) return
      holder.visible = true
      setReady(true)
      useGame.setState({ migration: 'on', migrationLoad: 1 })
      frameCrossing(world, get)
    })
    return () => { alive = false; holder.remove(world.group) }
  }, [world, holder, gl, scene, get])

  // Each press of the button (migrationRun) asks for one more lap; the lap's phases go to the button and the toast.
  useEffect(() => {
    if (!world) return
    world.onPhase = p => {
      const g = useGame.getState()
      useGame.setState({ migrationPhase: PHASES[p].label, ...(p === 'done' ? { migration: 'done' as const } : {}) })
      if (!g.photo) g.say(PHASES[p].say, p === 'cross' ? 'warn' : 'info')
    }
    return () => { world.onPhase = () => {} }
  }, [world])
  useEffect(() => { if (world && ready) world.request(run) }, [world, ready, run])

  useEffect(() => { world?.setLite(lite) }, [world, lite])

  useEffect(() => {
    if (!world) return
    let taps: number[] = []
    animalTaps.set('herd', () => {
      sfx.unlock()
      const now = performance.now() / 1000
      taps = [...taps.filter(t => now - t < 2.2), now]
      const angry = taps.length >= 3
      if (angry) taps = []
      world.react(angry)
      sfx.animal('wildebeest', angry)
      useGame.getState().say(SAY[angry ? 'angry' : 'calm'], angry ? 'angry' : 'calm')
    })
    return () => { animalTaps.delete('herd') }
  }, [world])

  // The herd bolts when the lead wildebeest charges or the cheetah sprints close by.
  useEffect(() => {
    if (!world || !reaction || reaction.mood !== 'angry' || (reaction.id !== 'wildebeest' && reaction.id !== 'cheetah')) return
    const at = scene.getObjectByName(`animal_${reaction.id}`)?.getWorldPosition(new THREE.Vector3())
    const c = world.centre()
    if (at && c && Math.hypot(at.x - c.x, at.z - c.z) < 4) world.react(true, at)
  }, [reaction, world, scene])

  useEffect(() => {
    herdProbe.get = () => (world ? world.probe(ready) : { ready: false })
    herdProbe.dump = () => world?.dump() ?? null
    herdState.startle = world ? (x, z) => world.react(false, new THREE.Vector3(x, 0, z)) : null
    return () => { herdProbe.get = () => null; herdProbe.dump = () => null; herdState.crossing = null; herdState.centre = null; herdState.fear = 0; herdState.boids = null; herdState.startle = null }
  }, [world, ready])

  // ?debug&herdx=N: N steps a frame (a time-lapse of the laps for the test script).
  const lapse = useMemo(() => {
    const q = new URLSearchParams(location.search)
    return q.has('debug') ? Math.min(8, Math.max(1, Math.round(Number(q.get('herdx')) || 1))) : 1
  }, [])
  const clock = useMemo(() => ({ t: 0 }), [])
  useFrame((_, rawDt) => {
    if (!world || !holder.visible) return
    const dt = Math.min(rawDt, 0.05)
    for (let k = 0; k < lapse; k++) { clock.t += dt; world.update(dt, clock.t) }
  })

  return <group onPointerDown={e => { if (e.object.userData.pick?.id === 'herd') world?.noteTap(e.point) }}>
    <primitive object={holder} />
  </group>
}
