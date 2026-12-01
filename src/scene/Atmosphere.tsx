import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as T from 'three'
import type { Period, SceneProps, Station } from './assets'

const light = {
  morning:{sun:'#ffddb1',sky:'#ffedd5',earth:'#a28963',power:2.65,pos:[-9,15,8],fog:'#e6d9bb'},
  noon:{sun:'#fff0cf',sky:'#f9f4e4',earth:'#b1a286',power:2.55,pos:[-5,23,4],fog:'#f1ecd9'},
  dusk:{sun:'#ffab6c',sky:'#e4caab',earth:'#8c6c64',power:2.62,pos:[-14,8,-3],fog:'#c39380'},
  night:{sun:'#b8cdff',sky:'#98b2dc',earth:'#6d6c8c',power:1.03,pos:[-8,17,-9],fog:'#353b4e'},
}
export function Atmosphere({time,weather,camp}:{time:Period,weather:SceneProps['weather'],camp:Station}) {
  const scene=useThree(s=>s.scene)
  const info=light[time], night=time==='night', wet=weather==='rain'
  const sun=useRef<T.DirectionalLight>(null)
  const firefly=useRef<T.InstancedMesh>(null), stars=useRef<T.InstancedMesh>(null)
  const fire=useRef<T.Group>(null), fireLight=useRef<T.PointLight>(null)
  const drops=useRef<T.LineSegments>(null)
  const mat=useMemo(()=>new T.Object3D(),[])
  const rain=useMemo(()=>{
    const data=new Float32Array(220*6)
    const geo=new T.BufferGeometry()
    geo.setAttribute('position',new T.BufferAttribute(data,3).setUsage(T.DynamicDrawUsage))
    return geo
  },[])
  useEffect(()=>{
    const old=scene.fog
    const fog=new T.Fog(info.fog,weather==='mist'?22:weather==='rain'?31:47,weather==='mist'?59:weather==='rain'?74:120)
    scene.fog=fog
    if(sun.current){sun.current.shadow.normalBias=.035;sun.current.shadow.bias=-.0003}
    return ()=>{scene.fog=old}
  },[scene,info,weather])
  useEffect(()=>{
    if(!stars.current) return
    for(let i=0;i<100;i++) {
      const longitude=i*2.39996, u=.08+.89*(i+.5)/100, r=70
      mat.position.set(r*Math.sqrt(1-u*u)*Math.cos(longitude),r*u,r*Math.sqrt(1-u*u)*Math.sin(longitude))
      mat.scale.setScalar(.025+.059*((i*17%29)/29));mat.updateMatrix();stars.current.setMatrixAt(i,mat.matrix)
    }
    stars.current.instanceMatrix.needsUpdate=true
  },[mat,night])
  useEffect(()=>()=>rain.dispose(),[rain])
  useFrame(({clock})=>{
    const t=clock.elapsedTime
    if(fire.current) {fire.current.scale.set(.91+Math.sin(t*4)*.07,1+Math.sin(t*8)*.16,1);fire.current.rotation.y=t*.46}
    if(fireLight.current) fireLight.current.intensity=(night?6:.68)*(1+Math.sin(t*9)*.095)
    if(night&&firefly.current){
      for(let i=0;i<36;i++){
        mat.position.set(Math.sin(i*8.194+t*.13)*8.8,.95+.52*Math.sin(i+t*.7),Math.cos(i*13.133+t*.16)*5.8)
        mat.scale.setScalar(.014+.016*(.5+.5*Math.sin(i*1.1+t*2.2)));mat.updateMatrix();firefly.current.setMatrixAt(i,mat.matrix)
      }
      firefly.current.instanceMatrix.needsUpdate=true
    }
    if(wet){
      const a=rain.getAttribute('position') as T.BufferAttribute
      for(let i=0;i<a.count/2;i++){
        const y=(((i*.3881-t*.81)%1)+1)%1*8+.64
        const x=Math.sin(i*134.14)*12+y*.16,z=Math.cos(i*58.248)*8
        a.setXYZ(i*2,x,y,z);a.setXYZ(i*2+1,x+.053,y+.34,z+.016)
      }
      a.needsUpdate=true
    }
  })
  return <>
    <hemisphereLight args={[info.sky,info.earth,night?1.18:weather==='clear'?1.54:1.76]}/>
    <directionalLight ref={sun} position={info.pos as [number,number,number]} color={info.sun} intensity={info.power*(wet?.68:1)}
      castShadow shadow-mapSize={[1024,1024]} shadow-camera-left={-13} shadow-camera-right={13}
      shadow-camera-top={12} shadow-camera-bottom={-12} shadow-camera-near={.2} shadow-camera-far={53}
      shadow-bias={-.0003} shadow-normalBias={.025}/>
    <directionalLight position={[8,8,-5]} color={night?'#9ea3e1':'#ffeed4'} intensity={night?.43:.59}/>
    {night&&<>
      <instancedMesh ref={stars} args={[undefined,undefined,100]} frustumCulled={false}><octahedronGeometry args={[1,0]}/><meshBasicMaterial color="#fff2d5" fog={false}/></instancedMesh>
      <instancedMesh ref={firefly} args={[undefined,undefined,36]} frustumCulled={false}><octahedronGeometry args={[1,0]}/><meshBasicMaterial color="#e7ed97"/></instancedMesh>
    </>}
    {wet&&<lineSegments ref={drops} geometry={rain} frustumCulled={false}><lineBasicMaterial color={night?'#b5c6e5':'#789795'} transparent opacity={.52} depthWrite={false}/></lineSegments>}
    {!wet && <group position={[camp.animal[0],camp.animal[1]+.08,camp.animal[2]]}>
      <group ref={fire}><mesh position-y={.10}><coneGeometry args={[.105,.3,7]}/><meshBasicMaterial color="#f7a847"/></mesh>
        <mesh position={[.055,.05,.022]} rotation-z={-.2}><coneGeometry args={[.07,.16,7]}/><meshBasicMaterial color="#ffdb80"/></mesh></group>
      <pointLight ref={fireLight} position-y={.30} color="#ff9c40" distance={4}/>
    </group>}
  </>
}
