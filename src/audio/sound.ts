// Sound: recorded savanna ambience, rain and animal calls (public/sounds, credited in CREDITS.md there), and a small
// Web Audio synthesiser for the interface cues, the dust wind and the three animals without a usable recording
// (leopard, rhino, buffalo). It also stands in for any recording that has not loaded.
import { useGame } from '../store/game'
import { asset } from '../asset'

/** The recordings, by name: ambience loops (day, night, rain) and calls. */
const REC_NAMES = ['day', 'night', 'rain', 'elephant', 'lion_calm', 'lion_angry', 'hippo', 'zebra', 'wildebeest', 'cheetah', 'giraffe'] as const
type RecName = typeof REC_NAMES[number]
export const SOUND_URLS = REC_NAMES.map(n => asset(`sounds/${n}.mp3`))
const recs = new Map<RecName, AudioBuffer>()
/** A recording that does not come within this long is left to the synthesiser. */
const GIVE_UP = 15000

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

/** A recording through a gain into the mix: `loop` for the beds, else from `offset` for `dur` seconds (whole). */
function playRec(name: RecName, { gain = 0.6, rate = 1, delay = 0, loop = false, offset = 0, dur = 0, into }: { gain?: number; rate?: number; delay?: number; loop?: boolean; offset?: number; dur?: number; into?: AudioNode } = {}) {
  const c = audio(), buf = recs.get(name)
  if (!c || !master || !buf) return null
  const s = c.createBufferSource(); s.buffer = buf; s.loop = loop; s.playbackRate.value = rate
  const g = c.createGain(); g.gain.value = gain
  s.connect(g).connect(into ?? master)
  const t = c.currentTime + delay
  if (dur > 0) { g.gain.setValueAtTime(gain, t + Math.max(0, dur - 0.3)); g.gain.linearRampToValueAtTime(0.0001, t + dur) }
  s.start(t, offset, loop ? undefined : dur > 0 ? dur : undefined)
  return { source: s, gain: g }
}

function startAmbience(night: boolean) {
  const c = audio(); if (!c || !master) return
  ambience?.stop()
  const out = c.createGain(); out.gain.value = 0.0001; out.connect(master)
  out.gain.exponentialRampToValueAtTime(0.5, c.currentTime + 2)
  // The recorded bed when it is in (a loop of the day or the night savanna), with the synthesised wind under it.
  const bedRec = playRec(night ? 'night' : 'day', { loop: true, gain: 0.7, into: out })
  const wind = noise(c)
  const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420
  const wg = c.createGain(); wg.gain.value = 0.05
  const lfo = c.createOscillator(); lfo.frequency.value = 0.08
  const lfoGain = c.createGain(); lfoGain.gain.value = 0.03
  lfo.connect(lfoGain).connect(wg.gain)
  wind.connect(lp).connect(wg).connect(out)
  wind.start(); lfo.start()
  // Without the recording: synthesised chirps (birds by day, crickets at night).
  const timer = bedRec ? 0 : window.setInterval(() => {
    if (!ctx || useGame.getState().muted || document.hidden) return
    if (night) { for (let i = 0; i < 3; i++) tone('sine', 4200, 4100, 0.05, 0.02, i * 0.09) }
    else if (Math.random() < 0.55) {
      const base = 2200 + Math.random() * 1600
      for (let i = 0; i < 2 + Math.floor(Math.random() * 3); i++) tone('sine', base, base * (1.2 + Math.random() * 0.3), 0.09, 0.025, i * 0.13)
    }
  }, night ? 900 : 2600)
  ambience = { stop: () => { window.clearInterval(timer); out.gain.setTargetAtTime(0.0001, c.currentTime, 0.4); setTimeout(() => { wind.stop(); lfo.stop(); bedRec?.source.stop() }, 1500) } }
}

/**
 * Weather bed: rain as high, soft noise with a slow swell; the heat-wave dust as a deeper, gusty wind.
 * One pair of looping sources, faded in and out with the weather.
 */
