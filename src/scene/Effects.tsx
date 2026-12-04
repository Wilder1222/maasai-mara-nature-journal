import { useEffect, useMemo, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { onEffect, type ActiveEffect } from './runtime'

const ringGeo = new THREE.RingGeometry(0.92, 1, 64)
const shellGeo = new THREE.SphereGeometry(1, 32, 16)
const bitGeo = new THREE.IcosahedronGeometry(1, 0)
const puffGeo = new THREE.IcosahedronGeometry(1, 1)
const eyeGeo = new THREE.SphereGeometry(0.022, 12, 8)
const haloGeo = new THREE.SphereGeometry(0.06, 12, 8)
const now = () => performance.now() / 1000

/** Parts an effect object holds; an effect uses the first `count` of them. */
const MAX = { rings: 5, shells: 4, bits: 96, rain: 260 }
const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0)

/**
 * Effect objects are pooled by kind and reused. The renderer prepares every new object for drawing (shader
 * nodes and, for instanced meshes, a shader of their own), about 250 ms each on the WebGL2 backend and up to
 * 75 ms on WebGPU, so a fire's smoke or a sprint's dust would stall the frame each time. Colour and part count
 * change on reuse (uniform values and draw counts, nothing to rebuild). A few of each kind are built at start and
 * parked, hidden, in the scene, so the pipeline precompile behind the loading veil covers them too (PREWARM).
 */
const MAKE = {
  ring: () => {
    const g = new THREE.Group()
    for (let i = 0; i < MAX.rings; i++) {
      const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }))
      m.rotation.x = -Math.PI / 2
      m.renderOrder = 5
      g.add(m)
    }
    return g
  },
  shell: () => {
    const g = new THREE.Group()
    for (let i = 0; i < MAX.shells; i++) {
      const m = new THREE.Mesh(shellGeo, new THREE.MeshBasicMaterial({
        transparent: true, opacity: 0, depthWrite: false, side: THREE.BackSide, toneMapped: false, blending: THREE.AdditiveBlending,
      }))
      m.renderOrder = 6
      g.add(m)
    }
    return g
  },
  // Bits cast no shadow: they are tiny, and a caster costs a second draw in the shadow pass.
  bits: () => bitsMesh(false, false),
  smoke: () => bitsMesh(true, false),
  sparkle: () => bitsMesh(false, true),
  rain: () => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX.rain * 6), 3).setUsage(THREE.DynamicDrawUsage))
    const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }))
    l.frustumCulled = false
    return l
  },
  eyes: () => {
    const eye = new THREE.MeshBasicMaterial({ color: '#f6f08a', toneMapped: false, transparent: true, opacity: 0 })
    const halo = new THREE.MeshBasicMaterial({ color: '#f6e07a', toneMapped: false, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })
    const g = new THREE.Group()
    for (const x of [-0.045, 0.045]) {
      const e = new THREE.Mesh(eyeGeo, eye)
      const h = new THREE.Mesh(haloGeo, halo)
      e.position.x = h.position.x = x
      h.renderOrder = 6
      g.add(e, h)
    }
    g.userData = { eye, halo }
    return g
  },
} satisfies Record<string, () => THREE.Object3D>
type PoolKind = keyof typeof MAKE

function bitsMesh(smoke: boolean, sparkle: boolean) {
  const mat = new THREE.MeshStandardMaterial({
    roughness: 0.9, transparent: true, opacity: smoke ? 0.55 : 1, depthWrite: !smoke, emissiveIntensity: sparkle ? 1.6 : 0,
  })
  const m = new THREE.InstancedMesh(smoke ? puffGeo : bitGeo, mat, MAX.bits)
  m.frustumCulled = false
  return m
}

/** How many of each kind are built at start (the most that usually run at once: a fire's smoke overlaps 3-4). */
const PREWARM: Record<PoolKind, number> = { ring: 2, shell: 1, bits: 4, smoke: 4, sparkle: 2, rain: 1, eyes: 1 }
const pool = new Map<PoolKind, THREE.Object3D[]>()

function usePooled<T extends THREE.Object3D>(kind: PoolKind, reset: (o: T) => void): T {
  const obj = useMemo(() => {
    const o = (pool.get(kind)?.pop() as T | undefined) ?? (MAKE[kind]() as unknown as T)
    o.removeFromParent()
    o.visible = true
    reset(o)
    return o
  }, [kind]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {
    const free = pool.get(kind) ?? []
    pool.set(kind, free)
    free.push(obj)
  }, [kind, obj])
  return obj
}
const matOf = (o: THREE.Object3D) => (o as THREE.Mesh).material as THREE.MeshBasicMaterial

