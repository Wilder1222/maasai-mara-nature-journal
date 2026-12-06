// In-page monitor of the jeep against the animals (installed by the collide and herd checks): every 4th frame, every
// animal and P2 creature within 2.5 units of the jeep has its skinned vertices tested against the jeep's box (from its
// meshes, in the jeep's own frame); the migration herd's animals by their centres, once the jeep has stood still
// for 10 checks (the GPU positions on the CPU are up to 0.4 s old).
export function installJeepMonitor(page) {
  return page.evaluate(() => {
    const sc = window.__mara.scene(), jeep = sc.getObjectByName('jeep_root')
    const V = jeep.position.constructor
    jeep.updateWorldMatrix(true, true)
    const inv = jeep.matrixWorld.clone().invert(), v = new V()
    const lo = new V(Infinity, Infinity, Infinity), hi = new V(-Infinity, -Infinity, -Infinity)
    jeep.traverse(o => {
      if (!o.isMesh || o.material?.transparent || !o.visible) return
      for (let q = o; q && q !== jeep; q = q.parent) if (/^extra_/.test(q.name)) return
      const P = o.geometry.getAttribute('position'), m = inv.clone().multiply(o.matrixWorld)
      for (let i = 0; i < P.count; i++) { v.fromBufferAttribute(P, i).applyMatrix4(m); lo.min(v); hi.max(v) }
    })
    const C = { samples: 0, hits: {}, herd: { samples: 0, inside: 0 }, tag: '', still: 0, last: null }
    window.__col = C
    let list = null, n = 0
    const jp = new V(), hp = new V()
    const tick = () => {
      requestAnimationFrame(tick)
      if (++n % 4) return
      list ??= (() => { const out = []; sc.traverse(o => { if (/^animal_[a-z]+(_\d+)?$/.test(o.name) || /^extra_(gazelle|crocodile)/.test(o.name)) out.push(o) }); return out })()
      jeep.updateWorldMatrix(true, false)
      jeep.getWorldPosition(jp)
      C.samples++
      const inv2 = jeep.matrixWorld.clone().invert()
      for (const a of list) {
        if (!a.visible) continue
        a.getWorldPosition(hp)
        if (Math.hypot(hp.x - jp.x, hp.z - jp.z) > 2.5) continue
        let inside = 0
        a.updateWorldMatrix(true, true)
        a.traverse(o => {
          if ((!o.isSkinnedMesh && !o.isMesh) || !o.visible) return
          const P = o.geometry.getAttribute('position'), m = inv2.clone().multiply(o.matrixWorld)
          const step = P.count > 4000 ? 2 : 1
          for (let i = 0; i < P.count; i += step) {
            if (o.isSkinnedMesh) o.getVertexPosition(i, v); else v.fromBufferAttribute(P, i)
            v.applyMatrix4(m)
            if (v.x > lo.x && v.x < hi.x && v.y > lo.y && v.y < hi.y && v.z > lo.z && v.z < hi.z) inside += step
          }
        })
        if (inside) { const h = C.hits[a.name] ??= { frames: 0, worst: 0, at: [] }; h.frames++; h.worst = Math.max(h.worst, inside); if (!h.at.includes(C.tag)) h.at.push(C.tag) }
      }
      C.still = C.last && Math.hypot(jp.x - C.last[0], jp.z - C.last[1]) < 1e-4 ? C.still + 1 : 0
      C.last = [jp.x, jp.z]
      const hd = window.__mara.herdDump?.()
      if (hd?.pos?.length && C.still > 10) {
        C.herd.samples++
        for (let i = 0; i < hd.pos.length; i += 4) {
          hp.set(hd.pos[i], jp.y + 0.2, hd.pos[i + 2]).applyMatrix4(inv2)
          if (hp.x > lo.x - 0.15 && hp.x < hi.x + 0.15 && hp.z > lo.z - 0.15 && hp.z < hi.z + 0.15) C.herd.inside++
        }
      }
    }
    tick()
  })
}

export const monitorTag = (page, tag) => page.evaluate(t => { window.__col.tag = t }, tag)
export const monitorResult = page => page.evaluate(() => { const C = window.__col; return { samples: C.samples, hits: C.hits, herd: C.herd } })
