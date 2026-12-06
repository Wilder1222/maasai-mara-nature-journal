import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import { Html } from '@react-three/drei'
import * as THREE from 'three'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { SPECIES, SPECIES_BY_ID, type SpeciesId } from '../data/species'
import type { Diorama, Spot } from './parse'
import { afterFirstScreen, animalHeight, animalProbes, animalTaps, animalWhere, bodies, disposeObject, footGap, gltfLoader, jeepGap, spawnEffect } from './runtime'
import type { Terrain } from './terrain'
import { useGame, type Mood } from '../store/game'
import { sfx } from '../audio/sound'
import { asset } from '../asset'
import { ROUTE_ORDER, type TileId } from '../data/tiles'
import { mediaSrc } from '../data/preload'

/** Model height in board units (the jeep is ~0.6 tall). */
const HEIGHT: Record<SpeciesId, number> = {
  elephant: 0.95, giraffe: 1.5, lion: 0.45, rhino: 0.56, leopard: 0.36,
  zebra: 0.5, cheetah: 0.38, hippo: 0.42, buffalo: 0.5, wildebeest: 0.48,
}

// Doc FSM: Idle → Curious (one tap) → Temperament (three quick taps) → Cooldown → Idle.
type Phase = 'idle' | 'curious' | 'temperament' | 'cooldown'
type Motion = 'none' | 'charge' | 'circle' | 'sprint' | 'hop' | 'perch' | 'dive' | 'step' | 'rear'

/** clip: the reaction clip (ReactCalm / ReactAngry); loop: repeat it for the whole move (a run cycle). */
interface Move { motion: Motion; duration: number; distance?: number; clip?: 'calm' | 'angry' | 'walk'; loop?: boolean; herd?: boolean }
const MOVES: Record<SpeciesId, Record<Mood, Move>> = {
  elephant: { calm: { motion: 'none', duration: 2.2, clip: 'calm' }, angry: { motion: 'charge', distance: 0.7, duration: 2.8, clip: 'angry' } },
  giraffe: { calm: { motion: 'none', duration: 2.4, clip: 'calm' }, angry: { motion: 'rear', duration: 3.0, clip: 'angry' } },
  lion: { calm: { motion: 'none', duration: 2.4, clip: 'calm' }, angry: { motion: 'rear', duration: 2.6, clip: 'angry' } },
  rhino: { calm: { motion: 'none', duration: 2.0, clip: 'calm' }, angry: { motion: 'charge', distance: 1.2, duration: 3.2, clip: 'angry' } },
  // The threat clip carries the leap into the tree (the leopard then hides in the canopy, eyes glowing).
  leopard: { calm: { motion: 'none', duration: 2.2, clip: 'calm' }, angry: { motion: 'perch', duration: 5.0, clip: 'angry' } },
  zebra: { calm: { motion: 'none', duration: 2.0, clip: 'calm' }, angry: { motion: 'circle', distance: 0.45, duration: 2.8, clip: 'angry', herd: true } },
  // ReactAngry is a 0.53 s gallop cycle (canine 33): looped for the sprint.
  cheetah: { calm: { motion: 'hop', duration: 3.2, clip: 'calm' }, angry: { motion: 'sprint', distance: 1.4, duration: 3.4, clip: 'angry', loop: true } },
  hippo: { calm: { motion: 'dive', duration: 2.4, clip: 'calm' }, angry: { motion: 'rear', duration: 2.6, clip: 'angry' } },
  buffalo: { calm: { motion: 'none', duration: 2.0, clip: 'calm' }, angry: { motion: 'step', distance: 0.35, duration: 3.0, clip: 'angry', herd: true } },
  // As the buffalo: ReactAngry (1.4 s) on the way out, then the walk back.
  wildebeest: { calm: { motion: 'none', duration: 2.0, clip: 'calm' }, angry: { motion: 'step', distance: 0.8, duration: 3.0, clip: 'angry', herd: true } },
}

type ClipKey = 'idle' | 'calm' | 'angry' | 'walk'

interface Instance {
  home: THREE.Group
  pivot: THREE.Group
  model: THREE.Object3D
  mixer: THREE.AnimationMixer | null
  actions: Partial<Record<ClipKey, THREE.AnimationAction>>
  phase: number
  /** Clip that is playing or fading in; the others are fading out or stopped. */
  current: ClipKey | null
  /** Set once a charge or step turns round into its walk-back half. */
  backing: boolean
  /** Roaming: where it is walking to, how long it rests first, and its spot's height above the ground. */
  roam: { target: THREE.Vector3 | null; wait: number; lift: number }
  /** Footprint on the ground (length along the heading, width), from the model's box; keeps it off the jeep. */
  foot: Foot
  /** The reaction under way, fitted so it stays clear of the jeep: distance scale, mirrored (-1) or not. */
  fit: { scale: number; flip: number }
  /** Last pose of the reaction that was clear of the jeep, and how clear (the frame guard goes back to it). */
  safe: { x: number; y: number; z: number; ry: number; room: number }
}

/** Room kept between an animal and the jeep's path or body (board units): a gap you can see, not a touch. */
const PAD = 0.12
export interface Foot { len: number; wid: number }

