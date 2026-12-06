// The flock: WebGPU compute passes (300 boids) or the same rules on the CPU (15 boids, WebGL2). The numbers are in rules.ts.
import * as THREE from 'three/webgpu'
import { Fn, If, Loop, Return, abs, atan, attribute, cos, dot, exp, float, fract, instanceIndex, int, length, max, min, mix, normalize, select, sin, smoothstep, sqrt, step, storage, texture, uint, uniform, uniformArray, vec2, vec4 } from 'three/tsl'
import { KINDS, BODY, STRIDE, SPEED, NEIGH, SEP, LANE, CELL, GRAZE_R, WP_MAX, REP_MAX, LAP } from './rules'
import type { Kind } from './rules'
import { sampleField, cellOf } from './field'
import type { Field, RouteData } from './field'
import type { AgentNodes } from './vat'

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL node graphs are typed loosely here */
type Node = any

// ------------------------------------------------------------------------------------------------ simulation

/** What the controller sets every frame (uniforms on the GPU, plain numbers for the CPU twin). */
export interface Control {
  dt: number; time: number; lap: number; lapStart: number; span: number; lite: number
  /** waypoint index of gate 0 and 1, gate 0 and 1 open (0/1) */
  gates: [number, number, number, number]
  /** x, z, radius, strength 0..1 */
  fear: [number, number, number, number]
  /** x, z, r, strength per entry */
  reps: Float32Array
  /**
   * The jeep's box: centre x, z, heading, on (1/0); half width and half length; and how far the wildebeest and the
   * gazelle meshes reach from their centres. No step ends with a mesh inside the box.
   */
  jeep: [number, number, number, number]
  jeepHalf: [number, number, number, number]
  /** The lane ahead of the jeep: from x, z to x, z, half width, strength (0: off). */
  lane: [number, number, number, number, number, number]
}

export interface Sim {
  gpu: boolean
  N: number
  /** Latest positions (x, y, z, heading) and states (waypoint, migrating, lap, -) on the CPU (the GPU's are read back). */
  pos: Float32Array
  st: Float32Array
  step(c: Control): void
  /** GPU: refreshes pos / st from the GPU now and then. */
  sync(): void
  agent(kind: Kind, offset: number): () => AgentNodes
  dispose(): void
}

/** Agents: kind (0 wildebeest, 1 gazelle), body radius, seed, in the 'lite' subset (1/0); start places round home. */
export function seedAgents(f: Field, r: RouteData, counts: Record<Kind, number>, liteCounts: Record<Kind, number>) {
  const N = counts.wildebeest + counts.gazelle
  const info = new Float32Array(N * 4), pos = new Float32Array(N * 4), vel = new Float32Array(N * 4), st = new Float32Array(N * 4)
  let s = 977
  const rnd = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646 }
  const placed: [number, number][] = []
  let i = 0
  for (const kind of KINDS) for (let m = 0; m < counts[kind]; m++, i++) {
    info.set([kind === 'gazelle' ? 1 : 0, BODY[kind], rnd(), m < liteCounts[kind] ? 1 : 0], i * 4)
    let x = r.home.x, z = r.home.y
    for (let tries = 0; tries < 200; tries++) {
      const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * GRAZE_R * (1 + tries / 100)
      const px = r.home.x + Math.sin(a) * d, pz = r.home.y + Math.cos(a) * d
      const k = cellOf(f, px, pz)
      if (k < 0 || !f.walk[k] || f.dist[k] < 0.1 || f.depth[k] > 0) continue
      if (placed.some(([qx, qz]) => (qx - px) ** 2 + (qz - pz) ** 2 < 0.11 ** 2)) continue
      x = px; z = pz
      break
    }
    placed.push([x, z])
    pos.set([x, sampleField(f, x, z).h, z, rnd() * Math.PI * 2], i * 4)
    vel.set([0, 0, rnd(), 0], i * 4)
  }
  return { N, info, pos, vel, st }
}

