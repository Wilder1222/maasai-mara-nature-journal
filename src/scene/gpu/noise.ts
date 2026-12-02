import * as THREE from 'three/webgpu'

/**
 * Tileable noise textures for the shader components, generated once on the CPU (about 20 ms) and
 * mipmapped. Sampling a texture costs a few ALU ops where evaluating 3D Perlin or Worley noise per
 * pixel costs hundreds, and the mip chain filters the detail at a distance (no shimmer).
 */

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const GRADS = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071]]
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)

/** 2D gradient noise that repeats every `period` lattice cells (period <= 256); about [-0.7, 0.7]. */
function periodicPerlin(seed: number) {
  const r = rng(seed)
  const p = Array.from({ length: 256 }, (_, i) => i)
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]] }
  const perm = new Uint8Array(512)
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255]
  const g = (i: number, j: number, dx: number, dy: number) => {
    const v = GRADS[perm[perm[i] + j] & 7]
    return v[0] * dx + v[1] * dy
  }
  return (x: number, y: number, period: number) => {
    const xi = Math.floor(x), yi = Math.floor(y)
    const xf = x - xi, yf = y - yi
    const i0 = ((xi % period) + period) % period, j0 = ((yi % period) + period) % period
    const i1 = (i0 + 1) % period, j1 = (j0 + 1) % period
    const u = fade(xf), v = fade(yf)
    const a = g(i0, j0, xf, yf) + (g(i1, j0, xf - 1, yf) - g(i0, j0, xf, yf)) * u
    const b = g(i0, j1, xf, yf - 1) + (g(i1, j1, xf - 1, yf - 1) - g(i0, j1, xf, yf - 1)) * u
    return a + (b - a) * v
  }
}

/** Tileable fBm over the unit square, mapped to about [0, 1]. */
function fbm(noise: ReturnType<typeof periodicPerlin>, u: number, v: number, base: number, octaves: number) {
  let sum = 0, amp = 0.5, norm = 0, f = base
  for (let o = 0; o < octaves; o++) {
    sum += noise(u * f, v * f, f) * amp
    norm += amp
    amp *= 0.5
    f *= 2
  }
  return THREE.MathUtils.clamp(0.5 + (sum / norm) * 0.95, 0, 1)
}

function dataTexture(data: Uint8Array, size: number, name: string) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType)
  t.name = name
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.anisotropy = 4
  t.colorSpace = THREE.NoColorSpace
  t.needsUpdate = true
  return t
}

let leaf: THREE.DataTexture | null = null
let grain: THREE.DataTexture | null = null

/**
 * Leaves, 16 x 16 per tile: Worley cells with an elongated, randomly turned metric (leaf shapes).
 *   r  shading: dark crevices between leaves, a random brightness per leaf (some catch the light)
 *   g  height: a dome per leaf, zero in the crevices (for the bump)
 *   b  a second random value per leaf (yellow-green to blue-green)
 *   a  clump-scale fBm (light and dark masses of foliage)
 */
export function leafTexture() {
  if (leaf) return leaf
  const S = 256, G = 16, cell = S / G
  const r = rng(91)
  const pts = Array.from({ length: G * G }, () => {
    const a = r() * Math.PI
    return { x: 0.1 + 0.8 * r(), y: 0.1 + 0.8 * r(), c: Math.cos(a), s: Math.sin(a), b: r(), h: r() }
  })
  const clumps = periodicPerlin(17)
  const data = new Uint8Array(S * S * 4)
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / cell, v = (y + 0.5) / cell
      const ci = Math.floor(u), cj = Math.floor(v)
      let f1 = 1e9, f2 = 1e9, id = 0
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const i = ci + di, j = cj + dj
          const k = (((j % G) + G) % G) * G + (((i % G) + G) % G)
          const p = pts[k]
          const dx = u - (i + p.x), dy = v - (j + p.y)
          const along = dx * p.c + dy * p.s, across = (-dx * p.s + dy * p.c) * 1.7
          const d = Math.sqrt(along * along + across * across)
          if (d < f1) { f2 = f1; f1 = d; id = k } else if (d < f2) f2 = d
        }
      }
      const p = pts[id]
      const crevice = THREE.MathUtils.smoothstep(f2 - f1, 0.0, 0.22)
      const dome = Math.max(0, 1 - f1 / 0.75)
      const o = (y * S + x) * 4
      data[o] = Math.round(255 * crevice * (0.45 + 0.55 * p.b))
      data[o + 1] = Math.round(255 * crevice * Math.sqrt(dome))
      data[o + 2] = Math.round(255 * p.h)
      data[o + 3] = Math.round(255 * fbm(clumps, x / S, y / S, 3, 3))
    }
  }
  leaf = dataTexture(data, S, 'leaf-cells')
  return leaf
}

/**
 * Ground grain: r = fBm from 4 cells per tile (coarse patches), g = fBm from 8 cells per tile with
 * another seed (fine grain), b = sparse speckle (grit), a = 1.
 */
export function grainTexture() {
  if (grain) return grain
  const S = 256
  const a = periodicPerlin(5), b = periodicPerlin(23), c = periodicPerlin(41)
  const data = new Uint8Array(S * S * 4)
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S
      const o = (y * S + x) * 4
      data[o] = Math.round(255 * fbm(a, u, v, 4, 5))
      data[o + 1] = Math.round(255 * fbm(b, u, v, 8, 4))
      data[o + 2] = Math.round(255 * THREE.MathUtils.smoothstep(fbm(c, u, v, 32, 2), 0.62, 0.8))
      data[o + 3] = 255
    }
  }
  grain = dataTexture(data, S, 'ground-grain')
  return grain
}