/** How far an animal's footprint at (x, z), heading yaw, is from the road the jeep drives on and from the jeep. */
export function jeepRoom(t: Terrain, x: number, z: number, yaw: number, f: Foot) {
  return footGap(x, z, yaw, f.len, f.wid, (cx, cz) => Math.min(t.roadGap(cx, cz), jeepGap(cx, cz)))
}

/** A step is fine when it ends clear of the jeep, or further from it than before (on its way out). */
export const roomOk = (next: number, now: number) => next >= PAD || next > now + 1e-4

/** Roaming: walking speed (units/s) and how far from its spot (units) each species wanders; the hippo keeps to the water. */
const ROAM: Record<SpeciesId, { speed: number; range: number; water?: boolean }> = {
  elephant: { speed: 0.13, range: 3 }, giraffe: { speed: 0.15, range: 3 }, lion: { speed: 0.12, range: 2.2 },
  rhino: { speed: 0.11, range: 2.6 }, leopard: { speed: 0.12, range: 1.3 }, zebra: { speed: 0.16, range: 3 },
  cheetah: { speed: 0.17, range: 3 }, hippo: { speed: 0.06, range: 1.4, water: true }, buffalo: { speed: 0.1, range: 2.4 },
  wildebeest: { speed: 0.15, range: 3 },
}

function findClips(mixer: THREE.AnimationMixer, clips: THREE.AnimationClip[]) {
  const pick = (re: RegExp) => clips.find(c => re.test(c.name))
  const out: Instance['actions'] = {}
  const map: [keyof Instance['actions'], RegExp][] = [['idle', /idle/i], ['calm', /calm|curious/i], ['angry', /angry|temper/i], ['walk', /walk|run|trot/i]]
  for (const [k, re] of map) { const c = pick(re); if (c) out[k] = mixer.clipAction(c) }
  return out
}

function makeInstance(src: GLTF | null, id: SpeciesId, spot: Spot, phase: number, name: string): Instance {
  const home = new THREE.Group()
  home.name = name
  home.position.copy(spot.position)
  home.rotation.y = spot.yaw
  const pivot = new THREE.Group()
  home.add(pivot)
  const h = HEIGHT[id] * spot.scale
  const inst: Instance = { home, pivot, model: new THREE.Group(), mixer: null, actions: {}, phase, current: null, backing: false,
    roam: { target: null, wait: 2 + phase * 9, lift: 0 }, foot: { len: h * 1.3, wid: h * 0.55 },
    fit: { scale: 1, flip: 1 }, safe: { x: 0, y: 0, z: 0, ry: 0, room: Infinity } }
  if (src) {
    const model = cloneSkinned(src.scene)
    // Skinned bounds are computed through the bones, so their world matrices must be current.
    model.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(model)
    const size = box.getSize(new THREE.Vector3())
    const k = (HEIGHT[id] * spot.scale) / Math.max(0.001, size.y)
    inst.foot = { len: Math.max(size.x, size.z) * k, wid: Math.min(size.x, size.z) * k }
    model.scale.multiplyScalar(k)
    const c = box.getCenter(new THREE.Vector3())
    model.position.set(-c.x * k, -box.min.y * k, -c.z * k)
    model.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = true; m.receiveShadow = true } })
    const mixer = new THREE.AnimationMixer(model)
    inst.model = model
    inst.mixer = mixer
    inst.actions = findClips(mixer, src.animations)
    // A one-shot clip holds its last frame (clampWhenFinished) and then hands over to idle, so the
    // skeleton never falls back to its bind pose while the programmed motion is still running.
    mixer.addEventListener('finished', e => {
      if (inst.current && inst.current !== 'idle' && e.action === inst.actions[inst.current] && !inst.backing) crossTo(inst, 'idle', { fade: 0.35 })
    })
    const idle = inst.actions.idle
    if (idle) {
      idle.play()
      idle.time = phase * idle.getClip().duration
      inst.current = 'idle'
    }
  }
  pivot.add(inst.model)
  return inst
}

/** Cross-fades to a clip. Weights always sum to 1, so no frame mixes in the bind pose. */
function crossTo(inst: Instance, key: ClipKey, { once = false, timeScale = 1, fade = 0.25 } = {}) {
  const next = inst.actions[key]
  if (!next) return false
  const prev = inst.current ? inst.actions[inst.current] : undefined
  if (prev === next && next.isRunning()) {
    // Same clip still playing (a second tap, or walk turning into walk-back): keep it, only set direction.
    next.setEffectiveTimeScale(timeScale)
    return true
  }
  next.reset()
  next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity)
  next.clampWhenFinished = once
  next.setEffectiveTimeScale(timeScale)
  next.setEffectiveWeight(1)
  next.play()
  if (prev && prev !== next) next.crossFadeFrom(prev, fade, false)
  else if (!prev) next.fadeIn(fade)
  inst.current = key
  return true
}

function playOnce(inst: Instance, which: 'calm' | 'angry' | 'walk' | undefined, loop = false) {
  if (!which) return
  inst.backing = false
  crossTo(inst, which, { once: !loop && which !== 'walk', fade: 0.2 })
}

