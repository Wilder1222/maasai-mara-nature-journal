import * as THREE from 'three/webgpu'
import type { Period, Weather } from '../store/game'

/**
 * The 24 h sun track (plan 9.3, uTimeOfDay): the look of the sky and the lights at any hour, from key looks
 * along the day. The four presets of the weather card (06:30 morning, 12:30 noon, 17:45 dusk, 22:30 night) are
 * keys that keep the looks tuned against the reference art in M5 (src/scene/look.ts). The keys between them add
 * sunrise, sunset and the blue hours; at the two twilight gaps the key light is nearly off while it swings from
 * the moon to the sun (and back), so its shadows do not sweep across the board.
 * The weather (rain, dust) is laid over the hour's look by `applyWeather`.
 */

export const PRESET_HOUR: Record<Period, number> = { morning: 6.5, noon: 12.5, dusk: 17.75, night: 22.5 }

/** The hour's period, for the labels and the ambience (night: 19:30-05:00). */
export function periodOf(h: number): Period {
  const x = wrap24(h)
  if (x >= 19.5 || x < 5) return 'night'
  if (x < 9.5) return 'morning'
  if (x < 15.5) return 'noon'
  return 'dusk'
}

export const isNight = (h: number) => periodOf(h) === 'night'
/** Jeep headlights and the bright campfire: from dusk to sunrise. */
export const lampsOn = (h: number) => { const x = wrap24(h); return x >= 17.5 || x < 6 }
export const wrap24 = (h: number) => ((h % 24) + 24) % 24
export const clockText = (h: number) => {
  const m = Math.round(wrap24(h) * 60) % 1440
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

interface KeySpec {
  h: number
  top: string; bottom: string; fog: string
  sun: string; sunPower: number; sunDir: [number, number, number]
  sky: string; ground: string; hemi: number; env: number
  fill: string; fillPower: number
  /** Wind strength for grass, reeds, canopies (1 = midday breeze). */
  wind: number
  /** Backdrop brightness (linear multiplier on top/bottom); day looks lift it to the art's cream backdrop. */
  backdrop?: number
  /** Emission of the props' night lights (look.ts NIGHT_LIGHTS) and brightness of the shader flames. */
  lights: number
  flame: number
  /** Stars and Milky Way (0..1); morning mist over the water (0..1); air temperature (deg C). */
  stars: number
  mist: number
  temp: number
  /** A band of colour over the horizon (the purple-gold sky after sunset) and how strong it is. */
  band?: string
  bandMix?: number
}

// The four presets, as tuned in M5 (day backdrops: #ffe6be x2 shows as rgb(241,225,203) after AgX and the grade;
// the art's backdrop is rgb(240,224,199)).
const MORNING: KeySpec = { h: 6.5, top: '#f3dcc0', bottom: '#ffe6be', backdrop: 2, fog: '#efe3d2', sun: '#ffd9ad', sunPower: 3.0, sunDir: [14, 11, 9], sky: '#fff1dc', ground: '#a08a68', hemi: 0.9, env: 0.55, fill: '#bcd2ff', fillPower: 0.35, wind: 0.75, lights: 0, flame: 2.2, stars: 0, mist: 0.75, temp: 24 }
const NOON: KeySpec = { h: 12.5, top: '#e9efe9', bottom: '#ffe6be', backdrop: 2, fog: '#f1ede2', sun: '#fff4dc', sunPower: 3.4, sunDir: [4, 22, 6], sky: '#f7f6ee', ground: '#b3a07c', hemi: 1.0, env: 0.7, fill: '#cfe0ff', fillPower: 0.3, wind: 1.0, lights: 0, flame: 2.1, stars: 0, mist: 0, temp: 28 }
const DUSK: KeySpec = { h: 17.75, top: '#d99a7c', bottom: '#f1cfae', fog: '#e7bf9f', sun: '#ff9a57', sunPower: 3.1, sunDir: [-15, 6.5, -4], sky: '#ffc59a', ground: '#7b5a52', hemi: 0.75, env: 0.45, fill: '#8f8fd8', fillPower: 0.45, wind: 1.25, lights: 0.8, flame: 2.4, stars: 0, mist: 0, temp: 29 }
const NIGHT: KeySpec = { h: 22.5, top: '#101828', bottom: '#2a3550', fog: '#1f2a40', sun: '#b9ccff', sunPower: 0.75, sunDir: [-8, 16, -10], sky: '#5c6f9c', ground: '#2c2c3a', hemi: 0.55, env: 0.18, fill: '#6f80c8', fillPower: 0.25, wind: 0.45, lights: 2.0, flame: 2.6, stars: 1, mist: 0, temp: 22 }

const KEYS: KeySpec[] = [
  // Blue hour before dawn: the moon low in the west.
  { h: 4.75, top: '#18223a', bottom: '#3b4563', fog: '#283149', sun: '#a9bce8', sunPower: 0.4, sunDir: [-14, 6, -11], sky: '#53669a', ground: '#2a2a38', hemi: 0.5, env: 0.16, fill: '#6f80c8', fillPower: 0.22, wind: 0.4, lights: 2.0, flame: 2.6, stars: 0.85, mist: 0.2, temp: 18 },
  // Moon gone, sun not yet up: the key light is nearly off while it swings east.
  { h: 5.33, top: '#5b5a7c', bottom: '#d6a48a', backdrop: 1.2, fog: '#8a7a88', sun: '#ffb685', sunPower: 0.06, sunDir: [0, 14, 1], sky: '#b4a6bc', ground: '#4e4446', hemi: 0.6, env: 0.24, fill: '#9a9ad8', fillPower: 0.3, wind: 0.5, lights: 1.3, flame: 2.5, stars: 0.3, mist: 0.7, temp: 19, band: '#e8a88a', bandMix: 0.45 },
  // Sunrise: low and orange from the east, golden mist on the water.
  { h: 5.83, top: '#e9c6aa', bottom: '#ffd9ac', backdrop: 1.7, fog: '#ecd0b6', sun: '#ffb370', sunPower: 1.5, sunDir: [17, 2.6, 11], sky: '#ffe4c6', ground: '#8c7458', hemi: 0.75, env: 0.42, fill: '#b0c4ff', fillPower: 0.35, wind: 0.6, lights: 0.5, flame: 2.3, stars: 0, mist: 1, temp: 21 },
  MORNING,
  { ...mixKey(MORNING, NOON, 0.45), h: 9, mist: 0, temp: 26 },
  NOON,
  { ...mixKey(NOON, DUSK, 0.3), h: 15, temp: 30 },
  DUSK,
  // Sunset: the sun on the western rim, a purple-gold band over the horizon.
  { h: 18.67, top: '#4f4569', bottom: '#eaa17b', fog: '#a7797b', sun: '#ff7c46', sunPower: 1.0, sunDir: [-17, 1.6, -5], sky: '#e7a99f', ground: '#5a4448', hemi: 0.62, env: 0.3, fill: '#8a86d0', fillPower: 0.45, wind: 1.0, lights: 1.4, flame: 2.5, stars: 0.12, mist: 0, temp: 27, band: '#b97a8c', bandMix: 0.6 },
  // Sun gone, moon not yet up.
  { h: 19.25, top: '#1d253e', bottom: '#55516d', fog: '#31354c', sun: '#c1b9e8', sunPower: 0.06, sunDir: [-13, 6, -8], sky: '#676d97', ground: '#2e2c3a', hemi: 0.55, env: 0.2, fill: '#6f80c8', fillPower: 0.3, wind: 0.6, lights: 1.9, flame: 2.6, stars: 0.6, mist: 0, temp: 25, band: '#7a5a78', bandMix: 0.35 },
  // Moonrise.
  { h: 19.83, top: '#121a2e', bottom: '#2c3655', fog: '#212b43', sun: '#b4c6f8', sunPower: 0.55, sunDir: [-9, 10, -10], sky: '#5c6f9c', ground: '#2c2c3a', hemi: 0.55, env: 0.18, fill: '#6f80c8', fillPower: 0.25, wind: 0.5, lights: 2.0, flame: 2.6, stars: 1, mist: 0, temp: 24 },
  NIGHT,
]

function mixKey(a: KeySpec, b: KeySpec, t: number): KeySpec {
  const c = (x: string, y: string) => `#${new THREE.Color(x).lerp(new THREE.Color(y), t).getHexString()}`
  const n = (x: number, y: number) => x + (y - x) * t
  return {
    h: n(a.h, b.h), top: c(a.top, b.top), bottom: c(a.bottom, b.bottom), fog: c(a.fog, b.fog), sun: c(a.sun, b.sun),
    sunPower: n(a.sunPower, b.sunPower), sunDir: [n(a.sunDir[0], b.sunDir[0]), n(a.sunDir[1], b.sunDir[1]), n(a.sunDir[2], b.sunDir[2])],
    sky: c(a.sky, b.sky), ground: c(a.ground, b.ground), hemi: n(a.hemi, b.hemi), env: n(a.env, b.env), fill: c(a.fill, b.fill),
    fillPower: n(a.fillPower, b.fillPower), wind: n(a.wind, b.wind), backdrop: n(a.backdrop ?? 1, b.backdrop ?? 1), lights: n(a.lights, b.lights),
    flame: n(a.flame, b.flame), stars: n(a.stars, b.stars), mist: n(a.mist, b.mist), temp: n(a.temp, b.temp),
  }
}

/** A look at one moment: colours in the working (linear) colour space. */
export interface SkyLook {
  top: THREE.Color; bottom: THREE.Color; band: THREE.Color; bandMix: number
  fog: THREE.Color; fogNear: number; fogFar: number
  sun: THREE.Color; sunPower: number; sunDir: THREE.Vector3
  sky: THREE.Color; ground: THREE.Color; hemi: number; env: number
  fill: THREE.Color; fillPower: number
  wind: number; backdrop: number; lights: number; flame: number
  stars: number; mist: number; temp: number
}

export function newSkyLook(): SkyLook {
  const c = () => new THREE.Color()
  return {
    top: c(), bottom: c(), band: c(), bandMix: 0, fog: c(), fogNear: 45, fogFar: 120, sun: c(), sunPower: 0, sunDir: new THREE.Vector3(),
    sky: c(), ground: c(), hemi: 0, env: 0, fill: c(), fillPower: 0, wind: 1, backdrop: 1, lights: 0, flame: 1, stars: 0, mist: 0, temp: 24,
  }
}

interface Key { h: number; look: SkyLook }
const KEY_LOOKS: Key[] = KEYS.map(k => {
  const l = newSkyLook()
  l.top.set(k.top); l.bottom.set(k.bottom); l.band.set(k.band ?? k.bottom); l.bandMix = k.bandMix ?? 0
  l.fog.set(k.fog); l.sun.set(k.sun); l.sunPower = k.sunPower; l.sunDir.set(...k.sunDir).setLength(22)
  l.sky.set(k.sky); l.ground.set(k.ground); l.hemi = k.hemi; l.env = k.env; l.fill.set(k.fill); l.fillPower = k.fillPower
  l.wind = k.wind; l.backdrop = k.backdrop ?? 1; l.lights = k.lights; l.flame = k.flame; l.stars = k.stars; l.mist = k.mist; l.temp = k.temp
  return { h: k.h, look: l }
}).sort((a, b) => a.h - b.h)

function lerpLook(a: SkyLook, b: SkyLook, t: number, out: SkyLook) {
  const n = (x: number, y: number) => x + (y - x) * t
  for (const k of ['top', 'bottom', 'band', 'fog', 'sun', 'sky', 'ground', 'fill'] as const) out[k].copy(a[k]).lerp(b[k], t)
  out.sunDir.copy(a.sunDir).lerp(b.sunDir, t).setLength(22)
  out.bandMix = n(a.bandMix, b.bandMix); out.fogNear = n(a.fogNear, b.fogNear); out.fogFar = n(a.fogFar, b.fogFar)
  out.sunPower = n(a.sunPower, b.sunPower); out.hemi = n(a.hemi, b.hemi); out.env = n(a.env, b.env); out.fillPower = n(a.fillPower, b.fillPower)
  out.wind = n(a.wind, b.wind); out.backdrop = n(a.backdrop, b.backdrop); out.lights = n(a.lights, b.lights); out.flame = n(a.flame, b.flame)
  out.stars = n(a.stars, b.stars); out.mist = n(a.mist, b.mist); out.temp = n(a.temp, b.temp)
  return out
}

/** The look at hour `h` (0..24, wraps): linear between the two keys around it. */
export function lookAt(h: number, out: SkyLook) {
  const x = wrap24(h)
  const n = KEY_LOOKS.length
  let i = KEY_LOOKS.findIndex(k => k.h > x) - 1
  if (i < 0) i = n - 1
  const a = KEY_LOOKS[i], b = KEY_LOOKS[(i + 1) % n]
  const span = wrap24(b.h - a.h) || 24
  return lerpLook(a.look, b.look, wrap24(x - a.h) / span, out)
}

const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
const tmp = new THREE.Color()
/** Moves a colour towards a grey of the same brightness (keep: how much colour stays), then tints it. */
function shift(c: THREE.Color, keep: number, r: number, g: number, b: number, amount: number) {
  const l = lum(c)
  tmp.setRGB(l, l, l).lerp(c, keep)
  tmp.r *= r; tmp.g *= g; tmp.b *= b
  c.lerp(tmp, amount)
}

/**
 * Weather over the hour's look (plan 9.3), `rain` and `dust` eased 0..1:
 *   rain  cold blue-grey sky and fog, a dim overcast sun, nearer fog, more wind
 *   dust  warm ochre haze: ochre fog much nearer, a dimmer warmer sun, strong wind
 * Colours keep the hour's brightness, so a rainy night stays dark.
 */
export function applyWeather(l: SkyLook, rain: number, dust: number) {
  if (rain > 0) {
    for (const c of [l.top, l.bottom, l.band, l.fog]) shift(c, 0.3, 0.82, 0.88, 0.98, 0.85 * rain)
    shift(l.sky, 0.35, 0.86, 0.92, 1.02, 0.6 * rain)
    shift(l.ground, 0.4, 0.8, 0.82, 0.86, 0.5 * rain)
    shift(l.sun, 0.3, 0.92, 0.97, 1.05, 0.6 * rain)
    shift(l.fill, 0.5, 0.95, 1.0, 1.05, 0.4 * rain)
    l.sunPower *= 1 - 0.72 * rain
    l.hemi *= 1 + 0.12 * rain
    l.env *= 1 - 0.15 * rain
    l.fillPower *= 1 + 0.35 * rain
    l.fogNear += (16 - l.fogNear) * rain
    l.fogFar += (85 - l.fogFar) * rain
    l.wind *= 1 + 0.5 * rain
    l.stars *= 1 - rain
    l.mist *= 1 - rain
    l.temp -= 4 * rain
  }
  if (dust > 0) {
    for (const c of [l.top, l.bottom, l.band]) shift(c, 0.45, 1.16, 0.9, 0.6, 0.85 * dust)
    shift(l.fog, 0.4, 1.18, 0.88, 0.56, 0.9 * dust)
    shift(l.sky, 0.5, 1.12, 0.92, 0.7, 0.55 * dust)
    shift(l.sun, 0.6, 1.05, 0.9, 0.7, 0.55 * dust)
    l.sunPower *= 1 - 0.35 * dust
    // Home view: the near edge of the board is about 25 units away, the far edge 45 (haze 17 % -> 48 %).
    l.fogNear += (14 - l.fogNear) * dust
    l.fogFar += (78 - l.fogFar) * dust
    l.wind *= 1 + 1.3 * dust
    l.stars *= 1 - 0.7 * dust
    l.mist *= 1 - dust
    l.temp += 5 * dust
  }
  return l
}

/** Air temperature for the card: the hour's, then the weather's change (rain cools, the heat wave warms). */
const T_LOOK = newSkyLook()
export function temperature(h: number, weather: Weather) {
  const t = lookAt(h, T_LOOK).temp
  return Math.round(t + (weather === 'rain' ? -4 : weather === 'dust' ? 5 : 0))
}
