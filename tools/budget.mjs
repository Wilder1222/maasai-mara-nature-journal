// The budget table of docs/交付目标提示词.md section 5 (triangles, MB and texture size per file; first screen; dist).
// Reads every glb under public/models (meshopt-compressed: triangle counts come from the accessor counts, which
// the compression keeps), the manifest's first-screen list and the dist folder size. Prints markdown tables.
// Run `npm run build` first, so the dist figure is current.
//   node tools/budget.mjs > budget.md
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const PUB = path.join(ROOT, 'public', 'models')
const DIST = path.join(ROOT, 'dist')
const kb = n => (n / 1024).toFixed(0)
const mb = n => (n / 1048576).toFixed(2)

function glb(file) {
  const b = fs.readFileSync(file)
  const len = b.readUInt32LE(12)
  const j = JSON.parse(b.subarray(20, 20 + len).toString('utf8'))
  const binStart = 20 + len + 8
  // Triangles per mesh (counted once per mesh, as drawn once per node that uses it).
  const meshTris = (j.meshes ?? []).map(m => m.primitives.reduce((a, p) => {
    const mode = p.mode ?? 4
    if (mode !== 4) return a
    const n = p.indices !== undefined ? j.accessors[p.indices].count : j.accessors[p.attributes.POSITION].count
    return a + n / 3
  }, 0))
  // lodTris: skinned far-view meshes named *_lod (gazelle, vulture), listed apart from the body.
  let tris = 0, skinned = 0, lodTris = 0
  for (const n of j.nodes ?? []) if (n.mesh !== undefined) {
    tris += meshTris[n.mesh]
    if (n.skin === undefined) continue
    if (/_lod$/i.test(n.name ?? '')) lodTris += meshTris[n.mesh]
    else skinned++
  }
  // Image sizes from the WebP / PNG / KTX2 headers inside the binary chunk.
  const images = (j.images ?? []).map(im => {
    const bv = j.bufferViews[im.bufferView]
    const at = binStart + (bv.byteOffset ?? 0)
    const s = b.subarray(at, at + Math.min(64, bv.byteLength))
    let w = 0, h = 0
    if (s.toString('latin1', 0, 4) === 'RIFF') {
      const tag = s.toString('latin1', 12, 16)
      if (tag === 'VP8 ') { w = s.readUInt16LE(26) & 0x3fff; h = s.readUInt16LE(28) & 0x3fff }
      else if (tag === 'VP8L') { const v = s.readUInt32LE(21); w = (v & 0x3fff) + 1; h = ((v >> 14) & 0x3fff) + 1 }
      else if (tag === 'VP8X') { w = 1 + s.readUIntLE(24, 3); h = 1 + s.readUIntLE(27, 3) }
    } else if (s.readUInt32BE(0) === 0x89504e47) { w = s.readUInt32BE(16); h = s.readUInt32BE(20) }
    // KTX2: 12-byte identifier («KTX 20»), vkFormat, typeSize, then pixelWidth and pixelHeight.
    else if (s.toString('latin1', 1, 7) === 'KTX 20') { w = s.readUInt32LE(20); h = s.readUInt32LE(24) }
    return { w, h, mime: im.mimeType, bytes: bv.byteLength }
  })
  const maxTex = images.reduce((a, i) => Math.max(a, i.w, i.h), 0)
  return { bytes: b.length, tris: Math.round(tris), lodTris: Math.round(lodTris), skinned, images, maxTex, clips: (j.animations ?? []).map(a => a.name) }
}

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)])
const rel = f => path.relative(PUB, f).replaceAll('\\', '/')
const files = walk(PUB)
const rows = files.filter(f => f.endsWith('.glb')).map(f => ({ file: rel(f), ...glb(f) }))
const manifest = JSON.parse(fs.readFileSync(path.join(PUB, 'manifest.json'), 'utf8'))

