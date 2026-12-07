// 30 s promo of the latest build (Bonus 4): cuts the recorded footage (video/footage) together, adds the Chinese
// titles (ASS, libass) and a music bed synthesised here (kalimba, pad, bass, light drums, rain / dust / cricket
// ambience), then renders video/out/mara_promo_30s.mp4 (1920x1080, 30 fps, H.264 + AAC).
//
//   node video/edit/render.mjs
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIDEO = path.resolve(HERE, '..')
// FOOT_DIR (relative to video/): another footage folder, e.g. footage-hd. HD=1: titles for the HD build.
const FOOT = path.resolve(VIDEO, process.env.FOOT_DIR ?? 'footage')
const HD = !!process.env.HD
const BUILD = path.join(HERE, 'build')
const OUT = path.join(VIDEO, 'out')
const SFX = 'C:/Users/ww/.kiro/skills/media-use/audio/assets/sfx'
const FPS = 30, TOTAL = 900, CREAM = '0xF3E6D0'
fs.mkdirSync(BUILD, { recursive: true })
fs.mkdirSync(OUT, { recursive: true })

// ---------- 1. Edit list (frames). `at` = first output frame; each clip overlaps the one before by `x` frames.
// The cuts (overlap midpoints) sit on the music's beat grid: one beat is 16 frames, the bars start at frame 80.
const CLIPS = [
  { id: 'hero', file: 's1_hero', from: 0, len: 85, x: 0, tr: null },
  { id: 'elephant', file: 'elephant', from: 2, len: 73, x: 10, tr: 'fade' },
  { id: 'zebra', file: 'zebra', from: 6, len: 56, x: 8, tr: 'smoothleft' },
  { id: 'herd', file: 'herd', from: 10, len: 105, x: 8, tr: 'smoothleft' },
  { id: 'time', file: 's3_time', from: 12, len: 138, x: 10, tr: 'fade' },
  { id: 'rain', file: 's4_rain', from: 6, len: 57, x: 10, tr: 'fade' },
  { id: 'dust', file: 's4_dust', from: 4, len: 56, x: 8, tr: 'smoothleft' },
  { id: 'flies', file: 's4_flies', from: 4, len: 57, x: 8, tr: 'smoothleft' },
  { id: 'fire', file: 's5_fire', from: 0, len: 57, x: 10, tr: 'fade' }, // burning (put out at clip frame 60)
  { id: 'regrow', file: 's5_fire', from: 118, len: 73, x: 8, tr: 'fade' }, // rain, the green wave, grass back
  { id: 'photo', file: 's6_photo', from: 2, len: 122, x: 10, tr: 'fade' }, // taps at 10-16, shutter at 70
  { id: 'end', file: 's7_end', from: 0, len: 121, x: 10, tr: 'fade', pad: 16 }, // 105 frames + 16 held (under the end card)
]
let end = 0
for (const c of CLIPS) { c.at = end - c.x; end = c.at + c.len }
if (end !== TOTAL) throw new Error(`edit is ${end} frames, want ${TOTAL}`)
const sec = f => f / FPS
const T = Object.fromEntries(CLIPS.map(c => [c.id, c]))
/** Output frame of a clip's own frame. */
const out = (id, f) => T[id].at + f - T[id].from

