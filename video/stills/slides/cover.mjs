// 3:4 store cover: renders 00c_cover.html with render.mjs (2160x2880), then scales it to 1080x1440 JPEG.
//   node video/stills/slides/cover.mjs
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const sharp = createRequire(path.resolve(HERE, '../../../package.json'))('sharp')
sharp.cache(false) // Windows: a cached input keeps the file open, so it could not be replaced
const out = path.resolve(HERE, '../../out/images/00c_cover.jpg')
spawnSync(process.execPath, [path.join(HERE, 'render.mjs'), '00c_cover'], { stdio: 'inherit' })
const big = await fs.promises.readFile(out)
const info = await sharp(big).resize(1080, 1440, { kernel: 'lanczos3' }).jpeg({ quality: 92, mozjpeg: true }).toFile(out)
console.log('cover', `${info.width}x${info.height}`, `${(info.size / 1024).toFixed(0)} KB`)