/** WebGPU: the flock in storage buffers, two compute passes a frame. */
export function gpuSim(gl: THREE.WebGPURenderer, f: Field, r: RouteData, a: ReturnType<typeof seedAgents>): Sim & { warm(): Promise<void> } {
  const N = a.N
  const posA = new THREE.StorageBufferAttribute(a.pos, 4), velA = new THREE.StorageBufferAttribute(a.vel, 4)
  const nextA = new THREE.StorageBufferAttribute(new Float32Array(N * 4), 4), stA = new THREE.StorageBufferAttribute(a.st, 4)
  const infoA = new THREE.StorageBufferAttribute(a.info, 4)
  const pos = storage(posA, 'vec4', N), vel = storage(velA, 'vec4', N), next = storage(nextA, 'vec4', N), st = storage(stA, 'vec4', N)
  const info = storage(infoA, 'vec4', N).toReadOnly()
  const U = {
    dt: uniform(0), time: uniform(0), lap: uniform(0), lapStart: uniform(-1e6), span: uniform(LAP.spread.gpu), lite: uniform(0),
    gates: uniform(new THREE.Vector4(r.gates[0], r.gates[1], 0, 0)), fear: uniform(new THREE.Vector4(0, 0, 1, 0)),
    home: uniform(new THREE.Vector3(r.home.x, r.home.y, GRAZE_R)),
    jeep: uniform(new THREE.Vector4()), jeepHalf: uniform(new THREE.Vector4(0.28, 0.555, 0.17, 0.12)),
    laneA: uniform(new THREE.Vector4()), laneK: uniform(new THREE.Vector2(1, 0)),
  }
  const nWp = r.points.length
  const wps = uniformArray(Array.from({ length: WP_MAX }, (_, k) => { const p = r.points[Math.min(k, nWp - 1)]; return new THREE.Vector4(p.x, p.y, 0, 0) }), 'vec4')
  const repVals = Array.from({ length: REP_MAX }, () => new THREE.Vector4())
  const reps = uniformArray(repVals, 'vec4')
  const fo = vec2(f.x0, f.z0), fs = vec2(f.W * CELL, f.H * CELL)
  const at = (q: Node) => texture(f.texture, q.sub(fo).div(fs)).level(float(0))
  const on = (I: Node) => U.lite.lessThan(0.5).or(I.w.greaterThan(0.5))
  const wpAt = (x: Node) => wps.element(min(max(int(x), int(0)), int(nWp - 1)))
  const held = (S: Node) => S.y.greaterThan(0.5).and(S.x.equal(U.gates.x).and(U.gates.z.lessThan(0.5)).or(S.x.equal(U.gates.y).and(U.gates.w.lessThan(0.5))))

  const steer = Fn(() => {
    const i = instanceIndex
    If(i.greaterThanEqual(uint(N)), () => { Return() })
    const I = info.element(i)
    If(on(I).not(), () => { Return() })
    const P = pos.element(i), V = vel.element(i), S = st.element(i)
    const p = P.xz.toVar(), v = V.xy.toVar()
    const sep = vec2(0, 0).toVar(), ali = vec2(0, 0).toVar(), coh = vec2(0, 0).toVar(), n = float(0).toVar()
    const fwd = vec2(sin(P.w), cos(P.w))
    Loop({ start: 0, end: N, type: 'uint', condition: '<' }, ({ i: j }: { i: Node }) => {
      const J = info.element(j)
      If(j.notEqual(i).and(on(J)), () => {
        const d = pos.element(j).xz.sub(p).toVar()
        const d2 = dot(d, d)
        If(d2.lessThan(NEIGH * NEIGH), () => {
          n.addAssign(1)
          coh.addAssign(d)
          ali.addAssign(vel.element(j).xy)
          const rr = sqrt(d2).max(0.001)
          const al = dot(d, fwd)
          const re = sqrt(d2.sub(al.mul(al)).max(0).add(al.mul(al).mul(SEP.along * SEP.along)))
          const reach = I.y.add(J.y).mul(1.5)
          If(re.lessThan(reach), () => {
            const k = float(1).sub(re.div(reach))
            sep.subAssign(d.div(rr).mul(k.mul(k)))
          })
        })
      })
    })
    const F = at(p)
    const e = CELL
    const grad = vec2(at(p.add(vec2(e, 0))).z.sub(at(p.sub(vec2(e, 0))).z), at(p.add(vec2(0, e))).z.sub(at(p.sub(vec2(0, e))).z))
    const water = F.y.greaterThan(0.03)
    const migrating = S.y.greaterThan(0.5)
    const kSpec = mix(float(1), float(SPEED.gazelleK), I.x)
    const fd = p.sub(U.fear.xy), fl = length(fd).max(0.001)
    const fearK = U.fear.w.mul(float(1).sub(smoothstep(U.fear.z.mul(0.4), U.fear.z, fl)))
    // The jeep's lane (the road just ahead of it while it drives): pushed out across it, away from its middle line,
    // and free to hurry (a grazer too) while in it.
    const la = U.laneA.xy, ab = U.laneA.zw.sub(la)
    const tt = max(min(dot(p.sub(la), ab).div(dot(ab, ab).max(1e-6)), float(1)), float(0))
    const ld = p.sub(la.add(ab.mul(tt))), ll = length(ld).max(0.001)
    const laneW = select(U.laneK.y.greaterThan(0), max(float(1).sub(ll.div(U.laneK.x)), float(0)), float(0))
    const vmax = max(mix(select(migrating, float(SPEED.trek), float(SPEED.graze)).mul(select(water, float(SPEED.waterK), float(1))), float(SPEED.flee), fearK).mul(kSpec),
      laneW.mul(SPEED.trek * 1.3))
    // Grazing: now and then a few steps (go), drawn back once outside the pasture.
    const toHome = U.home.xy.sub(p), dh = length(toHome).max(0.001)
    const outside = smoothstep(U.home.z.mul(0.75), U.home.z, dh)
    const go = step(fract(U.time.mul(0.09).add(I.z.mul(7.31))), 0.4)
    const wander = vec2(sin(U.time.mul(0.31).add(I.z.mul(41))), cos(U.time.mul(0.27).add(I.z.mul(23))))
    const grazeV = toHome.div(dh).mul(outside).add(wander.mul(go.mul(float(1).sub(outside)))).mul(SPEED.graze)
    // Migrating: on to the next waypoint (each in its own lane of the column); at a closed gate, stop on the bank.
    const W0 = wpAt(S.x), Wp = wpAt(S.x.sub(1))
    const dir = normalize(W0.xy.sub(Wp.xy).add(vec2(1e-5, 0)))
    const W = W0.xy.add(vec2(dir.y.negate(), dir.x).mul(fract(I.z.mul(5.13)).sub(0.5).mul(LANE)))
    const toW = W.sub(p), dw = length(toW).max(0.001)
    const arrive = select(held(S), smoothstep(0.05, 0.7, dw), float(1))
    const desired = select(migrating, toW.div(dw).mul(vmax).mul(arrive), grazeV)
    const acc = desired.sub(v).mul(2.2).toVar()
    acc.addAssign(sep.mul(1.6))
    If(n.greaterThan(0), () => {
      acc.addAssign(ali.div(n).sub(v).mul(select(migrating, float(0.8), float(0.2))))
      acc.addAssign(coh.div(n).mul(select(migrating, float(0.5), float(0.12))))
    })
    const wall = float(1).sub(smoothstep(0, 0.22, F.z))
    acc.addAssign(normalize(grad.add(vec2(1e-5, 0))).mul(wall.mul(wall).mul(3)))
    acc.addAssign(fd.div(fl).mul(fearK.mul(4)))
    Loop(REP_MAX, ({ i: k }: { i: Node }) => {
      const R = reps.element(k)
      const d = p.sub(R.xy), l = length(d).max(0.001), reach = R.z.add(I.y).add(0.08)
      If(l.lessThan(reach).and(R.w.greaterThan(0)), () => { acc.addAssign(d.div(l).mul(float(1).sub(l.div(reach)).mul(R.w.mul(3)))) })
    })
    acc.addAssign(ld.div(ll).mul(laneW.mul(U.laneK.y.mul(3))))
    const nv = v.add(acc.mul(U.dt)).toVar()
    If(migrating.not().and(go.lessThan(0.5)).and(fearK.lessThan(0.05)).and(laneW.lessThan(0.01)), () => { nv.mulAssign(exp(U.dt.mul(-3))) })
    const sp = length(nv)
    If(sp.greaterThan(vmax), () => { nv.mulAssign(vmax.div(sp)) })
    const push = sep.mul(SEP.push).toVar()
    const pl = length(push)
    If(pl.greaterThan(SEP.max), () => { push.mulAssign(float(SEP.max).div(pl)) })
    next.element(i).assign(vec4(nv, push))
  })().compute(N)

  const move = Fn(() => {
    const i = instanceIndex
    If(i.greaterThanEqual(uint(N)), () => { Return() })
    const I = info.element(i)
    If(on(I).not(), () => { Return() })
    const P = pos.element(i), V = vel.element(i)
    const Nx = next.element(i)
    const v = Nx.xy.toVar()
    const p0 = P.xz
    const p1 = p0.add(v.add(Nx.zw).mul(U.dt)).toVar()
    If(at(p1).z.lessThan(0.01), () => { p1.assign(p0) })
    // The jeep is solid: a step that ends inside its box (grown by the animal's body) ends on the box's nearer side.
    If(U.jeep.w.greaterThan(0.5), () => {
      const cs = cos(U.jeep.z), sn = sin(U.jeep.z), jd = p1.sub(U.jeep.xy)
      const lx = jd.x.mul(cs).sub(jd.y.mul(sn)), lz = jd.x.mul(sn).add(jd.y.mul(cs))
      const reach = mix(U.jeepHalf.z, U.jeepHalf.w, I.x).add(0.02)
      const ex = U.jeepHalf.x.add(reach), ez = U.jeepHalf.y.add(reach)
      If(abs(lx).lessThan(ex).and(abs(lz).lessThan(ez)), () => {
        const side = ex.sub(abs(lx)).lessThan(ez.sub(abs(lz)))
        const nx = select(side, select(lx.lessThan(0), ex.negate(), ex), lx), nz = select(side, lz, select(lz.lessThan(0), ez.negate(), ez))
        p1.assign(U.jeep.xy.add(vec2(nx.mul(cs).add(nz.mul(sn)), nz.mul(cs).sub(nx.mul(sn)))))
      })
    })
    const F = at(p1)
    const sp = length(v)
    const dh = atan(v.x, v.y).sub(P.w)
    const head = P.w.add(atan(sin(dh), cos(dh)).mul(float(1).sub(exp(U.dt.mul(-6)))).mul(step(0.012, sp)))
    const rate = min(sp.div(mix(float(STRIDE.wildebeest), float(STRIDE.gazelle), I.x)), 2.4)
    const phase = fract(V.z.add(rate.mul(U.dt)))
    const speed = mix(V.w, sp, float(1).sub(exp(U.dt.mul(-5))))
    const s = st.element(i).toVar()
    // Joins the lap at its own moment of the release spread.
    If(s.y.lessThan(0.5).and(s.z.lessThan(U.lap)).and(U.time.greaterThan(U.lapStart.add(fract(I.z.mul(7.77)).mul(U.span)))), () => {
      s.assign(vec4(0, 1, U.lap, 0))
    })
    If(s.y.greaterThan(0.5), () => {
      const W = wpAt(s.x), dW = length(W.xy.sub(p1))
      const passed = length(wpAt(s.x.add(1)).xy.sub(p1)).lessThan(dW.sub(0.05)).and(s.x.lessThan(nWp - 1.5))
      If(held(s).not().and(dW.lessThan(0.45).or(passed)), () => { s.assign(vec4(s.x.add(1), s.y, s.z, s.w)) })
      // Home again (anywhere in the pasture): grazing until the next lap.
      const home = s.x.greaterThan(nWp - 1.5).and(length(U.home.xy.sub(p1)).lessThan(GRAZE_R * 0.9))
      If(s.x.greaterThan(nWp - 0.5).or(home), () => { s.assign(vec4(0, 0, s.z, 0)) })
    })
    pos.element(i).assign(vec4(p1.x, F.x, p1.y, head))
    vel.element(i).assign(vec4(v, phase, speed))
    st.element(i).assign(s)
  })().compute(N)

  const snap = { pos: new Float32Array(a.pos), st: new Float32Array(a.st) }
  let pending = false
  return {
    gpu: true, N, pos: snap.pos, st: snap.st,
    async warm() {
      U.dt.value = 0
      await gl.computeAsync([steer, move])
    },
    step(c) {
      U.dt.value = c.dt; U.time.value = c.time; U.lap.value = c.lap; U.lapStart.value = c.lapStart; U.span.value = c.span; U.lite.value = c.lite
      U.gates.value.set(...c.gates)
      U.fear.value.set(...c.fear)
      U.jeep.value.set(...c.jeep)
      U.jeepHalf.value.set(...c.jeepHalf)
      U.laneA.value.set(c.lane[0], c.lane[1], c.lane[2], c.lane[3])
      U.laneK.value.set(c.lane[4], c.lane[5])
      for (let k = 0; k < REP_MAX; k++) repVals[k].fromArray(c.reps, k * 4)
      gl.compute([steer, move])
    },
    sync() {
      if (pending) return
      pending = true
      Promise.all([gl.getArrayBufferAsync(posA), gl.getArrayBufferAsync(stA)]).then(([p, s]) => {
        snap.pos.set(new Float32Array(p).subarray(0, N * 4))
        snap.st.set(new Float32Array(s).subarray(0, N * 4))
      }).catch(() => {}).finally(() => { pending = false })
    },
    agent(_kind, offset) {
      return () => {
        const k = instanceIndex.add(uint(offset))
        return {
          pos: storage(posA, 'vec4', N).toReadOnly().element(k),
          vel: storage(velA, 'vec4', N).toReadOnly().element(k),
          info: storage(infoA, 'vec4', N).toReadOnly().element(k),
        }
      }
    },
    dispose() {},
  }
}

