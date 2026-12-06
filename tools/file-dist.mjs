// Makes a built dist folder open by double-clicking index.html (file://), with no server. The project and its
// `npm run build` stay as they are; this rewrites a build afterwards (npm run release does it for every package).
//
//   node tools/file-dist.mjs <dist folder> [more folders...]      (in place; a second run does nothing)
//
// Why a plain build does not open from file://: the page's origin is "null" there, so the browser refuses
//   1. the ES module scripts and the crossorigin stylesheet Vite writes into index.html (CORS), and
//   2. every fetch() of a local file: manifest.json, the .glb models, scatter.json/.bin, the grass masks, and the
//      KTX2 transcoder (basis/) the KTX2 and HD versions load.
// What this does:
//   1. bundles assets/index-*.js and the chunks it imports into one classic script, assets/app.js (esbuild, IIFE),
//      and loads it with <script defer> (no type="module", no crossorigin);
//   2. moves every file under models/, basis/ and sounds/ (the recordings) into files/<path>.js, a classic script holding it as base64, and
//      adds assets/file-shim.js, which answers the app's fetch() of those paths from them (one <script> tag per
//      file, loaded on first use, freed after it is read). Over http the same build works too.
// Images (<img>) and videos (<video>) under art/ and media/ open from file:// as they are and stay files.
// Base64 makes those files a third bigger; zipped, the package stays about the same size.
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'

const MIME = { '.glb': 'model/gltf-binary', '.json': 'application/json', '.bin': 'application/octet-stream', '.webp': 'image/webp', '.png': 'image/png', '.ktx2': 'image/ktx2', '.js': 'text/javascript', '.wasm': 'application/wasm', '.mp3': 'audio/mpeg', '.md': 'text/markdown' }
// Folders whose files the app fetch()es (everything else is used through <img> / <video> / CSS).
const FETCHED = ['models', 'basis', 'sounds']

const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
const rel = (root, f) => path.relative(root, f).split(path.sep).join('/')

/** The fetch() stand-in, run before the app. FILES: key -> [mime, bytes]. */
const shim = files => `// tools/file-dist.mjs: serves the app's fetch() of models/ and basis/ from files/<path>.js (base64), so the
// page also works from file://, where the browser refuses fetch() of local files.
(() => {
  const FILES = ${JSON.stringify(files)}
  const root = new URL('../', document.currentScript.src).href
  // Every fetch() waiting for a file gets the base64 text itself; nothing is kept after that, so a file the app
  // asks for twice at once (two loaders sharing a model) is read once and a later fetch loads the script again.
  const wait = Object.create(null)
  // Script files are taken a few at a time, at most BUDGET bytes in flight (always at least one): parsing many
  // 50-100 MB scripts at once (the HD models) fills the page's heap and stalls it.
  const BUDGET = 96 * 1048576, MAX = 6
  const queue = []
  let active = 0, bytes = 0
  const pump = () => {
    while (queue.length && active < MAX && (active === 0 || bytes + FILES[queue[0]][1] <= BUDGET)) {
      const key = queue.shift(), size = FILES[key][1]
      active++; bytes += size
      const s = document.createElement('script')
      const end = () => { s.remove(); active--; bytes -= size; pump() }
      s.src = root + 'files/' + key.split('/').map(encodeURIComponent).join('/') + '.js'
      s.onload = end
      s.onerror = () => { end(); const w = wait[key] || []; delete wait[key]; w.forEach(f => f[1](new TypeError('Failed to fetch ' + key))) }
      document.head.appendChild(s)
    }
  }
  window.__maraFile = (key, b64) => { const w = wait[key]; delete wait[key]; if (w) w.forEach(f => f[0](b64)) }
  const load = key => new Promise((resolve, reject) => {
    if (wait[key]) { wait[key].push([resolve, reject]); return }
    wait[key] = [[resolve, reject]]
    queue.push(key)
    pump()
  })
  const decode = b64 => {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(b64)
    const s = atob(b64), u = new Uint8Array(s.length)
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i)
    return u
  }
  const realFetch = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const href = typeof input === 'string' || input instanceof URL ? String(input) : input.url
    let key = null
    try {
      const u = new URL(href, document.baseURI)
      u.search = ''; u.hash = ''
      if (u.href.startsWith(root)) key = decodeURIComponent(u.href.slice(root.length))
    } catch (e) { /* not a URL we serve */ }
    const f = key && FILES[key]
    if (!f) return realFetch(input, init)
    const bytes = decode(await load(key))
    return new Response(bytes, { status: 200, headers: { 'Content-Type': f[0], 'Content-Length': String(bytes.length) } })
  }
})()
`

