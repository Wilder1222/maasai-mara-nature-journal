// The automated checks (npm test). Each takes the context the runner gives it ({ browser, base: the http build,
// fileBase: the double-click build, webgl, quick }) and returns lines of { name, ok, got }.
import { ANIMALS, ROUTE, check, driveTo, fps, open, waitAnimals } from './lib.mjs'
import { installJeepMonitor, monitorResult, monitorTag } from './monitor.mjs'

const sleep = ms => new Promise(r => setTimeout(r, ms))

/** Loading page: everything in when it lifts, no button, sound only after the first click, clips load on demand. */
export async function load({ browser, base, webgl }) {
  const s = await open(browser, base, { webgl })
  const { page, ev } = s
  const at = await ev(() => { const l = window.__mara.loads(), k = Object.keys(l); return { items: k.length, notIn: k.filter(x => l[x] < 1), pictures: k.filter(x => /\.(webp|svg)$/.test(x)).length, sounds: k.filter(x => /\.mp3$/.test(x)).length } })
  const out = [
    check('opens', true, `${(s.readyMs / 1000).toFixed(1)} s`),
    check('everything in when the veil lifts', !at.notIn.length && at.items > 60, at),
    check('no button on the veil', !(await page.$('[data-enter]')), 'none'),
  ]
  await waitAnimals(page)
  const rec = await ev(() => window.__mara.recordings())
  out.push(check('sound recordings decoded', rec.loaded === rec.of && rec.of > 0, rec))
  const mp4Before = s.requests.filter(u => /\.mp4/.test(u)).length
  out.push(check('no field clip in the opening download', mp4Before === 0, `${mp4Before} clips`))
  out.push(check('silent before the first click', !(await ev(() => window.__mara.sound())), 'silent'))
  await page.mouse.click(800, 160)
  await sleep(600)
  out.push(check('sound on after the first click', await ev(() => window.__mara.sound()), 'on'))
  // A species card's clip: fetched only now, plays.
  await ev(() => window.__mara.game.getState().openCard({ type: 'species', id: 'lion' }))
  await sleep(500)
  const btn = await page.$('button[aria-label^="播放"]')
  if (btn) {
    const t0 = Date.now()
    await btn.click()
    const ok = await page.waitForFunction(() => { const v = document.querySelector('video'); return !!v && v.readyState >= 2 }, null, { timeout: 15000 }).then(() => true, () => false)
    out.push(check('clip loads and plays when pressed', ok && s.requests.some(u => /lion\.mp4/.test(u)), `${Date.now() - t0} ms`))
  } else out.push(check('clip loads and plays when pressed', false, 'no play button'))
  out.push(check('no errors', !s.errors.length && !s.failed.length, [...s.errors, ...s.failed].slice(0, 4)))
  await s.close()
  return out
}

/** Taps, repairs and trips: the ten animals once and three times, four repairs, three trips, a tap on the road. */
export async function interact({ browser, base, webgl, quick }) {
  const s = await open(browser, base, { webgl })
  const { page, ev } = s
  await waitAnimals(page)
  await sleep(2000)
  const out = []
  const moods = {}
  for (const id of quick ? ['elephant', 'lion', 'zebra', 'cheetah'] : ANIMALS) {
    await ev(i => window.__mara.tap(i), id); await sleep(700)
    const once = await ev(i => window.__mara.probe(i), id)
    await sleep(3200)
    for (let k = 0; k < 3; k++) { await ev(i => window.__mara.tap(i), id); await sleep(250) }
    // The cheetah up on its mound jumps down first and sprints once it lands.
    await page.waitForFunction(i => window.__mara.probe(i).mood === 'angry', id, { timeout: 5000 }).catch(() => {})
    await sleep(500)
    const thrice = await ev(i => window.__mara.probe(i), id)
    moods[id] = `${once.mood}/${thrice.mood}`
    await sleep(quick ? 3500 : 6000)
  }
  out.push(check('animals react (calm, then angry)', Object.values(moods).every(m => m === 'calm/angry'), moods))
  const eco = {}
  for (const name of ['tree_leopard_1', 'water_elephant', 'grass_zebra']) {
    await ev(n => window.__mara.damage(n), name); await sleep(1500)
    const e1 = await ev(() => window.__mara.game.getState().eco)
    await ev(n => window.__mara.game.getState().repair(n), name); await sleep(2500)
    eco[name] = `${e1}->${await ev(() => window.__mara.game.getState().eco)}`
    await ev(() => window.__mara.game.getState().openCard(null))
  }
  out.push(check('damage lowers the eco bar, repair raises it', Object.values(eco).every(x => { const [a, b] = x.split('->').map(Number); return b > a }), eco))
  const trips = []
  for (const t of ['lion', 'rhino', 'camp']) trips.push(`${t} ${(await driveTo(page, t)).toFixed(1)} s`)
  out.push(check('trips arrive', trips.length === 3, trips.join(', ')))
  // A tap on the road (one mesh for the whole board) drives to the plate under it.
  const road = await ev(() => window.__mara.roadOnScreen(0.45))
  if (road) {
    await page.mouse.click(road.x, road.y); await sleep(400)
    const g = await ev(() => { const s = window.__mara.game.getState(); return { dest: s.dest, at: s.at } })
    out.push(check('tap on the road drives to its plate', g.dest === road.tile || g.at === road.tile, { road, ...g }))
  } else out.push(check('tap on the road drives to its plate', false, 'no road point on screen'))
  out.push(check('no errors', !s.errors.length && !s.failed.length, [...s.errors, ...s.failed].slice(0, 4)))
  await s.close()
  return out
}

