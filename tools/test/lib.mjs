// Shared helpers of the automated checks (npm test): a static server bound to 127.0.0.1, a headless Chrome with the
// GPU on, and a page that collects errors and requests. The app is opened with ?debug, which loads the read-only
// helpers on window.__mara (src/scene/debug.ts) and goes straight in without waiting for a click.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

export const ANIMALS = ['elephant', 'giraffe', 'lion', 'rhino', 'leopard', 'zebra', 'cheetah', 'hippo', 'buffalo', 'wildebeest']
export const ROUTE = ['wildebeest', 'leopard', 'giraffe', 'elephant', 'lion', 'rhino', 'buffalo', 'zebra', 'cheetah', 'hippo']

const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp',
  '.glb': 'model/gltf-binary', '.mp4': 'video/mp4', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg', '.bin': 'application/octet-stream', '.ktx2': 'image/ktx2',
}

/** Serves `dir` on a free port of 127.0.0.1 (with Content-Length, so downloads can report progress). */
export async function serve(dir) {
  const root = path.resolve(dir)
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    if (p.endsWith('/')) p += 'index.html'
    const f = path.normalize(path.join(root, p))
    if (!f.startsWith(root)) { res.writeHead(403); res.end(); return }
    fs.readFile(f, (err, data) => {
      if (err) { res.writeHead(404); res.end(); return }
      res.writeHead(200, { 'content-type': TYPES[path.extname(f).toLowerCase()] ?? 'application/octet-stream', 'content-length': data.length })
      res.end(data)
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { base: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise(r => server.close(r)) }
}

export const fileUrl = dir => pathToFileURL(path.join(path.resolve(dir), 'index.html')).href

/** Chrome (or Edge) on this machine; CHROME=<path> picks another. */
export function chromePath() {
  const list = [process.env.CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  const p = list.find(x => x && fs.existsSync(x))
  if (!p) throw new Error('no Chrome found: set CHROME to its path')
  return p
}

export function launch() {
  return chromium.launch({ executablePath: chromePath(), headless: true,
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'] })
}

/**
 * A page on `url` (?debug added; `webgl` forces the WebGL2 backend), with its errors, failed requests and every
 * request URL collected. Waits until the sandbox is open.
 */
export async function open(browser, url, { webgl = false, qs = '', viewport = { width: 1600, height: 900 }, wait = true, timeout = 180000 } = {}) {
  const context = await browser.newContext({ viewport })
  const page = await context.newPage()
  const errors = [], failed = [], requests = []
  page.on('pageerror', e => errors.push(`pageerror ${e.message.slice(0, 300)}`))
  page.on('console', m => {
    if (m.type() === 'error') errors.push(`console ${m.text().slice(0, 300)}`)
    // SHOWLOG=<regex>: page log lines that match go to the runner's output.
    if (process.env.SHOWLOG && new RegExp(process.env.SHOWLOG).test(m.text())) console.log(`  [page] ${m.text().slice(0, 400)}`)
  })
  page.on('requestfailed', r => { if (!/net::ERR_ABORTED/.test(r.failure()?.errorText ?? '')) failed.push(`${r.url().slice(-80)} ${r.failure()?.errorText}`) })
  page.on('response', r => { if (r.status() >= 400) failed.push(`${r.status()} ${r.url().slice(-80)}`) })
  page.on('request', r => requests.push(r.url()))
  const q = ['debug', webgl ? 'renderer=webgl' : '', qs].filter(Boolean).join('&')
  const t0 = Date.now()
  await page.goto(`${url}?${q}`)
  if (wait) await waitReady(page, timeout)
  const ev = (f, a) => page.evaluate(f, a)
  return { context, page, ev, errors, failed, requests, readyMs: Date.now() - t0, close: () => context.close() }
}

export const waitReady = (page, timeout = 180000) =>
  page.waitForFunction(() => window.__mara?.game?.getState().status === 'ready' && !!window.__mara.scene, null, { timeout, polling: 100 })

/** All ten species' models in, the P2 creatures ready. */
export async function waitAnimals(page, timeout = 120000) {
  await page.waitForFunction(ids => ids.every(id => window.__mara?.probe?.(id)?.model), ANIMALS, { timeout })
  await page.waitForFunction(() => !window.__mara.extras() || window.__mara.extras().ready, null, { timeout })
}

/** Drives to a stop and waits until the jeep stands there. Returns the seconds it took. */
export async function driveTo(page, id, timeout = 60000) {
  const t0 = Date.now()
  await page.evaluate(i => { const g = window.__mara.game.getState(); g.openCard(null); g.travelTo(i) }, id)
  await page.waitForFunction(i => window.__mara.state().at === i && !window.__mara.jeep()?.moving, id, { timeout, polling: 200 })
  return (Date.now() - t0) / 1000
}

/** fps over `ms`. */
export const fps = (page, ms) => page.evaluate(t => new Promise(r => {
  let n = 0; const t0 = performance.now()
  const f = () => { n++; if (performance.now() - t0 < t) requestAnimationFrame(f); else r(n * 1000 / (performance.now() - t0)) }
  requestAnimationFrame(f)
}), ms)

/** One check's line: pass when `ok`, with what was measured. */
export const check = (name, ok, got) => ({ name, ok: !!ok, got: typeof got === 'string' ? got : JSON.stringify(got) })