function Rings({ fx, done }: { fx: ActiveEffect; done: () => void }) {
  const count = Math.min(MAX.rings, fx.count ?? 3)
  const life = fx.duration ?? 1.6
  const radius = fx.radius ?? 1.6
  const color = fx.color ?? '#f3d38a'
  const group = usePooled<THREE.Group>('ring', g => g.children.forEach((c, i) => {
    matOf(c).color.set(color); matOf(c).opacity = 0; c.position.y = 0; c.scale.setScalar(0.15); c.visible = i < count
  }))
  useFrame(() => {
    const t = now() - fx.born
    let alive = false
    for (let i = 0; i < count; i++) {
      const c = group.children[i]
      const local = (t - i * life * 0.28) / life
      const m = matOf(c)
      if (local < 0 || local > 1) { m.opacity = 0; if (local < 0) alive = true; continue }
      alive = true
      c.scale.setScalar(0.15 + radius * (1 - (1 - local) ** 2))
      if (fx.kind === 'radar') c.position.y = local * (fx.height ?? 0.6)
      m.opacity = (1 - local) * 0.8
    }
    if (!alive) done()
  })
  return <primitive object={group} position={fx.position} />
}

function Shell({ fx, done }: { fx: ActiveEffect; done: () => void }) {
  const life = fx.duration ?? 1.4
  const count = Math.min(MAX.shells, fx.count ?? 3)
  const color = fx.color ?? '#f6c35c'
  const group = usePooled<THREE.Group>('shell', g => g.children.forEach((c, i) => {
    matOf(c).color.set(color); matOf(c).opacity = 0; c.scale.setScalar(0.3); c.visible = i < count
  }))
  useFrame(() => {
    const t = now() - fx.born
    let alive = false
    for (let i = 0; i < count; i++) {
      const c = group.children[i]
      const local = (t - i * 0.22) / life
      const m = matOf(c)
      if (local < 0) { alive = true; m.opacity = 0; continue }
      if (local > 1) { m.opacity = 0; continue }
      alive = true
      c.scale.setScalar(0.3 + (fx.radius ?? 3) * local)
      m.opacity = 0.35 * (1 - local) ** 1.5
    }
    if (!alive) done()
  })
  return <primitive object={group} position={fx.position} />
}

interface Bit { p: THREE.Vector3; v: THREE.Vector3; s: number; spin: THREE.Vector3; delay: number; out: boolean }

/**
 * Bits, smoke puffs and sparkles. With `follow` and `emit` it is a trail: bit i leaves at i/count * emit seconds
 * from where the followed object is at that moment (in world space; the mesh then sits at the origin).
 */
function Burst({ fx, done }: { fx: ActiveEffect; done: () => void }) {
  const count = Math.min(MAX.bits, fx.count ?? 36)
  const life = fx.duration ?? 1.4
  const smoke = fx.kind === 'smoke'
  const sparkle = fx.kind === 'sparkle'
  const trail = !!fx.follow && (fx.emit ?? 0) > 0
  const span = trail ? fx.emit! : 0
  const color = fx.color ?? '#b88a5a'
  const mesh = usePooled<THREE.InstancedMesh>(smoke ? 'smoke' : sparkle ? 'sparkle' : 'bits', m => {
    const mat = m.material as THREE.MeshStandardMaterial
    mat.color.set(color)
    mat.emissive.set(sparkle ? color : '#000000')
    if (smoke) mat.opacity = 0.55
    m.count = count
    for (let i = 0; i < count; i++) m.setMatrixAt(i, HIDDEN)
    m.instanceMatrix.needsUpdate = true
  })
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
      delay: trail ? (i / count) * span : smoke || sparkle ? (i / count) * life * 0.5 : Math.random() * 0.08,
      out: false,
    }
  }), [count, fx.size, fx.speed, fx.spread, life, smoke, sparkle, trail, span])
  const dummy = useMemo(() => new THREE.Object3D(), [])
  const at = useMemo(() => new THREE.Vector3(), [])
  const ground = trail ? fx.position.y : 0
  useFrame((_, dt) => {
    const t = now() - fx.born
    if (t > span + life * 1.5) { done(); return }
    const g = fx.gravity ?? (smoke || sparkle ? -0.15 : 4.2)
    bits.forEach((b, i) => {
      const local = t - b.delay
      if (local < 0) { mesh.setMatrixAt(i, HIDDEN); return }
      if (trail && !b.out) {
        // Leaves now, from the followed object's feet.
        b.out = true
        fx.follow!.getWorldPosition(at)
        b.p.add(at.setY(ground))
      }
      const k = Math.min(1, local / life)
      b.v.y -= g * dt
      b.v.multiplyScalar(smoke ? 0.985 : 0.992)
      b.p.addScaledVector(b.v, dt)
      if (!smoke && !sparkle && b.p.y < ground) { b.p.y = ground; b.v.set(b.v.x * 0.3, 0, b.v.z * 0.3) }
      dummy.position.copy(b.p)
      dummy.rotation.set(b.spin.x * local, b.spin.y * local, b.spin.z * local)
      const scale = smoke ? b.s * (1 + k * 4) * (1 - k) : sparkle ? b.s * Math.sin(Math.PI * k) * (1.2 + 0.4 * Math.sin(local * 20)) : b.s * (1 - k ** 3)
      dummy.scale.setScalar(Math.max(0, scale))
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
    })
    mesh.instanceMatrix.needsUpdate = true
    if (smoke) (mesh.material as THREE.MeshStandardMaterial).opacity = 0.55 * (1 - Math.min(1, t / (life * 1.4)))
  })
  return <primitive object={mesh} position={trail ? [0, 0, 0] : fx.position} />
}

