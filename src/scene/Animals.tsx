import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import { Html } from '@react-three/drei'
import * as THREE from 'three'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { SPECIES, SPECIES_BY_ID, type SpeciesId } from '../data/species'
import type { Diorama, Spot } from './parse'
import { afterFirstScreen, animalHeight, animalProbes, animalTaps, animalWhere, bodies, disposeObject, gltfLoader, spawnEffect, tuning } from './runtime'
import { footGap, jeepGap, jeepRoom, PAD, roomOk, stepAside, walkable, type Foot } from './walk'
import type { Terrain } from './terrain'
import { useGame, type Mood } from '../store/game'
import { sfx } from '../audio/sound'
import { asset } from '../asset'
import { ROUTE_ORDER, type TileId } from '../data/tiles'
import { mediaSrc } from '../data/preload'
import { useQuality } from './quality'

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
  // ReactAngry is a 0.53 s gallop cycle (canine 33): looped for the sprint, and for the bounds onto the termite mound.
  // The hop: turn to the mound, bound up, look round on top for 5.5 s (a tap brings it down sooner), turn, bound down.
  cheetah: { calm: { motion: 'hop', duration: 7.9, clip: 'calm' }, angry: { motion: 'sprint', distance: 1.4, duration: 3.4, clip: 'angry', loop: true } },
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
  /**
   * The reaction under way, fitted so it stays clear of the jeep: distance scale, mirrored (-1) or not, and for a
   * loop the way it sets off (radians from its heading: it turns that way first).
   */
  fit: { scale: number; flip: number; rot: number }
  /** Last pose of the reaction that was clear of the jeep, and how clear (the frame guard goes back to it). */
  safe: { x: number; y: number; z: number; ry: number; room: number }
  /**
   * Bones and meshes under the model, with matrixAutoUpdate off: they are recomposed only on the frames the clip
   * advances (stepClips), not on every frame for every bone of every animal. acc: time not yet given to the mixer.
   */
  nodes: THREE.Object3D[]
  acc: number
  frame: number
  /** Where a leap onto a perch is (perchPose), so its clip changes only when that changes. */
  seg: string
  /** The pivot's pose when the reaction began: a reaction that starts mid-move eases out of it (blendIn). */
  from: { x: number; y: number; z: number; rx: number; ry: number; on: boolean }
}

/**
 * A leap onto a perch and back (s): turn to face it, run up to it (from further than `launch` away, at `speed`),
 * bound up (arc: extra height mid-way), the stay (`stay`, looking round by `scan`), turn round, bound down to where it
 * took off and stay there. hop: the cheetah onto the termite mound; perch: the leopard into its tree (its threat
 * clip carries the leap; no run-up; it hides in the canopy while up there).
 */
const PERCH_T = {
  hop: { turn: 0.45, up: 0.7, turnDown: 0.6, down: 0.65, arcUp: 0.25, arcDown: 0.18, scan: 0.75, stay: 5.5, launch: 0.9, speed: 1.6 },
  perch: { turn: 0.15, up: 0.85, turnDown: 0.3, down: 1.0, arcUp: 0.2, arcDown: 0.15, scan: 0, stay: 2.7, launch: Infinity, speed: 1 },
}
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

/**
 * Where the leap takes off, in the home's frame: `run` units towards the perch (0: from where it stands), `runY` the
 * ground there above the home's ground; `runG` that ground every RUN_STEP along the run-up (its feet follow the dips
 * and rises on the way); `runT` the run-up's seconds, `dur` the whole move with the full stay.
 */
