// Deterministic footage capture of the Mara app for the promo film.
// Starts the app's Vite dev server and a Chrome window (WebGPU), swaps the page clock for a virtual one
// (performance.now + requestAnimationFrame), then for every frame: sets camera / hour / weather, steps the
// clock by 1/30 s, takes a CDP screenshot and pipes it into ffmpeg. Frame rate on screen does not matter.
//
//   node video/capture/cap.mjs <plan.mjs> [shotA,shotB]      (env DSF=1.5 renders supersampled)
//
// A plan exports { shots: [...] }. A shot: { name, frames, preroll?, still?, setup?(objs), at(f, n, objs) }
// at() returns { cam: { pos, target }, fov?, hour?, weather?, tap?, view? } for frame f of n.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PROJECT = path.resolve(HERE, '../..')
const VIDEO = path.resolve(HERE, '..')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const SCR = process.env.KIROCREW_SCRATCH ? path.join(process.env.KIROCREW_SCRATCH, 'promo') : path.join(VIDEO, '.cap')
const W = 1920, H = 1080, FPS = 30
const DSF = Number(process.env.DSF ?? 1)
const sleep = ms => new Promise(r => setTimeout(r, ms))

const [planArg, onlyArg] = process.argv.slice(2)
if (!planArg) { console.error('usage: node cap.mjs <plan.mjs> [shot,shot]'); process.exit(1) }
const plan = (await import(pathToFileURL(path.resolve(planArg)).href)).default
const only = onlyArg ? new Set(onlyArg.split(',')) : null
const shots = plan.shots.filter(s => !only || only.has(s.name))
// OUT_DIR (relative to video/) overrides the plan's output folder, e.g. footage-hd for the HD build.
const outDir = path.resolve(VIDEO, process.env.OUT_DIR ?? plan.out ?? 'footage')
fs.mkdirSync(outDir, { recursive: true })
fs.mkdirSync(path.join(SCR, 'stills'), { recursive: true })

// Runs in the page before any of its scripts.
const INJECT = `(() => {
  const P = performance, realNow = P.now.bind(P)
  const realRaf = window.requestAnimationFrame.bind(window), realCaf = window.cancelAnimationFrame.bind(window)
  const vt = { mode: 'real', t: 0, q: new Map(), id: 1e7 }
  P.now = () => vt.mode === 'real' ? realNow() : vt.t
  window.requestAnimationFrame = cb => { if (vt.mode === 'real') return realRaf(cb); const i = ++vt.id; vt.q.set(i, cb); return i }
  window.cancelAnimationFrame = i => { vt.q.delete(i); realCaf(i) }
  vt.freeze = () => { if (vt.mode === 'step') return; vt.t = realNow(); vt.mode = 'step' }
  vt.step = ms => { vt.t += ms; const q = vt.q; vt.q = new Map(); for (const cb of q.values()) { try { cb(vt.t) } catch (e) { console.error('raf', e && e.message) } } }
  vt.present = () => new Promise(r => realRaf(() => realRaf(r)))
  window.__vt = vt
  // SEED: Math.random becomes a seeded generator (mulberry32), so the animals roam the same way every run.
  const seed = ${Number(process.env.SEED ?? 0)}
  if (seed) { let s = seed >>> 0; Math.random = () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
  const css = document.createElement('style')
  css.textContent = 'html:not(.cap-ui) main > div.z-30 { display: none !important } body { cursor: none }'
  document.addEventListener('DOMContentLoaded', () => document.head.appendChild(css))
})()`

