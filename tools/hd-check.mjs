// Side-by-side check of the web build and the HD build in Chrome (WebGPU), same views, same moment.
//
//   node tools/hd-check.mjs [web|hd|both] ["view view ..."]   (default both and the views in VIEWS)
//
// For each build: starts its Vite dev server (vite.config.ts or vite.hd.config.ts), opens Chrome on
// ?debug&quality=high and waits for the first screen (load time). Then the page clock is frozen (the virtual clock of
// video/capture/cap.mjs): frames are still drawn, but no time passes, so the background loads finish and every
// animal stands on its starting spot in its first idle pose, in both builds alike. Each view is shot in that state
// (models/work/hd/check/<build>_<view>.jpg). Afterwards the clock runs again and each view's frame rate is
// measured over 4 s of real time. Page errors are counted. One JSON report line per build (HD_CHECK ...).
// A view is 'home' (the start view) or name[@azimuth,polar,fit,hour]: World.tsx __mara.focus framing, the
// azimuth measured from the object's front; hour sets the time of day (e.g. 21 for the night lights).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const SCR = path.join(process.env.KIROCREW_SCRATCH ?? path.join(ROOT, 'models', 'work', 'hd'), 'hd-check')
const OUT = path.join(ROOT, 'models', 'work', 'hd', 'check')
const W = 1600, H = 900
const sleep = ms => new Promise(r => setTimeout(r, ms))
const [which = 'both', viewArg] = process.argv.slice(2)
const VIEWS = (viewArg ?? 'home animal_rhino animal_elephant animal_zebra animal_giraffe animal_lion tree_giraffe_1@-40,70,2.0 tent_camp_1@-40,64,2.6,21 jeep_root@-50,66,2.2').split(/\s+/)

// In the page before any of its scripts (as in video/capture/cap.mjs): performance.now and requestAnimationFrame
// on a clock that can be frozen and stepped.
const INJECT = `(() => {
  const P = performance, realNow = P.now.bind(P)
  const realRaf = window.requestAnimationFrame.bind(window), realCaf = window.cancelAnimationFrame.bind(window)
  const vt = { mode: 'real', t: 0, q: new Map(), id: 1e7 }
  P.now = () => vt.mode === 'real' ? realNow() : vt.t
  window.requestAnimationFrame = cb => { if (vt.mode === 'real') return realRaf(cb); const i = ++vt.id; vt.q.set(i, cb); return i }
  window.cancelAnimationFrame = i => { vt.q.delete(i); realCaf(i) }
  vt.freeze = () => { vt.t = realNow(); vt.mode = 'step' }
  vt.step = ms => { vt.t += ms; const q = vt.q; vt.q = new Map(); for (const cb of q.values()) { try { cb(vt.t) } catch (e) { console.error('raf', e && e.message) } } }
  vt.present = () => new Promise(r => realRaf(() => realRaf(r)))
  vt.run = () => { const q = vt.q; vt.q = new Map(); vt.mode = 'real'; for (const cb of q.values()) realRaf(cb) }
  window.__vt = vt
})()`

function cdp(url) {
  const ws = new WebSocket(url)
  let id = 0
  const pend = new Map(), listeners = []
  const ready = new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  ws.onmessage = e => {
    const m = JSON.parse(e.data)
    if (m.id && pend.has(m.id)) { const { res, rej } = pend.get(m.id); pend.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result) }
    else if (m.method) for (const l of listeners) l(m)
  }
  return { ready, on: f => listeners.push(f), close: () => ws.close(),
    send: (method, params = {}) => { const i = ++id; ws.send(JSON.stringify({ id: i, method, params })); return new Promise((res, rej) => { pend.set(i, { res, rej }); setTimeout(() => { if (pend.has(i)) { pend.delete(i); rej(new Error(method + ' timed out')) } }, 180000) }) } }
}

