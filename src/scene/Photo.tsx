import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { create } from 'zustand'
import { animalHeight, animalWhere, herdState } from './runtime'
import { TILT } from './PostFX'
import { useGame } from '../store/game'
import type { SpeciesId } from '../data/species'

/**
 * Plan 9.1 / 4.7, the photo mode (the female explorer's camera): the tilt-shift focus band follows the animal in
 * the frame, and a shot scores the frame 1-3 stars on its composition and the moment, then goes into the album.
 *
 * Score, for the animal that scores best in the frame (a lead animal of the 10 species, or the migration herd):
 *   composition 0..1  half its size on screen (best between 15 % and 55 % of the frame's height), half how close
 *                     it sits to the centre or a third-line crossing (and not cut off by the edge)
 *   moment 0..1       1 within 3.5 s of an angry reaction (the lion's roar, the cheetah's sprint, the rhino's charge,
 *                     a scattering herd), 0.5 for a calm one, 0 otherwise
 *   stars             points = 1.5 x composition + 1.5 x moment: >= 2.1 three stars, >= 1.05 two, else one
 * So three stars take a temper moment caught in a decent frame; a well-framed calm animal gets two.
 */

const SHORT: Record<SpeciesId | 'herd', string> = {
  elephant: '非洲象', giraffe: '长颈鹿', lion: '雄狮', rhino: '黑犀牛', leopard: '花豹',
  zebra: '斑马', cheetah: '猎豹', hippo: '河马', buffalo: '非洲水牛', wildebeest: '角马', herd: '迁徙兽群',
}
const ANGRY: Record<SpeciesId | 'herd', string> = {
  elephant: '大象扬鼻假冲锋', giraffe: '长颈鹿昂首预警', lion: '雄狮咆哮', rhino: '黑犀牛刨土冲撞', leopard: '花豹跃上树梢',
  zebra: '斑马群绕圈示威', cheetah: '猎豹冲刺', hippo: '河马张口示威', buffalo: '水牛踏步逼近', wildebeest: '角马甩头蹬地', herd: '兽群受惊散开',
}
const CALM: Record<SpeciesId | 'herd', string> = {
  elephant: '大象扇耳问好', giraffe: '长颈鹿低头凑近', lion: '雄狮慵懒回望', rhino: '犀牛甩尾', leopard: '花豹眯眼',
  zebra: '斑马竖耳', cheetah: '猎豹轻跳', hippo: '河马潜水冒泡', buffalo: '水牛甩头', wildebeest: '角马摇尾', herd: '兽群骚动',
}

const ANCHORS: [number, number][] = [[0.5, 0.5], [1 / 3, 1 / 3], [2 / 3, 1 / 3], [1 / 3, 2 / 3], [2 / 3, 2 / 3]]
const MOMENT_MS = 3500

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

export interface Framing {
  subject: SpeciesId | 'herd' | null
  label: string
  /** Screen position of the subject (0..1, 0 at the top) and its height as a share of the frame. */
  x: number; y: number; size: number
  comp: number
  moment: number
  stars: 0 | 1 | 2 | 3
  caption: string
  notes: string[]
}

const NONE: Framing = { subject: null, label: '', x: 0.5, y: 0.55, size: 0, comp: 0, moment: 0, stars: 0, caption: '', notes: [] }

/** What the viewfinder sees now (a few times a second), for the overlay's hints. */
export const useFraming = create<{ f: Framing }>(() => ({ f: NONE }))

const top = new THREE.Vector3(), bot = new THREE.Vector3(), mid = new THREE.Vector3()