interface LeapPlan { run: number; runX: number; runZ: number; runY: number; runG: number[]; runT: number; dur: number }
const RUN_STEP = 0.1
function leapPlan(motion: 'hop' | 'perch', local: THREE.Vector3, groundAt?: (x: number, z: number) => number): LeapPlan {
  const T = PERCH_T[motion], horiz = Math.hypot(local.x, local.z)
  const run = horiz > T.launch + 0.05 ? horiz - T.launch : 0
  const runX = horiz > 0 ? (local.x / horiz) * run : 0, runZ = horiz > 0 ? (local.z / horiz) * run : 0
  const n = Math.max(1, Math.ceil(run / RUN_STEP))
  const runG = Array.from({ length: n + 1 }, (_, i) => (run && groundAt ? groundAt((runX * i) / n, (runZ * i) / n) : 0))
  const runT = run / T.speed
  return { run, runX, runZ, runY: runG[n], runG, runT, dur: T.turn + runT + T.up + T.stay + T.turnDown + T.down }
}
/** The ground under the run-up a share `s` (0..1) of the way along it. */
function runGround(plan: LeapPlan, s: number) {
  const g = plan.runG, u = Math.min(1, Math.max(0, s)) * (g.length - 1), i = Math.min(g.length - 2, Math.floor(u))
  return g.length < 2 ? 0 : g[i] + (g[i + 1] - g[i]) * (u - i)
}

/**
 * Pose of a leap onto a perch and back at `t` s, in the home's frame (x, y, z of the pivot, its turn ry). `local`:
 * the perch in the home's frame; `down`: when the way down begins (s; a tap can bring it forward). It faces where it
 * goes: the perch on the way up, away from it on the way down, so it lands facing away from the perch (and keeps that
 * heading and place). On top it looks round (`scan`). The way up rises faster than it closes in, the way down drops
 * later than it moves out, so the bounds clear the sides of a steep mound.
 */
function perchPose(motion: 'hop' | 'perch', t: number, down: number, local: THREE.Vector3, plan: LeapPlan) {
  const T = PERCH_T[motion]
  const lx = plan.runX, lz = plan.runZ, ly = plan.runY
  const yawUp = Math.atan2(local.x, local.z), yawDown = Math.atan2(lx - local.x, lz - local.z)
  const ran = T.turn + plan.runT, top = ran + T.up
  const scanAt = (s: number) => {
    const u = s - top, fade = Math.min(1, u / 0.6, Math.max(0, down - s) / 0.6)
    return yawUp + T.scan * Math.sin((u / 2.6) * Math.PI * 2) * Math.max(0, fade)
  }
  if (t < T.turn) return { x: 0, y: 0, z: 0, ry: yawUp * ease(t / T.turn), seg: 'turn' }
  if (t < ran) { const s = (t - T.turn) / plan.runT; return { x: lx * s, y: runGround(plan, s), z: lz * s, ry: yawUp, seg: 'run' } }
  if (t < top) {
    const s = (t - ran) / T.up
    return { x: lx + (local.x - lx) * s, y: ly + (local.y - ly) * (1 - (1 - s) ** 2) + T.arcUp * Math.sin(Math.PI * s), z: lz + (local.z - lz) * s, ry: yawUp, seg: 'up' }
  }
  if (t < down) return { x: local.x, y: local.y, z: local.z, ry: scanAt(t), seg: 'top' }
  if (t < down + T.turnDown) {
    const r0 = scanAt(down)
    return { x: local.x, y: local.y, z: local.z, ry: r0 + wrapAngle(yawDown - r0) * ease((t - down) / T.turnDown), seg: 'turnDown' }
  }
  const s = Math.min(1, (t - down - T.turnDown) / T.down)
  if (s < 1) return { x: local.x + (lx - local.x) * s, y: ly + (local.y - ly) * (1 - s * s) + T.arcDown * Math.sin(Math.PI * s), z: local.z + (lz - local.z) * s, ry: yawDown, seg: 'down' }
  return { x: lx, y: ly, z: lz, ry: yawDown, seg: 'end' }
}

/** A reaction that began while the animal was still away from its rest pose eases out of that pose in BLEND s. */
const BLEND = 0.35
function blendIn(inst: Instance, t: number) {
  const f = inst.from
  if (!f.on || t >= BLEND) return
  const w = ease(t / BLEND), p = inst.pivot
  p.position.set(f.x + (p.position.x - f.x) * w, f.y + (p.position.y - f.y) * w, f.z + (p.position.z - f.z) * w)
  p.rotation.x = f.rx + (p.rotation.x - f.rx) * w
  p.rotation.y = f.ry + wrapAngle(p.rotation.y - f.ry) * w
}

const FRUSTUM = new THREE.Frustum(), VIEW = new THREE.Matrix4(), SPHERE = new THREE.Sphere()
/** Animals under this many pixels tall step their clips every 3rd frame (lite tier: under LITE_PX every 2nd). */
const FAR_PX = 40
const LITE_PX = 90

