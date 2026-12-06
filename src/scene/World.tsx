import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { parseDiorama, Route, type Diorama } from './parse'
import { batchStatics, type BatchReport } from './batch'
import { createWaveField, type WaveField } from './gpu/waves'
import { addLeafTop, charMaterial, groundMaterial, leafMaterial, swayMaterial, waterMaterial, WEATHER, wetMaterial, type SwayKind, type WetKind } from './gpu/materials'
import { SKY } from './Atmosphere'
import { ecoOn, ecoState } from './eco'
import { photoProbe } from './Photo'
import { postTarget, renderGate } from './PostFX'
import { afterFirstScreen, gltfLoader, animalProbes, animalTaps, animalWhere, bodies, extrasProbe, footGap, herdProbe, jeepGap, jeepState, loadMeter, PRIORITY, spawnEffect, tagOf, visibleInScene, yawOf, type PickTag } from './runtime'
import { Hazards } from './Hazards'
import { freezeStatic, loadBoard, loadManifest, loadMore, type Manifest } from './board'
import { Terrain, tilePieces } from './terrain'
import { LITE_SHELLS, loadGrass, setGrassShells } from './grass'
import { LITE_BELOW, useQuality, type Quality } from './quality'
import { useGame } from '../store/game'
import { asset } from '../asset'
import { sfx } from '../audio/sound'
import { isTileId, type TileId } from '../data/tiles'
import { expectMedia, loadMedia } from '../data/preload'

/** Automated runs (?debug) go in without the click that starts the sound; ?debug&enter asks for it as for anyone. */
const AUTO_ENTER = (() => { const q = new URLSearchParams(location.search); return q.has('debug') && !q.has('enter') })()

export interface WorldData {
  diorama: Diorama
  route: Route
  /** Grass, flowers, reeds and bushes (instanced), or null when scatter.glb is missing. */
  scatter: THREE.Group | null
  /** Shell-grass carpets on the meadow plates, a child of the board (stage 2; hidden until compiled). */
  grass: THREE.Group | null
  /** FFT ripples shared by every water sheet. */
  waves: WaveField
  batches: BatchReport
  manifest: Manifest
  /** 1: first screen is up; 2: background props and scatter are in too. */
  stage: 1 | 2
  /** Plates as a height field with obstacles, for the roaming animals. */
  terrain: Terrain
}

/** A/B switch for the optimisations: ?sc=off turns all off, ?sc=-leaf,-batch turns single ones off. */
function componentOn(name: 'water' | 'leaf' | 'ground' | 'sway' | 'batch' | 'grass' | 'wet') {
  const v = new URLSearchParams(location.search).get('sc')
  if (!v) return true
  if (v === 'off') return false
  return !v.split(',').includes(`-${name}`)
}

const isLeaf = (m: THREE.Material) => /^MATX_Leaves/.test(m.name)

/** Surfaces that take the rain (uWetness), by material name (models/scripts/v2_export.py). */
function wetKind(name: string): WetKind | null {
  if (/^MAT_plate_/i.test(name)) return 'ground'
  if (/^MAT_road/i.test(name)) return 'road'
  if (/^MAT_(kopje|termite)/i.test(name)) return 'rock'
  if (/^MAT_strata/i.test(name)) return 'wall'
  return null
}

/**
 * Loads the diorama and the scatter, merges the static decoration, puts the shader components on
 * and reports progress through the store. The World component compiles the render pipelines and
 * lifts the veil.
 */
