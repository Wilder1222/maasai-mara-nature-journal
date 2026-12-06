// Walking on the board and keeping clear of the jeep, shared by the ten species (Animals.tsx), the P2 creatures
// (Extras.tsx), the jeep (Jeep.tsx: what is in its way) and the ?debug helpers. The footprints of everything that
// walks are listed in runtime.ts `bodies`; the ground the jeep drives over is Terrain.roadGap.
import * as THREE from 'three'
import type { Terrain } from './terrain'
import { jeepState } from './runtime'

/**
 * Signed distance on the ground from (px, pz) to a box centred at (cx, cz), turned by `yaw` (nose along +Z),
 * half sizes hx and hz: negative inside.
 */
export function boxGap(px: number, pz: number, cx: number, cz: number, yaw: number, hx: number, hz: number) {
  const dx = px - cx, dz = pz - cz, c = Math.cos(yaw), s = Math.sin(yaw)
  const qx = Math.abs(dx * c - dz * s) - hx, qz = Math.abs(dx * s + dz * c) - hz
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0)
}

/** Distance on the ground from (x, z) to the jeep's body where it is now (negative inside). */
export const jeepGap = (x: number, z: number) => boxGap(x, z, jeepState.position.x, jeepState.position.z, jeepState.yaw, jeepState.hx, jeepState.hz)

/**
 * An animal's footprint as three circles along its heading (back, middle, front), radius half its width, so a long
 * body (an elephant, a giraffe) keeps clear of the jeep by its nose and tail too. Calls `fn` with each centre;
 * returns the smallest `fn` minus the radius.
 */
export function footGap(x: number, z: number, yaw: number, len: number, wid: number, fn: (x: number, z: number) => number) {
  const r = wid / 2, a = Math.max(0, len / 2 - r), fx = Math.sin(yaw) * a, fz = Math.cos(yaw) * a
  return Math.min(fn(x - fx, z - fz), fn(x, z), fn(x + fx, z + fz)) - r
}

/** World heading (radians round +Y, 0 = +Z) of an object. */
const FWD = new THREE.Vector3()
export function yawOf(o: THREE.Object3D) { o.getWorldDirection(FWD); return Math.atan2(FWD.x, FWD.z) }

/** Room kept between an animal and the jeep's path or body (board units): a gap you can see, not a touch. */
export const PAD = 0.12
export interface Foot { len: number; wid: number }

/** How far an animal's footprint at (x, z), heading yaw, is from the road the jeep drives on and from the jeep. */
export function jeepRoom(t: Terrain, x: number, z: number, yaw: number, f: Foot) {
  return footGap(x, z, yaw, f.len, f.wid, (cx, cz) => Math.min(t.roadGap(cx, cz), jeepGap(cx, cz)))
}

/** A step is fine when it ends clear of the jeep, or further from it than before (on its way out). */
export const roomOk = (next: number, now: number) => next >= PAD || next > now + 1e-4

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

/**
 * Asked by the jeep (it is waiting on the road): a walk away from it, to the clearest of a few places 0.3-1.1 units
 * off, roughly away from the jeep. Null when no walk gets clearer.
 */
export function stepAside(t: Terrain, tile: string, from: THREE.Vector3, yaw: number, jx: number, jz: number, water: boolean, r: number, foot: Foot) {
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
