// The KTX2 version's models (video-memory saver; docs/1204-v2交付总结.md 5.10). Three versions of the app share the
// code: the WebP delivery (public/models, `npm run build` -> dist/), this KTX2 version (ktx2/models over it,
// vite.ktx2.config.ts -> dist-ktx2/) and the HD originals (hd/models, vite.hd.config.ts -> dist-hd/).
//
//   npm run ktx2:models                           (= node tools/ktx2.mjs: every .glb under public/models ->
//                                                  ktx2/models, 6 processes, about 1.5 minutes)
//   node tools/ktx2.mjs [options] [files...]
//
// Run it again after the web models change (the KTX2 copies are made from public/models, never edited by hand).
//
// WebP stays compressed only on the network: the GPU gets it as plain RGBA, 4 bytes a texel plus a third for the
// mipmaps. Basis Universal (KTX2, glTF KHR_texture_basisu) stays compressed in GPU memory too: the page transcodes
// it to the GPU's own block format (BC7 on desktop, ASTC / ETC2 on phones), 1 byte a texel or less.
//
// Only the images change. The GLB is rewritten at the byte level (JSON + BIN chunk): the meshopt-compressed
// geometry is copied as it is, so nothing but the texture bytes and their offsets moves.
//
// Options:
//   --color=Q        ETC1S quality 1-255 for colour and emissive maps (sRGB) up to 1024 px, default 128
//   --color2k=Q|webp the same for 2048 px maps (the plate tops), default webp (left as WebP). ETC1S needs at least
//                    about 300 KB at 2048 px however plain the map: the 10 plates would grow from 4.6 to 7.0 MB and
//                    the first screen (all 10 plates, target section 5: <= 8 MB) from 7.6 to about 9.8 MB.
//   --level=N        ETC1S compression effort 0-6, default 2 (5 gave the same size at 4x the time)
//   --normal=MODE    normal maps: etc1s (ETC1S normal-map mode, linear; default), uastc (UASTC + RDO + zstd), or
//                    webp (leave them as WebP)
//   --nq=Q           ETC1S quality for normal maps, default 128
//   --rdo=X          UASTC RDO quality for normal maps (higher = smaller, blurrier), default 4
// Measured on plate_04 (12-05, PSNR against the WebP): colour 2048 q96 617 KB 32.9 dB, q128 657 KB 33.3 dB,
// q255 825 KB 34.9 dB (WebP 449 KB); normal 1024 ETC1S q128 169 KB 33.4 dB (WebP 169 KB), UASTC rdo 4 780 KB.
//   --skip=RE        image names to leave as WebP, default ^wall_strata$ (the strata of the plate walls: 29 KB as
//                    WebP, 85 KB as ETC1S, the same image in 8 plates; the app shares one copy of it on the GPU)
//   --out=DIR        where the converted files go (same paths as under public/models), default ktx2/models.
//                    Files with nothing to convert (scatter.glb) are not written: the build takes them from public/.
//   --in-place       overwrite the input files instead
//   --jobs=N         processes to split the files over, default 6 (the encoder is single-threaded)
//   --dry            report only
// Images already in KTX2 are left alone.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import sharp from 'sharp'
import { encodeToKTX2 } from 'ktx2-encoder'

const ROOT = path.resolve(import.meta.dirname, '..')
const MODELS = path.join(ROOT, 'public', 'models')
const opt = { color: 128, color2k: 'webp', level: 2, normal: 'etc1s', nq: 128, rdo: 4, skip: '^wall_strata$', out: path.join(ROOT, 'ktx2', 'models'), inPlace: false, jobs: 6, dry: false }
const files = []
const passOn = []
for (const a of process.argv.slice(2)) {
  const m = /^--([\w-]+)(?:=(.*))?$/.exec(a)
  if (!m) { files.push(path.resolve(a)); continue }
  const [, k, v] = m
  if (k !== 'jobs') passOn.push(a)
  if (k === 'dry') opt.dry = true
  else if (k === 'in-place') opt.inPlace = true
  else if (k === 'normal' || k === 'out' || k === 'skip') opt[k] = v
  else if (k === 'color2k') opt[k] = v === 'webp' ? v : Number(v)
  else if (k in opt) opt[k] = Number(v)
  else throw new Error(`unknown option --${k}`)
}
if (!['uastc', 'etc1s', 'webp'].includes(opt.normal)) throw new Error(`--normal must be uastc, etc1s or webp`)
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.glb') ? [path.join(d, e.name)] : [])
if (!files.length) files.push(...walk(MODELS))

const decode = async buf => {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height }
}
const COLOR = q => ({ isUASTC: false, qualityLevel: q, compressionLevel: opt.level, isPerceptual: true, isSetKTX2SRGBTransferFunc: true, generateMipmap: true, imageDecoder: decode })
const NORMAL = {
  uastc: { isUASTC: true, uastcLDRQualityLevel: 2, enableRDO: true, rdoQualityLevel: opt.rdo, needSupercompression: true, isNormalMap: true, isPerceptual: false, isSetKTX2SRGBTransferFunc: false, generateMipmap: true, imageDecoder: decode },
  etc1s: { isUASTC: false, qualityLevel: opt.nq, compressionLevel: opt.level, isNormalMap: true, isPerceptual: false, isSetKTX2SRGBTransferFunc: false, generateMipmap: true, imageDecoder: decode },
}
// The Basis encoder prints a status line per mip level: keep the report readable.
const quiet = async f => { const log = console.log; console.log = () => {}; try { return await f() } finally { console.log = log } }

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

