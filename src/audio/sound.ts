// Small Web Audio synthesiser: savanna ambience plus short cues. No audio files needed.
import { useGame } from '../store/game'

let ctx: AudioContext | null = null
let master: GainNode | null = null
let ambience: { stop: () => void } | null = null
let noiseBuffer: AudioBuffer | null = null

const AC = typeof window === 'undefined' ? undefined
  : window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext

/** Two seconds of white noise, the source of the wind, rain, hiss and splash sounds. */
function makeNoise(c?: AudioContext) {
  const rate = c?.sampleRate ?? 48000, len = rate * 2
  const b = c ? c.createBuffer(1, len, rate) : new AudioBuffer({ length: len, sampleRate: rate, numberOfChannels: 1 })
  const d = b.getChannelData(0)
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1
  return b
}

function audio() {
  if (!ctx) {
    if (!AC) return null
    ctx = new AC()
    master = ctx.createGain()
    master.gain.value = useGame.getState().muted ? 0 : 0.8
    master.connect(ctx.destination)
    noiseBuffer ??= makeNoise(ctx)
  }
  if (ctx.state === 'suspended') void ctx.resume()
  return ctx
}

function noise(c: AudioContext) { const s = c.createBufferSource(); s.buffer = noiseBuffer; s.loop = true; return s }

function env(c: AudioContext, g: GainNode, at: number, peak: number, attack: number, hold: number, release: number) {
  g.gain.setValueAtTime(0.0001, at)
  g.gain.exponentialRampToValueAtTime(peak, at + attack)
  g.gain.setValueAtTime(peak, at + attack + hold)
  g.gain.exponentialRampToValueAtTime(0.0001, at + attack + hold + release)
}

function tone(type: OscillatorType, f0: number, f1: number, dur: number, peak = 0.2, delay = 0, filter?: number) {
  const c = audio(); if (!c || !master) return
  const t = c.currentTime + delay
  const o = c.createOscillator(); o.type = type
  o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur)
  const g = c.createGain(); env(c, g, t, peak, 0.02, dur * 0.4, dur * 0.6)
  let node: AudioNode = o
  if (filter) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = filter; o.connect(f); node = f }
  node.connect(g).connect(master)
  o.start(t); o.stop(t + dur + 0.05)
}

function hiss(dur: number, freq: number, peak = 0.15, delay = 0, q = 0.8, type: BiquadFilterType = 'bandpass') {
  const c = audio(); if (!c || !master) return
  const t = c.currentTime + delay
  const s = noise(c)
  const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q
  const g = c.createGain(); env(c, g, t, peak, 0.03, dur * 0.3, dur * 0.7)
  s.connect(f).connect(g).connect(master)
  s.start(t); s.stop(t + dur + 0.1)
}

function startAmbience(night: boolean) {
  const c = audio(); if (!c || !master) return
  ambience?.stop()
  const out = c.createGain(); out.gain.value = 0.0001; out.connect(master)
  out.gain.exponentialRampToValueAtTime(0.5, c.currentTime + 2)
  const wind = noise(c)
  const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420
  const wg = c.createGain(); wg.gain.value = 0.05
  const lfo = c.createOscillator(); lfo.frequency.value = 0.08
  const lfoGain = c.createGain(); lfoGain.gain.value = 0.03
  lfo.connect(lfoGain).connect(wg.gain)
  wind.connect(lp).connect(wg).connect(out)
  wind.start(); lfo.start()
  const timer = window.setInterval(() => {
    if (!ctx || useGame.getState().muted || document.hidden) return
    if (night) { for (let i = 0; i < 3; i++) tone('sine', 4200, 4100, 0.05, 0.02, i * 0.09) }
    else if (Math.random() < 0.55) {
      const base = 2200 + Math.random() * 1600
      for (let i = 0; i < 2 + Math.floor(Math.random() * 3); i++) tone('sine', base, base * (1.2 + Math.random() * 0.3), 0.09, 0.025, i * 0.13)
    }
  }, night ? 900 : 2600)
  ambience = { stop: () => { window.clearInterval(timer); out.gain.setTargetAtTime(0.0001, c.currentTime, 0.4); setTimeout(() => { wind.stop(); lfo.stop() }, 1500) } }
}

/**
 * Weather bed: rain as high, soft noise with a slow swell; the heat-wave dust as a deeper, gusty wind.
 * One pair of looping sources, faded in and out with the weather.
 */
let bed: { rain: GainNode; dust: GainNode } | null = null
function weatherBed(w: string) {
  const c = audio(); if (!c || !master) return
  if (!bed) {
    const mk = (type: BiquadFilterType, freq: number, q: number, lfoHz: number, depth: number) => {
      const s = noise(c)
      const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q
      const g = c.createGain(); g.gain.value = 0
      const swell = c.createGain(); swell.gain.value = 1
      const lfo = c.createOscillator(); lfo.frequency.value = lfoHz
      const lg = c.createGain(); lg.gain.value = depth
      lfo.connect(lg).connect(swell.gain)
      s.connect(f).connect(swell).connect(g).connect(master!)
      s.start(); lfo.start()
      return g
    }
    bed = { rain: mk('highpass', 2600, 0.4, 0.13, 0.25), dust: mk('bandpass', 520, 0.7, 0.21, 0.6) }
  }
  const t = c.currentTime
  bed.rain.gain.setTargetAtTime(w === 'rain' ? 0.07 : 0, t, 1.2)
  bed.dust.gain.setTargetAtTime(w === 'dust' ? 0.09 : 0, t, 1.2)
}

