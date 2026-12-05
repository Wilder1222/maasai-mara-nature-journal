import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three/webgpu'
import { Fn, abs, convertToTexture, float, length, luminance, mix, pass, renderOutput, screenUV, select, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { ao } from 'three/addons/tsl/display/GTAONode.js'
import { fxaa } from 'three/addons/tsl/display/FXAANode.js'
import { smaa } from 'three/addons/tsl/display/SMAANode.js'
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js'
import { LOOK } from './look'
import { useQuality } from './quality'
import { useGame } from '../store/game'

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL node graphs are typed loosely here */
type Node = any

const params = () => new URLSearchParams(location.search)

/** The scene pass's render target: pipelines are compiled for its formats before the scene shows. */
export const postTarget: { current: THREE.RenderTarget | null } = { current: null }

/**
 * Closed while render pipelines compile in the background. A frame drawn then would use pipelines
 * that do not exist yet, and three.js files the GPU errors under the error scopes of the pipelines
 * still compiling, which marks innocent objects as broken for good (they are never drawn again).
 */
export const renderGate = { open: true }

/**
 * Display-space grade after tone mapping. three.js AgX is the neutral base look; the reference art
 * (and the Blender render with AgX "Medium High Contrast") is warmer, more saturated and a little
 * more contrasty.
 */
const grade = Fn(([c]: [Node]) => {
  const l = luminance(c.rgb)
  const sat = mix(vec3(l), c.rgb, LOOK.sat)
  const graded = sat.sub(0.5).mul(LOOK.con).add(0.5).add(vec3(0.015, 0.0, -0.015))
  return vec4(graded.clamp(0, 1), 1)
})

/**
 * Plan 9.1 / 4.7 tilt-shift (the photo mode): a sharp band across the frame at `focus` (screen y, 0 at the top),
 * `band` high on each side of it, and a blur that grows above and below, as a real tilted lens makes the board look
 * like a miniature. `amount` eases the blur in and out. Set by src/scene/Photo.tsx.
 */
export const TILT = { focus: uniform(0.55), band: uniform(0.1), amount: uniform(0) }

/**
 * The tilt-shift stage: the finished frame, a Gaussian blur of it at half resolution and a second one of that at
 * quarter resolution (for the far ends), mixed by the distance from the focus band. A little more colour and a soft vignette for
 * the miniature look.
 */
function tiltShift(frame: Node) {
  // SMAA already draws into its own target: sample that rather than copy the frame once more.
  const sharp = (frame as any).getTextureNode?.() ?? convertToTexture(frame)
  // r181 takes `resolutionScale` (the bundled types still say `resolution`).
  const soft = gaussianBlur(sharp, TILT.amount.mul(1.6), 4, { resolutionScale: 0.5 } as any)
  // The far blur at quarter resolution: the same reach (sigma 4 x 2.4 x 4 = 6 x 3.2 x 2 full-resolution px) for a
  // quarter of the pixels and fewer taps.
  // Fed the first blur's own texture: passing the node itself would copy it into one more full-size target first.
  const softer = gaussianBlur((soft as any).getTextureNode(), TILT.amount.mul(2.4), 4, { resolutionScale: 0.25 } as any)
  const d = abs(screenUV.y.sub(TILT.focus))
  const k = smoothstep(TILT.band, TILT.band.add(0.3), d).mul(TILT.amount.clamp(0, 1))
  const a = mix(sharp.rgb, soft.rgb, k.mul(2).clamp(0, 1))
  const c = mix(a, softer.rgb, k.mul(2).sub(1).clamp(0, 1))
  const l = luminance(c)
  const rich = mix(vec3(l), c, float(1).add(TILT.amount.mul(0.12)))
  const v = length(screenUV.sub(0.5).mul(vec2(1.0, 0.8)))
  const vignette = float(1).sub(smoothstep(0.42, 0.85, v).mul(TILT.amount.mul(0.28)))
  return vec4(rich.mul(vignette).clamp(0, 1), 1)
}

/**
 * WebGPU post stack (TSL nodes, runs on the WebGL2 fallback too):
 *   scene pass -> GTAO (half resolution, normals rebuilt from depth) -> AgX tone map + sRGB
 *   -> grade -> SMAA.
 * GTAO darkens contact areas where grass, rocks, trees and the jeep meet the ground, like the
 * Blender renders. Debug: ?ao=off|only|split, ?grade=off, ?aa=fxaa|none.
 * Taking over the frame with priority 1 stops R3F's own render.
 */
export function PostFX() {
  const gl = useThree(s => s.gl) as unknown as THREE.WebGPURenderer
  const scene = useThree(s => s.scene)
  const camera = useThree(s => s.camera)

  // The 'lite' tier rebuilds the stack without the GTAO pass (its own render costs CPU as well as GPU time).
  const lite = useQuality(s => s.quality === 'lite')
  // The photo mode adds the tilt-shift stage (its passes cost nothing while it is off).
  const photo = useGame(s => s.photo)

  const { post, target } = useMemo(() => {
    const q = params()
    const view = lite ? 'off' : q.get('ao') ?? 'on'
    const p = new THREE.PostProcessing(gl)
    p.outputColorTransform = false
    const scenePass = pass(scene, camera)
    postTarget.current = scenePass.renderTarget
    const color = scenePass.getTextureNode('output')
    let hdr: Node = color.rgb
    if (view !== 'off') {
      const depth = scenePass.getTextureNode('depth')
      const gtao = ao(depth, null as unknown as Node, camera)
      gtao.resolutionScale = 0.5
      // Board units are about metres: a 0.3 radius darkens under tufts and rocks without haloing the tiles.
      gtao.radius.value = 0.3
      gtao.thickness.value = 1.0
      gtao.distanceExponent.value = 1.0
      gtao.scale.value = 1.0
      gtao.samples.value = 12
      const occlusion = gtao.getTextureNode().r.pow(1.4)
      const shaded = color.rgb.mul(occlusion)
      hdr = view === 'only' ? vec3(occlusion)
        : view === 'split' ? select(screenUV.x.lessThan(0.5), color.rgb, shaded)
          : shaded
    }
    let out: Node = renderOutput(vec4(hdr, float(1)))
    if (q.get('grade') !== 'off') out = grade(out)
    const aa = q.get('aa') ?? 'smaa'
    if (aa === 'smaa') out = smaa(out)
    else if (aa === 'fxaa') out = fxaa(out)
    if (photo) out = tiltShift(out)
    p.outputNode = out
    return { post: p, target: scenePass.renderTarget }
  }, [gl, scene, camera, lite, photo])

  // A rebuilt stack (quality change) has already set its own target: only clear the pointer if it is still ours.
  useEffect(() => () => {
    if (postTarget.current === target) postTarget.current = null
    post.dispose()
  }, [post, target])
  useFrame(() => { if (renderGate.open) post.render() }, 1)
  return null
}
