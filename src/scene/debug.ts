// ?debug only: read-only helpers for the automated checks (window.__mara). A chunk of its own, loaded by World.tsx
// only with ?debug, so visitors never download it.
import * as THREE from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import type { RootState } from '@react-three/fiber'
import type { WorldData } from './World'
import { SKY } from './Atmosphere'
import { WEATHER } from './gpu/materials'
import { ecoState } from './eco'
import { photoProbe } from './Photo'
import { animalProbes, animalTaps, animalWhere, bodies, extrasProbe, herdProbe, jeepState, loadMeter, tuning } from './runtime'
import { footGap, jeepGap, yawOf } from './walk'
import { useQuality } from './quality'
import { useGame } from '../store/game'
import { sfx } from '../audio/sound'

export interface PerfSums { render: number; frames: number; compute: number; computeFrames: number; drawCalls: number; triangles: number }
export interface DebugCtx {
  camera: THREE.Camera; size: { width: number; height: number }; scene: THREE.Scene; gl: WebGPURenderer
  data: WorldData; get: () => RootState; perf: { current: PerfSums }
}

export function installDebug({ camera, size, scene, gl, data, get, perf }: DebugCtx) {
  const { diorama, waves } = data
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
    /** Switches a frame-time saving on or off (runtime.tuning), for an A/B in one page; returns them all. */
    tune(key?: keyof typeof tuning, on?: boolean) { if (key) tuning[key] = !!on; return { ...tuning } },
    /**
     * A point of the road in the middle of the screen (clear of the side cards), on another plate than the jeep's:
     * its screen position and the plate under it. Tries the road from `from` (share of its length) on.
     */
    roadOnScreen(from = 0) {
      const at = useGame.getState().at, p = new THREE.Vector3()
      for (let k = from; k < from + 1; k += 0.02) {
        const s = (k % 1) * data.route.length
        data.route.at(s, p)
        const tile = data.terrain.tileAt(p.x, p.z)
        if (!tile || tile === at) continue
        const q = p.clone().project(camera)
        const x = ((q.x + 1) / 2) * size.width, y = ((1 - q.y) / 2) * size.height
        if (q.z < 1 && x > size.width * 0.3 && x < size.width * 0.7 && y > size.height * 0.2 && y < size.height * 0.8) return { x: Math.round(x), y: Math.round(y), tile }
      }
      return null
    },
    /** How many of the sound recordings are decoded. */
    recordings() { return sfx.recordings() },
    /** The sound plays (its audio device runs). */
    sound() { return sfx.running() },
    /** Distance from (x, z) to the ground the jeep drives over. */
    roadGap(x: number, z: number) { return data.terrain?.roadGap(x, z) ?? null },
    /** Ground height at (x, z) and the plate there (null off the board). */
    ground(x: number, z: number) { const t = data.terrain; return t ? { y: t.height(x, z), tile: t.tileAt(x, z) } : null },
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
      return `${b?.isWebGPUBackend ? 'webgpu' : 'webgl2'} fft=${waves.gpu ? 'gpu' : 'cpu'}`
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
}
