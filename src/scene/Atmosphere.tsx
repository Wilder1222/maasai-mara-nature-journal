import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { MeshBasicNodeMaterial, PMREMGenerator, type WebGPURenderer } from 'three/webgpu'
import { atan, cross, dot, exp, float, mix, normalize, positionLocal, smoothstep, texture, time, uniform, vec2, vec3 } from 'three/tsl'
import { useGame } from '../store/game'
import { FLAME, WEATHER, WIND } from './gpu/materials'
import { grainTexture } from './gpu/noise'
import { useQuality } from './quality'
import { LOOK, NIGHT_LIGHTS } from './look'
import { FlameCard } from './Flames'
import { applyWeather, lampsOn, lookAt, newSkyLook } from './daylight'

/**
 * The sky and the weather as other components read them each frame (Jeep lamps, campfire, particles):
 *   shown  the hour on the sun track now (it travels to the chosen hour)
 *   lamps  0..1, jeep headlights and the bright campfire (dusk to dawn, and in the rain)
 *   rain, wet, dust, flies  the eased weather (also in WEATHER's uniforms for the shaders)
 */
export const SKY = { shown: 6.5, lamps: 0, rain: 0, wet: 0, dust: 0, flies: 0 }

const BACKDROP = {
  top: uniform(new THREE.Color('#f3dcc0')),
  bottom: uniform(new THREE.Color('#ffe6be')),
  band: uniform(new THREE.Color('#ffe6be')),
  bandMix: uniform(0),
  scale: uniform(2),
}

/**
 * Backdrop sphere: the hour's gradient (bottom to top), a band of colour over the horizon after sunset, and at night
 * the Milky Way (plan 9.3, 马赛星夜): a soft band of light along a great circle tilted 25 deg across the sky, broken
 * by dark dust lanes and powdered with faint stars. The board floats in its sky: the orbit camera looks down on it,
 * so the backdrop it sees lies 10-50 deg below the horizon, and the band and the stars go down there too (from the
 * home view the band rises from the left edge to the top, behind the far corner of the board).
 */
function Backdrop() {
  const { geo, mat } = useMemo(() => {
    const geo = new THREE.SphereGeometry(120, 48, 24)
    const m = new MeshBasicNodeMaterial({ side: THREE.BackSide, fog: false, depthWrite: false })
    m.name = 'backdrop'
    const dir = normalize(positionLocal)
    const h = dir.y
    const grad = mix(BACKDROP.bottom, BACKDROP.top, smoothstep(-0.05, 0.75, h))
    const bandW = exp(h.sub(0.16).div(0.17).pow(2).negate())
    const sky = mix(grad, BACKDROP.band, bandW.mul(BACKDROP.bandMix)).mul(BACKDROP.scale)
    // Band basis: N its pole, A its highest point, B along it. The angle round the band wraps at its lowest point;
    // the texture repeats a whole number of times round it and is read at mip 0, so the wrap leaves no seam.
    const N = new THREE.Vector3(-0.125, 0.909, -0.398).normalize()
    const A = new THREE.Vector3(0, 1, 0).addScaledVector(N, -N.y).normalize()
    const B = new THREE.Vector3().crossVectors(N, A)
    const across = dot(dir, vec3(N.x, N.y, N.z))
    const along = atan(dot(dir, vec3(B.x, B.y, B.z)), dot(dir, vec3(A.x, A.y, A.z))).div(Math.PI * 2)
    const g = grainTexture()
    const clouds = texture(g, vec2(along.mul(6), across.mul(2.2))).level(float(0))
    const lanes = smoothstep(0.38, 0.7, clouds.r).mul(0.75).add(0.25).mul(float(1).sub(smoothstep(0.52, 0.66, clouds.g).mul(0.6)))
    // A band about 15 deg wide with a faint wider glow.
    const core = exp(across.mul(across).mul(-55)).mul(0.8).add(exp(across.mul(across).mul(-14)).mul(0.2))
    // Star dust in the band: the same scale along and across it (94 ~ 2 pi x 15), only the brightest specks.
    const specks = texture(g, vec2(along.mul(94), across.mul(15))).level(float(0)).b.pow(3).mul(exp(across.mul(across).mul(-40)))
    const twinkle = float(0.85).add(time.mul(1.7).sin().mul(0.15))
    const above = smoothstep(-0.85, -0.55, h)
    const milky = vec3(0.5, 0.56, 0.82).mul(core.mul(lanes).mul(0.16)).add(vec3(0.9, 0.92, 1.0).mul(specks.mul(0.3).mul(twinkle)))
    m.colorNode = sky.add(milky.mul(above).mul(WEATHER.stars))
    return { geo, mat: m }
  }, [])
  useEffect(() => () => { geo.dispose(); mat.dispose() }, [geo, mat])
  return <mesh geometry={geo} material={mat} renderOrder={-10} />
}

