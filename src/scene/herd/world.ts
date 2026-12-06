// The controller: laps, fords, fear, taps, keeping clear of the jeep and the lead animals; drives the simulation.
import * as THREE from 'three/webgpu'
import { herdState, jeepState, spawnEffect } from '../runtime'
import { sfx } from '../../audio/sound'
import { KINDS, GRAZE_R, REP_MAX, GATE, LAP, PHASES } from './rules'
import type { Kind, MigrationPhase } from './rules'
import { sampleField } from './field'
import type { Field, RouteData } from './field'
import { herdMaterial } from './vat'
import type { Vat } from './vat'
import { cpuSim } from './sim'
import type { Control, Sim } from './sim'

// ------------------------------------------------------------------------------------------------ controller

interface Built { field: Field; route: RouteData; vats: Record<Kind, Vat> }

export class HerdWorld {
  readonly group = new THREE.Group()
  readonly meshes: Partial<Record<Kind, THREE.Mesh>> = {}
  readonly hits: THREE.Mesh[] = []
  readonly counts: Record<Kind, number>
  private c: Control
  private lapState: 'graze' | 'migrate' = 'graze'
  /** Laps asked for (the button) and when the next may start. */
  private wanted = 0
  private nextLap = Infinity
  private phase: MigrationPhase | null = null
  /** Called when the lap's phase changes, and with 'done' when everyone is back. */
  onPhase: (p: MigrationPhase) => void = () => {}
  private gate = [0, 1].map(() => ({ open: false, until: 0, first: -1 }))
  private stats = { migrating: 0, waiting: [0, 0], pending: [0, 0], swimming: 0, farBank: 0, active: 0, back: 0, swimOut: 0, swimBack: 0 }
  private fearDecay = 0
  private syncT = 0
  private rippleT = 0
  private splashT = 0
  private swimmers: [number, number, number][] = []
  /** x, z of every animal on the board now (for the jeep, herdState.boids). */
  private xz = new Float32Array(0)
  private repObjs: { o: THREE.Object3D; r: number; k: number }[] = []
  private lastTap = new THREE.Vector3()
  private hasTap = false
  private liteCounts: Record<Kind, number>

  constructor(readonly sim: Sim, private b: Built, private scene: THREE.Object3D, counts: Record<Kind, number>, liteCounts: Record<Kind, number>) {
    this.counts = counts
    this.liteCounts = liteCounts
    this.c = { dt: 0, time: 0, lap: 0, lapStart: -1e6, span: sim.gpu ? LAP.spread.gpu : LAP.spread.cpu, lite: 0, gates: [b.route.gates[0], b.route.gates[1], 0, 0], fear: [0, 0, 1, 0], reps: new Float32Array(REP_MAX * 4),
      jeep: [0, 0, 0, 0], jeepHalf: [jeepState.hx, jeepState.hz, b.vats.wildebeest.reach, b.vats.gazelle.reach], lane: [0, 0, 0, 0, 1, 0] }
    herdState.reach = Math.max(b.vats.wildebeest.reach, b.vats.gazelle.reach)
    this.group.name = 'herd'
    let offset = 0
    for (const kind of KINDS) {
      const vat = b.vats[kind], n = counts[kind]
      if (n > 0) {
        const geo = vat.geometry
        if (!sim.gpu) for (const [name, at] of Object.entries((sim as ReturnType<typeof cpuSim>).attrs[kind])) geo.setAttribute(name, at)
        geo.instanceCount = n
        const mesh = new THREE.Mesh(geo, herdMaterial(vat, kind, sim.agent(kind, offset)))
        mesh.name = `herd_${kind}`
        mesh.frustumCulled = false   // placed by the shader
        mesh.castShadow = true
        mesh.receiveShadow = true
        mesh.raycast = () => {}
        this.group.add(mesh)
        this.meshes[kind] = mesh
      }
      offset += n
    }
    // Taps land on a few boxes over the densest parts of the herd (the boids themselves are only on the GPU).
    const box = new THREE.BoxGeometry(0.8, 0.35, 0.8), mat = new THREE.MeshBasicMaterial()
    for (let k = 0; k < 36; k++) {
      const h = new THREE.Mesh(box, mat)
      h.visible = false
      h.userData = { pick: { kind: 'animal', id: 'herd' }, pickAlways: false }
      h.position.y = -50
      this.hits.push(h)
      this.group.add(h)
    }
    const names = ['animal_wildebeest', 'animal_wildebeest_1', 'animal_wildebeest_2', 'animal_wildebeest_3', 'animal_wildebeest_4', 'animal_hippo', 'extra_crocodile', 'animal_cheetah']
    this.find = () => {
      this.repObjs = names.map(n => scene.getObjectByName(n)).filter((o): o is THREE.Object3D => !!o)
        .map(o => ({ o, r: /hippo|crocodile/.test(o.name) ? 0.3 : 0.14, k: 1 }))
    }
  }
  private find: () => void