export function useWorld() {
  const gl = useThree(s => s.gl) as unknown as WebGPURenderer
  const scene = useThree(s => s.scene)
  const [data, setData] = useState<WorldData | null>(null)
  const setStatus = useGame(s => s.setStatus)
  useEffect(() => {
    let alive = true
    setStatus('loading', '铺开沙盘…')
    // The veil's bar: every model the sandbox opens with (all but the migration herd's, which waits for its button),
    // the cards' pictures and clips, and the sound.
    const bar = () => {
      if (!alive || useGame.getState().status !== 'loading' || useGame.getState().awaitEnter) return
      const g = useGame.getState()
      const text = !g.boardUp ? '铺开沙盘…' : !loadMeter.complete('models') ? '请动物们入场…' : !loadMeter.complete('media') ? '准备图片和短片…'
        : !loadMeter.complete('sound') ? '准备声音…' : '准备着色器…'
      useGame.setState({ loadProgress: Math.min(0.97, loadMeter.fraction() * 0.95), statusText: text })
    }
    loadMeter.listeners.add(bar)
    ;(async () => {
      const manifest = await loadManifest()
      // Split files (manifest v2, models/scripts/v2_export.py), first screen first. The v1 single diorama.glb is gone.
      if ((manifest.version ?? 1) < 2 || !manifest.plates?.length) throw new Error('public/models/manifest.json: no v2 plates')
      loadMeter.expect(openingModels(manifest))
      expectMedia()
      loadMeter.expect(['sound'], 0.3, 'sound')
      // Once the board is up (they wait for it, as the other models do): pictures, clips and the sound.
      afterFirstScreen().then(() => { sfx.prepare(); loadMeter.set('sound', 1); return loadMedia() }).catch(() => {})
      const split = true
      const board = await loadBoard(manifest)
      if (!alive) return
      const diorama = parseDiorama(board.root)
      if (board.routePoints && board.routePoints.length > 1) diorama.routePoints = board.routePoints
      const route = new Route(diorama.routePoints, diorama)
      // Before the batching below merges the props, so each prop still has its own footprint.
      const terrain = new Terrain(diorama.root)
      terrain.addObstacles(tilePieces(diorama.root))
      // The jeep's path, for the animals to keep off (the size is the model's: jeep.glb, 0.56 x 1.11).
      const t0 = performance.now()
      terrain.addRoad(route.pts, jeepState.hx, jeepState.hz, [...route.stops.values()].map(s => route.at(s)))
      if (location.search.includes('debug')) console.info(`road map ${Math.round(performance.now() - t0)} ms`)
      const batches = componentOn('batch')
        ? batchStatics(diorama.root, (g, m) => { if (isLeaf(m)) addLeafTop(g) })
        : { meshes: 0, batches: 0, triangles: 0 }
      const waves = createWaveField(gl)
      applyShaderComponents(diorama.root, waves)
      useGame.getState().registerHazards(diorama.hazards.map(h => ({ name: h.name, kind: h.kind, tile: h.tile, damaged: false })))
      // Hazards fall, regrow and sink; the jeep is driven (Jeep.tsx detaches it). The rest of the board stays put.
      const moving = () => [...diorama.hazards.map(h => h.object), ...(diorama.jeep ? [diorama.jeep] : [])]
      freezeStatic(diorama.root, moving())
      setStatus('loading', '准备着色器…')
      const base: WorldData = { diorama, route, scatter: null, grass: null, waves, batches, manifest, stage: 1, terrain }
      setData(base)
      // Stage 2, in the background once the first screen is up: the other props (their hazards join the game),
      // then the grass.
      await afterFirstScreen()
      if (!alive) return
      const more = split ? await loadMore(diorama.root, manifest.props ?? []).catch(() => []) : []
      if (!alive) return
      if (more.length) {
        terrain.addObstacles(more)
        const fresh = parseDiorama(diorama.root)
        const known = new Set(diorama.hazards.map(h => h.name))
        diorama.hazards.push(...fresh.hazards.filter(h => !known.has(h.name)))
        applyShaderComponents(diorama.root, waves)
        useGame.getState().registerHazards(diorama.hazards.map(h => ({ name: h.name, kind: h.kind, tile: h.tile, damaged: false })))
      }
      const [scatter, grass] = await Promise.all([
        loadScatter(),
        componentOn('grass') ? loadGrass(diorama.root, manifest.plates ?? [], scene).catch(() => null) : Promise.resolve(null),
      ])
      if (!alive) return
      // In the board's own space (loadGrass builds it there), hidden until the stage 2 compile is done.
      if (grass) diorama.root.add(grass)
      freezeStatic(diorama.root, moving())
      if (scatter) freezeStatic(scatter, [])
      setData({ ...base, scatter, grass, stage: 2 })
    })().catch(err => {
      if (alive) setStatus('missing', String(err?.message ?? err))
    })
    return () => { alive = false; loadMeter.listeners.delete(bar) }
  }, [setStatus, gl, scene])
  // Stage 2 replaces `data` but keeps the same wave field: dispose it only when the field itself goes.
  const waves = data?.waves
  useEffect(() => () => waves?.dispose(), [waves])
  return data
}

/**
 * The models the sandbox opens with, for the loading bar: the board, the jeep, the props and the stump, the ten
 * animals, the P2 creatures and the grass tuft. Not the migration herd's far wildebeest (loaded by its button).
 */
function openingModels(m: Manifest) {
  const extras = Object.entries(m.extras ?? {}).filter(([id]) => id !== 'wildebeest_lod').map(([, u]) => u)
  return [...(m.plates ?? []).map(p => p.url), ...(m.board ?? []), ...(m.jeep ? [m.jeep] : []), ...(m.props ?? []),
    ...(m.repair?.stump ? [m.repair.stump] : []), ...(m.animals ?? []).map(id => `models/animals/${id}.glb`), ...extras, 'models/scatter.glb']
}

