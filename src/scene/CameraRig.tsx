import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { CameraControls } from '@react-three/drei'
import * as THREE from 'three'
import type CameraControlsImpl from 'camera-controls'
import { animalWhere, jeepState } from './runtime'
import { useGame } from '../store/game'
import type { WorldData } from './World'

const HOME = { pos: new THREE.Vector3(-15.5, 15.5, 22.5), target: new THREE.Vector3(0.4, -0.6, 0.6) }
/** After the user drags, wheels or pinches, automatic camera moves wait this long (s). */
const HANDS_OFF = 2.5
/** Follow view: distance behind the jeep and polar angle (from straight up) on entry. */
// High enough (about 47 degrees down) to look over the acacia canopies along the road.
const FOLLOW = { distance: 4.6, polar: 0.82 }

/** Shortest signed angle from a to b. */
const angleTo = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a))

export function CameraRig({ data }: { data: WorldData | null }) {
  const ref = useRef<CameraControlsImpl>(null)
  const view = useGame(s => s.view)
  const at = useGame(s => s.at)
  const dest = useGame(s => s.dest)
  const zoom = useGame(s => s.zoom)
  const shake = useGame(s => s.shake)
  const { camera } = useThree()
  const shakeT = useRef(9)
  /** Clock time until which the user owns the camera. */
  const userUntil = useRef(0)
  /** When the view last changed: its fly-in transition plays out before the follow loop takes over. */
  const viewSince = useRef(0)
  const tmp = useRef({ a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3() })

  useEffect(() => {
    const c = ref.current
    if (!c) return
    c.minDistance = 2.2
    c.maxDistance = 46
    c.minPolarAngle = 0.12
    c.maxPolarAngle = 1.28
    c.dollySpeed = 0.6
    c.smoothTime = 0.35
    c.setBoundary(new THREE.Box3(new THREE.Vector3(-11, -2, -8), new THREE.Vector3(11, 4, 8)))
    void c.setLookAt(HOME.pos.x, HOME.pos.y, HOME.pos.z, HOME.target.x, HOME.target.y, HOME.target.z, false)
    const hands = () => { userUntil.current = performance.now() / 1000 + HANDS_OFF }
    c.addEventListener('controlstart', hands)
    c.addEventListener('control', hands)
    return () => { c.removeEventListener('controlstart', hands); c.removeEventListener('control', hands) }
  }, [])

  // Balloon: high, slow drift over the whole board. Orbit: back to a 3/4 view.
  // Follow: drop in behind the jeep; from then on the frame loop keeps it there.
  useEffect(() => {
    const c = ref.current
    if (!c) return
    userUntil.current = 0
    viewSince.current = performance.now() / 1000
    if (view === 'balloon') void c.setLookAt(2, 27, 9.5, 0, -0.4, 0.3, true)
    if (view === 'orbit') void c.setLookAt(HOME.pos.x, HOME.pos.y, HOME.pos.z, HOME.target.x, HOME.target.y, HOME.target.z, true)
    if (view === 'follow') {
      const p = jeepState.position, f = tmp.current.a.copy(jeepState.forward).setY(0).normalize()
      const t = tmp.current.b.copy(p).setY(p.y + 0.25)
      const back = Math.sin(FOLLOW.polar) * FOLLOW.distance, up = Math.cos(FOLLOW.polar) * FOLLOW.distance
      const eye = tmp.current.c.copy(t).addScaledVector(f, -back).setY(t.y + up)
      void c.setLookAt(eye.x, eye.y, eye.z, t.x, t.y, t.z, true)
    }
  }, [view])

  // Arriving in orbit view: frame the stop's animal and the jeep together, from the side the camera
  // is already on, so the view turns as little as possible (not on first load: that shows the board).
  const lastAt = useRef(at)
  useEffect(() => {
    const c = ref.current
    if (!c || !data || dest || view !== 'orbit') return
    if (lastAt.current === at) return
    lastAt.current = at
    const poi = data.diorama.pois.get(at)
    const stopS = data.route.stops.get(at)
    if (!poi || stopS === undefined) return
    const stop = data.route.at(stopS, new THREE.Vector3())
    // The animal roams its plate: frame where it is now, not its spot.
    const animal = animalWhere.get(at) ?? poi.position
    const look = animal.clone().lerp(stop, 0.4).setY(Math.max(animal.y, stop.y) + 0.3)
    const dir = stop.clone().sub(animal).setY(0)
    const span = dir.length()
    if (span < 0.1) dir.set(-0.6, 0, 1)
    dir.normalize()
    // Two 3/4 views, 35 degrees either side of "behind the jeep"; take the one nearer the camera now.
    const now = c.getPosition(tmp.current.a)
    const dist = THREE.MathUtils.clamp(3.4 + span * 1.3, 4, 7.5)
    const polar = 0.95
    let best: THREE.Vector3 | null = null
    for (const turn of [-0.6, 0.6]) {
      const d = dir.clone().applyAxisAngle(THREE.Object3D.DEFAULT_UP, turn)
      const eye = look.clone().addScaledVector(d, Math.sin(polar) * dist).setY(look.y + Math.cos(polar) * dist)
      if (!best || eye.distanceToSquared(now) < best.distanceToSquared(now)) best = eye
    }
    void c.setLookAt(best!.x, best!.y, best!.z, look.x, look.y, look.z, true)
  }, [at, dest, data, view])

  useEffect(() => { if (zoom.tick) void ref.current?.dolly(zoom.delta, true) }, [zoom])
  useEffect(() => { if (shake) shakeT.current = 0 }, [shake])

  useFrame((_, rawDt) => {
    const c = ref.current
    if (!c) return
    const dt = Math.min(rawDt, 0.05)
    const st = jeepState
    const handsOff = performance.now() / 1000 > userUntil.current
    if (view === 'follow' && data && performance.now() / 1000 > viewSince.current + 0.8) {
      // The target rides on the jeep (a little ahead of it); camera-controls keeps the user's distance
      // and angle, so wheel, pinch and drag still work. While driving and hands-off, the camera swings
      // round behind the jeep along the shortest way.
      const fwd = tmp.current.a.copy(st.forward).setY(0).normalize()
      const want = tmp.current.b.copy(st.position).addScaledVector(fwd, st.moving ? 0.5 : 0).setY(st.position.y + 0.25)
      const t = c.getTarget(tmp.current.c)
      t.lerp(want, 1 - Math.exp(-dt * 6))
      void c.moveTo(t.x, t.y, t.z, false)
      if (st.moving && handsOff) {
        const behind = Math.atan2(-fwd.x, -fwd.z)
        const k = 1 - Math.exp(-dt * 2.2)
        void c.rotateTo(c.azimuthAngle + angleTo(c.azimuthAngle, behind) * k, c.polarAngle + (FOLLOW.polar - c.polarAngle) * k * 0.5, false)
      }
    } else if (view === 'orbit' && st.moving && handsOff) {
      // Slide the whole view with the jeep (same distance and angle), so it stays in frame while driving.
      const t = c.getTarget(tmp.current.a)
      t.lerp(tmp.current.b.copy(st.position).setY(st.position.y + 0.2), 1 - Math.exp(-dt * 1.8))
      void c.moveTo(t.x, t.y, t.z, false)
    } else if (view === 'balloon' && handsOff) {
      c.azimuthAngle += dt * 0.035
    }
    shakeT.current += dt
    const s = shakeT.current < 0.6 ? (1 - shakeT.current / 0.6) * 0.08 : 0
    void c.setFocalOffset(s * Math.sin(shakeT.current * 61), s * Math.sin(shakeT.current * 47 + 1), 0, false)
    camera.updateProjectionMatrix()
  })

  return <CameraControls ref={ref} makeDefault />
}
