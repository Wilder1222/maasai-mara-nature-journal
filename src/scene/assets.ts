import * as T from 'three'
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'

export type V3 = [number,number,number]
export type EcoKind = 'tree' | 'water' | 'fire' | 'offroad' | 'trap'
export type Period = 'morning' | 'noon' | 'dusk' | 'night'
export interface Station { id:string; pointIndex:number; position:V3; animal:V3 }
export interface Route { points:V3[]; stops:Station[] }
export interface SceneProps {
  selected:string; travelKey:number; onArrive:(id:string)=>void; onSelect:(id:string)=>void
  onAnimal:(id:string)=>void; onEco:(kind:EcoKind)=>void; damaged:string[]
  time:Period; weather:'clear'|'rain'|'mist'; view:'orbit'|'follow'|'balloon'
  reaction:{id:string;level:'calm'|'angry';tick:number}|null
  zoomCommand:{delta:number;tick:number}; onReady:()=>void; onTravel?:(n:number)=>void
}
export const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
function kindFor(name:string):EcoKind | undefined {
  if (/^(tree_|trunk_|canopy_)/i.test(name)) return 'tree'
  if (/^water_/i.test(name)) return 'water'
  if (/^(grass_|fire_|flame_|campfire_)/i.test(name)) return 'fire'
  if (/^trap_/i.test(name)) return 'trap'
}
export function kindOf(o:T.Object3D,root:T.Object3D) {
  for(let item:T.Object3D | null=o; item && item!==root; item=item.parent) {
    const kind=kindFor(item.name)
    if (kind) return kind
  }
}
export function isRoad(o:T.Object3D,root:T.Object3D) {
  for(let item:T.Object3D | null=o;item && item!==root;item=item.parent) if(/^path_/.test(item.name)) return true
  return false
}

export interface Tile {station:Station; scene:T.Group; effects:Partial<Record<EcoKind,T.Vector3>>; environmental:EnvMesh[]}
interface EnvMesh {mesh:T.Mesh; kind:EcoKind; original:T.Material|T.Material[]; changed:T.Material|T.Material[]; originalVisible:boolean; hideWhenDamaged:boolean}
function tint(material:T.Material, color:string) {
  const clone=material.clone() as T.MeshStandardMaterial
  if(clone.color) clone.color.lerp(new T.Color(color),.79)
  return clone
}
export async function loadTile(station:Station):Promise<Tile> {
  const file=await loader.loadAsync('/models/habitat-'+station.id+'.glb')
  const scene=file.scene
  scene.updateMatrixWorld(true)
  const effects:Tile['effects']={}, environmental:EnvMesh[]=[]
  scene.traverse(obj=>{
    if (!(obj instanceof T.Mesh)) return
    obj.castShadow=true; obj.receiveShadow=true
    const kind=kindOf(obj,scene)
    if(!kind) return
    if(!effects[kind]) {
      const box=new T.Box3().setFromObject(obj)
      effects[kind]=box.getCenter(new T.Vector3())
      effects[kind]!.y = kind==='tree' ? box.min.y+.20 : box.max.y+.02
    }
    const original=obj.material
    const update=(m:T.Material)=>tint(m,kind==='water'?'#615449':kind==='tree'?'#795935':'#684429')
    const changed=Array.isArray(original)?original.map(update):update(original)
    environmental.push({mesh:obj,kind,original,changed,originalVisible:obj.visible,hideWhenDamaged:kind==='tree' && /canopy|crown|leaves/i.test(obj.name)})
  })
  return {station,scene,effects,environmental}
}
export function disposeModel(obj:T.Object3D) {
  const geo=new Set<T.BufferGeometry>(), mats=new Set<T.Material>(), textures=new Set<T.Texture>()
  obj.traverse(c=>{
    if(!(c instanceof T.Mesh)) return
    geo.add(c.geometry)
    for(const m of (Array.isArray(c.material)?c.material:[c.material])) {
      mats.add(m)
      for(const value of Object.values(m)) if(value instanceof T.Texture) textures.add(value)
    }
  })
  geo.forEach(g=>g.dispose()); mats.forEach(m=>m.dispose()); textures.forEach(t=>t.dispose())
}
export function disposeTile(tile:Tile) {
  tile.environmental.forEach(x=>{x.mesh.material=x.original; (Array.isArray(x.changed)?x.changed:[x.changed]).forEach(m=>m.dispose())})
  disposeModel(tile.scene)
}
export class Trail {
  points:T.Vector3[]
  distances:number[]
  length:number
  constructor(route:Route) {
    this.points=route.points.map(v=>new T.Vector3(...v));this.distances=[0]
    for(let i=1;i<this.points.length;i++) this.distances.push(this.distances[i-1]+this.points[i].distanceTo(this.points[i-1]))
    this.length=this.distances.at(-1)!
  }
  sample(distance:number,target:T.Vector3) {
    const d=T.MathUtils.clamp(distance,0,this.length)
    let l=0,r=this.distances.length-1
    while(l+1<r){const i=(l+r)>>1;if(this.distances[i]<=d) l=i;else r=i}
    const t=(d-this.distances[l])/(this.distances[r]-this.distances[l]||1)
    return target.lerpVectors(this.points[l],this.points[r],t)
  }
}
export interface ReserveData {route:Route; trail:Trail; tiles:Tile[];jeep:GLTF; manifest:Record<string,string>}
export async function readReserve():Promise<ReserveData> {
  const res=await fetch('/models/route.json')
  if(!res.ok) throw new Error('无法读取沙盘路线')
  const route=await res.json() as Route
  if (!route.stops?.length || route.points?.length<2) throw new Error('路线文件不完整')
  const [tiles,jeep,manifest]=await Promise.all([Promise.all(route.stops.map(loadTile)),loader.loadAsync('/models/jeep.glb'),fetch('/models/animals/manifest.json').then(r=>r.ok?r.json():{}).catch(()=>({}))])
  return {route,trail:new Trail(route),tiles,jeep,manifest}
}

