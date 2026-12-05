// Vite plugin for the HD build (vite.hd.config.ts): every file under hd/models (the Hyper3D originals from
// models/scripts/v2_hd.py + tools/hd-pack.mjs) replaces the file of the same path under public/models; the rest
// of the web build's models (scatter, road path, grass masks, ...) is used as it is. The app code is the same.
// Dev / preview: requests for models/<path> are answered from hd/models/<path> when that file exists.
// Build: after Vite has copied public/, hd/models is copied over <outDir>/models.
import fs from 'node:fs'
import path from 'node:path'

const TYPES = { '.glb': 'model/gltf-binary', '.json': 'application/json', '.webp': 'image/webp', '.bin': 'application/octet-stream', '.ktx2': 'image/ktx2' }

/** @returns {import('vite').Plugin} */
export function hdModels(dir = path.resolve('hd/models')) {
  let outDir = 'dist-hd'
  const serve = (req, res, next) => {
    const url = decodeURIComponent((req.url ?? '').split('?')[0])
    const i = url.indexOf('/models/')
    if (i < 0) return next()
    const file = path.join(dir, url.slice(i + '/models/'.length))
    if (!file.startsWith(dir) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return next()
    res.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream')
    res.setHeader('Content-Length', fs.statSync(file).size)
    res.setHeader('Cache-Control', 'no-cache')
    fs.createReadStream(file).pipe(res)
  }
  return {
    name: 'hd-models',
    configResolved(c) { outDir = path.resolve(c.root, c.build.outDir) },
    configureServer(server) { server.middlewares.use(serve) },
    configurePreviewServer(server) { server.middlewares.use(serve) },
    closeBundle() {
      if (fs.existsSync(dir)) fs.cpSync(dir, path.join(outDir, 'models'), { recursive: true, force: true })
    },
  }
}
