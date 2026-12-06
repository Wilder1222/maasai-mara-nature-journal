import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { Diorama, Route } from './parse'
import type { Terrain } from './terrain'
import { tintExtra } from './Extras'
import { precompile } from './World'
import { animalTaps, herdProbe, herdState, loadShared } from './runtime'
import { useQuality } from './quality'
import { useGame } from '../store/game'
import { sfx } from '../audio/sound'
import { asset } from '../asset'
import { COUNT, SAY, PHASES } from './herd/rules'
import { buildField, planRoute } from './herd/field'
import { bakeVat } from './herd/vat'
import { seedAgents, gpuSim, cpuSim } from './herd/sim'
import { HerdWorld } from './herd/world'

/**
 * The migration herd (plan 9.2 item 3, bonus 3): a few hundred small blue wildebeest with Thomson's gazelles among
 * them, steered as Boids. Nothing of it loads until the 大迁徙 button (store `migration`; Experience.tsx imports this
 * module only then): the far meshes are fetched, the herd is built on the wildebeest plate's pasture, the camera
 * frames the crossing and one lap runs: off in a long column to the Mara River on the hippo plate, gather on the
 * bank until the crowd is big enough, plunge in and swim across, walk along the far bank, gather again and cross
 * back, and return to graze. Each press after that runs another lap; 结束 frees it all. Three taps (or the lead
 * wildebeest or the cheetah getting angry nearby) scatter them; the jeep, the lead animals, the hippo and the
 * crocodile are kept clear.
 *
 * WebGPU: the flock lives in storage buffers and two compute passes a frame move it (steer: neighbours, route, walls,
 * fear; move: integrate, follow the ground, walk cycle, route progress), 300 boids, so the CPU only sets uniforms.
 * WebGL2: 15 boids by the same rules on the CPU (plan 9.2: "15 CPU path animals"), drawn the same way.
 * Drawing: one instanced draw per species from the far meshes (wildebeest_lod.glb, 600 faces; the gazelle's 500-face
 * LOD), animated by a vertex animation texture baked here from their own idle / walk / run clips; the legs follow
 * the ground speed.
 * Where they may go: a 6 cm grid over the two plates (ground height, water depth, distance to the nearest prop,
 * cliff or plate edge); the route is found on it with A* through two fixed fords.
 */
const nextFrame = () => new Promise<void>(r => setTimeout(r, 0))

/**
 * Turns the camera to the whole route (pasture, both fords, the far bank), keeping the user's compass direction
 * and coming down to a 55° view, with a smooth move. The follow and balloon views give way to the free view first.
 */
function frameCrossing(world: HerdWorld, get: () => { controls: unknown; camera: THREE.Camera }) {
  const ctl = get().controls as { setLookAt?: (...a: (number | boolean)[]) => Promise<void> } | null
  if (!ctl?.setLookAt) return
  const g = useGame.getState()
  if (g.view !== 'orbit') g.setView('orbit')
  const { x, y, z, r } = world.extent()
  const cam = get().camera as THREE.PerspectiveCamera
  const az = Math.atan2(cam.position.x - x, cam.position.z - z)
  const polar = THREE.MathUtils.degToRad(55)
  const d = r / Math.sin(THREE.MathUtils.degToRad((cam.fov ?? 32) / 2)) * 1.05
  void ctl.setLookAt(x + d * Math.sin(polar) * Math.sin(az), y + d * Math.cos(polar), z + d * Math.sin(polar) * Math.cos(az), x, y, z, true)
}