/**
 * Stars as tiny instanced meshes (WebGPU draws points one pixel wide): always there, faded with the night. Like the
 * Milky Way they reach 45 deg below the horizon, where the orbit camera sees the sky; each has its own brightness.
 */
function Stars() {
  // Built whole before it is first drawn, so its pipeline is made with the per-star colours.
  const mesh = useMemo(() => {
    const n = 1600
    // About 2.5 px across at 100 units, like the old 0.55-unit points.
    const geo = new THREE.IcosahedronGeometry(0.09, 0)
    const mat = new THREE.MeshBasicMaterial({ color: '#fff4d8', fog: false, transparent: true, opacity: 0, depthWrite: false })
    const m = new THREE.InstancedMesh(geo, mat, n)
    m.name = 'stars'
    m.frustumCulled = false
    m.visible = false
    m.raycast = () => {}
    const o = new THREE.Object3D()
    const c = new THREE.Color()
    let s = 7
    const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 }
    for (let i = 0; i < n; i++) {
      const u = -0.72 + 1.7 * rnd(), a = rnd() * Math.PI * 2, r = 100
      o.position.set(r * Math.sqrt(1 - u * u) * Math.cos(a), r * u, r * Math.sqrt(1 - u * u) * Math.sin(a))
      // Most stars faint and small, a few bright ones.
      const b = rnd()
      o.scale.setScalar(0.45 + 0.9 * b * b)
      o.updateMatrix()
      m.setMatrixAt(i, o.matrix)
      m.setColorAt(i, c.setScalar(0.35 + 0.65 * b))
    }
    return m
  }, [])
  useFrame(({ clock }) => {
    const k = WEATHER.stars.value
    ;(mesh.material as THREE.MeshBasicMaterial).opacity = k * (0.75 + 0.2 * Math.sin(clock.elapsedTime * 1.3))
    mesh.visible = k > 0.01
  })
  useEffect(() => () => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); mesh.dispose() }, [mesh])
  return <primitive object={mesh} />
}

function Campfire({ at }: { at: THREE.Vector3 }) {
  const light = useRef<THREE.PointLight>(null)
  const flames = useRef<THREE.Group>(null)
  useFrame(({ clock }) => {
    const t = clock.elapsedTime
    // Brighter after dusk; a shower damps it a little.
    if (light.current) light.current.intensity = (1.4 + 3.6 * SKY.lamps) * (1 - 0.3 * SKY.rain) * (1 + 0.12 * Math.sin(t * 13) + 0.08 * Math.sin(t * 7.3))
    flames.current?.children.forEach((c, i) => { c.scale.set(1, 0.85 + 0.22 * Math.sin(t * (7 + i * 2.3) + i), 1) })
  })
  // Shader flames (Flames.tsx) on the ash mound that closes the hearth of the Hyper3D campfire.
  return <group position={at}>
    <group ref={flames} position-y={0.02}>
      <group><FlameCard width={0.36} height={0.58} seed={0} /></group>
      <group position={[0.06, 0, 0.035]}><FlameCard width={0.2} height={0.34} seed={1} /></group>
      <group position={[-0.06, 0, -0.03]}><FlameCard width={0.18} height={0.3} seed={2} /></group>
    </group>
    <pointLight ref={light} position-y={0.7} color="#ff9440" distance={3.2} decay={1.6} />
  </group>
}

/**
 * Lights, fog, backdrop and the shaders' weather uniforms, from the hour on the 24 h sun track (plan 9.3) and the
 * weather. The hour shown travels to the chosen one along the track, so a preset click sweeps the sun across the
 * sky through sunset or sunrise. Rain and dust ease in over a few seconds; the ground soaks in about 8 s of rain
 * and dries within 30 s after it stops.
 */
