import * as THREE from 'three/webgpu'
import { Fn, cos, float, instanceIndex, select, sin, storage, textureStore, uint, uniform, uvec2, vec4 } from 'three/tsl'

/**
 * FFT ripple field (Tessendorf): a Phillips spectrum h0(k) is advanced in time and transformed to a
 * periodic height and slope map with an inverse FFT every frame.
 *
 * WebGPU: compute shaders. One kernel writes the time-evolved spectrum, 2 * log2(N) Stockham radix-2
 * passes (rows, then columns) ping-pong between two storage buffers, and a last kernel writes the
 * result into an rgba16float storage texture. Each buffer element holds two complex numbers:
 *   A = H + i * SX  ->  IFFT gives height + i * slope x   (both fields are real, so one transform carries both)
 *   B = SZ          ->  IFFT gives slope z
 * WebGL2 fallback: the same transform on the CPU at a smaller size, uploaded as a half-float texture.
 *
 * Texture channels: r = height, g = slope along x, b = slope along z (three.js world x/z), a = 1.
 * Slopes are normalised to an RMS of 1; materials scale them.
 */
export interface WaveOptions {
  /** Patch size in board units (the texture repeats every `size`). */
  size: number
  /** Grid size of the GPU transform (power of two). */
  resolution: number
  /** Grid size of the CPU fallback (power of two). */
  cpuResolution: number
  /** Wind direction in the x/z plane and speed (m/s); sets the peak wavelength (about 8.9 * v^2 / g). */
  wind: [number, number]
  windSpeed: number
  /** 0 = waves only along the wind, 1 = all directions alike. */
  spread: number
  /** Waves shorter than this (board units) are damped. */
  minWavelength: number
  /** Animation speed relative to real deep-water dispersion. */
  timeScale: number
  seed: number
}

export const RIPPLES: WaveOptions = {
  size: 2.4, resolution: 128, cpuResolution: 64, wind: [0.85, 0.53], windSpeed: 0.62,
  spread: 0.45, minWavelength: 0.035, timeScale: 0.32, seed: 7,
}

export interface WaveField {
  texture: THREE.Texture
  size: number
  /** Texels across one patch (for mip-free filtering decisions in the material). */
  resolution: number
  gpu: boolean
  update(seconds: number): void
  dispose(): void
}

const G = 9.81

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Frequency of grid index n (standard FFT order: 0..N/2-1, then negative). */
const freq = (n: number, N: number, L: number) => (2 * Math.PI * (n < N / 2 ? n : n - N)) / L

/** h0(k), conj-ready h0(-k) and the angular frequency per grid cell, normalised to an RMS slope of 1. */
function spectrum(N: number, o: WaveOptions) {
  const L = o.size
  const rand = rng(o.seed * 7919 + N)
  const lw = (o.windSpeed * o.windSpeed) / G
  const small = o.minWavelength / (2 * Math.PI)
  const wl = Math.hypot(o.wind[0], o.wind[1]) || 1
  const wx = o.wind[0] / wl, wz = o.wind[1] / wl
  const amp = new Float32Array(N * N * 2)
  const omega = new Float32Array(N * N)
  let slope2 = 0
  for (let m = 0; m < N; m++) {
    for (let n = 0; n < N; n++) {
      const i = m * N + n
      const kx = freq(n, N, L), kz = freq(m, N, L)
      const k = Math.hypot(kx, kz)
      omega[i] = Math.sqrt(G * k) * o.timeScale
      // Zero the mean and the Nyquist lines so the spectrum stays exactly Hermitian.
      if (k === 0 || n === N / 2 || m === N / 2) continue
      const c = (kx * wx + kz * wz) / k
      const dir = (1 - o.spread) * c * c + o.spread
      const p = (Math.exp(-1 / ((k * lw) ** 2)) / k ** 4) * dir * Math.exp(-((k * small) ** 2))
      const a = Math.sqrt(p / 2)
      const u = Math.max(1e-7, rand()), v = rand()
      const r = Math.sqrt(-2 * Math.log(u))
      amp[i * 2] = r * Math.cos(2 * Math.PI * v) * a
      amp[i * 2 + 1] = r * Math.sin(2 * Math.PI * v) * a
      slope2 += 2 * k * k * (amp[i * 2] ** 2 + amp[i * 2 + 1] ** 2)
    }
  }
  const s = slope2 > 0 ? 1 / Math.sqrt(slope2) : 0
  const h0 = new Float32Array(N * N * 4)
  for (let m = 0; m < N; m++) {
    for (let n = 0; n < N; n++) {
      const i = m * N + n
      const j = ((N - m) % N) * N + ((N - n) % N)
      h0[i * 4] = amp[i * 2] * s
      h0[i * 4 + 1] = amp[i * 2 + 1] * s
      h0[i * 4 + 2] = amp[j * 2] * s
      h0[i * 4 + 3] = amp[j * 2 + 1] * s
    }
  }
  return { h0, omega }
}