// ---------- 2. Titles (ASS).
const ts = s => { const cs = Math.max(0, Math.round(s * 100)); const h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, x = Math.floor(cs / 100) % 60; return `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}` }
const ev = (a, b, style, text, layer = 1) => `Dialogue: ${layer},${ts(a)},${ts(b)},${style},,0,0,0,,${text}`
const ACC = '&H3A62C8&' // earth red #C8623A
const lines = []
const label = (a, b, x, y, size, text, fade = [300, 250], an = 1) => lines.push(ev(a, b, 'Label', `{\\an${an}\\pos(${x},${y})\\fs${size}\\blur5\\fad(${fade[0]},${fade[1]})}${text}`))
const chapter = (a, b, num, title, sub) => {
  label(a, b, 110, 86, 44, `{\\c${ACC}}${num}{\\c&HFFFFFF&}  ${title}`, [250, 250], 7)
  label(a + 0.1, b, 114, 146, 30, sub, [250, 250], 7)
}
const S = id => sec(T[id].at), E = id => sec(T[id].at + T[id].len)
const name = (id, text, sub, size = 76) => {
  label(S(id) + 0.2, S(CLIPS[CLIPS.indexOf(T[id]) + 1].id) - 0.05, 110, 950, size, text)
  if (sub) label(S(id) + 0.4, S(CLIPS[CLIPS.indexOf(T[id]) + 1].id) - 0.05, 114, 1012, 32, sub)
}
// Opening.
lines.push(ev(0.4, S('elephant') + 0.15, 'Label', `{\\an1\\move(120,930,120,900,0,700)\\fs124\\blur5\\fad(400,300)}马赛马拉自然志`))
label(0.8, S('elephant') + 0.15, 126, 972, 46, `{\\c&H6BB3FF&}Hyper3D + Blender 建模{\\c&HFFFFFF&} · 3D 实时互动科普沙盘${HD ? ' · 高精度版' : ''}`, [450, 300])
// HD: a badge top right (not over the photo mode, whose score card sits there).
const badge = `{\\c${ACC}}HD{\\c&HFFFFFF&}  Hyper3D 原始模型 · 50 万面`
if (HD) { label(0.6, S('photo') + 0.15, 1810, 92, 26, badge, [500, 250], 9); label(S('end') + 0.3, 27.9, 1810, 92, 26, badge, [300, 400], 9) }
// 01 models.
chapter(S('elephant') + 0.15, S('time') - 0.05, '01', '模型', HD ? '原始模型 50 万面 · 6144 贴图' : '10 种动物 + 300 只角马')
name('elephant', '非洲草原象', HD ? '皮肤褶皱、象牙纹理都看得清' : '点一下，它会回应你')
name('zebra', '平原斑马')
name('herd', '角马大迁徙', '300 只一起过马拉河')
// 02 time: a clock that follows the app's hour (plan-promo.mjs s3_time: 5.6 h -> 22.6 h over clip frames 0..169).
const tc = T.time
chapter(S('time') + 0.2, S('rain') - 0.05, '02', '时间', '24 小时日夜循环')
const hourAt = n => 5.6 + 17 * (n - tc.at + tc.from) / 169
const period = h => (h >= 19.5 || h < 5 ? '星夜' : h < 9.5 ? '清晨' : h < 15.5 ? '正午' : '黄昏')
const shown = { a: tc.at + 6, b: T.rain.at }
let runStart = null, runText = null
for (let n = shown.a; n <= shown.b; n++) {
  const h = hourAt(n)
  if (n < shown.b) {
    const k = Math.min(1, (n - shown.a) / 8, (shown.b - n) / 6)
    const alpha = Math.round((1 - k) * 255).toString(16).padStart(2, '0').toUpperCase()
    const hh = String(Math.floor(h)).padStart(2, '0'), mm = String(Math.floor((h % 1) * 60)).padStart(2, '0')
    lines.push(ev(sec(n), sec(n + 1), 'Label', `{\\an1\\pos(110,962)\\fs132\\blur5\\alpha&H${alpha}&}${hh}:${mm}`))
  }
  const p = n < shown.b ? period(h) : null
  if (p !== runText) {
    if (runText) label(sec(runStart), sec(n), 470, 948, 54, runText, [200, 150])
    runStart = n; runText = p
  }
}
// 03 weather.
chapter(S('rain') + 0.2, S('fire') - 0.05, '03', '天气', '4 种天气，随时切换')
name('rain', '东非阵雨')
name('dust', '热浪沙尘')
name('flies', '星夜萤火')
// 04 ecology (the eco mask).
chapter(S('fire') + 0.2, S('photo') - 0.05, '04', '生态', '破坏留下痕迹，修好会长回来')
name('fire', '草原野火')
name('regrow', '下雨灭火，草长回来')
// 05 photo mode.
chapter(S('photo') + 0.2, S('end') - 0.05, '05', '摄影', '移轴镜头，按瞬间打分')
name('photo', '拍照模式', '抓住犀牛冲撞，拿三星')
// End card (the picture fades to cream at 28.0 s).
const ink = (a, y, size, text, extra = '') => lines.push(ev(a, 30, 'Ink', `{\\an5\\pos(960,${y})\\fs${size}\\fad(500,0)${extra}}${text}`))
ink(28.1, 470, 140, '马赛马拉自然志')
ink(28.3, 590, 50, `Hyper3D + Blender 建模的 3D 实时互动科普沙盘${HD ? ' · 高精度版' : ''}`)
ink(28.5, 680, 36, '开着吉普车，一站一站去看动物', `\\c${ACC}`)

