import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import type { HazardNode } from './parse'
import { afterFirstScreen, spawnEffect } from './runtime'
import { repairModel } from './board'
import { useGame } from '../store/game'
import { FlameCard } from './Flames'
import { EcoPainter, ecoOn, ecoState } from './eco'

const easeOutBack = (x: number) => 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2

function partsOf(o: THREE.Object3D) {
  const canopy: THREE.Object3D[] = [], trunk: THREE.Object3D[] = [], stump: THREE.Object3D[] = []
  o.traverse(c => {
    if (c === o) return
    if (/stump/i.test(c.name)) stump.push(c)
    else if (/canopy|leaf|leaves|crown|foliage/i.test(c.name)) canopy.push(c)
    else if (/trunk|stem|bark|branch/i.test(c.name)) trunk.push(c)
  })
  stump.forEach(s => { s.visible = false })
  return { canopy, trunk, stump }
}

/**
 * A single-mesh tree with a stump model (props/stump.glb): felled -> the tree hides and a stump stands at its base;
 * replanted -> the stump goes, a sapling (the same tree at a fifth of its size) sprouts and grows back to full.
 */
function ModelTreeFX({ h, damaged, stump }: { h: HazardNode; damaged: boolean; stump: THREE.Object3D }) {
  const o = h.object
  const base = useMemo(() => ({ scale: o.scale.clone(), rot: o.rotation.clone() }), [o])
  const stand = useMemo(() => {
    const s = stump.clone(true)
    s.traverse(c => { const m = c as THREE.Mesh; if (m.isMesh) { m.castShadow = true; m.receiveShadow = true } })
    const box = new THREE.Box3().setFromObject(s)
    const size = box.getSize(new THREE.Vector3())
    // Stump footprint: a quarter of the canopy width, at least 9 cm.
    const k = Math.max(0.09, h.radius * 0.5) / Math.max(0.001, Math.max(size.x, size.z))
    s.scale.setScalar(k)
    const treeBox = new THREE.Box3().setFromObject(o)
    s.position.set(h.center.x, treeBox.min.y - box.min.y * k, h.center.z)
    s.rotation.y = o.rotation.y
    s.visible = false
    s.userData.pick = { kind: 'hazard', name: h.name }
    return s
  }, [stump, o, h])
  const anim = useRef<{ mode: 'idle' | 'cut' | 'stump' | 'sprout' | 'grow'; t: number }>({ mode: 'idle', t: 0 })
  const prev = useRef(damaged)
  useEffect(() => {
    if (prev.current === damaged) return
    prev.current = damaged
    anim.current = { mode: damaged ? 'cut' : 'sprout', t: 0 }
    if (damaged) spawnEffect({ kind: 'burst', position: h.top, color: '#7f9a4c', count: 46, size: 0.05, spread: 1.2, speed: 0.6, gravity: 1.1, duration: 2.2 })
    else spawnEffect({ kind: 'sparkle', position: h.center, color: '#d9f08a', count: 30, duration: 1.8 })
  }, [damaged, h])
  useFrame((_, dt) => {
    const a = anim.current
    a.t += dt
    if (a.mode === 'cut') {
      // Shake, then fall: the tree tips over and sinks while the stump appears.
      const k = Math.min(1, Math.max(0, (a.t - 0.5) / 0.6))
      o.rotation.z = base.rot.z + Math.sin(a.t * 38) * 0.07 * Math.max(0, 1 - a.t / 0.5) + k * k * 1.3
      stand.visible = a.t > 0.5
      if (a.t > 1.1) { o.visible = false; o.rotation.copy(base.rot); a.mode = 'stump' }
    } else if (a.mode === 'sprout') {
      // The stump makes way for a sapling.
      stand.visible = false
      o.visible = true
      o.rotation.copy(base.rot)
      o.scale.copy(base.scale).multiplyScalar(0.2 * easeOutBack(Math.min(1, a.t / 0.6)))
      if (a.t > 1.2) { a.mode = 'grow'; a.t = 0 }
    } else if (a.mode === 'grow') {
      const k = 0.2 + 0.8 * easeOutBack(Math.min(1, a.t / 1.9))
      o.scale.copy(base.scale).multiplyScalar(k)
      if (a.t > 1.9) { o.scale.copy(base.scale); a.mode = 'idle' }
    }
  })
  return <primitive object={stand} />
}