function backToIdle(inst: Instance) {
  inst.backing = false
  crossTo(inst, 'idle', { fade: 0.3 })
}

/** Charges and steps come back the way they went: for the return half the animal walks backwards. */
function turnBack(inst: Instance, move: Move, k: number) {
  if (inst.backing || k < 0.5 || (move.motion !== 'charge' && move.motion !== 'step')) return
  inst.backing = true
  if (!crossTo(inst, 'walk', { timeScale: -1, fade: 0.25 })) crossTo(inst, 'idle', { fade: 0.3 })
}

const ease = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, x)))

function fxFor(id: SpeciesId, mood: Mood, at: THREE.Vector3, head: THREE.Vector3) {
  const angry = mood === 'angry'
  switch (id) {
    case 'elephant':
      spawnEffect({ kind: 'ring', position: at, color: '#cfe6ff', radius: angry ? 3.2 : 1.2, count: angry ? 5 : 2, duration: 2.0 })
      if (angry) useGame.getState().shakeCamera()
      break
    case 'giraffe':
      spawnEffect({ kind: 'radar', position: head, color: '#9fe3ff', radius: angry ? 1.6 : 0.6, count: angry ? 4 : 2, height: 0.5, duration: 1.8 })
      if (angry) useGame.getState().alertFrom('giraffe')
      break
    case 'lion':
      if (angry) { spawnEffect({ kind: 'pulse', position: head, color: '#f7c35a', radius: 4.5, count: 4, duration: 1.6 }); useGame.getState().shakeCamera() }
      else spawnEffect({ kind: 'sparkle', position: head, color: '#ffe08a', count: 10, duration: 1.2 })
      break
    case 'rhino':
      spawnEffect(angry ? { kind: 'burst', position: at, color: '#b5553a', count: 60, size: 0.05, spread: 1.6, duration: 2.2 }
        : { kind: 'smoke', position: head, color: '#f4efe6', count: 8, size: 0.04, duration: 1.2 })
      break
    case 'leopard':
      spawnEffect({ kind: 'burst', position: head, color: '#7d9a47', count: angry ? 40 : 10, size: 0.035, gravity: 0.9, spread: 1.0, speed: 0.4, duration: 2.4 })
      break
    case 'zebra':
      spawnEffect({ kind: 'burst', position: at, color: angry ? '#2f2a25' : '#c9b181', count: angry ? 30 : 10, size: 0.03, spread: 1.2, duration: 1.4 })
      break
    case 'cheetah':
      spawnEffect({ kind: 'burst', position: at, color: '#d9a861', count: angry ? 50 : 12, size: 0.035, spread: 1.4, duration: 1.8 })
      break
    case 'hippo':
      spawnEffect(angry ? { kind: 'burst', position: at, color: '#bfe8ff', count: 80, size: 0.035, spread: 1.8, speed: 1.3, duration: 1.8 }
        : { kind: 'sparkle', position: head, color: '#e4f7ff', count: 14, size: 0.035, duration: 1.6 })
      spawnEffect({ kind: 'ripple', position: at, color: '#dff6ff', radius: angry ? 1.6 : 0.7, count: 3, duration: 2 })
      if (angry) sfx.splash()
      break
    case 'buffalo':
      spawnEffect({ kind: 'burst', position: at, color: '#3b2b1f', count: angry ? 55 : 18, size: 0.04, spread: 1.3, duration: 1.8 })
      break
    case 'wildebeest':
      spawnEffect({ kind: 'burst', position: at, color: '#c8a974', count: angry ? 60 : 12, size: 0.04, spread: 1.6, duration: 2 })
      break
  }
}

