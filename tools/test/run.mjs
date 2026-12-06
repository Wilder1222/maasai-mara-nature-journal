// npm test: builds the app, makes the double-click copy, and runs the automated checks in headless Chrome.
//
//   npm test                         all checks (about 15 minutes)
//   npm run test:quick               shorter tours (about 7 minutes)
//   node tools/test/run.mjs --only=load,ui --no-build --webgl
//
// Options: --only=<names> (load, interact, collide, herd, hatch, filedist, ui, perf), --quick, --webgl (the WebGL2
// fallback instead of WebGPU), --no-build (use dist/ as it is), --dist=<dir>. Needs Chrome (CHROME=<path> for another
// one). Writes test-results/report.json; exits 1 if any check fails.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileUrl, launch, serve } from './lib.mjs'
import { ALL } from './checks.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const args = process.argv.slice(2)
const opt = k => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const flag = k => args.includes(`--${k}`)
const only = (opt('only') ?? Object.keys(ALL).join(',')).split(',').filter(Boolean)
for (const n of only) if (!ALL[n]) throw new Error(`unknown check ${n} (${Object.keys(ALL).join(', ')})`)
const dist = path.resolve(ROOT, opt('dist') ?? 'dist')

const run = (cmd, a) => {
  const r = spawnSync(cmd, a, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' })
  if (r.status !== 0) throw new Error(`${cmd} ${a.join(' ')} failed (${r.status})`)
}
if (!flag('no-build')) {
  run('npx', ['tsc', '--noEmit'])
  run('npx', ['vite', 'build', '--outDir', dist, '--emptyOutDir'])
}
let fileDir = null
if (only.includes('filedist')) {
  fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mara-file-'))
  fs.cpSync(dist, fileDir, { recursive: true })
  run('node', [path.join(ROOT, 'tools', 'file-dist.mjs'), fileDir])
}

const server = await serve(dist)
const browser = await launch()
const ctx = { browser, base: server.base, fileBase: fileDir && fileUrl(fileDir).replace(/\?.*$/, ''), webgl: flag('webgl'), quick: flag('quick') }
const report = { at: new Date().toISOString(), backend: ctx.webgl ? 'webgl2' : 'webgpu', quick: ctx.quick, checks: {} }
let failed = 0
for (const name of only) {
  const t0 = Date.now()
  process.stdout.write(`\n${name} `)
  let lines
  try { lines = await ALL[name](ctx) } catch (err) { lines = [{ name: 'ran to the end', ok: false, got: String(err?.message ?? err).split('\n')[0] }] }
  const secs = Math.round((Date.now() - t0) / 1000)
  report.checks[name] = { secs, lines }
  console.log(`(${secs} s)`)
  for (const l of lines) {
    if (!l.ok) failed++
    console.log(`  ${l.ok ? 'PASS' : 'FAIL'}  ${l.name}  ${l.got.length > 160 ? l.got.slice(0, 160) + '…' : l.got}`)
  }
}
await browser.close()
await server.close()
if (fileDir) fs.rmSync(fileDir, { recursive: true, force: true })
fs.mkdirSync(path.join(ROOT, 'test-results'), { recursive: true })
fs.writeFileSync(path.join(ROOT, 'test-results', 'report.json'), JSON.stringify(report, null, 1))
const total = Object.values(report.checks).reduce((a, c) => a + c.lines.length, 0)
console.log(`\n${total - failed} of ${total} checks pass${failed ? `, ${failed} FAIL` : ''} (test-results/report.json)`)
process.exit(failed ? 1 : 0)