const ass = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Label,Microsoft YaHei,60,&H00FFFFFF,&H00FFFFFF,&H70141E2A,&H90141E2A,1,0,0,0,100,100,2,0,1,4,3,1,0,0,0,1
Style: Ink,Microsoft YaHei,60,&H001E2A3B,&H001E2A3B,&H00000000,&H00000000,1,0,0,0,100,100,4,0,1,0,0,5,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join('\n')}
`
fs.writeFileSync(path.join(BUILD, 'titles.ass'), '\ufeff' + ass)

// ---------- 3. Music bed and ambience (48 kHz stereo).
const SR = 48000, DUR = TOTAL / FPS, N = Math.round(SR * DUR)
const L = new Float32Array(N), R = new Float32Array(N)
let seed = 1234567
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const hz = m => 440 * 2 ** ((m - 69) / 12)
const add = (i, v, pan = 0) => { if (i < 0 || i >= N) return; L[i] += v * (1 - pan) * 0.5 * 2 ** 0.5; R[i] += v * (1 + pan) * 0.5 * 2 ** 0.5 }
function voice(t0, dur, fn, pan = 0) {
  const a = Math.max(0, Math.round(t0 * SR)), b = Math.min(N, Math.round((t0 + dur) * SR))
  for (let i = a; i < b; i++) add(i, fn((i - a) / SR), pan)
}
const kalimba = (t0, m, vel, pan) => { const f = hz(m); voice(t0, 2.2, t => {
  const at = Math.min(1, t / 0.003)
  return vel * at * (Math.sin(2 * Math.PI * f * t) * Math.exp(-t / 0.42) + 0.28 * Math.sin(2 * Math.PI * 2 * f * t) * Math.exp(-t / 0.14) + 0.12 * Math.sin(2 * Math.PI * 5.4 * f * t) * Math.exp(-t / 0.035))
}, pan) }
const pad = (t0, dur, ms, vel) => { for (const m of ms) { const f = hz(m); voice(t0, dur + 1.2, t => {
  const env = Math.min(1, t / 0.7) * Math.min(1, Math.max(0, (dur + 1.2 - t) / 1.2))
  return vel * env * (Math.sin(2 * Math.PI * f * t) + 0.6 * Math.sin(2 * Math.PI * f * 1.003 * t + 1) + 0.2 * Math.sin(2 * Math.PI * 2 * f * t))
}, (m % 3 - 1) * 0.3) } }
const bass = (t0, m, vel) => { const f = hz(m); voice(t0, 1.4, t => vel * Math.min(1, t / 0.01) * Math.exp(-t / 0.55) * (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t))) }
const drum = (t0, vel) => voice(t0, 0.45, t => { const f = 70 + 80 * Math.exp(-t / 0.04); return vel * Math.exp(-t / 0.16) * Math.sin(2 * Math.PI * f * t) }, -0.1)
const shaker = (t0, vel) => { let prev = 0; voice(t0, 0.07, t => { const w = rnd() * 2 - 1, v = w - prev; prev = w; return vel * v * Math.min(1, t / 0.006) * Math.exp(-t / 0.022) }, 0.35) }

// Beat grid: a beat is 16 frames (112.5 bpm), a bar 4 beats; the full groove starts at frame 80 (the first cut).
const BEAT = 16 / FPS, BAR = 4 * BEAT, EIGHTH = BEAT / 2, FULL = sec(80), GRID0 = FULL - BAR
const CHORDS = [[62, 66, 69, 74], [62, 66, 71, 74], [62, 67, 71, 74], [64, 69, 73, 76]] // D, Bm, G, A
const ROOTS = [38, 35, 43, 45]
const PATTERNS = [[0, 1, 2, 3, 2, 1, 3, 2], [0, 2, 1, 3, 0, 2, 3, 1]]
const FINAL = sec(848) // 28.27 s: a D chord under the end card
const wet = t => (t >= S('rain') - 0.3 && t < S('dust')) || (t >= S('regrow') - 0.2 && t < S('photo'))
for (let b = 0; GRID0 + b * BAR < FINAL + 0.01; b++) {
  const t = GRID0 + b * BAR
  if (t >= FINAL - 0.01) {
    const ch = CHORDS[0]
    pad(t, 1.6, ch.map(m => m - 12), 0.035)
    ch.forEach((m, i) => kalimba(t + i * 0.035, m, 0.16, (i - 1.5) * 0.25))
    bass(t, ROOTS[0], 0.3)
    break
  }
  const ch = CHORDS[b % 4]
  pad(t, BAR, ch.map(m => m - 12), 0.028)
  const full = t >= FULL - 0.01
  for (let e = 0; e < 8; e++) {
    const te = t + e * EIGHTH
    if (te < 0) continue
    if (!full && e % 2) continue
    const m = ch[PATTERNS[b % 2][e]] + (e === 6 && b % 2 ? 12 : 0)
    kalimba(te, m, (e % 2 ? 0.075 : 0.11) * (full ? 1 : 0.8), e % 2 ? 0.3 : -0.2)
  }
  if (full) {
    bass(t, ROOTS[b % 4], 0.26)
    for (let q = 0; q < 4; q++) {
      const tq = t + q * BEAT
      if (q === 0 || q === 2) drum(tq, 0.22)
      if (q === 3) drum(tq + EIGHTH, 0.12)
      if (!wet(tq)) { shaker(tq, 0.05); shaker(tq + EIGHTH, 0.03) }
    }
  }
}
// Ambience: rain under the shower and the regrowth rain, gusts under the dust, a fire crackle, crickets at night.
const noiseBed = (a, b, gain, cutoff, gust = 0) => {
  const i0 = Math.round(a * SR), i1 = Math.round(b * SR), k = 1 - Math.exp(-2 * Math.PI * cutoff / SR)
  let lp = 0, prev = 0
  for (let i = i0; i < i1 && i < N; i++) {
    const t = (i - i0) / SR, len = (i1 - i0) / SR
    const env = Math.min(1, t / 0.35, (len - t) / 0.35)
    const w = rnd() * 2 - 1
    lp += k * (w - lp)
    const v = cutoff > 2000 ? w - prev : lp; prev = w
    const g = gust ? 0.6 + 0.4 * Math.sin(2 * Math.PI * 0.7 * t) * Math.sin(2 * Math.PI * 0.23 * t + 1) : 1
    add(i, gain * env * g * v, (rnd() - 0.5) * 0.4)
  }
}
noiseBed(S('rain'), E('rain'), 0.09, 6000)
noiseBed(S('rain'), E('rain'), 0.05, 900)
noiseBed(S('regrow'), E('regrow'), 0.07, 6000)
noiseBed(S('dust'), E('dust'), 0.16, 380, 1)
noiseBed(S('fire'), E('fire'), 0.06, 500)
for (let t = S('fire') + 0.1; t < E('fire') - 0.1; t += 0.03 + rnd() * 0.09) voice(t, 0.012, x => 0.12 * (rnd() * 2 - 1) * Math.exp(-x / 0.003), rnd() - 0.5)
const crickets = (a, b, gain) => {
  for (let t = a; t < b; t += 0.9) for (let c = 0; c < 3; c++) {
    const t0 = t + c * 0.09 + rnd() * 0.02, pan = rnd() * 1.2 - 0.6
    const env = Math.min(1, (t - a) / 0.6, (b - t) / 0.6)
    voice(t0, 0.05, x => gain * env * Math.sin(2 * Math.PI * (4200 - 100 * x / 0.05) * x) * Math.sin(Math.PI * x / 0.05), pan)
  }
}
crickets(sec(out('time', 130)), S('rain') + 0.2, 0.03)
crickets(S('flies'), S('fire') + 0.3, 0.035)
// Master: fade in 0.3 s, fade out over the last 1.2 s, peak to -1 dBFS.
let peak = 0
for (let i = 0; i < N; i++) {
  const t = i / SR, g = Math.min(1, t / 0.3, (DUR - t) / 1.2)
  L[i] *= g; R[i] *= g
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]))
}
const wav = Buffer.alloc(44 + N * 4), s = 0.89 / peak
wav.write('RIFF', 0); wav.writeUInt32LE(36 + N * 4, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16)
wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22); wav.writeUInt32LE(SR, 24); wav.writeUInt32LE(SR * 4, 28)
wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(N * 4, 40)
for (let i = 0; i < N; i++) {
  wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * s)) * 32767), 44 + i * 4)
  wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * s)) * 32767), 46 + i * 4)
}
fs.writeFileSync(path.join(BUILD, 'music.wav'), wav)

// ---------- 4. Render.
const args = ['-y', '-hide_banner', '-loglevel', 'error']
for (const c of CLIPS) args.push('-i', path.join(FOOT, `${c.file}.mp4`))
args.push('-i', path.join(BUILD, 'music.wav'))
const sfx = [
  ...['elephant', 'time', 'rain', 'fire', 'photo'].map(id => ({ file: 'whoosh-short.mp3', at: S(id) - 0.15, vol: 0.3 })),
  { file: 'click.mp3', at: sec(out('photo', 70)) - 0.02, vol: 0.6 }, // the shutter
  { file: 'chime.mp3', at: 28.05, vol: 0.4 },
]
for (const x of sfx) args.push('-i', path.join(SFX, x.file))
const fc = []
CLIPS.forEach((c, i) => fc.push(`[${i}:v]trim=start_frame=${c.from}:end_frame=${c.from + c.len},setpts=PTS-STARTPTS${c.pad ? `,tpad=stop=${c.pad}:stop_mode=clone` : ''},fps=${FPS},format=yuv420p,settb=AVTB[v${i}]`))
let prev = 'v0'
CLIPS.forEach((c, i) => {
  if (!i) return
  const o = i === CLIPS.length - 1 ? 'vx' : `x${i}`
  fc.push(`[${prev}][v${i}]xfade=transition=${c.tr}:duration=${(c.x / FPS).toFixed(4)}:offset=${(c.at / FPS).toFixed(4)}[${o}]`)
  prev = o
})
fc.push(`[vx]fade=t=in:st=0:d=0.4:color=${CREAM},fade=t=out:st=28.0:d=0.8:color=${CREAM},subtitles=build/titles.ass[vout]`)
const m = CLIPS.length
const mix = [`[${m}:a]volume=1.0[mus]`]
sfx.forEach((x, k) => mix.push(`[${m + 1 + k}:a]aresample=48000,volume=${x.vol},adelay=${Math.round(x.at * 1000)}:all=1[s${k}]`))
mix.push(`[mus]${sfx.map((_, k) => `[s${k}]`).join('')}amix=inputs=${sfx.length + 1}:normalize=0:duration=first,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]`)
fc.push(...mix)
const file = path.join(OUT, process.env.OUT_NAME ?? 'mara_promo_30s.mp4')
args.push('-filter_complex', fc.join(';'), '-map', '[vout]', '-map', '[aout]', '-frames:v', String(TOTAL), '-t', String(DUR),
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(FPS),
  '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', file)
const r = spawnSync('ffmpeg', args, { cwd: HERE, stdio: 'inherit' })
if (r.status !== 0) process.exit(r.status ?? 1)
console.log('wrote', file, (fs.statSync(file).size / 1048576).toFixed(1), 'MB')
for (const c of CLIPS) console.log(`  ${c.id.padEnd(9)} ${c.at}-${c.at + c.len}  (${sec(c.at).toFixed(2)}-${sec(c.at + c.len).toFixed(2)} s)`)