/** The jeep and the animals never go through each other: a tour with taps at every stop. */
export async function collide({ browser, base, webgl, quick }) {
  const s = await open(browser, base, { webgl })
  const { page, ev } = s
  await waitAnimals(page)
  await sleep(1500)
  await installJeepMonitor(page)
  const trips = []
  for (const id of quick ? ['wildebeest', 'leopard', 'giraffe', 'elephant', 'lion'] : ROUTE) {
    await monitorTag(page, `to_${id}`)
    trips.push(+(await driveTo(page, id)).toFixed(1))
    await monitorTag(page, `at_${id}`)
    await sleep(2000)
    await ev(i => window.__mara.tap(i), id); await sleep(3500)
    for (let k = 0; k < 3; k++) { await ev(i => window.__mara.tap(i), id); await sleep(150) }
    await sleep(6000)
  }
  const r = await monitorResult(page)
  const out = [
    check('no animal inside the jeep', !Object.keys(r.hits).length, Object.keys(r.hits).length ? r.hits : `${r.samples} checks`),
    check('the jeep is never held up long', Math.max(...trips) < 20, `${trips.join(' / ')} s`),
    check('no errors', !s.errors.length && !s.failed.length, [...s.errors, ...s.failed].slice(0, 4)),
  ]
  await s.close()
  return out
}

/** The migration: loads on its button, one lap to the end, the herd keeps out of the jeep, × removes it. */
export async function herd({ browser, base, webgl, quick }) {
  const s = await open(browser, base, { webgl })
  const { page, ev } = s
  await waitAnimals(page)
  await sleep(2000)
  const out = []
  const loadedBefore = s.requests.filter(u => /wildebeest_lod|Herd-/.test(u)).length
  out.push(check('nothing of the herd before the button', loadedBefore === 0, `${loadedBefore} files`))
  await installJeepMonitor(page)
  await ev(() => window.__mara.game.getState().openCard(null))
  await page.getByRole('button', { name: /^大迁徙$/ }).click()
  const t0 = Date.now()
  const phases = []
  let trips = 0
  const back = ['cheetah', 'hippo', 'zebra', 'hippo']
  while (Date.now() - t0 < 300000) {
    const g = await ev(() => { const g = window.__mara.game.getState(); return { m: g.migration, ph: g.migrationPhase } })
    if (g.ph && phases.at(-1) !== g.ph) phases.push(g.ph)
    if (g.m === 'done') break
    // The jeep drives to and fro by the river while the herd crosses.
    if (g.m === 'on' && trips < (quick ? 4 : 8)) { await driveTo(page, back[trips % back.length], 60000).catch(() => {}); trips++ } else await sleep(500)
  }
  const lap = (Date.now() - t0) / 1000
  out.push(check('one lap runs to the end', phases.at(-1) === '完成', `${lap.toFixed(0)} s: ${phases.join(' > ')}`))
  const r = await monitorResult(page)
  out.push(check('no animal inside the jeep', !Object.keys(r.hits).length, Object.keys(r.hits).length ? r.hits : `${r.samples} checks`))
  out.push(check('the herd keeps out of the jeep', r.herd.inside === 0, r.herd))
  await page.getByRole('button', { name: '结束大迁徙' }).click(); await sleep(1500)
  out.push(check('× removes the herd', !(await ev(() => !!window.__mara.scene().getObjectByName('herd'))), 'removed'))
  out.push(check('no errors', !s.errors.length && !s.failed.length, [...s.errors, ...s.errors.length ? [] : s.failed].slice(0, 4)))
  await s.close()
  return out
}

