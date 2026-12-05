// Release packages for the three versions of the app: for each, the project code (src.zip) and, for the WebP and
// KTX2 versions, the static delivery build (dist.zip; the HD version is code only, run with npm run dev), in
// release/<n>-<version>/ (git-ignored), plus release/README.md.
//
//   npm run release                    all three (webp ktx2 hd)
//   node tools/release.mjs webp ktx2   only these
//
// The code package is `git archive HEAD` with that version's models in public/models (ktx2/models or hd/models
// copied over the WebP files), so `npm install && npm run build` inside it builds that version directly.
// The delivery build goes to release/.build/<version> (vite --outDir), so dist/, dist-ktx2/ and dist-hd/ are not
// touched; tools/file-dist.mjs then makes it open by double-clicking index.html. Needs: a clean HEAD (the code package is HEAD, not the working tree), ktx2/models (made here if missing),
// hd/models for the HD version (models/scripts/v2_hd.py + tools/hd-pack.mjs; skipped with a note when missing),
// and 7-Zip (7z.exe, or SEVENZIP=<path>) to write the zips.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { convert } from './file-dist.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const OUT = path.join(ROOT, 'release')
const STAGE = path.join(OUT, '.build')
// The static-package rules of the delivery target (zip, unzipped size, file count).
const RULES = { zipMB: 20, rawMB: 50, files: 300 }

const VERSIONS = {
  webp: {
    n: 1, name: 'WebP 交付版', models: null, config: 'vite.config.ts',
    note: '交付用。贴图是 WebP：下载小，显存里按原图大小展开。',
  },
  ktx2: {
    n: 2, name: 'KTX2 显存优化版', models: 'ktx2/models', config: 'vite.ktx2.config.ts', make: ['node', 'tools/ktx2.mjs'],
    note: '和 WebP 版同样的模型，贴图换成 KTX2（Basis ETC1S），在显卡里保持压缩，显存少约 40 %。适合手机和显存小的设备。',
  },
  hd: {
    n: 3, name: '原始高清建模版', models: 'hd/models', config: 'vite.hd.config.ts', dist: false,
    note: 'Hyper3D 原始高模（每个约 50 万面、6144 px 贴图，KTX2 UASTC）。只适合电脑；只出项目代码，在本机用 `npm run dev` 运行，不出静态网页包。',
  },
}