/** Packed spectrum at time t into (A.re, A.im, B.re, B.im) per cell; the CPU twin of the GPU spectrum kernel. */
function evolve(N: number, L: number, h0: Float32Array, omega: Float32Array, t: number, out: Float32Array) {
  for (let m = 0; m < N; m++) {
    const kz = freq(m, N, L)
    for (let n = 0; n < N; n++) {
      const i = m * N + n
      const kx = freq(n, N, L)
      const w = omega[i] * t, c = Math.cos(w), s = Math.sin(w)
      const ar = h0[i * 4], ai = h0[i * 4 + 1], br = h0[i * 4 + 2], bi = h0[i * 4 + 3]
      // h = h0 e^{iwt} + conj(h0(-k)) e^{-iwt}
      const hr = ar * c - ai * s + br * c - bi * s
      const hi = ar * s + ai * c - br * s - bi * c
      // A = H + i SX with SX = i kx H, so A = (1 - kx) H.  B = SZ = i kz H.
      out[i * 4] = (1 - kx) * hr
      out[i * 4 + 1] = (1 - kx) * hi
      out[i * 4 + 2] = -kz * hi
      out[i * 4 + 3] = kz * hr
    }
  }
}

function gpuField(renderer: THREE.WebGPURenderer, o: WaveOptions): WaveField {
  const N = o.resolution, L = o.size
  const { h0, omega } = spectrum(N, o)
  const count = N * N
  const h0Node = storage(new THREE.StorageBufferAttribute(h0, 4), 'vec4', count).toReadOnly()
  const omegaNode = storage(new THREE.StorageBufferAttribute(omega, 1), 'float', count).toReadOnly()
  const ping = [0, 1].map(() => storage(new THREE.StorageBufferAttribute(new Float32Array(count * 4), 4), 'vec4', count))
  const t = uniform(0)

  const texture = new THREE.StorageTexture(N, N)
  texture.type = THREE.HalfFloatType
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.generateMipmaps = false

  const kOf = (idx: ReturnType<typeof uint>) =>
    float(select(idx.lessThan(uint(N / 2)), idx.toInt(), idx.toInt().sub(N))).mul((2 * Math.PI) / L)

  const evolveKernel = Fn(() => {
    const i = instanceIndex
    const kx = kOf(i.mod(uint(N)))
    const kz = kOf(i.div(uint(N)))
    const a = h0Node.element(i).toVar()
    const w = omegaNode.element(i).mul(t)
    const c = cos(w).toVar(), s = sin(w).toVar()
    const hr = a.x.mul(c).sub(a.y.mul(s)).add(a.z.mul(c)).sub(a.w.mul(s)).toVar()
    const hi = a.x.mul(s).add(a.y.mul(c)).sub(a.z.mul(s)).sub(a.w.mul(c)).toVar()
    const f = float(1).sub(kx)
    ping[0].element(i).assign(vec4(f.mul(hr), f.mul(hi), kz.mul(hi).negate(), kz.mul(hr)))
  })().compute(count)

  // Stockham radix-2 inverse FFT, one dispatch per stage: thread j of a line reads x[j] and
  // x[j + N/2] and writes the butterfly to positions (j / Ns) * 2Ns + j % Ns and that + Ns.
  const passes: THREE.ComputeNode[] = []
  let src = 0
  for (const axis of [0, 1]) {
    for (let ns = 1; ns < N; ns *= 2) {
      const from = ping[src], to = ping[1 - src]
      const kernel = Fn(() => {
        const line = instanceIndex.div(uint(N / 2))
        const j = instanceIndex.mod(uint(N / 2))
        const at = (p: ReturnType<typeof uint>) => (axis === 0 ? line.mul(uint(N)).add(p) : p.mul(uint(N)).add(line))
        const k = j.mod(uint(ns))
        const a = from.element(at(j)).toVar()
        const b = from.element(at(j.add(uint(N / 2)))).toVar()
        const ang = float(k).mul(Math.PI / ns)
        const c = cos(ang).toVar(), s = sin(ang).toVar()
        const wb = vec4(
          b.x.mul(c).sub(b.y.mul(s)), b.x.mul(s).add(b.y.mul(c)),
          b.z.mul(c).sub(b.w.mul(s)), b.z.mul(s).add(b.w.mul(c)),
        ).toVar()
        const o0 = j.div(uint(ns)).mul(uint(ns * 2)).add(k)
        to.element(at(o0)).assign(a.add(wb))
        to.element(at(o0.add(uint(ns)))).assign(a.sub(wb))
      })().compute(count / 2)
      passes.push(kernel)
      src = 1 - src
    }
  }
  const result = ping[src]
  const writeKernel = Fn(() => {
    const i = instanceIndex
    const v = result.element(i)
    textureStore(texture, uvec2(i.mod(uint(N)), i.div(uint(N))), vec4(v.x, v.y, v.z, 1)).toWriteOnly()
  })().compute(count)

  const all = [evolveKernel, ...passes, writeKernel]
  return {
    texture, size: L, resolution: N, gpu: true,
    update(seconds) {
      t.value = seconds
      renderer.compute(all)
    },
    dispose() { texture.dispose() },
  }
}

