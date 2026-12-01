import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import * as T from 'three'
import { makeFigure, disposeFigure } from './figures'
import { loader, disposeModel, type SceneProps, type Station } from './assets'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'

const faceAngles:Record<string,number>={elephant:-.33,giraffe:-.65,lion:.48,rhino:2.68,leopard:.54,zebra:-.23,cheetah:2.71,hippo:-.55,buffalo:2.65,wildebeest:2.91}
const heights:Record<string,number>={elephant:1.38,giraffe:2.12,lion:.84,rhino:1.05,leopard:.68,zebra:1.14,cheetah:.73,hippo:.70,buffalo:1.0,wildebeest:1.00}
const sizes:Record<string,number>={elephant:1.27,giraffe:1.08,lion:1.25,rhino:1.25,leopard:1.26,zebra:1.24,cheetah:1.30,hippo:1.38,buffalo:1.26,wildebeest:1.25}

export function Animal({stop,src,reaction,onTouch,small=false}:{
  stop:Station,src?:string,reaction:SceneProps['reaction'],onTouch:()=>void,small?:boolean
}) {
  const id=stop.id
  const figure=useMemo(()=>makeFigure(id),[id])
  useEffect(()=>()=>disposeFigure(figure),[figure])
  const [asset,setAsset]=useState<GLTF|null>(null)
  const visible=useRef<T.Group>(null), ring=useRef<T.Mesh>(null), hit=useRef<T.Group>(null)
  const clock=useRef(0), start=useRef(-50), level=useRef('calm')
  const mixer=useRef<T.AnimationMixer|null>(null)
  const actions=useRef<Record<string,T.AnimationAction>>({})
  const lastTick=useRef(-1)
  const seed=id.charCodeAt(0)*.381+(small?1.8:0)
  const active=reaction?.id===id?reaction:null
  useEffect(()=>{
    if(!src) {setAsset(null);return}
    let alive=true,model:GLTF|undefined
    void loader.loadAsync(src).then(g=>{
      model=g
      if(!alive) {disposeModel(g.scene);return}
      const b=new T.Box3().setFromObject(g.scene), size=b.getSize(new T.Vector3()),center=b.getCenter(new T.Vector3())
      const k=heights[id]/Math.max(.01,size.y)
      g.scene.scale.multiplyScalar(k)
      g.scene.position.set(-center.x*k,-b.min.y*k,-center.z*k)
      g.scene.traverse(o=>{if(o instanceof T.Mesh){o.castShadow=true;o.receiveShadow=true}})
      const m=new T.AnimationMixer(g.scene);mixer.current=m
      actions.current=Object.fromEntries(g.animations.map(c=>[c.name.toLowerCase(),m.clipAction(c)]))
      const idle=Object.keys(actions.current).find(n=>n.includes('idle'))
      if(idle) actions.current[idle].play()
      setAsset(g)
    }).catch(()=>{if(alive)setAsset(null)})
    return ()=>{alive=false; mixer.current?.stopAllAction();mixer.current=null;actions.current={};if(model)disposeModel(model.scene)}
  },[id,src])
  useEffect(()=>{
    if(!active || active.tick===lastTick.current) return
    lastTick.current=active.tick;start.current=clock.current;level.current=active.level
    const name=Object.keys(actions.current).find(n=>n.includes(active.level==='angry'?'angry':'calm'))
    if(name){const action=actions.current[name];action.reset().setLoop(T.LoopOnce,1).fadeIn(.10).play()}
  },[active])
  useFrame((_,dt)=>{
    if(!visible.current || !ring.current) return
    const step=Math.min(dt,.065);clock.current+=step;const t=clock.current
    const since=t-start.current, angry=level.current==='angry'
    const duration=angry?2.7:1.9
    const envelope=since<duration?Math.sin(Math.PI*since/duration):0
    const beat=Math.sin(t*(angry?9:4)+seed)*envelope, quiet=Math.sin(t*1.8+seed)
    const gait=angry && ['cheetah','zebra','rhino','wildebeest','elephant'].includes(id)?envelope:0
    const pace=id==='cheetah'?1.08:id==='rhino'?.44:.33
    const travel=gait*Math.sin(2*Math.PI*since/duration)*pace
    visible.current.position.set(travel, id==='leopard'&&angry?envelope*.40:gait*Math.abs(Math.sin(t*10))*.05, gait*Math.cos(2*Math.PI*since/duration)*.13)
    visible.current.rotation.y=faceAngles[id]+seed*.0001+envelope*(id==='zebra'&&angry?.85:.21)*Math.sin(since*3.8)
    visible.current.rotation.z=angry && id==='hippo'?envelope*.12:0
    mixer.current?.update(step)
    if(!asset){
      figure.head.rotation.z=quiet*.018+beat*(id==='giraffe'?.24:.135)+(id==='lion'&&angry?.22*envelope:0)
      figure.head.rotation.y=Math.sin(t*.9+seed)*.04+beat*.13
      figure.tail.rotation.x=Math.sin(t*2.3+seed)*.27+beat*.43
      figure.tail.rotation.z=angry&&id==='lion'?envelope*.65:quiet*.037
      figure.ears.forEach((e,i)=>{e.rotation.y=(i===0?-1:1)*(.08*quiet+(id==='elephant'?.68:.26)*beat)})
      figure.trim.rotation.z=id==='elephant'?(quiet*.05+envelope*(angry?.62:.37)):0
      figure.legs.forEach((leg,i)=>{leg.rotation.z=gait*Math.sin(t*12+(i===0||i===3?Math.PI:0))*.47})
    }
    ring.current.visible=envelope>.02 && !small
    ring.current.scale.setScalar(.40+((since%1.0)/1.0)*1.52)
    ;(ring.current.material as T.MeshBasicMaterial).opacity=(1-(since%1.0))*.51*envelope
  })
  const s=small?.63:sizes[id]
  const [x,y,z]=stop.animal
  return <group position={[x+(small?.66:0),y,z+(small?-.44:0)]} scale={s}
    onClick={e=>{if(e.delta>5)return;e.stopPropagation();onTouch()}}
    onPointerOver={e=>{e.stopPropagation();document.body.style.cursor='pointer'}}
    onPointerOut={()=>{document.body.style.cursor=''}}>
    <group ref={hit}>
      <group ref={visible}>
        {asset?<primitive object={asset.scene}/>:<primitive object={figure.root}/>}
      </group>
      <mesh position={[0,heights[id]*.45,0]}>
        <boxGeometry args={[id==='elephant'?1.65:1.2,heights[id],.62]}/><meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false}/>
      </mesh>
    </group>
    <mesh ref={ring} visible={false} rotation-x={-Math.PI/2} position-y={.035}>
      <ringGeometry args={[.51,.535,44]}/><meshBasicMaterial color={level.current==='angry'?'#f0a847':'#eee4aa'} transparent depthWrite={false}/>
    </mesh>
  </group>
}
