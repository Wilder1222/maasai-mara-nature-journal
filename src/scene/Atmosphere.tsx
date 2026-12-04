import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { PMREMGenerator, type WebGPURenderer } from 'three/webgpu'
import type { Period } from '../store/game'
import { FLAME, WIND } from './gpu/materials'
import { useQuality } from './quality'
import { LOOK, NIGHT_LIGHTS } from './look'
import { FlameCard } from './Flames'

interface Look {
  top: string; bottom: string; fog: string
  sun: string; sunPower: number; sunDir: [number, number, number]
  sky: string; ground: string; hemi: number; env: number
  fill: string; fillPower: number
  /** Wind strength for grass, reeds and canopies (1 = midday breeze). */
  wind: number
  /** Backdrop brightness (linear multiplier on top/bottom); day looks lift it to the art's cream backdrop. */
  backdrop?: number
  /** Emission of the props' night lights (look.ts NIGHT_LIGHTS) and brightness of the shader flames. */
  lights: number
  flame: number
}

export const LOOKS: Record<Period, Look> = {
  // Day backdrops: #ffe6be x2 shows as rgb(241,225,203) after AgX and the grade; the art's backdrop is rgb(240,224,199).
  morning: { top: '#f3dcc0', bottom: '#ffe6be', backdrop: 2, fog: '#efe3d2', sun: '#ffd9ad', sunPower: 3.0, sunDir: [14, 11, 9], sky: '#fff1dc', ground: '#a08a68', hemi: 0.9, env: 0.55, fill: '#bcd2ff', fillPower: 0.35, wind: 0.75, lights: 0, flame: 2.2 },
  noon: { top: '#e9efe9', bottom: '#ffe6be', backdrop: 2, fog: '#f1ede2', sun: '#fff4dc', sunPower: 3.4, sunDir: [4, 22, 6], sky: '#f7f6ee', ground: '#b3a07c', hemi: 1.0, env: 0.7, fill: '#cfe0ff', fillPower: 0.3, wind: 1.0, lights: 0, flame: 2.1 },
  dusk: { top: '#d99a7c', bottom: '#f1cfae', fog: '#e7bf9f', sun: '#ff9a57', sunPower: 3.1, sunDir: [-15, 6.5, -4], sky: '#ffc59a', ground: '#7b5a52', hemi: 0.75, env: 0.45, fill: '#8f8fd8', fillPower: 0.45, wind: 1.25, lights: 0.8, flame: 2.4 },
  night: { top: '#101828', bottom: '#2a3550', fog: '#1f2a40', sun: '#b9ccff', sunPower: 0.75, sunDir: [-8, 16, -10], sky: '#5c6f9c', ground: '#2c2c3a', hemi: 0.55, env: 0.18, fill: '#6f80c8', fillPower: 0.25, wind: 0.45, lights: 2.0, flame: 2.6 },
}

function Backdrop({ look }: { look: Look }) {
  const geo = useMemo(() => new THREE.SphereGeometry(120, 32, 16), [])
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }), [])
  useEffect(() => {
    const pos = geo.getAttribute('position')
    const colors = new Float32Array(pos.count * 3)
    const top = new THREE.Color(look.top), bottom = new THREE.Color(LOOK.backdropColor ?? look.bottom), c = new THREE.Color()
    for (let i = 0; i < pos.count; i++) {
      const h = THREE.MathUtils.clamp(pos.getY(i) / 120, -1, 1)
      c.copy(bottom).lerp(top, THREE.MathUtils.smoothstep(h, -0.05, 0.75)).multiplyScalar(LOOK.backdrop * (look.backdrop ?? 1))
      c.toArray(colors, i * 3)
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  }, [geo, look])
  useEffect(() => () => { geo.dispose(); mat.dispose() }, [geo, mat])
  return <mesh geometry={geo} material={mat} renderOrder={-10} />
}