/** In-place iterative radix-2 inverse FFT of `n` complex values (re, im interleaved) at `stride`. */
function ifft1(buf: Float32Array, base: number, stride: number, n: number, lane: number, tmp: Float32Array) {
  for (let i = 0; i < n; i++) {
    const o = base + i * stride
    tmp[i * 2] = buf[o + lane]
    tmp[i * 2 + 1] = buf[o + lane + 1]
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const r = tmp[i * 2], m = tmp[i * 2 + 1]
      tmp[i * 2] = tmp[j * 2]; tmp[i * 2 + 1] = tmp[j * 2 + 1]
      tmp[j * 2] = r; tmp[j * 2 + 1] = m
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (2 * Math.PI) / len
    const wr = Math.cos(ang), wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0
      for (let k = 0; k < len / 2; k++) {
        const a = (i + k) * 2, b = (i + k + len / 2) * 2
        const xr = tmp[b] * cr - tmp[b + 1] * ci
        const xi = tmp[b] * ci + tmp[b + 1] * cr
        tmp[b] = tmp[a] - xr; tmp[b + 1] = tmp[a + 1] - xi
        tmp[a] += xr; tmp[a + 1] += xi
        const nr = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = nr
      }
    }
  }
  for (let i = 0; i < n; i++) {
    const o = base + i * stride
    buf[o + lane] = tmp[i * 2]
    buf[o + lane + 1] = tmp[i * 2 + 1]
  }
}

function cpuField(o: WaveOptions): WaveField {
  const N = o.cpuResolution, L = o.size
  const { h0, omega } = spectrum(N, o)
  const work = new Float32Array(N * N * 4)
  const tmp = new Float32Array(N * 2)
  const half = new Uint16Array(N * N * 4)
  const texture = new THREE.DataTexture(half, N, N, THREE.RGBAFormat, THREE.HalfFloatType)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = texture.minFilter = THREE.LinearFilter
  texture.generateMipmaps = false
  return {
    texture, size: L, resolution: N, gpu: false,
    update(seconds) {
      evolve(N, L, h0, omega, seconds, work)
      for (const lane of [0, 2]) {
        for (let m = 0; m < N; m++) ifft1(work, m * N * 4, 4, N, lane, tmp)
        for (let n = 0; n < N; n++) ifft1(work, n * 4, N * 4, N, lane, tmp)
      }
      for (let i = 0; i < N * N; i++) {
        half[i * 4] = THREE.DataUtils.toHalfFloat(work[i * 4])
        half[i * 4 + 1] = THREE.DataUtils.toHalfFloat(work[i * 4 + 1])
        half[i * 4 + 2] = THREE.DataUtils.toHalfFloat(work[i * 4 + 2])
        half[i * 4 + 3] = 0x3c00
      }
      texture.needsUpdate = true
    },
    dispose() { texture.dispose() },
  }
}

/** GPU field on the WebGPU backend, CPU field on the WebGL2 fallback. */
export function createWaveField(renderer: THREE.WebGPURenderer, o: WaveOptions = RIPPLES): WaveField {
  const backend = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend
  const field = backend?.isWebGPUBackend ? gpuField(renderer, o) : cpuField(o)
  field.update(0)
  return field
}