/** The photographer in the roof hatch does not go through the roof while the jeep drives (with a honk and a tap). */
export async function hatch({ browser, base, webgl }) {
  const s = await open(browser, base, { webgl })
  const { page, ev } = s
  await waitAnimals(page)
  await sleep(2000)
  await ev(() => {
    const body = window.__mara.scene().getObjectByName('jeep_body')
    body.updateWorldMatrix(true, true)
    const inv = body.matrixWorld.clone().invert(), v = new body.position.constructor(), tris = []
    body.traverse(o => {
      if (!o.isMesh || o.material?.transparent) return
      const P = o.geometry.getAttribute('position'), I = o.geometry.index, m = inv.clone().multiply(o.matrixWorld), pts = []
      for (let i = 0; i < P.count; i++) { v.fromBufferAttribute(P, i).applyMatrix4(m); pts.push([v.x, v.y, v.z]) }
      const n = I ? I.count : P.count
      for (let k = 0; k < n; k += 3) tris.push([pts[I ? I.getX(k) : k], pts[I ? I.getX(k + 1) : k + 1], pts[I ? I.getX(k + 2) : k + 2]])
    })
    const X0 = -0.3, Z0 = -0.5, S = 0.005, nx = 121, nz = 121, H = new Float32Array(nx * nz).fill(-1)
    for (const [a, b, c] of tris) {
      const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2])
      if (Math.abs(d) < 1e-12) continue
      const i0 = Math.max(0, Math.ceil((Math.min(a[0], b[0], c[0]) - X0) / S)), i1 = Math.min(nx - 1, Math.floor((Math.max(a[0], b[0], c[0]) - X0) / S))
      const j0 = Math.max(0, Math.ceil((Math.min(a[2], b[2], c[2]) - Z0) / S)), j1 = Math.min(nz - 1, Math.floor((Math.max(a[2], b[2], c[2]) - Z0) / S))
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const x = X0 + i * S, z = Z0 + j * S
        const l1 = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d, l2 = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d, l3 = 1 - l1 - l2
        if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue
        const y = l1 * a[1] + l2 * b[1] + l3 * c[1]
        if (y > H[j * nx + i]) H[j * nx + i] = y
      }
    }
    let roof = -1; for (const h of H) roof = Math.max(roof, h)
    window.__hm = { H, X0, Z0, S, nx, nz, roof }
  })
  await ev(() => { const g = window.__mara.game.getState(); g.openCard(null); g.travelTo('rhino') })
  let samples = 0, worst = 0
  for (let k = 0; k < 60; k++) {
    if (k === 8) await ev(() => window.__mara.game.getState().offroad())
    if (k === 20) await ev(() => window.__mara.tap('explorer_f'))
    const c = await ev(() => {
      const sc = window.__mara.scene(), body = sc.getObjectByName('jeep_body'), fx = sc.getObjectByName('extra_explorer_f'), hm = window.__hm
      if (!fx?.visible || !window.__mara.jeep()?.moving) return null
      body.updateWorldMatrix(true, false); fx.updateWorldMatrix(true, true)
      const inv = body.matrixWorld.clone().invert(), v = new body.position.constructor()
      let n = 0
      fx.traverse(o => {
        if (!o.isSkinnedMesh || !o.visible) return
        const P = o.geometry.getAttribute('position'), m = inv.clone().multiply(o.matrixWorld)
        for (let i = 0; i < P.count; i++) {
          o.getVertexPosition(i, v); v.applyMatrix4(m)
          if (v.y > hm.roof + 0.003 || v.y < hm.roof - 0.05) continue
          const ii = Math.round((v.x - hm.X0) / hm.S), jj = Math.round((v.z - hm.Z0) / hm.S)
          if (ii < 0 || jj < 0 || ii >= hm.nx || jj >= hm.nz) continue
          const h = hm.H[jj * hm.nx + ii]
          if (h >= hm.roof - 0.04 && v.y <= h + 0.003 && v.y > h - 0.01) n++
        }
      })
      return n
    })
    if (c !== null) { samples++; worst = Math.max(worst, c) }
    await sleep(150)
  }
  const out = [
    check('photographer stays out of the roof', samples > 10 && worst === 0, `${samples} samples, worst ${worst} vertices`),
    check('no errors', !s.errors.length, s.errors.slice(0, 4)),
  ]
  await s.close()
  return out
}