function frame(camera: THREE.Camera, aspect: number): Framing {
  const reaction = useGame.getState().reaction
  const now = performance.now()
  let best: Framing = NONE, bestScore = -1
  const consider = (id: SpeciesId | 'herd', at: THREE.Vector3, h: number, moment: number) => {
    mid.copy(at).setY(at.y + h * 0.5).project(camera)
    if (mid.z > 1 || Math.abs(mid.x) > 1.02 || Math.abs(mid.y) > 1.02) return
    top.copy(at).setY(at.y + h).project(camera)
    bot.copy(at).project(camera)
    const x = (mid.x + 1) / 2, y = (1 - mid.y) / 2
    const size = Math.abs(top.y - bot.y) / 2
    const sizeK = smooth(0.05, 0.15, size) * (1 - 0.6 * smooth(0.55, 0.85, size))
    let dmin = Infinity
    for (const [ax, ay] of ANCHORS) dmin = Math.min(dmin, Math.hypot((x - ax) * aspect, y - ay))
    const edge = Math.min(x, 1 - x, y, 1 - y)
    const placeK = (1 - smooth(0.05, 0.25, dmin)) * (edge < 0.07 ? 0.4 : 1)
    const comp = 0.5 * sizeK + 0.5 * placeK
    const score = moment * 1.5 + comp
    if (score <= bestScore) return
    bestScore = score
    const points = comp * 1.5 + moment * 1.5
    const stars = points >= 2.1 ? 3 : points >= 1.05 ? 2 : 1
    const notes = [
      size < 0.08 ? '动物太小：拉近一点' : size > 0.7 ? '太近了，退后一点' : '大小合适',
      placeK > 0.6 ? '位置好：在中心或三分线上' : '把动物放到中心或三分线交点',
      moment >= 1 ? '抓住了发脾气的瞬间！' : moment > 0 ? '它正在回应你' : '点一下或连点 3 下动物，等它发脾气再按快门',
    ]
    best = {
      subject: id, label: SHORT[id], x, y, size, comp, moment, stars: stars as 1 | 2 | 3,
      caption: moment >= 1 ? ANGRY[id] : moment > 0 ? CALM[id] : SHORT[id], notes,
    }
  }
  animalWhere.forEach((p, id) => {
    const r = reaction && reaction.id === id && now - reaction.at < MOMENT_MS ? reaction : null
    consider(id as SpeciesId, p, animalHeight.get(id) ?? 0.5, r ? (r.mood === 'angry' ? 1 : 0.5) : 0)
  })
  if (herdState.centre) consider('herd', herdState.centre, 0.27, herdState.fear > 0.45 ? 1 : herdState.fear > 0.15 ? 0.5 : 0)
  return best
}

export interface Shot { framing: Framing; blob: Blob | null; w: number; h: number; ms: { frame: number; copy: number; jpeg: number } }
let pending: ((s: Shot) => void) | null = null
let asked = 0

/** Takes a photo of the next frame (the canvas as drawn, without the HTML overlay). */
export function takeShot(): Promise<Shot> {
  asked = performance.now()
  return new Promise(resolve => { pending = resolve })
}

/** For the ?debug helpers: the current framing. */
export const photoProbe: { get: () => Framing } = { get: () => useFraming.getState().f }

const THUMB_W = 960

export function PhotoRig() {
  const camera = useThree(s => s.camera)
  const gl = useThree(s => s.gl)
  const size = useThree(s => s.size)
  const photo = useGame(s => s.photo)
  const t = useRef(0)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => { if (!photo) { TILT.amount.value = 0; useFraming.setState({ f: NONE }) } }, [photo])
  useFrame((_, dt) => {
    if (!useGame.getState().photo) return
    // Ease the blur in over about half a second; the focus band glides to the subject.
    TILT.amount.value = Math.min(1, TILT.amount.value + dt * 2)
    if ((t.current -= dt) <= 0) {
      t.current = 0.15
      const f = frame(camera, size.width / Math.max(1, size.height))
      useFraming.setState({ f })
    }
    const f = useFraming.getState().f
    const goal = f.subject ? THREE.MathUtils.clamp(f.y, 0.2, 0.85) : 0.55
    TILT.focus.value += (goal - TILT.focus.value) * (1 - Math.exp(-dt * 4))
    TILT.band.value = THREE.MathUtils.clamp((f.subject ? f.size * 0.7 : 0.1), 0.07, 0.22)
  })
  // After the post stack has drawn the frame (priority 1): the canvas still holds it within this task.
  useFrame(() => {
    const done = pending
    if (!done) return
    pending = null
    const t0 = performance.now()
    const f = frame(camera, size.width / Math.max(1, size.height))
    const src = gl.domElement
    const w = THUMB_W, h = Math.round(THUMB_W * src.height / Math.max(1, src.width))
    const ms = { frame: Math.round(t0 - asked), copy: 0, jpeg: 0 }
    // The canvas holds the frame only within this task: copy it scaled to the album size and encode it right away.
    // toDataURL encodes here and now (a few tens of ms, the shutter's moment); toBlob's callback waited 0.6-5 s
    // behind the render loop in tests.
    const c = canvas.current ?? (canvas.current = document.createElement('canvas'))
    c.width = w
    c.height = h
    const g = c.getContext('2d')
    if (!g) { done({ framing: f, blob: null, w, h, ms }); return }
    g.drawImage(src, 0, 0, w, h)
    const t1 = performance.now()
    ms.copy = Math.round(t1 - t0)
    const url = c.toDataURL('image/jpeg', 0.86)
    const bin = atob(url.slice(url.indexOf(',') + 1))
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    ms.jpeg = Math.round(performance.now() - t1)
    done({ framing: f, blob: new Blob([bytes], { type: 'image/jpeg' }), w, h, ms })
  }, 2)
  return null
}