function TreeFX({ h, damaged, stump }: { h: HazardNode; damaged: boolean; stump: THREE.Object3D | null }) {
  const o = h.object
  const parts = useMemo(() => ({ ...partsOf(o), scale: o.scale.clone(), rot: o.rotation.clone() }), [o])
  if (stump && !parts.canopy.length && !parts.trunk.length) return <ModelTreeFX h={h} damaged={damaged} stump={stump} />
  return <PartTreeFX h={h} damaged={damaged} parts={parts} />
}

function PartTreeFX({ h, damaged, parts }: { h: HazardNode; damaged: boolean; parts: ReturnType<typeof partsOf> & { scale: THREE.Vector3; rot: THREE.Euler } }) {
  const o = h.object
  const anim = useRef<{ mode: 'idle' | 'cut' | 'stump' | 'grow'; t: number }>({ mode: 'idle', t: 0 })
  const prev = useRef(damaged)
  useEffect(() => {
    if (prev.current === damaged) return
    prev.current = damaged
    anim.current = { mode: damaged ? 'cut' : 'grow', t: 0 }
    if (damaged) spawnEffect({ kind: 'burst', position: h.top, color: '#7f9a4c', count: 46, size: 0.05, spread: 1.2, speed: 0.6, gravity: 1.1, duration: 2.2 })
    else spawnEffect({ kind: 'sparkle', position: h.center, color: '#d9f08a', count: 30, duration: 1.8 })
  }, [damaged, h])
  useFrame((_, dt) => {
    const a = anim.current
    a.t += dt
    if (a.mode === 'cut') {
      o.rotation.z = parts.rot.z + Math.sin(a.t * 38) * 0.07 * Math.max(0, 1 - a.t / 0.7)
      if (a.t > 0.7) {
        o.rotation.copy(parts.rot)
        parts.canopy.forEach(c => { c.visible = false })
        if (parts.stump.length) { parts.trunk.forEach(c => { c.visible = false }); parts.stump.forEach(c => { c.visible = true }) }
        else if (parts.trunk.length) parts.trunk.forEach(c => c.scale.set(c.scale.x, c.scale.y * 0.22, c.scale.z))
        else o.scale.set(parts.scale.x * 0.55, parts.scale.y * 0.16, parts.scale.z * 0.55)
        a.mode = 'stump'
      }
    } else if (a.mode === 'grow') {
      if (a.t < dt * 1.5) {
        parts.canopy.forEach(c => { c.visible = true })
        parts.stump.forEach(c => { c.visible = false })
        parts.trunk.forEach(c => { c.visible = true; c.scale.set(c.scale.x, c.scale.y / (parts.stump.length ? 1 : 0.22), c.scale.z) })
      }
      const k = easeOutBack(Math.min(1, a.t / 1.9))
      o.scale.copy(parts.scale).multiplyScalar(Math.max(0.04, k))
      if (a.t > 1.9) { o.scale.copy(parts.scale); a.mode = 'idle' }
    }
  })
  return null
}

/**
 * Polluted water: litter floats on it, and the eco mask (src/scene/eco.ts) spreads a dark green oil film from the
 * middle; purifying sends a cyan wave out that clears it, with caustics sparkling on the bed behind it.
 */