// Helpers defined in the page once the app is ready.
const HELPERS = `window.__cap = {
  async init() {
    const url = performance.getEntriesByType('resource').map(e => e.name).find(n => n.includes('react-three_fiber'))
    const m = await import(url)
    this.store = [...m._roots.values()][0].store
    const c = this.store.getState().controls
    c.minDistance = 0.05; c.maxDistance = 400; c.minPolarAngle = 0; c.maxPolarAngle = Math.PI
    c.setBoundary()
    return { url, controls: !!c }
  },
  objs(names) {
    const out = {}
    for (const n of names) {
      const f = __mara.focus(n)
      const o = __mara.scene().getObjectByName(n)
      if (f && o) { const e = o.matrixWorld.elements; f.yaw = +(Math.atan2(e[8], e[10]) * 180 / Math.PI).toFixed(1) }
      out[n] = f
    }
    return out
  },
  // Camera on a moving object: orbit (az, polar in degrees, dist) round its smoothed world position + dy.
  follow(s) {
    const o = __mara.scene().getObjectByName(s.name)
    if (!o) return null
    o.updateWorldMatrix(true, false)
    const e = o.matrixWorld.elements, p = [e[12], e[13] + (s.dy || 0), e[14]]
    const key = s.name
    if (!this.fol || this.fol.key !== key || s.reset) this.fol = { key, p }
    else { const k = s.k ?? 0.08; this.fol.p = this.fol.p.map((v, i) => v + (p[i] - v) * k) }
    const c = this.fol.p.map((v, i) => v + ((s.shift || [0, 0, 0])[i]))
    const a = s.az * Math.PI / 180, pl = s.polar * Math.PI / 180
    return { pos: [c[0] + s.dist * Math.sin(pl) * Math.sin(a), c[1] + s.dist * Math.cos(pl), c[2] + s.dist * Math.sin(pl) * Math.cos(a)], target: c }
  },
  names(re) {
    const r = new RegExp(re), out = []
    __mara.scene().traverse(o => { if (o.name && r.test(o.name)) out.push(o.name) })
    return [...new Set(out)]
  },
  apply(s) {
    const g = __mara.game.getState()
    if (s.hour !== undefined && Math.abs(g.hour - s.hour) > 1e-4) g.setHour(s.hour)
    if (s.weather && __mara.game.getState().weather !== s.weather) __mara.game.getState().setWeather(s.weather)
    if (s.view && g.view !== s.view) g.setView(s.view)
    if (s.travel) g.travelTo(s.travel)
    if (s.tap) __mara.tap(s.tap)
    if (s.card !== undefined) g.openCard(s.card)
    if (s.damage) __mara.damage(s.damage)
    if (s.repair) __mara.game.getState().repair(s.repair)
    if (s.photo !== undefined && __mara.game.getState().photo !== s.photo) __mara.game.getState().setPhoto(s.photo)
    // ui: show the overlay layer (hidden by default; the photo mode's viewfinder lives there).
    if (s.ui !== undefined) document.documentElement.classList.toggle('cap-ui', !!s.ui)
    if (s.key) window.dispatchEvent(new KeyboardEvent('keydown', { key: s.key === 'Space' ? ' ' : s.key, code: s.key, bubbles: true }))
    if (s.js) (0, eval)(s.js)
    const st = this.store.getState()
    if (s.fov && st.camera.fov !== s.fov) { st.camera.fov = s.fov; st.camera.updateProjectionMatrix() }
    const cam = s.follow ? this.follow(s.follow) : s.cam
    if (cam) { const p = cam.pos, t = cam.target; st.controls.setLookAt(p[0], p[1], p[2], t[0], t[1], t[2], false) }
  },
  async frame(s, steps) {
    this.apply(s)
    for (let i = 0; i < (steps || 1); i++) __vt.step(${1000 / FPS})
    await __vt.present()
  },
}; true`

function cdp(url) {
  const ws = new WebSocket(url)
  let id = 0
  const pend = new Map(), listeners = []
  const ready = new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  ws.onmessage = e => {
    const m = JSON.parse(e.data)
    if (m.id && pend.has(m.id)) {
      const { res, rej } = pend.get(m.id); pend.delete(m.id)
      m.error ? rej(new Error(m.error.message)) : res(m.result)
    } else if (m.method) for (const l of listeners) l(m)
  }
  return {
    ready,
    on: f => listeners.push(f),
    send: (method, params = {}) => { const i = ++id; ws.send(JSON.stringify({ id: i, method, params })); return new Promise((res, rej) => pend.set(i, { res, rej })) },
    close: () => ws.close(),
  }
}