/** Stars as tiny instanced meshes: WebGPU draws points one pixel wide, whatever their size. */
function Stars() {
  const n = 420
  const mesh = useRef<THREE.InstancedMesh>(null)
  // About 2.5 px across at 100 units, like the old 0.55-unit points.
  const geo = useMemo(() => new THREE.IcosahedronGeometry(0.09, 0), [])
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ color: '#fff4d8', fog: false, transparent: true, opacity: 0.9, depthWrite: false }), [])
  useEffect(() => {
    const m = mesh.current
    if (!m) return
    const o = new THREE.Object3D()
    for (let i = 0; i < n; i++) {
      const u = 0.12 + 0.86 * Math.random(), a = Math.random() * Math.PI * 2, r = 100
      o.position.set(r * Math.sqrt(1 - u * u) * Math.cos(a), r * u, r * Math.sqrt(1 - u * u) * Math.sin(a))
      o.scale.setScalar(0.5 + Math.random())
      o.updateMatrix()
      m.setMatrixAt(i, o.matrix)
    }
    m.instanceMatrix.needsUpdate = true
  }, [])
  useFrame(({ clock }) => { mat.opacity = 0.75 + 0.2 * Math.sin(clock.elapsedTime * 1.3) })
  useEffect(() => () => { geo.dispose(); mat.dispose() }, [geo, mat])
  return <instancedMesh ref={mesh} args={[geo, mat, n]} frustumCulled={false} />
}

function Fireflies({ bounds }: { bounds: THREE.Box3 }) {
  const n = 70
  const mesh = useRef<THREE.InstancedMesh>(null)
  const seeds = useMemo(() => Array.from({ length: n }, () => ({
    x: THREE.MathUtils.lerp(bounds.min.x, bounds.max.x, Math.random()),
    z: THREE.MathUtils.lerp(bounds.min.z, bounds.max.z, Math.random()),
    p: Math.random() * 10,
  })), [bounds])
  const dummy = useMemo(() => new THREE.Object3D(), [])
  const top = bounds.max.y
  useFrame(({ clock }) => {
    const t = clock.elapsedTime, m = mesh.current
    if (!m) return
    seeds.forEach((s, i) => {
      dummy.position.set(s.x + Math.sin(t * 0.3 + s.p) * 0.6, top - 0.2 + 0.35 + 0.25 * Math.sin(t * 0.8 + s.p * 2), s.z + Math.cos(t * 0.25 + s.p) * 0.6)
      dummy.scale.setScalar(0.018 * (0.4 + 0.6 * Math.max(0, Math.sin(t * 2 + s.p * 3))))
      dummy.updateMatrix(); m.setMatrixAt(i, dummy.matrix)
    })
    m.instanceMatrix.needsUpdate = true
  })
  return <instancedMesh ref={mesh} args={[undefined, undefined, n]} frustumCulled={false}>
    <sphereGeometry args={[1, 8, 6]} />
    <meshBasicMaterial color="#efff9a" toneMapped={false} />
  </instancedMesh>
}

function Campfire({ at, night }: { at: THREE.Vector3; night: boolean }) {
  const light = useRef<THREE.PointLight>(null)
  const flames = useRef<THREE.Group>(null)
  useFrame(({ clock }) => {
    const t = clock.elapsedTime
    if (light.current) light.current.intensity = (night ? 5 : 1.4) * (1 + 0.12 * Math.sin(t * 13) + 0.08 * Math.sin(t * 7.3))
    flames.current?.children.forEach((c, i) => { c.scale.set(1, 0.85 + 0.22 * Math.sin(t * (7 + i * 2.3) + i), 1) })
  })
  // Shader flames (Flames.tsx) on the ash mound that closes the hearth of the Hyper3D campfire.
  return <group position={at}>
    <group ref={flames} position-y={0.02}>
      <group><FlameCard width={0.36} height={0.58} seed={0} /></group>
      <group position={[0.06, 0, 0.035]}><FlameCard width={0.2} height={0.34} seed={1} /></group>
      <group position={[-0.06, 0, -0.03]}><FlameCard width={0.18} height={0.3} seed={2} /></group>
    </group>
    <pointLight ref={light} position-y={0.7} color="#ff9440" distance={3.2} decay={1.6} />
  </group>
}

