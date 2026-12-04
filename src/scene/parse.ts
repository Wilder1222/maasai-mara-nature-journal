import * as THREE from 'three'
import { ROUTE_ORDER, isTileId, type TileId } from '../data/tiles'
import type { HazardKind } from '../store/game'

/**
 * Asset contract for the board assembled from the split files in /models (manifest v2: plates, road and water,
 * props; Blender object names, glTF drops '.'):
 *   tile_<id>         tile root (Empty or ground mesh), everything of a tile is parented under it
 *   ground_<id>       terrain surface         road_<id> / road     sandy road surface
 *   route_line        road centre line as loose edges, one open chain
 *   stop_<id>         jeep stop (Empty)       poi_<id>             main animal spot (Empty, -Y forward)
 *   herd_<id>_<n>     extra herd animals      perch_<id>           special spot (leopard tree, mound top)
 *   tree_* water_* grass_* fire_* trap_*      interactive props (trap_* start hidden)
 *   jeep              optional jeep (else /models/jeep.glb)
 */

export interface Spot { position: THREE.Vector3; yaw: number; scale: number }
export interface HazardNode {
  name: string
  kind: HazardKind
  tile: TileId | null
  object: THREE.Object3D
  center: THREE.Vector3
  top: THREE.Vector3
  radius: number
}

export interface Diorama {
  root: THREE.Object3D
  tiles: Map<TileId, THREE.Object3D>
  centers: Map<TileId, THREE.Vector3>
  pois: Map<TileId, Spot>
  herds: Map<TileId, Spot[]>
  perches: Map<TileId, Spot>
  stops: Map<TileId, THREE.Vector3>
  hazards: HazardNode[]
  routePoints: THREE.Vector3[]
  bounds: THREE.Box3
  jeep: THREE.Object3D | null
  campfire: THREE.Vector3 | null
}

/** Pieces that receive shadows but cast none (see where it is used). */
const NO_CAST = /^(road|path|water|wall|board_base)(_|$)/i

const hazardKind = (name: string): HazardKind | null => {
  if (/^tree_/i.test(name)) return 'tree'
  if (/^water_/i.test(name)) return 'water'
  if (/^(grass_|fire_)/i.test(name)) return 'fire'
  if (/^trap_/i.test(name)) return 'trap'
  return null
}

function tileOf(o: THREE.Object3D): TileId | null {
  for (let it: THREE.Object3D | null = o; it; it = it.parent) {
    const m = /^(?:tile|ground|road)_([a-z]+)/i.exec(it.name)
    if (m && isTileId(m[1].toLowerCase())) return m[1].toLowerCase() as TileId
  }
  return null
}

function spotOf(o: THREE.Object3D): Spot {
  const position = o.getWorldPosition(new THREE.Vector3())
  const q = o.getWorldQuaternion(new THREE.Quaternion())
  // Blender empties face -Y; after the glTF Y-up conversion that is +Z in three.js.
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(q)
  const s = o.getWorldScale(new THREE.Vector3())
  return { position, yaw: Math.atan2(f.x, f.z), scale: (s.x + s.y + s.z) / 3 }
}

/** Order the vertices of a line object (LINES or LINE_STRIP, any vertex order) into one chain. */
function chainOf(line: THREE.Line): THREE.Vector3[] {
  line.updateWorldMatrix(true, false)
  const pos = line.geometry.getAttribute('position')
  const index = line.geometry.index
  const n = index ? index.count : pos.count
  const at = (i: number) => (index ? index.getX(i) : i)
  const key = (i: number) => `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`
  const ids = new Map<string, number>()
  const verts: THREE.Vector3[] = []
  const vid = (i: number) => {
    const k = key(i)
    let id = ids.get(k)
    if (id === undefined) { id = verts.length; ids.set(k, id); verts.push(new THREE.Vector3().fromBufferAttribute(pos, i)) }
    return id
  }
  const adj = new Map<number, number[]>()
  const link = (a: number, b: number) => {
    if (a === b) return
    adj.set(a, [...(adj.get(a) ?? []), b]); adj.set(b, [...(adj.get(b) ?? []), a])
  }
  const segments = (line as THREE.LineSegments).isLineSegments
  for (let i = 0; i + 1 < n; i += segments ? 2 : 1) link(vid(at(i)), vid(at(i + 1)))
  if (!verts.length) return []
  let start = 0
  for (const [v, list] of adj) if (list.length === 1) { start = v; break }
  const chain: number[] = [start]
  const seen = new Set([start])
  for (let cur = start; ;) {
    const nxt = (adj.get(cur) ?? []).find(v => !seen.has(v))
    if (nxt === undefined) break
    chain.push(nxt); seen.add(nxt); cur = nxt
  }
  return chain.map(i => verts[i].clone().applyMatrix4(line.matrixWorld))
}