/** WebGL2: the same rules on the CPU for a small flock; its arrays feed the instanced attributes directly. */
export function cpuSim(f: Field, r: RouteData, a: ReturnType<typeof seedAgents>): Sim & { attrs: Record<Kind, Record<'iPos' | 'iVel' | 'iInfo', THREE.InstancedBufferAttribute>> } {
  const N = a.N, { info, pos, vel, st } = a
  const next = new Float32Array(N * 4)
  const nWp = r.points.length
  const nw = info.reduce((s, _, k) => (k % 4 === 0 && info[k] === 0 ? s + 1 : s), 0)
  const view = (arr: Float32Array, kind: Kind) => new THREE.InstancedBufferAttribute(kind === 'wildebeest' ? arr.subarray(0, nw * 4) : arr.subarray(nw * 4), 4)
  const attrs = Object.fromEntries(KINDS.map(k => [k, { iPos: view(pos, k), iVel: view(vel, k), iInfo: view(info, k) }])) as Record<Kind, Record<'iPos' | 'iVel' | 'iInfo', THREE.InstancedBufferAttribute>>
  const ss = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }
  const fract = (x: number) => x - Math.floor(x)
  const held = (k: number, c: Control) => st[k + 1] > 0.5 && ((st[k] === c.gates[0] && c.gates[2] < 0.5) || (st[k] === c.gates[1] && c.gates[3] < 0.5))
  const wp = (x: number) => r.points[Math.min(Math.max(Math.floor(x), 0), nWp - 1)]
  return {
    gpu: false, N, pos, st, attrs,
    step(c) {
      const dt = c.dt
      for (let i = 0; i < N; i++) {
        const k = i * 4, px = pos[k], pz = pos[k + 2], vx = vel[k], vz = vel[k + 1], body = info[k + 1], seed = info[k + 2]
        let sx = 0, sz = 0, ax = 0, az = 0, cx = 0, cz = 0, n = 0
        const fx = Math.sin(pos[k + 3]), fz = Math.cos(pos[k + 3])
        for (let j = 0; j < N; j++) {
          if (j === i) continue
          const q = j * 4, dx = pos[q] - px, dz = pos[q + 2] - pz, d2 = dx * dx + dz * dz
          if (d2 >= NEIGH * NEIGH) continue
          n++; cx += dx; cz += dz; ax += vel[q]; az += vel[q + 1]
          const rr = Math.max(0.001, Math.sqrt(d2)), reach = (body + info[q + 1]) * 1.5
          const al = dx * fx + dz * fz, re = Math.sqrt(Math.max(0, d2 - al * al) + al * al * SEP.along * SEP.along)
          if (re < reach) { const w = (1 - re / reach) ** 2; sx -= (dx / rr) * w; sz -= (dz / rr) * w }
        }
        const F = sampleField(f, px, pz)
        const gx = sampleField(f, px + CELL, pz).dist - sampleField(f, px - CELL, pz).dist
        const gz = sampleField(f, px, pz + CELL).dist - sampleField(f, px, pz - CELL).dist
        const water = F.depth > 0.03, migrating = st[k + 1] > 0.5
        const kSpec = info[k] > 0.5 ? SPEED.gazelleK : 1
        const fdx = px - c.fear[0], fdz = pz - c.fear[1], fl = Math.max(0.001, Math.hypot(fdx, fdz))
        const fearK = c.fear[3] * (1 - ss(c.fear[2] * 0.4, c.fear[2], fl))
        const base = (migrating ? SPEED.trek : SPEED.graze) * (water ? SPEED.waterK : 1)
        // The jeep's lane (as on the GPU).
        const la = c.lane, lbx = la[2] - la[0], lbz = la[3] - la[1]
        const tt = Math.min(1, Math.max(0, ((px - la[0]) * lbx + (pz - la[1]) * lbz) / Math.max(1e-6, lbx * lbx + lbz * lbz)))
        const ldx = px - la[0] - lbx * tt, ldz = pz - la[1] - lbz * tt, ll = Math.max(0.001, Math.hypot(ldx, ldz))
        const laneW = la[5] > 0 ? Math.max(0, 1 - ll / la[4]) : 0
        const vmax = Math.max((base + (SPEED.flee - base) * fearK) * kSpec, laneW * SPEED.trek * 1.3)
        let dx: number, dz: number
        const go = fract(c.time * 0.09 + seed * 7.31) < 0.4 ? 1 : 0
        if (migrating) {
          const W0 = wp(st[k]), Wp = wp(st[k] - 1), ex = W0.x - Wp.x + 1e-5, ez = W0.y - Wp.y, el = Math.hypot(ex, ez)
          const lane = (fract(seed * 5.13) - 0.5) * LANE
          const W = { x: W0.x - (ez / el) * lane, y: W0.y + (ex / el) * lane }
          const tx = W.x - px, tz = W.y - pz, dw = Math.max(0.001, Math.hypot(tx, tz))
          const arrive = held(k, c) ? ss(0.05, 0.7, dw) : 1
          dx = (tx / dw) * vmax * arrive; dz = (tz / dw) * vmax * arrive
        } else {
          const hx = r.home.x - px, hz = r.home.y - pz, dh = Math.max(0.001, Math.hypot(hx, hz)), out = ss(GRAZE_R * 0.75, GRAZE_R, dh)
          const wx = Math.sin(c.time * 0.31 + seed * 41), wz = Math.cos(c.time * 0.27 + seed * 23)
          dx = ((hx / dh) * out + wx * go * (1 - out)) * SPEED.graze; dz = ((hz / dh) * out + wz * go * (1 - out)) * SPEED.graze
        }
        let accx = (dx - vx) * 2.2 + sx * 1.6, accz = (dz - vz) * 2.2 + sz * 1.6
        if (n > 0) {
          const ka = migrating ? 0.8 : 0.2, kc = migrating ? 0.5 : 0.12
          accx += (ax / n - vx) * ka + (cx / n) * kc; accz += (az / n - vz) * ka + (cz / n) * kc
        }
        const wall = (1 - ss(0, 0.22, F.dist)) ** 2 * 3, gl = Math.hypot(gx + 1e-5, gz) || 1
        accx += ((gx + 1e-5) / gl) * wall + (fdx / fl) * fearK * 4; accz += (gz / gl) * wall + (fdz / fl) * fearK * 4
        for (let m = 0; m < REP_MAX; m++) {
          const R = m * 4
          if (c.reps[R + 3] <= 0) continue
          const ddx = px - c.reps[R], ddz = pz - c.reps[R + 1], l = Math.max(0.001, Math.hypot(ddx, ddz)), reach = c.reps[R + 2] + body + 0.08
          if (l < reach) { const w = (1 - l / reach) * c.reps[R + 3] * 3; accx += (ddx / l) * w; accz += (ddz / l) * w }
        }
        if (laneW > 0) { const w = laneW * la[5] * 3; accx += (ldx / ll) * w; accz += (ldz / ll) * w }
        let nx = vx + accx * dt, nz = vz + accz * dt
        if (!migrating && !go && fearK < 0.05 && laneW < 0.01) { const d = Math.exp(-3 * dt); nx *= d; nz *= d }
        const sp = Math.hypot(nx, nz)
        if (sp > vmax) { nx *= vmax / sp; nz *= vmax / sp }
        let ux = sx * SEP.push, uz = sz * SEP.push
        const ul = Math.hypot(ux, uz)
        if (ul > SEP.max) { ux *= SEP.max / ul; uz *= SEP.max / ul }
        next.set([nx, nz, ux, uz], i * 4)
      }
      for (let i = 0; i < N; i++) {
        const k = i * 4, vx = next[k], vz = next[k + 1]
        let px = pos[k] + (vx + next[k + 2]) * dt, pz = pos[k + 2] + (vz + next[k + 3]) * dt
        if (sampleField(f, px, pz).dist < 0.01) { px = pos[k]; pz = pos[k + 2] }
        // The jeep is solid (as on the GPU): out of its box, grown by the body, on the nearer side.
        if (c.jeep[3] > 0.5) {
          const cs = Math.cos(c.jeep[2]), sn = Math.sin(c.jeep[2]), jx = px - c.jeep[0], jz = pz - c.jeep[1]
          let lx = jx * cs - jz * sn, lz = jx * sn + jz * cs
          const reach = (info[k] > 0.5 ? c.jeepHalf[3] : c.jeepHalf[2]) + 0.02
          const ex = c.jeepHalf[0] + reach, ez = c.jeepHalf[1] + reach
          if (Math.abs(lx) < ex && Math.abs(lz) < ez) {
            if (ex - Math.abs(lx) < ez - Math.abs(lz)) lx = lx < 0 ? -ex : ex; else lz = lz < 0 ? -ez : ez
            px = c.jeep[0] + lx * cs + lz * sn; pz = c.jeep[1] + lz * cs - lx * sn
          }
        }
        const sp = Math.hypot(vx, vz)
        if (sp > 0.012) { const d = Math.atan2(vx, vz) - pos[k + 3]; pos[k + 3] += Math.atan2(Math.sin(d), Math.cos(d)) * (1 - Math.exp(-6 * dt)) }
        const stride = info[k] > 0.5 ? STRIDE.gazelle : STRIDE.wildebeest
        vel[k] = vx; vel[k + 1] = vz
        vel[k + 2] = fract(vel[k + 2] + Math.min(sp / stride, 2.4) * dt)
        vel[k + 3] += (sp - vel[k + 3]) * (1 - Math.exp(-5 * dt))
        pos[k] = px; pos[k + 1] = sampleField(f, px, pz).h; pos[k + 2] = pz
        if (st[k + 1] < 0.5 && st[k + 2] < c.lap && c.time > c.lapStart + fract(info[k + 2] * 7.77) * c.span) { st[k] = 0; st[k + 1] = 1; st[k + 2] = c.lap }
        if (st[k + 1] > 0.5) {
          const W = wp(st[k]), dW = Math.hypot(W.x - px, W.y - pz), Wn = wp(st[k] + 1)
          const passed = Math.hypot(Wn.x - px, Wn.y - pz) < dW - 0.05 && st[k] < nWp - 1.5
          if (!held(k, c) && (dW < 0.45 || passed)) st[k] += 1
          const home = st[k] > nWp - 1.5 && Math.hypot(r.home.x - px, r.home.y - pz) < GRAZE_R * 0.9
          if (st[k] > nWp - 0.5 || home) { st[k] = 0; st[k + 1] = 0 }
        }
      }
      for (const kind of KINDS) { attrs[kind].iPos.needsUpdate = true; attrs[kind].iVel.needsUpdate = true }
    },
    sync() {},
    agent() { return () => ({ pos: attribute('iPos', 'vec4'), vel: attribute('iVel', 'vec4'), info: attribute('iInfo', 'vec4') }) },
    dispose() {},
  }
}
