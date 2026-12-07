// Feishu (Lark) promo card for 马赛马拉自然志: card images, the Card 2.0 JSON, a local look-alike preview,
// and the upload / send steps through lark-cli.
//
//   node video/feishu-card/build.mjs                 images/*.jpg, card.json, preview.png (desktop), preview-mobile.png
//   node video/feishu-card/build.mjs upload          upload images/* with lark-cli, keys -> keys.json, then card.json
//   node video/feishu-card/build.mjs send --user-id ou_xxx      (or --chat-id oc_xxx) send card.json
//
// Card links: set DEMO_URL / VIDEO_URL (env) before building; without them the buttons point at placeholders.
// Card images need lark-cli bound to the tenant (`lark-cli config bind`) for upload and send.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const IMG = path.join(HERE, 'images')
const require = createRequire(path.join(ROOT, 'package.json'))
const sharp = require('sharp')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const TMP = path.join(process.env.KIROCREW_SCRATCH ?? HERE, 'feishu-card-tmp')
const DEMO_URL = process.env.DEMO_URL ?? 'https://example.com/REPLACE-demo-url'
const VIDEO_URL = process.env.VIDEO_URL ?? 'https://example.com/REPLACE-video-url'
fs.mkdirSync(IMG, { recursive: true })
fs.mkdirSync(TMP, { recursive: true })
const P = (...a) => path.join(ROOT, ...a)

// ---------- copy (one place for every line of text on the card)
const COPY = {
  title: '马赛马拉自然志',
  subtitle: 'Hyper3D + Blender 建模的 3D 实时互动科普沙盘',
  tag: '新品上线',
  summary: '马赛马拉自然志上线｜一张桌子，装下整片马赛马拉',
  lead: '**把东非大草原，搬进你的浏览器。**\n10 块拼图栖息地、10 种动物、300 只角马。点一下，它们会回应你。',
  metrics: [
    { value: '139×', label: '模型压缩\n2,084 MB → 15.03 MB' },
    { value: '1 万面', label: '每只动物\n原始 50 万面' },
    { value: '98 fps', label: '核显实测\n浏览器实时渲染' },
  ],
  section: '**六大亮点**',
  tiles: [
    { key: 'model', title: '3D 建模', text: 'Hyper3D 生成高模，Blender 减面、绑骨骼' },
    { key: 'clay', title: '场地白模', text: '10 块拼图地块，在 Blender 里一块块搭出来' },
    { key: 'interact', title: '实时互动', text: '300 只角马过河；野火烧过，雨后草会长回来' },
    { key: 'time', title: '时间天气', text: '24 小时日夜，阵雨、沙尘、萤火随时切换' },
    { key: 'know', title: '知识科普', text: '物种科普卡、生态测验、探险护照集印章' },
    { key: 'photo', title: '拍照模式', text: '移轴镜头，抓住犀牛冲撞，拍出三星照片' },
  ],
  primary: '立即体验',
  secondary: '看 30 秒宣传片',
}

