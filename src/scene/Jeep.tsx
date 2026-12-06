import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { MeshBasicNodeMaterial } from 'three/webgpu'
import { abs, dot, float, normalize, normalView, uniform, uv, vec3 } from 'three/tsl'
import { SKY } from './Atmosphere'
import { WEATHER } from './gpu/materials'
import type { Route } from './parse'
import { bodies, gltfLoader, herdState, jeepState, spawnEffect, type Body } from './runtime'
import { boxGap, footGap, yawOf } from './walk'
import { useGame } from '../store/game'
import type { TileId } from '../data/tiles'
import { sfx } from '../audio/sound'
import { asset } from '../asset'
import { registerNightLights } from './look'

const smoother = (x: number) => x * x * x * (x * (x * 6 - 15) + 10)
const UP = new THREE.Vector3(0, 1, 0)
const ORIGIN = new THREE.Vector3()

/** Seconds the jeep waits for an animal before it honks and asks it to step aside, and at most. */
const WAIT = { shoo: 1.2, max: 20 }
/**
 * Room the jeep keeps from animals ahead (board units); a migrating animal counts as a circle as wide as its mesh
 * reaches (herdState.reach). Well under the animals' own PAD (Animals.tsx) off the road, so one standing clear of the
 * road never stops the jeep.
 */
const KEEP = 0.005
/** The migrating herd as one 'body' in the way: asked to step aside, the nearest few shy away from the jeep. */
const NO_ONE: Body = { o: new THREE.Object3D(), len: 0, wid: 0, shoo: (x, z) => herdState.startle?.(x, z) }

const at = new THREE.Vector3(), tan = new THREE.Vector3(), bp = new THREE.Vector3()
const seen: { b: Body; x: number; z: number; yaw: number }[] = []

/**
 * The first animal the jeep would run into over the next `ahead` units of road (only as far as the stop it drives
 * to): each of the ten species' animals, the gazelles and the crocodile by their footprint, the migrating herd by
 * a circle each. Something beside the jeep that the next metres do not bring closer does not count.
 */
function inTheWay(route: Route, st: typeof jeepState, dir: number, ahead: number): Body | null {
  const left = Math.min(ahead, Math.abs(st.to - st.s))
  if (left < 0.02) return null
  seen.length = 0
  for (const b of bodies.values()) {
    if (!b.o.visible || !b.o.parent) continue
    b.o.getWorldPosition(bp)
    if (Math.hypot(bp.x - st.position.x, bp.z - st.position.z) > ahead + 2) continue
    seen.push({ b, x: bp.x, z: bp.z, yaw: yawOf(b.o) })
  }
  const boids = herdState.boids
  const px = st.position.x, pz = st.position.z, hx = st.hx, hz = st.hz
  const nowGap = (x: number, z: number) => boxGap(x, z, px, pz, st.yaw, hx, hz)
  for (let d = 0.1; d <= left + 1e-6; d += 0.1) {
    const s = st.s + dir * Math.min(d, left)
    route.at(s, at)
    route.tangent(s, tan).multiplyScalar(dir)
    const yaw = Math.atan2(tan.x, tan.z)
    const gap = (x: number, z: number) => boxGap(x, z, at.x, at.z, yaw, hx, hz)
    for (const e of seen) {
      const g = footGap(e.x, e.z, e.yaw, e.b.len, e.b.wid, gap)
      if (g < KEEP && g < footGap(e.x, e.z, e.yaw, e.b.len, e.b.wid, nowGap) - 1e-3) return e.b
    }
    if (boids) for (let i = 0; i + 1 < boids.length; i += 2) {
      const x = boids[i], z = boids[i + 1]
      if (Math.abs(x - at.x) > 1 || Math.abs(z - at.z) > 1) continue
      const g = gap(x, z) - herdState.reach
      if (g < KEEP && g < nowGap(x, z) - herdState.reach - 1e-3) return NO_ONE
    }
  }
  return null
}

function useJeepModel(fromScene: THREE.Object3D | null) {
  const [model, setModel] = useState<THREE.Object3D | null>(null)
  useEffect(() => {
    if (fromScene) {
      // Detach the jeep authored inside the diorama and drive it ourselves.
      fromScene.removeFromParent()
      fromScene.position.set(0, 0, 0); fromScene.rotation.set(0, 0, 0)
      setModel(fromScene)
      return
    }
    let alive = true
    gltfLoader.loadAsync(asset('models/jeep.glb')).then(g => {
      if (!alive) return
      g.scene.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = true; m.receiveShadow = true } })
      registerNightLights(g.scene)
      setModel(g.scene)
    }).catch(() => { if (alive) setModel(null) })
    return () => { alive = false }
  }, [fromScene])
  return model
}

