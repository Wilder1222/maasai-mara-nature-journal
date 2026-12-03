import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { parseDiorama, Route, type Diorama } from './parse'
import { batchStatics, type BatchReport } from './batch'
import { createWaveField, type WaveField } from './gpu/waves'
import { addLeafTop, groundMaterial, leafMaterial, swayMaterial, waterMaterial, type SwayKind } from './gpu/materials'
import { postTarget, renderGate } from './PostFX'
import { gltfLoader, animalTaps, jeepState, PRIORITY, spawnEffect, tagOf, visibleInScene, type PickTag } from './runtime'
import { Hazards } from './Hazards'
import { useGame } from '../store/game'
import { asset } from '../asset'
import { sfx } from '../audio/sound'
import { isTileId, type TileId } from '../data/tiles'

export interface WorldData {
  diorama: Diorama
  route: Route
  /** Grass, flowers, reeds and bushes (instanced), or null when scatter.glb is missing. */
  scatter: THREE.Group | null
  /** FFT ripples shared by every water sheet. */
  waves: WaveField
  batches: BatchReport
}

/** A/B switch for the optimisations: ?sc=off turns all off, ?sc=-leaf,-batch turns single ones off. */
function componentOn(name: 'water' | 'leaf' | 'ground' | 'sway' | 'batch') {
  const v = new URLSearchParams(location.search).get('sc')
  if (!v) return true
  if (v === 'off') return false
  return !v.split(',').includes(`-${name}`)
}

const isLeaf = (m: THREE.Material) => /^MATX_Leaves/.test(m.name)

/**
 * Loads the diorama and the scatter, merges the static decoration, puts the shader components on
 * and reports progress through the store. The World component compiles the render pipelines and
 * lifts the veil.
 */
export function useWorld() {
  const gl = useThree(s => s.gl) as unknown as WebGPURenderer
  const [data, setData] = useState<WorldData | null>(null)
  const setStatus = useGame(s => s.setStatus)
  useEffect(() => {
    let alive = true
    setStatus('loading', '0%')
    const scatter = loadScatter()
    gltfLoader.loadAsync(asset('models/diorama.glb'), e => {
      if (e.total) setStatus('loading', `${Math.round((e.loaded / e.total) * 100)}%`)
    }).then(async gltf => {
      const group = await scatter
      if (!alive) return
      const diorama = parseDiorama(gltf.scene)
      const route = new Route(diorama.routePoints, diorama)
      const batches = componentOn('batch')
        ? batchStatics(diorama.root, (g, m) => { if (isLeaf(m)) addLeafTop(g) })
        : { meshes: 0, batches: 0, triangles: 0 }
      const waves = createWaveField(gl)
      applyShaderComponents(diorama.root, waves)
      useGame.getState().registerHazards(diorama.hazards.map(h => ({ name: h.name, kind: h.kind, tile: h.tile, damaged: false })))
      setStatus('loading', '准备着色器…')
      setData({ diorama, route, scatter: group, waves, batches })
    }).catch(err => {
      if (alive) setStatus('missing', String(err?.message ?? err))
    })
    return () => { alive = false }
  }, [setStatus, gl])
  useEffect(() => () => data?.waves.dispose(), [data])
  return data
}

/**
 * Shader components (TSL node materials), shared per source material:
 *   water_*            FFT ripples, refracted bed, the export's depth-driven RGBA colour
 *   MATX_Leaves_*      small leaves and wind sway on canopies and thorn scrub
 *   MATX_Top_*         ground tops: baked texture plus fine grain and micro relief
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
async function precompile(gl: WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera) {
  const culled: THREE.Object3D[] = []
  const hidden: THREE.Object3D[] = []
  const prev = gl.getRenderTarget()
  let job: Promise<unknown> = Promise.resolve()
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
  try { await job } finally { renderGate.open = true }
}

export function World({ data, children }: { data: WorldData; children?: ReactNode }) {
  const { diorama, route, scatter, waves } = data
  const press = useRef({ x: 0, y: 0 })
  const trapTimer = useRef(25 + Math.random() * 20)
  const { camera, size } = useThree()
  const scene = useThree(s => s.scene)
  const get = useThree(s => s.get)
  const gl = useThree(s => s.gl) as unknown as WebGPURenderer

  // FFT ripples for every water sheet (compute shaders on WebGPU, CPU on the WebGL2 fallback).
  useFrame(({ clock }) => { if (renderGate.open) waves.update(clock.elapsedTime) })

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
  useFrame((_, dt) => {
    const w = warm.current
    if (!w) return
    w.frames++
    w.calm = dt < 0.05 ? w.calm + 1 : 0
    if (w.calm >= 6 || w.frames > 300) {
      warm.current = null
      useGame.getState().setStatus('ready')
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
    ;(window as unknown as { __mara: unknown }).__mara = {
      project(name: string) {
        const o = diorama.root.getObjectByName(name)
        if (!o) return null
        const p = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3()).project(camera)
        return { x: ((p.x + 1) / 2) * size.width, y: ((1 - p.y) / 2) * size.height }
      },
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
      /** Same as tapping the animal. */
      tap(id: string) { animalTaps.get(id as never)?.(); return animalTaps.has(id as never) },
      /** Screen position of an animal's main spot. */
      where(id: string) {
        const s = diorama.pois.get(id as never)
        if (!s) return null
        const p = s.position.clone().project(camera)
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
  }, [camera, size, diorama, gl, waves, data.batches])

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

  return <group onPointerDown={onDown} onClick={onClick}>
    <primitive object={diorama.root} />
    {scatter && <primitive object={scatter} />}
    <Hazards list={diorama.hazards} />
    {children}
  </group>
}