/**
 * Shader components (TSL node materials), shared per source material:
 *   water_*            FFT ripples, refracted bed, the export's depth-driven RGBA colour
 *   MATX_Leaves_*      small leaves and wind sway on canopies and thorn scrub
 *   MATX_Top_*         ground tops: baked texture plus fine grain and micro relief
 *   MAT_plate_* MAT_road MAT_kopje_* MAT_termite_* MAT_strata   rain wetness (uWetness)
 */
function applyShaderComponents(root: THREE.Object3D, waves: WaveField) {
  const swapped = new Map<string, THREE.Material>()
  const swap = (key: string, make: () => unknown) => {
    let next = swapped.get(key)
    if (!next) {
      next = make() as THREE.Material
      next.userData.shaderComponent = true
      swapped.set(key, next)
    }
    return next
  }
  root.traverse(o => {
    const m = o as THREE.Mesh
    if (!m.isMesh || Array.isArray(m.material)) return
    const mat = m.material as THREE.Material
    if (!mat || mat.userData.shaderComponent) return
    if (/^water_/.test(m.name) || /water/i.test(mat.name)) {
      if (!componentOn('water')) return
      const river = /_river/.test(m.name)
      m.material = swap(`${mat.uuid}:${river}`, () => waterMaterial(mat, waves, river))
      m.castShadow = false
    } else if (isLeaf(mat)) {
      if (!componentOn('leaf')) return
      addLeafTop(m.geometry)
      m.material = swap(mat.uuid, () => leafMaterial(mat))
    } else if (/^MATX_Top_/.test(mat.name)) {
      if (componentOn('ground')) m.material = swap(mat.uuid, () => groundMaterial(mat))
    } else if (/^MAT_grass_tuft/.test(mat.name)) {
      // The wildfire meadow's tufts char with the eco mask.
      if (ecoOn()) m.material = swap(mat.uuid, () => charMaterial(mat))
    } else {
      const kind = wetKind(mat.name)
      if (kind && componentOn('wet')) m.material = swap(mat.uuid, () => wetMaterial(mat, kind))
    }
  })
}

/** Which scatter meshes bend in the wind (pebbles, litter and twigs lie still). */
function swayKind(name: string): SwayKind | null {
  if (!componentOn('sway')) return null
  if (/^SM_Grass_reed/i.test(name)) return 'reed'
  if (/^SM_Grass/i.test(name)) return 'grass'
  if (/^SM_Flower/i.test(name)) return 'flower'
  if (/^SM_Bush/i.test(name)) return 'bush'
  return null
}

/** Grass, flowers, reeds and bushes: one InstancedMesh per source mesh, data exported from Blender. */
async function loadScatter(): Promise<THREE.Group | null> {
  try {
    const [gltf, index, bin] = await Promise.all([
      gltfLoader.loadAsync(asset('models/scatter.glb')),
      fetch(asset('models/scatter.json')).then(r => r.json() as Promise<{ stride: number; meshes: Record<string, { offset: number; count: number }> }>),
      fetch(asset('models/scatter.bin')).then(r => r.arrayBuffer()),
    ])
    const data = new Float32Array(bin)
    const g = new THREE.Group()
    g.name = 'scatter'
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3()
    // GLTFLoader strips '.' and other reserved characters from node names (SM_Grass_0.001 -> SM_Grass_0001),
    // so match the index by the same sanitised name.
    const entries = new Map(Object.entries(index.meshes).map(([k, v]) => [THREE.PropertyBinding.sanitizeNodeName(k), v]))
    gltf.scene.updateMatrixWorld(true)
    gltf.scene.traverse(o => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      let src: THREE.Object3D | null = mesh
      while (src && !entries.has(src.name)) src = src.parent
      const entry = src ? entries.get(src.name) : undefined
      if (!entry) return
      // Bake the node's own transform (glTF-Transform quantization) into the geometry.
      const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld)
      geo.computeBoundingBox()
      const height = Math.max(0.01, geo.boundingBox!.max.y)
      const kind = swayKind(src!.name)
      const material = kind ? swayMaterial(mesh.material as THREE.Material, kind) : (mesh.material as THREE.MeshStandardMaterial).clone()
      material.side = THREE.DoubleSide
      const inst = new THREE.InstancedMesh(geo, material as unknown as THREE.Material, entry.count)
      // Per instance: world base position and world height, for the wind bend.
      const base = new Float32Array(entry.count * 4)
      for (let i = 0; i < entry.count; i++) {
        const k = (entry.offset + i) * index.stride
        p.set(data[k], data[k + 1], data[k + 2])
        q.set(data[k + 3], data[k + 4], data[k + 5], data[k + 6])
        s.setScalar(data[k + 7])
        inst.setMatrixAt(i, m.compose(p, q, s))
        base.set([p.x, p.y, p.z, height * data[k + 7]], i * 4)
      }
      geo.setAttribute('iBase', new THREE.InstancedBufferAttribute(base, 4))
      // v2 (stride 11): a linear rgb tint per instance, the colour of the ground under the tuft.
      if (index.stride >= 11) {
        const c = new THREE.Color()
        for (let i = 0; i < entry.count; i++) {
          const k = (entry.offset + i) * index.stride
          inst.setColorAt(i, c.setRGB(data[k + 8], data[k + 9], data[k + 10], THREE.LinearSRGBColorSpace))
        }
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true
      }
      inst.instanceMatrix.needsUpdate = true
      inst.computeBoundingSphere()
      inst.receiveShadow = true
      inst.castShadow = /bush/i.test(src!.name)
      inst.raycast = () => {}   // grass never blocks clicks
      g.add(inst)
    })
    return g
  } catch {
    return null   // scatter is decoration only
  }
}

