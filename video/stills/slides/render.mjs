// Renders every slides/*.html (or the ones named) to video/out/images/<name>.jpg at 3840x2160 with headless Chrome.
//   node video/stills/slides/render.mjs [00_main 01_board ...]
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.resolve(HERE, '../../out/images')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const TMP = path.join(process.env.KIROCREW_SCRATCH ?? HERE, 'slide-png')
fs.mkdirSync(OUT, { recursive: true })
fs.mkdirSync(TMP, { recursive: true })

const want = process.argv.slice(2)
const pages = fs.readdirSync(HERE).filter(f => f.endsWith('.html')).map(f => f.slice(0, -5)).filter(n => !want.length || want.includes(n))
for (const name of pages) {
  // A page may set its own size: <meta name="slide-size" content="1080x1920"> (CSS px; rendered at 2x).
  const html = fs.readFileSync(path.join(HERE, `${name}.html`), 'utf8')
  const [w, h] = (html.match(/name="slide-size" content="(\d+)x(\d+)"/) ?? [null, '1920', '1080']).slice(1)
  const png = path.join(TMP, `${name}.png`)
  try { fs.unlinkSync(png) } catch { /* first run */ }
  const r = spawnSync(CHROME, ['--headless=new', '--hide-scrollbars', '--force-device-scale-factor=2', `--window-size=${w},${h}`,
    '--virtual-time-budget=4000', '--default-background-color=000000ff', `--user-data-dir=${path.join(TMP, 'prof')}`,
    `--screenshot=${png}`, pathToFileURL(path.join(HERE, `${name}.html`)).href], { encoding: 'utf8' })
  if (!fs.existsSync(png)) { console.error(name, 'failed', r.stderr?.slice(-400)); continue }
  const jpg = path.join(OUT, `${name}.jpg`)
  spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', png, '-q:v', '2', '-update', '1', jpg])
  console.log('wrote', jpg, (fs.statSync(jpg).size / 1048576).toFixed(1), 'MB')
}