function Animal({ id, spot, herd, perch, src, terrain, failed }: { id: SpeciesId; spot: Spot; herd: Spot[]; perch?: Spot; src: GLTF | null; terrain: Terrain | null; failed: boolean }) {
  const species = SPECIES_BY_ID[id]
  const instances = useMemo(() => [spot, ...herd].map((s, i) => makeInstance(src, id, s, i * 0.37, i ? `animal_${id}_${i}` : `animal_${id}`)), [src, id, spot, herd])
  const group = useMemo(() => new THREE.Group(), [])
  const fsm = useRef<{ phase: Phase; taps: number[]; t: number; dur: number; mood: Mood; until: number }>({ phase: 'idle', taps: [], t: 0, dur: 1, mood: 'calm', until: 0 })
  const look = useRef<{ yaw: number; until: number } | null>(null)
  const tmp = useMemo(() => ({ v: new THREE.Vector3(), w: new THREE.Vector3() }), [])
  const alert = useGame(s => s.alert)

  useEffect(() => {
    instances.forEach(i => group.add(i.home))
    animalWhere.set(id, instances[0].home.position)
    animalHeight.set(id, HEIGHT[id] * instances[0].home.scale.y)
    return () => { instances.forEach(i => { group.remove(i.home); i.mixer?.stopAllAction() }); animalWhere.delete(id); animalHeight.delete(id) }
  }, [group, instances, id])
  // Each spot's height above the terrain is kept while roaming (the hippo stands deeper than the bed's top).
  // A spot the export put on or by the jeep's road moves to the nearest clear place first.
  useEffect(() => {
    if (!terrain) return
    instances.forEach(i => clearSpot(terrain, i, id, !!ROAM[id].water, HEIGHT[id] * spot.scale * 0.35))
    instances.forEach(i => {
      const g = terrain.height(i.home.position.x, i.home.position.z)
      i.roam.lift = g === null ? 0 : THREE.MathUtils.clamp(i.home.position.y - g, -0.3, 0.3)
    })
  }, [terrain, instances])
  const hit = useRef<THREE.Mesh>(null)
  // Clones share geometry and materials with src; Animals disposes those once, on unmount.

  const start = (mood: Mood) => {
    const f = fsm.current
    f.phase = mood === 'angry' ? 'temperament' : 'curious'
    f.mood = mood
    f.t = 0
    const move = MOVES[id][mood]
    const lead = instances[0]
    // A reaction on the spot lasts as long as its clip, so the clip is not cut off half-way.
    const clip = move.clip && move.clip !== 'walk' ? lead.actions[move.clip]?.getClip() : undefined
    f.dur = move.motion === 'none' && clip ? THREE.MathUtils.clamp(clip.duration, 1.5, 4.5) : move.duration
    // A reaction starts where the animal stands: it stops roaming first.
    instances.forEach(i => { i.roam.target = null })
    // Fitted to the jeep: shorter (or the other way round) if the full move would run into it or onto its road.
    instances.forEach((i, j) => {
      i.fit = terrain && (j === 0 || move.herd) ? fitMove(terrain, i, j ? { ...move, distance: (move.distance ?? 0) * 0.8 } : move, j ? undefined : perch) : { scale: 1, flip: 1 }
      i.safe = { x: 0, y: 0, z: 0, ry: 0, room: terrain ? jeepRoom(terrain, i.home.position.x, i.home.position.z, i.home.rotation.y, i.foot) : Infinity }
    })
    playOnce(lead, move.clip, move.loop)
    if (move.herd) instances.slice(1).forEach(i => playOnce(i, move.clip, move.loop))
    lead.home.updateWorldMatrix(true, false)
    const at = lead.home.getWorldPosition(tmp.v).clone()
    const head = at.clone().setY(at.y + HEIGHT[id] * spot.scale * 0.95)
    fxFor(id, mood, at, head)
    // A sprint kicks up a dust trail behind the runner: one effect whose bits leave one by one from its feet.
    if (move.motion === 'sprint') spawnEffect({ kind: 'burst', position: at, color: '#e0b56b', count: 48, size: 0.025, spread: 0.4,
      speed: 0.6, duration: 0.8, follow: lead.pivot, emit: f.dur })
  }

  const tap = () => {
    sfx.unlock()
    const f = fsm.current
    const now = performance.now() / 1000
    const game = useGame.getState()
    if (f.phase === 'cooldown' || f.phase === 'temperament') {
      game.say(`${species.name}需要一点安静，稍等一会儿再来。`, 'info')
      return
    }
    f.taps = [...f.taps.filter(t => now - t < 2.2), now]
    const angry = f.taps.length >= 3
    const mood: Mood = angry ? 'angry' : 'calm'
    if (angry) f.taps = []
    start(mood)
    sfx.animal(id, angry)
    game.react(id, mood)
    game.say(angry ? `${species.angry}（${species.effect}）` : species.calm, angry ? 'angry' : 'calm')
  }

  useEffect(() => {
    animalTaps.set(id, tap)
    animalProbes.set(id, () => ({ phase: fsm.current.phase, mood: fsm.current.mood, clip: instances[0].current,
      clips: Object.keys(instances[0].actions), model: !!src }))
    return () => { animalTaps.delete(id); animalProbes.delete(id) }
  })

  /**
   * Free roaming on the animal's own plate while nothing else is going on: rest, pick a walkable target,
   * walk there with the walk clip, rest again. Herd members follow the lead to their own place beside it.
   */
  const roamFrame = (t: Terrain, dt: number) => {
    const lead = instances[0], r = HEIGHT[id] * spot.scale * 0.35, water = !!ROAM[id].water
    instances.forEach((inst, j) => {
      const ro = inst.roam
      if (ro.wait > 0) { ro.wait -= dt; return }
      if (ro.target) {
        if (inst.current !== 'walk') crossTo(inst, 'walk', { fade: 0.3 })
        if (stepRoam(inst, t, id, id, r, dt)) { ro.target = null; ro.wait = 4 + Math.random() * 6; backToIdle(inst) }
        return
      }
      if (j > 0) { ro.wait = 1; return }
      const tg = pickTarget(t, id, lead.home.position, spot.position, id, r, lead.foot)
      if (!tg) { ro.wait = 2; return }
      ro.target = tg
      instances.slice(1).forEach((m, k) => {
        if (m.roam.target) return
        const off = tmp.w.copy(m.home.position).sub(lead.home.position)
        if (off.length() > 1.2) off.setLength(1.2)
        const x = tg.x + off.x * 0.85, z = tg.z + off.z * 0.85
        if (walkable(t, id, m.home.position.x, m.home.position.z, x, z, water, r, m.foot)) { m.roam.target = new THREE.Vector3(x, 0, z); m.roam.wait = 0.3 * (k + 1) }
      })
    })
  }

  /**
   * Frame guard for reactions (the jeep may drive up while one runs): a pose less clear of the jeep than the start
   * (or than PAD) is not taken; the animal holds its last clear pose instead.
   */
  const guard = (inst: Instance) => {
    if (!terrain) return
    const [x, z, yaw] = pivotPose(inst), sf = inst.safe, p = inst.pivot
    if (jeepRoom(terrain, x, z, yaw, inst.foot) >= Math.min(PAD, sf.room) - 1e-4) { sf.x = p.position.x; sf.y = p.position.y; sf.z = p.position.z; sf.ry = p.rotation.y }
    else { p.position.set(sf.x, sf.y, sf.z); p.rotation.y = sf.ry }
  }

  /** The jeep is waiting for this one: if it is only standing or roaming about, it walks out of the way. */
  const shoo = (inst: Instance, jx: number, jz: number) => {
    if (!terrain || fsm.current.phase !== 'idle' || look.current) return
    const h = inst.home
    const tg = stepAside(terrain, id, h.position, h.rotation.y, jx, jz, !!ROAM[id].water, HEIGHT[id] * spot.scale * 0.35, inst.foot)
    if (tg) { inst.roam.target = tg; inst.roam.wait = 0 }
  }
  useEffect(() => {
    instances.forEach(i => bodies.set(i.home.name, { o: i.pivot, len: i.foot.len, wid: i.foot.wid, shoo: (x, z) => shoo(i, x, z) }))
    return () => { instances.forEach(i => bodies.delete(i.home.name)) }
  })

  // Neighbouring zebras turn to look when the giraffe raises the alarm; fire makes them trot off.
  useEffect(() => {
    if (!alert || id !== 'zebra') return
    if (alert.from === 'giraffe') {
      look.current = { yaw: Math.PI * 0.35, until: performance.now() / 1000 + 3.2 }
    } else if (alert.from === 'fire' && fsm.current.phase === 'idle') start('angry')
  }, [alert]) // eslint-disable-line react-hooks/exhaustive-deps

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05)
    const f = fsm.current
    const now = performance.now() / 1000
    instances.forEach(i => i.mixer?.update(dt))
    const move = MOVES[id][f.mood]
    if (f.phase === 'curious' || f.phase === 'temperament') {
      f.t += dt
      const k = f.t / f.dur
      const lead = instances[0]
      applyMotion(lead, move, k, perch, now, terrain)
      turnBack(lead, move, k)
      guard(lead)
      if (move.herd) instances.slice(1).forEach((inst, j) => {
        const kj = Math.max(0, k - 0.08 * (j + 1))
        applyMotion(inst, { ...move, distance: (move.distance ?? 0) * 0.8 }, kj, undefined, now, terrain)
        turnBack(inst, move, kj)
        guard(inst)
      })
      if (id === 'leopard' && move.motion === 'perch' && perch && Math.abs(k - 0.35) < dt / f.dur) {
        spawnEffect({ kind: 'eyes', position: perch.position.clone().setY(perch.position.y + 0.1), duration: 2.6 })
      }
      if (k >= 1) {
        instances.forEach(inst => {
          inst.pivot.position.set(0, 0, 0); inst.pivot.rotation.set(0, 0, 0); inst.model.visible = true; backToIdle(inst)
          inst.roam.wait = 3 + Math.random() * 3
        })
        if (f.phase === 'temperament') { f.phase = 'cooldown'; f.until = now + 3.5 } else f.phase = 'idle'
      }
    } else if (f.phase === 'cooldown' && now > f.until) f.phase = 'idle'
    if (terrain && f.phase === 'idle' && !look.current) roamFrame(terrain, dt)
    const lh = instances[0].home
    if (hit.current) { hit.current.position.set(lh.position.x, lh.position.y + h * 0.5, lh.position.z); hit.current.rotation.y = lh.rotation.y }
    // Idle breathing when the model has no idle clip.
    instances.forEach(inst => {
      if (!inst.actions.idle && f.phase === 'idle') inst.model.scale.y = inst.model.scale.x * (1 + 0.012 * Math.sin(now * 2.2 + inst.phase * 6))
    })
    if (look.current) {
      const l = look.current
      const w = now < l.until ? 1 : 0
      instances.forEach(inst => { inst.pivot.rotation.y += ((l.yaw * w) - inst.pivot.rotation.y) * (1 - Math.exp(-dt * 4)) })
      if (now > l.until + 1.5) look.current = null
    }
  })

  const s = spot.scale
  const h = HEIGHT[id] * s
  return <group>
    <primitive object={group} />
    {/* Generous invisible hit box so small animals are easy to tap. */}
    <mesh ref={hit} position={[spot.position.x, spot.position.y + h * 0.5, spot.position.z]} rotation-y={spot.yaw}
      userData={{ pick: { kind: 'animal', id }, pickAlways: true }} visible={false}
      onPointerOver={e => { e.stopPropagation(); document.body.style.cursor = 'pointer' }}
      onPointerOut={() => { document.body.style.cursor = '' }}>
      <boxGeometry args={[Math.max(0.5, h * 1.1), h * 1.1, Math.max(0.6, h * 1.4)]} />
      <meshBasicMaterial />
    </mesh>
    {/* The v1 photo pin, now only if the animal's model failed to load (none shows while it is on its way). */}
    {!src && failed && <Html position={[spot.position.x, spot.position.y + Math.max(0.35, h * 0.75), spot.position.z]} center distanceFactor={9} zIndexRange={[20, 0]}>
      <button className="animal-pin" onClick={tap} title={species.name}>
        <img src={mediaSrc(species.art)} alt="" />
        <span>{species.name}</span>
      </button>
    </Html>}
  </group>
}