/**
 * Builds every render pipeline before the scene shows: WebGPU creates pipelines synchronously the
 * first time an object is drawn, which froze the first seconds after loading (and on the WebGL2
 * backend compiled every shader in one frame). compileAsync creates them in parallel, for the
 * post-processing scene pass's render target (pipelines depend on its formats), with culling off
 * so the tiles outside the first view are included, and with hidden props (flames, litter, snares,
 * stumps) shown so their first appearance does not stall either. Nothing is drawn meanwhile.
 */
let compiling = 0

/** Also used by Extras.tsx, whose creatures arrive after the stage 2 compile. */
export async function precompile(gl: WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera) {
  const culled: THREE.Object3D[] = []
  const hidden: THREE.Object3D[] = []
  const prev = gl.getRenderTarget()
  let job: Promise<unknown> = Promise.resolve()
  // Compiles can overlap (stage 2 starts while the first one runs): the gate opens when the last ends.
  compiling++
  renderGate.open = false
  // Water copies the frame behind it in a node update that needs a live render pass; outside one it
  // ends a finished pass, and three.js files that GPU error under a random pipeline's error scope.
  // Water compiles on its first frame instead (behind the veil).
  const skipped: THREE.Object3D[] = []
  try {
    scene.traverse(o => {
      const mat = (o as THREE.Mesh).material as THREE.Material | undefined
      if (mat && !Array.isArray(mat) && mat.userData?.viewportCopy) {
        if (o.visible) { o.visible = false; skipped.push(o) }
        return
      }
      if (o.frustumCulled) { o.frustumCulled = false; culled.push(o) }
      // Lights stay as they are: a different light set would compile different pipelines.
      if (!o.visible && !(o as THREE.Light).isLight) { o.visible = true; hidden.push(o) }
    })
    gl.setRenderTarget(postTarget.current)
    job = gl.compileAsync(scene, camera)
  } finally {
    gl.setRenderTarget(prev)
    culled.forEach(o => { o.frustumCulled = true })
    hidden.forEach(o => { o.visible = false })
    skipped.forEach(o => { o.visible = true })
  }
  try { await job } finally { compiling--; renderGate.open = compiling === 0 }
}

/**
 * Drops to the 'lite' render tier (src/scene/quality.ts) when the frame rate stays under LITE_BELOW for three
 * 3-second windows in a row, once stage 2 is in and has settled for 3 s, so a short dip (another program busy
 * for a moment) does not cost the full look. A window with a long frame (a pipeline built on first sight, a
 * hidden tab coming back) does not count. Automatic mode only, and only downwards.
 */
function useQualityWatch(stage: 1 | 2, grass: THREE.Group | null) {
  const w = useRef({ t: 0, n: 0, long: false, low: 0, since: Infinity })
  useEffect(() => { if (stage === 2) w.current.since = performance.now() }, [stage])
  useEffect(() => {
    const apply = (q: Quality) => setGrassShells(grass, q === 'lite' ? LITE_SHELLS : Infinity)
    apply(useQuality.getState().quality)
    return useQuality.subscribe(s => apply(s.quality))
  }, [grass])
  useFrame((_, dt) => {
    const q = useQuality.getState()
    if (!q.auto || q.quality === 'lite' || !renderGate.open || performance.now() - w.current.since < 3000) return
    const s = w.current
    s.t += dt
    s.n++
    if (dt > 0.25) s.long = true
    if (s.t < 3) return
    const fps = s.n / s.t
    if (!s.long) s.low = fps < LITE_BELOW ? s.low + 1 : 0
    s.t = 0; s.n = 0; s.long = false
    if (s.low >= 3) {
      console.info(`quality: lite (${fps.toFixed(0)} fps)`)
      q.setQuality('lite')
    }
  })
}