/** The double-click build (file://): opens, everything works, the album survives a reload. */
export async function filedist({ browser, fileBase, webgl }) {
  if (!fileBase) return [check('double-click build', false, 'not built')]
  const s = await open(browser, fileBase, { webgl, timeout: 300000 })
  const { page, ev } = s
  await waitAnimals(page, 300000)
  await sleep(2000)
  const out = [check('opens from file://', true, `${(s.readyMs / 1000).toFixed(1)} s`)]
  const rec = await ev(() => window.__mara.recordings())
  out.push(check('sound recordings decoded', rec.loaded === rec.of, rec))
  await ev(() => window.__mara.tap('lion')); await sleep(800)
  out.push(check('tap works', (await ev(() => window.__mara.probe('lion'))).mood === 'calm', 'calm'))
  await ev(() => { window.__mara.game.getState().openCard(null); window.__mara.game.getState().setPhoto(true) }); await sleep(1500)
  const before = await ev(() => window.__mara.game.getState().albumCount)
  for (let k = 0; k < 2; k++) { await page.keyboard.press('Space'); await sleep(1500) }
  const after = await ev(() => window.__mara.game.getState().albumCount)
  await page.reload()
  await page.waitForFunction(() => window.__mara?.game?.getState().status === 'ready', null, { timeout: 300000 })
  await sleep(1500)
  const reloaded = await ev(() => window.__mara.game.getState().albumCount)
  out.push(check('photos saved and kept after a reload', after === before + 2 && reloaded === after, `${before} -> ${after} -> ${reloaded}`))
  out.push(check('no errors', !s.errors.length && !s.failed.length, [...s.errors, ...s.failed].slice(0, 4)))
  await s.close()
  return out
}

/** Layout: the reserve card fits without scrolling, the brand card toggles it, the rail folds, the phone layout fits. */
export async function ui({ browser, base }) {
  const out = []
  const card = page => page.evaluate(() => {
    const c = document.querySelector('section.card')
    return c ? { open: true, scroll: c.scrollHeight > c.clientHeight + 1 } : { open: false }
  })
  const rail = page => page.evaluate(() => Math.round(document.querySelector('nav[aria-label="导览图"]')?.getBoundingClientRect().width ?? 0))
  for (const [w, h] of [[1600, 900], [1366, 768], [1280, 720]]) {
    const s = await open(browser, base, { viewport: { width: w, height: h } })
    await s.ev(() => localStorage.removeItem('mara-rail-open'))
    await s.page.reload(); await s.page.waitForFunction(() => window.__mara?.game?.getState().status === 'ready', null, { timeout: 180000 })
    await sleep(1200)
    const c = await card(s.page)
    out.push(check(`reserve card fits at ${w}x${h}`, c.open && !c.scroll, c))
    const r0 = await rail(s.page)
    out.push(check(`rail ${w >= 1440 ? 'open' : 'folded'} at ${w} px`, w >= 1440 ? r0 > 200 : r0 < 80, `${r0} px`))
    if (w === 1280) {
      await s.page.click('nav[aria-label="导览图"] button[aria-expanded]'); await sleep(400)
      const r1 = await rail(s.page)
      await s.page.reload(); await s.page.waitForFunction(() => window.__mara?.game?.getState().status === 'ready', null, { timeout: 180000 }); await sleep(800)
      const r2 = await rail(s.page)
      out.push(check('rail opens again and the choice is kept', r1 > 200 && r2 > 200, `${r0} -> ${r1} -> after reload ${r2} px`))
    }
    if (w === 1600) {
      await s.page.click('header .card-btn'); await sleep(400)
      const a = (await card(s.page)).open
      await s.page.click('header .card-btn'); await sleep(400)
      const b = (await card(s.page)).open
      out.push(check('brand card closes and opens the reserve card', !a && b, `${a} -> ${b}`))
    }
    out.push(check(`no errors at ${w}x${h}`, !s.errors.length, s.errors.slice(0, 3)))
    await s.close()
  }
  const p = await open(browser, base, { viewport: { width: 390, height: 844 } })
  await sleep(1500)
  const phone = await p.ev(() => ({ wide: document.documentElement.scrollWidth, top: Math.min(...[...document.querySelectorAll('header .card, header button')].map(e => e.getBoundingClientRect().top)) }))
  out.push(check('phone: no sideways scroll, nothing under the host buttons', phone.wide <= 390 && phone.top >= 64, phone))
  await p.close()
  return out
}