const FOLLOW = new THREE.Vector3()

function applyMotion(inst: Instance, move: Move, k: number, perch: Spot | undefined, now: number, terrain: Terrain | null) {
  const p = inst.pivot
  // fitMove shortened it (or turned the circle round) if the full move would reach the jeep.
  const d = (move.distance ?? 0) * inst.fit.scale, flip = inst.fit.flip
  const e = Math.sin(Math.PI * Math.min(1, k))
  // Out and back: fast out to the turning point, then an eased walk back that settles at home.
  const out = k < 0.5 ? e : 1 - ease((k - 0.5) * 2)
  switch (move.motion) {
    case 'charge': p.position.set(0, 0, d * out); break
    case 'step': p.position.set(0, Math.abs(Math.sin(now * 14)) * 0.02 * e, d * out); break
    case 'rear': p.rotation.x = -0.22 * e; p.position.y = 0.04 * e; break
    case 'dive': p.position.y = -0.18 * Math.sin(Math.PI * Math.min(1, k * 1.2)); break
    case 'circle': case 'sprint': {
      const a = ease(k) * Math.PI * 2
      p.position.set(Math.sin(a) * d * flip, move.motion === 'circle' ? Math.abs(Math.sin(now * 16)) * 0.03 : 0, (1 - Math.cos(a)) * d * 0.8)
      p.rotation.y = a * flip
      break
    }
    case 'hop': case 'perch': {
      // No leap at all when the way to the perch is blocked by the jeep: a hop on the spot.
      if (!perch || inst.fit.scale < 1) { p.position.y = 0.12 * e; break }
      const local = inst.home.worldToLocal(perch.position.clone())
      const up = k < 0.2 ? ease(k / 0.2) : k > 0.8 ? ease((1 - k) / 0.2) : 1
      p.position.set(local.x * up, local.y * up + Math.sin(Math.PI * Math.min(1, k / 0.2)) * 0.2 * (k < 0.2 ? 1 : 0), local.z * up)
      if (move.motion === 'perch') inst.model.visible = !(k > 0.25 && k < 0.8)
      break
    }
    default: break
  }
  // Charges, steps, circles and sprints follow the slope instead of sliding through it.
  if (terrain && (move.motion === 'charge' || move.motion === 'step' || move.motion === 'circle' || move.motion === 'sprint')) {
    const w = inst.home.localToWorld(FOLLOW.set(p.position.x, 0, p.position.z))
    const g = terrain.height(w.x, w.z), g0 = terrain.height(inst.home.position.x, inst.home.position.z)
    if (g !== null && g0 !== null) p.position.y += g - g0
  }
}