export function World({ data, children }: { data: WorldData; children?: ReactNode }) {
  const { diorama, route, scatter, waves } = data
  useQualityWatch(data.stage, data.grass)
  const press = useRef({ x: 0, y: 0 })
  const trapTimer = useRef(25 + Math.random() * 20)
  const { camera, size } = useThree()
  const scene = useThree(s => s.scene)
  const get = useThree(s => s.get)
  const gl = useThree(s => s.gl) as unknown as WebGPURenderer

  // FFT ripples for every water sheet (compute shaders on WebGPU, CPU on the WebGL2 fallback).
  useFrame(({ clock }) => { if (renderGate.open) waves.update(clock.elapsedTime) })

  // The scene root never moves; recomposing it every frame would force a world-matrix update of the whole
  // tree, frozen board pieces included (see freezeStatic). Moving objects still update themselves.
  useLayoutEffect(() => {
    scene.updateMatrix()
    scene.matrixAutoUpdate = false
    return () => { scene.matrixAutoUpdate = true }
  }, [scene])

  // Pipelines first, then a few frames behind the veil (shadow and late pipelines), then the scene.
  const warm = useRef<{ frames: number; calm: number } | null>(null)
  useLayoutEffect(() => {
    let alive = true
    const t0 = performance.now()
    precompile(gl, scene, get().camera)
      .catch(err => console.warn('precompile failed', err))
      .finally(() => {
        if (!alive) return
        console.info(`pipelines ready in ${Math.round(performance.now() - t0)} ms`)
        warm.current = { frames: 0, calm: 0 }
      })
    return () => { alive = false }
  }, [gl, scene, get])
  // Stage 2 pieces: compile their pipelines in the background instead of on first sight; the grass shows after.
  const stage2 = useRef(false)
  useEffect(() => {
    if (data.stage !== 2) return
    const grass = data.grass
    precompile(gl, scene, get().camera).catch(() => {}).finally(() => { if (grass) grass.visible = true; stage2.current = true })
  }, [data.stage, data.grass, gl, scene, get])
  // The veil lifts once everything the sandbox opens with is in: the board warm (the other loads start then), every
  // listed model, picture and clip loaded and the sound ready, stage 2 and the P2 creatures compiled, the ten animals
  // placed; then a few calm frames, then the click that turns the sound on.
  // A load that never finishes holds it at most 20 s after the last model arrived.
  const gate = useRef({ phase: 'board' as 'board' | 'rest' | 'final' | 'enter' | 'done', since: 0, frames: 0, calm: 0 })
  useFrame((_, dt) => {
    const w = warm.current, g = gate.current
    if (g.phase === 'board') {
      if (!w) return
      w.frames++
      w.calm = dt < 0.05 ? w.calm + 1 : 0
      if (w.calm >= 6 || w.frames > 300) { warm.current = null; g.phase = 'rest'; useGame.setState({ boardUp: true }); loadMeter.emit() }
      return
    }
    if (g.phase === 'rest') {
      if (!loadMeter.complete()) return
      if (!g.since) g.since = performance.now()
      const extras = extrasProbe.get() as { ready?: boolean } | null
      const extrasOk = !data.manifest.extras || !!extras?.ready
      const animalsOk = [...animalProbes.values()].every(p => p().model)
      if ((stage2.current && extrasOk && animalsOk && renderGate.open) || performance.now() - g.since > 20000) { g.phase = 'final'; g.frames = 0; g.calm = 0 }
      return
    }
    if (g.phase === 'final') {
      g.frames++
      g.calm = dt < 0.05 ? g.calm + 1 : 0
      if (g.calm >= 6 || g.frames > 300) { g.phase = 'enter'; useGame.setState({ loadProgress: 1, statusText: '全部就绪' }) }
      return
    }
    // All in. Browsers start sound only after a click, so the veil asks for one (进入沙盘) unless the sound already
    // plays (a click while it loaded). ?debug (automated runs) goes straight in, as before; ?debug&enter asks too.
    if (g.phase === 'enter') {
      const st = useGame.getState()
      if (st.entered || sfx.running() || AUTO_ENTER) { g.phase = 'done'; st.setStatus('ready') }
      else if (!st.awaitEnter) useGame.setState({ awaitEnter: true })
    }
  })

  // ?perf: GPU time per frame from timestamp queries, summed until window.__mara.perf() reads it.
  const perf = useRef({ render: 0, frames: 0, compute: 0, computeFrames: 0, drawCalls: 0, triangles: 0 })
  const tracking = (gl as unknown as { backend?: { trackTimestamp?: boolean } }).backend?.trackTimestamp === true
  useFrame(() => {
    if (!tracking || !renderGate.open) return
    const p = perf.current
    p.drawCalls = gl.info.render.drawCalls
    p.triangles = gl.info.render.triangles
    gl.resolveTimestampsAsync('render').then(v => { if (typeof v === 'number' && v > 0) { p.render += v; p.frames++ } })
    gl.resolveTimestampsAsync('compute').then(v => { if (typeof v === 'number' && v > 0) { p.compute += v; p.computeFrames++ } })
  }, 2)

  // ?debug exposes read-only helpers for automated UI checks.
  useEffect(() => {
    if (!location.search.includes('debug')) return
    const soloState: { hidden: THREE.Object3D[]; background: THREE.Scene['background'] } = { hidden: [], background: null }
    ;(window as unknown as { __mara: unknown }).__mara = {
      project(name: string) {
        const o = diorama.root.getObjectByName(name)
        if (!o) return null
        const p = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3()).project(camera)
        return { x: ((p.x + 1) / 2) * size.width, y: ((1 - p.y) / 2) * size.height }
      },
      /** The three.js scene (for the test script's mesh list). */
      scene() { return scene },
      /** How far each animal's footprint is from the jeep's road or the jeep (negative: on it), and if the jeep waits. */
      room() {
        const out: Record<string, number> = {}, p = new THREE.Vector3()
        bodies.forEach((b, name) => {
          b.o.getWorldPosition(p)
          out[name] = +footGap(p.x, p.z, yawOf(b.o), b.len, b.wid, (x, z) => Math.min(data.terrain?.roadGap(x, z) ?? 9, jeepGap(x, z))).toFixed(3)
        })
        return { waiting: jeepState.waiting, waitFor: jeepState.waitFor, room: out }
      },
      /** The sound plays (its audio device runs). */
      sound() { return sfx.running() },
      /** Distance from (x, z) to the ground the jeep drives over. */
      roadGap(x: number, z: number) { return data.terrain?.roadGap(x, z) ?? null },
      /** The loading veil's list: each opening model and how much of it is in (0..1). */
      loads() { return Object.fromEntries(loadMeter.files) },
      /** Render tier now ('high' or 'lite') and whether the app may still change it. */
      quality() { const q = useQuality.getState(); return { quality: q.quality, auto: q.auto } },
      /** Material settings of every mesh whose material name matches. */
      materials(match: string) {
        let root: THREE.Object3D = diorama.root
        while (root.parent) root = root.parent
        const out: Record<string, unknown>[] = []
        const re = new RegExp(match, 'i')
        root.traverse(o => {
          const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined
          if (!(o as THREE.Mesh).isMesh || !m || !re.test(m.name)) return
          out.push({ mesh: o.name, type: m.type, name: m.name, color: m.color?.getHexString(), map: m.map?.colorSpace, normal: m.normalMap?.colorSpace,
            rough: m.roughness, metal: m.metalness, env: m.envMapIntensity, side: m.side, skinned: (o as THREE.SkinnedMesh).isSkinnedMesh === true })
        })
        return out
      },
      /** Jeep heading: angle (deg) between the model's nose (+Z) and its direction of travel along the road. */
      jeep() {
        let root: THREE.Object3D = diorama.root
        while (root.parent) root = root.parent
        const g = root.getObjectByName('jeep_root')
        if (!g) return null
        const nose = new THREE.Vector3(0, 0, 1).applyQuaternion(g.getWorldQuaternion(new THREE.Quaternion())).setY(0).normalize()
        const st = jeepState
        const road = data.route.tangent(st.s, new THREE.Vector3()).multiplyScalar(Math.sign(st.to - st.from) || 1).setY(0).normalize()
        const r = (v: THREE.Vector3) => [+v.x.toFixed(2), +v.z.toFixed(2)]
        return { s: +st.s.toFixed(2), moving: st.moving, nose: r(nose), travel: r(road), angle: Math.round(THREE.MathUtils.radToDeg(nose.angleTo(road))) }
      },
      /**
       * Camera on one object of the scene (name as three.js has it, e.g. animal_zebra, tent_camp_1, ground_hippo):
       * from azimuth `az` (degrees round +Y, 0 = from +Z) and `polar` (degrees down from straight up), at
       * `fit` times the object's bounding radius. For side-by-side shots with the Blender renders.
       * `local` measures the azimuth from the object's own front (+Z) instead of world +Z.
       */
      focus(name: string, az = -45, polar = 65, fit = 2.4, local = false) {
        let root: THREE.Object3D = diorama.root
        while (root.parent) root = root.parent
        const o = root.getObjectByName(name)
        const ctl = get().controls as unknown as { setLookAt: (...a: (number | boolean)[]) => Promise<void>; minDistance: number } | null
        if (!o || !ctl) return null
        const sphere = new THREE.Box3().setFromObject(o).getBoundingSphere(new THREE.Sphere())
        if (local) {
          const f = new THREE.Vector3(0, 0, 1).applyQuaternion(o.getWorldQuaternion(new THREE.Quaternion()))
          az += THREE.MathUtils.radToDeg(Math.atan2(f.x, f.z))
        }
        const a = THREE.MathUtils.degToRad(az), p = THREE.MathUtils.degToRad(polar)
        const d = Math.max(0.3, sphere.radius * fit)
        const c = sphere.center
        ctl.minDistance = 0.1
        void ctl.setLookAt(c.x + d * Math.sin(p) * Math.sin(a), c.y + d * Math.cos(p), c.z + d * Math.sin(p) * Math.cos(a), c.x, c.y, c.z, false)
        return { center: c.toArray().map(v => +v.toFixed(2)), radius: +sphere.radius.toFixed(2) }
      },
      /**
       * Only `name` and its children stay visible, on a flat background, so its colours can be measured
       * against the reference art under the app's own light. unsolo() shows everything again.
       */
      solo(name: string, bg = '#f3e6d0') {
        let root: THREE.Object3D = diorama.root
        while (root.parent) root = root.parent
        const o = root.getObjectByName(name)
        if (!o) return false
        const keep = new Set<THREE.Object3D>()
        o.traverse(c => { keep.add(c) })
        for (let p = o.parent; p; p = p.parent) keep.add(p)
        root.traverse(c => {
          if (keep.has(c) || !c.visible) return
          if ((c as THREE.Mesh).isMesh || (c as THREE.Line).isLine || (c as THREE.Points).isPoints) { c.visible = false; soloState.hidden.push(c) }
        })
        if (root instanceof THREE.Scene) { soloState.background = root.background; root.background = new THREE.Color(bg) }
        return true
      },
      unsolo() {
        soloState.hidden.forEach(c => { c.visible = true })
        soloState.hidden.length = 0
        let root: THREE.Object3D = diorama.root
        while (root.parent) root = root.parent
        if (root instanceof THREE.Scene) root.background = soloState.background
        return true
      },
      /** Hazard names and kinds, and the same as a hazard going wrong (wildfire, felled tree, ...). */
      hazards() { return Object.values(useGame.getState().hazards).map(h => `${h.kind}:${h.name}${h.damaged ? '*' : ''}`) },
      damage(name: string) { useGame.getState().damage(name); return useGame.getState().hazards[name]?.damaged ?? false },
      /** The game store, for UI checks (open a card, stamp the passport, ...). */
      game: useGame,
      /** An animal's reaction phase, mood and current clip. */
      probe(id: string) { return animalProbes.get(id)?.() ?? null },
      /** Same as tapping the animal (also crocodile, gazelle, vulture, explorer_f, explorer_m). */
      tap(id: string) { animalTaps.get(id as never)?.(); return animalTaps.has(id as never) },
      /** The P2 creatures: ready, where the crocodile is, what the herd and the crew are doing, LOD use. */
      extras() { return extrasProbe.get() },
      /** The migration herd: backend, count, lap and phase, open fords, how many migrate / wait / swim / are on the far bank. */
      herd() { return herdProbe.get() },
      /** The eco mask: per fire / water hazard its reach, how far the damage has spread, the undoing wave, the renewal glow. */
      eco() { return ecoState.painter?.probe() ?? null },
      /** The photo mode's framing now: subject, its screen spot and size, composition, moment, stars, caption. */
      photo() { const f = photoProbe.get(); return { on: useGame.getState().photo, ...f, x: +f.x.toFixed(3), y: +f.y.toFixed(3), size: +f.size.toFixed(3), comp: +f.comp.toFixed(2) } },
      /** The herd's route (waypoints, gates, home) and every boid's position and state, for a top-down map. */
      herdDump() { return herdProbe.dump() },
      /** Time of day and weather: the chosen hour and weather, the hour shown on the sun track, the eased uniforms. */
      weather() {
        const s = useGame.getState()
        const r = (v: number) => +v.toFixed(3)
        return { hour: r(s.hour), period: s.period, weather: s.weather, shown: r(SKY.shown), rain: r(SKY.rain), wetness: r(SKY.wet), dust: r(SKY.dust),
          fireflies: r(WEATHER.fireflies.value), stars: r(WEATHER.stars.value), mist: r(WEATHER.mist.value), lamps: r(SKY.lamps), wind: [r(WEATHER.windVec.value.x), r(WEATHER.windVec.value.y)] }
      },
      /** World position of each species' lead animal now (they roam), and how far it is from its spot. */
      animals() {
        const out: Record<string, number[]> = {}
        animalWhere.forEach((p, id) => {
          const s = diorama.pois.get(id as never)?.position
          out[id] = [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2), s ? +p.distanceTo(s).toFixed(2) : -1]
        })
        return out
      },
      /** Screen position of an animal's main spot. */
      where(id: string) {
        const s = animalWhere.get(id) ?? diorama.pois.get(id as never)?.position
        if (!s) return null
        const p = s.clone().project(camera)
        return { x: Math.round(((p.x + 1) / 2) * size.width), y: Math.round(((1 - p.y) / 2) * size.height) }
      },
      state() {
        const s = useGame.getState()
        return { at: s.at, dest: s.dest, eco: s.eco, card: s.card, stamps: Object.keys(s.stamps), damaged: Object.values(s.hazards).filter(h => h.damaged).map(h => h.name), trap: s.trap }
      },
      backend() {
        const b = (gl as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend
        return `${b?.isWebGPUBackend ? 'webgpu' : 'webgl2'} fft=${waves.gpu ? 'gpu' : 'cpu'} batches=${data.batches.batches}/${data.batches.meshes}`
      },
      /** Meshes, triangles and shadow casters per name prefix (whole scene, before culling). */
      stats() {
        const rows: Record<string, { meshes: number; tris: number; casters: number; casterTris: number }> = {}
        let root: THREE.Object3D = diorama.root
        while (root.parent) root = root.parent
        root.traverseVisible(o => {
          const m = o as THREE.Mesh
          if (!m.isMesh) return
          const g = m.geometry
          const n = (g.index ? g.index.count : g.getAttribute('position').count) / 3
          const inst = (m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1
          const key = (m.name || m.parent?.name || '?').replace(/[_.]?\d+$/, '').split('_').slice(0, 2).join('_')
          const r = rows[key] ??= { meshes: 0, tris: 0, casters: 0, casterTris: 0 }
          r.meshes++
          r.tris += n * inst
          if (m.castShadow) { r.casters++; r.casterTris += n * inst }
        })
        return Object.entries(rows).sort((a, b) => b[1].tris - a[1].tris)
      },
      perf() {
        const p = perf.current
        const out = {
          gpuRenderMs: +(p.render / Math.max(1, p.frames)).toFixed(2),
          gpuComputeMs: +(p.compute / Math.max(1, p.computeFrames)).toFixed(3),
          frames: p.frames, drawCalls: p.drawCalls, triangles: p.triangles,
        }
        Object.assign(p, { render: 0, frames: 0, compute: 0, computeFrames: 0 })
        return out
      },
    }
  }, [camera, size, diorama, gl, waves, data.batches, get])

  useFrame((_, dt) => {
    // Snares appear now and then on the rhino or elephant tiles.
    const st = useGame.getState()
    if (st.status !== 'ready' || st.trap) return
    trapTimer.current -= Math.min(dt, 0.1)
    if (trapTimer.current > 0) return
    trapTimer.current = 45 + Math.random() * 40
    const traps = diorama.hazards.filter(h => h.kind === 'trap')
    if (traps.length && !jeepState.moving) st.spawnTrap(traps[Math.floor(Math.random() * traps.length)].name)
  })

  const onDown = (e: ThreeEvent<PointerEvent>) => { press.current = { x: e.clientX, y: e.clientY } }
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 6) return
    e.stopPropagation()
    sfx.unlock()
    const hits: { h: (typeof e.intersections)[number]; tag: PickTag }[] = []
    for (const h of e.intersections) {
      if (!visibleInScene(h.object)) continue
      const tag = tagOf(h.object)
      if (tag) hits.push({ h, tag })
    }
    if (!hits.length) return
    const near = hits[0].h.distance + 0.9
    const best = hits.filter(x => x.h.distance <= near)
      .sort((a, b) => PRIORITY[a.tag.kind] - PRIORITY[b.tag.kind] || a.h.distance - b.h.distance)[0]
    const tag = best.tag
    const game = useGame.getState()
    if (tag.kind === 'animal') { animalTaps.get(tag.id)?.(); return }
    if (tag.kind === 'hazard') {
      const h = game.hazards[tag.name]
      if (!h) return
      if (h.kind === 'trap' && game.trap !== tag.name) return
      sfx.bad()
      game.damage(tag.name)
      return
    }
    const tile = tag.tile && isTileId(tag.tile) ? tag.tile as TileId : null
    if (!tile) return
    if (tag.kind === 'ground' && tile === game.at && !game.dest) {
      const { distance } = route.nearest(best.h.point)
      if (distance > 0.45) {
        spawnEffect({ kind: 'ring', position: best.h.point.clone().setY(best.h.point.y + 0.02), color: '#e66b4a', radius: 0.5, count: 2, duration: 0.9 })
        game.offroad()
        return
      }
    }
    sfx.click()
    game.travelTo(tile)
  }

  // matrixAutoUpdate off: a wrapper that recomposes its matrix every frame forces every frozen piece under it
  // to recompute its world matrix too.
  return <group onPointerDown={onDown} onClick={onClick} matrixAutoUpdate={false}>
    <primitive object={diorama.root} />
    {scatter && <primitive object={scatter} />}
    {/* A fresh array per render, so the props that stage 2 adds get their effects (keyed by name). */}
    <Hazards list={[...diorama.hazards]} bounds={diorama.bounds} stump={data.manifest.repair?.stump} />
    {children}
  </group>
}
