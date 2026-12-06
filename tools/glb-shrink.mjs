// Shrinks WebP images inside .glb files (the phone package's plate colour maps, tools/xiaomi-pack.mjs).
//
//   node tools/glb-shrink.mjs <dir or .glb ...> [--match=_color$] [--max=1024] [--quality=82]
//
// Only images whose name matches and that are larger than --max (either side) are re-encoded, keeping their aspect.
// The binary chunk is rebuilt so the file really gets smaller: every byte range the JSON points at (bufferViews,
// and the EXT_meshopt_compression data of meshopt-packed views) is copied in order with the new image bytes,
// 4-byte aligned, and the offsets are rewritten. Geometry and everything else stay byte for byte.
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const align = n => (n + 3) & ~3

export async function shrinkGlb(file, { match = /_color$/, max = 1024, quality = 82 } = {}) {
  const glb = fs.readFileSync(file)
  if (glb.readUInt32LE(0) !== 0x46546c67) throw new Error(`${file}: not a glb`)
  const jsonLen = glb.readUInt32LE(12)
  const json = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8'))
  const binStart = 20 + jsonLen + 8, binLen = glb.readUInt32LE(20 + jsonLen)
  const bin = glb.subarray(binStart, binStart + binLen)
  const views = json.bufferViews ?? []
  // New bytes per bufferView index (the images to shrink).
  const swap = new Map()
  const report = []
  for (const img of json.images ?? []) {
    if (img.bufferView === undefined || img.mimeType !== 'image/webp' || !match.test(img.name ?? '')) continue
    const v = views[img.bufferView]
    if (v.buffer !== 0) continue
    const src = bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength)
    const meta = await sharp(src).metadata()
    if (Math.max(meta.width, meta.height) <= max) continue
    const out = await sharp(src).resize(max, max, { fit: 'inside' }).webp({ quality, effort: 6 }).toBuffer()
    swap.set(img.bufferView, out)
    report.push({ image: img.name, from: `${meta.width}x${meta.height} ${src.length} B`, to: `${Math.min(max, meta.width)} px ${out.length} B` })
  }
  if (!swap.size) return { file, before: glb.length, after: glb.length, report }
  // Every range of buffer 0 the file uses: [owner, offset, length, bytes].
  const ranges = []
  views.forEach((v, i) => {
    if (v.buffer === 0) ranges.push({ set: o => { v.byteOffset = o }, off: v.byteOffset ?? 0, bytes: swap.get(i) ?? bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength), view: v })
    const m = v.extensions?.EXT_meshopt_compression
    if (m && m.buffer === 0) ranges.push({ set: o => { m.byteOffset = o }, off: m.byteOffset ?? 0, bytes: bin.subarray(m.byteOffset ?? 0, (m.byteOffset ?? 0) + m.byteLength) })
  })
  ranges.sort((a, b) => a.off - b.off)
  const parts = []
  let at = 0
  for (const r of ranges) {
    const pad = align(at) - at
    if (pad) { parts.push(Buffer.alloc(pad)); at += pad }
    r.set(at)
    if (r.view) r.view.byteLength = r.bytes.length
    parts.push(r.bytes); at += r.bytes.length
  }
  const pad = align(at) - at
  if (pad) { parts.push(Buffer.alloc(pad)); at += pad }
  json.buffers[0].byteLength = at
  let jsonBuf = Buffer.from(JSON.stringify(json), 'utf8')
  jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(align(jsonBuf.length) - jsonBuf.length, 0x20)])
  const total = 12 + 8 + jsonBuf.length + 8 + at
  const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(total, 8)
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jsonBuf.length, 0); jh.writeUInt32LE(0x4e4f534a, 4)
  const bh = Buffer.alloc(8); bh.writeUInt32LE(at, 0); bh.writeUInt32LE(0x004e4942, 4)
  fs.writeFileSync(file, Buffer.concat([head, jh, jsonBuf, bh, ...parts]))
  return { file, before: glb.length, after: total, report }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const args = process.argv.slice(2)
  const opt = k => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3)
  const files = args.filter(a => !a.startsWith('--')).flatMap(p => fs.statSync(p).isDirectory()
    ? fs.readdirSync(p).filter(f => f.endsWith('.glb')).map(f => path.join(p, f)) : [p])
  let before = 0, after = 0
  for (const f of files) {
    const r = await shrinkGlb(f, { match: new RegExp(opt('match') ?? '_color$'), max: Number(opt('max') ?? 1024), quality: Number(opt('quality') ?? 82) })
    before += r.before; after += r.after
    for (const x of r.report) console.log(`${path.basename(f)}: ${x.image} ${x.from} -> ${x.to}`)
  }
  console.log(`${files.length} files: ${(before / 1048576).toFixed(2)} -> ${(after / 1048576).toFixed(2)} MB`)
}
