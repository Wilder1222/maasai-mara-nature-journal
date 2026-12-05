// HD build packer: raw HD glbs from models/scripts/v2_hd.py (models/work/hd/out) -> hd/models (same paths).
//
//   node tools/hd-pack.mjs [files...]        (default: every .glb under models/work/hd/out)
//
// Geometry: meshopt (glTF-Transform CLI 4.5.1, like the web build), triangle counts unchanged.
// Textures: KTX2 UASTC (level 2, Zstandard 12, full mip chain) at their original size, 6144 included. UASTC
// is near-lossless and stays compressed on the GPU (BC7 / ASTC after transcoding, 1 byte a texel): a 6144
// colour map takes about 50 MB of video memory instead of 200 MB as PNG / WebP. The in-browser ktx2-encoder
// stops at about 12 Mpix, so this uses the native basisu 1.16 encoder (npm package @gpu-tex-enc/basis,
// downloaded once into tools/.hd-cache). Colour and emission maps are sRGB, normal maps linear (-normal_map).
// A 6144 map takes about 30 s.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..')
const RAW = path.join(ROOT, 'models', 'work', 'hd', 'out')
const OUT = path.join(ROOT, 'hd', 'models')
const TMP = path.join(ROOT, 'models', 'work', 'hd', 'tmp')
const CACHE = path.join(ROOT, 'tools', '.hd-cache')
const BASIS_PKG = '@gpu-tex-enc/basis@1.16.4'

function basisu() {
  if (process.env.BASISU) return process.env.BASISU
  const exe = path.join(CACHE, 'package', 'bin', 'win32-x64', 'basisu.exe')
  if (!fs.existsSync(exe)) {
    fs.mkdirSync(CACHE, { recursive: true })
    const tgz = execFileSync('npm', ['pack', BASIS_PKG, '--silent'], { cwd: CACHE, shell: true }).toString().trim().split(/\r?\n/).pop()
    execFileSync('tar', ['-xzf', tgz], { cwd: CACHE })
  }
  return exe
}

function readGlb(buf) {
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB')
  const jsonLen = buf.readUInt32LE(12)
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'))
  const binAt = 20 + jsonLen
  const bin = binAt < buf.length ? buf.subarray(binAt + 8, binAt + 8 + buf.readUInt32LE(binAt)) : Buffer.alloc(0)
  return { json, bin }
}

function writeGlb(json, bin) {
  const pad = (b, fill) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), fill)]) : b)
  const j = pad(Buffer.from(JSON.stringify(json), 'utf8'), 0x20)
  const b = pad(bin, 0)
  const head = Buffer.alloc(12)
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8)
  const ch = (len, type) => { const c = Buffer.alloc(8); c.writeUInt32LE(len, 0); c.writeUInt32LE(type, 4); return c }
  return Buffer.concat([head, ch(j.length, 0x4e4f534a), j, ch(b.length, 0x004e4942), b])
}

/** image index -> 'normal' | 'color' | 'data' (by the material slots that use it). */
function imageUse(json) {
  const use = new Map()
  const mark = (ti, kind) => {
    const t = json.textures?.[ti]
    const src = t?.extensions?.KHR_texture_basisu?.source ?? t?.source
    if (src === undefined) return
    if (kind === 'normal' || !use.has(src)) use.set(src, kind)
  }
  for (const m of json.materials ?? []) {
    const p = m.pbrMetallicRoughness ?? {}
    if (p.baseColorTexture) mark(p.baseColorTexture.index, 'color')
    if (m.emissiveTexture) mark(m.emissiveTexture.index, 'color')
    if (m.normalTexture) mark(m.normalTexture.index, 'normal')
    if (p.metallicRoughnessTexture) mark(p.metallicRoughnessTexture.index, 'data')
    if (m.occlusionTexture) mark(m.occlusionTexture.index, 'data')
  }
  return use
}

function pngSize(b) { return b.readUInt32BE(0) === 0x89504e47 ? `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}` : '?' }

function encode(bytes, kind, tag) {
  fs.mkdirSync(TMP, { recursive: true })
  const ext = bytes.readUInt32BE(0) === 0x89504e47 ? '.png' : '.jpg'
  const src = path.join(TMP, `${tag}${ext}`), dst = path.join(TMP, `${tag}.ktx2`)
  fs.writeFileSync(src, bytes)
  const args = ['-ktx2', '-uastc', '-uastc_level', '2', '-mipmap', '-ktx2_zstandard_level', '12']
  if (kind === 'normal') args.push('-normal_map', '-mip_renorm')
  execFileSync(basisu(), [...args, '-file', src, '-output_file', dst], { stdio: 'ignore' })
  const out = fs.readFileSync(dst)
  fs.rmSync(src); fs.rmSync(dst)
  return out
}