const RING: [number, number][] = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]

/**
 * A straight walk from a to b that stays on the plate, on dry land (in water for the hippo), off props and cliffs.
 * With a footprint it also keeps off the jeep's road (an animal standing on it may only walk away from it).
 */
export function walkable(t: Terrain, tile: string, ax: number, az: number, bx: number, bz: number, water: boolean, r: number, foot?: Foot) {
  const n = Math.max(2, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.08))
  const yaw = Math.atan2(bx - ax, bz - az)
  let prev = t.height(ax, az), room = foot ? jeepRoom(t, ax, az, yaw, foot) : 0
  for (let i = 1; i <= n; i++) {
    const x = ax + ((bx - ax) * i) / n, z = az + ((bz - az) * i) / n
    const y = t.height(x, z)
    if (y === null || prev === null || Math.abs(y - prev) > 0.05) return false
    for (const [ox, oz] of RING) if (t.tileAt(x + ox * r, z + oz * r) !== tile || t.waterAt(x + ox * r, z + oz * r) !== water) return false
    if (!t.free(x, z, r * 0.6)) return false
    if (foot) { const k = jeepRoom(t, x, z, yaw, foot); if (!roomOk(k, room)) return false; room = k }
    prev = y
  }
  return true
}

/** A random walk target 0.4-1.7 units away, within the species' range of its spot and walkable all the way. */
function pickTarget(t: Terrain, tile: string, from: THREE.Vector3, anchor: THREE.Vector3, id: SpeciesId, r: number, foot: Foot) {
  const cfg = ROAM[id]
  for (let n = 0; n < 10; n++) {
    const a = Math.random() * Math.PI * 2, d = 0.4 + Math.random() * 1.3
    const x = from.x + Math.sin(a) * d, z = from.z + Math.cos(a) * d
    if ((x - anchor.x) ** 2 + (z - anchor.z) ** 2 > cfg.range ** 2) continue
    if (walkable(t, tile, from.x, from.z, x, z, !!cfg.water, r, foot)) return new THREE.Vector3(x, 0, z)
  }
  return null
}

