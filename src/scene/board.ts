import * as THREE from 'three'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { gltfLoader } from './runtime'
import { asset } from '../asset'
import { registerNightLights } from './look'

/**
 * public/models/manifest.json, version 2 (written by models/scripts/v2_export.py).
 * Stage 1 (first screen): plates, board (road and water, camp, flora), road path. The jeep comes from `jeep`.
 * Stage 2 (in the background once the board is up): props, then the animals, the scatter.
 */
export interface Manifest {
  version?: number
  /** grass: the plate's shell-grass mask (models/scripts/v2_grass.py), if it has a meadow. */
  plates?: { tile: string; url: string; grass?: string }[]
  board?: string[]
  jeep?: string
  road_path?: string
  props?: string[]
  repair?: { stump?: string }
  animals?: string[]
  /** P2 creatures (Extras.tsx), loaded after the animals: id -> url (crocodile, gazelle, vulture, explorer_f/m). */
  extras?: Record<string, string>
  scatter?: string
}

interface RoadPath { points: [number, number, number][] }

const url = (u: string) => asset(u)

export async function loadManifest(): Promise<Manifest> {
  try {
    const r = await fetch(url('models/manifest.json'))
    return r.ok ? await r.json() as Manifest : {}
  } catch { return {} }
}

/** Loads several glbs at once and reports the bytes loaded over the bytes known so far (0..1). */
function loadAll(urls: string[], onProgress?: (k: number) => void): Promise<GLTF[]> {
  const loaded = new Array(urls.length).fill(0), total = new Array(urls.length).fill(0)
  const report = () => {
    const t = total.reduce((a, b) => a + b, 0)
    if (t && onProgress) onProgress(loaded.reduce((a, b) => a + b, 0) / t)
  }
  return Promise.all(urls.map((u, i) => gltfLoader.loadAsync(url(u), e => {
    loaded[i] = e.loaded
    if (e.total) total[i] = e.total
    report()
  })))
}

/** Tile id a board piece belongs to, from its name: road_zebra, water_hippo, tree_elephant_2, mound_cheetah_1. */
const TILE_TOKEN = /^(?:ground|wall|road|water|tree|baobab|grass|rock|mound|trap|fire|tent)_([a-z]+)/i

/**
 * Moves the top-level nodes of each glb into `root`, each piece under its tile_<id> root (world transform kept),
 * so parse.ts sees one diorama with the same names as the single-file export. Returns the pieces added.
 */
export function attachPieces(root: THREE.Object3D, gltfs: GLTF[]) {
  const tiles = new Map<string, THREE.Object3D>()
  root.traverse(o => { const m = /^tile_([a-z]+)$/i.exec(o.name); if (m) tiles.set(m[1].toLowerCase(), o) })
  const added: THREE.Object3D[] = []
  for (const g of gltfs) {
    for (const o of [...g.scene.children]) {
      const tile = /^tile_/i.test(o.name) ? null : TILE_TOKEN.exec(o.name)?.[1]?.toLowerCase()
      const parent = (tile && tiles.get(tile)) || root
      parent.attach(o)
      const m = /^tile_([a-z]+)$/i.exec(o.name)
      if (m) tiles.set(m[1].toLowerCase(), o)
      added.push(o)
    }
  }
  root.updateMatrixWorld(true)
  return added
}

const SLOTS = ['map', 'normalMap', 'emissiveMap'] as const

/**
 * One GPU copy of a texture that several plate files carry (the wall strata: the same `wall_strata` image in 8
 * plates, 2.8 MB each on the GPU as WebP): the copies are swapped for the first one before anything is drawn, so
 * they are never uploaded. Textures match by name and size.
 */
function shareTextures(gltfs: GLTF[]) {
  const first = new Map<string, THREE.Texture>()
  for (const g of gltfs) g.scene.traverse(o => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    for (const m of (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.MeshStandardMaterial[]) {
      for (const k of SLOTS) {
        const t = m[k]
        if (!t?.name) continue
        const img = t.image as { width?: number; height?: number } | undefined
        const key = `${k}|${t.name}|${img?.width}x${img?.height}`
        const f = first.get(key)
        if (!f) { first.set(key, t); continue }
        if (f === t) continue
        m[k] = f
        t.dispose()
        ;(t.image as ImageBitmap | undefined)?.close?.()
      }
    }
  })
}

/** Stage 1: plates first (they hold the tile roots), then everything that hangs on them. */
export async function loadBoard(m: Manifest, onProgress?: (k: number) => void) {
  const plates = (m.plates ?? []).map(p => p.url)
  const board = m.board ?? []
  const [gltfs, path] = await Promise.all([
    loadAll([...plates, ...board], onProgress),
    m.road_path ? fetch(url(m.road_path)).then(r => r.json() as Promise<RoadPath>).catch(() => null) : Promise.resolve(null),
  ])
  const root = new THREE.Group()
  root.name = 'board'
  shareTextures(gltfs.slice(0, plates.length))
  attachPieces(root, gltfs.slice(0, plates.length))
  attachPieces(root, gltfs.slice(plates.length))
  registerNightLights(root)
  const routePoints = path?.points?.map(p => new THREE.Vector3(p[0], p[1], p[2])) ?? null
  return { root, routePoints }
}