function toKtx2(file) {
  const src = fs.readFileSync(file)
  const { json, bin } = readGlb(src)
  const use = imageUse(json)
  const views = json.bufferViews ?? []
  const replaced = new Map()
  const report = []
  for (const [img, kind] of use) {
    const im = json.images[img]
    if (!im || im.mimeType === 'image/ktx2' || im.bufferView === undefined || kind === 'data') continue
    const bv = views[im.bufferView]
    const bytes = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength)
    const t0 = Date.now()
    const out = encode(Buffer.from(bytes), kind, `${path.basename(file, '.glb')}_${img}`)
    replaced.set(im.bufferView, out)
    im.mimeType = 'image/ktx2'
    report.push(`  ${kind.padEnd(6)} ${pngSize(bytes).padEnd(9)} ${(bytes.length / 1048576).toFixed(1).padStart(5)} -> ${(out.length / 1048576).toFixed(1).padStart(5)} MB  ${((Date.now() - t0) / 1000).toFixed(0)} s  ${im.name ?? img}`)
  }
  if (!replaced.size) return { out: src, report }
  for (const t of json.textures ?? []) {
    const s = t.source
    if (s === undefined || json.images[s]?.mimeType !== 'image/ktx2') continue
    t.extensions = { ...(t.extensions ?? {}), KHR_texture_basisu: { source: s } }
    delete t.source
  }
  for (const key of ['extensionsUsed', 'extensionsRequired']) json[key] = [...new Set([...(json[key] ?? []), 'KHR_texture_basisu'])].sort()
  // Rebuild the BIN chunk: every region of buffer 0 in its original order, 4-byte aligned.
  const regions = []
  views.forEach((v, i) => {
    if (v.buffer === 0) regions.push({ at: v.byteOffset ?? 0, len: v.byteLength, set: (o, l) => { v.byteOffset = o; v.byteLength = l }, data: replaced.get(i) })
    const mo = v.extensions?.EXT_meshopt_compression
    if (mo && mo.buffer === 0) regions.push({ at: mo.byteOffset ?? 0, len: mo.byteLength, set: (o, l) => { mo.byteOffset = o; mo.byteLength = l } })
  })
  regions.sort((a, b) => a.at - b.at)
  const parts = []
  let off = 0
  for (const r of regions) {
    const pad = (4 - (off % 4)) % 4
    if (pad) { parts.push(Buffer.alloc(pad)); off += pad }
    const data = r.data ?? bin.subarray(r.at, r.at + r.len)
    r.set(off, data.length)
    parts.push(data)
    off += data.length
  }
  const newBin = Buffer.concat(parts)
  json.buffers[0].byteLength = newBin.length
  return { out: writeGlb(json, newBin), report }
}

const walk = d => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.glb') ? [path.join(d, e.name)] : []) : []
const files = process.argv.slice(2).map(f => path.resolve(f))
if (!files.length) files.push(...walk(RAW))
let before = 0, after = 0
for (const f of files) {
  const rel = path.relative(RAW, f)
  const dst = path.join(OUT, rel)
  const mid = path.join(TMP, path.basename(f, '.glb') + '.meshopt.glb')
  fs.mkdirSync(TMP, { recursive: true })
  const t0 = Date.now()
  execFileSync('npx', ['-y', '@gltf-transform/cli@4.5.1', 'meshopt', `"${f}"`, `"${mid}"`], { cwd: ROOT, shell: true, stdio: 'ignore' })
  const { out, report } = toKtx2(mid)
  fs.rmSync(mid)
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.writeFileSync(dst, out)
  const a = fs.statSync(f).size
  before += a; after += out.length
  console.log(`${rel.replace(/\\/g, '/')}: ${(a / 1048576).toFixed(1)} -> ${(out.length / 1048576).toFixed(1)} MB (${((Date.now() - t0) / 1000).toFixed(0)} s)`)
  for (const line of report) console.log(line)
}
console.log(`total: ${(before / 1048576).toFixed(1)} -> ${(after / 1048576).toFixed(1)} MB (${files.length} files)`)
