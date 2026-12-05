import * as THREE from 'three/webgpu'
import { Fn, cos, float, mix, positionWorld, sin, smoothstep, texture, time, uniform, vec2, vec3 } from 'three/tsl'
import { grainTexture } from './gpu/noise'

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL node graphs are typed loosely here */
type Node = any

/**
 * Plan 9.1, the living eco canvas (Eco-State Mask): one small texture over the whole board, painted on the CPU from
 * the state of the fire and water hazards and read by the ground, grass, tuft and water shaders.
 *   r  char: a wildfire's scorched ground, spreading out from the fire while it burns; the regrowth wave clears it
 *   g  renewal: the green ripples of the regrowth after the rain (ground, grass) / the clear-water sparkle and
 *      caustics after purifying (water)
 *   b  oil: the dark green film spreading over polluted water
 *   a  front: the ember line of a spreading fire (ground) / the cyan purifying wave (water)
 * 256 x 256 over the 20 x 20 board: 8 cm a texel; the shaders roughen the edges with the grain noise.
 * The mask is only repainted while a front moves (about 30 times a second), and costs nothing when all is well.
 */
const N = 256

function makeTexture() {
  const data = new Uint8Array(N * N * 4)
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.colorSpace = THREE.NoColorSpace
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true
  return tex
}

export const ECO = {
  tex: makeTexture(),
  /** World x/z of the mask's first texel corner, and the size it covers. */
  origin: uniform(new THREE.Vector2(-10, -10)),
  size: uniform(new THREE.Vector2(20, 20)),
}

/** The mask at this fragment (world x/z). */
export const ecoMask = () => texture(ECO.tex, positionWorld.xz.sub(ECO.origin).div(ECO.size))

/** The mask at a world x/z (vertex stage: no derivatives, so level 0). */
export const ecoMaskAt = (xz: Node) => texture(ECO.tex, xz.sub(ECO.origin).div(ECO.size)).level(float(0))

/**
 * How burnt the surface is here, 0..1: the mask's char cut by the grain noise, so the edge of the burn is ragged
 * and the inside keeps a few unburnt flecks.
 */
export const charAmount = Fn(([char]: [Node]) => {
  const n = texture(grainTexture(), positionWorld.xz.div(0.9)).r
  return smoothstep(n.sub(0.12), n.add(0.12), char.mul(1.15))
})

/** Ash and charcoal: near black with grey ash flecks. */
export const charColor = Fn(() => {
  const n = texture(grainTexture(), positionWorld.xz.mul(3.1)).g
  return mix(vec3(0.035, 0.03, 0.026), vec3(0.15, 0.14, 0.125), smoothstep(0.64, 0.86, n))
})

/**
 * Ember light along a spreading fire's front (HDR, before tone mapping), flickering. The front channel also
 * carries a pool's purifying wave, which runs out over the shore: only where the ground has begun to char does
 * it glow, so that wave never shows as embers on the grass.
 */
export const emberGlow = Fn(([front, char]: [Node, Node]) => {
  const n = texture(grainTexture(), positionWorld.xz.mul(2.3)).r
  const flick = sin(time.mul(7.3).add(n.mul(23))).mul(0.35).add(0.65)
  return vec3(1.0, 0.32, 0.05).mul(front.mul(front).mul(flick).mul(smoothstep(0.35, 0.6, n)).mul(smoothstep(0, 0.03, char)).mul(4))
})

/** Fresh grass colour of the regrowth ripples. */
export const FRESH = vec3(0.36, 0.56, 0.16)

/** Water caustics: two drifting noise layers folded into thin bright lines (0..1). */
export const caustics = Fn(() => {
  const g = grainTexture()
  const p = positionWorld.xz
  const a = texture(g, p.div(0.55).add(vec2(time.mul(0.031), time.mul(0.017)))).r
  const b = texture(g, p.div(0.43).sub(vec2(time.mul(0.022), time.mul(-0.027))).add(0.37)).r
  const ridge = float(1).sub(a.add(b).sub(1).abs().mul(3.2)).clamp(0, 1)
  return ridge.mul(ridge).mul(ridge)
})

/** Thin-film colours of an oil slick by a phase (view angle plus noise). */
export const oilSheen = Fn(([phase]: [Node]) => vec3(
  cos(phase.mul(6.2832)).mul(0.5).add(0.5),
  cos(phase.add(0.33).mul(6.2832)).mul(0.5).add(0.5),
  cos(phase.add(0.67).mul(6.2832)).mul(0.5).add(0.5),
))