/**
 * Spots from the export that lie on the jeep's road (or so close that the jeep would touch the animal): the
 * animal starts at the nearest clear place on its own plate instead, same heading, same height above the ground.
 */
function clearSpot(t: Terrain, inst: Instance, tile: string, water: boolean, r: number) {
  const h = inst.home, yaw = h.rotation.y
  const road = (x: number, z: number) => footGap(x, z, yaw, inst.foot.len, inst.foot.wid, (cx, cz) => t.roadGap(cx, cz))
  if (road(h.position.x, h.position.z) >= PAD + 0.02) return
  const ground = t.height(h.position.x, h.position.z)
  for (let d = 0.05; d <= 1.5; d += 0.05) for (let n = 0; n < 24; n++) {
    const a = (n / 24) * Math.PI * 2, x = h.position.x + Math.sin(a) * d, z = h.position.z + Math.cos(a) * d
    if (t.tileAt(x, z) !== tile || t.waterAt(x, z) !== water || !t.free(x, z, r * 0.6) || road(x, z) < PAD + 0.04) continue
    const y = t.height(x, z)
    if (y === null) continue
    h.position.set(x, y + (ground === null ? 0 : h.position.y - ground), z)
    return
  }
}

/**
 * Asked by the jeep (it is waiting on the road): a walk away from it, to the clearest of a few places 0.3-1.1 units
 * off, roughly away from the jeep. Null when no walk gets clearer.
 */
function stepAside(t: Terrain, tile: string, from: THREE.Vector3, yaw: number, jx: number, jz: number, water: boolean, r: number, foot: Foot) {
  const away = Math.atan2(from.x - jx, from.z - jz)
  let best: THREE.Vector3 | null = null, bestRoom = jeepRoom(t, from.x, from.z, yaw, foot) + 0.04
  for (let n = 0; n < 16; n++) {
    const a = away + (Math.random() - 0.5) * Math.PI * 1.3, d = 0.3 + Math.random() * 0.8
    const x = from.x + Math.sin(a) * d, z = from.z + Math.cos(a) * d
    const room = jeepRoom(t, x, z, a, foot)
    if (room <= bestRoom || !walkable(t, tile, from.x, from.z, x, z, water, r, foot)) continue
    best = new THREE.Vector3(x, 0, z); bestRoom = room
  }
  return best
}

/**
 * Where a reaction puts the animal at progress k, in its home's frame: x, z of the pivot and its turn. `scale`
 * shortens the distance, `flip` (-1) runs a circle the other way round. Same shapes as applyMotion.
 */
function moveAt(move: Move, k: number, scale: number, flip: number, perch: THREE.Vector3 | null): [number, number, number] {
  const d = (move.distance ?? 0) * scale
  const e = Math.sin(Math.PI * Math.min(1, k)), out = k < 0.5 ? e : 1 - ease((k - 0.5) * 2)
  switch (move.motion) {
    case 'charge': case 'step': return [0, d * out, 0]
    case 'circle': case 'sprint': { const a = ease(k) * Math.PI * 2; return [Math.sin(a) * d * flip, (1 - Math.cos(a)) * d * 0.8, a * flip] }
    case 'hop': case 'perch': {
      if (!perch || scale < 1) return [0, 0, 0]
      const up = k < 0.2 ? ease(k / 0.2) : k > 0.8 ? ease((1 - k) / 0.2) : 1
      return [perch.x * up, perch.z * up, 0]
    }
    default: return [0, 0, 0]
  }
}

/**
 * Fits a reaction to where the jeep is: the longest of the full distance, 3/4, 1/2, 3/10 (and for a circle either
 * way round) whose whole path keeps the footprint clear of the road and the jeep (or no less clear than at the
 * start, for an animal that stands near it already). A mock charge that stops short of the car.
 */
function fitMove(t: Terrain, inst: Instance, move: Move, perch: Spot | undefined) {
  const h = inst.home, yaw = h.rotation.y, c = Math.cos(yaw), s = Math.sin(yaw)
  const local = perch && (move.motion === 'hop' || move.motion === 'perch') ? h.worldToLocal(perch.position.clone()) : null
  const room0 = jeepRoom(t, h.position.x, h.position.z, yaw, inst.foot)
  const need = Math.min(PAD, room0)
  const turns = move.motion === 'circle' || move.motion === 'sprint' ? [1, -1] : [1]
  for (const scale of [1, 0.75, 0.5, 0.3]) for (const flip of turns) {
    let ok = true
    for (let k = 0.04; k <= 1 && ok; k += 0.04) {
      const [x, z, turn] = moveAt(move, k, scale, flip, local)
      ok = jeepRoom(t, h.position.x + x * c + z * s, h.position.z - x * s + z * c, yaw + turn, inst.foot) >= need
    }
    if (ok) return { scale, flip }
  }
  return { scale: 0, flip: 1 }
}

