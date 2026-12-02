import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { onEffect, type ActiveEffect } from './runtime'

const ringGeo = new THREE.RingGeometry(0.92, 1, 64)
const shellGeo = new THREE.SphereGeometry(1, 32, 16)
const bitGeo = new THREE.IcosahedronGeometry(1, 0)
const puffGeo = new THREE.IcosahedronGeometry(1, 1)
const now = () => performance.now() / 1000

function Rings({ fx, done, vertical = false }: { fx: ActiveEffect; done: () => void; vertical?: boolean }) {
  const count = fx.count ?? 3
  const life = fx.duration ?? 1.6
  const radius = fx.radius ?? 1.6
  const group = useRef<THREE.Group>(null)
  const mats = useMemo(() => Array.from({ length: count }, () => new THREE.MeshBasicMaterial({
    color: fx.color ?? '#f3d38a', transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
  })), [count, fx.color])
  useEffect(() => () => mats.forEach(m => m.dispose()), [mats])
  useFrame(() => {
    const t = now() - fx.born
    const g = group.current
    if (!g) return
    let alive = false
    g.children.forEach((c, i) => {
      const local = (t - i * life * 0.28) / life
      const m = mats[i]
      if (local < 0 || local > 1) { m.opacity = 0; if (local < 0) alive = true; return }
      alive = true
      const r = 0.15 + radius * (1 - (1 - local) ** 2)
      c.scale.setScalar(r)
      if (fx.kind === 'radar') c.position.y = local * (fx.height ?? 0.6)
      m.opacity = (1 - local) * 0.8
    })
    if (!alive) done()
  })
  return <group ref={group} position={fx.position}>
    {mats.map((m, i) => <mesh key={i} geometry={ringGeo} material={m} rotation-x={vertical ? 0 : -Math.PI / 2} renderOrder={5} />)}
  </group>
}

function Shell({ fx, done }: { fx: ActiveEffect; done: () => void }) {
  const life = fx.duration ?? 1.4
  const count = fx.count ?? 3
  const group = useRef<THREE.Group>(null)
  const mats = useMemo(() => Array.from({ length: count }, () => new THREE.MeshBasicMaterial({
    color: fx.color ?? '#f6c35c', transparent: true, opacity: 0, depthWrite: false, side: THREE.BackSide, toneMapped: false, blending: THREE.AdditiveBlending,
  })), [count, fx.color])
  useEffect(() => () => mats.forEach(m => m.dispose()), [mats])
  useFrame(() => {
    const t = now() - fx.born
    let alive = false
    group.current?.children.forEach((c, i) => {
      const local = (t - i * 0.22) / life
      if (local < 0) { alive = true; mats[i].opacity = 0; return }
      if (local > 1) { mats[i].opacity = 0; return }
      alive = true
      c.scale.setScalar(0.3 + (fx.radius ?? 3) * local)
      mats[i].opacity = 0.35 * (1 - local) ** 1.5
    })
    if (!alive) done()
  })
  return <group ref={group} position={fx.position}>
    {mats.map((m, i) => <mesh key={i} geometry={shellGeo} material={m} renderOrder={6} />)}
  </group>
}

interface Bit { p: THREE.Vector3; v: THREE.Vector3; s: number; spin: THREE.Vector3; delay: number }

function Burst({ fx, done }: { fx: ActiveEffect; done: () => void }) {
  const count = fx.count ?? 36
  const life = fx.duration ?? 1.4
  const mesh = useRef<THREE.InstancedMesh>(null)
  const smoke = fx.kind === 'smoke'
  const sparkle = fx.kind === 'sparkle'
  const mat = useMemo(() => new THREE.MeshStandardMaterial({
    color: fx.color ?? '#b88a5a', roughness: 0.9, transparent: true, opacity: smoke ? 0.55 : 1, depthWrite: !smoke,
    emissive: sparkle ? new THREE.Color(fx.color ?? '#ffd977') : new THREE.Color(0), emissiveIntensity: sparkle ? 1.6 : 0,
  }), [fx.color, smoke, sparkle])
  const bits = useMemo<Bit[]>(() => Array.from({ length: count }, (_, i) => {
    const a = Math.random() * Math.PI * 2
    const spread = fx.spread ?? 1
    const up = smoke ? 0.35 + Math.random() * 0.3 : sparkle ? 0.6 + Math.random() * 0.6 : 1.2 + Math.random() * 1.6
    const out = (smoke ? 0.15 : 0.6 + Math.random() * 1.2) * spread
    return {
      p: new THREE.Vector3((Math.random() - 0.5) * 0.2 * spread, Math.random() * 0.1, (Math.random() - 0.5) * 0.2 * spread),
      v: new THREE.Vector3(Math.cos(a) * out, up * (fx.speed ?? 1), Math.sin(a) * out),
      s: (fx.size ?? 0.045) * (0.6 + Math.random() * 0.8),
      spin: new THREE.Vector3(Math.random() * 6, Math.random() * 6, Math.random() * 6),
      delay: smoke || sparkle ? (i / count) * life * 0.5 : Math.random() * 0.08,
    }
  }), [count, fx.size, fx.speed, fx.spread, life, smoke, sparkle])
  const dummy = useMemo(() => new THREE.Object3D(), [])
  useEffect(() => () => mat.dispose(), [mat])
  useFrame((_, dt) => {
    const m = mesh.current
    if (!m) return
    const t = now() - fx.born
    if (t > life * 1.5) { done(); return }
    const g = fx.gravity ?? (smoke || sparkle ? -0.15 : 4.2)
    bits.forEach((b, i) => {
      const local = t - b.delay
      if (local < 0) { dummy.scale.setScalar(0); dummy.updateMatrix(); m.setMatrixAt(i, dummy.matrix); return }
      const k = Math.min(1, local / life)
      b.v.y -= g * dt
      b.v.multiplyScalar(smoke ? 0.985 : 0.992)
      b.p.addScaledVector(b.v, dt)
      if (!smoke && !sparkle && b.p.y < 0) { b.p.y = 0; b.v.set(b.v.x * 0.3, 0, b.v.z * 0.3) }
      dummy.position.copy(b.p)
      dummy.rotation.set(b.spin.x * local, b.spin.y * local, b.spin.z * local)
      const scale = smoke ? b.s * (1 + k * 4) * (1 - k) : sparkle ? b.s * Math.sin(Math.PI * k) * (1.2 + 0.4 * Math.sin(local * 20)) : b.s * (1 - k ** 3)
      dummy.scale.setScalar(Math.max(0, scale))
      dummy.updateMatrix()
      m.setMatrixAt(i, dummy.matrix)
    })
    m.instanceMatrix.needsUpdate = true
    if (smoke) mat.opacity = 0.55 * (1 - Math.min(1, t / (life * 1.4)))
  })
  return <instancedMesh ref={mesh} args={[smoke ? puffGeo : bitGeo, mat, count]} position={fx.position} frustumCulled={false} castShadow={!smoke && !sparkle} />
}

