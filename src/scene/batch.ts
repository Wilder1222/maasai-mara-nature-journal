import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

/** Objects that move, change or take clicks keep their own meshes. */
const LIVE = /^(ground|road|path|tree|water|grass|fire|trap|route|jeep|herd|poi|stop|perch)(_|$)/i

export interface BatchReport { meshes: number; batches: number; triangles: number }

/** Float, non-interleaved copy of a geometry (exported meshes are quantised and often interleaved). */
function toFloat(src: THREE.BufferGeometry) {
  const g = new THREE.BufferGeometry()
  for (const [name, attr] of Object.entries(src.attributes)) {
    const a = attr as THREE.BufferAttribute
    const k = a.itemSize, n = a.count
    const out = new Float32Array(n * k)
    const get = [a.getX, a.getY, a.getZ, a.getW]
    for (let i = 0; i < n; i++) for (let c = 0; c < k; c++) out[i * k + c] = get[c].call(a, i)
    g.setAttribute(name, new THREE.BufferAttribute(out, k))
  }
  const index = src.index
  if (index) {
    const ids = new Uint32Array(index.count)
    for (let i = 0; i < index.count; i++) ids[i] = index.getX(i)
    g.setIndex(new THREE.BufferAttribute(ids, 1))
  } else {
    g.setIndex(new THREE.BufferAttribute(Uint32Array.from({ length: src.getAttribute('position').count }, (_, i) => i), 1))
  }
  return g
}

function tileOf(o: THREE.Object3D) {
  for (let it: THREE.Object3D | null = o; it; it = it.parent) {
    const m = /^tile_([a-z]+)/i.exec(it.name)
    if (m) return m[1].toLowerCase()
  }
  return 'board'
}

/**
 * Static batching: the diorama's decoration (SM_* rocks, kopje boulders, scrub, termite mounds,
 * signs, camp, mountain) is merged per tile and material into one mesh each, with the transforms
 * baked in. That removes over a hundred draw calls from both the main and the shadow pass. Each
 * tile keeps its own batches, so tiles out of view are still culled. Ground, roads, hazards
 * (trees, water, fire, traps), the jeep and hidden objects stay as they are.
 * `prepare` runs on every part in its own object space before the merge (per-part attributes).
 * Scrub twigs sit inside the leaf hulls, so their batches do not cast shadows.
 */
export function batchStatics(root: THREE.Object3D, prepare?: (geometry: THREE.BufferGeometry, material: THREE.Material) => void): BatchReport {
  root.updateMatrixWorld(true)
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert()
  const groups = new Map<string, THREE.Mesh[]>()
  root.traverse(o => {
    const m = o as THREE.Mesh
    if (!m.isMesh || Array.isArray(m.material) || (m.material as THREE.Material).transparent) return
    let decoration = false
    for (let it: THREE.Object3D | null = m; it && it !== root; it = it.parent) {
      if (!it.visible || LIVE.test(it.name)) return
      if (/^SM_/i.test(it.name)) decoration = true
    }
    if (!decoration || (m as unknown as THREE.InstancedMesh).isInstancedMesh) return
    const attrs = Object.entries(m.geometry.attributes).map(([k, a]) => `${k}${a.itemSize}`).sort().join(',')
    const key = `${tileOf(m)}|${(m.material as THREE.Material).uuid}|${attrs}`
    groups.set(key, [...(groups.get(key) ?? []), m])
  })

  const report: BatchReport = { meshes: 0, batches: 0, triangles: 0 }
  const rel = new THREE.Matrix4()
  for (const [key, parts] of groups) {
    if (parts.length < 2) continue
    const material = parts[0].material as THREE.Material
    const geos = parts.map(m => {
      const g = toFloat(m.geometry)
      prepare?.(g, material)
      return g.applyMatrix4(rel.multiplyMatrices(toRoot, m.matrixWorld))
    })
    const merged = mergeGeometries(geos, false)
    if (!merged) continue
    merged.computeBoundingBox()
    merged.computeBoundingSphere()
    const batch = new THREE.Mesh(merged, material)
    batch.name = `batch_${key.split('|')[0]}_${material.name}`
    batch.castShadow = parts.some(m => m.castShadow) && !parts.every(m => /_Twigs/i.test(m.name))
    batch.receiveShadow = parts.some(m => m.receiveShadow)
    batch.userData.batchOf = parts.length
    root.add(batch)
    parts.forEach(m => m.removeFromParent())
    report.meshes += parts.length
    report.batches++
    report.triangles += merged.index!.count / 3
  }
  return report
}