export function Atmosphere({ campfire }: { campfire: THREE.Vector3 | null }) {
  const { scene, gl } = useThree()
  const sun = useRef<THREE.DirectionalLight>(null)
  const hemi = useRef<THREE.HemisphereLight>(null)
  const fill = useRef<THREE.DirectionalLight>(null)
  const look = useMemo(() => newSkyLook(), [])
  // First values for the lights; every frame sets them after that.
  const first = useMemo(() => {
    const l = lookAt(useGame.getState().hour, newSkyLook())
    SKY.shown = useGame.getState().hour
    return l
  }, [])

  useEffect(() => {
    const pmrem = new PMREMGenerator(gl as unknown as WebGPURenderer)
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environment = env
    return () => { scene.environment = null; env.dispose(); pmrem.dispose() }
  }, [gl, scene])

  // One fog for the session: its colour and range change in place (a new fog object would rebuild materials).
  const fog = useMemo(() => new THREE.Fog(first.fog, 45, 120), [first])
  useEffect(() => {
    scene.fog = fog
    return () => { scene.fog = null }
  }, [scene, fog])

  // The sun's shadow map: every frame, or every 2nd frame in the 'lite' tier (it is a second render of every
  // caster). Debug: ?debug&shadowrate=N.
  const lite = useQuality(s => s.quality === 'lite')
  const shadowRate = useMemo(() => {
    const q = new URLSearchParams(location.search)
    return q.has('debug') && q.get('shadowrate') ? Math.max(1, Number(q.get('shadowrate'))) : lite ? 2 : 1
  }, [lite])
  const frame = useRef(0)
  useFrame(() => {
    const s = sun.current?.shadow
    if (!s) return
    s.autoUpdate = shadowRate <= 1
    if (shadowRate > 1 && frame.current++ % shadowRate === 0) s.needsUpdate = true
  })

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.1)
    const st = useGame.getState()
    // The sun travels to the chosen hour, the short way round the clock.
    let d = st.hour - SKY.shown
    if (d > 12) d -= 24
    if (d < -12) d += 24
    SKY.shown = (((SKY.shown + d * (1 - Math.exp(-dt * 3))) % 24) + 24) % 24
    if (Math.abs(d) < 1e-3) SKY.shown = st.hour
    const ease = (x: number, goal: number, rate: number) => x + (goal - x) * (1 - Math.exp(-dt * rate))
    SKY.rain = ease(SKY.rain, st.weather === 'rain' ? 1 : 0, 0.9)
    SKY.dust = ease(SKY.dust, st.weather === 'dust' ? 1 : 0, 0.7)
    SKY.flies = ease(SKY.flies, st.weather === 'fireflies' ? 1 : 0, 0.8)
    // Soaked after about 8 s of rain; dry 30 s after it stops (plan 9.3).
    SKY.wet = SKY.rain > 0.3 ? Math.min(1, SKY.wet + (dt / 8) * SKY.rain) : Math.max(0, SKY.wet - dt / 30)
    SKY.lamps = ease(SKY.lamps, lampsOn(SKY.shown) || st.weather === 'rain' ? 1 : 0, 2)

    const l = applyWeather(lookAt(SKY.shown, look), SKY.rain, SKY.dust)
    if (sun.current) {
      sun.current.color.copy(l.sun)
      sun.current.intensity = l.sunPower * LOOK.sun
      sun.current.position.copy(l.sunDir)
    }
    if (hemi.current) {
      hemi.current.color.copy(l.sky)
      hemi.current.groundColor.copy(l.ground)
      hemi.current.intensity = l.hemi * LOOK.hemi
    }
    if (fill.current) {
      fill.current.color.copy(l.fill)
      fill.current.intensity = l.fillPower * LOOK.fill
    }
    scene.environmentIntensity = l.env * LOOK.env
    fog.color.copy(l.fog)
    fog.near = l.fogNear
    fog.far = l.fogFar
    BACKDROP.top.value.copy(l.top)
    BACKDROP.bottom.value.copy(LOOK.backdropColor ? new THREE.Color(LOOK.backdropColor) : l.bottom)
    BACKDROP.band.value.copy(l.band)
    BACKDROP.bandMix.value = l.bandMix
    BACKDROP.scale.value = LOOK.backdrop * l.backdrop
    WIND.strength.value = l.wind
    FLAME.glow.value = l.flame
    // Embers glow whenever the campfire burns; windows, lamps and the burner only after dusk.
    for (const m of NIGHT_LIGHTS) m.emissiveIntensity = /fire/i.test(m.name) ? Math.max(l.lights, 0.7) : l.lights

    const W = WEATHER
    W.timeOfDay.value = SKY.shown
    W.rain.value = SKY.rain
    W.wetness.value = SKY.wet
    W.dust.value = SKY.dust
    W.stars.value = l.stars
    W.fireflies.value = SKY.flies * l.stars
    W.mist.value = l.mist
    // The particles' own light: the sun and the sky together, about 1 at noon.
    W.light.value = Math.min(1.2, (l.sunPower * 0.22 + l.hemi * 0.35) / 1.1)
    W.tint.value.copy(l.sun).lerp(l.sky, 0.5)
    // Wind for the particles (board units per second): the shared direction times the look's strength.
    W.windVec.value.copy(WIND.dir.value).multiplyScalar(0.45 * l.wind)
    W.windTravel.value.addScaledVector(W.windVec.value, dt)
  })

  return <>
    <Backdrop />
    <hemisphereLight ref={hemi} args={[first.sky, first.ground, first.hemi * LOOK.hemi]} />
    <directionalLight ref={sun} position={first.sunDir} color={first.sun} intensity={first.sunPower * LOOK.sun} castShadow
      shadow-mapSize={[2048, 2048]} shadow-camera-left={-14} shadow-camera-right={14} shadow-camera-top={14} shadow-camera-bottom={-14}
      shadow-camera-near={1} shadow-camera-far={70} shadow-bias={-0.0004} shadow-normalBias={0.03} />
    <directionalLight ref={fill} position={[-10, 6, 12]} color={first.fill} intensity={first.fillPower * LOOK.fill} />
    <Stars />
    {campfire && <Campfire at={campfire} />}
  </>
}
