import * as THREE from 'three'

/** Footprint of a prop animals walk round (rock, tent, log, termite mound, tree trunk), on the board plane. */
export interface Obstacle { x: number; z: number; r: number }

const NOT_OBSTACLE = /^(ground|road|path|water|grass|tuft|scatter|route|stop|poi|herd|perch|tile|jeep|balloon|flame|plate|wall|strata|animal|board)/i
const TREE = /^(tree|baobab|acacia|sapling)/i
const STEP = 0.04

/**
 * The plates as a height field for roaming animals: every ground_<tile> mesh (plate top) and water_<tile>
 * surface is rasterised once into a 4 cm grid of height, plate and water, so a walking animal can follow
 * the slope, stay on its own plate and keep out of (or, for the hippo, in) the water with plain array
 * lookups. Props become circles to walk round (obstacles).
 */
export class Terrain {
  readonly obstacles: Obstacle[] = []
  private x0 = 0
  private z0 = 0
  private W = 0
  private H = 0
  private height_ = new Float32Array(0)
  private tile_ = new Uint8Array(0)
  private water_ = new Uint8Array(0)
  private waterY_ = new Float32Array(0)
  private tiles: string[] = ['']

  constructor(root: THREE.Object3D) {
    root.updateMatrixWorld(true)
    const grounds: [THREE.Mesh, number][] = [], waters: THREE.Mesh[] = []
    const box = new THREE.Box3()
    root.traverse(o => {
      if (!(o as THREE.Mesh).isMesh) return
      let p: THREE.Object3D | null = o
      while (p && !/^(ground|water)_/i.test(p.name)) p = p.parent
      if (!p) return
      if (/^water_/i.test(p.name)) { waters.push(o as THREE.Mesh); return }
      const tile = p.name.slice(7).toLowerCase()
      if (!this.tiles.includes(tile)) this.tiles.push(tile)
      grounds.push([o as THREE.Mesh, this.tiles.indexOf(tile)])
      box.expandByObject(o)
    })
    if (box.isEmpty()) return
    this.x0 = box.min.x - STEP; this.z0 = box.min.z - STEP
    this.W = Math.ceil((box.max.x - box.min.x) / STEP) + 3
    this.H = Math.ceil((box.max.z - box.min.z) / STEP) + 3
    this.height_ = new Float32Array(this.W * this.H).fill(NaN)
    this.tile_ = new Uint8Array(this.W * this.H)
    this.water_ = new Uint8Array(this.W * this.H)
    this.waterY_ = new Float32Array(this.W * this.H).fill(NaN)
    for (const [m, t] of grounds) this.raster(m, (k, y) => { if (!(y <= this.height_[k])) { this.height_[k] = y; this.tile_[k] = t } })
    for (const m of waters) this.raster(m, (k, y) => { this.water_[k] = 1; if (!(y <= this.waterY_[k])) this.waterY_[k] = y })
  }