  setLite(lite: boolean) {
    if (!this.sim.gpu) return
    this.c.lite = lite ? 1 : 0
    for (const kind of KINDS) { const m = this.meshes[kind]; if (m) (m.geometry as THREE.InstancedBufferGeometry).instanceCount = lite ? this.liteCounts[kind] : this.counts[kind] }
    for (const m of Object.values(this.meshes)) if (m) m.castShadow = !lite
  }

  /** A tap: one startles the nearest few; three (or an angry lead wildebeest / cheetah nearby) scatter the herd. */
  react(angry: boolean, at?: THREE.Vector3) {
    const p = at ?? (this.hasTap ? this.lastTap : null) ?? this.centre()
    if (!p) return
    this.c.fear = [p.x, p.z, angry ? 2.2 : 0.9, 1]
    this.fearDecay = angry ? 1 / 3.5 : 1 / 1.4
    if (angry) spawnEffect({ kind: 'burst', position: new THREE.Vector3(p.x, sampleField(this.b.field, p.x, p.z).h + 0.05, p.z), color: '#d9b77a', count: 40, size: 0.03, spread: 1.6, duration: 1.4 })
  }

  noteTap(p: THREE.Vector3) { this.lastTap.copy(p); this.hasTap = true }

  /** Centre (x, ground height, z) and radius of the route with the pasture, for the camera. */
  extent() {
    const r = this.b.route, pts = [...r.points, r.home]
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.y); z1 = Math.max(z1, p.y) }
    const x = (x0 + x1) / 2, z = (z0 + z1) / 2
    return { x, z, y: sampleField(this.b.field, x, z).h, r: Math.max(1.5, Math.hypot(x1 - x0, z1 - z0) / 2 + GRAZE_R * 0.3) }
  }

  /** Asks for lap `n` (the button's count); it starts LAP.first s later, or once the lap under way is over. */
  request(n: number) {
    if (n <= this.wanted) return
    this.wanted = n
    if (this.lapState === 'graze' && this.c.lap < this.lapsWanted()) this.nextLap = this.c.time + LAP.first
  }

  private lapsWanted() { return this.wanted }

  /**
   * Where the lap stands, from the counts readStats() just made. The column is long (the last animals leave the
   * pasture as the first reach the far bank), so a phase is where most of the herd is: past the first ford, past
   * the second, home. Before most have crossed: in the water as soon as the first jump in.
   */
  private phaseNow(): MigrationPhase {
    const s = this.stats, n = Math.max(1, s.active)
    if (this.lapState === 'graze') return 'done'
    const pastFirst = s.migrating - s.pending[0] + s.back, pastSecond = s.migrating - s.pending[1] + s.back
    if (s.back >= n / 2) return 'home'
    if (pastSecond >= n * 0.35) return 'back'
    if (pastFirst >= n * 0.6) return 'far'
    if (s.swimOut > 0 || pastFirst > 0) return 'cross'
    return s.waiting[0] > 0 ? 'gather' : 'set'
  }

  centre() {
    const { pos, N } = this.sim
    let x = 0, y = 0, z = 0, n = 0
    for (let i = 0; i < N; i++) if (this.isActive(i)) { x += pos[i * 4]; y += pos[i * 4 + 1]; z += pos[i * 4 + 2]; n++ }
    return n ? new THREE.Vector3(x / n, y / n, z / n) : null
  }

  private isActive(i: number) {
    if (!this.sim.gpu || !this.c.lite) return true
    let o = 0
    for (const kind of KINDS) { if (i < o + this.counts[kind]) return i - o < this.liteCounts[kind]; o += this.counts[kind] }
    return false
  }

  private readStats() {
    const { pos, st, N } = this.sim, r = this.b.route, s = this.stats
    s.migrating = 0; s.waiting = [0, 0]; s.pending = [0, 0]; s.swimming = 0; s.farBank = 0; s.active = 0; s.back = 0; s.swimOut = 0; s.swimBack = 0
    this.swimmers.length = 0
    const farZ = r.farZ
    if (this.xz.length < N * 2) this.xz = new Float32Array(N * 2)
    for (let i = 0; i < N; i++) {
      if (!this.isActive(i)) continue
      const k = i * 4, x = pos[k], z = pos[k + 2]
      this.xz[s.active * 2] = x; this.xz[s.active * 2 + 1] = z
      s.active++
      // Joined this lap and home again.
      if (this.c.lap > 0 && st[k + 1] < 0.5 && st[k + 2] === this.c.lap) s.back++
      if (st[k + 1] > 0.5 && st[k + 2] === this.c.lap) {
        s.migrating++
        for (const g of [0, 1]) {
          const gw = r.gates[g]
          if (st[k] <= gw) s.pending[g]++
          if (st[k] === gw && r.points[gw].distanceTo(new THREE.Vector2(x, z)) < 0.9) s.waiting[g]++
        }
      }
      const F = sampleField(this.b.field, x, z)
      if (F.depth > 0.03) {
        s.swimming++; this.swimmers.push([x, pos[k + 1] + F.depth, z])
        // This lap's swimmers, on the way out (between the fords' waypoints) or back.
        if (st[k + 1] > 0.5 && st[k + 2] === this.c.lap) { if (st[k] > r.gates[1]) s.swimBack++; else s.swimOut++ }
      }
      else if (z > farZ && x > 4) s.farBank++
    }
  }

  private placeHits() {
    const { pos, N } = this.sim
    const cells = new Map<number, [number, number, number, number]>()
    for (let i = 0; i < N; i++) {
      if (!this.isActive(i)) continue
      const x = pos[i * 4], y = pos[i * 4 + 1], z = pos[i * 4 + 2]
      const key = Math.floor(x / 0.7) * 1000 + Math.floor(z / 0.7)
      const c = cells.get(key) ?? [0, 0, 0, 0]
      c[0] += x; c[1] += y; c[2] += z; c[3]++
      cells.set(key, c)
    }
    const list = [...cells.values()].filter(c => c[3] >= 2).sort((a, b) => b[3] - a[3])
    this.hits.forEach((h, k) => {
      const c = list[k]
      h.userData.pickAlways = !!c
      if (c) h.position.set(c[0] / c[3], c[1] / c[3] + 0.12, c[2] / c[3])
      else h.position.y = -50
    })
  }

  update(dt: number, now: number) {
    const c = this.c
    c.dt = dt
    c.time = now
    // Kept clear of the jeep, the lead animals, the hippo and the crocodile. The jeep is two circles along its body
    // (and the move pass puts anyone inside its box back out). While it drives, the road just ahead of it is a lane
    // they are pushed out of across it (harder while it waits for them), so the column parts in front of it.
    if (!this.repObjs.length) this.find()
    c.reps.fill(0)
    const w = new THREE.Vector3()
    const put = (k: number, x: number, z: number, r: number, s: number) => c.reps.set([x, z, r, s], k * 4)
    const J = jeepState, fx = Math.sin(J.yaw), fz = Math.cos(J.yaw), a = J.hz - J.hx
    const jr = J.hx + herdState.reach + 0.05
    put(0, J.position.x - fx * a, J.position.z - fz * a, jr, 1.6)
    put(1, J.position.x + fx * a, J.position.z + fz * a, jr, 1.6)
    this.repObjs.slice(0, REP_MAX - 2).forEach((e, k) => { e.o.getWorldPosition(w); put(k + 2, w.x, w.z, e.r, e.o.visible ? e.k : 0) })
    if (J.moving) {
      const L = J.hz + 0.8
      c.lane = [J.position.x, J.position.z, J.position.x + J.forward.x * L, J.position.z + J.forward.z * L, J.hx + herdState.reach + 0.08, J.waiting ? 2.4 : 1.2]
    } else c.lane[5] = 0
    c.jeep = [J.position.x, J.position.z, J.yaw, 1]
    c.jeepHalf[0] = J.hx; c.jeepHalf[1] = J.hz
    if (c.fear[3] > 0) c.fear[3] = Math.max(0, c.fear[3] - dt * this.fearDecay)
    // Laps only when asked for (the 大迁徙 button); between them the herd grazes in the pasture.
    if (this.lapState === 'graze' && c.lap < this.lapsWanted() && now >= this.nextLap) {
      c.lap++
      c.lapStart = now
      this.lapState = 'migrate'
      this.phase = null
      this.gate.forEach(g => { g.open = false; g.first = -1 })
    } else if (this.lapState === 'migrate' && now > c.lapStart + c.span + 6 && (this.stats.migrating === 0 || this.stats.back >= this.stats.active * 0.9)) {
      // Done once nine in ten are home: the last stragglers (held up at the fords) finish the walk on their own.
      this.lapState = 'graze'
      this.nextLap = c.lap < this.lapsWanted() ? now + LAP.first : Infinity
    }
    // Gates: open once a crowd has gathered on the bank (or someone has waited a while), for a few seconds; then
    // gather again.
    this.gate.forEach((g, i) => {
      const s = this.stats, G = GATE[i]
      if (!g.open) {
        if (s.waiting[i] > 0 && g.first < 0) g.first = now
        // Once the first have plunged in, the rest keep following until the lap is over (no second wait on the bank).
        if (s.pending[i] > 0 && (s.waiting[i] >= Math.max(4, G.crowd * s.pending[i]) || (g.first >= 0 && now - g.first > G.wait))) { g.open = true; g.until = Infinity }
      } else if (now > g.until) { g.open = false; g.first = -1 }
      c.gates[2 + i] = g.open ? 1 : 0
    })
    this.sim.step(c)
    if ((this.syncT -= dt) <= 0) {
      this.syncT = 0.4
      this.sim.sync()
      this.readStats()
      this.placeHits()
      herdState.boids = this.xz.subarray(0, this.stats.active * 2)
      herdState.crossing = this.swimmers.length ? this.swimmers.reduce((a, p) => a.set(a.x + p[0] / this.swimmers.length, 0, a.z + p[2] / this.swimmers.length), new THREE.Vector3()) : null
      herdState.centre = this.centre()
      if (c.lap > 0) {
        const p = this.phaseNow()
        // Phases only move forward within a lap (a straggler in the water does not take 'far' back to 'cross').
        const order = Object.keys(PHASES) as MigrationPhase[]
        if (p !== this.phase && (this.phase === null || order.indexOf(p) > order.indexOf(this.phase))) { this.phase = p; this.onPhase(p) }
      }
    }
    // A scatter (wide radius) counts fully, a startle of the nearest few half.
    herdState.fear = c.fear[3] * (c.fear[2] > 1.5 ? 1 : 0.5)
    // Rings on the water where they swim, and a splash now and then.
    if (this.swimmers.length && (this.rippleT -= dt) <= 0) {
      this.rippleT = 0.5
      const p = this.swimmers[Math.floor(Math.random() * this.swimmers.length)]
      spawnEffect({ kind: 'ripple', position: new THREE.Vector3(p[0], p[1] + 0.005, p[2]), color: '#dff6ff', radius: 0.22, count: 2, duration: 1.3 })
    }
    if (this.swimmers.length >= 6 && (this.splashT -= dt) <= 0) { this.splashT = 5; sfx.splash() }
  }

  probe(ready: boolean) {
    const r = this.b.route, s = this.stats
    return {
      ready, backend: this.sim.gpu ? 'gpu' : 'cpu', count: s.active, kinds: this.c.lite ? this.liteCounts : this.counts, lap: this.c.lap, phase: this.lapState,
      step: this.phase, wanted: this.wanted, t: +this.c.time.toFixed(1), back: s.back,
      gates: this.gate.map(g => g.open), migrating: s.migrating, waiting: s.waiting, swimming: s.swimming, farBank: s.farBank,
      fear: +this.c.fear[3].toFixed(2), home: [+r.home.x.toFixed(2), +r.home.y.toFixed(2)], route: { points: r.points.length, gates: r.gates, length: +r.length.toFixed(1) },
      hits: this.hits.filter(h => h.userData.pickAlways).length,
    }
  }

  /** Waypoints and agent positions, for the debug map. */
  dump() {
    return { route: this.b.route.points.map(p => [+p.x.toFixed(2), +p.y.toFixed(2)]), gates: this.b.route.gates, home: [this.b.route.home.x, this.b.route.home.y], pos: [...this.sim.pos].map(v => +v.toFixed(2)), st: [...this.sim.st] }
  }

  dispose() {
    this.sim.dispose()
    for (const m of Object.values(this.meshes)) if (m) (m.material as THREE.Material).dispose()
    for (const kind of KINDS) { this.b.vats[kind].tex.dispose() }
    this.b.field.texture.dispose()
  }
}
