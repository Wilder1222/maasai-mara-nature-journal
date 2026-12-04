import * as THREE from 'three'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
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
