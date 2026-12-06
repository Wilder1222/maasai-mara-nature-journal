// Where the migration herd may walk (a 6 cm grid over the wildebeest and hippo plates) and its route through the two fords.
import * as THREE from 'three/webgpu'
import type { Diorama, Route } from '../parse'
import type { Terrain } from '../terrain'
import { CELL, ROAD_KEEP, TILES, GRAZE_R, WP_MAX, FORDS } from './rules'

// ------------------------------------------------------------------------------------------------------- field

export interface Field {
  x0: number; z0: number; W: number; H: number
  height: Float32Array; depth: Float32Array; dist: Float32Array; walk: Uint8Array
  texture: THREE.DataTexture
}

/** Walkable grid over the wildebeest and hippo plates (see the header), and its texture: r height, g water depth, b distance. */
export function buildField(t: Terrain): Field | null {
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
export function sampleField(f: Field, x: number, z: number) {
  const fx = Math.min(f.W - 1.001, Math.max(0, (x - f.x0) / CELL - 0.5)), fz = Math.min(f.H - 1.001, Math.max(0, (z - f.z0) / CELL - 0.5))
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * f.W + i
  const bl = (a: Float32Array) => (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + f.W] * (1 - u) + a[k + f.W + 1] * u) * v
  return { h: bl(f.height), depth: bl(f.depth), dist: bl(f.dist) }
}

export const cellOf = (f: Field, x: number, z: number) => {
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

export interface RouteData {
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
export function planRoute(f: Field, t: Terrain, d: Diorama, route: Route): RouteData | null {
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
