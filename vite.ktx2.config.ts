import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, mergeConfig } from 'vite'
import base from './vite.config'
import { hdModels } from './tools/vite-hd.mjs'

/**
 * KTX2 build: the web app with the KTX2 copies of its models (ktx2/models, made by `npm run ktx2:models` from
 * public/models) in place of the WebP ones. Same files, same sizes on the network (+0.56 MB transcoder), about
 * 40 % less texture memory on the GPU (468.7 -> 274.5 MB on 12-05); see docs/1204-v2交付总结.md 5.10.
 * The overlay is the HD build's plugin pointed at another folder; its presence also makes the build ship basis/.
 *   npm run dev:ktx2 / build:ktx2 (-> dist-ktx2/) / preview:ktx2
 */
const dir = path.resolve('ktx2/models')
// Without the copies this would quietly be the WebP build again.
if (!fs.existsSync(dir)) throw new Error('ktx2/models is missing: run `npm run ktx2:models` first')

export default mergeConfig(base, defineConfig({
  plugins: [hdModels(dir)],
  server: { host: '127.0.0.1', port: 5182, strictPort: true },
  preview: { host: '127.0.0.1', port: 5183, strictPort: true },
  build: { outDir: 'dist-ktx2', emptyOutDir: true },
}))
