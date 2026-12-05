import { defineConfig, mergeConfig } from 'vite'
import base from './vite.config'
import { hdModels } from './tools/vite-hd.mjs'

/**
 * HD build: the same app with the Hyper3D original models (hd/models, see models/scripts/v2_hd.py) in place
 * of the compressed ones. Not for the delivery zip (the models alone are several hundred MB).
 *   npx vite --config vite.hd.config.ts            dev server, http://127.0.0.1:5180
 *   npx vite build --config vite.hd.config.ts      -> dist-hd/ (serve it, e.g. npx vite preview --config vite.hd.config.ts)
 */
export default mergeConfig(base, defineConfig({
  plugins: [hdModels()],
  server: { host: '127.0.0.1', port: 5180, strictPort: true },
  preview: { host: '127.0.0.1', port: 5181, strictPort: true },
  build: { outDir: 'dist-hd', emptyOutDir: true },
}))