/**
 * Board pieces that never move get matrixAutoUpdate = false: the per-frame matrix update then only walks past
 * them (it was 7% of the frame's script time). `keep` (the hazards, which fall, regrow and sink) and everything
 * under them stay live. Safe to call again after more pieces are attached.
 */
export function freezeStatic(root: THREE.Object3D, keep: THREE.Object3D[]) {
  const live = new Set<THREE.Object3D>()
  keep.forEach(k => k.traverse(o => { live.add(o) }))
  root.updateMatrixWorld(true)
  root.traverse(o => {
    if (live.has(o) || !o.matrixAutoUpdate) return
    o.updateMatrix()
    o.matrixAutoUpdate = false
  })
}

/** Float, non-interleaved, indexed copy of a geometry (the export's meshes are quantised and often interleaved). */
function toFloat(src: THREE.BufferGeometry) {
  const g = new THREE.BufferGeometry()
  for (const [name, attr] of Object.entries(src.attributes)) {
    const a = attr as THREE.BufferAttribute
    const k = a.itemSize, n = a.count, out = new Float32Array(n * k)
    const get = [a.getX, a.getY, a.getZ, a.getW]
    for (let i = 0; i < n; i++) for (let c = 0; c < k; c++) out[i * k + c] = get[c].call(a, i)
    g.setAttribute(name, new THREE.BufferAttribute(out, k))
  }
  const n = src.index ? src.index.count : src.getAttribute('position').count
  const ids = new Uint32Array(n)
  for (let i = 0; i < n; i++) ids[i] = src.index ? src.index.getX(i) : i
  g.setIndex(new THREE.BufferAttribute(ids, 1))
  return g
}

/**
 * Pieces every plate carries once that look the same on all of them (the road strips and the strata walls): one mesh
 * per kind for the whole board instead of one per plate, 17 draw calls fewer each frame (the WebGL2 fallback pays
 * a CPU cost per draw). Called after the shader components are on, so the merged mesh keeps the first part's
 * material (they are all the same: one texture, same settings). They never move; a tap on the road finds its plate
 * from the hit point (World.tsx). Returns how many meshes went into how many.
 */
export function mergeAcrossPlates(root: THREE.Object3D, kinds: { name: string; test: RegExp; transparent?: boolean }[]) {
  root.updateMatrixWorld(true)
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert(), rel = new THREE.Matrix4()
  const report = { meshes: 0, into: 0 }
  for (const kind of kinds) {
    const groups = new Map<string, THREE.Mesh[]>()
    root.traverse(o => {
      const m = o as THREE.Mesh
      // Transparent parts only where the kind allows it (the road's soft edges: the strips never overlap, so drawing
      // them in one go needs no back-to-front order between them).
      if (!m.isMesh || Array.isArray(m.material) || !kind.test.test(m.name) || ((m.material as THREE.Material).transparent && !kind.transparent)) return
      const mat = m.material as THREE.MeshStandardMaterial
      const key = `${mat.map?.uuid ?? mat.name}|${Object.keys(m.geometry.attributes).sort().join(',')}`
      groups.set(key, [...(groups.get(key) ?? []), m])
    })
    for (const parts of groups.values()) {
      if (parts.length < 2) continue
      const merged = mergeGeometries(parts.map(m => toFloat(m.geometry).applyMatrix4(rel.multiplyMatrices(toRoot, m.matrixWorld))), false)
      if (!merged) continue
      merged.computeBoundingBox(); merged.computeBoundingSphere()
      const mesh = new THREE.Mesh(merged, parts[0].material)
      mesh.name = `${kind.name}_board`
      mesh.castShadow = parts.some(m => m.castShadow)
      mesh.receiveShadow = parts.some(m => m.receiveShadow)
      const pick = parts[0].userData.pick as { kind: string } | undefined
      if (pick) mesh.userData.pick = { ...pick, tile: null }
      root.add(mesh)
      parts.forEach(m => { m.removeFromParent(); m.geometry.dispose() })
      report.meshes += parts.length
      report.into++
    }
  }
  return report
}

/** Stage 2: more pieces into an existing board. */
export async function loadMore(root: THREE.Object3D, urls: string[]) {
  if (!urls.length) return []
  const gltfs = await loadAll(urls)
  const added = attachPieces(root, gltfs)
  added.forEach(registerNightLights)
  return added
}

/** One shared copy of a repair model (the stump that stays after a tree is felled). */
const cache = new Map<string, Promise<THREE.Object3D | null>>()
export function repairModel(u: string | undefined) {
  if (!u) return Promise.resolve(null)
  let p = cache.get(u)
  if (!p) {
    p = gltfLoader.loadAsync(url(u)).then(g => g.scene).catch(() => null)
    cache.set(u, p)
  }
  return p
}