/**
 * Advances one animal's clip. Off screen it waits (the time adds up, at most a second, and is given to it when it is
 * in view again); far away or small on a slow device it steps every 2nd or 3rd frame. `busy`: it is reacting to a
 * tap, so it is what the visitor watches: every frame.
 */
function stepClips(inst: Instance, dt: number, camera: THREE.Camera, pxPerUnit: number, height: number, lite: boolean, busy: boolean) {
  if (!inst.mixer) return
  const p = inst.home.position
  if (tuning.clipSkip && !FRUSTUM.intersectsSphere(SPHERE.set(p, Math.max(0.3, height)))) { inst.acc = Math.min(1, inst.acc + dt); return }
  const px = (height * pxPerUnit) / Math.max(0.05, camera.position.distanceTo(p))
  const every = busy || !tuning.clipSkip ? 1 : px < FAR_PX ? 3 : lite && px < LITE_PX ? 2 : 1
  inst.acc += dt
  if (++inst.frame % every) return
  inst.mixer.update(inst.acc)
  inst.acc = 0
  for (const n of inst.nodes) n.updateMatrix()
}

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
    fit: { scale: 1, flip: 1, rot: 0 }, safe: { x: 0, y: 0, z: 0, ry: 0, room: Infinity }, nodes: [], acc: 0, frame: Math.floor(phase * 7),
    seg: '', from: { x: 0, y: 0, z: 0, rx: 0, ry: 0, on: false } }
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
    // Pose the first frame, then hand the bones' local matrices to stepClips (the model's own transform stays live:
    // the breathing scales it).
    mixer.update(0)
    model.traverse(o => { if (o !== model) { o.updateMatrix(); o.matrixAutoUpdate = false; inst.nodes.push(o) } })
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
  // down: for a leap onto the perch, when the way down begins (s); after: a reaction asked for while up there, started
  // once it is back on the ground.
  const fsm = useRef<{ phase: Phase; taps: number[]; t: number; dur: number; mood: Mood; until: number; down: number; after: Mood | null; leap: LeapPlan | null }>(
    { phase: 'idle', taps: [], t: 0, dur: 1, mood: 'calm', until: 0, down: 0, after: null, leap: null })
  const look = useRef<{ yaw: number; until: number } | null>(null)
  const tmp = useMemo(() => ({ v: new THREE.Vector3(), w: new THREE.Vector3() }), [])
  const alert = useGame(s => s.alert)
  const lite = useQuality(s => s.quality === 'lite')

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
    f.after = null
    // A reaction starts where the animal stands: it stops roaming first. One that starts mid-move (the hippo still
    // under water, say) eases out of that pose.
    instances.forEach(i => {
      i.roam.target = null
      const p = i.pivot
      i.from = { x: p.position.x, y: p.position.y, z: p.position.z, rx: p.rotation.x, ry: p.rotation.y,
        on: p.position.lengthSq() > 1e-6 || Math.abs(p.rotation.x) > 1e-4 || Math.abs(wrapAngle(p.rotation.y)) > 1e-3 }
      i.seg = ''
    })
    // Fitted to the jeep: shorter (or the other way round) if the full move would run into it or onto its road.
    instances.forEach((i, j) => {
      i.fit = terrain && (j === 0 || move.herd) ? fitMove(terrain, i, j ? { ...move, distance: (move.distance ?? 0) * 0.8 } : move, j ? undefined : perch) : { scale: 1, flip: 1, rot: 0 }
      i.safe = { x: 0, y: 0, z: 0, ry: 0, room: terrain ? jeepRoom(terrain, i.home.position.x, i.home.position.z, i.home.rotation.y, i.foot) : Infinity }
      // A loop that sets off another way than it faces: it turns into it as it starts (blendIn).
      if (i.fit.rot) i.from.on = true
    })
    // A leap onto the perch: where it takes off, how long it all takes, when it comes down; with no way up (the jeep in
    // the way), a short hop on the spot.
    f.leap = null
    if (move.motion === 'hop' || move.motion === 'perch') {
      const T = PERCH_T[move.motion]
      if (!perch || lead.fit.scale < 1 || !terrain) {
        f.dur = Math.min(f.dur, 1.4)
        if (location.search.includes('debug')) console.info(`${id}: no way up to the perch from ${lead.home.position.toArray().map(v => v.toFixed(2))}`, fitWhy)
      }
      else {
        lead.home.updateWorldMatrix(true, false)
        const local = lead.home.worldToLocal(perch.position.clone())
        f.leap = leapPlan(move.motion, local, groundFrom(terrain, lead.home))
        f.dur = f.leap.dur
        // The frame guard measures from where it stands facing the perch (as fitMove does).
        const h0 = lead.home.position
        lead.safe.room = Math.min(lead.safe.room, jeepRoom(terrain, h0.x, h0.z, lead.home.rotation.y + Math.atan2(local.x, local.z), lead.foot))
      }
      f.down = f.dur - T.turnDown - T.down
    }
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
    // The cheetah up on its termite mound: a tap brings it down (bounding forward, the way it faces); three quick
    // taps make it sprint once it is down. It never starts a new move from up there.
    const move = MOVES[id][f.mood]
    if (f.phase === 'curious' && move.motion === 'hop' && f.leap && f.t < f.dur) {
      const T = PERCH_T.hop
      if (f.t < f.down) { f.down = Math.max(f.t, T.turn + f.leap.runT + T.up + 0.3); f.dur = f.down + T.turnDown + T.down }
      if (angry) f.after = 'angry'
      sfx.animal(id, false)
      game.say('它从白蚁丘顶一跃而下。', 'calm')
      return
    }
    start(mood)
    announce(mood)
  }

  /** The call, the passport stamp and the line that go with a reaction. */
  const announce = (mood: Mood) => {
    const game = useGame.getState(), angry = mood === 'angry'
    sfx.animal(id, angry)
    game.react(id, mood)
    game.say(angry ? `${species.angry}（${species.effect}）` : species.calm, angry ? 'angry' : 'calm')
  }

  useEffect(() => {
    animalTaps.set(id, tap)
    animalProbes.set(id, () => ({ phase: fsm.current.phase, mood: fsm.current.mood, clip: instances[0].current,
      clips: Object.keys(instances[0].actions), model: !!src, fit: instances[0].fit.scale, seg: instances[0].seg }))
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
  const guard = (inst: Instance, leaping = false) => {
    if (!terrain) return
    const [x, z, yaw] = pivotPose(inst), sf = inst.safe, p = inst.pivot
    // Higher up than the jeep's roof (the cheetah on its mound, the leopard in its tree): nothing to hit. Leaping
    // through the air it may pass over the road; only the jeep itself counts (as in fitMove).
    const room = leaping && p.position.y > 0.05 ? footGap(x, z, yaw, inst.foot.len, inst.foot.wid, jeepGap) : jeepRoom(terrain, x, z, yaw, inst.foot)
    // Turning on its own spot (before a leap) is fine too.
    const onSpot = leaping && Math.hypot(p.position.x, p.position.z) < 1e-3
    if (onSpot || p.position.y > OVER_JEEP || room >= Math.min(PAD, sf.room) - 1e-4) { sf.x = p.position.x; sf.y = p.position.y; sf.z = p.position.z; sf.ry = p.rotation.y }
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

  useFrame((state, rawDt) => {
    const dt = Math.min(rawDt, 0.05)
    const f = fsm.current
    const now = performance.now() / 1000
    const cam = state.camera as THREE.PerspectiveCamera
    FRUSTUM.setFromProjectionMatrix(VIEW.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse))
    const pxPerUnit = state.size.height / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov ?? 32) / 2))
    const busy = f.phase !== 'idle' && f.phase !== 'cooldown'
    instances.forEach((i, j) => stepClips(i, dt, cam, pxPerUnit, h, lite, busy && (j === 0 || !!MOVES[id][f.mood].herd)))
    const move = MOVES[id][f.mood]
    if (f.phase === 'curious' || f.phase === 'temperament') {
      f.t += dt
      const k = f.t / f.dur
      const lead = instances[0]
      const seg = applyMotion(lead, move, k, perch, now, terrain, { t: f.t, down: f.down, plan: f.leap })
      blendIn(lead, f.t)
      turnBack(lead, move, k)
      guard(lead, !!f.leap)
      // The cheetah's leap: it walks round to face the mound, bounds up and down at a gallop, looks round on top.
      if (move.motion === 'hop' && seg && seg !== lead.seg) {
        lead.seg = seg
        if (seg === 'turn' || seg === 'turnDown') crossTo(lead, 'walk', { fade: 0.2 })
        else if (seg === 'run' || seg === 'up' || seg === 'down') crossTo(lead, 'angry', { fade: 0.12, timeScale: 1.15 })
        else if (seg === 'top') crossTo(lead, 'calm', { once: true, fade: 0.25 })
        else if (seg === 'end') backToIdle(lead)
      }
      if (move.herd) instances.slice(1).forEach((inst, j) => {
        const kj = Math.max(0, k - 0.08 * (j + 1))
        applyMotion(inst, { ...move, distance: (move.distance ?? 0) * 0.8 }, kj, undefined, now, terrain)
        blendIn(inst, f.t)
        turnBack(inst, move, kj)
        guard(inst)
      })
      if (id === 'leopard' && move.motion === 'perch' && perch && Math.abs(k - 0.35) < dt / f.dur) {
        spawnEffect({ kind: 'eyes', position: perch.position.clone().setY(perch.position.y + 0.1), duration: 2.6 })
      }
      if (k >= 1) {
        instances.forEach(inst => {
          // It keeps the place and heading it ended with (the cheetah lands at the foot of the mound, facing away
          // from it): no snap back.
          const [ex, ez] = pivotPose(inst)
          if (Math.hypot(ex - inst.home.position.x, ez - inst.home.position.z) > 1e-3) {
            const g = terrain?.height(ex, ez) ?? null
            inst.home.position.set(ex, g === null ? inst.home.position.y + inst.pivot.position.y : g + inst.roam.lift, ez)
          }
          inst.home.rotation.y = wrapAngle(inst.home.rotation.y + inst.pivot.rotation.y)
          inst.pivot.position.set(0, 0, 0); inst.pivot.rotation.set(0, 0, 0); inst.model.visible = true; backToIdle(inst)
          inst.roam.wait = 3 + Math.random() * 3
        })
        if (f.phase === 'temperament') { f.phase = 'cooldown'; f.until = now + 3.5 } else f.phase = 'idle'
        // Asked for while it was up on the mound: now it is down.
        if (f.after) { const m = f.after; f.after = null; start(m); announce(m) }
      }
    } else if (f.phase === 'cooldown' && now > f.until) f.phase = 'idle'
    if (terrain && f.phase === 'idle' && !look.current) roamFrame(terrain, dt)
    // The hit box goes where the body is (up on the mound too, so it can be tapped there).
    const lead = instances[0], [bx, bz, byaw] = pivotPose(lead)
    if (hit.current) { hit.current.position.set(bx, lead.home.position.y + lead.pivot.position.y + h * 0.5, bz); hit.current.rotation.y = byaw }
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

/**
 * Puts the pivot where the reaction has it at progress k. `leap`: for a leap onto the perch, the time (s) and when the
 * way down begins. Returns the leap's segment (perchPose), or '' for the other motions.
 */
function applyMotion(inst: Instance, move: Move, k: number, perch: Spot | undefined, now: number, terrain: Terrain | null, leap?: { t: number; down: number; plan: LeapPlan | null }): string {
  let seg = ''
  const p = inst.pivot
  // fitMove shortened it (or turned the circle round) if the full move would reach the jeep.
  const d = (move.distance ?? 0) * inst.fit.scale, flip = inst.fit.flip, rot = inst.fit.rot
  const e = Math.sin(Math.PI * Math.min(1, k))
  // Out and back: fast out to the turning point, then an eased walk back that settles at home.
  const out = k < 0.5 ? e : 1 - ease((k - 0.5) * 2)
  switch (move.motion) {
    case 'charge': p.position.set(0, 0, d * out); break
    case 'step': p.position.set(0, Math.abs(Math.sin(now * 14)) * 0.02 * e, d * out); break
    case 'rear': p.rotation.x = -0.22 * e; p.position.y = 0.04 * e; break
    case 'dive': p.position.y = -0.18 * Math.sin(Math.PI * Math.min(1, k * 1.2)); break
    case 'circle': case 'sprint': {
      const [x, z, ry] = loop(ease(k), d, flip, rot)
      p.position.set(x, move.motion === 'circle' ? Math.abs(Math.sin(now * 16)) * 0.03 : 0, z)
      p.rotation.y = ry
      break
    }
    case 'hop': case 'perch': {
      // No leap at all when the way to the perch is blocked by the jeep: a hop on the spot.
      if (!perch || inst.fit.scale < 1 || !leap?.plan) { p.position.y = 0.12 * e; break }
      const local = inst.home.worldToLocal(perch.position.clone())
      const q = perchPose(move.motion, leap.t, leap.down, local, leap.plan)
      p.position.set(q.x, q.y, q.z)
      p.rotation.y = q.ry
      seg = q.seg
      // The leopard hides in the canopy while up there (from just after it lands until it turns to come down).
      if (move.motion === 'perch') { const T = PERCH_T.perch; inst.model.visible = !(leap.t > T.turn + leap.plan.runT + T.up + 0.25 && leap.t < leap.down + T.turnDown) }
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
  return seg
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
 * Where a reaction puts the animal at progress k, in its home's frame: x, z of the pivot and its turn. `scale`
 * shortens the distance, `flip` (-1) runs a circle the other way round. Same shapes as applyMotion.
 */
function moveAt(move: Move, k: number, scale: number, flip: number, perch: THREE.Vector3 | null, plan: LeapPlan | null, rot = 0): [number, number, number, number] {
  const d = (move.distance ?? 0) * scale
  const e = Math.sin(Math.PI * Math.min(1, k)), out = k < 0.5 ? e : 1 - ease((k - 0.5) * 2)
  switch (move.motion) {
    case 'charge': case 'step': return [0, d * out, 0, 0]
    case 'circle': case 'sprint': { const [x, z, ry] = loop(ease(k), d, flip, rot); return [x, z, ry, 0] }
    case 'hop': case 'perch': {
      if (!perch || !plan || scale < 1) return [0, 0, 0, 0]
      const T = PERCH_T[move.motion], q = perchPose(move.motion, k * plan.dur, plan.dur - T.turnDown - T.down, perch, plan)
      return [q.x, q.z, q.ry, q.y]
    }
    default: return [0, 0, 0, 0]
  }
}

/**
 * The loop of a sprint or a circle at progress u (0..1), in the home's frame: it sets off straight ahead, curves round
 * a centre `d` to its side (`flip` -1: the other side; 0.8 as deep as wide) and comes back to its spot facing the way
 * it started. Always facing the way it runs (the loop's tangent): it never runs sideways or backwards. `rot` turns the
 * whole loop (radians round +Y): it sets off that way.
 */
function loop(u: number, d: number, flip: number, rot = 0): [number, number, number] {
  const a = u * Math.PI * 2
  const lx = (1 - Math.cos(a)) * d * flip, lz = Math.sin(a) * d * 0.8
  const heading = Math.atan2(Math.sin(a) * flip, Math.cos(a) * 0.8)
  const c = Math.cos(rot), s = Math.sin(rot)
  return [lx * c + lz * s, -lx * s + lz * c, rot + a * flip + wrapAngle(heading - a * flip)]
}

/** Why the last fitMove turned a path down (?debug log). */
let fitWhy = ''

/** How high above its own ground an animal's feet must be to pass over the jeep (0.6 tall) without touching it. */
const OVER_JEEP = 0.65

/** The ground at a point of the home's frame, above (or below) the home's own ground; 0 off the plates. */
function groundFrom(t: Terrain, home: THREE.Object3D) {
  const g0 = t.height(home.position.x, home.position.z) ?? home.position.y
  const c = Math.cos(home.rotation.y), s = Math.sin(home.rotation.y)
  return (x: number, z: number) => {
    const g = t.height(home.position.x + x * c + z * s, home.position.z - x * s + z * c)
    return g === null ? 0 : g - g0
  }
}

/**
 * Fits a reaction to where the jeep is: the longest of the full distance, 3/4, 1/2, 3/10 (and for a circle either
 * way round) whose whole path keeps the footprint clear of the road and the jeep (or no less clear than at the
 * start, for an animal that stands near it already). A mock charge that stops short of the car.
 */
function fitMove(t: Terrain, inst: Instance, move: Move, perch: Spot | undefined) {
  const h = inst.home, yaw = h.rotation.y, c = Math.cos(yaw), s = Math.sin(yaw)
  const leap = move.motion === 'hop' || move.motion === 'perch' ? move.motion : null
  const local = perch && leap ? h.worldToLocal(perch.position.clone()) : null
  const ground = local && leap ? groundFrom(t, h) : null
  const plan = local && leap && ground ? leapPlan(leap, local, ground) : null
  const room0 = jeepRoom(t, h.position.x, h.position.z, yaw, inst.foot)
  // A leap first turns on the spot to face its perch: from there it may only get clearer, as it faced before.
  const need = Math.min(PAD, room0, local && leap ? jeepRoom(t, h.position.x, h.position.z, yaw + Math.atan2(local.x, local.z), inst.foot) : Infinity)
  const isLoop = move.motion === 'circle' || move.motion === 'sprint'
  const turns = isLoop ? [1, -1] : [1]
  // A loop may set off another way than the animal faces (it turns into it first): straight ahead is tried first.
  const Q = Math.PI / 4
  const rots = isLoop ? [0, Q, -Q, 2 * Q, -2 * Q, 3 * Q, -3 * Q, 4 * Q] : [0]
  const dur = plan?.dur ?? move.duration
  // On the ground it also keeps to its own plate and off the props (a termite mound, a tree trunk), as when it roams;
  // up in the air (a leap onto the perch) it may pass over them.
  const r = inst.foot.wid / 2, tile = t.tileAt(h.position.x, h.position.z), free0 = t.free(h.position.x, h.position.z, r * 0.8)
  for (const scale of [1, 0.75, 0.5, 0.3]) for (const rot of rots) for (const flip of turns) {
    let ok = true
    // At least every 0.1 s of the move (the cheetah's bounds last 0.7 s of 8 or more).
    const step = Math.min(0.04, 0.1 / dur)
    for (let k = step; k <= 1 && ok; k += step) {
      const [x, z, turn, y] = moveAt(move, k, scale, flip, local, plan, rot)
      const wx = h.position.x + x * c + z * s, wz = h.position.z - x * s + z * c
      // Turning on the spot before the leap goes nowhere near the jeep (the jeep waits for anything in its way).
      if (leap && Math.hypot(x, z) < 1e-3) continue
      // The run-up may cut across a corner of the next plate (not through water); where it takes off and lands back
      // stays on its own plate.
      const across = !!plan && Math.hypot(x - plan.runX, z - plan.runZ) > 1e-3
      const off = across ? !t.tileAt(wx, wz) || t.waterAt(wx, wz) : t.tileAt(wx, wz) !== tile
      // A leap's height counts from the ground under it (its run-up follows the ground's dips and rises).
      const lift = leap && ground ? y - ground(x, z) : y
      if (lift <= 0.05 && (off || (free0 && !t.free(wx, wz, r * 0.8)))) { ok = false; fitWhy = `k ${k.toFixed(2)} ground ${t.tileAt(wx, wz)}/${tile} free ${t.free(wx, wz, r * 0.8)} y ${y.toFixed(2)}` }
      else if (leap && lift > 0.05) {
        // In the air it may pass over the road; only the jeep itself must not be in the way (or be cleared from above).
        ok = lift > OVER_JEEP || footGap(wx, wz, yaw + turn, inst.foot.len, inst.foot.wid, jeepGap) >= need
        if (!ok) fitWhy = `k ${k.toFixed(2)} in the air through the jeep, y ${y.toFixed(2)}`
      } else { ok = y > OVER_JEEP || jeepRoom(t, wx, wz, yaw + turn, inst.foot) >= need; if (!ok) fitWhy = `k ${k.toFixed(2)} jeep ${jeepRoom(t, wx, wz, yaw + turn, inst.foot).toFixed(2)} < ${need.toFixed(2)} y ${y.toFixed(2)}` }
    }
    if (ok) return { scale, flip, rot }
  }
  return { scale: 0, flip: 1, rot: 0 }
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
