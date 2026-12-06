// Run ZIP for the Xiaomi Browser interactive-app platform (developer-skill v1.6, SKILL.md "打包").
//
//   npm run pack:xiaomi               KTX2 version -> release/2-ktx2/maasai-mara-ktx2-<version>.zip
//   node tools/xiaomi-pack.mjs webp   WebP version -> release/1-webp/maasai-mara-webp-<version>.zip
//
// The platform serves the app over https from its own domain, so this is the plain Vite build (ES modules, the
// models as separate .glb files), not the double-click dist.zip of npm run release (tools/file-dist.mjs turns the
// models into base64 scripts: a third bigger and decoded in memory on the phone). index.html sits at the zip's
// root; only files the app loads go in (media/CREDITS.md stays in the project). The plates' colour maps are made
// 1024 for phones (tools/glb-shrink.mjs). Needs 7-Zip (7z.exe or SEVENZIP).
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { shrinkGlb } from './glb-shrink.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const VERSIONS = { webp: { n: 1, config: 'vite.config.ts' }, ktx2: { n: 2, config: 'vite.ktx2.config.ts' } }
// Platform rules: zip <= 20 MB, unzipped <= 50 MB and <= 300 files; content review is complete below 10 MB / 200.
const LIMIT = { zip: 20_971_520, raw: 52_428_800, files: 300 }
// In public/ for the project, not loaded by the app.
const DROP = ['media/CREDITS.md', 'sounds/CREDITS.md']

const key = process.argv[2] ?? 'ktx2'
const v = VERSIONS[key]
if (!v) throw new Error(`unknown version ${key} (${Object.keys(VERSIONS).join(', ')})`)
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const stage = path.join(ROOT, 'release', '.xiaomi', key)
const out = path.join(ROOT, 'release', `${v.n}-${key}`, `maasai-mara-${key}-${version}.zip`)
const SEVEN = [process.env.SEVENZIP, 'C:/Program Files/7-Zip/7z.exe', 'C:/Program Files (x86)/7-Zip/7z.exe'].find(p => p && fs.existsSync(p)) ?? '7z'

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' })
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status})`)
}
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])

run('npx', ['tsc', '--noEmit', '-p', '.'])
run('npx', ['vite', 'build', '--config', v.config, '--outDir', stage, '--emptyOutDir'])
for (const f of DROP) fs.rmSync(path.join(stage, f), { force: true })
// Phones and pads: the ten plates' colour maps at 1024 instead of 2048 (1.3 MB less to download, a quarter of the
// texture memory); the board is seen whole on a small screen, so the difference does not show.
{
  const dir = path.join(stage, 'models', 'plates')
  let before = 0, after = 0
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.glb'))) {
    const r = await shrinkGlb(path.join(dir, f), { match: /_color$/, max: 1024 })
    before += r.before; after += r.after
  }
  console.log(`plates: colour maps 2048 -> 1024, ${(before / 1048576).toFixed(2)} -> ${(after / 1048576).toFixed(2)} MB`)
}
for (const f of walk(stage)) if (/\.map$|\.DS_Store$/i.test(f)) fs.rmSync(f)

const files = walk(stage)
const raw = files.reduce((a, f) => a + fs.statSync(f).size, 0)
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.rmSync(out, { force: true })
// 7-Zip from inside the folder: index.html at the zip root, UTF-8 names, deflate level 9.
execFileSync(SEVEN, ['a', '-tzip', '-mx=9', '-mcu=on', '-bso0', '-bsp0', out, '.\\*'], { cwd: stage, stdio: 'inherit' })
const zip = fs.statSync(out).size
fs.rmSync(path.join(ROOT, 'release', '.xiaomi'), { recursive: true, force: true })

const mb = b => (b / 1048576).toFixed(2)
const ok = zip <= LIMIT.zip && raw <= LIMIT.raw && files.length <= LIMIT.files
console.log(`${out}\n  zip ${mb(zip)} MB (${zip} B), unzipped ${mb(raw)} MB, ${files.length} files: ${ok ? 'within the limits' : 'OVER THE LIMITS'}`)
if (!ok) process.exit(1)
