import { useEffect, useMemo, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { Diorama, Route } from './parse'
import type { Terrain } from './terrain'
import { jeepRoom, roomOk, walkable, type Foot } from './walk'
import { precompile } from './World'
import { afterFirstScreen, animalProbes, animalTaps, animalWhere, bodies, disposeObject, extrasProbe, forgetShared, herdState, jeepState, loadShared, spawnEffect } from './runtime'
import { useQuality } from './quality'
import { useGame } from '../store/game'
import { sfx } from '../audio/sound'
import { asset } from '../asset'
import type { TileId } from '../data/tiles'

/**
 * The P2 creatures (docs/交付目标提示词.md bonus 1), from public/models/animals, loaded in the background after
 * the ten core animals:
 *   crocodile      in the hippo river, swims slowly with only its back and eyes above the water
 *   gazelle        a herd of five on the cheetah's termite slope; grazes and drifts, bolts when the cheetah sprints
 *   vulture        three on top of the lion kopje, waiting by the pride; they flinch when the lion roars
 *   explorer_f/m   step out of the jeep at every stop (photographer and guide) and get back in when it drives on
 * One tap gives a fact, three quick taps a bigger reaction; no species card (they are not among the ten).
 * Gazelle and vulture carry a ~500-face far mesh on the same skeleton (models/scripts/v2_animals.py LOD): it
 * replaces the body when the animal is under ~40 px tall, and far creatures update their clips every second frame.
 */
type ExtraId = 'crocodile' | 'gazelle' | 'vulture' | 'explorer_f' | 'explorer_m'
const IDS: ExtraId[] = ['crocodile', 'gazelle', 'vulture', 'explorer_f', 'explorer_m']

/** Size on the board: model height, or the crocodile's length (the jeep is 0.6 tall, a zebra 0.5). */
const SIZE: Record<ExtraId, { height?: number; length?: number }> = {
  crocodile: { length: 0.9 }, gazelle: { height: 0.3 }, vulture: { height: 0.24 },
  explorer_f: { height: 0.47 }, explorer_m: { height: 0.5 },
}

const SAY: Record<ExtraId, { calm: string; angry: string }> = {
  crocodile: {
    calm: '尼罗鳄只把眼睛和鼻孔露出水面，悄悄等猎物来河边喝水。',
    angry: '尼罗鳄猛地甩头咬合！每年角马渡河时，它们就守在马拉河里。',
  },
  gazelle: {
    calm: '汤氏瞪羚受惊时会四蹄并拢原地弹跳，提醒同伴有危险。',
    angry: '瞪羚群一哄而散！它们能跑到时速 80 公里左右，是猎豹最常追的猎物。',
  },
  vulture: {
    calm: '秃鹫是草原的清道夫，专吃动物尸体，能帮草原减少疾病。',
    angry: '秃鹫被惊得扑腾翅膀。马赛马拉常见的白背兀鹫已经是极危物种。',
  },
  explorer_f: {
    calm: '摄影队员：别急，等动物自然地抬起头再按快门。',
    angry: '摄影队员：嘘，小声点，别把它们吓跑了！',
  },
  explorer_m: {
    calm: '向导队员：用望远镜远远地看，别靠太近，也别大声说话。',
    angry: '向导队员：我们就在车旁看，不往动物那边走。',
  },
}

/**
 * Colour-map scale (linear rgb) towards the reference art (refs 7.3-7.5) under the app's light, as Animals.tsx
 * ALBEDO does for the ten: the Hyper3D crocodile came out pale beige against an olive reference, the gazelle a
 * little grey, the vulture a little light.
 */
const TINT: Partial<Record<ExtraId, [number, number, number]>> = {
  crocodile: [0.4, 0.5, 0.26], gazelle: [1.15, 0.98, 0.72], vulture: [0.85, 0.82, 0.78],
}
/** TINT on a freshly loaded creature model (its clones share the materials, so once per file). */
export function tintExtra(id: string, g: GLTF) {
  const k = TINT[id as ExtraId]
  if (k) g.scene.traverse(o => { const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if ((o as THREE.Mesh).isMesh && m?.color) m.color.multiply(new THREE.Color(...k)) })
}
/** How far the crocodile's base sits under the water surface: its back and eyes stay above. */
const CROC_SINK = 0.14
/** Far mesh under LOD_IN px of height, near mesh again over LOD_OUT px. */
const LOD_IN = 36
const LOD_OUT = 44
/**
 * Where the photographer's feet stand in the jeep body's frame while she rides in the roof hatch. The hatch is a
 * slot 28 cm across and 12 cm front to back at z -0.27..-0.15 in a roof 2 cm thick at y 0.58-0.60; the cabin floor
 * under it is at 0.225. She is 16 cm deep at the chest (the camera), 7-8 cm at the neck. So she stands on the floor
 * (feet at 0.24) and the roof meets her at the neck: head, hat and shoulder tops above it, clear of the rim by
 * 1.3 cm front and back and 1 cm up and down (measured 12-06 over a drive, idle and calm clips, a honk). Feet at
 * 0.3 and 20 mm further back (before) put the camera through the roof's front edge and her back through its rear
 * one. The hips-up stance that also clears the rim (feet at 0.43) leaves her feet 20 cm over the floor, in sight
 * through the open back. ?debug&hatch=y,z to try others.
 */
const HATCH = (() => {
  const q = new URLSearchParams(location.search)
  const [y, z] = q.has('debug') && q.get('hatch') ? q.get('hatch')!.split(',').map(Number) : []
  return { x: 0, y: Number.isFinite(y) ? y : 0.24, z: Number.isFinite(z) ? z : -0.183 }
})()

interface Creature {
  id: ExtraId
  root: THREE.Group
  model: THREE.Object3D
  mixer: THREE.AnimationMixer
  actions: Record<string, THREE.AnimationAction>
  /** Clip it returns to after a one-shot clip. */
  base: string
  current: string | null
  body: THREE.Object3D | null
  lod: THREE.Object3D | null
  far: boolean
  acc: number
  frame: number
  height: number
  hit: THREE.Mesh
  /** Left out in the 'lite' tier (two of the five gazelles, two of the three vultures). */
  spare: boolean
  /**
   * Everything under the model (bones, meshes) with matrixAutoUpdate off: three.js would otherwise recompose
   * every bone's matrix every frame. update() recomposes them only on the frames the clip advances.
   */
  nodes: THREE.Object3D[]
  /** Perch (vulture) or place in the herd (gazelle). */
  home: THREE.Vector3
  from: THREE.Vector3
  target: THREE.Vector3 | null
  act: string
  t: number
  wait: number
  lift: number
  yawGoal: number | null
  /** Footprint on the ground (length, width), to keep clear of the jeep. */
  foot: Foot
  /** The explorers: the arms that swing while they walk (the photographer's camera arm stays), the feet they follow. */
  arms: {
    l: THREE.Object3D; r: THREE.Object3D | null; lf: THREE.Object3D; rf: THREE.Object3D; w: number
    /** Each arm's pose from its clip, and the rotation set on it last (swingBone). */
    kl: { base: THREE.Quaternion; set: THREE.Quaternion }; kr: { base: THREE.Quaternion; set: THREE.Quaternion }
  } | null
}

const ARM = { axis: new THREE.Vector3(), q: new THREE.Quaternion(), up: new THREE.Quaternion(), v: new THREE.Vector3() }
/** Swing of the arms: radians per unit the left foot is ahead of the right (rig units, 1.6 tall), and at most. */
const SWING = { k: 1.6, max: 0.45 }

/** Where a bone is in its model's own frame (from the local matrices stepClips just recomposed). */
function inModel(o: THREE.Object3D, model: THREE.Object3D, out: THREE.Vector3) {
  out.set(0, 0, 0)
  for (let it: THREE.Object3D | null = o; it && it !== model; it = it.parent) out.applyMatrix4(it.matrix)
  return out
}

/**
 * Turns `bone` by `angle` round the model's left-right axis (positive: the hanging arm swings back), from the pose
 * the clip gives it. The mixer only writes a bone when its clip value changes (a still arm: once), so the clip's
 * pose is kept in `base` and taken again whenever the bone no longer holds the value set here last (`set`).
 */
function swingBone(bone: THREE.Object3D, model: THREE.Object3D, angle: number, keep: { base: THREE.Quaternion; set: THREE.Quaternion }) {
  if (!bone.quaternion.equals(keep.set)) keep.base.copy(bone.quaternion)
  ARM.up.identity()
  for (let it = bone.parent; it && it !== model; it = it.parent) ARM.up.premultiply(it.quaternion)
  ARM.axis.set(1, 0, 0).applyQuaternion(ARM.up.invert())
  bone.quaternion.copy(keep.base).premultiply(ARM.q.setFromAxisAngle(ARM.axis, angle))
  keep.set.copy(bone.quaternion)
  bone.updateMatrix()
}

/**
 * The explorers' walk clips keep the arms still. While they walk, the hanging arms swing with the stride, each one
 * against the foot on its side (left foot ahead, left arm back), easing in and out as the walk starts and stops.
 */
function swingArms(c: Creature, dt: number) {
  const a = c.arms
  if (!a) return
  a.w += ((c.current === 'walk' ? 1 : 0) - a.w) * (1 - Math.exp(-dt * 6))
  if (a.w < 0.001 && a.kl.base.equals(a.kl.set)) return
  const lz = inModel(a.lf, c.model, ARM.v).z
  const ahead = lz - inModel(a.rf, c.model, ARM.v).z
  const angle = a.w < 0.001 ? 0 : THREE.MathUtils.clamp(ahead * SWING.k, -SWING.max, SWING.max) * a.w
  swingBone(a.l, c.model, angle, a.kl)
  if (a.r) swingBone(a.r, c.model, -angle, a.kr)
}

const HIT_GEO = new THREE.BoxGeometry(1, 1, 1)
const HIT_MAT = new THREE.MeshBasicMaterial()
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

/** Deterministic placement (the same spots on every load, for side-by-side shots). */
function seeded(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Cross-fades to a clip (weights always sum to 1, so no frame shows the bind pose). */
function play(c: Creature, key: string, { once = false, fade = 0.25, timeScale = 1 } = {}) {
  const next = c.actions[key]
  if (!next) return false
  const prev = c.current ? c.actions[c.current] : undefined
  if (prev === next && next.isRunning()) { next.setEffectiveTimeScale(timeScale); return true }
  next.reset()
  next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity)
  next.clampWhenFinished = once
  next.setEffectiveTimeScale(timeScale)
  next.setEffectiveWeight(1)
  next.play()
  if (prev && prev !== next) next.crossFadeFrom(prev, fade, false)
  else if (!prev) next.fadeIn(fade)
  c.current = key
  return true
}

function makeCreature(src: GLTF, id: ExtraId, name: string, phase: number, base = 'idle'): Creature {
  const model = cloneSkinned(src.scene)
  model.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(model)
  const size = box.getSize(new THREE.Vector3())
  const s = SIZE[id]
  const k = s.length ? s.length / Math.max(0.001, size.z) : (s.height ?? 0.4) / Math.max(0.001, size.y)
  model.scale.multiplyScalar(k)
  const c = box.getCenter(new THREE.Vector3())
  model.position.set(-c.x * k, -box.min.y * k, -c.z * k)
  // Taps go to the hit box: ray casts on skinned meshes would pose every vertex on each pointer move.
  model.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; m.raycast = () => {} } })
  const root = new THREE.Group()
  root.name = name
  root.add(model)
  const mixer = new THREE.AnimationMixer(model)
  const actions: Record<string, THREE.AnimationAction> = {}
  // Clip names are <id>_<role> (gazelle_run, explorer_f_point).
  for (const clip of src.animations) actions[clip.name.slice(clip.name.lastIndexOf('_') + 1)] = mixer.clipAction(clip)
  const body = model.getObjectByName(`${id}_body`) ?? null
  const lod = model.getObjectByName(`${id}_lod`) ?? null
  if (lod) lod.visible = false
  const dims = size.multiplyScalar(k)
  const hit = new THREE.Mesh(HIT_GEO, HIT_MAT)
  hit.visible = false
  hit.scale.set(Math.max(0.28, dims.x * 1.25), Math.max(0.22, dims.y * 1.3), Math.max(0.3, dims.z * 1.2))
  hit.userData = { pick: { kind: 'animal', id }, pickAlways: false }
  const nodes: THREE.Object3D[] = []
  model.traverse(o => { o.updateMatrix(); o.matrixAutoUpdate = false; if (o !== model) nodes.push(o) })
  const cr: Creature = {
    id, root, model, mixer, actions, base, current: null, body, lod, far: false, acc: 0, frame: 0, height: dims.y, hit, spare: false, nodes,
    home: new THREE.Vector3(), from: new THREE.Vector3(), target: null, act: 'idle', t: 0, wait: 0, lift: 0, yawGoal: null,
    foot: { len: Math.max(dims.x, dims.z), wid: Math.min(dims.x, dims.z) }, arms: null,
  }
  if (id === 'explorer_f' || id === 'explorer_m') {
    const bone = (n: string) => model.getObjectByName(n)
    const l = bone('LeftArm'), r = bone('RightArm'), lf = bone('LeftFoot'), rf = bone('RightFoot')
    // The photographer holds the camera in her right hand: only her left arm swings.
    const keep = (b?: THREE.Object3D) => ({ base: (b?.quaternion ?? new THREE.Quaternion()).clone(), set: new THREE.Quaternion(NaN, NaN, NaN, NaN) })
    if (l && lf && rf) cr.arms = { l, r: id === 'explorer_m' ? r ?? null : null, lf, rf, w: 0, kl: keep(l), kr: keep(r) }
  }
  const first = actions[base] ?? actions.idle
  if (first) {
    play(cr, actions[base] ? base : 'idle')
    first.time = phase * first.getClip().duration
  }
  mixer.addEventListener('finished', e => { if (cr.current && cr.current !== cr.base && e.action === cr.actions[cr.current]) play(cr, cr.base, { fade: 0.35 }) })
  return cr
}