const want = process.argv.slice(2).filter(a => !a.startsWith('--'))
const list = (want.length ? want : Object.keys(VERSIONS)).map(k => {
  if (!VERSIONS[k]) throw new Error(`unknown version ${k} (webp, ktx2, hd)`)
  return [k, VERSIONS[k]]
})

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32', ...opts })
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status})`)
}
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
const sizeOf = d => walk(d).reduce((a, f) => a + fs.statSync(f).size, 0)
const mb = b => b / 1048576
// 7-Zip writes UTF-8 entry names (the docs have Chinese names; Windows tar.exe garbles or rejects them).
const SEVEN = [process.env.SEVENZIP, 'C:/Program Files/7-Zip/7z.exe', 'C:/Program Files (x86)/7-Zip/7z.exe'].find(p => p && fs.existsSync(p)) ?? '7z'
/** Adds everything under `dir` to `file` (zip, deflate level 5); entries already in the zip are replaced. */
const zipAdd = (dir, file) => execFileSync(SEVEN, ['a', '-tzip', '-mx=5', '-mcu=on', '-bso0', '-bsp0', file, '.\\*'], { cwd: dir, stdio: 'inherit' })
const zip = (dir, file) => { fs.rmSync(file, { force: true }); zipAdd(dir, file) }

const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: ROOT }).toString().trim()
if (dirty) console.warn('note: tracked files have uncommitted changes; the code packages are HEAD without them:\n' + dirty)
const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }).toString().trim()
fs.mkdirSync(STAGE, { recursive: true })
run('npx', ['tsc', '--noEmit', '-p', '.'])

for (const [key, v] of list) {
  const dir = path.join(OUT, `${v.n}-${key}`)
  if (v.models && !fs.existsSync(path.join(ROOT, v.models))) {
    if (!v.make) { console.warn(`skip ${key}: ${v.models} is missing`); continue }
    run(v.make[0], v.make.slice(1))
  }
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })

  // Code: HEAD as git archives it (UTF-8 names), then this version's models over public/models and a note on what
  // this package is, added from a small stage folder (7-Zip replaces the WebP entries of the same path).
  const srcZip = path.join(dir, 'src.zip')
  execFileSync('git', ['archive', '--format=zip', '-o', srcZip, 'HEAD'], { cwd: ROOT })
  const src = path.join(STAGE, `${key}-src`)
  fs.rmSync(src, { recursive: true, force: true })
  fs.mkdirSync(src, { recursive: true })
  if (v.models) fs.cpSync(path.join(ROOT, v.models), path.join(src, 'public', 'models'), { recursive: true, force: true })
  fs.writeFileSync(path.join(src, 'VERSION.md'), [
    `# ${v.name}（提交 ${head}）`, '', v.note, '',
    v.models ? `\`public/models\` 里已经是这个版本的模型（从 \`${v.models}\` 拷来）。` : '`public/models` 是 WebP 模型。',
    '', '```', 'npm install', ...(v.dist === false ? [] : ['npm run build      # -> dist/，就是这个版本']), 'npm run dev        # 本地运行，http://127.0.0.1:5173', '```', '',
    '三个版本的说明见 `docs/1204-v2交付总结.md` 5.10 节。', '',
  ].join('\n'))
  zipAdd(src, srcZip)

  // The HD version is code only (run with npm run dev): no static package.
  if (v.dist === false) {
    const info = { key, ...v, head, src: fs.statSync(srcZip).size, zip: null, ok: null }
    fs.writeFileSync(path.join(dir, 'info.json'), JSON.stringify(info, null, 1))
    fs.rmSync(src, { recursive: true, force: true })
    console.log(`${key}: src.zip ${mb(info.src).toFixed(1)} MB (no dist)`)
    continue
  }
  // Delivery build of this version, into the stage folder (vite --outDir).
  const build = path.join(STAGE, key)
  run('npx', ['vite', 'build', '--config', v.config, '--outDir', build, '--emptyOutDir'])
  const models = mb(sizeOf(path.join(build, 'models')))
  // Double-click index.html opens it (file://, no server): classic scripts, models as script files.
  await convert(build)
  const files = walk(build).length, raw = sizeOf(build)
  const distZip = path.join(dir, 'dist.zip')
  zip(build, distZip)
  const z = fs.statSync(distZip).size
  const ok = mb(z) <= RULES.zipMB && mb(raw) <= RULES.rawMB && files <= RULES.files
  const info = { key, ...v, head, files, raw, zip: z, src: fs.statSync(srcZip).size, ok, models }
  fs.writeFileSync(path.join(dir, 'info.json'), JSON.stringify(info, null, 1))
  fs.rmSync(src, { recursive: true, force: true })
  fs.rmSync(build, { recursive: true, force: true })
  console.log(`${key}: dist ${mb(raw).toFixed(2)} MB, ${files} files, dist.zip ${mb(z).toFixed(2)} MB, src.zip ${mb(info.src).toFixed(1)} MB`)
}
fs.rmSync(STAGE, { recursive: true, force: true })

// The README lists every version packaged so far (each folder keeps its info.json), not only this run's.
const rows = Object.keys(VERSIONS).map(k => path.join(OUT, `${VERSIONS[k].n}-${k}`, 'info.json')).filter(f => fs.existsSync(f)).map(f => JSON.parse(fs.readFileSync(f, 'utf8')))
const heads = [...new Set(rows.map(r => r.head))]

const table = [
  '| 版本 | 目录 | 项目代码 src.zip | 交付包 dist.zip | 解压后 | 文件数 | 其中模型 | 符合提交规则（zip ≤ 20 MB、解压 ≤ 50 MB、≤ 300 个文件） |',
  '|---|---|---:|---:|---:|---:|---:|---|',
  ...rows.map(r => r.zip === null
    ? `| ${r.name} | \`${r.n}-${r.key}/\` | ${mb(r.src).toFixed(1)} MB | 不出（只在本机 \`npm run dev\` 运行） | — | — | — | — |`
    : `| ${r.name} | \`${r.n}-${r.key}/\` | ${mb(r.src).toFixed(1)} MB | ${mb(r.zip).toFixed(2)} MB | ${mb(r.raw).toFixed(2)} MB | ${r.files} | ${r.models.toFixed(2)} MB | ${r.ok ? '✅' : '❌（不用于提交）'} |`),
]
fs.writeFileSync(path.join(OUT, 'README.md'), [
  `# 马赛马拉自然志 v2.0 · 三个版本（提交 ${heads.join(' / ')}）`, '',
  '每个版本一个文件夹：`src.zip` 是项目代码（解压后 `npm install`，再 `npm run build` 或 `npm run dev`），`dist.zip` 是打好的静态网页（原始高清建模版不出）。', '',
  ...table, '',
  ...rows.map(r => `- **${r.name}**：${r.note}`), '',
  '打开 `dist.zip`：解压后双击 `index.html` 就行，不用服务器（Chrome / Edge；`tools/file-dist.mjs` 把包改成了从 `file://` 也能打开）。放到网站上也照常能用。', '',
  '重新生成：项目根目录 `npm run release`（`tools/release.mjs`）。', '',
].join('\n'))
console.log(table.join('\n'))