// ------------------------------------------------------------------------------------------------ painter

type SiteKind = 'fire' | 'water'
interface Site {
  name: string
  kind: SiteKind
  x: number
  z: number
  /** How far the burn or the oil spreads. */
  R: number
  /** Texel box and each texel's distance from the centre, stretched by a ragged outline (see setup). */
  i0: number; j0: number; w: number; h: number
  dn: Float32Array
  /** Fire: the burn's front. Water: the oil's front. */
  spread: number
  /** The wave that undoes it (regrowth / purifying), -1 when none; and the wait before it starts. */
  wave: number
  delay: number
  /** Renewal glow left after the wave (1 -> 0). */
  fresh: number
  damaged: boolean
}

const SPREAD_S = { fire: 7, water: 5 }
const WAVE_SPEED = { fire: 0.55, water: 0.85 }
const WAVE_DELAY = { fire: 1.4, water: 0.3 }
const FRESH_S = { fire: 7, water: 9 }

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t) }

/**
 * Keeps one site per fire and water hazard, moves their fronts from the game state, and paints the mask.
 * Fire: damaged -> the burn spreads to R in 7 s with an ember line; repaired -> 1.4 s later (the rain) a ring of
 * green ripples spreads from the centre and the grass grows back behind it. Water: polluted -> the oil film spreads
 * over 5 s; purified -> a cyan wave sweeps out from the centre, clearing the oil, and caustics sparkle behind it.
 */
export class EcoPainter {
  readonly sites: Site[] = []
  private buf = new Float32Array(N * N * 4)
  private dirty = true
  private since = 0

  constructor(bounds: THREE.Box3, hazards: { name: string; kind: string; center: THREE.Vector3; radius: number }[]) {
    // Square texels over the board's x/z footprint, with a margin.
    const cx = (bounds.min.x + bounds.max.x) / 2, cz = (bounds.min.z + bounds.max.z) / 2
    const side = Math.max(bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z) + 0.4
    ECO.origin.value.set(cx - side / 2, cz - side / 2)
    ECO.size.value.set(side, side)
    for (const h of hazards) {
      if (h.kind !== 'fire' && h.kind !== 'water') continue
      const kind = h.kind as SiteKind
      const camp = /^fire_camp/i.test(h.name)
      // The wildfire starts in its patch of tufts (0.4 across) and spreads over the meadow around it.
      const R = kind === 'water' ? h.radius * 1.05 : camp ? 0.55 : Math.max(1.5, h.radius * 2.6)
      this.sites.push(this.setup(h.name, kind, h.center.x, h.center.z, R))
    }
  }