/** Turns towards (x, z) and steps forward, slower while facing away; returns the distance left. */
function steer(c: Creature, x: number, z: number, speed: number, dt: number, turn = 3) {
  const p = c.root.position
  const dx = x - p.x, dz = z - p.z, dist = Math.hypot(dx, dz)
  if (dist < 0.02) return dist
  const d = wrap(Math.atan2(dx, dz) - c.root.rotation.y)
  c.root.rotation.y += d * (1 - Math.exp(-dt * turn))
  const s = Math.min(dist, speed * dt * Math.max(0, Math.cos(d)))
  p.x += Math.sin(c.root.rotation.y) * s
  p.z += Math.cos(c.root.rotation.y) * s
  return dist - s
}

function face(c: Creature, yaw: number, dt: number, rate = 4) {
  c.root.rotation.y += wrap(yaw - c.root.rotation.y) * (1 - Math.exp(-dt * rate))
}

class ExtrasWorld {
  readonly all: Creature[] = []
  croc: Creature | null = null
  private pool: THREE.Vector3[] = []
  readonly herd: Creature[] = []
  private herdWait = 8
  readonly vultures: Creature[] = []
  private perched = false
  private perchRetry = 0
  readonly crew: Creature[] = []
  private crewState: 'hidden' | 'wait' | 'out' | 'none' = 'hidden'
  private crewT = 0
  private crewPoi: THREE.Vector3 | null = null
  /** The photographer stands in the roof hatch (placed by ride(), after the jeep has moved this frame). */
  private riding = false
  private rideM = new THREE.Matrix4()
  private rideInv = new THREE.Matrix4()
  private rideS = new THREE.Vector3()
  private hatch = new THREE.Matrix4().makeTranslation(HATCH.x, HATCH.y, HATCH.z)
  private rnd = seeded(11)