function WaterFX({ h, damaged }: { h: HazardNode; damaged: boolean }) {
  const trash = useMemo(() => Array.from({ length: 9 }, (_, i) => {
    const a = (i / 9) * Math.PI * 2 + Math.random(), r = Math.sqrt(Math.random()) * h.radius * 0.65
    return { x: h.center.x + Math.cos(a) * r, z: h.center.z + Math.sin(a) * r, p: Math.random() * 6, kind: i % 3, spin: Math.random() * Math.PI }
  }), [h])
  const group = useRef<THREE.Group>(null)
  const level = useRef(0)
  const prev = useRef(damaged)
  useEffect(() => {
    if (prev.current === damaged) return
    prev.current = damaged
    if (damaged) spawnEffect({ kind: 'ripple', position: h.top.clone().setY(h.top.y + 0.01), color: '#3e3226', radius: h.radius * 1.1, count: 4, duration: 2.4 })
    else spawnEffect({ kind: 'sparkle', position: h.top, color: '#bfefff', count: 34, duration: 1.8 })
  }, [damaged, h])
  useFrame(({ clock }, dt) => {
    level.current += ((damaged ? 1 : 0) - level.current) * (1 - Math.exp(-dt * 1.6))
    const k = level.current
    const g = group.current
    if (!g) return
    g.visible = k > 0.03
    g.children.forEach((c, i) => {
      const s = trash[i]
      c.position.set(s.x, h.top.y + 0.012 + 0.008 * Math.sin(clock.elapsedTime * 2 + s.p), s.z)
      c.rotation.set(0.2 * Math.sin(clock.elapsedTime + s.p), s.spin + clock.elapsedTime * 0.1, 0)
      c.scale.setScalar(k)
    })
  })
  return <group ref={group} visible={false}>
    {trash.map((t, i) => t.kind === 0
      ? <mesh key={i} rotation-z={Math.PI / 2} castShadow><cylinderGeometry args={[0.018, 0.018, 0.08, 10]} /><meshStandardMaterial color="#8fc1d8" roughness={0.25} transparent opacity={0.85} /></mesh>
      : t.kind === 1
        ? <mesh key={i} castShadow><boxGeometry args={[0.07, 0.012, 0.05]} /><meshStandardMaterial color="#d8d2c4" roughness={0.8} /></mesh>
        : <mesh key={i} castShadow><cylinderGeometry args={[0.02, 0.02, 0.04, 12]} /><meshStandardMaterial color="#b2533e" metalness={0.6} roughness={0.35} /></mesh>)}
  </group>
}

/**
 * A wildfire (or the campfire flaring up): flames light up as the eco mask's burn front (src/scene/eco.ts) reaches
 * them, and on the meadow a ring of smaller flames rides the front itself while it spreads.
 */
function FireFX({ h, damaged }: { h: HazardNode; damaged: boolean }) {
  const camp = /^fire_camp/i.test(h.name)
  const flames = useMemo(() => [
    ...Array.from({ length: camp ? 6 : 7 }, (_, i) => {
      const a = (i / 7) * Math.PI * 2 + Math.random() * 0.6, r = (camp ? 0.35 : h.radius * 0.7) * Math.sqrt(Math.random())
      return { x: Math.cos(a) * r, z: Math.sin(a) * r, r, a, s: 0.6 + Math.random() * 0.7, p: Math.random() * 10, rim: false }
    }),
    ...(camp ? [] : Array.from({ length: 10 }, (_, i) => {
      const a = (i / 10) * Math.PI * 2 + Math.random() * 0.4
      return { x: 0, z: 0, r: 0, a, s: 0.45 + Math.random() * 0.3, p: Math.random() * 10, rim: true }
    })),
  ], [h, camp])
  const group = useRef<THREE.Group>(null)
  const light = useRef<THREE.PointLight>(null)
  const level = useRef(0)
  const smokeClock = useRef(0)
  const prev = useRef(damaged)
  const alertFrom = useGame(s => s.alertFrom)
  useEffect(() => {
    if (prev.current === damaged) return
    prev.current = damaged
    if (damaged) { alertFrom('fire'); spawnEffect({ kind: 'smoke', position: h.top, color: '#6d665e', count: 14, size: 0.09, duration: 2.6 }) }
    else {
      spawnEffect({ kind: 'rain', position: h.center.clone().setY(h.center.y - 0.2), radius: Math.max(1.1, h.radius * 1.6), duration: 3.2 })
      setTimeout(() => spawnEffect({ kind: 'smoke', position: h.top, color: '#e8e4dc', count: 18, size: 0.08, duration: 2.4 }), 1500)
    }
  }, [damaged, h, alertFrom])
  useFrame(({ clock }, dt) => {
    // Rain needs a moment to put the fire out.
    const goal = damaged ? 1 : 0
    const rate = damaged ? 1.8 : 0.9
    level.current += (goal - level.current) * (1 - Math.exp(-dt * rate))
    const k = level.current
    const g = group.current
    // Without the eco mask (?sc=-eco) the whole fire is up at once, as before.
    const painter = ecoState.painter
    const spread = painter ? painter.spreadOf(h.name) : Infinity
    const R = painter?.sites.find(s => s.name === h.name)?.R ?? 1
    if (g) {
      g.visible = k > 0.02
      g.children.forEach((c, i) => {
        const f = flames[i]
        if (!f) return
        const flick = 0.75 + 0.35 * Math.sin(clock.elapsedTime * (9 + i) + f.p)
        let reach = 1
        if (f.rim) {
          // On the front while it moves, dying down once it stops at the edge of the meadow.
          const r = Math.min(spread, R) * 0.88
          c.position.set(Math.cos(f.a) * r, -0.01, Math.sin(f.a) * r)
          reach = damaged && spread < R * 0.98 ? Math.min(1, spread / 0.25) : 0
        } else if (Number.isFinite(spread)) reach = THREE.MathUtils.smoothstep(spread, f.r - 0.05, f.r + 0.15)
        const s = f.s * k * reach
        c.scale.set(s, s * flick, s)
        c.visible = s > 0.01
      })
    }
    if (light.current) light.current.intensity = 3 * k * (1 + 0.15 * Math.sin(clock.elapsedTime * 14))
    if (damaged) {
      smokeClock.current += dt
      if (smokeClock.current > 1.2) { smokeClock.current = 0; spawnEffect({ kind: 'smoke', position: h.top, color: '#5f5953', count: 8, size: 0.08, duration: 2.6 }) }
    }
  })
  return <group position={[h.center.x, h.top.y - (camp ? 0.05 : 0.08), h.center.z]}>
    <group ref={group} visible={false}>
      {flames.map((f, i) => <group key={i} position={[f.x, -0.01, f.z]}>
        <FlameCard width={0.17} height={0.3} seed={i} />
      </group>)}
    </group>
    {/* Named, so the shell grass of a burning meadow takes this light too (src/scene/grass.ts). */}
    <pointLight ref={light} name={`firelight_${h.name}`} position-y={1.0} color="#ff7a2e" intensity={0} distance={4} decay={1.5} />
  </group>
}