const parse = v => {
  const [name, opt] = v.split('@')
  const [az = -40, polar = 68, fit = 2.3, hour] = (opt ?? '').split(',').filter(Boolean).map(Number)
  return { name, az, polar, fit, hour, file: `${name}${hour !== undefined ? '_h' + hour : ''}` }
}

async function run(build) {
  const vite = await import(pathToFileURL(path.join(ROOT, 'node_modules/vite/dist/node/index.js')).href)
  const server = await vite.createServer({ root: ROOT, configFile: path.join(ROOT, build === 'hd' ? 'vite.hd.config.ts' : 'vite.config.ts'),
    cacheDir: path.join(SCR, 'vite-cache-' + build), logLevel: 'warn', server: { host: '127.0.0.1', port: build === 'hd' ? 5182 : 5183, strictPort: false } })
  await server.listen()
  const base = server.resolvedUrls.local[0]
  console.log(build, 'vite', base)
  const prof = path.join(SCR, 'chrome-' + build)
  fs.mkdirSync(prof, { recursive: true })
  try { fs.unlinkSync(path.join(prof, 'DevToolsActivePort')) } catch { /* first run */ }
  const chrome = spawn(CHROME, [`--user-data-dir=${prof}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
    `--window-size=${W + 20},${H + 140}`, '--window-position=30,30', '--mute-audio', '--disable-features=CalculateNativeWinOcclusion',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', 'about:blank'], { stdio: 'ignore' })
  const rep = { build, url: base, errors: [], views: {} }
  try {
    let portFile
    for (let i = 0; i < 150 && !portFile; i++) { try { portFile = fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8') } catch { await sleep(200) } }
    const [port] = portFile.trim().split(/\r?\n/)
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const page = cdp(targets.find(t => t.type === 'page').webSocketDebuggerUrl)
    await page.ready
    page.on(m => {
      const text = m.method === 'Runtime.exceptionThrown' ? m.params.exceptionDetails?.exception?.description
        : m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error' ? m.params.args.map(a => a.value ?? a.description).join(' ') : null
      if (text && rep.errors.length < 20) rep.errors.push(text.slice(0, 240))
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'warning' && (rep.warnings ??= []).length < 20)
        rep.warnings.push(m.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 240))
    })
    await page.send('Page.enable'); await page.send('Runtime.enable')
    await page.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: INJECT })
    const ev = async expression => {
      const r = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error('evaluate: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text))
      return r.result.value
    }
    // QUALITY=auto: the app picks its tier itself (lite below 40 fps), as for a visitor; default: always high.
    await page.send('Page.navigate', { url: `${base}?debug${process.env.QUALITY === 'auto' ? '' : '&quality=high'}` })
    const t0 = Date.now()
    for (;;) {
      await sleep(250)
      const s = await ev(`window.__mara ? __mara.game.getState().status : 'none'`).catch(e => 'eval failed: ' + e.message)
      if (s === 'ready') break
      if (s === 'error' || s === 'missing') throw new Error('app status ' + s)
      if (Date.now() - t0 > 600000) throw new Error('not ready after 600 s: ' + s)
    }
    rep.ready_s = +((Date.now() - t0) / 1000).toFixed(1)
    await ev(`__vt.freeze(); true`)
    console.log(build, 'ready', rep.ready_s)
    // Frozen clock: draw frames (no time passes) until no new resource has arrived for 6 s.
    const frames = n => ev(`(async () => { for (let i = 0; i < ${n}; i++) { __vt.step(0.001); await __vt.present() } return true })()`)
    // The migration herd (Herd.tsx) is built last, after every animal file: wait for it too.
    let last = -1, since = Date.now()
    const herdReady = () => ev(`!!__mara.herd?.()?.ready`).catch(() => true)
    while ((Date.now() - since < 6000 || (!(await herdReady()) && Date.now() - t0 < 240000)) && Date.now() - t0 < 900000) {
      await frames(5)
      const n = await ev(`performance.getEntriesByType('resource').length`)
      if (n !== last) { last = n; since = Date.now() }
    }
    rep.loaded_s = +((Date.now() - t0) / 1000).toFixed(1)
    console.log(build, 'loaded', rep.loaded_s)
    // 0.5 s of page time in 10 ms steps: the first idle clips fade in, nobody has started walking yet.
    await ev(`(async () => { for (let i = 0; i < 50; i++) { __vt.step(10); await __vt.present() } return true })()`)
    rep.models_mb = await ev(`+(performance.getEntriesByType('resource').filter(e => /\\/models\\//.test(e.name)).reduce((a, e) => a + (e.encodedBodySize || e.transferSize || 0), 0) / 1048576).toFixed(1)`)
    const url = await ev(`performance.getEntriesByType('resource').map(e => e.name).find(n => n.includes('react-three_fiber'))`)
    await ev(`import(${JSON.stringify(url)}).then(m => { window.__st = [...m._roots.values()][0].store; const c = __st.getState().controls; c.minDistance = 0.05; c.maxDistance = 400; c.setBoundary(); return true })`)
    await ev(`(() => { const st = __st.getState(), c = st.controls, V = st.camera.position.constructor; const p = c.getPosition(new V()), t = c.getTarget(new V()); window.__home = [p.x, p.y, p.z, t.x, t.y, t.z]; window.__hour0 = __mara.game.getState().hour; return true })()`)
    // Screenshots without the HUD (like video/capture/cap.mjs).
    await ev(`(() => { const s = document.createElement('style'); s.textContent = 'main > div.z-30 { display: none !important }'; document.head.appendChild(s); return true })()`)
    fs.mkdirSync(OUT, { recursive: true })
    const place = v => ev(`(() => {
      __mara.game.getState().setHour(${v.hour ?? '__hour0'})
      if (${JSON.stringify(v.name)} === 'home') { __st.getState().controls.setLookAt(...__home, false); return {} }
      return __mara.focus(${JSON.stringify(v.name)}, ${v.az}, ${v.polar}, ${v.fit}, true)
    })()`)
    // Views with an hour go last: the sky eases to a new hour over page time, so 6 s pass for them.
    const views = VIEWS.map(parse).sort((a, b) => (a.hour !== undefined) - (b.hour !== undefined))
    for (const v of views) {
      const r = await place(v)
      if (!r) { rep.views[v.file] = 'missing'; continue }
      if (v.hour !== undefined) await ev(`(async () => { for (let i = 0; i < 120; i++) { __vt.step(50); await __vt.present() } return true })()`)
      await frames(20)
      const img = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 90, fromSurface: true })
      const file = path.join(OUT, `${build}${process.env.QUALITY === 'auto' ? '-auto' : ''}_${v.file}.jpg`)
      fs.writeFileSync(file, Buffer.from(img.data, 'base64'))
      rep.views[v.file] = { ...r, shot: file }
    }
    // Frame rate with the clock running again.
    await ev(`__vt.run(); true`)
    for (const v of views) {
      if (rep.views[v.file] === 'missing') continue
      await place(v)
      await sleep(2000)
      rep.views[v.file].fps = await ev(`new Promise(res => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 4000) requestAnimationFrame(f); else res(+(n * 1000 / (performance.now() - t0)).toFixed(1)) }; requestAnimationFrame(f) })`)
    }
    rep.quality = await ev(`__mara.quality()`).catch(() => null)
    rep.herd = await ev(`(() => { const h = __mara.herd?.(); return h && { ready: h.ready, count: h.count ?? h.agents ?? null } })()`).catch(e => String(e))
    page.close()
  } finally {
    chrome.kill()
    await server.close()
  }
  return rep
}

for (const b of which === 'both' ? ['web', 'hd'] : [which]) {
  try { console.log('HD_CHECK', JSON.stringify(await run(b))) } catch (e) { console.log('HD_CHECK', JSON.stringify({ build: b, error: String(e) })) }
}
process.exit(0)