  constructor(srcs: Partial<Record<ExtraId, GLTF>>, private d: Diorama, private route: Route, private t: Terrain) {
    if (srcs.crocodile) this.setupCroc(srcs.crocodile)
    if (srcs.gazelle) this.setupHerd(srcs.gazelle)
    if (srcs.vulture) for (let i = 0; i < 3; i++) {
      const v = makeCreature(srcs.vulture, 'vulture', `extra_vulture_${i}`, i * 0.31)
      v.root.visible = false
      v.spare = i > 0
      this.vultures.push(v)
      this.all.push(v)
    }
    for (const id of ['explorer_f', 'explorer_m'] as const) {
      const s = srcs[id]
      if (!s) continue
      const c = makeCreature(s, id, `extra_${id}`, id === 'explorer_f' ? 0.1 : 0.55)
      c.root.visible = false
      this.crew.push(c)
      this.all.push(c)
    }
  }

  // ---------------------------------------------------------------------------------------------- crocodile
  /** Open water of the hippo plate, with water all round within r. */
  private swimSpot(x: number, z: number, r: number) {
    const t = this.t
    if (!t.waterAt(x, z) || t.tileAt(x, z) !== 'hippo') return false
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2, px = x + Math.sin(a) * r, pz = z + Math.cos(a) * r
      if (!t.waterAt(px, pz) || t.tileAt(px, pz) !== 'hippo') return false
    }
    return true
  }

  private setupCroc(src: GLTF) {
    const water = this.d.root.getObjectByName('water_hippo')
    if (!water) return
    const box = new THREE.Box3().setFromObject(water)
    for (let i = 0; i < 2500 && this.pool.length < 160; i++) {
      const x = THREE.MathUtils.lerp(box.min.x, box.max.x, this.rnd()), z = THREE.MathUtils.lerp(box.min.z, box.max.z, this.rnd())
      if (this.swimSpot(x, z, 0.22)) this.pool.push(new THREE.Vector3(x, 0, z))
    }
    if (!this.pool.length) return
    // Start about 1.8 from the hippo, towards the middle of the river (in view from the hippo stop).
    const hippo = this.d.pois.get('hippo')?.position ?? box.getCenter(new THREE.Vector3())
    const mid = box.getCenter(new THREE.Vector3())
    const score = (v: THREE.Vector3) => -Math.abs(Math.hypot(v.x - hippo.x, v.z - hippo.z) - 1.8) - 0.3 * Math.hypot(v.x - mid.x, v.z - mid.z)
    const c = makeCreature(src, 'crocodile', 'extra_crocodile', 0.2, 'calm')
    // Never near enough to the road for the jeep (where it turns round at the hippo stop) to touch it.
    const clear = this.pool.filter(q => this.t.roadGap(q.x, q.z) > c.foot.len / 2 + 0.08)
    if (clear.length) this.pool = clear
    const start = this.pool.reduce((a, b) => (score(b) > score(a) ? b : a))
    c.root.position.set(start.x, (this.t.waterLevel(start.x, start.z) ?? 0) - CROC_SINK, start.z)
    c.root.rotation.y = this.rnd() * Math.PI * 2
    c.wait = 3
    this.croc = c
    this.all.push(c)
  }

  /** A swim 0.5-1.8 away in open water; while the migration herd crosses, the one that gets closest to it. */
  private crocTarget(p: THREE.Vector3) {
    const hippo = animalWhere.get('hippo')
    const lure = herdState.crossing
    let best: THREE.Vector3 | null = null, bestD = Infinity
    for (let n = 0; n < 16; n++) {
      const q = this.pool[Math.floor(Math.random() * this.pool.length)]
      const dd = Math.hypot(q.x - p.x, q.z - p.z)
      if (dd < 0.5 || dd > 1.8) continue
      if (hippo && Math.hypot(q.x - hippo.x, q.z - hippo.z) < 0.8) continue
      let ok = true
      for (let i = 1, m = Math.ceil(dd / 0.08); i <= m && ok; i++) ok = this.swimSpot(p.x + ((q.x - p.x) * i) / m, p.z + ((q.z - p.z) * i) / m, 0.1)
      if (!ok) continue
      if (!lure) return q.clone()
      // Close in, but stop short of the swimming herd.
      const dl = Math.abs(Math.hypot(q.x - lure.x, q.z - lure.z) - 0.7)
      if (dl < bestD) { bestD = dl; best = q }
    }
    return best ? best.clone() : null
  }

  private updateCroc(dt: number) {
    const c = this.croc
    if (!c) return
    const p = c.root.position
    if (c.act === 'snap') {
      // A lunge out and back along its heading while the jaws snap.
      c.t += dt
      const k = Math.min(1, c.t / 1.4), out = Math.sin(Math.PI * k) * 0.12, yaw = c.root.rotation.y
      p.x = c.from.x + Math.sin(yaw) * out
      p.z = c.from.z + Math.cos(yaw) * out
      c.lift = Math.sin(Math.PI * k) * 0.05
      if (k >= 1) { p.x = c.from.x; p.z = c.from.z; c.lift = 0; c.act = 'rest'; c.wait = 3; play(c, 'calm', { fade: 0.3 }) }
    } else if (c.target) {
      const px = p.x, pz = p.z
      let left = steer(c, c.target.x, c.target.z, 0.07, dt, 1.6)
      if (!this.swimSpot(p.x, p.z, 0.1)) { p.x = px; p.z = pz; left = 0 }
      if (left < 0.04) { c.target = null; c.wait = 5 + Math.random() * 7; play(c, 'calm', { fade: 0.6 }) }
    } else if ((c.wait -= dt) <= 0) {
      const tg = this.crocTarget(p)
      if (tg) { c.target = tg; play(c, 'walk', { timeScale: 0.7, fade: 0.6 }) } else c.wait = 2
    }
    const lvl = this.t.waterLevel(p.x, p.z)
    if (lvl !== null) p.y += (lvl - CROC_SINK + c.lift - p.y) * (1 - Math.exp(-dt * 6))
  }

  private snap(angry: boolean) {
    const c = this.croc
    if (!c || c.act === 'snap') return
    const p = c.root.position
    spawnEffect({ kind: 'ripple', position: p.clone().setY(this.t.waterLevel(p.x, p.z) ?? p.y), color: '#dff6ff', radius: angry ? 1.2 : 0.6, count: 3, duration: 2 })
    if (!angry) { if (!c.target) play(c, 'idle', { once: true, fade: 0.3 }); return }
    c.target = null
    c.act = 'snap'
    c.t = 0
    c.from.copy(p)
    play(c, 'angry', { fade: 0.1, timeScale: 0.8 })
    spawnEffect({ kind: 'burst', position: p.clone(), color: '#bfe8ff', count: 50, size: 0.03, spread: 1.2, speed: 1.1, duration: 1.4 })
    sfx.splash()
  }

  // ------------------------------------------------------------------------------------------------ gazelles
  /** Open grass on the cheetah's plate: dry, flat, off the props and the road. */
  private grazeSpot(x: number, z: number) {
    const t = this.t, h = t.height(x, z)
    if (h === null || t.tileAt(x, z) !== 'cheetah' || t.waterAt(x, z) || !t.free(x, z, 0.16)) return false
    for (const [dx, dz] of [[0.15, 0], [-0.15, 0], [0, 0.15], [0, -0.15]]) {
      const g = t.height(x + dx, z + dz)
      if (g === null || Math.abs(g - h) > 0.04 || t.tileAt(x + dx, z + dz) !== 'cheetah') return false
    }
    return this.route.nearest(new THREE.Vector3(x, h, z)).distance > 0.4
  }

  private setupHerd(src: GLTF) {
    const cheetah = this.d.pois.get('cheetah')?.position
    if (!cheetah) return
    const offs = [[0, 0], [0.3, 0.12], [-0.26, 0.2], [0.12, -0.3], [-0.22, -0.24]]
    for (let n = 0; n < 1500; n++) {
      const a = this.rnd() * Math.PI * 2, r = 1.3 + this.rnd() * 1.4
      const x = cheetah.x + Math.sin(a) * r, z = cheetah.z + Math.cos(a) * r
      if (!offs.every(([ox, oz]) => this.grazeSpot(x + ox, z + oz))) continue
      offs.forEach(([ox, oz], i) => {
        const g = makeCreature(src, 'gazelle', `extra_gazelle_${i}`, (i * 0.23) % 1)
        const gx = x + ox, gz = z + oz
        g.root.position.set(gx, this.t.height(gx, gz) ?? cheetah.y, gz)
        g.root.rotation.y = this.rnd() * Math.PI * 2
        g.home.set(ox, 0, oz)
        g.wait = 2 + this.rnd() * 6
        g.spare = i >= 3
        this.herd.push(g)
        this.all.push(g)
      })
      return
    }
  }

  private herdCenter() {
    const c = new THREE.Vector3()
    this.herd.forEach(g => c.add(g.root.position))
    return c.divideScalar(Math.max(1, this.herd.length))
  }

  /** The herd drifts on to fresh grass nearby, each keeping its place in the group. */
  private moveHerd() {
    const cheetah = this.d.pois.get('cheetah')?.position
    const c = this.herdCenter()
    for (let n = 0; n < 12; n++) {
      const a = Math.random() * Math.PI * 2, r = 0.5 + Math.random() * 0.7
      const x = c.x + Math.sin(a) * r, z = c.z + Math.cos(a) * r
      if (cheetah && Math.hypot(x - cheetah.x, z - cheetah.z) > 3.2) continue
      const goals = this.herd.map(g => new THREE.Vector3(x + g.home.x, 0, z + g.home.z))
      if (!goals.every((q, i) => this.grazeSpot(q.x, q.z) && walkable(this.t, 'cheetah', this.herd[i].root.position.x, this.herd[i].root.position.z, q.x, q.z, false, 0.06, this.herd[i].foot))) continue
      this.herd.forEach((g, i) => { g.target = goals[i]; g.act = 'walk'; play(g, 'walk', { fade: 0.4 }) })
      return
    }
  }

  /** The jeep is waiting for the gazelles: unless they are on the move already, they run off away from it. */
  shoo(x: number, z: number) {
    if (this.herd.some(g => g.target)) return
    this.flee(new THREE.Vector3(x, 0, z))
  }

  private flee(from: THREE.Vector3) {
    for (const g of this.herd) {
      const p = g.root.position
      let dx = p.x - from.x, dz = p.z - from.z
      const len = Math.hypot(dx, dz)
      if (len < 0.01) { const a = Math.random() * Math.PI * 2; dx = Math.sin(a); dz = Math.cos(a) } else { dx /= len; dz /= len }
      let goal: THREE.Vector3 | null = null
      for (const dist of [1.4, 1.0, 0.7]) {
        for (const deg of [0, 30, -30, 60, -60, 100, -100]) {
          const a = THREE.MathUtils.degToRad(deg + (Math.random() - 0.5) * 16)
          const x = p.x + (dx * Math.cos(a) + dz * Math.sin(a)) * dist, z = p.z + (dz * Math.cos(a) - dx * Math.sin(a)) * dist
          if (walkable(this.t, 'cheetah', p.x, p.z, x, z, false, 0.06, g.foot)) { goal = new THREE.Vector3(x, 0, z); break }
        }
        if (goal) break
      }
      if (!goal) continue
      g.target = goal
      g.act = 'flee'
      g.t = 0
      play(g, 'run', { fade: 0.15, timeScale: 1.1 })
    }
    spawnEffect({ kind: 'burst', position: this.herdCenter(), color: '#d9b77a', count: 36, size: 0.03, spread: 1.3, duration: 1.4 })
  }

  /** Stotting: a stiff-legged jump on the spot, one after the other. */
  private stot() {
    this.herd.forEach((g, i) => {
      if (g.target) return
      g.act = 'stot'
      g.t = -i * 0.09
      play(g, 'calm', { once: true, fade: 0.2 })
    })
  }

  private updateHerd(dt: number) {
    if (!this.herd.length) return
    const t = this.t
    let busy = false
    for (const g of this.herd) {
      const p = g.root.position
      if (g.act === 'stot') {
        g.t += dt
        g.lift = 0.07 * Math.abs(Math.sin((Math.max(0, g.t) * Math.PI) / 0.32))
        if (g.t > 0.64) { g.act = 'idle'; g.lift = 0 }
      } else if (g.target) {
        const flee = g.act === 'flee'
        const px = p.x, pz = p.z, ry = g.root.rotation.y
        let left = steer(g, g.target.x, g.target.z, flee ? 0.75 : 0.11, dt, flee ? 6 : 3)
        if (t.tileAt(p.x, p.z) !== 'cheetah' || t.waterAt(p.x, p.z) || !t.free(p.x, p.z, 0.05)) { p.x = px; p.z = pz; left = 0 }
        // Not onto the jeep's road or into the jeep.
        else if (!roomOk(jeepRoom(t, p.x, p.z, g.root.rotation.y, g.foot), jeepRoom(t, px, pz, ry, g.foot))) { p.x = px; p.z = pz; g.root.rotation.y = ry; left = 0 }
        if (flee) { g.t += dt; g.lift = g.t < 0.9 ? 0.06 * Math.abs(Math.sin(g.t * 9)) : 0 }
        if (left < 0.03) {
          g.target = null
          g.lift = 0
          if (flee) { g.act = 'settle'; g.wait = 0.8; play(g, 'walk', { fade: 0.3 }) } else { g.act = 'idle'; play(g, 'idle', { fade: 0.4 }) }
        }
        busy = true
      } else if (g.act === 'settle') {
        if ((g.wait -= dt) <= 0) { g.act = 'idle'; g.wait = 3 + Math.random() * 5; play(g, 'idle', { fade: 0.4 }) }
        busy = true
      } else if ((g.wait -= dt) <= 0) {
        // Head up for a look round now and then while grazing.
        play(g, 'calm', { once: true, fade: 0.3 })
        g.wait = 7 + Math.random() * 9
      }
      const y = t.height(p.x, p.z)
      if (y !== null) p.y = y + g.lift
    }
    if (!busy && (this.herdWait -= dt) <= 0) { this.herdWait = 9 + Math.random() * 8; this.moveHerd() }
  }

  // ------------------------------------------------------------------------------------------------ vultures
  /** Perches on the flat tops of the lion kopje (rocks.glb arrives with the stage 2 props, so this retries). */
  private perch() {
    const rock = this.d.root.getObjectByName('rock_lion')
    if (!rock || !this.vultures.length) return false
    rock.updateWorldMatrix(true, true)
    const box = new THREE.Box3().setFromObject(rock)
    const pos = new THREE.Vector3(), nrm = new THREE.Vector3(), nm = new THREE.Matrix3()
    const tops: THREE.Vector3[] = []
    rock.traverse(o => {
      const m = o as THREE.Mesh
      if (!m.isMesh) return
      const P = m.geometry.getAttribute('position'), N = m.geometry.getAttribute('normal')
      if (!P || !N) return
      nm.getNormalMatrix(m.matrixWorld)
      for (let i = 0; i < P.count; i++) {
        pos.fromBufferAttribute(P, i).applyMatrix4(m.matrixWorld)
        if (pos.y < box.max.y - 0.75) continue
        nrm.fromBufferAttribute(N, i).applyMatrix3(nm).normalize()
        if (nrm.y > 0.85) tops.push(pos.clone())
      }
    })
    tops.sort((a, b) => b.y - a.y)
    const picked: THREE.Vector3[] = []
    for (const p of tops) {
      if (picked.every(q => Math.hypot(q.x - p.x, q.z - p.z) > 0.34)) picked.push(p)
      if (picked.length === this.vultures.length) break
    }
    if (!picked.length) return false
    const c = box.getCenter(new THREE.Vector3())
    this.vultures.forEach((v, i) => {
      const p = picked[i]
      if (!p) return
      v.home.copy(p)
      v.root.position.copy(p)
      v.root.rotation.y = Math.atan2(p.x - c.x, p.z - c.z) + (this.rnd() - 0.5) * 1.2
      v.root.visible = true
      v.wait = 6 + this.rnd() * 10
    })
    return true
  }

  private startle() {
    this.vultures.forEach((v, i) => {
      if (!v.root.visible) return
      v.act = 'startle'
      v.t = -i * 0.12
      play(v, 'fly', { fade: 0.12, timeScale: 1.3 })
      spawnEffect({ kind: 'burst', position: v.root.position.clone().setY(v.root.position.y + v.height * 0.6), color: '#6d5a47', count: 10, size: 0.025, spread: 0.6, gravity: 0.6, duration: 1.4 })
    })
  }

  private updateVultures(dt: number) {
    if (!this.perched) {
      if ((this.perchRetry -= dt) <= 0) { this.perchRetry = 1; this.perched = this.perch() }
      return
    }
    for (const v of this.vultures) {
      if (!v.root.visible) continue
      if (v.act === 'startle') {
        v.t += dt
        v.lift = v.t > 0 && v.t < 1.1 ? Math.sin((Math.PI * v.t) / 1.1) * 0.12 : 0
        if (v.t > 1.6) { v.act = 'idle'; play(v, 'idle', { fade: 0.4 }) }
      } else if (v.act === 'turn') {
        v.t += dt
        if (v.yawGoal !== null) face(v, v.yawGoal, dt, 3)
        if (v.t > 1.1) { v.act = 'idle'; v.yawGoal = null; play(v, 'idle', { fade: 0.4 }) }
      } else if ((v.wait -= dt) <= 0) {
        // Shuffles round to look another way.
        v.wait = 8 + Math.random() * 12
        v.act = 'turn'
        v.t = 0
        v.yawGoal = v.root.rotation.y + (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random() * 0.6)
        play(v, 'walk', { fade: 0.3, timeScale: 0.8 })
      }
      v.root.position.y = v.home.y + v.lift
    }
  }

  // ---------------------------------------------------------------------------------------------------- crew
  /** Both explorers get out on the side of the stop's animal (else the other side), facing it. */
  private stepOut(at: TileId) {
    const P = jeepState.position
    const F = new THREE.Vector3(jeepState.forward.x, 0, jeepState.forward.z).normalize()
    const S = new THREE.Vector3(F.z, 0, -F.x)
    const poi = this.d.pois.get(at)?.position ?? null
    this.crewPoi = poi
    const prefer = poi ? Math.sign(S.x * (poi.x - P.x) + S.z * (poi.z - P.z)) || 1 : 1
    const ok = (x: number, z: number) => {
      const h = this.t.height(x, z)
      return h !== null && Math.abs(h - P.y) < 0.2 && !this.t.waterAt(x, z) && this.t.free(x, z, 0.07)
    }
    for (const side of [prefer, -prefer]) for (const out of [0.5, 0.38]) {
      const spots = [[out, 0.14], [out - 0.04, -0.3]].map(([s, f]) => new THREE.Vector3(P.x + S.x * s * side + F.x * f, 0, P.z + S.z * s * side + F.z * f))
      if (!spots.every(v => ok(v.x, v.z))) continue
      this.crew.forEach((c, i) => {
        const goal = spots[i] ?? spots[0]
        const f = i ? -0.12 : 0.08
        const dx = P.x + S.x * 0.2 * side + F.x * f, dz = P.z + S.z * 0.2 * side + F.z * f
        c.root.position.set(dx, this.t.height(dx, dz) ?? P.y, dz)
        // Upright again (in the hatch she leans with the jeep).
        c.root.rotation.set(0, Math.atan2(goal.x - dx, goal.z - dz), 0)
        c.target = goal
        c.wait = 0
        c.root.visible = true
        play(c, 'walk', { fade: 0.15 })
      })
      return true
    }
    return false
  }

  private updateCrew(dt: number) {
    if (!this.crew.length) return
    const g = useGame.getState()
    const show = g.status === 'ready' && !jeepState.moving && !g.dest
    if (!show) {
      if (this.crewState !== 'hidden') {
        this.crew.forEach(c => { c.root.visible = false; c.target = null })
        this.crewState = 'hidden'
      }
      // On the road the photographer rides standing in the roof hatch, head and shoulders out (ride() places her).
      const f = this.crew.find(c => c.id === 'explorer_f')
      this.riding = !!f && g.status === 'ready'
      if (f && this.riding) {
        f.root.visible = true
        if (f.current !== 'idle' && f.current !== 'calm') play(f, 'idle', { fade: 0.2 })
      }
      return
    }
    if (this.crewState === 'hidden') { this.crewState = 'wait'; this.crewT = 0 }
    // No room to get out at this stop: she stays in the hatch.
    if (this.crewState === 'none') return
    this.crewT += dt
    if (this.crewState === 'wait') {
      if (this.crewT >= 0.7) {
        this.crewState = this.stepOut(g.at) ? 'out' : 'none'
        this.riding = this.crewState === 'none' && this.riding
      }
      return
    }
    for (const c of this.crew) {
      const p = c.root.position
      if (c.target) {
        if (steer(c, c.target.x, c.target.z, 0.4, dt, 8) < 0.02) {
          c.target = null
          play(c, 'idle', { fade: 0.35 })
          c.wait = c.id === 'explorer_f' ? 1.2 : 3
        }
      } else {
        if (this.crewPoi) face(c, Math.atan2(this.crewPoi.x - p.x, this.crewPoi.z - p.z), dt, 3)
        if (c.wait > 0 && (c.wait -= dt) <= 0) play(c, 'calm', { once: true, fade: 0.3 })
      }
      const y = this.t.height(p.x, p.z)
      if (y !== null) p.y = y
    }
  }

  /**
   * The photographer in the roof hatch rides on the jeep's body (its bounce, sway and the honk's shake included):
   * her root is the body's frame times HATCH. Runs after the jeep has moved this frame (useFrame priority 0.5 in
   * Extras below); placed from jeepState before, she trailed the jeep by a frame (up to 4 cm at full speed) and
   * swayed out of step with it, so her chest and camera went through the roof.
   */
  ride(body: THREE.Object3D | undefined) {
    const f = this.crew.find(c => c.id === 'explorer_f')
    if (!this.riding || !f || !body) return
    body.updateWorldMatrix(true, false)
    this.rideM.multiplyMatrices(body.matrixWorld, this.hatch)
    if (f.root.parent) this.rideM.premultiply(this.rideInv.copy(f.root.parent.matrixWorld).invert())
    this.rideM.decompose(f.root.position, f.root.quaternion, this.rideS)
  }

  // -------------------------------------------------------------------------------------------------- shared
  react(id: ExtraId, angry: boolean, from?: THREE.Vector3) {
    switch (id) {
      case 'crocodile': this.snap(angry); break
      case 'gazelle': if (angry) this.flee(from ?? jeepState.position); else this.stot(); break
      case 'vulture': this.startle(); break
      default: {
        const c = this.crew.find(x => x.id === id)
        if (c?.root.visible && !c.target) play(c, 'calm', { once: true, fade: 0.25 })
      }
    }
  }

  /** 'lite' render tier: the spare gazelles and vultures stay out (fewer draws and skeletons per frame). */
  lite = false
  private frustum = new THREE.Frustum()
  private pm = new THREE.Matrix4()
  private sphere = new THREE.Sphere()

  update(dt: number, cam: THREE.PerspectiveCamera, viewH: number) {
    this.updateCroc(dt)
    this.updateHerd(dt)
    this.updateVultures(dt)
    this.updateCrew(dt)
    const k = viewH / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov ?? 45) / 2))
    this.frustum.setFromProjectionMatrix(this.pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse))
    for (const c of this.all) {
      const kept = !(this.lite && c.spare)
      c.model.visible = kept
      const shown = c.root.visible && kept
      c.hit.userData.pickAlways = shown
      c.hit.position.set(c.root.position.x, c.root.position.y + c.height * 0.5, c.root.position.z)
      c.hit.rotation.y = c.root.rotation.y
      if (!shown) continue
      // Off screen: the clip pauses (no mixer or skeleton work for a creature nobody sees).
      if (!this.frustum.intersectsSphere(this.sphere.set(c.hit.position, Math.max(0.3, c.height)))) { c.acc = 0; continue }
      const px = (c.height * k) / Math.max(0.05, cam.position.distanceTo(c.root.position))
      const far = c.far ? px < LOD_OUT : px < LOD_IN
      if (far !== c.far) {
        c.far = far
        if (c.lod && c.body) { c.body.visible = !far; c.lod.visible = far }
      }
      // Far creatures are a few pixels tall: every third frame is enough for their clips.
      c.acc += dt
      if (!c.far || ++c.frame % 3 === 0) {
        c.mixer.update(c.acc)
        for (const n of c.nodes) n.updateMatrix()
        swingArms(c, c.acc)
        c.acc = 0
      }
    }
  }

  probe(ready: boolean) {
    const r = (v: THREE.Vector3) => [+v.x.toFixed(2), +v.y.toFixed(2), +v.z.toFixed(2)]
    return {
      ready,
      crocodile: this.croc ? { at: r(this.croc.root.position), act: this.croc.target ? 'swim' : this.croc.act, clip: this.croc.current } : null,
      gazelles: this.herd.map(g => g.act),
      vultures: this.vultures.filter(v => v.root.visible).length,
      vultureActs: this.vultures.map(v => v.act),
      crew: this.crewState,
      members: this.crew.map(c => ({ id: c.id, at: r(c.root.position), to: c.target ? r(c.target) : null, clip: c.current, shown: c.root.visible })),
      jeep: r(jeepState.position),
      far: this.all.filter(c => c.root.visible && c.far).map(c => c.id),
    }
  }
}

