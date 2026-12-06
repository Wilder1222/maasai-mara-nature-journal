import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { parseDiorama, Route, type Diorama } from './parse'
import { createWaveField, type WaveField } from './gpu/waves'
import { addLeafTop, charMaterial, groundMaterial, leafMaterial, swayMaterial, waterMaterial, wetMaterial, type SwayKind, type WetKind } from './gpu/materials'
import { ecoOn } from './eco'
import { postTarget, renderGate } from './PostFX'
import { afterFirstScreen, gltfLoader, animalProbes, animalTaps, extrasProbe, jeepState, loadMeter, PRIORITY, spawnEffect, tagOf, tuning, visibleInScene, type PickTag } from './runtime'
import { Hazards } from './Hazards'
import { freezeStatic, loadBoard, loadManifest, loadMore, mergeAcrossPlates, type Manifest } from './board'
import { Terrain, tilePieces } from './terrain'
import { LITE_SHELLS, loadGrass, setGrassShells } from './grass'
import { LITE_BELOW, useQuality, type Quality } from './quality'
import { useGame } from '../store/game'
import { asset } from '../asset'
import { sfx, SOUND_URLS } from '../audio/sound'
import { isTileId, type TileId } from '../data/tiles'
import { expectMedia, loadMedia } from '../data/preload'

export interface WorldData {
  diorama: Diorama
  route: Route
  /** Grass, flowers, reeds and bushes (instanced), or null when scatter.glb is missing. */
  scatter: THREE.Group | null
  /** Shell-grass carpets on the meadow plates, a child of the board (stage 2; hidden until compiled). */
  grass: THREE.Group | null
  /** FFT ripples shared by every water sheet. */
  waves: WaveField
  manifest: Manifest
  /** 1: first screen is up; 2: background props and scatter are in too. */
  stage: 1 | 2
  /** Plates as a height field with obstacles, for the roaming animals. */
  terrain: Terrain
}

/** A/B switch for the optimisations: ?sc=off turns all off, ?sc=-leaf,-grass turns single ones off. */
function componentOn(name: 'water' | 'leaf' | 'ground' | 'sway' | 'grass' | 'wet') {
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
    // the cards' pictures, and the sound recordings (the field clips load when played).
    const bar = () => {
      if (!alive || useGame.getState().status !== 'loading') return
      const g = useGame.getState()
      const text = !g.boardUp ? '铺开沙盘…' : !loadMeter.complete('models') ? '请动物们入场…' : !loadMeter.complete('media') ? '准备图片…'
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
      // The recordings (550 KB): about a fifth of a model each on the bar.
      loadMeter.expect(SOUND_URLS, 0.15, 'sound')
      // Once the board is up (they wait for it, as the other models do): the pictures and the sound.
      afterFirstScreen().then(() => {
        sfx.prepare()
        void sfx.load(url => loadMeter.set(url, 1))
        return loadMedia()
      }).catch(() => {})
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
      // (No static batching: the v2 export already merges each plate's decoration, batch.ts found nothing to join.)
      const waves = createWaveField(gl)
      applyShaderComponents(diorama.root, waves)
      // The ten plates' road strips and strata walls: one mesh each for the whole board.
      const merged = mergeAcrossPlates(diorama.root, [{ name: 'road', test: /^road(_|$)/i, transparent: true }, { name: 'wall', test: /^wall_/i }])
      if (location.search.includes('debug')) console.info(`merged ${merged.meshes} road and wall meshes into ${merged.into}`)
      useGame.getState().registerHazards(diorama.hazards.map(h => ({ name: h.name, kind: h.kind, tile: h.tile, damaged: false })))
      // Hazards fall, regrow and sink; the jeep is driven (Jeep.tsx detaches it). The rest of the board stays put.
      const moving = () => [...diorama.hazards.map(h => h.object), ...(diorama.jeep ? [diorama.jeep] : [])]
      freezeStatic(diorama.root, moving())
      setStatus('loading', '准备着色器…')
      const base: WorldData = { diorama, route, scatter: null, grass: null, waves, manifest, stage: 1, terrain }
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

  // FFT ripples for every water sheet (compute shaders on WebGPU, CPU on the WebGL2 fallback). The CPU one is about
  // 6 % of a slow frame: in the 'lite' tier it runs every 2nd frame (the ripples move a little less smoothly).
  const fftFrame = useRef(0)
  useFrame(({ clock }) => {
    if (!renderGate.open) return
    if (tuning.fftSkip && !waves.gpu && useQuality.getState().quality === 'lite' && ++fftFrame.current % 2) return
    waves.update(clock.elapsedTime)
  })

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
  // listed model, picture and recording loaded, stage 2 and the P2 creatures compiled, the ten animals
  // placed; then a few calm frames.
  // A load that never finishes holds it at most 20 s after the last model arrived.
  const gate = useRef({ phase: 'board' as 'board' | 'rest' | 'final' | 'done', since: 0, frames: 0, calm: 0 })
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
      // All in: the sandbox opens. The sound is ready and starts with the first click or key (browsers allow no
      // sound before one; App.tsx and sfx.unlock).
      if (g.calm >= 6 || g.frames > 300) { g.phase = 'done'; useGame.setState({ loadProgress: 1 }); useGame.getState().setStatus('ready') }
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

  // ?debug: read-only helpers for the automated checks (window.__mara, debug.ts), loaded only then.
  useEffect(() => {
    if (!location.search.includes('debug')) return
    let alive = true
    void import('./debug').then(m => { if (alive) m.installDebug({ camera, size, scene, gl, data, get, perf }) })
    return () => { alive = false }
  }, [camera, size, scene, gl, data, get])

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
    // The road is one mesh for the whole board (mergeAcrossPlates): its plate is the one under the tap.
    const id = tag.tile ?? (tag.kind === 'road' ? data.terrain.tileAt(best.h.point.x, best.h.point.z) : null)
    const tile = id && isTileId(id) ? id as TileId : null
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
