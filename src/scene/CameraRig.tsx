import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { CameraControls } from '@react-three/drei'
import * as THREE from 'three'
import type CameraControlsImpl from 'camera-controls'
import { jeepState } from './runtime'
import { useGame } from '../store/game'
import type { WorldData } from './World'

const HOME = { pos: new THREE.Vector3(-15.5, 15.5, 22.5), target: new THREE.Vector3(0.4, -0.6, 0.6) }

export function CameraRig({ data }: { data: WorldData | null }) {
  const ref = useRef<CameraControlsImpl>(null)
  const view = useGame(s => s.view)
  const at = useGame(s => s.at)
  const dest = useGame(s => s.dest)
  const zoom = useGame(s => s.zoom)
  const shake = useGame(s => s.shake)
  const { camera } = useThree()
  const follow = useRef({ pos: new THREE.Vector3(), tgt: new THREE.Vector3(), ready: false })
  const shakeT = useRef(9)
  const tmp = useRef({ a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3() })

  useEffect(() => {
    const c = ref.current
    if (!c) return
    c.minDistance = 3.5
    c.maxDistance = 46
    c.minPolarAngle = 0.12
    c.maxPolarAngle = 1.28
    c.dollySpeed = 0.6
    c.smoothTime = 0.35
    c.setBoundary(new THREE.Box3(new THREE.Vector3(-11, -2, -8), new THREE.Vector3(11, 4, 8)))
    void c.setLookAt(HOME.pos.x, HOME.pos.y, HOME.pos.z, HOME.target.x, HOME.target.y, HOME.target.z, false)
  }, [])

  // Balloon: high, slow drift over the whole board. Orbit: back to a 3/4 view.
  useEffect(() => {
    const c = ref.current
    if (!c) return
    follow.current.ready = false
    if (view === 'balloon') void c.setLookAt(2, 27, 9.5, 0, -0.4, 0.3, true)
    if (view === 'orbit') void c.setLookAt(HOME.pos.x, HOME.pos.y, HOME.pos.z, HOME.target.x, HOME.target.y, HOME.target.z, true)
  }, [view])

  // Arriving in orbit view: frame the stop's animal (not on first load, which shows the whole board).
  const lastAt = useRef(at)
  useEffect(() => {
    const c = ref.current
    if (!c || !data || dest || view !== 'orbit') return
    if (lastAt.current === at) return
    lastAt.current = at
    const poi = data.diorama.pois.get(at)
    const stopS = data.route.stops.get(at)
    if (!poi || stopS === undefined) return
    const stop = data.route.at(stopS, tmp.current.a.clone())
    const look = poi.position.clone().lerp(stop, 0.35).setY(poi.position.y + 0.35)
    const dir = stop.clone().sub(poi.position).setY(0)
    if (dir.lengthSq() < 0.01) dir.set(-0.6, 0, 1)
    dir.normalize()
    const eye = look.clone().addScaledVector(dir, 4.6).add(new THREE.Vector3(-1.2, 3.1, 1.8))
    void c.setLookAt(eye.x, eye.y, eye.z, look.x, look.y, look.z, true)
  }, [at, dest, data, view])

  useEffect(() => { if (zoom.tick) void ref.current?.dolly(zoom.delta, true) }, [zoom])
  useEffect(() => { if (shake) shakeT.current = 0 }, [shake])

  useFrame((_, rawDt) => {
    const c = ref.current
    if (!c) return
    const dt = Math.min(rawDt, 0.05)
    const st = jeepState
    if (view === 'follow' && data) {
      const f = follow.current
      const fwd = tmp.current.a.copy(st.forward).setY(0).normalize()
      const want = tmp.current.b.copy(st.position).addScaledVector(fwd, -3.4).add(new THREE.Vector3(0.7, 1.9, 0))
      const look = tmp.current.c.copy(st.position).addScaledVector(fwd, 1.4).setY(st.position.y + 0.25)
      if (!f.ready) { f.pos.copy(want); f.tgt.copy(look); f.ready = true }
      const k = 1 - Math.exp(-dt * 3.2)
      f.pos.lerp(want, k)
      f.tgt.lerp(look, k)
      void c.setLookAt(f.pos.x, f.pos.y, f.pos.z, f.tgt.x, f.tgt.y, f.tgt.z, false)
    } else if (view === 'orbit' && st.moving) {
      // Keep the jeep in frame while it drives.
      const t = c.getTarget(tmp.current.a)
      t.lerp(tmp.current.b.copy(st.position).setY(st.position.y + 0.2), 1 - Math.exp(-dt * 1.6))
      void c.setTarget(t.x, t.y, t.z, false)
    } else if (view === 'balloon') {
      c.azimuthAngle += dt * 0.035
    }
    shakeT.current += dt
    const s = shakeT.current < 0.6 ? (1 - shakeT.current / 0.6) * 0.08 : 0
    void c.setFocalOffset(s * Math.sin(shakeT.current * 61), s * Math.sin(shakeT.current * 47 + 1), 0, false)
    camera.updateProjectionMatrix()
  })

  return <CameraControls ref={ref} makeDefault />
}