/** The pivot's ground position and heading in the world (home turns round +Y only). */
function pivotPose(inst: Instance): [number, number, number] {
  const h = inst.home, p = inst.pivot.position, c = Math.cos(h.rotation.y), s = Math.sin(h.rotation.y)
  return [h.position.x + p.x * c + p.z * s, h.position.z - p.x * s + p.z * c, h.rotation.y + inst.pivot.rotation.y]
}

/**
 * One frame of walking to roam.target: turn towards it (slower while facing away), step along the heading,
 * keep the feet on the ground. Returns true on arrival, or when the next step would leave walkable ground.
 */
function stepRoam(inst: Instance, t: Terrain, tile: string, id: SpeciesId, r: number, dt: number) {
  const h = inst.home, tg = inst.roam.target!
  const dx = tg.x - h.position.x, dz = tg.z - h.position.z, dist = Math.hypot(dx, dz)
  if (dist < 0.05) return true
  let turn = Math.atan2(dx, dz) - h.rotation.y
  turn = Math.atan2(Math.sin(turn), Math.cos(turn))
  const yaw0 = h.rotation.y, yaw = yaw0 + turn * (1 - Math.exp(-dt * 3))
  const s = Math.min(dist, ROAM[id].speed * dt * Math.max(0, Math.cos(turn)))
  const nx = h.position.x + Math.sin(yaw) * s, nz = h.position.z + Math.cos(yaw) * s
  if (t.tileAt(nx, nz) !== tile || t.waterAt(nx, nz) !== !!ROAM[id].water || !t.free(nx, nz, r * 0.5)) return true
  // Not onto the road or into the jeep (the jeep may have come since the walk was planned): stop and rest.
  if (!roomOk(jeepRoom(t, nx, nz, yaw, inst.foot), jeepRoom(t, h.position.x, h.position.z, yaw0, inst.foot))) return true
  h.rotation.y = yaw
  h.position.x = nx; h.position.z = nz
  const y = t.height(nx, nz)
  if (y !== null) h.position.y += (y + inst.roam.lift - h.position.y) * (1 - Math.exp(-dt * 12))
  return false
}

/**
 * Colour-map scale per species under the global look (src/scene/look.ts). Fitted so that each animal,
 * alone under the app's light, has the mean lightness of its reference art (refs 5.x), averaged over
 * a sunlit and a shaded view: the Hyper3D maps came out lighter (rhino, hippo, elephant) or darker
 * (buffalo, cheetah, giraffe) than the art. With ?debug, ?albedo=<k> sets every species to k.
 */
const ALBEDO: Partial<Record<SpeciesId, number>> = {
  elephant: 0.75, giraffe: 1.6, lion: 1.1, rhino: 0.6, leopard: 1.35,
  cheetah: 1.6, hippo: 0.8, buffalo: 2.2, zebra: 1.35, wildebeest: 1.4,
}
export const albedoFor = (id: string) => {
  const q = new URLSearchParams(location.search)
  const k = q.has('debug') ? Number(q.get('albedo')) : NaN
  return Number.isFinite(k) && k > 0 ? k : ALBEDO[id as SpeciesId] ?? 1
}

/** Stable empty herd, so an Animal without one does not rebuild its instances on every render. */
const NO_HERD: Spot[] = []

export function Animals({ diorama, animals, terrain }: { diorama: Diorama; animals: string[]; terrain: Terrain | null }) {
  const [models, setModels] = useState<Partial<Record<SpeciesId, GLTF>>>({})
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    let alive = true
    const loaded: GLTF[] = []
    const load = (id: string) => gltfLoader.loadAsync(asset(`models/animals/${id}.glb`)).then(g => {
      loaded.push(g)
      // Clones share these materials, so this runs once per species.
      const albedo = albedoFor(id)
      g.scene.traverse(o => { const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if ((o as THREE.Mesh).isMesh && m?.color) m.color.multiplyScalar(albedo) })
      if (alive) setModels(m => ({ ...m, [id]: g }))
      else disposeObject(g.scene)
    }).catch(err => {
      console.warn(`animal model ${id}`, err)
      if (alive) setFailed(f => new Set(f).add(id))
    })
    // First screen: the first three stops of the road; the rest follows in road order once the first screen is up.
    const rank = (id: string) => { const i = ROUTE_ORDER.indexOf(id as TileId); return i < 0 ? 99 : i }
    const order = [...animals].sort((a, b) => rank(a) - rank(b))
    Promise.all(order.slice(0, 3).map(load)).then(afterFirstScreen).then(() => { if (alive) order.slice(3).forEach(load) })
    return () => { alive = false; loaded.forEach(g => disposeObject(g.scene)) }
  }, [animals])
  return <>
    {SPECIES.map(sp => {
      const spot = diorama.pois.get(sp.id)
      if (!spot) return null
      return <Animal key={sp.id + (models[sp.id] ? '-m' : '')} id={sp.id} spot={spot} herd={diorama.herds.get(sp.id) ?? NO_HERD}
        perch={diorama.perches.get(sp.id)} src={models[sp.id] ?? null} terrain={terrain}
        failed={failed.has(sp.id) || !animals.includes(sp.id)} />
    })}
  </>
}