export function Jeep({ route, model: authored }: { route: Route; model: THREE.Object3D | null }) {
  const model = useJeepModel(authored)
  const group = useRef<THREE.Group>(null)
  const body = useRef<THREE.Group>(null)
  const travel = useRef<{ t: number; duration: number; dest: TileId | null }>({ t: 0, duration: 1, dest: null })
  const honk = useRef({ t: 9 })
  const honkTick = useGame(s => s.honk)
  const wheels = useMemo(() => {
    const list: THREE.Object3D[] = []
    model?.traverse(o => { if (/wheel|tyre|tire/i.test(o.name)) list.push(o) })
    return list
  }, [model])
  const tmp = useMemo(() => ({ q: new THREE.Quaternion(), m: new THREE.Matrix4(), f: new THREE.Vector3(), p: new THREE.Vector3(), lastS: 0, v: 0 }), [])
  const yieldTo = useRef({ go: 1, waited: 0, asked: 0, honked: false, pass: 0 })

  // Start at the camp stop.
  useEffect(() => {
    const s = route.stops.get('camp') ?? 0
    Object.assign(jeepState, { s, from: s, to: s, moving: false, trailFade: 0 })
    route.at(s, jeepState.position)
    route.tangent(s, jeepState.forward)
    tmp.lastS = s
  }, [route, tmp])

  useEffect(() => {
    if (!honkTick) return
    honk.current.t = 0
    sfx.honk()
    spawnEffect({ kind: 'burst', position: jeepState.position.clone(), color: '#c9ad82', count: 18, size: 0.03, spread: 0.6, duration: 0.9 })
  }, [honkTick])

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05)
    const st = jeepState
    const { dest, arrive } = useGame.getState()
    if (dest && dest !== travel.current.dest) {
      const target = route.stops.get(dest)
      travel.current.dest = dest
      if (target === undefined) { arrive(dest) } else {
        st.from = st.s; st.to = target; st.moving = true; st.trailFade = 1
        travel.current.t = 0
        travel.current.duration = THREE.MathUtils.clamp(Math.abs(target - st.s) / 2.4, 1.2, 12)
        sfx.engine()
      }
    }
    if (st.moving) {
      // An animal in the way: the jeep slows to a stop and waits; after a moment it honks and asks it to step aside.
      const y = yieldTo.current, dir = Math.sign(st.to - st.from) || 1
      // After WAIT.max it gives up waiting and drives on for a few seconds (nothing should keep it that long).
      if (y.pass > 0) y.pass -= dt
      const who = y.pass > 0 ? null : inTheWay(route, st, dir, 0.3 + tmp.v * 0.45)
      const want = who ? 0 : 1
      y.go += (want - y.go) * (1 - Math.exp(-dt * (want < y.go ? 10 : 2.5)))
      if (who && y.go < 0.05) {
        y.go = 0
        y.waited += dt
        if (y.waited > WAIT.shoo && (y.asked -= dt) <= 0) {
          if (!y.honked) { y.honked = true; useGame.setState(s => ({ honk: s.honk + 1 })) }
          y.asked = 1.5
          who.shoo?.(st.position.x, st.position.z)
        }
        if (y.waited > WAIT.max) { y.pass = 4; y.waited = 0; if (location.search.includes('debug')) console.info('jeep: waited too long, drives on') }
      } else if (!who) { y.waited = 0; y.asked = 0; y.honked = false }
      st.waiting = !!who && y.go < 0.3
      st.waitFor = who ? (who === NO_ONE ? 'herd' : [...bodies].find(([, b]) => b === who)?.[0] ?? '?') : ''
      travel.current.t += dt * y.go
      const k = smoother(Math.min(1, travel.current.t / travel.current.duration))
      st.s = THREE.MathUtils.lerp(st.from, st.to, k)
      if (k >= 1) {
        st.moving = false
        const d = travel.current.dest
        travel.current.dest = null
        if (d) arrive(d)
      }
    } else {
      st.waiting = false
      st.trailFade = Math.max(0, st.trailFade - dt * 0.45)
      if (!dest) travel.current.dest = null
    }
    route.at(st.s, st.position)
    const g = group.current
    if (!g) return
    const dir = Math.sign(st.to - st.from) || 1
    route.tangent(st.s, tmp.f).multiplyScalar(st.moving ? dir : 1)
    if (st.moving) st.forward.copy(tmp.f)
    g.position.copy(st.position)
    // Matrix4.lookAt points +Z from target to eye: eye = forward, target = origin puts the nose (+Z) on forward.
    tmp.m.lookAt(tmp.p.copy(st.forward), ORIGIN, UP)
    tmp.q.setFromRotationMatrix(tmp.m)
    g.quaternion.slerp(tmp.q, 1 - Math.exp(-dt * 8))
    tmp.p.set(0, 0, 1).applyQuaternion(g.quaternion)
    st.yaw = Math.atan2(tmp.p.x, tmp.p.z)
    const moved = st.s - tmp.lastS
    tmp.lastS = st.s
    tmp.v = dt > 0 ? Math.abs(moved) / dt : 0
    wheels.forEach(w => { w.rotation.x += Math.abs(moved) / 0.16 })
    if (body.current) {
      const time = performance.now() / 1000
      const h = honk.current
      h.t += dt
      const shake = h.t < 0.8 ? Math.sin(h.t * 55) * 0.05 * (1 - h.t / 0.8) : 0
      body.current.position.y = st.moving ? Math.abs(Math.sin(time * 11)) * 0.008 : 0
      body.current.rotation.z = shake + (st.moving ? Math.sin(time * 7.3) * 0.012 : 0)
      body.current.rotation.x = st.moving ? Math.sin(time * 5.1) * 0.01 : 0
    }
  })

  // jeep_body: the model with its bounce and sway; the photographer in the roof hatch rides on it (Extras.tsx).
  return <group ref={group} name="jeep_root">
    <group ref={body} name="jeep_body">
      {model ? <primitive object={model} /> : <mesh position-y={0.18} castShadow><capsuleGeometry args={[0.13, 0.36, 6, 12]} /><meshStandardMaterial color="#a89b67" /></mesh>}
    </group>
    <JeepLights />
  </group>
}