export function parseDiorama(root: THREE.Object3D): Diorama {
  root.updateMatrixWorld(true)
  const d: Diorama = {
    root, tiles: new Map(), centers: new Map(), pois: new Map(), herds: new Map(), perches: new Map(),
    stops: new Map(), hazards: [], routePoints: [], bounds: new THREE.Box3(), jeep: null, campfire: null,
  }
  const lines: THREE.Line[] = []
  const hidden: THREE.Object3D[] = []
  root.traverse(o => {
    const name = o.name
    const m = /^(tile|poi|stop|perch)_([a-z]+)$/i.exec(name)
    if (m && isTileId(m[2].toLowerCase())) {
      const id = m[2].toLowerCase() as TileId
      const kind = m[1].toLowerCase()
      if (kind === 'tile') d.tiles.set(id, o)
      else if (kind === 'poi') d.pois.set(id, spotOf(o))
      else if (kind === 'stop') d.stops.set(id, o.getWorldPosition(new THREE.Vector3()))
      else d.perches.set(id, spotOf(o))
    }
    const herd = /^herd_([a-z]+)_?\d*$/i.exec(name)
    if (herd && isTileId(herd[1].toLowerCase())) {
      const id = herd[1].toLowerCase() as TileId
      d.herds.set(id, [...(d.herds.get(id) ?? []), spotOf(o)])
    }
    if (/^route_line/i.test(name) && (o as THREE.Line).isLine) lines.push(o as THREE.Line)
    if (/^route_line/i.test(name)) hidden.push(o)
    if (/^jeep$/i.test(name)) d.jeep = o
    const tile = tileOf(o)
    if (/^ground_/i.test(name)) o.userData.pick = { kind: 'ground', tile }
    if (/^(road|path)(_|$)/i.test(name)) o.userData.pick = { kind: 'road', tile }
    const kind = hazardKind(name)
    // Only the outermost named prop counts (children such as tree_x_canopy belong to it).
    if (kind && !(o.parent && hazardKind(o.parent.name))) {
      const box = new THREE.Box3().setFromObject(o)
      const center = box.getCenter(new THREE.Vector3())
      const size = box.getSize(new THREE.Vector3())
      d.hazards.push({ name, kind, tile, object: o, center, top: new THREE.Vector3(center.x, box.max.y, center.z), radius: Math.max(size.x, size.z) / 2 })
      o.userData.pick = { kind: 'hazard', name }
      if (kind === 'trap') o.visible = false
      if (/^fire_camp/i.test(name)) d.campfire = new THREE.Vector3(center.x, box.min.y, center.z)
    }
    const mesh = o as THREE.Mesh
    // Flat or hidden pieces cast no visible shadow (road ribbons, water sheets, the outer strata walls, the base
    // slab) and only cost a draw in the shadow pass. Water must not: it would shade its own bed.
    if (mesh.isMesh) { mesh.castShadow = !NO_CAST.test(name) && !NO_CAST.test(o.parent?.name ?? ''); mesh.receiveShadow = true }
  })
  hidden.forEach(o => { o.visible = false })
  for (const [id, tile] of d.tiles) {
    const box = new THREE.Box3().setFromObject(tile)
    d.centers.set(id, box.getCenter(new THREE.Vector3()))
  }
  d.bounds.setFromObject(root)
  if (lines.length) d.routePoints = chainOf(lines[0])
  if (d.routePoints.length < 2) {
    // Fallback: thread the stops in road order so travel still works before route_line exists.
    d.routePoints = ROUTE_ORDER.map(id => d.stops.get(id) ?? d.pois.get(id)?.position ?? d.centers.get(id)).filter((v): v is THREE.Vector3 => !!v)
  }
  return d
}

export class Route {
  readonly pts: THREE.Vector3[]
  readonly cum: number[]
  readonly length: number
  readonly stops = new Map<TileId, number>()

  constructor(points: THREE.Vector3[], d: Diorama) {
    const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal', 0.5)
    const total = curve.getLength()
    this.pts = curve.getSpacedPoints(Math.max(64, Math.ceil(total / 0.04)))
    this.cum = [0]
    for (let i = 1; i < this.pts.length; i++) this.cum.push(this.cum[i - 1] + this.pts[i].distanceTo(this.pts[i - 1]))
    this.length = this.cum[this.cum.length - 1]
    // Start the road at the camp.
    const camp = d.stops.get('camp') ?? d.pois.get('camp')?.position
    if (camp && camp.distanceToSquared(this.pts[0]) > camp.distanceToSquared(this.pts[this.pts.length - 1])) {
      this.pts.reverse()
      const L = this.length
      this.cum = this.cum.reverse().map(c => L - c)
    }
    for (const id of ROUTE_ORDER) {
      const p = d.stops.get(id) ?? d.pois.get(id)?.position ?? d.centers.get(id)
      if (p) this.stops.set(id, this.nearest(p).s)
    }
  }

  private seg(s: number) {
    const c = this.cum
    const d = THREE.MathUtils.clamp(s, 0, this.length)
    let lo = 0, hi = c.length - 1
    while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (c[mid] <= d) lo = mid; else hi = mid }
    return { lo, hi, t: (d - c[lo]) / (c[hi] - c[lo] || 1) }
  }

  at(s: number, out = new THREE.Vector3()) {
    const { lo, hi, t } = this.seg(s)
    return out.lerpVectors(this.pts[lo], this.pts[hi], t)
  }

  tangent(s: number, out = new THREE.Vector3()) {
    const a = this.at(Math.max(0, s - 0.12)), b = this.at(Math.min(this.length, s + 0.12))
    return out.subVectors(b, a).normalize()
  }

  /** Nearest arc length to p, measured on the ground plane. */
  nearest(p: THREE.Vector3) {
    let best = Infinity, bi = 0
    for (let i = 0; i < this.pts.length; i++) {
      const q = this.pts[i]
      const dd = (q.x - p.x) ** 2 + (q.z - p.z) ** 2
      if (dd < best) { best = dd; bi = i }
    }
    return { s: this.cum[bi], distance: Math.sqrt(best), index: bi }
  }

  indexAt(s: number) { return this.seg(s).lo }
}