let server, chrome, page, browser, lost = false
try {
  // APP_ROOT: a clean checkout to film (e.g. a git worktree at HEAD), so uncommitted edits stay out of the footage.
  const ROOT = path.resolve(process.env.APP_ROOT ?? PROJECT)
  process.chdir(ROOT)
  const vite = await import(pathToFileURL(path.join(PROJECT, 'node_modules/vite/dist/node/index.js')).href)
  // CONFIG: another Vite config of the app, e.g. vite.hd.config.ts (the HD build: Hyper3D originals from hd/models).
  server = await vite.createServer({ root: ROOT, configFile: process.env.CONFIG ? path.join(ROOT, process.env.CONFIG) : undefined, cacheDir: path.join(SCR, process.env.CONFIG ? 'vite-cache-hd' : 'vite-cache'), logLevel: 'warn', server: { host: '127.0.0.1', port: 5199, strictPort: false } })
  await server.listen()
  const base = server.resolvedUrls.local[0]
  console.log('vite', base)

  const prof = path.join(SCR, 'chrome-prof')
  fs.mkdirSync(prof, { recursive: true })
  try { fs.unlinkSync(path.join(prof, 'DevToolsActivePort')) } catch { /* first run */ }
  chrome = spawn(CHROME, [
    `--user-data-dir=${prof}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
    '--window-size=1400,900', '--window-position=40,40', '--mute-audio',
    '--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--disable-background-timer-throttling', 'about:blank',
  ], { stdio: 'ignore' })
  let portFile
  for (let i = 0; i < 150 && !portFile; i++) { try { portFile = fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8') } catch { await sleep(200) } }
  if (!portFile) throw new Error('chrome did not open a debugging port')
  const [port, browserPath] = portFile.trim().split(/\r?\n/)
  browser = cdp(`ws://127.0.0.1:${port}${browserPath}`)
  await browser.ready
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  page = cdp(targets.find(t => t.type === 'page').webSocketDebuggerUrl)
  await page.ready
  let errors = 0
  page.on(m => {
    const text = m.method === 'Runtime.exceptionThrown' ? m.params.exceptionDetails?.exception?.description
      : m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error' ? m.params.args.map(a => a.value ?? a.description).join(' ') : null
    if (!text) return
    if (/Device Lost/i.test(text)) { lost = true; console.log('GPU device lost') }
    if (++errors <= 5) console.log('page:', text.slice(0, 300))
  })
  await page.send('Page.enable')
  await page.send('Runtime.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: DSF, mobile: false })
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: INJECT })

  const ev = async expression => {
    const r = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error('evaluate: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text))
    return r.result.value
  }

  await page.send('Page.navigate', { url: `${base}?debug&quality=high` })
  const t0 = Date.now()
  for (;;) {
    await sleep(1000)
    const s = await ev(`window.__mara ? __mara.game.getState().status : 'none'`).catch(() => 'reload')
    if (s === 'ready') break
    if (s === 'error' || s === 'missing') throw new Error('app status ' + s)
    if (Date.now() - t0 > 400000) throw new Error('app not ready after 400 s (' + s + ')')
  }
  console.log('app ready in', ((Date.now() - t0) / 1000).toFixed(0), 's; settling')
  if (process.env.WAIT_ALL) {
    // HD build: background models take ~30 s more. The page clock is frozen now (frames still drawn, 1 µs apart,
    // so loaders and pipeline compiles finish but nobody walks off), until the herd is built and no new resource
    // has arrived for 6 s.
    await ev(`__vt.freeze(); true`)
    let last = -1, since = Date.now()
    while (Date.now() - t0 < 400000) {
      await ev(`(async () => { for (let i = 0; i < 5; i++) { __vt.step(0.001); await __vt.present() } return true })()`)
      const n = await ev(`performance.getEntriesByType('resource').length`)
      if (n !== last) { last = n; since = Date.now() }
      if (Date.now() - since > 6000 && await ev(`!!__mara.herd?.()?.ready`).catch(() => true)) break
    }
    console.log('all loaded in', ((Date.now() - t0) / 1000).toFixed(0), 's,', last, 'resources')
  }
  if (!process.env.WAIT_ALL) await sleep(Number(plan.settle ?? 8000))
  await ev(`__vt.freeze(); true`)
  await ev(HELPERS)
  console.log('init', JSON.stringify(await ev(`__cap.init()`)))
  if (plan.probe) console.log('names', JSON.stringify(await ev(`__cap.names(${JSON.stringify(plan.probe)})`)))
  const objs = await ev(`__cap.objs(${JSON.stringify(plan.objects ?? [])})`)
  // evals: extra page values for the shots (e.g. the herd's ford points), as objs[key].
  for (const [k, expr] of Object.entries(plan.evals ?? {})) objs[k] = await ev(expr)
  if (plan.printObjects) console.log('objects', JSON.stringify(objs))

  if (plan.trace) {
    // A probe run before the shots: `frames` frames of `state`, logging `expr` every `every` frames.
    const { expr, every = 60, frames = 600, state = {} } = plan.trace
    for (let i = 0; i <= frames; i++) {
      await ev(`__cap.frame(${JSON.stringify(state)}).then(() => true)`)
      if (i % every === 0) console.log(`trace ${(i / FPS).toFixed(1)}s`, JSON.stringify(await ev(expr)))
    }
  }

  // Pre-roll: let the hour, the weather and the camera settle before the first kept frame. `pre(i, pre, objs)`
  // scripts it frame by frame (default: the shot's first frame); `until` (a page expression) extends it until true.
  const preroll = async (shot, n) => {
    if (shot.setup) await ev(`__cap.apply(${JSON.stringify(shot.setup(objs))}); true`)
    const pre = shot.preroll ?? 45
    const state = i => (shot.pre ? shot.pre(i, pre, objs) : shot.at(0, n, objs))
    for (let i = 0; i < pre; i++) await ev(`__cap.frame(${JSON.stringify(state(i))}).then(() => true)`)
    if (shot.until) {
      let i = 0
      for (; i < (shot.untilMax ?? 1800) && !(await ev(shot.until)); i += 10) {
        for (let k = 0; k < 10; k++) await ev(`__cap.frame(${JSON.stringify(state(pre - 1))}).then(() => true)`)
      }
      console.log(`  ${shot.name}: until met after ${i} extra frames`)
    }
  }

  // STILLS=1: runs every shot without encoding and saves frames `stills` (default first, middle, last), to check framing.
  if (process.env.STILLS) {
    for (const shot of shots) {
      const n = shot.frames
      await preroll(shot, n)
      const keep = new Set(shot.stills ?? [0, Math.floor(n / 2), n - 1])
      for (let f = 0; f < n; f++) {
        await ev(`__cap.frame(${JSON.stringify(shot.at(f, n, objs))}).then(() => true)`)
        if (shot.trace && f % 15 === 0) console.log(`  f${f}`, JSON.stringify(await ev(shot.trace)))
        if (!keep.has(f)) continue
        const img = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 85, fromSurface: true })
        fs.writeFileSync(path.join(SCR, 'stills', `${shot.name}_${String(f).padStart(3, '0')}.jpg`), Buffer.from(img.data, 'base64'))
      }
      console.log('stills', shot.name, [...keep].join(','))
    }
    shots.length = 0
  }

  for (const shot of shots) {
    const n = shot.still ? 1 : shot.frames
    const ts = Date.now()
    await preroll(shot, n)
    let ff
    if (shot.keep) {
      // Stills from a running shot: frames `keep` as JPEG (q95), `<name>.jpg` for one frame, else `<name>_<f>.jpg`.
      for (let f = 0; f < n; f++) {
        if (lost) throw new Error(`GPU device lost in shot ${shot.name} at frame ${f}`)
        await ev(`__cap.frame(${JSON.stringify(shot.at(f, n, objs))}).then(() => true)`)
        if (!shot.keep.includes(f)) continue
        const img = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 95, fromSurface: true })
        fs.writeFileSync(path.join(outDir, shot.keep.length === 1 ? `${shot.name}.jpg` : `${shot.name}_${f}.jpg`), Buffer.from(img.data, 'base64'))
      }
      console.log(`shot ${shot.name}: kept ${shot.keep.join(',')} in ${((Date.now() - ts) / 1000).toFixed(1)} s`)
      continue
    }
    if (!shot.still) {
      ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
        '-vf', `scale=${W}:${H}:flags=lanczos`, '-c:v', 'libx264', '-preset', 'slow', '-crf', '14', '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart', path.join(outDir, `${shot.name}.mp4`)], { stdio: ['pipe', 'inherit', 'inherit'] })
    }
    for (let f = 0; f < n; f++) {
      if (lost) throw new Error(`GPU device lost in shot ${shot.name} at frame ${f}`)
      await ev(`__cap.frame(${JSON.stringify(shot.at(f, n, objs))}).then(() => true)`)
      const shotImg = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 95, fromSurface: true })
      const buf = Buffer.from(shotImg.data, 'base64')
      if (shot.still) fs.writeFileSync(path.join(outDir, `${shot.name}.jpg`), buf)
      else if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r))
    }
    if (ff) { ff.stdin.end(); await new Promise(r => ff.on('close', r)) }
    console.log(`shot ${shot.name}: ${n} frame(s) in ${((Date.now() - ts) / 1000).toFixed(1)} s`)
  }
} finally {
  try { await browser?.send('Browser.close') } catch { /* already gone */ }
  page?.close(); browser?.close()
  await sleep(500)
  try { chrome?.kill() } catch { /* gone */ }
  await server?.close()
}
