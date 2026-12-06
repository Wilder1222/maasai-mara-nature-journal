// The herd's far meshes, animated by a vertex animation texture baked from their own clips.
import * as THREE from 'three/webgpu'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { Fn, cos, float, floor, fract, int, ivec2, mix, normalLocal, normalize, sin, smoothstep, textureLoad, time, vec3, vertexIndex } from 'three/tsl'
import { albedoFor } from '../Animals'
import { HEIGHT } from './rules'
import type { Kind } from './rules'

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL node graphs are typed loosely here */
type Node = any

// --------------------------------------------------------------------------------------- vertex animation

interface Clip { start: number; frames: number; dur: number }
/** reach: how far the mesh goes from the animal's centre on the ground (its nose, its tail), board units. */
export interface Vat { tex: THREE.DataTexture; rows: number; idle: Clip; walk: Clip; run: Clip | null; geometry: THREE.InstancedBufferGeometry; material: THREE.MeshStandardMaterial; reach: number }

/**
 * Bakes the far mesh's idle, walk and (if any) run clips into a texture: x = vertex, y = frame; the first half of
 * the rows hold positions, the second half normals. Positions are model space, scaled to `height`, feet at y = 0,
 * facing +z (as the creatures elsewhere).
 */
export function bakeVat(src: GLTF, meshName: string, kind: Kind, clips: { idle: string; walk: string; run?: string }): Vat | null {
  const model = cloneSkinned(src.scene)
  let mesh: THREE.SkinnedMesh | null = null
  model.getObjectByName(meshName)?.traverse(o => { if (!mesh && (o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh })
  const sk = mesh as THREE.SkinnedMesh | null
  if (!sk) return null
  const find = (name: string) => src.animations.find(a => a.name === name || a.name.endsWith(`_${name}`)) ?? null
  const list: [keyof typeof clips, THREE.AnimationClip, number][] = []
  for (const [key, name, frames] of [['idle', clips.idle, 40], ['walk', clips.walk, 24], ['run', clips.run, 12]] as const) {
    const c = name ? find(name) : null
    if (c) list.push([key, c, frames])
  }
  if (!list.some(l => l[0] === 'idle') || !list.some(l => l[0] === 'walk')) return null
  const geo = sk.geometry
  const P = geo.getAttribute('position'), N = geo.getAttribute('normal'), SI = geo.getAttribute('skinIndex'), SW = geo.getAttribute('skinWeight')
  const nv = P.count, total = list.reduce((s, l) => s + l[2], 0)
  const pos = new Float32Array(nv * total * 3), nrm = new Float32Array(nv * total * 3)
  const mixer = new THREE.AnimationMixer(model)
  const bones = sk.skeleton.bones, inv = sk.skeleton.boneInverses
  const mats = bones.map(() => new THREE.Matrix4())
  const v = new THREE.Vector3(), nn = new THREE.Vector3(), a = new THREE.Vector3(), an = new THREE.Vector3(), tv = new THREE.Vector3(), tn = new THREE.Vector3()
  const out: Record<string, Clip> = {}
  let row = 0
  for (const [key, clip, frames] of list) {
    mixer.stopAllAction()
    const act = mixer.clipAction(clip)
    act.play()
    out[key] = { start: row, frames, dur: clip.duration }
    for (let fr = 0; fr < frames; fr++, row++) {
      act.time = (clip.duration * fr) / frames
      mixer.update(0)
      model.updateMatrixWorld(true)
      for (let b = 0; b < bones.length; b++) mats[b].multiplyMatrices(bones[b].matrixWorld, inv[b])
      for (let k = 0; k < nv; k++) {
        v.fromBufferAttribute(P, k).applyMatrix4(sk.bindMatrix)
        nn.fromBufferAttribute(N, k).transformDirection(sk.bindMatrix)
        a.set(0, 0, 0); an.set(0, 0, 0)
        for (let c = 0; c < 4; c++) {
          const w = SW.getComponent(k, c)
          if (w === 0) continue
          const m = mats[SI.getComponent(k, c)]
          a.addScaledVector(tv.copy(v).applyMatrix4(m), w)
          an.addScaledVector(tn.copy(nn).transformDirection(m), w)
        }
        an.normalize()
        const o = (row * nv + k) * 3
        pos[o] = a.x; pos[o + 1] = a.y; pos[o + 2] = a.z
        nrm[o] = an.x; nrm[o + 1] = an.y; nrm[o + 2] = an.z
      }
    }
  }
  mixer.stopAllAction()
  mixer.uncacheRoot(model)
  // Scale and place from the first idle frame.
  const box = new THREE.Box3()
  for (let k = 0; k < nv; k++) box.expandByPoint(v.fromArray(pos, k * 3))
  const s = HEIGHT[kind] / Math.max(1e-4, box.max.y - box.min.y)
  const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2
  let reach = 0
  for (let r = 0; r < total; r++) for (let k = 0; k < nv; k++) { const o = (r * nv + k) * 3; reach = Math.max(reach, Math.hypot(pos[o] - cx, pos[o + 2] - cz) * s) }
  const half = new Uint16Array(nv * total * 2 * 4)
  const f16 = THREE.DataUtils.toHalfFloat
  for (let r = 0; r < total; r++) for (let k = 0; k < nv; k++) {
    const o = (r * nv + k) * 3, ph = (r * nv + k) * 4, nh = ((r + total) * nv + k) * 4
    half[ph] = f16((pos[o] - cx) * s); half[ph + 1] = f16((pos[o + 1] - box.min.y) * s); half[ph + 2] = f16((pos[o + 2] - cz) * s); half[ph + 3] = 0x3c00
    half[nh] = f16(nrm[o]); half[nh + 1] = f16(nrm[o + 1]); half[nh + 2] = f16(nrm[o + 2]); half[nh + 3] = 0
  }
  const tex = new THREE.DataTexture(half, nv, total * 2, THREE.RGBAFormat, THREE.HalfFloatType)
  tex.magFilter = tex.minFilter = THREE.NearestFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  const g = new THREE.InstancedBufferGeometry()
  g.setIndex(geo.getIndex())
  for (const name of ['position', 'normal', 'uv']) { const at = geo.getAttribute(name); if (at) g.setAttribute(name, at) }
  g.instanceCount = 0
  return { tex, rows: total, idle: out.idle, walk: out.walk, run: out.run ?? null, geometry: g, material: sk.material as THREE.MeshStandardMaterial, reach }
}

/** Per-instance boid data for the material: position + heading, velocity + walk phase + speed, kind + body + seed. */
export interface AgentNodes { pos: Node; vel: Node; info: Node }

/** Far mesh posed from the vertex animation texture by each boid's speed and walk phase, turned to its heading. */
export function herdMaterial(vat: Vat, kind: Kind, agent: () => AgentNodes) {
  const src = vat.material
  const m = new THREE.MeshStandardNodeMaterial()
  m.name = `herd_${kind}`
  m.map = src.map ?? null
  m.color.copy(src.color ?? new THREE.Color(1, 1, 1))
  if (kind === 'wildebeest') m.color.multiplyScalar(albedoFor('wildebeest'))
  m.roughness = 0.9
  m.metalness = 0
  const clip = (c: Clip, t: Node) => {
    const f = t.mul(c.frames), f0 = floor(f), w = f.sub(f0)
    const r0 = int(f0.mod(c.frames)).add(c.start), r1 = int(f0.add(1).mod(c.frames)).add(c.start)
    const x = int(vertexIndex)
    const at = (r: Node) => textureLoad(vat.tex, ivec2(x, r)).xyz
    return { p: mix(at(r0), at(r1), w), n: mix(at(r0.add(vat.rows)), at(r1.add(vat.rows)), w) }
  }
  m.positionNode = Fn(() => {
    const { pos: P, vel: V, info: I } = agent()
    const sp = V.w
    const idle = clip(vat.idle, fract(time.div(vat.idle.dur).add(I.z.mul(13.7))))
    const walk = clip(vat.walk, V.z)
    const wWalk = smoothstep(0.01, 0.05, sp)
    let p: Node = mix(idle.p, walk.p, wWalk), n: Node = mix(idle.n, walk.n, wWalk)
    if (vat.run) {
      const run = clip(vat.run, fract(time.div(vat.run.dur).add(I.z.mul(5.3))))
      const wRun = smoothstep(0.34, 0.5, sp)
      p = mix(p, run.p, wRun)
      n = mix(n, run.n, wRun)
    }
    const k = float(0.92).add(fract(I.z.mul(3.1)).mul(0.16))
    const c = cos(P.w), s = sin(P.w)
    const turn = (q: Node) => vec3(q.x.mul(c).add(q.z.mul(s)), q.y, q.z.mul(c).sub(q.x.mul(s)))
    normalLocal.assign(turn(normalize(n)))
    return turn(p.mul(k)).add(P.xyz)
  })()
  return m
}