  /** Calls `put(cell, height)` for every grid cell centre covered by the mesh's triangles (seen from above). */
  private raster(mesh: THREE.Mesh, put: (k: number, y: number) => void) {
    const g = mesh.geometry, pos = g.getAttribute('position'), idx = g.getIndex()
    if (!pos) return
    const n = idx ? idx.count : pos.count
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    for (let t = 0; t + 2 < n; t += 3) {
      a.fromBufferAttribute(pos, idx ? idx.getX(t) : t).applyMatrix4(mesh.matrixWorld)
      b.fromBufferAttribute(pos, idx ? idx.getX(t + 1) : t + 1).applyMatrix4(mesh.matrixWorld)
      c.fromBufferAttribute(pos, idx ? idx.getX(t + 2) : t + 2).applyMatrix4(mesh.matrixWorld)
      const d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z)
      if (Math.abs(d) < 1e-12) continue // a wall face seen edge-on
      const i0 = Math.max(0, Math.ceil((Math.min(a.x, b.x, c.x) - this.x0) / STEP - 0.5))
      const i1 = Math.min(this.W - 1, Math.floor((Math.max(a.x, b.x, c.x) - this.x0) / STEP - 0.5))
      const j0 = Math.max(0, Math.ceil((Math.min(a.z, b.z, c.z) - this.z0) / STEP - 0.5))
      const j1 = Math.min(this.H - 1, Math.floor((Math.max(a.z, b.z, c.z) - this.z0) / STEP - 0.5))
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = this.x0 + (i + 0.5) * STEP, pz = this.z0 + (j + 0.5) * STEP
        const w1 = ((b.z - c.z) * (px - c.x) + (c.x - b.x) * (pz - c.z)) / d
        const w2 = ((c.z - a.z) * (px - c.x) + (a.x - c.x) * (pz - c.z)) / d
        const w3 = 1 - w1 - w2
        if (w1 < -1e-6 || w2 < -1e-6 || w3 < -1e-6) continue
        put(j * this.W + i, w1 * a.y + w2 * b.y + w3 * c.y)
      }
    }
  }

  private cell(x: number, z: number) {
    const i = Math.round((x - this.x0) / STEP - 0.5), j = Math.round((z - this.z0) / STEP - 0.5)
    return i < 0 || j < 0 || i >= this.W || j >= this.H ? -1 : j * this.W + i
  }

  /** Plate under (x, z), or null off the board. */
  tileAt(x: number, z: number): string | null {
    const k = this.cell(x, z)
    return k < 0 || Number.isNaN(this.height_[k]) ? null : this.tiles[this.tile_[k]] || null
  }

  waterAt(x: number, z: number) { const k = this.cell(x, z); return k >= 0 && this.water_[k] === 1 }

  /**
   * Points along the water's edge: water cells with dry ground within 3 cells (12 cm), every `stride`-th cell
   * each way, as [x, water surface y, z] (fireflies dance along the banks at night).
   */
  bankPoints(stride = 3) {
    const out: [number, number, number][] = []
    const W = this.W, H = this.H
    for (let j = 3; j < H - 3; j += stride) for (let i = 3; i < W - 3; i += stride) {
      const k = j * W + i
      if (this.water_[k] !== 1 || Number.isNaN(this.waterY_[k])) continue
      let shore = false
      for (let dj = -3; dj <= 3 && !shore; dj += 3) for (let di = -3; di <= 3; di += 3) {
        const n = k + dj * W + di
        if (this.water_[n] !== 1 && !Number.isNaN(this.height_[n])) { shore = true; break }
      }
      if (shore) out.push([this.x0 + (i + 0.5) * STEP, this.waterY_[k], this.z0 + (j + 0.5) * STEP])
    }
    return out
  }

  /** Water surface height at (x, z), or null where there is no water (the crocodile swims at it). */
  waterLevel(x: number, z: number): number | null {
    const k = this.cell(x, z)
    if (k < 0 || this.water_[k] !== 1 || Number.isNaN(this.waterY_[k])) return null
    return this.waterY_[k]
  }

  /** Ground height at (x, z), bilinear between cell centres; null off the plates. */
  height(x: number, z: number): number | null {
    const fx = (x - this.x0) / STEP - 0.5, fz = (z - this.z0) / STEP - 0.5
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j
    if (i < 0 || j < 0 || i + 1 >= this.W || j + 1 >= this.H) return null
    const H = this.height_, k = j * this.W + i
    const a = H[k], b = H[k + 1], c = H[k + this.W], d = H[k + this.W + 1]
    if (Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(c) || Number.isNaN(d)) {
      const any = [a, b, c, d].filter(h => !Number.isNaN(h))
      return any.length ? Math.max(...any) : null
    }
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v
  }

  /**
   * Props under `objects` (tile pieces as loaded; call before batch.ts merges them) become obstacles:
   * trees by their trunk, everything else by most of its footprint. Floating things (the balloon) are skipped.
   */
  addObstacles(objects: THREE.Object3D[]) {
    const box = new THREE.Box3(), size = new THREE.Vector3(), c = new THREE.Vector3()
    for (const o of objects) {
      if (NOT_OBSTACLE.test(o.name)) continue
      box.setFromObject(o)
      if (box.isEmpty()) continue
      box.getSize(size); box.getCenter(c)
      const ground = this.height(c.x, c.z)
      if (ground === null || box.min.y > ground + 0.5 || size.y < 0.04) continue
      const r = TREE.test(o.name) ? THREE.MathUtils.clamp(size.y * 0.06, 0.08, 0.2) : THREE.MathUtils.clamp(0.45 * Math.max(size.x, size.z), 0.05, 1.4)
      this.obstacles.push({ x: c.x, z: c.z, r })
    }
  }

  /** True when a circle of radius r at (x, z) touches no obstacle. */
  free(x: number, z: number, r: number) {
    for (const o of this.obstacles) if ((x - o.x) ** 2 + (z - o.z) ** 2 < (o.r + r) ** 2) return false
    return true
  }

  private road_ = new Float32Array(0)

  /**
   * The ground the jeep's body sweeps along the road: its box (half sizes hx, hz) is put at every point of the
   * road, turned along it, and each cell keeps its distance to the nearest box (up to ROAD_REACH). Animals keep
   * out of it, so they never stand where the jeep drives or parks.
   */
  addRoad(pts: THREE.Vector3[], hx: number, hz: number, stops: THREE.Vector3[] = []) {
    const W = this.W, H = this.H, R = ROAD_REACH
    this.road_ = new Float32Array(W * H).fill(R)
    if (!W || pts.length < 2) return
    const ext = Math.hypot(hx, hz) + R
    // At a stop the jeep may turn round to drive back: the whole circle its corners sweep.
    for (const p of stops) {
      const i0 = Math.max(0, Math.floor((p.x - ext - this.x0) / STEP)), i1 = Math.min(W - 1, Math.ceil((p.x + ext - this.x0) / STEP))
      const j0 = Math.max(0, Math.floor((p.z - ext - this.z0) / STEP)), j1 = Math.min(H - 1, Math.ceil((p.z + ext - this.z0) / STEP))
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(this.x0 + (i + 0.5) * STEP - p.x, this.z0 + (j + 0.5) * STEP - p.z) - Math.hypot(hx, hz)
        const k = j * W + i
        if (d < this.road_[k]) this.road_[k] = d
      }
    }
    for (let n = 0; n < pts.length; n += 2) {
      const p = pts[n], a = pts[Math.max(0, n - 2)], b = pts[Math.min(pts.length - 1, n + 2)]
      const yaw = Math.atan2(b.x - a.x, b.z - a.z), c = Math.cos(yaw), s = Math.sin(yaw)
      const i0 = Math.max(0, Math.floor((p.x - ext - this.x0) / STEP)), i1 = Math.min(W - 1, Math.ceil((p.x + ext - this.x0) / STEP))
      const j0 = Math.max(0, Math.floor((p.z - ext - this.z0) / STEP)), j1 = Math.min(H - 1, Math.ceil((p.z + ext - this.z0) / STEP))
      for (let j = j0; j <= j1; j++) {
        const dz = this.z0 + (j + 0.5) * STEP - p.z
        for (let i = i0; i <= i1; i++) {
          const dx = this.x0 + (i + 0.5) * STEP - p.x
          const qx = Math.abs(dx * c - dz * s) - hx, qz = Math.abs(dx * s + dz * c) - hz
          const ox = qx > 0 ? qx : 0, oz = qz > 0 ? qz : 0
          const d = Math.sqrt(ox * ox + oz * oz) + Math.min(Math.max(qx, qz), 0)
          const k = j * W + i
          if (d < this.road_[k]) this.road_[k] = d
        }
      }
    }
  }

  /** Distance from (x, z) to the ground the jeep drives over (negative on it), at most ROAD_REACH. */
  roadGap(x: number, z: number) {
    if (!this.road_.length) return ROAD_REACH
    const fx = (x - this.x0) / STEP - 0.5, fz = (z - this.z0) / STEP - 0.5
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j
    if (i < 0 || j < 0 || i + 1 >= this.W || j + 1 >= this.H) return ROAD_REACH
    const D = this.road_, k = j * this.W + i
    return (D[k] * (1 - u) + D[k + 1] * u) * (1 - v) + (D[k + this.W] * (1 - u) + D[k + this.W + 1] * u) * v
  }
}

/** How far from the jeep's path the road map measures (board units); beyond it everything is clear. */
const ROAD_REACH = 1.2

/** The pieces that hang on the tile roots (props, trees, rocks, tents ...), for Terrain.addObstacles. */
export function tilePieces(root: THREE.Object3D) {
  const out: THREE.Object3D[] = []
  root.traverse(o => { if (/^tile_/i.test(o.name)) out.push(...o.children) })
  return out
}
