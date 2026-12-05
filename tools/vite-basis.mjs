// Vite plugin: the Basis Universal transcoder for KTX2 textures (src/scene/runtime.ts loads it from `basis/`).
// Served from three's own copy in dev, so it always matches the KTX2Loader of the installed three.
// The build writes it to <outDir>/basis/ only when a model of that build is KTX2: the HD build (vite.hd.config.ts,
// its `hd-models` plugin copies the KTX2 UASTC originals) needs it; the web delivery (public/models, WebP since
// 12-05) does not, and stays 0.56 MB smaller. Plain JS (with vite-basis.d.mts) so the app's tsconfig needs no Node types.
import fs from 'node:fs'
import path from 'node:path'

const FILES = ['basis_transcoder.js', 'basis_transcoder.wasm']

/** True when any .glb under `dir` uses KHR_texture_basisu (reads only each file's JSON chunk). */
function hasKtx2(dir) {
  if (!fs.existsSync(dir)) return false
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name)
    if (e.isDirectory()) { if (hasKtx2(f)) return true; continue }
    if (!e.name.endsWith('.glb')) continue
    const fd = fs.openSync(f, 'r')
    try {
      const head = Buffer.alloc(20)
      fs.readSync(fd, head, 0, 20, 0)
      const json = Buffer.alloc(head.readUInt32LE(12))
      fs.readSync(fd, json, 0, json.length, 20)
      if (json.includes('KHR_texture_basisu')) return true
    } finally { fs.closeSync(fd) }
  }
  return false
}

/** @returns {import('vite').Plugin} */
export function basisTranscoder() {
  const dir = path.resolve('node_modules/three/examples/jsm/libs/basis')
  let needed = false
  return {
    name: 'basis-transcoder',
    // For a check from a script: resolveConfig(...) then plugin.api.needed().
    api: { needed: () => needed },
    configResolved(c) {
      needed = c.plugins.some(p => p.name === 'hd-models') || hasKtx2(path.join(c.publicDir || path.resolve(c.root, 'public'), 'models'))
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const f = FILES.find(n => (req.url ?? '').split('?')[0].endsWith(`/basis/${n}`))
        if (!f) return next()
        res.setHeader('Content-Type', f.endsWith('.wasm') ? 'application/wasm' : 'text/javascript')
        fs.createReadStream(path.join(dir, f)).pipe(res)
      })
    },
    generateBundle() {
      if (!needed) return
      for (const f of FILES) this.emitFile({ type: 'asset', fileName: `basis/${f}`, source: fs.readFileSync(path.join(dir, f)) })
    },
  }
}
