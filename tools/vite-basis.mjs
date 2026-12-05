// Vite plugin: the Basis Universal transcoder for the KTX2 textures (src/scene/runtime.ts loads it from `basis/`).
// Served from three's own copy in dev and written to dist/basis/ by the build, so it always matches the KTX2Loader
// of the installed three. Plain JS (with vite-basis.d.mts) so the app's tsconfig needs no Node types.
import fs from 'node:fs'
import path from 'node:path'

const FILES = ['basis_transcoder.js', 'basis_transcoder.wasm']

/** @returns {import('vite').Plugin} */
export function basisTranscoder() {
  const dir = path.resolve('node_modules/three/examples/jsm/libs/basis')
  return {
    name: 'basis-transcoder',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const f = FILES.find(n => (req.url ?? '').split('?')[0].endsWith(`/basis/${n}`))
        if (!f) return next()
        res.setHeader('Content-Type', f.endsWith('.wasm') ? 'application/wasm' : 'text/javascript')
        fs.createReadStream(path.join(dir, f)).pipe(res)
      })
    },
    generateBundle() {
      for (const f of FILES) this.emitFile({ type: 'asset', fileName: `basis/${f}`, source: fs.readFileSync(path.join(dir, f)) })
    },
  }
}