export function Extras({ diorama, route, terrain, urls }: { diorama: Diorama; route: Route; terrain: Terrain; urls?: Record<string, string> }) {
  const [srcs, setSrcs] = useState<Partial<Record<ExtraId, GLTF>> | null>(null)
  const [ready, setReady] = useState(false)
  const group = useMemo(() => { const g = new THREE.Group(); g.name = 'extras'; g.visible = false; return g }, [])
  const gl = useThree(s => s.gl) as unknown as WebGPURenderer
  const scene = useThree(s => s.scene)
  const get = useThree(s => s.get)
  const lite = useQuality(s => s.quality === 'lite')
  const reaction = useGame(s => s.reaction)

  useEffect(() => {
    if (!urls) return
    let alive = true
    const loaded: GLTF[] = []
    ;(async () => {
      await afterFirstScreen()
      // After the ten core animals: the stops are about them.
      const t0 = performance.now()
      while (alive && performance.now() - t0 < 30000 && ![...animalProbes.values()].every(p => p().model)) await new Promise(r => setTimeout(r, 500))
      if (!alive) return
      const got = await Promise.all(IDS.map(async id => {
        const u = urls[id]
        if (!u) return null
        try {
          // Shared: the migration herd (Herd.tsx) uses the gazelle's far mesh too.
          const g = await loadShared(asset(u), m => tintExtra(id, m))
          loaded.push(g)
          return [id, g] as const
        } catch (err) {
          console.warn(`extra model ${id}`, err)
          return null
        }
      }))
      if (alive) setSrcs(Object.fromEntries(got.filter(e => e !== null)) as Partial<Record<ExtraId, GLTF>>)
    })()
    return () => {
      alive = false
      loaded.forEach(g => disposeObject(g.scene))
      IDS.forEach(id => { if (urls[id]) forgetShared(asset(urls[id])) })
    }
  }, [urls])

  const world = useMemo(() => (srcs ? new ExtrasWorld(srcs, diorama, route, terrain) : null), [srcs, diorama, route, terrain])

  // Their render pipelines are built before they show (as for stage 2), not on first sight.
  // The gazelles and the crocodile keep clear of the jeep, and it waits for them; gazelles in its way run off.
  useEffect(() => {
    if (!world) return
    const mine = [...world.herd, ...(world.croc ? [world.croc] : [])]
    mine.forEach(c => bodies.set(c.root.name, { o: c.root, len: c.foot.len, wid: c.foot.wid, shoo: c.id === 'gazelle' ? (x, z) => world.shoo(x, z) : undefined }))
    return () => { mine.forEach(c => bodies.delete(c.root.name)) }
  }, [world])

  useEffect(() => {
    if (!world) return
    world.all.forEach(c => group.add(c.root, c.hit))
    let alive = true
    precompile(gl, scene, get().camera).catch(() => {}).finally(() => { if (alive) { group.visible = true; setReady(true) } })
    return () => { alive = false; world.all.forEach(c => { group.remove(c.root, c.hit); c.mixer.stopAllAction() }) }
  }, [world, group, gl, scene, get])

  // The crocodile lies in the water (no shadow); the 'lite' tier drops the others' shadows and the spares too.
  useEffect(() => {
    if (!world) return
    world.lite = lite
    world.all.forEach(c => c.model.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.castShadow = !lite && c.id !== 'crocodile' }))
  }, [world, lite])

  useEffect(() => {
    if (!world) return
    const taps = new Map<ExtraId, number[]>()
    const ids = [...new Set(world.all.map(c => c.id))]
    for (const id of ids) animalTaps.set(id, () => {
      sfx.unlock()
      const now = performance.now() / 1000
      const list = [...(taps.get(id) ?? []).filter(t => now - t < 2.2), now]
      const angry = list.length >= 3
      taps.set(id, angry ? [] : list)
      world.react(id, angry)
      sfx.click()
      useGame.getState().say(SAY[id][angry ? 'angry' : 'calm'], angry ? 'angry' : 'calm')
    })
    return () => { ids.forEach(id => animalTaps.delete(id)) }
  }, [world])

  // The herd bolts when the cheetah sprints; the vultures flinch when the lion roars.
  useEffect(() => {
    if (!world || !reaction || reaction.mood !== 'angry') return
    if (reaction.id === 'cheetah') world.react('gazelle', true, animalWhere.get('cheetah'))
    else if (reaction.id === 'lion') world.react('vulture', true)
  }, [reaction, world])

  useEffect(() => {
    extrasProbe.get = () => (world ? world.probe(ready) : { ready: false })
    return () => { extrasProbe.get = () => null }
  }, [world, ready])

  useFrame((state, rawDt) => {
    if (!world || !group.visible) return
    world.update(Math.min(rawDt, 0.05), state.camera as THREE.PerspectiveCamera, state.size.height)
  })
  // After every priority-0 callback (the jeep's drive included), before PostFX renders at priority 1.
  const jeepBody = useMemo(() => ({ o: undefined as THREE.Object3D | undefined }), [])
  useFrame(() => {
    if (!world || !group.visible) return
    if (!jeepBody.o?.parent) jeepBody.o = scene.getObjectByName('jeep_body')
    world.ride(jeepBody.o)
  }, 0.5)
  return <primitive object={group} />
}
