// App stills for the product images (run with DSF=2 for 3840x2160): the app with its HUD, the same camp view at
// four hours, four weathers, the knowledge UI (species card, quiz, passport), the photo mode, the herd, the wildfire.
const D = Math.PI / 180
const lerp = (a, b, t) => a + (b - a) * t
const orbit = (c, az, polar, dist) => ({
  pos: [c[0] + dist * Math.sin(polar * D) * Math.sin(az * D), c[1] + dist * Math.cos(polar * D), c[2] + dist * Math.sin(polar * D) * Math.cos(az * D)],
  target: c,
})
const HOME = { pos: [-15.5, 15.5, 22.5], target: [0.4, -0.6, 0.6] }
const CAMP = orbit([5.2, 1.9, 3.8], 36, 67, 11.8)
const one = (name, state, { preroll = 90, frames = 1, keep, setup } = {}) => ({
  name, frames, preroll, keep: keep ?? [frames - 1], setup,
  at: (f, n, o) => (typeof state === 'function' ? state(f, n, o) : state),
})
const ford = o => {
  const pts = o.herd.route.slice(o.herd.gates[0], o.herd.gates[0] + 4)
  return [pts.reduce((a, p) => a + p[0], 0) / pts.length, 1.3, pts.reduce((a, p) => a + p[1], 0) / pts.length]
}

export default {
  out: 'stills/app',
  objects: ['animal_elephant', 'animal_rhino', 'water_hippo', 'fire_camp', 'grass_zebra', 'animal_giraffe'],
  evals: { herd: `(() => { const d = __mara.herdDump(); return d && { route: d.route, gates: d.gates } })()` },
  shots: [
    // The app as the player sees it (HUD on).
    one('ui_home', { hour: 9.5, weather: 'clear', fov: 32, cam: HOME, ui: true, card: { type: 'reserve' } }),
    // Time of day: the camp at four hours.
    one('tod_0630', { hour: 6.5, weather: 'clear', fov: 32, cam: CAMP }),
    one('tod_1230', { hour: 12.5, weather: 'clear', fov: 32, cam: CAMP }),
    one('tod_1745', { hour: 17.75, weather: 'clear', fov: 32, cam: CAMP }),
    one('tod_2230', { hour: 22.5, weather: 'fireflies', fov: 32, cam: CAMP }, { preroll: 150 }),
    // Weathers.
    one('wx_clear', (f, n, o) => ({ hour: 10.5, weather: 'clear', fov: 32, cam: orbit([o.animal_giraffe.center[0], 2.0, o.animal_giraffe.center[2]], 200, 66, 7.5) })),
    one('wx_rain', (f, n, o) => { const c = o.water_hippo.center; return { hour: 13, weather: 'rain', fov: 32, cam: orbit([c[0] - 0.6, c[1] + 0.2, c[2] - 0.6], 30, 59, 6.0) } }, { preroll: 300 }),
    one('wx_dust', { hour: 14.5, weather: 'dust', fov: 32, cam: orbit([2.07, 2.2, 3.7], 145, 75, 5.7) }, { preroll: 180 }),
    one('wx_flies', (f, n, o) => { const c = o.fire_camp.center; return { hour: 22.5, weather: 'fireflies', fov: 32, cam: orbit([c[0], c[1] + 0.2, c[2]], 26, 67, 5.0) } }, { preroll: 160 }),
    // Knowledge: tap the elephant -> its species card; then the quiz and the passport.
    one('ui_species', (f, n, o) => ({ hour: 10, weather: 'clear', fov: 32, ui: true, follow: { name: 'animal_elephant', az: 20, polar: 68, dist: 5.6, dy: 0.8, reset: f === 0, k: 0.05 }, ...(f === 0 ? { tap: 'elephant' } : {}) }), { frames: 75 }),
    one('ui_quiz', { hour: 10, weather: 'clear', fov: 32, cam: HOME, ui: true, js: "__mara.game.getState().setModal('quiz')" }, { preroll: 60, frames: 20 }),
    one('ui_passport', { hour: 10, weather: 'clear', fov: 32, cam: HOME, ui: true, js: "__mara.game.getState().setModal('passport')" }, { preroll: 60, frames: 20 }),
    // Photo mode: three taps -> the rhino charges, shutter, the three-star result.
    one('ui_photo', (f, n, o) => ({
      hour: 9.5, weather: 'clear', fov: 30, js: "__mara.game.getState().setModal(null)",
      follow: { name: 'animal_rhino', az: (o.animal_rhino.yaw ?? 0) + 58, polar: 73, dist: 3.4, dy: 0.45, reset: f === 0, k: 0.16 },
      ...(f === 0 ? { photo: true, ui: true } : {}), ...([10, 13, 16].includes(f) ? { tap: 'rhino' } : {}), ...(f === 70 ? { key: 'Space' } : {}),
    }), { frames: 110, keep: [40, 100] }),
    // The herd crossing the Mara (wait until it is in the water).
    { ...one('herd', (f, n, o) => { const c = ford(o); return { hour: 9.5, weather: 'clear', fov: 32, photo: false, ui: false, cam: orbit([c[0] - 1.1, c[1], c[2] - 0.4], 18, 53, 6.6) } }), until: '__mara.herd().swimming > 60', untilMax: 2600 },
    // Eco mask: the meadow fire, then the regrowth wave after the rain.
    one('eco', (f, n, o) => {
      const c = o.grass_zebra.center
      return { hour: 16, weather: f >= 150 ? 'rain' : 'clear', fov: 26, cam: orbit([c[0], c[1], c[2]], 22, 45, 7.0), ...(f === 0 ? { damage: 'grass_zebra' } : {}), ...(f === 150 ? { repair: 'grass_zebra' } : {}) }
    }, { frames: 260, keep: [140, 240] }),
  ],
}
