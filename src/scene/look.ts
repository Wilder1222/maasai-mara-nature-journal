import * as THREE from 'three/webgpu'

/**
 * Global look: tone mapping, exposure, light scales and the display grade in one place.
 * Tuned against the reference art (refs 0 and 4.x) by measuring the app's shots in CIE Lab: half the
 * sky and environment fill gives the plates the art's light/shadow contrast, and more saturation after
 * AgX brings back the colour it removes. Home view vs the concept overview, before -> after:
 * lightness 63.5 -> 53.7 (art 52.6), chroma 24.3 -> 32.1 (art 29.9).
 * With ?debug the URL can override each value for A/B checks:
 *   ?tm=agx|neutral|aces  ?exp=<exposure>  ?sun= ?hemi= ?env= ?fill= (multipliers on the period's lights)
 *   ?sat=<saturation>  ?con=<contrast>
 */
const q = new URLSearchParams(location.search)
const debug = q.has('debug')
const num = (key: string, fallback: number) => {
  if (!debug || !q.has(key)) return fallback
  const v = Number(q.get(key))
  return Number.isFinite(v) ? v : fallback
}
const TONE: Record<string, THREE.ToneMapping> = {
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping,
  aces: THREE.ACESFilmicToneMapping,
}

/**
 * Colour-map tint per plate (linear RGB on MAT_plate_<tile>), half of the step that would give each plate,
 * seen from above in the app, the mean colour of the top of its reference plate (refs 4.x): the Hyper3D
 * colour maps of some plates are lighter or redder than the art. Half, because the art and the app crop
 * do not show exactly the same things. ?debug&tint=off shows the untinted maps.
 */
export const PLATE_TINT: Record<string, [number, number, number]> = {
  leopard: [1.15, 1.2, 1.25], elephant: [1.06, 1.05, 0.93], lion: [0.81, 0.86, 0.84], rhino: [0.84, 0.81, 0.75],
  buffalo: [0.81, 0.98, 1.03], giraffe: [1.22, 1.17, 1.22], zebra: [0.89, 0.9, 0.77], cheetah: [0.85, 0.84, 0.75],
  wildebeest: [1.0, 1.01, 0.85], hippo: [0.88, 1.01, 1.08],
}
export const plateTint = () => !(debug && q.get('tint') === 'off')

/**
 * Night lights baked into the props (mat_emissive_<prop> from models/scripts/v2_emissive.py: tent windows
 * and lanterns, jeep lamps, balloon burner, campfire embers). Loaders register them here and Atmosphere
 * eases their emission with the time of day (embers keep a daytime glow while the fire burns).
 */
export const NIGHT_LIGHTS = new Set<THREE.MeshStandardMaterial>()
export function registerNightLights(root: THREE.Object3D) {
  root.traverse(o => {
    const mat = (o as THREE.Mesh).material
    for (const m of Array.isArray(mat) ? mat : mat ? [mat] : [])
      if (/^mat_emissive_/i.test(m.name) && 'emissiveIntensity' in m) NIGHT_LIGHTS.add(m as THREE.MeshStandardMaterial)
  })
}

export const LOOK = {
  toneMapping: (debug && TONE[q.get('tm') ?? '']) || THREE.AgXToneMapping,
  exposure: num('exp', 0.95),
  sun: num('sun', 1.1),
  hemi: num('hemi', 0.5),
  env: num('env', 0.5),
  fill: num('fill', 1),
  sat: num('sat', 1.35),
  con: num('con', 1.12),
  /** Backdrop sky brightness (linear multiplier), so the day backdrop reads as the art's warm cream. */
  backdrop: num('bd', 1),
  /** Debug only: backdrop horizon colour override (?bdc=rrggbb). */
  backdropColor: debug && /^[0-9a-f]{6}$/i.test(q.get('bdc') ?? '') ? `#${q.get('bdc')}` : null,
}