function TrapFX({ h, active }: { h: HazardNode; active: boolean }) {
  const clockRef = useRef(0)
  useEffect(() => { h.object.visible = active }, [active, h])
  useFrame((_, dt) => {
    if (!active) return
    clockRef.current += dt
    if (clockRef.current > 2.6) { clockRef.current = 0; spawnEffect({ kind: 'sparkle', position: h.top, color: '#fff2b0', count: 8, size: 0.03, duration: 0.9 }) }
  })
  return null
}

export function Hazards({ list, bounds, stump: stumpUrl }: { list: HazardNode[]; bounds: THREE.Box3; stump?: string }) {
  const state = useGame(s => s.hazards)
  const trap = useGame(s => s.trap)
  // The eco mask over the fire and water hazards (plan 9.1); rebuilt when stage 2 brings more of them.
  const names = list.map(h => h.name).join(',')
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the hazard names, not the fresh array
  const painter = useMemo(() => (ecoOn() ? new EcoPainter(bounds, list) : null), [names, bounds])
  useEffect(() => {
    ecoState.painter = painter
    return () => { if (ecoState.painter === painter) ecoState.painter = null }
  }, [painter])
  useFrame((_, dt) => {
    if (!painter) return
    const hz = useGame.getState().hazards
    painter.update(Math.min(dt, 0.1), n => !!hz[n]?.damaged)
  })
  const [stump, setStump] = useState<THREE.Object3D | null>(null)
  // Only needed once a tree falls, so it waits for the first screen.
  useEffect(() => {
    let alive = true
    afterFirstScreen().then(() => (alive ? repairModel(stumpUrl) : null)).then(m => { if (alive) setStump(m) })
    return () => { alive = false }
  }, [stumpUrl])
  return <>
    {list.map(h => {
      const damaged = !!state[h.name]?.damaged
      switch (h.kind) {
        case 'tree': return <TreeFX key={h.name} h={h} damaged={damaged} stump={stump} />
        case 'water': return <WaterFX key={h.name} h={h} damaged={damaged} />
        case 'fire': return <FireFX key={h.name} h={h} damaged={damaged} />
        case 'trap': return <TrapFX key={h.name} h={h} active={trap === h.name} />
      }
    })}
  </>
}