  private setup(name: string, kind: SiteKind, x: number, z: number, R: number): Site {
    const o = ECO.origin.value, s = ECO.size.value.x / N
    const reach = R * 1.45 + 0.7
    const i0 = Math.max(0, Math.floor((x - reach - o.x) / s)), i1 = Math.min(N - 1, Math.ceil((x + reach - o.x) / s))
    const j0 = Math.max(0, Math.floor((z - reach - o.y) / s)), j1 = Math.min(N - 1, Math.ceil((z + reach - o.y) / s))
    const w = i1 - i0 + 1, h = j1 - j0 + 1
    const dn = new Float32Array(w * h)
    // A ragged outline: the distance is divided by a wobble of the angle (3 phases from the name).
    let seed = 0
    for (const c of name) seed = (seed * 31 + c.charCodeAt(0)) % 9973
    const p = [seed % 7, (seed % 13) * 0.5, (seed % 17) * 0.3]
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const px = o.x + (i0 + i + 0.5) * s - x, pz = o.y + (j0 + j + 0.5) * s - z
      const a = Math.atan2(pz, px)
      const wob = 1 + 0.17 * (0.5 * Math.sin(3 * a + p[0]) + 0.3 * Math.sin(5 * a + p[1]) + 0.2 * Math.sin(9 * a + p[2]))
      dn[j * w + i] = Math.hypot(px, pz) / wob
    }
    return { name, kind, x, z, R, i0, j0, w, h, dn, spread: 0, wave: -1, delay: 0, fresh: 0, damaged: false }
  }

  /** Steps every site; returns true when the mask was repainted (the texture is then marked for upload). */
  update(dt: number, damaged: (name: string) => boolean) {
    let moving = false
    for (const s of this.sites) {
      const d = damaged(s.name)
      if (d && !s.damaged) { s.wave = -1; s.fresh = 0 }
      if (!d && s.damaged && s.spread > 0) { s.delay = WAVE_DELAY[s.kind]; s.wave = 0 }
      s.damaged = d
      if (d) {
        if (s.spread < s.R) { s.spread = Math.min(s.R, s.spread + (s.R / SPREAD_S[s.kind]) * dt); moving = true }
      } else if (s.wave >= 0) {
        moving = true
        if (s.delay > 0) s.delay -= dt
        else s.wave += WAVE_SPEED[s.kind] * dt
        // Past the farthest damage: all clear, the renewal glow fades.
        if (s.wave > s.spread * 1.45 + 0.6) { s.wave = -1; s.spread = 0; s.fresh = 1 }
      } else if (s.fresh > 0) {
        s.fresh = Math.max(0, s.fresh - dt / FRESH_S[s.kind])
        moving = true
      }
    }
    if (moving) this.dirty = true
    // About 30 repaints a second while a front moves.
    this.since += dt
    if (!this.dirty || this.since < 1 / 30) return false
    this.since = 0
    this.dirty = moving
    this.paint()
    return true
  }

  private paint() {
    const b = this.buf
    b.fill(0)
    for (const s of this.sites) {
      if (s.spread <= 0 && s.wave < 0 && s.fresh <= 0) continue
      const fire = s.kind === 'fire'
      const wave = s.wave >= 0 && s.delay <= 0 ? s.wave : -1
      const lastR = Math.max(s.spread, s.R) * 1.45 + 0.4
      for (let j = 0; j < s.h; j++) for (let i = 0; i < s.w; i++) {
        const dn = s.dn[j * s.w + i]
        let dmg = s.spread > 0 ? smooth(s.spread, s.spread - (fire ? 0.35 : 0.45), dn) : 0
        let front = 0, renew = 0
        if (fire && s.damaged && s.spread > 0) front = Math.exp(-(((dn - s.spread) / 0.13) ** 2))
        if (wave >= 0) {
          const behind = wave - dn
          if (behind > 0) {
            dmg *= clamp01(1 - behind / (fire ? 0.7 : 0.35))
            // Ripples behind the regrowth front (water: one bright sparkle trail).
            renew = fire
              ? Math.exp(-behind / 1.1) * (0.6 + 0.4 * Math.cos(behind * 22.4)) * (dn < lastR ? 1 : 0)
              : Math.exp(-behind / 1.6) * (dn < lastR ? 1 : 0)
          }
          if (!fire) front = Math.exp(-(((dn - wave) / 0.11) ** 2)) * (dn < lastR ? 1 : 0)
          else front = Math.max(front, 0)
        }
        if (s.fresh > 0) renew = Math.max(renew, s.fresh * smooth(lastR, lastR - 0.5, dn) * (fire ? 0.55 : 0.6))
        if (dmg <= 0 && front <= 0.002 && renew <= 0.002) continue
        const k = ((s.j0 + j) * N + s.i0 + i) * 4
        if (fire) b[k] = Math.max(b[k], dmg)
        else b[k + 2] = Math.max(b[k + 2], dmg)
        b[k + 1] = Math.max(b[k + 1], renew)
        b[k + 3] = Math.max(b[k + 3], front)
      }
    }
    const out = ECO.tex.image.data as Uint8Array
    for (let k = 0; k < b.length; k++) out[k] = Math.round(clamp01(b[k]) * 255)
    ECO.tex.needsUpdate = true
  }

  /** How far a site's damage has spread (board units), for the flames that follow a wildfire's front. */
  spreadOf(name: string) { return this.sites.find(s => s.name === name)?.spread ?? 0 }

  probe() {
    return this.sites.map(s => ({ name: s.name, kind: s.kind, R: +s.R.toFixed(2), spread: +s.spread.toFixed(2), wave: +s.wave.toFixed(2), fresh: +s.fresh.toFixed(2), damaged: s.damaged }))
  }
}

/** The painter of this page (set by Hazards.tsx), for the flames and the ?debug helpers. */
export const ecoState: { painter: EcoPainter | null } = { painter: null }

/** A/B switch, as World.tsx's ?sc: ?sc=-eco (or off) paints no mask, so the board looks as before bonus 4. */
export function ecoOn() {
  const v = new URLSearchParams(location.search).get('sc')
  return !v || (v !== 'off' && !v.split(',').includes('-eco'))
}
