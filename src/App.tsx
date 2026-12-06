import { Suspense, useEffect } from 'react'
import { Canvas } from '@react-three/fiber'
import * as THREE from 'three/webgpu'
import { Experience } from './scene/Experience'
import { TopBar, ViewDock, Toast, Veil } from './ui/Hud'
import { GuideRail } from './ui/Guide'
import { InfoCard } from './ui/InfoCard'
import { Passport, Quiz } from './ui/Modals'
import { Album } from './ui/Album'
import { PhotoOverlay } from './ui/PhotoMode'
import { countPhotos } from './data/album'
import { useGame } from './store/game'
import { sfx } from './audio/sound'
import { LOOK } from './scene/look'
import { ktx2Loader } from './scene/runtime'

/**
 * three.js WebGPURenderer: WebGPU where the browser has it, otherwise its WebGL2 backend
 * (?renderer=webgl forces that). Anti-aliasing is done in PostFX (SMAA), so MSAA stays off.
 * ?perf turns on GPU timestamp queries (read with window.__mara.perf() together with ?debug).
 */
async function createRenderer(defaults: { canvas: unknown }) {
  const q = new URLSearchParams(location.search)
  const renderer = new THREE.WebGPURenderer({
    canvas: defaults.canvas as HTMLCanvasElement,
    antialias: false,
    powerPreference: 'high-performance',
    forceWebGL: q.get('renderer') === 'webgl',
    trackTimestamp: q.has('perf'),
  })
  await renderer.init()
  // Which GPU block formats the KTX2 textures may be transcoded to (needs the initialised backend).
  ktx2Loader.detectSupport(renderer)
  return renderer
}

export default function App() {
  const modal = useGame(s => s.modal)
  const photo = useGame(s => s.photo)
  useEffect(() => { countPhotos().then(n => useGame.getState().setAlbumCount(n)) }, [])
  // Browsers allow sound only after the visitor's first click, tap or key press: the sound starts there.
  useEffect(() => {
    const key = () => sfx.unlock()
    window.addEventListener('keydown', key, { once: true })
    return () => window.removeEventListener('keydown', key)
  }, [])
  return <main className="relative w-full h-full" onPointerDown={() => sfx.unlock()}>
    <Canvas
      shadows
      dpr={[1, 1.75]}
      camera={{ fov: 32, near: 0.1, far: 400, position: [-15.5, 15.5, 22.5] }}
      gl={createRenderer}
      onCreated={({ gl }) => {
        gl.toneMapping = LOOK.toneMapping
        gl.toneMappingExposure = LOOK.exposure
        gl.shadowMap.type = THREE.PCFSoftShadowMap
      }}
    >
      <Suspense fallback={null}><Experience /></Suspense>
    </Canvas>
    <div className="absolute inset-0 pointer-events-none z-30">
      {/* The photo mode puts the HUD away: only its viewfinder is over the frame. */}
      {photo ? <PhotoOverlay /> : <>
        <TopBar />
        <GuideRail />
        <InfoCard />
        <ViewDock />
        <Toast />
      </>}
      {modal === 'passport' && <Passport />}
      {modal === 'quiz' && <Quiz />}
      {modal === 'album' && <Album />}
      <Veil />
    </div>
  </main>
}