// A hidden page (app in the background, screen off) is silent; the sound picks up again when it is back.
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
  if (!ctx) return
  if (document.hidden) void ctx.suspend()
  else void ctx.resume()
})

useGame.subscribe((s, prev) => {
  if (master && s.muted !== prev.muted) master.gain.setTargetAtTime(s.muted ? 0 : 0.8, master.context.currentTime, 0.1)
  if (ctx && s.period !== prev.period) startAmbience(s.period === 'night')
  if (ctx && s.weather !== prev.weather) weatherBed(s.weather)
})

export const sfx = {
  /**
   * Behind the loading veil: the sounds are made ready (the noise they are cut from), without starting the audio
   * device, which browsers only allow after a click (unlock).
   */
  prepare() {
    if (noiseBuffer || !AC) return
    try { noiseBuffer = makeNoise() } catch { /* no AudioBuffer constructor (old Safari): made at the first click */ }
  },
  /** Sound is playing (or this browser has none): nothing left to wait for. */
  running() { return !AC || ctx?.state === 'running' },
  /** Call from a user gesture: browsers only allow audio after one. */
  unlock() {
    if (!ctx) { audio(); startAmbience(useGame.getState().period === 'night'); weatherBed(useGame.getState().weather) } else audio()
  },
  click() { tone('triangle', 880, 660, 0.08, 0.06) },
  stamp() { hiss(0.12, 900, 0.25, 0, 1.2); tone('sine', 180, 90, 0.18, 0.2) },
  good() { [523, 659, 784].forEach((f, i) => tone('triangle', f, f, 0.22, 0.08, i * 0.1)) },
  bad() { tone('sawtooth', 220, 140, 0.35, 0.06, 0, 900) },
  honk() { tone('square', 392, 380, 0.22, 0.08, 0, 1800); tone('square', 494, 480, 0.22, 0.06, 0, 1800); tone('square', 392, 380, 0.3, 0.08, 0.3, 1800); tone('square', 494, 480, 0.3, 0.06, 0.3, 1800) },
  engine() { tone('sawtooth', 70, 95, 1.1, 0.05, 0, 400) },
  rain() { hiss(3.2, 5000, 0.1, 0, 0.3, 'highpass') },
  splash() { hiss(0.6, 1400, 0.25, 0, 0.6) },
  /** A camera shutter: the blind opening and closing. */
  shutter() { hiss(0.035, 4200, 0.4, 0, 1.2, 'highpass'); tone('square', 1900, 900, 0.03, 0.05, 0, 3000); hiss(0.05, 2600, 0.32, 0.08, 1.0) },
  animal(id: string, angry: boolean) {
    const k = angry ? 1.6 : 1
    switch (id) {
      case 'elephant': tone('sawtooth', 300, angry ? 900 : 520, angry ? 1.1 : 0.6, 0.12 * k, 0, 2400); break
      case 'lion': tone('sawtooth', angry ? 95 : 140, angry ? 55 : 90, angry ? 1.8 : 0.7, 0.2 * k, 0, 700); hiss(angry ? 1.6 : 0.6, 300, 0.12 * k, 0, 0.7); break
      case 'hippo': tone('sawtooth', 110, 70, 0.7, 0.15 * k, 0, 600); if (angry) hiss(0.8, 1400, 0.25, 0.2, 0.6); break
      case 'rhino': hiss(0.35, 1200, 0.2 * k, 0, 0.9); if (angry) hiss(0.5, 260, 0.25, 0.3, 0.7); break
      case 'buffalo': tone('sawtooth', 120, 95, 0.9, 0.14 * k, 0, 700); break
      case 'zebra': for (let i = 0; i < (angry ? 5 : 3); i++) tone('square', 700, 520, 0.09, 0.05 * k, i * 0.14, 2200); break
      case 'wildebeest': tone('sawtooth', 260, 180, 0.35, 0.1 * k, 0, 1500); tone('sawtooth', 250, 170, 0.35, 0.1 * k, 0.45, 1500); break
      case 'leopard': for (let i = 0; i < (angry ? 4 : 2); i++) tone('sawtooth', 160, 120, 0.16, 0.12 * k, i * 0.32, 900); break
      case 'cheetah': tone('sine', 1500, 1900, 0.12, 0.08 * k); tone('sine', 1500, 1900, 0.12, 0.08 * k, 0.2); break
      case 'giraffe': tone('sine', 90, 80, 0.8, 0.12 * k); break
    }
  },
}