/**
 * Light cone of a headlight (plan 9.3: the jeep's volumetric headlights at night): an open cone pointing down the
 * road, brightest at the lamp and fading along its length and towards its rim, added onto the scene.
 */
function beamMaterial() {
  const m = new MeshBasicNodeMaterial()
  m.name = 'jeep_beam'
  m.transparent = true
  m.depthWrite = false
  m.blending = THREE.AdditiveBlending
  m.side = THREE.DoubleSide
  m.fog = false
  // ConeGeometry uv.y runs 0 at the base (far end) to 1 at the tip (the lamp); the view-facing term softens the rim.
  const along = uv().y
  const facing = abs(dot(normalize(normalView), vec3(0, 0, 1)))
  m.colorNode = vec3(1.0, 0.86, 0.6).mul(along.pow(1.6).mul(facing.pow(1.5))).mul(BEAM.glow)
  m.opacityNode = float(1)
  return m
}
const BEAM = { glow: uniform(0) }

/**
 * Headlights stay in the scene all day at zero intensity: adding or removing lights changes the
 * lighting code of every material, and WebGPU would rebuild all render pipelines at dusk. They come on with
 * the lamps (dusk to dawn, and in the rain), see Atmosphere.tsx SKY.
 */
function JeepLights() {
  const left = useRef<THREE.SpotLight>(null)
  const right = useRef<THREE.SpotLight>(null)
  const bulbs = useRef<THREE.Group>(null)
  const beams = useRef<THREE.Group>(null)
  const target = useMemo(() => { const o = new THREE.Object3D(); o.position.set(0, 0, 2.4); return o }, [])
  // ConeGeometry is centred on its height with the tip up: move the tip to the origin (the lamp).
  const beam = useMemo(() => ({ geo: new THREE.ConeGeometry(0.34, 1.7, 24, 1, true).translate(0, -0.85, 0), mat: beamMaterial() }), [])
  useEffect(() => () => { beam.geo.dispose(); beam.mat.dispose() }, [beam])
  useEffect(() => {
    if (left.current) left.current.target = target
    if (right.current) right.current.target = target
  }, [target])
  useFrame(() => {
    const k = SKY.lamps
    for (const l of [left.current, right.current]) if (l) l.intensity = 6 * k
    if (bulbs.current) bulbs.current.visible = k > 0.5
    // The beams show in the dark (after dusk); in daylight rain the lamps are on but the beams stay faint.
    BEAM.glow.value = 0.32 * k * (1 - Math.min(1, WEATHER.light.value * 1.2)) + 0.04 * k
    if (beams.current) beams.current.visible = BEAM.glow.value > 0.01
  })
  return <>
    <primitive object={target} />
    <spotLight ref={left} position={[-0.12, 0.3, 0.42]} color="#ffe7b0" intensity={0} angle={0.55} penumbra={0.6} distance={5} decay={1.4} />
    <spotLight ref={right} position={[0.12, 0.3, 0.42]} color="#ffe7b0" intensity={0} angle={0.55} penumbra={0.6} distance={5} decay={1.4} />
    <group ref={bulbs} visible={false}>
      <mesh position={[-0.12, 0.3, 0.46]}><sphereGeometry args={[0.025, 10, 8]} /><meshBasicMaterial color="#fff3c8" toneMapped={false} /></mesh>
      <mesh position={[0.12, 0.3, 0.46]}><sphereGeometry args={[0.025, 10, 8]} /><meshBasicMaterial color="#fff3c8" toneMapped={false} /></mesh>
    </group>
    {/* Cones along +Z (the nose) from the lamps, tilted a little down onto the road. */}
    <group ref={beams} visible={false}>
      {[-0.12, 0.12].map(x => <mesh key={x} geometry={beam.geo} material={beam.mat} position={[x, 0.3, 0.46]} rotation={[-Math.PI / 2 + 0.12, 0, 0]} renderOrder={6} />)}
    </group>
  </>
}

