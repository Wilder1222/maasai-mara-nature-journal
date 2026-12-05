import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import { useGame } from '../store/game'
import { asset } from '../asset'

/**
 * KTX2 (Basis Universal) textures, transcoded in a worker to the GPU's own block format (BC7 on desktop, ASTC or
 * ETC2 on phones). The web models are WebP (12-05: KTX2 was measured and not taken, see the summary doc 5.10);
 * the HD build's models (vite.hd.config.ts) are KTX2. The transcoder (basis/, tools/vite-basis.mjs) is only
 * fetched with the first KTX2 file. detectSupport() runs in App.tsx once the renderer is up.
 */
export const ktx2Loader = new KTX2Loader().setTranscoderPath(asset('basis/')).setWorkerLimit(2)

// Loaders accept the compressed glTF the asset pipeline produces (Meshopt geometry, WebP and KTX2 textures).
// No Draco: its decoder would have to ship as separate files, and no asset uses it.
export const gltfLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(ktx2Loader)

/**
 * Resolves once the first screen is up (the loading veil has lifted) and the browser has an idle moment.
 * Background loads wait for it, so they do not share the network with the first screen (plan 3.1).
 */
export function afterFirstScreen(): Promise<void> {
  return new Promise(resolve => {
    const idle = () => { if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 1500 }); else setTimeout(resolve, 200) }
    if (useGame.getState().status === 'ready') { idle(); return }
    const off = useGame.subscribe(s => { if (s.status === 'ready') { off(); idle() } })
  })
}

// Mutable per-frame state shared by the jeep, the trail and the camera rig.
// It lives outside React so the 60 fps loop never triggers re-renders.
export const jeepState = {
  s: 0,
  from: 0,
  to: 0,
  moving: false,
  position: new THREE.Vector3(),
  forward: new THREE.Vector3(0, 0, 1),
  trailFade: 0,
}

export type EffectKind =
  | 'ring' | 'pulse' | 'radar' | 'burst' | 'rain' | 'smoke' | 'sparkle' | 'eyes' | 'ripple'

export interface EffectSpec {
  kind: EffectKind
  position: THREE.Vector3
  color?: string
  count?: number
  size?: number
  radius?: number
  duration?: number
  spread?: number
  speed?: number
  gravity?: number
  height?: number
  /** A trail: the bits leave one by one over `emit` seconds from where `follow` is then (world position). */
  follow?: THREE.Object3D
  emit?: number
}

export interface ActiveEffect extends EffectSpec { id: number; born: number }

type Listener = (fx: ActiveEffect) => void
const listeners = new Set<Listener>()
let fxId = 0

/** Fire-and-forget visual effect. The Effects layer owns its lifetime. */
export function spawnEffect(spec: EffectSpec) {
  const fx: ActiveEffect = { ...spec, position: spec.position.clone(), id: ++fxId, born: performance.now() / 1000 }
  listeners.forEach(l => l(fx))
}
export function onEffect(l: Listener) { listeners.add(l); return () => { listeners.delete(l) } }

/** Tap handlers registered by each animal so the scene-level click router can reach them. */
export const animalTaps = new Map<string, () => void>()

/** Each animal's reaction state and current clip, for the ?debug helpers and the acceptance script. */
export const animalProbes = new Map<string, () => { phase: string; mood: string; clip: string | null; clips: string[]; model: boolean }>()

/** Where each species' lead animal is now (it roams its plate), for the camera and the debug helpers. */
export const animalWhere = new Map<string, THREE.Vector3>()

/** State of the P2 creatures (Extras.tsx), for the ?debug helpers; null until they are set up. */
export const extrasProbe: { get: () => unknown } = { get: () => null }

/** State of the migration herd (Herd.tsx), for the ?debug helpers (dump: route and every boid); null until it is set up. */
export const herdProbe: { get: () => unknown; dump: () => unknown } = { get: () => null, dump: () => null }

/**
 * The migration herd for the rest of the scene: where it is swimming across the river now (null when nobody is in
 * the water; the crocodile heads there), its centre (the photo mode frames it) and how scared it is (0..1).
 */
export const herdState: { crossing: THREE.Vector3 | null; centre: THREE.Vector3 | null; fear: number } = { crossing: null, centre: null, fear: 0 }

/** Height of each species' lead animal in board units (Animals.tsx), for the photo mode's framing. */
export const animalHeight = new Map<string, number>()

const shared = new Map<string, Promise<GLTF>>()
/**
 * One download and parse for a model file that two parts of the scene use (the gazelle: the P2 herd of five and the
 * migration herd's far mesh). `prepare` (colour fixes on the shared materials) runs once, before anyone gets it.
 */
export function loadShared(url: string, prepare?: (g: GLTF) => void): Promise<GLTF> {
  let p = shared.get(url)
  if (!p) {
    p = gltfLoader.loadAsync(url).then(g => { prepare?.(g); return g })
    p.catch(() => shared.delete(url))
    shared.set(url, p)
  }
  return p
}
export function forgetShared(url: string) { shared.delete(url) }

export type PickTag =
  | { kind: 'animal'; id: string }
  | { kind: 'hazard'; name: string }
  | { kind: 'road'; tile: string | null }
  | { kind: 'ground'; tile: string | null }

export const PRIORITY: Record<PickTag['kind'], number> = { animal: 0, hazard: 1, road: 2, ground: 3 }

export function tagOf(o: THREE.Object3D | null): PickTag | null {
  for (let it = o; it; it = it.parent) if (it.userData.pick) return it.userData.pick as PickTag
  return null
}

export function visibleInScene(o: THREE.Object3D) {
  if (o.userData.pickAlways) return true
  for (let it: THREE.Object3D | null = o; it; it = it.parent) if (!it.visible) return false
  return true
}

export function disposeObject(root: THREE.Object3D) {
  const mats = new Set<THREE.Material>()
  root.traverse(o => {
    const m = o as THREE.Mesh
    if (m.geometry) m.geometry.dispose()
    const list = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []
    list.forEach(x => mats.add(x))
  })
  mats.forEach(m => {
    for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose()
    m.dispose()
  })
}
