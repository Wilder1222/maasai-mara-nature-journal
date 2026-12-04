import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three/webgpu'
import { Fn, float, luminance, mix, pass, renderOutput, screenUV, select, vec3, vec4 } from 'three/tsl'
import { ao } from 'three/addons/tsl/display/GTAONode.js'
import { fxaa } from 'three/addons/tsl/display/FXAANode.js'
import { smaa } from 'three/addons/tsl/display/SMAANode.js'
import { LOOK } from './look'
import { useQuality } from './quality'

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
    p.outputNode = out
    return { post: p, target: scenePass.renderTarget }
  }, [gl, scene, camera, lite])

  // A rebuilt stack (quality change) has already set its own target: only clear the pointer if it is still ours.
  useEffect(() => () => {
    if (postTarget.current === target) postTarget.current = null
    post.dispose()
  }, [post, target])
  useFrame(() => { if (renderGate.open) post.render() }, 1)
  return null
}