/** Golden path: lit behind the jeep, faint ahead of it up to the destination. */
export function Trail({ route }: { route: Route }) {
  const { lit, ahead, head } = useMemo(() => {
    const n = route.pts.length
    const pos = new Float32Array(n * 2 * 3)
    const uv = new Float32Array(n * 2 * 2)
    const side = new THREE.Vector3(), tan = new THREE.Vector3()
    for (let i = 0; i < n; i++) {
      const p = route.pts[i]
      tan.subVectors(route.pts[Math.min(n - 1, i + 1)], route.pts[Math.max(0, i - 1)]).normalize()
      side.crossVectors(UP, tan).normalize().multiplyScalar(0.075)
      pos.set([p.x + side.x, p.y + 0.03, p.z + side.z, p.x - side.x, p.y + 0.03, p.z - side.z], i * 6)
      uv.set([route.cum[i] / route.length, 0, route.cum[i] / route.length, 1], i * 4)
    }
    const index: number[] = []
    for (let i = 0; i < n - 1; i++) { const a = i * 2; index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2) }
    // Node materials read a normal even when unlit, so the ribbon gets one (straight up).
    const normal = new Float32Array(n * 2 * 3)
    for (let i = 1; i < normal.length; i += 3) normal[i] = 1
    const make = () => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
      g.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
      g.setIndex(index)
      g.computeBoundingSphere()
      g.setDrawRange(0, 0)
      return g
    }
    const mat = (opacity: number) => new THREE.MeshBasicMaterial({ color: '#f4c552', transparent: true, opacity, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -4, side: THREE.DoubleSide })
    return {
      lit: new THREE.Mesh(make(), mat(0.9)),
      ahead: new THREE.Mesh(make(), mat(0.32)),
      head: new THREE.Mesh(new THREE.SphereGeometry(0.07, 16, 12), new THREE.MeshBasicMaterial({ color: '#ffe08a', transparent: true, toneMapped: false, depthWrite: false })),
    }
  }, [route])
  useEffect(() => () => { [lit, ahead, head].forEach(m => { m.geometry.dispose(); (m.material as THREE.Material).dispose() }) }, [lit, ahead, head])
  useFrame(({ clock }) => {
    const st = jeepState
    const range = (m: THREE.Mesh, a: number, b: number) => {
      const i0 = route.indexAt(Math.min(a, b)), i1 = route.indexAt(Math.max(a, b))
      m.geometry.setDrawRange(i0 * 6, Math.max(0, i1 - i0) * 6)
      // An empty range would still cost a (zero-length) draw call.
      m.visible = i1 > i0
    }
    const fade = st.moving ? 1 : st.trailFade
    range(lit, st.from, st.s)
    range(ahead, st.s, st.moving ? st.to : st.s)
    ;(lit.material as THREE.MeshBasicMaterial).opacity = 0.9 * fade * (0.85 + 0.15 * Math.sin(clock.elapsedTime * 6))
    head.visible = st.moving
    head.position.copy(st.position).setY(st.position.y + 0.05)
    head.scale.setScalar(1 + 0.3 * Math.sin(clock.elapsedTime * 9))
  })
  return <>
    <primitive object={lit} renderOrder={3} />
    <primitive object={ahead} renderOrder={2} />
    <primitive object={head} renderOrder={4} />
  </>
}