let bed: { rain: GainNode; dust: GainNode; rainK: number; sources: AudioScheduledSourceNode[] } | null = null
function weatherBed(w: string) {
  const c = audio(); if (!c || !master) return
  if (!bed) {
    const sources: AudioScheduledSourceNode[] = []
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
      sources.push(s, lfo)
      return g
    }
    // Rain: the recording on a loop when it is in (its level: the noise version is much brighter), else noise.
    const rec = playRec('rain', { loop: true, gain: 0 })
    if (rec) sources.push(rec.source)
    bed = { rain: rec ? rec.gain : mk('highpass', 2600, 0.4, 0.13, 0.25), rainK: rec ? 0.55 : 0.07, dust: mk('bandpass', 520, 0.7, 0.21, 0.6), sources }
  }
  const t = c.currentTime
  bed.rain.gain.setTargetAtTime(w === 'rain' ? bed.rainK : 0, t, 1.2)
  bed.dust.gain.setTargetAtTime(w === 'dust' ? 0.09 : 0, t, 1.2)
}

/** The weather bed is rebuilt (the recordings came in after it was made from noise). */
function resetBed() {
  if (!bed) return
  bed.sources.forEach(s => s.stop())
  bed.rain.disconnect(); bed.dust.disconnect()
  bed = null
}

/** Which recording each species calls with (no entry: synthesised). */
const CALLS: Record<string, { calm: RecName; angry?: RecName }> = {
  elephant: { calm: 'elephant' }, lion: { calm: 'lion_calm', angry: 'lion_angry' }, hippo: { calm: 'hippo' },
  zebra: { calm: 'zebra' }, wildebeest: { calm: 'wildebeest' }, cheetah: { calm: 'cheetah' }, giraffe: { calm: 'giraffe' },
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
  /**
   * Fetches and decodes the recordings, two at a time, behind the loading veil: an OfflineAudioContext decodes
   * without a click. `done(url)` for each one, loaded or not (a failed one is left to the synthesiser).
   */
  async load(done: (url: string) => void) {
    const OAC = typeof window === 'undefined' ? undefined : window.OfflineAudioContext
    const decoder = OAC ? new OAC(1, 1, 44100) : null
    const queue = REC_NAMES.map((name, i) => ({ name, url: SOUND_URLS[i] }))
    const one = async ({ name, url }: { name: RecName; url: string }) => {
      try {
        if (!decoder) throw new Error('no OfflineAudioContext')
        const stop = new AbortController()
        const t = setTimeout(() => stop.abort(), GIVE_UP)
        const r = await fetch(url, { signal: stop.signal })
        if (!r.ok) throw new Error(`${r.status}`)
        const data = await r.arrayBuffer()
        clearTimeout(t)
        recs.set(name, await decoder.decodeAudioData(data))
      } catch (err) { console.warn('sound', url, err) }
      done(url)
    }
    const lane = async () => { for (let q = queue.shift(); q; q = queue.shift()) await one(q) }
    await Promise.all([lane(), lane()])
    // Sound already on (a click while it loaded): the beds switch to the recordings.
    if (ctx) { startAmbience(useGame.getState().period === 'night'); resetBed(); weatherBed(useGame.getState().weather) }
  },
  /** Recordings decoded, of all. */
  recordings() { return { loaded: recs.size, of: REC_NAMES.length } },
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
  rain() { if (!playRec('rain', { gain: 0.6, dur: 3.2 })) hiss(3.2, 5000, 0.1, 0, 0.3, 'highpass') },
  splash() { hiss(0.6, 1400, 0.25, 0, 0.6) },
  /** A camera shutter: the blind opening and closing. */
  shutter() { hiss(0.035, 4200, 0.4, 0, 1.2, 'highpass'); tone('square', 1900, 900, 0.03, 0.05, 0, 3000); hiss(0.05, 2600, 0.32, 0.08, 1.0) },
  animal(id: string, angry: boolean) {
    // The recorded call first: calm quieter, angry louder and a little deeper (zebra and wildebeest call twice).
    const rec = CALLS[id]
    if (rec && recs.has(angry ? rec.angry ?? rec.calm : rec.calm)) {
      const name = angry ? rec.angry ?? rec.calm : rec.calm
      const twice = angry && (id === 'zebra' || id === 'wildebeest')
      playRec(name, { gain: angry ? 1 : 0.6, rate: angry && !rec.angry ? 0.92 : 1 })
      if (twice) playRec(name, { gain: 0.8, rate: 0.96, delay: (recs.get(name)!.duration) * 0.85 })
      if (angry && id === 'hippo') hiss(0.8, 1400, 0.25, 0.2, 0.6)
      return
    }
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