export function Herd({ diorama, route, terrain, urls }: { diorama: Diorama; route: Route; terrain: Terrain; urls?: Record<string, string> }) {
  const gl = useThree(s => s.gl) as unknown as THREE.WebGPURenderer
  const scene = useThree(s => s.scene)
  const get = useThree(s => s.get)
  const lite = useQuality(s => s.quality === 'lite')
  const reaction = useGame(s => s.reaction)
  const run = useGame(s => s.migrationRun)
  const [world, setWorld] = useState<HerdWorld | null>(null)
  const [ready, setReady] = useState(false)
  const holder = useMemo(() => { const g = new THREE.Group(); g.name = 'herd_root'; g.visible = false; return g }, [])

  // Mounted by the 大迁徙 button (Experience.tsx): fetch, build, report the progress on the button.
  useEffect(() => {
    const game = useGame.getState()
    const progress = (k: number) => useGame.setState({ migrationLoad: k })
    const fail = (why: string) => { game.stopMigration(); game.say(why, 'warn') }
    // A/B switch, as World.tsx's ?sc: ?sc=-herd leaves the herd out.
    const sc = new URLSearchParams(location.search).get('sc')
    if (!urls?.wildebeest_lod || !urls.gazelle || sc === 'off' || sc?.split(',').includes('-herd')) { fail('这个版本没有迁徙兽群。'); return }
    let alive = true, made: HerdWorld | null = null
    ;(async () => {
      // The gazelle's far mesh comes with the P2 gazelles' file (already loaded in the background, most times).
      let got = 0
      const one = (p: Promise<GLTF>) => p.then(g => { progress(0.1 + 0.3 * ++got / 2); return g })
      progress(0.05)
      const [wb, gz] = await Promise.all([one(loadShared(asset(urls.wildebeest_lod))), one(loadShared(asset(urls.gazelle), g => tintExtra('gazelle', g)))])
      if (!alive) return
      const field = buildField(terrain)
      progress(0.5); await nextFrame()
      const plan = field && planRoute(field, terrain, diorama, route)
      progress(0.6); await nextFrame()
      const vw = bakeVat(wb, 'wildebeest_lod', 'wildebeest', { idle: 'idle', walk: 'walk' })
      progress(0.65); await nextFrame()
      const vg = bakeVat(gz, 'gazelle_lod', 'gazelle', { idle: 'idle', walk: 'walk', run: 'run' })
      progress(0.7)
      if (!alive) return
      if (!field || !plan || !vw || !vg) { console.warn('herd: no field, route or far mesh', { field: !!field, plan: !!plan, vw: !!vw, vg: !!vg }); fail('兽群没能加载出来。'); return }
      const gpu = (gl as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend?.isWebGPUBackend === true
      const counts = gpu ? COUNT.high : COUNT.cpu
      const liteCounts = gpu ? COUNT.lite : COUNT.cpu
      const agents = seedAgents(field, plan, counts, liteCounts)
      const sim = gpu ? gpuSim(gl, field, plan, agents) : cpuSim(field, plan, agents)
      if (gpu) await (sim as ReturnType<typeof gpuSim>).warm().catch(err => console.warn('herd compute', err))
      if (!alive) { sim.dispose(); return }
      progress(0.85)
      made = new HerdWorld(sim, { field, route: plan, vats: { wildebeest: vw, gazelle: vg } }, scene, counts, liteCounts)
      setWorld(made)
    })().catch(err => { console.warn('herd', err); if (alive) fail('兽群没能加载出来。') })
    return () => { alive = false; made?.dispose() }
  }, [urls, terrain, diorama, route, gl, scene])

  // Pipelines are built before the herd shows (as for the P2 creatures); then the camera frames the crossing.
  useEffect(() => {
    if (!world) return
    holder.add(world.group)
    let alive = true
    precompile(gl, scene, get().camera).catch(() => {}).finally(() => {
      if (!alive) return
      holder.visible = true
      setReady(true)
      useGame.setState({ migration: 'on', migrationLoad: 1 })
      frameCrossing(world, get)
    })
    return () => { alive = false; holder.remove(world.group) }
  }, [world, holder, gl, scene, get])

  // Each press of the button (migrationRun) asks for one more lap; the lap's phases go to the button and the toast.
  useEffect(() => {
    if (!world) return
    world.onPhase = p => {
      const g = useGame.getState()
      useGame.setState({ migrationPhase: PHASES[p].label, ...(p === 'done' ? { migration: 'done' as const } : {}) })
      if (!g.photo) g.say(PHASES[p].say, p === 'cross' ? 'warn' : 'info')
    }
    return () => { world.onPhase = () => {} }
  }, [world])
  useEffect(() => { if (world && ready) world.request(run) }, [world, ready, run])

  useEffect(() => { world?.setLite(lite) }, [world, lite])

  useEffect(() => {
    if (!world) return
    let taps: number[] = []
    animalTaps.set('herd', () => {
      sfx.unlock()
      const now = performance.now() / 1000
      taps = [...taps.filter(t => now - t < 2.2), now]
      const angry = taps.length >= 3
      if (angry) taps = []
      world.react(angry)
      sfx.animal('wildebeest', angry)
      useGame.getState().say(SAY[angry ? 'angry' : 'calm'], angry ? 'angry' : 'calm')
    })
    return () => { animalTaps.delete('herd') }
  }, [world])

  // The herd bolts when the lead wildebeest charges or the cheetah sprints close by.
  useEffect(() => {
    if (!world || !reaction || reaction.mood !== 'angry' || (reaction.id !== 'wildebeest' && reaction.id !== 'cheetah')) return
    const at = scene.getObjectByName(`animal_${reaction.id}`)?.getWorldPosition(new THREE.Vector3())
    const c = world.centre()
    if (at && c && Math.hypot(at.x - c.x, at.z - c.z) < 4) world.react(true, at)
  }, [reaction, world, scene])

  useEffect(() => {
    herdProbe.get = () => (world ? world.probe(ready) : { ready: false })
    herdProbe.dump = () => world?.dump() ?? null
    herdState.startle = world ? (x, z) => world.react(false, new THREE.Vector3(x, 0, z)) : null
    return () => { herdProbe.get = () => null; herdProbe.dump = () => null; herdState.crossing = null; herdState.centre = null; herdState.fear = 0; herdState.boids = null; herdState.startle = null }
  }, [world, ready])

  // ?debug&herdx=N: N steps a frame (a time-lapse of the laps for the test script).
  const lapse = useMemo(() => {
    const q = new URLSearchParams(location.search)
    return q.has('debug') ? Math.min(8, Math.max(1, Math.round(Number(q.get('herdx')) || 1))) : 1
  }, [])
  const clock = useMemo(() => ({ t: 0 }), [])
  useFrame((_, rawDt) => {
    if (!world || !holder.visible) return
    const dt = Math.min(rawDt, 0.05)
    for (let k = 0; k < lapse; k++) { clock.t += dt; world.update(dt, clock.t) }
  })

  return <group onPointerDown={e => { if (e.object.userData.pick?.id === 'herd') world?.noteTap(e.point) }}>
    <primitive object={holder} />
  </group>
}