export async function convert(dist) {
  dist = path.resolve(dist)
  const htmlFile = path.join(dist, 'index.html')
  let html = fs.readFileSync(htmlFile, 'utf8')
  if (html.includes('file-shim.js')) {
    // Already converted: only bring assets/file-shim.js up to date (its file list is kept).
    const shimFile = path.join(dist, 'assets', 'file-shim.js')
    const files = JSON.parse(/const FILES = (\{.*\})\n/.exec(fs.readFileSync(shimFile, 'utf8'))[1])
    fs.writeFileSync(shimFile, shim(files))
    console.log(`${dist}: already converted; file-shim.js refreshed`)
    return
  }
  const entry = /<script type="module"[^>]*src="\.\/(assets\/[^"]+\.js)"[^>]*><\/script>/.exec(html)
  if (!entry) throw new Error(`${dist}: no module entry script in index.html`)
  const before = walk(dist).reduce((a, f) => a + fs.statSync(f).size, 0)

  // 1. One classic script for the app.
  const chunks = walk(path.join(dist, 'assets')).filter(f => f.endsWith('.js'))
  // Lazy chunks (the migration herd) are folded in as well: esbuild turns import() into a promise of the module.
  // Their preload lists go: the files they name are gone once bundled (a <link rel=modulepreload> to them would fail).
  for (const f of chunks) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/__vite__mapDeps\(\[[\d,]*\]\)/g, '[]'))
  // Vite's preload helper resolves them against import.meta.url, which a classic script lacks: the script's own URL.
  await build({ entryPoints: [path.join(dist, entry[1])], bundle: true, format: 'iife', minify: true, target: 'es2022',
    outfile: path.join(dist, 'assets', 'app.js'), logLevel: 'warning', legalComments: 'none',
    banner: { js: 'var __maraAppUrl=(document.currentScript&&document.currentScript.src)||location.href;' },
    define: { 'import.meta.url': '__maraAppUrl' } })
  for (const f of chunks) fs.rmSync(f)

  // 2. Fetched files into files/<path>.js.
  const files = {}
  for (const top of FETCHED) {
    const dir = path.join(dist, top)
    if (!fs.existsSync(dir)) continue
    for (const f of walk(dir)) {
      // Notes for people (sounds/CREDITS.md) stay as they are.
      if (/\.md$/i.test(f)) continue
      const key = rel(dist, f)
      const bytes = fs.readFileSync(f)
      const out = path.join(dist, 'files', ...key.split('/')) + '.js'
      fs.mkdirSync(path.dirname(out), { recursive: true })
      fs.writeFileSync(out, `__maraFile(${JSON.stringify(key)},"${bytes.toString('base64')}")\n`)
      files[key] = [MIME[path.extname(f).toLowerCase()] ?? 'application/octet-stream', bytes.length]
      fs.rmSync(f)
    }
    // Folders left empty go (a folder with a note in it stays).
    const prune = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) prune(path.join(d, e.name)); if (!fs.readdirSync(d).length) fs.rmdirSync(d) }
    prune(dir)
  }
  fs.writeFileSync(path.join(dist, 'assets', 'file-shim.js'), shim(files))

  // 3. index.html: the shim, then the app as classic scripts; no module preloads; no crossorigin.
  html = html
    .replace(entry[0], '<script src="./assets/file-shim.js"></script>\n    <script defer src="./assets/app.js"></script>')
    .replace(/\s*<link rel="modulepreload"[^>]*>/g, '')
    .replace(/(<link rel="stylesheet")\s+crossorigin/g, '$1')
  fs.writeFileSync(htmlFile, html)
  const after = walk(dist).reduce((a, f) => a + fs.statSync(f).size, 0)
  console.log(`${dist}: ${Object.keys(files).length} files embedded; ${(before / 1048576).toFixed(2)} -> ${(after / 1048576).toFixed(2)} MB, ${walk(dist).length} files`)
}

// Command line (tools/release.mjs imports convert() instead).
if (path.resolve(process.argv[1] ?? '').toLowerCase() === import.meta.filename.toLowerCase()) {
  const dirs = process.argv.slice(2)
  if (!dirs.length) { console.error('usage: node tools/file-dist.mjs <dist folder> [...]'); process.exit(1) }
  for (const d of dirs) await convert(d)
}