/** What each image is used for: 'normal' if any material uses it as a normal map, else 'color'. */
function imageUse(json) {
  const use = new Map()
  const mark = (texIndex, kind) => {
    const t = json.textures?.[texIndex]
    if (!t) return
    const src = t.extensions?.EXT_texture_webp?.source ?? t.extensions?.KHR_texture_basisu?.source ?? t.source
    if (src === undefined) return
    if (kind === 'normal' || !use.has(src)) use.set(src, kind)
  }
  for (const m of json.materials ?? []) {
    const p = m.pbrMetallicRoughness ?? {}
    if (p.baseColorTexture) mark(p.baseColorTexture.index, 'color')
    if (m.emissiveTexture) mark(m.emissiveTexture.index, 'color')
    if (m.normalTexture) mark(m.normalTexture.index, 'normal')
    // Linear data maps (none in this project so far): leave them as they are.
    if (p.metallicRoughnessTexture) mark(p.metallicRoughnessTexture.index, 'data')
    if (m.occlusionTexture) mark(m.occlusionTexture.index, 'data')
  }
  return use
}

async function convert(file) {
  const src = fs.readFileSync(file)
  const { json, bin } = readGlb(src)
  const use = imageUse(json)
  const views = json.bufferViews ?? []
  const replaced = new Map()          // bufferView index -> new bytes
  const report = []
  for (const [img, kind] of use) {
    const im = json.images[img]
    if (!im || im.mimeType === 'image/ktx2' || im.bufferView === undefined) continue
    if (kind === 'data' || (kind === 'normal' && opt.normal === 'webp')) continue
    if (opt.skip && new RegExp(opt.skip).test(im.name ?? '')) continue
    const bv = views[im.bufferView]
    const bytes = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength)
    const meta = await sharp(bytes).metadata()
    const t0 = Date.now()
    const big = Math.max(meta.width, meta.height) >= 2048
    if (kind === 'color' && big && opt.color2k === 'webp') continue
    const settings = kind === 'normal' ? NORMAL[opt.normal] : COLOR(big ? opt.color2k : opt.color)
    const out = opt.dry ? bytes : Buffer.from(await quiet(() => encodeToKTX2(new Uint8Array(bytes), settings)))
    replaced.set(im.bufferView, out)
    im.mimeType = 'image/ktx2'
    report.push({ image: im.name ?? img, kind, px: `${meta.width}x${meta.height}`, webpKB: Math.round(bytes.length / 1024), ktx2KB: Math.round(out.length / 1024), s: +((Date.now() - t0) / 1000).toFixed(1) })
  }
  if (!replaced.size) return { file, report, before: src.length, after: src.length }

  // Textures whose image is now KTX2 point at it through KHR_texture_basisu (required: no fallback image).
  for (const t of json.textures ?? []) {
    const s = t.extensions?.EXT_texture_webp?.source ?? t.source
    if (s === undefined || json.images[s]?.mimeType !== 'image/ktx2') continue
    t.extensions = { ...(t.extensions ?? {}), KHR_texture_basisu: { source: s } }
    delete t.extensions.EXT_texture_webp
    delete t.source
  }
  const stillWebp = (json.textures ?? []).some(t => t.extensions?.EXT_texture_webp)
  for (const key of ['extensionsUsed', 'extensionsRequired']) {
    const list = new Set(json[key] ?? [])
    list.add('KHR_texture_basisu')
    if (!stillWebp) list.delete('EXT_texture_webp')
    json[key] = [...list].sort()
  }

  // Rebuild buffer 0 (the BIN chunk): every region that lives in it, in the original order, 4-byte aligned.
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
  const out = writeGlb(json, newBin)
  if (!opt.dry) {
    const dst = opt.inPlace ? file : path.join(path.resolve(opt.out), path.relative(MODELS, file))
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.writeFileSync(dst, out)
  }
  return { file, report, before: src.length, after: out.length }
}

let before = 0, after = 0
const jobs = Math.max(1, Math.min(opt.jobs, files.length))
if (jobs > 1) {
  // Largest files first, dealt round-robin, so the processes finish at about the same time.
  const sorted = [...files].sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)
  const groups = Array.from({ length: jobs }, (_, k) => sorted.filter((_, i) => i % jobs === k))
  await Promise.all(groups.map(g => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [import.meta.filename, ...passOn, '--jobs=1', ...g], { stdio: ['ignore', 'pipe', 'inherit'] })
    let text = ''
    child.stdout.on('data', d => { text += d })
    child.on('close', code => {
      for (const line of text.split(/\r?\n/)) {
        const s = /^#sum (\d+) (\d+)$/.exec(line)
        if (s) { before += +s[1]; after += +s[2] } else if (line && !line.startsWith('total:')) console.log(line)
      }
      code ? reject(new Error(`ktx2 child exited with ${code}`)) : resolve()
    })
  })))
} else {
  for (const f of files) {
    const r = await convert(f)
    before += r.before; after += r.after
    const rel = path.relative(MODELS, f).replace(/\\/g, '/')
    console.log(`${rel}: ${(r.before / 1024).toFixed(0)} -> ${(r.after / 1024).toFixed(0)} KB`)
    for (const x of r.report) console.log(`  ${x.kind.padEnd(6)} ${x.px.padEnd(9)} ${String(x.webpKB).padStart(5)} -> ${String(x.ktx2KB).padStart(5)} KB  ${x.s}s  ${x.image}`)
  }
  // For the parent process (it starts its children with --jobs=1).
  if (process.argv.includes('--jobs=1')) console.log(`#sum ${before} ${after}`)
}
console.log(`total: ${(before / 1048576).toFixed(2)} -> ${(after / 1048576).toFixed(2)} MB (${files.length} files)`)