function Rain({ fx, done }: { fx: ActiveEffect; done: () => void }) {
  const count = Math.min(MAX.rain, fx.count ?? 260)
  const radius = fx.radius ?? 1.6
  const height = fx.height ?? 3.2
  const life = fx.duration ?? 3.2
  const color = fx.color ?? '#9fc3d6'
  const lines = usePooled<THREE.LineSegments>('rain', l => {
    const m = l.material as THREE.LineBasicMaterial
    m.color.set(color)
    m.opacity = 0
    l.geometry.setDrawRange(0, count * 2)
  })
  const seeds = useMemo(() => Array.from({ length: count }, () => ({ a: Math.random() * Math.PI * 2, r: Math.sqrt(Math.random()) * radius, o: Math.random() })), [count, radius])
  useFrame(() => {
    const t = now() - fx.born
    if (t > life) { done(); return }
    const a = lines.geometry.getAttribute('position') as THREE.BufferAttribute
    seeds.forEach((s, i) => {
      const y = height * (1 - ((s.o + t * 1.7) % 1))
      const x = Math.cos(s.a) * s.r, z = Math.sin(s.a) * s.r
      a.setXYZ(i * 2, x, y, z)
      a.setXYZ(i * 2 + 1, x + 0.01, y + 0.22, z)
    })
    a.needsUpdate = true
    ;(lines.material as THREE.LineBasicMaterial).opacity = 0.7 * Math.min(1, t * 3, (life - t) * 2)
  })
  return <primitive object={lines} position={fx.position} />
}

/**
 * The leopard's eyes in the canopy: two glowing dots with a soft additive halo. No light: adding or removing a
 * light changes every lit material's shader, and the renderer then rebuilds all pipelines (a freeze of seconds).
 */
function Eyes({ fx, done }: { fx: ActiveEffect; done: () => void }) {
  const life = fx.duration ?? 4
  const group = usePooled<THREE.Group>('eyes', g => { g.userData.eye.opacity = 0; g.userData.halo.opacity = 0; g.scale.set(1, 1, 1) })
  useFrame(() => {
    const t = now() - fx.born
    if (t > life) { done(); return }
    const blink = Math.sin(t * 2.3) > 0.97 ? 0.1 : 1
    const { eye, halo } = group.userData as { eye: THREE.MeshBasicMaterial; halo: THREE.MeshBasicMaterial }
    eye.opacity = Math.min(1, t * 2, (life - t) * 2)
    halo.opacity = 0.22 * eye.opacity * blink
    group.scale.set(1, blink, 1)
  })
  return <primitive object={group} position={fx.position} />
}

/** Builds the prewarm set and parks it, hidden, in the scene (taken out again on first use). */
function usePrewarm() {
  const scene = useThree(s => s.scene)
  useEffect(() => {
    const parked: THREE.Object3D[] = []
    for (const kind of Object.keys(PREWARM) as PoolKind[]) {
      const free = pool.get(kind) ?? []
      pool.set(kind, free)
      for (let i = free.length; i < PREWARM[kind]; i++) {
        const o = MAKE[kind]()
        o.visible = false
        o.name = `fx_pool_${kind}`
        scene.add(o)
        free.push(o)
        parked.push(o)
      }
    }
    return () => { parked.forEach(o => { if (o.parent === scene) scene.remove(o) }) }
  }, [scene])
}

export function Effects() {
  usePrewarm()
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