export function Atmosphere({ period, bounds, campfire }: { period: Period; bounds: THREE.Box3 | null; campfire: THREE.Vector3 | null }) {
  const look = LOOKS[period]
  const { scene, gl } = useThree()
  const sun = useRef<THREE.DirectionalLight>(null)
  const hemi = useRef<THREE.HemisphereLight>(null)
  const fill = useRef<THREE.DirectionalLight>(null)
  const target = useRef({ look })
  target.current.look = look
  const glow = useRef(look.lights)

  useEffect(() => {
    const pmrem = new PMREMGenerator(gl as unknown as WebGPURenderer)
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environment = env
    return () => { scene.environment = null; env.dispose(); pmrem.dispose() }
  }, [gl, scene])

  useEffect(() => {
    scene.fog = new THREE.Fog(look.fog, 45, 120)
  }, [scene, look.fog])

  // The sun's shadow map: every frame, or every 2nd frame in the 'lite' tier (it is a second render of every
  // caster). Debug: ?debug&shadowrate=N.
  const lite = useQuality(s => s.quality === 'lite')
  const shadowRate = useMemo(() => {
    const q = new URLSearchParams(location.search)
    return q.has('debug') && q.get('shadowrate') ? Math.max(1, Number(q.get('shadowrate'))) : lite ? 2 : 1
  }, [lite])
  const frame = useRef(0)
  useFrame(() => {
    const s = sun.current?.shadow
    if (!s) return
    s.autoUpdate = shadowRate <= 1
    if (shadowRate > 1 && frame.current++ % shadowRate === 0) s.needsUpdate = true
  })

  // Ease light colours and directions when the period changes.
  const tmp = useMemo(() => ({ c: new THREE.Color(), v: new THREE.Vector3() }), [])
  useFrame((_, dt) => {
    const k = 1 - Math.exp(-dt * 2.5)
    const l = target.current.look
    if (sun.current) {
      sun.current.color.lerp(tmp.c.set(l.sun), k)
      sun.current.intensity += (l.sunPower * LOOK.sun - sun.current.intensity) * k
      sun.current.position.lerp(tmp.v.set(...l.sunDir), k)
    }
    if (hemi.current) {
      hemi.current.color.lerp(tmp.c.set(l.sky), k)
      hemi.current.groundColor.lerp(tmp.c.set(l.ground), k)
      hemi.current.intensity += (l.hemi * LOOK.hemi - hemi.current.intensity) * k
    }
    if (fill.current) {
      fill.current.color.lerp(tmp.c.set(l.fill), k)
      fill.current.intensity += (l.fillPower * LOOK.fill - fill.current.intensity) * k
    }
    scene.environmentIntensity += (l.env * LOOK.env - scene.environmentIntensity) * k
    WIND.strength.value += (l.wind - WIND.strength.value) * k
    FLAME.glow.value += (l.flame - FLAME.glow.value) * k
    glow.current += (l.lights - glow.current) * k
    // Embers glow whenever the campfire burns; windows, lamps and the burner only after dusk.
    for (const m of NIGHT_LIGHTS) m.emissiveIntensity = /fire/i.test(m.name) ? Math.max(glow.current, 0.7) : glow.current
  })

  const night = period === 'night'
  // Lights get their first values once; later periods are eased in useFrame.
  const first = useRef(look).current
  return <>
    <Backdrop look={look} />
    <hemisphereLight ref={hemi} args={[first.sky, first.ground, first.hemi * LOOK.hemi]} />
    <directionalLight ref={sun} position={first.sunDir} color={first.sun} intensity={first.sunPower * LOOK.sun} castShadow
      shadow-mapSize={[2048, 2048]} shadow-camera-left={-14} shadow-camera-right={14} shadow-camera-top={14} shadow-camera-bottom={-14}
      shadow-camera-near={1} shadow-camera-far={70} shadow-bias={-0.0004} shadow-normalBias={0.03} />
    <directionalLight ref={fill} position={[-10, 6, 12]} color={first.fill} intensity={first.fillPower * LOOK.fill} />
    {night && <Stars />}
    {night && bounds && <Fireflies bounds={bounds} />}
    {campfire && <Campfire at={campfire} night={night || period === 'dusk'} />}
  </>
}