/** WebGL2 (the fallback): draw calls per frame and fps, for the record; fails only above 190 draws. */
export async function perf({ browser, base }) {
  const s = await open(browser, base, { webgl: true, qs: 'perf&quality=lite' })
  await waitAnimals(s.page)
  await sleep(3000)
  await s.ev(() => window.__mara.perf())
  const f = await fps(s.page, 5000)
  const p = await s.ev(() => window.__mara.perf())
  await s.close()
  return [check('WebGL2 lite: draw calls a frame', p.drawCalls <= 190, `${p.drawCalls} draws, ${f.toFixed(0)} fps`)]
}

/**
 * The cheetah's hop onto its termite mound: up and down facing the way it goes (never backwards), no jump between
 * two frames (no snapping back), a second tap up there brings it down, three taps make it sprint once it lands,
 * and the sprint runs forwards too.
 */
export async function cheetah({ browser, base, webgl }) {
  const s = await open(browser, base, { webgl })
  const { page, ev } = s
  await waitAnimals(page)
  await driveTo(page, 'cheetah')
  await sleep(1500)
  await page.waitForFunction(() => window.__mara.probe('cheetah').clip === 'idle', null, { timeout: 20000 }).catch(() => {})
  const run = (taps) => ev(async taps => {
    const home = window.__mara.scene().getObjectByName('animal_cheetah'), piv = home.children[0], V = home.position.constructor
    const rows = [], t0 = performance.now(), done = new Set()
    window.__mara.tap('cheetah')
    await new Promise(end => {
      const f = () => {
        const t = (performance.now() - t0) / 1000
        for (const [at, n] of taps) if (t >= at && !done.has(at)) { done.add(at); for (let i = 0; i < n; i++) window.__mara.tap('cheetah') }
        piv.updateWorldMatrix(true, false)
        const w = new V(), d = new V(); piv.getWorldPosition(w); piv.getWorldDirection(d)
        const pr = window.__mara.probe('cheetah')
        rows.push([w.x, w.y, w.z, d.x, d.z, pr.seg, pr.mood, pr.phase])
        if (t < 12) requestAnimationFrame(f); else end()
      }
      requestAnimationFrame(f)
    })
    let jump = 0, back = 0, moving = 0, maxY = -9, y0 = rows[0][1]
    const segs = new Set(), moods = new Set()
    for (let i = 1; i < rows.length; i++) {
      const [x, y, z, fx, fz, seg, mood] = rows[i], q = rows[i - 1], dx = x - q[0], dz = z - q[2], d = Math.hypot(dx, dz)
      jump = Math.max(jump, Math.hypot(d, y - q[1])); maxY = Math.max(maxY, y)
      if (d > 0.004) { moving++; if ((dx * fx + dz * fz) / d < -0.3) back++ }
      if (seg) segs.add(seg); moods.add(mood)
    }
    return { jump: +jump.toFixed(3), back, moving, rise: +(maxY - y0).toFixed(2), segs: [...segs], moods: [...moods] }
  }, taps)
  const a = await run([[2.4, 1]])
  await sleep(4000)
  const b = await run([[2.4, 3]])
  const out = [
    check('it bounds up the mound and comes down', a.rise > 1 && a.segs.includes('top') && a.segs.includes('end'), a),
    // A frame of a bound moves up to ~0.3 on a slow frame (0.05 s); snapping back to the ground was 0.7-2.
    check('never moves backwards, never snaps back', a.back === 0 && b.back === 0 && a.jump < 0.5 && b.jump < 0.5, { back: [a.back, b.back], jump: [a.jump, b.jump] }),
    check('three taps on the mound: sprint after landing', b.moods.includes('angry'), b),
    check('no errors', !s.errors.length, s.errors.slice(0, 3)),
  ]
  await s.close()
  return out
}

export const ALL = { load, interact, cheetah, collide, herd, hatch, filedist, ui, perf }