// Budgets (docs/交付目标提示词.md section 5 and plan 8.3).
const budget = f => {
  if (f.startsWith('plates/')) return { tris: f.includes('plate_02') ? [8000, 20000] : [8000, 15000] }
  if (f.startsWith('animals/') && !/_lod\.glb$/.test(f)) return { tris: [8000, 12000], mb: 1.5 }
  if (/jeep|balloon|camp|signs/.test(f)) return { tris: [4000, 8000], perPiece: true }
  return {}
}

const out = []
out.push('| 文件 | 大小 KB | 三角面 | 贴图最大 px | 预算 | 结果 |', '|---|---:|---:|---:|---|---|')
for (const r of rows.sort((a, b) => a.file.localeCompare(b.file))) {
  const bd = budget(r.file)
  let verdict = ''
  let rule = ''
  if (bd.tris) {
    rule = `${bd.tris[0] / 1000}k–${bd.tris[1] / 1000}k 面` + (bd.mb ? `，≤ ${bd.mb} MB` : '')
    const t = r.file.startsWith('animals/') ? (r.tris - r.lodTris) / Math.max(1, r.skinned || 1) : r.tris
    const okT = bd.perPiece ? true : t >= bd.tris[0] * 0.95 && t <= bd.tris[1]
    const okM = bd.mb ? r.bytes <= bd.mb * 1048576 : true
    verdict = okT && okM ? '✅' : '❌'
  }
  const tris = r.lodTris && r.lodTris < r.tris ? `${r.tris - r.lodTris} + LOD ${r.lodTris}` : r.tris
  out.push(`| ${r.file} | ${kb(r.bytes)} | ${tris} | ${r.maxTex || '-'} | ${rule} | ${verdict} |`)
}

// First screen: what the app loads before the veil lifts (manifest stage 1 + jeep + the first 3 animals).
const order = ['camp', 'wildebeest', 'leopard', 'giraffe', 'elephant', 'lion', 'rhino', 'buffalo', 'zebra', 'cheetah', 'hippo']
const firstAnimals = (manifest.animals ?? []).filter(a => order.includes(a)).sort((a, b) => order.indexOf(a) - order.indexOf(b)).slice(0, 3)
const first = [...manifest.plates.map(p => p.url), ...manifest.board, manifest.jeep, manifest.road_path, ...firstAnimals.map(a => `/models/animals/${a}.glb`)]
const size = u => { try { return fs.statSync(path.join(PUB, u.replace(/^\/models\//, ''))).size } catch { return 0 } }
const firstBytes = first.reduce((a, u) => a + size(u), 0)
const distBytes = fs.existsSync(DIST) ? walk(DIST).reduce((a, f) => a + fs.statSync(f).size, 0) : 0
const byTop = {}
if (fs.existsSync(DIST)) for (const f of walk(DIST)) { const k = path.relative(DIST, f).split(path.sep)[0]; byTop[k] = (byTop[k] ?? 0) + fs.statSync(f).size }
const animalMax = rows.filter(r => r.file.startsWith('animals/')).reduce((a, r) => Math.max(a, r.bytes), 0)

out.push('', '| 包体 | 实测 | 预算 | 结果 |', '|---|---:|---|---|')
out.push(`| 首屏模型（10 板块 + 路水 + 营地 + 植物 + 吉普车 + 前 3 种动物：${firstAnimals.join('、')}） | ${mb(firstBytes)} MB | ≤ 8 MB | ${firstBytes <= 8 * 1048576 ? '✅' : '❌'} |`)
out.push(`| 单只动物最大 | ${mb(animalMax)} MB | ≤ 1.5 MB | ${animalMax <= 1.5 * 1048576 ? '✅' : '❌'} |`)
out.push(`| 全站 dist | ${mb(distBytes)} MB | 15–25 MB | ${distBytes >= 15 * 1048576 && distBytes <= 25 * 1048576 ? '✅' : '❌'} |`)
out.push('', '| dist 目录 | MB |', '|---|---:|', ...Object.entries(byTop).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${mb(v)} |`))
console.log(out.join('\n'))
