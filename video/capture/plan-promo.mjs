// Shots for the 30 s promo of the latest build (Bonus 4): board reveal, two animal close-ups, the migration herd at
// the Mara ford, a 05:36-22:36 time-lapse, three weathers, the wildfire and its regrowth (eco mask), the tilt-shift
// photo mode, end view. Frames include handles for the cuts. Angles in degrees; az 0 = camera on +Z looking at -Z.
const D = Math.PI / 180
const lerp = (a, b, t) => a + (b - a) * t
const sine = t => -(Math.cos(Math.PI * t) - 1) / 2
const mix3 = (a, b, t) => a.map((v, i) => lerp(v, b[i], t))
const orbit = (c, az, polar, dist) => ({
  pos: [c[0] + dist * Math.sin(polar * D) * Math.sin(az * D), c[1] + dist * Math.cos(polar * D), c[2] + dist * Math.sin(polar * D) * Math.cos(az * D)],
  target: c,
})
const move = (A, B, t) => orbit(mix3(A.c, B.c, t), lerp(A.az, B.az, t), lerp(A.polar, B.polar, t), lerp(A.dist, B.dist, t))
const BOARD = [0.3, 0.8, 0.4]

/** Close-up that follows a roaming animal; az is measured from the animal's front at the start unless `world`. */
const animal = (name, frames, { az, polar, dist, dy, hour = 9.5, tap = [], world = false, label, extra, k = 0.06 }) => ({
  name: label ?? name.replace('animal_', ''), frames, preroll: 60,
  at: (f, n, o) => {
    const t = sine(f / (n - 1)), yaw = world ? 0 : (o[name]?.yaw ?? 0)
    return {
      hour, weather: 'clear', fov: 30,
      follow: { name, az: yaw + lerp(az[0], az[1], t), polar: lerp(polar[0], polar[1], t), dist: lerp(dist[0], dist[1], t), dy, reset: f === 0, k },
      ...(tap.includes(f) ? { tap: name.replace('animal_', '') } : {}),
      ...(extra ? extra(f, n) : {}),
    }
  },
})

/** Centre of the outbound ford: the route's points from its gate on (x, z), at the water's height. */
const ford = o => {
  const pts = o.herd.route.slice(o.herd.gates[0], o.herd.gates[0] + 4)
  return [pts.reduce((a, p) => a + p[0], 0) / pts.length, 1.3, pts.reduce((a, p) => a + p[1], 0) / pts.length]
}

const FIRE = 'grass_zebra', FIRE_AT = 60