function Rain({ fx, done }: { fx: ActiveEffect; done: () => void }) {
  const count = fx.count ?? 260
  const radius = fx.radius ?? 1.6
  const height = fx.height ?? 3.2
  const life = fx.duration ?? 3.2
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 6), 3).setUsage(THREE.DynamicDrawUsage))
    return g
  }, [count])
  const seeds = useMemo(() => Array.from({ length: count }, () => ({ a: Math.random() * Math.PI * 2, r: Math.sqrt(Math.random()) * radius, o: Math.random() })), [count, radius])
  const mat = useMemo(() => new THREE.LineBasicMaterial({ color: fx.color ?? '#9fc3d6', transparent: true, opacity: 0.7, depthWrite: false }), [fx.color])
  useEffect(() => () => { geo.dispose(); mat.dispose() }, [geo, mat])
  useFrame(() => {
    const t = now() - fx.born
    if (t > life) { done(); return }
    const a = geo.getAttribute('position') as THREE.BufferAttribute
    seeds.forEach((s, i) => {
      const y = height * (1 - ((s.o + t * 1.7) % 1))
      const x = Math.cos(s.a) * s.r, z = Math.sin(s.a) * s.r
      a.setXYZ(i * 2, x, y, z); a.setXYZ(i * 2 + 1, x + 0.01, y + 0.22, z)
    })
    a.needsUpdate = true
    mat.opacity = 0.7 * Math.min(1, t * 3, (life - t) * 2)
  })
  return <lineSegments geometry={geo} material={mat} position={fx.position} frustumCulled={false} />
}

function Eyes({ fx, done }: { fx: ActiveEffect; done: () => void }) {
  const life = fx.duration ?? 4
  const group = useRef<THREE.Group>(null)
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ color: '#f6f08a', toneMapped: false, transparent: true }), [])
  useEffect(() => () => mat.dispose(), [mat])
  useFrame(() => {
    const t = now() - fx.born
    if (t > life) { done(); return }
    const blink = Math.sin(t * 2.3) > 0.97 ? 0.1 : 1
    mat.opacity = Math.min(1, t * 2, (life - t) * 2)
    group.current?.scale.set(1, blink, 1)
  })
  return <group ref={group} position={fx.position}>
    <mesh position={[-0.045, 0, 0]} material={mat}><sphereGeometry args={[0.022, 12, 8]} /></mesh>
    <mesh position={[0.045, 0, 0]} material={mat}><sphereGeometry args={[0.022, 12, 8]} /></mesh>
    <pointLight color="#f6f08a" intensity={0.6} distance={1.2} />
  </group>
}

export function Effects() {
  const [list, setList] = useState<ActiveEffect[]>([])
  useEffect(() => onEffect(fx => setList(l => [...l.slice(-40), fx])), [])
  const remove = (id: number) => setList(l => l.filter(f => f.id !== id))
  return <>
    {list.map(fx => {
      const done = () => remove(fx.id)
      switch (fx.kind) {
        case 'ring': case 'ripple': case 'radar': return <Rings key={fx.id} fx={fx} done={done} />
        case 'pulse': return <Shell key={fx.id} fx={fx} done={done} />
        case 'rain': return <Rain key={fx.id} fx={fx} done={done} />
        case 'eyes': return <Eyes key={fx.id} fx={fx} done={done} />
        default: return <Burst key={fx.id} fx={fx} done={done} />
      }
    })}
  </>
}
