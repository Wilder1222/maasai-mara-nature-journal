import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { flameMaterial } from './gpu/materials'

/** Unit flame card: foot at the origin, 1 wide and 1 tall, facing +Z. */
const CARD = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0)
/** A few noise phases are enough: each seed is its own shader, so more seeds would compile more pipelines. */
const MATERIALS = [0.3, 2.1, 4.7].map(s => flameMaterial(s))
const at = new THREE.Vector3()

/**
 * One shader flame (gpu/materials.ts flameMaterial) that turns round its vertical axis to face the camera.
 * The card and its materials are shared by every fire, so unmounting a fire must not dispose them.
 */
export function FlameCard({ width, height, seed = 0, position }: { width: number; height: number; seed?: number; position?: [number, number, number] }) {
  const ref = useRef<THREE.Mesh>(null)
  useFrame(({ camera }) => {
    const m = ref.current
    if (!m) return
    m.getWorldPosition(at)
    m.lookAt(camera.position.x, at.y, camera.position.z)
  })
  return <mesh ref={ref} geometry={CARD} material={MATERIALS[seed % MATERIALS.length]} position={position} scale={[width, height, 1]}
    renderOrder={5} dispose={null} />
}