// ---------- images
async function images() {
  // Hero: hero.html at 2x -> 1500x750.
  const png = path.join(TMP, 'hero.png')
  try { fs.unlinkSync(png) } catch { /* first run */ }
  spawnSync(CHROME, ['--headless=new', '--hide-scrollbars', '--force-device-scale-factor=2', '--window-size=750,375',
    '--virtual-time-budget=3000', `--user-data-dir=${path.join(TMP, 'prof')}`, `--screenshot=${png}`,
    pathToFileURL(path.join(HERE, 'hero.html')).href])
  await sharp(png).jpeg({ quality: 90, mozjpeg: true }).toFile(path.join(IMG, 'hero.jpg'))

  const W = 800, H = 450, dark = { r: 22, g: 22, b: 22 }
  const fit = (src, extract) => {
    let s = sharp(src)
    if (extract) s = s.extract(extract)
    return s.resize(W, H, { fit: 'cover' })
  }
  const save = (s, name) => s.jpeg({ quality: 88, mozjpeg: true }).toFile(path.join(IMG, `${name}.jpg`))
  // 3D modelling: the Hyper3D original elephant beside the web model with its wireframe.
  const half = async f => sharp(P('video/stills/renders', f)).trim().resize(380, 410, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
  await save(sharp({ create: { width: W, height: H, channels: 3, background: dark } })
    .composite([{ input: await half('elephant_raw.png'), left: 16, top: 20 }, { input: await half('elephant_wire.png'), left: 404, top: 20 }]), 'model')
  // White model: the Blender clay board on dark.
  const clay = await sharp(P('video/stills/renders/board_clay.png')).trim().resize(W - 40, H - 30, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
  await save(sharp({ create: { width: W, height: H, channels: 3, background: dark } }).composite([{ input: clay, gravity: 'center' }]), 'clay')
  await save(fit(P('video/stills/app/herd.jpg')), 'interact')
  // Time: 12:30 on the left, 22:30 on the right, same camera.
  const day = await sharp(P('video/stills/app/tod_1230.jpg')).resize(W, H).extract({ left: 0, top: 0, width: W / 2, height: H }).toBuffer()
  const night = await sharp(P('video/stills/app/tod_2230.jpg')).resize(W, H).extract({ left: W / 2, top: 0, width: W / 2, height: H }).toBuffer()
  const seam = await sharp({ create: { width: 3, height: H, channels: 3, background: { r: 255, g: 255, b: 255 } } }).png().toBuffer()
  await save(sharp({ create: { width: W, height: H, channels: 3, background: dark } })
    .composite([{ input: day, left: 0, top: 0 }, { input: night, left: W / 2, top: 0 }, { input: seam, left: W / 2 - 1, top: 0 }]), 'time')
  // Knowledge: the left of the screen, where the species card is open.
  await save(fit(P('video/stills/app/ui_species.jpg'), { left: 0, top: 250, width: 2700, height: 1519 }), 'know')
  await save(fit(P('video/stills/app/ui_photo_100.jpg')), 'photo')
  // Header icon: the app logo.
  await sharp(P('public/mara.svg'), { density: 512 }).resize(128, 128).png().toFile(path.join(IMG, 'logo.png'))
  console.log('images:', fs.readdirSync(IMG).join(', '))
}

// ---------- card JSON (Card 2.0)
function card(keys) {
  const k = name => keys[name] ?? `img_v3_REPLACE_${name}`
  const md = (content, extra = {}) => ({ tag: 'markdown', content, ...extra })
  const metric = m => ({
    tag: 'column', width: 'weighted', weight: 1, background_style: 'orange-50', corner_radius: '8px', padding: '12px 8px 12px 8px', vertical_spacing: '2px',
    elements: [md(`## <font color='orange'>${m.value}</font>`, { text_align: 'center' }),
      md(m.label.split('\n').map(l => `<font color='grey'>${l}</font>`).join('\n'), { text_align: 'center', text_size: 'notation' })],
  })
  const tile = t => ({
    tag: 'column', width: 'weighted', weight: 1, background_style: 'grey-50', corner_radius: '8px', padding: '8px 8px 12px 8px', vertical_spacing: '4px',
    elements: [
      { tag: 'img', img_key: k(t.key), alt: { tag: 'plain_text', content: t.title }, scale_type: 'fit_horizontal', corner_radius: '6px', preview: true },
      md(`**${t.title}**`),
      md(`<font color='grey'>${t.text}</font>`, { text_size: 'notation' }),
    ],
  })
  const rows = []
  for (let i = 0; i < COPY.tiles.length; i += 2) rows.push({ tag: 'column_set', flex_mode: 'bisect', horizontal_spacing: '8px', columns: COPY.tiles.slice(i, i + 2).map(tile) })
  const button = (text, type, url) => ({ tag: 'button', text: { tag: 'plain_text', content: text }, type, width: 'fill', size: 'large',
    behaviors: [{ type: 'open_url', default_url: url, pc_url: '', ios_url: '', android_url: '' }] })
  return {
    schema: '2.0',
    config: { update_multi: true, width_mode: 'default', summary: { content: COPY.summary } },
    header: {
      title: { tag: 'plain_text', content: COPY.title },
      subtitle: { tag: 'plain_text', content: COPY.subtitle },
      template: 'orange',
      icon: keys.logo ? { tag: 'custom_icon', img_key: keys.logo } : undefined,
      text_tag_list: [{ tag: 'text_tag', text: { tag: 'plain_text', content: COPY.tag }, color: 'orange' }],
    },
    body: {
      direction: 'vertical', padding: '12px 12px 20px 12px', vertical_spacing: '12px',
      elements: [
        { tag: 'img', img_key: k('hero'), alt: { tag: 'plain_text', content: '马赛马拉自然志 沙盘全景' }, scale_type: 'fit_horizontal', corner_radius: '8px', preview: true },
        md(COPY.lead),
        { tag: 'column_set', flex_mode: 'none', horizontal_spacing: '8px', columns: COPY.metrics.map(metric) },
        // The six highlights are one block: heading + 3 rows, 8px apart like the gap between the two columns.
        { tag: 'column_set', flex_mode: 'none', columns: [{ tag: 'column', width: 'weighted', weight: 1, vertical_spacing: '8px',
          elements: [md(COPY.section), ...rows] }] },
        { tag: 'column_set', flex_mode: 'bisect', horizontal_spacing: '8px', columns: [
          { tag: 'column', width: 'weighted', weight: 1, elements: [button(COPY.primary, 'primary_filled', DEMO_URL)] },
          { tag: 'column', width: 'weighted', weight: 1, elements: [button(COPY.secondary, 'default', VIDEO_URL)] },
        ] },
      ],
    },
  }
}

// ---------- look-alike preview (approximates the Feishu desktop client; the real card is the authority)
function preview(cardW = 600, name = 'preview') {
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const mdHtml = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>')
  const img = n => pathToFileURL(path.join(IMG, `${n}.jpg`)).href
  const tiles = COPY.tiles.map(t => `<div class="tile"><img src="${img(t.key)}"><b>${t.title}</b><small>${esc(t.text)}</small></div>`).join('')
  const metrics = COPY.metrics.map(m => `<div class="m"><div class="v">${m.value}</div><small>${mdHtml(m.label)}</small></div>`).join('')
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0;padding:0} html,body{width:${cardW + 40}px;background:#f2f3f5}
  body{padding:20px;font-family:'PingFang SC','Microsoft YaHei','Noto Sans SC',sans-serif;color:#1f2329;font-size:14px;line-height:1.57}
  .card{width:${cardW}px;background:#fff;border-radius:8px;border:1px solid #dee0e3;overflow:hidden}
  .hd{padding:12px;background:linear-gradient(180deg,#fff1e4,#fff8f2);display:flex;gap:8px;align-items:flex-start}
  .hd img{width:20px;height:20px;border-radius:5px;margin-top:2px}
  .hd .t{font-size:16px;font-weight:600} .hd .s{font-size:12px;color:#646a73;margin-top:2px}
  .tag{margin-left:8px;font-size:12px;padding:0 6px;border-radius:4px;background:#feead2;color:#c25e00;font-weight:500;vertical-align:2px}
  .bd{padding:12px 12px 20px;display:flex;flex-direction:column;gap:12px}
  .hero{width:100%;border-radius:8px;display:block}
  .ms{display:flex;gap:8px} .m{flex:1;background:#fff5eb;border-radius:8px;padding:12px 8px;text-align:center}
  .m .v{font-size:20px;font-weight:600;color:#ed6d0c;line-height:1.4} .m small{font-size:12px;color:#8f959e;line-height:1.5;display:block;margin-top:2px}
  .hl{display:flex;flex-direction:column;gap:8px} .tiles{display:grid;grid-template-columns:1fr 1fr;gap:8px} .tile{background:#f5f6f7;border-radius:8px;padding:8px 8px 12px;display:flex;flex-direction:column;gap:4px}
  .tile img{width:100%;border-radius:6px;display:block} .tile small{font-size:12px;color:#8f959e;line-height:1.5}
  .btns{display:flex;gap:8px} .btns div{flex:1;height:40px;border-radius:6px;display:grid;place-items:center;font-size:14px}
  .p{background:#3370ff;color:#fff} .d{border:1px solid #d0d3d6;color:#1f2329}
  </style></head><body><div class="card">
  <div class="hd"><img src="${pathToFileURL(path.join(IMG, 'logo.png')).href}"><div><div class="t">${COPY.title}<span class="tag">${COPY.tag}</span></div><div class="s">${COPY.subtitle}</div></div></div>
  <div class="bd"><img class="hero" src="${img('hero')}"><div>${mdHtml(COPY.lead)}</div><div class="ms">${metrics}</div>
  <div class="hl"><div>${mdHtml(COPY.section)}</div><div class="tiles">${tiles}</div></div>
  <div class="btns"><div class="p">${COPY.primary}</div><div class="d">${COPY.secondary}</div></div></div></div></body></html>`
  const file = path.join(HERE, `${name}.html`)
  fs.writeFileSync(file, html)
  const png = path.join(TMP, `${name}.png`)
  try { fs.unlinkSync(png) } catch { /* first run */ }
  spawnSync(CHROME, ['--headless=new', '--hide-scrollbars', '--force-device-scale-factor=2', `--window-size=${cardW + 40},2400`,
    '--virtual-time-budget=3000', `--user-data-dir=${path.join(TMP, 'prof')}`, `--screenshot=${png}`, pathToFileURL(file).href])
  return sharp(png).trim({ background: '#f2f3f5', threshold: 1 }).extend({ top: 40, bottom: 40, left: 40, right: 40, background: '#f2f3f5' })
    .toFile(path.join(HERE, `${name}.png`))
}

const keysFile = path.join(HERE, 'keys.json')
const readKeys = () => (fs.existsSync(keysFile) ? JSON.parse(fs.readFileSync(keysFile, 'utf8')) : {})
const writeCard = () => {
  const c = card(readKeys())
  if (!c.header.icon) delete c.header.icon
  fs.writeFileSync(path.join(HERE, 'card.json'), JSON.stringify(c, null, 2))
  return c
}
// lark-cli's own entry script, run with this node and no shell, so the JSON arguments pass through unquoted.
const LARK = process.env.LARK_CLI_JS ?? path.join(process.env.APPDATA ?? '', 'npm/node_modules/@larksuite/cli/scripts/run.js')
const lark = args => {
  const r = spawnSync(process.execPath, [LARK, ...args], { cwd: IMG, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`lark-cli ${args[0]} ${args[1]} failed:\n${r.stdout}\n${r.stderr}`)
  return r.stdout
}

const [cmd, ...rest] = process.argv.slice(2)
if (!cmd) {
  await images()
  writeCard()
  await preview()
  await preview(351, 'preview-mobile')
  console.log('wrote card.json, preview.png, preview-mobile.png')
} else if (cmd === 'upload') {
  const keys = readKeys()
  for (const f of fs.readdirSync(IMG)) {
    const name = path.parse(f).name
    if (keys[name]) continue
    const out = lark(['im', 'images', 'create', '--data', '{"image_type":"message"}', '--file', `./${f}`])
    const key = out.match(/img_v\d_[\w-]+/)?.[0]
    if (!key) throw new Error(`no image_key for ${f}:\n${out}`)
    keys[name] = key
    console.log(name, key)
  }
  fs.writeFileSync(keysFile, JSON.stringify(keys, null, 2))
  writeCard()
  console.log('card.json filled with', Object.keys(keys).length, 'image keys')
} else if (cmd === 'send') {
  const c = writeCard()
  if (JSON.stringify(c).includes('REPLACE')) throw new Error('card.json still has placeholders: run `upload` and set DEMO_URL / VIDEO_URL first')
  console.log(lark(['im', '+messages-send', ...rest, '--msg-type', 'interactive', '--content', JSON.stringify(c)]))
} else throw new Error(`unknown command ${cmd}`)