export default {
  out: 'footage',
  objects: ['balloon', 'animal_elephant', 'animal_zebra', 'animal_rhino', 'water_hippo', 'fire_camp', 'grass_zebra'],
  evals: { herd: `(() => { const d = __mara.herdDump(); return d && { route: d.route, gates: d.gates } })()` },
  shots: [
    {
      name: 's1_hero', frames: 115, preroll: 90,
      at: (f, n, o) => {
        const b = o.balloon.center, t = sine(f / (n - 1))
        return {
          hour: lerp(5.85, 6.5, f / (n - 1)), weather: 'clear', fov: 32,
          cam: move({ c: [b[0], b[1] - 1.6, b[2]], az: -20, polar: 80, dist: 9 }, { c: BOARD, az: -38, polar: 57, dist: 31 }, t),
        }
      },
    },
    animal('animal_elephant', 75, { world: true, az: [12, 30], polar: [70, 68], dist: [4.8, 4.1], dy: 0.9, tap: [8] }),
    animal('animal_zebra', 75, { world: true, az: [30, 48], polar: [74, 72], dist: [3.4, 2.9], dy: 0.5 }),
    {
      // The migration: wait until the column is in the river, then a slow push over the ford.
      name: 'herd', frames: 125, preroll: 60, until: '__mara.herd().swimming > 45', untilMax: 2600,
      trace: '(() => { const h = __mara.herd(); return [h.migrating, h.waiting, h.swimming, h.farBank] })()',
      at: (f, n, o) => {
        const c = ford(o), t = sine(f / (n - 1))
        return { hour: 9.5, weather: 'clear', fov: 32, cam: move({ c: [c[0] - 1.1, c[1], c[2] - 0.4], az: 12, polar: 54, dist: 7.0 }, { c: [c[0] - 1.1, c[1], c[2] - 0.4], az: 24, polar: 52, dist: 6.1 }, t) }
      },
    },
    {
      name: 's3_time', frames: 170, preroll: 75,
      at: (f, n) => {
        const t = f / (n - 1)
        return { hour: lerp(5.6, 22.6, t), weather: t > 0.85 ? 'fireflies' : 'clear', fov: 32, cam: move({ c: [5.2, 1.9, 3.8], az: 42, polar: 69, dist: 12.5 }, { c: [5.2, 1.9, 3.8], az: 32, polar: 67, dist: 11.4 }, sine(t)) }
      },
    },
    {
      name: 's4_rain', frames: 72, preroll: 280,
      at: (f, n, o) => {
        const c = o.water_hippo.center, t = sine(f / (n - 1))
        return { hour: 13, weather: 'rain', fov: 32, cam: move({ c: [c[0] - 0.6, c[1] + 0.2, c[2] - 0.6], az: 25, polar: 60, dist: 6.2 }, { c: [c[0] - 0.6, c[1] + 0.2, c[2] - 0.6], az: 35, polar: 58, dist: 5.7 }, t) }
      },
    },
    {
      name: 's4_dust', frames: 70, preroll: 160,
      at: (f, n, o) => {
        const c = [2.07, 2.2, 3.7], t = sine(f / (n - 1)) // the termite-mound plain (yesterday's framing)
        return { hour: 14.5, weather: 'dust', fov: 32, cam: move({ c, az: 150, polar: 76, dist: 6 }, { c, az: 140, polar: 75, dist: 5.4 }, t) }
      },
    },
    {
      name: 's4_flies', frames: 70, preroll: 140,
      at: (f, n, o) => {
        const c = o.fire_camp.center, t = sine(f / (n - 1))
        return { hour: 22.5, weather: 'fireflies', fov: 32, cam: move({ c: [c[0], c[1] + 0.2, c[2]], az: 20, polar: 68, dist: 5.2 }, { c: [c[0], c[1] + 0.2, c[2]], az: 32, polar: 66, dist: 4.7 }, t) }
      },
    },
    {
      // Eco mask: the meadow fire burns for 4 s of pre-roll, then on screen; at FIRE_AT the ranger puts it out, the
      // rain comes, and 1.4 s later the green regrowth wave runs out from the centre. The edit uses two parts of it.
      name: 's5_fire', frames: 215, preroll: 120,
      pre: (i, pre, o) => ({ hour: 16, weather: 'clear', fov: 26, cam: fireCam(o, 0, 215), ...(i === 0 ? { damage: FIRE } : {}) }),
      trace: 'JSON.stringify(__mara.eco())',
      at: (f, n, o) => ({ hour: 16, weather: f >= FIRE_AT ? 'rain' : 'clear', fov: 26, cam: fireCam(o, f, n), ...(f === FIRE_AT ? { repair: FIRE } : {}) }),
    },
    animal('animal_rhino', 125, {
      az: [54, 64], polar: [74, 72], dist: [3.6, 3.2], dy: 0.45, label: 's6_photo', tap: [10, 13, 16], k: 0.16,
      extra: f => ({ ...(f === 0 ? { photo: true, ui: true } : {}), ...(f === 70 ? { key: 'Space' } : {}) }),
    }),
    {
      name: 's7_end', frames: 105, preroll: 90,
      at: (f, n) => ({ hour: 18.4, weather: 'clear', fov: 32, cam: move({ c: BOARD, az: -30, polar: 57, dist: 27 }, { c: BOARD, az: -44, polar: 55, dist: 33 }, sine(f / (n - 1))) }),
    },
  ],
}

function fireCam(o, f, n) {
  const c = o.grass_zebra.center, t = sine(f / (n - 1))
  // Above the rain volume (4.2 over the ground): no streaks across the lens.
  return move({ c: [c[0], c[1], c[2]], az: 15, polar: 46, dist: 7.4 }, { c: [c[0], c[1], c[2]], az: 28, polar: 44, dist: 6.6 }, t)
}
