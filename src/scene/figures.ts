import * as T from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

type V = [number, number, number]
type Coat = 'zebra' | 'giraffe' | 'leopard' | 'cheetah'
const sphere = new T.SphereGeometry(1, 16, 12)
const across = new T.Vector3(0, 1, 0)
const palette = new Map<string, T.MeshStandardMaterial>()
function clay(color: string) {
  let m = palette.get(color)
  if (!m) {
    m = new T.MeshStandardMaterial({color, roughness: .89, metalness: 0})
    palette.set(color, m)
  }
  return m
}

const coats = new Map<Coat, T.MeshStandardMaterial>()
function noise(x: number, y: number, q: number) {
  const s = Math.sin(x * 127.1 + y * 311.7 + q * 74.7) * 43758.5453
  return s - Math.floor(s)
}
function coat(species: Coat) {
  if (coats.has(species)) return coats.get(species)!
  const w = 384, h = 192
  const texels = new Uint8Array(w * h * 4)
  const giraffe = species === 'giraffe', leopard = species === 'leopard', striped = species === 'zebra'
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    const a = (u + .5) / w * Math.PI * 2, b = (v + .5) / h * Math.PI
    const x = -Math.cos(a) * Math.sin(b), y = -Math.cos(b), z = Math.sin(a) * Math.sin(b)
    let color: number[]
    if (striped) {
      const stripe = Math.cos(30 * x + 2.9 * y * y + 2.6 * Math.sin(y * 3.5 + x * 4) + z * 1.8)
      color = stripe > -.08 && y > -.75 ? [51, 44, 38] : [232, 219, 185]
    } else {
      const f = giraffe ? 3.5 : 6
      const sx = x * f, sy = y * f * .7 + z * .45
      const gx = Math.floor(sx), gy = Math.floor(sy)
      let d1 = 100, d2 = 100
      for (let i = gx - 1; i <= gx + 1; i++) for (let j = gy - 1; j <= gy + 1; j++) {
        const dx = sx - i - .15 - .7 * noise(i,j,17), dy = sy - j - .15 - .7 * noise(i,j,5)
        const d = Math.sqrt(dx * dx + dy * dy)
        if (d < d1) { d2 = d1; d1 = d } else if (d < d2) d2 = d
      }
      const spot = d1 < .25 + .05 * Math.cos(sx * 7 + sy * 4)
      color = giraffe ? (d2 - d1 > .095 ? [157, 97, 48] : [240, 207, 143])
        : leopard ? (spot ? (d1 > .11 ? [66, 43, 28] : [169, 113, 55]) : [205, 159, 87])
        : (d1 < .18 ? [58, 48, 33] : [217, 175, 109])
      if (!giraffe && y < -.72) color = [223, 207, 169]
    }
    const index = (v * w + u) * 4
    for (let k = 0; k < 3; k++) texels[index+k] = color[k]
    texels[index+3] = 255
  }
  const texture = new T.DataTexture(texels,w,h)
  texture.colorSpace = T.SRGBColorSpace
  texture.magFilter = T.LinearFilter
  texture.minFilter = T.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  const material = new T.MeshStandardMaterial({map:texture, roughness:.94})
  coats.set(species,material)
  return material
}

type Surface = string | T.MeshStandardMaterial
function ell(g: T.Group, position: V, scale: V, surface: Surface, tilt=0) {
  const m = new T.Mesh(sphere, typeof surface === 'string' ? clay(surface) : surface)
  m.position.set(...position); m.scale.set(...scale); m.rotation.z = tilt
  g.add(m)
  return m
}
function rod(g: T.Group, from: V, to: V, r1: number, r2: number, color: string, n=9) {
  const a = new T.Vector3(...from), b = new T.Vector3(...to), direction = b.clone().sub(a)
  const m = new T.Mesh(new T.CylinderGeometry(r2,r1,direction.length(),n),clay(color))
  m.position.copy(a.add(b).multiplyScalar(.5)); m.quaternion.setFromUnitVectors(across,direction.normalize()); g.add(m)
}
function taper(g: T.Group, points: V[], radii: number[], color: string) {
  for(let i=1;i<points.length;i++) {
    rod(g,points[i-1],points[i],radii[i-1],radii[i],color)
    if (i < points.length-1) ell(g,points[i],[radii[i],radii[i],radii[i]],color)
  }
}
function joint(parent: T.Group, p: V) {const g = new T.Group(); g.position.set(...p); parent.add(g);return g}

// Combine each articulated part into material batches so the small figures remain inexpensive.
function batch(part: T.Group) {
  const bins = new Map<T.Material,T.BufferGeometry[]>()
  for (const item of [...part.children]) {
    if (!(item instanceof T.Mesh) || Array.isArray(item.material)) continue
    item.updateMatrix()
    const geometry = item.geometry.index ? item.geometry.toNonIndexed() : item.geometry.clone()
    geometry.applyMatrix4(item.matrix)
    let bin = bins.get(item.material)
    if (!bin) { bin=[]; bins.set(item.material,bin) }
    bin.push(geometry); part.remove(item)
    if (item.geometry !== sphere) item.geometry.dispose()
  }
  for(const [mat,geos] of bins) {
    const geo=mergeGeometries(geos)
    if (geo) {const m=new T.Mesh(geo,mat);m.castShadow=true;m.receiveShadow=true;part.add(m)}
    geos.forEach(g=>g.dispose())
  }
}

export interface Figure {
  root:T.Group
  head:T.Group
  tail:T.Group
  legs:T.Group[]
  ears:T.Group[]
  trim:T.Group
}
const colors:Record<string,[string,string,string]> = {
  elephant:['#918a79','#797765','#e9d6a0'], giraffe:['#ca9753','#704d32','#e8ce94'],
  lion:['#cfa061','#71472b','#dfbb7e'], rhino:['#88857a','#686b60','#c0af8d'],
  leopard:['#c19655','#735538','#e1c998'], zebra:['#d7c9a8','#39342c','#e6d9b8'],
  cheetah:['#caaa72','#534936','#e4cd9f'], hippo:['#958078','#766e67','#c9a697'],
  buffalo:['#584e43','#3c352e','#b9a382'], wildebeest:['#8c8070','#51463c','#b5a381'],
}
// Half-length, body width, shoulder height, belly radius, skull length.
const build:Record<string,[number,number,number,number,number]> = {
  elephant:[.63,.30,.73,.38,.29], giraffe:[.48,.21,.96,.275,.24], lion:[.49,.20,.49,.235,.21],
  rhino:[.64,.31,.60,.34,.30], leopard:[.44,.16,.43,.18,.145],zebra:[.47,.20,.62,.25,.24],
  cheetah:[.45,.145,.49,.167,.145], hippo:[.62,.34,.47,.32,.34], buffalo:[.56,.26,.61,.29,.24],
  wildebeest:[.50,.20,.61,.23,.255],
}
export function makeFigure(id:string):Figure {
  const [base,dark,light]=colors[id], [len,w,H,belly,skull]=build[id]
  const root = new T.Group(), head=joint(root,[len*.76,H+belly*.12,0]), tail=joint(root,[-len*.87,H+.035,0])
  const fur:Surface = ['zebra','leopard','giraffe','cheetah'].includes(id) ? coat(id as Coat) : base
  const legs:T.Group[]=[], ears:T.Group[]=[]
  const cat=['lion','leopard','cheetah'].includes(id), heavy=['elephant','rhino','hippo'].includes(id)
  const gir=id==='giraffe', hip=id==='hippo', ele=id==='elephant', bov=id==='buffalo'||id==='wildebeest'
  ell(root,[0,H,0],[len,belly,w],fur)
  ell(root,[len*.42,H+belly*.06,0],[len*.53,belly*1.03,w*.93],fur)
  const legTop=H-belly*.19, width = heavy ? w*.385 : cat ? w*.30 : w*.29
  for (let k=0;k<4;k++) {
    const forward=k<2, s=k%2===0?1:-1
    const leg=joint(root,[len*(forward?.62:-.58),legTop,s*w*.64])
    const kneeX=(forward?-.045:.095)*len*2
    const kneeY=-legTop*(heavy?.54:.48)
    const hockX=forward?kneeX*.55:-.068, hockY=-legTop*.81, footX=hockX+.018
    taper(leg,[[0,0,0],[kneeX,kneeY,0],[hockX,hockY,0],[footX,-legTop+.04,0]],[width*1.42,width*.86,width*.59,width*.62],base)
    const paw=heavy?.90:cat?.88:.8
    ell(leg,[footX+.012,-legTop+.042,0],[width*1.07,width*.52,width*paw],cat?base:dark)
    if(id==='zebra') for (let t=1;t<=3;t++) ell(leg,[kneeX*t/3,kneeY*t/3,0],[width*(1.2-.08*t),.018,width*(1.2-.08*t)],dark)
    legs.push(leg)
  }
  let neck:V= [len*.19,belly*.62,0]
  if(gir) neck = [.34,.83,0]
  if(id==='zebra') neck = [.16,.34,0]
  if(hip) neck=[.13, .035,0]
  if(id==='rhino') neck=[.13,.07,0]
  if(ele) neck=[.13,.14,0]
  if(bov) neck=[.13,.115,0]
  const [nx,ny]=neck
  if (gir || id==='zebra') {
    const a=new T.Vector3(0,0,0), b=new T.Vector3(nx,ny,0)
    ell(head,[nx*.48,ny*.48,0],[b.distanceTo(a)*.60,w*.61,w*.56],fur,Math.atan2(ny,nx))
    for(let j=0;j<7;j++) ell(head,[nx*j/7-.074,ny*j/7+.054,0],[.075,.07,.034],dark)
  } else ell(head,[nx*.44,ny*.35,0],[skull*.90,belly*.70,w*.8],base)
  const face=joint(head,neck)
  const faceMat:Surface = cat && id!=='lion' ? fur : base
  ell(face,[0,0,0],[skull,skull*(hip?.64:ele?.95:.78),w*(hip?.82:.66)],faceMat)
  const noseX=skull*(hip?.76:ele?.51:1), noseY=skull*(hip?-.14:ele?-.12:-.25)
  ell(face,[noseX*.83,noseY,0],[skull*(hip?.95:ele?.50:.7),skull*(hip?.58:.48),w*(hip?.86:.52)],id==='zebra'?dark:hip?'#aa8b82':cat?light:base)
  if(!ele && !hip) ell(face,[noseX*1.35,noseY-.008,0],[skull*.22,skull*(cat?.17:.28),w*.39],dark)
  for(const s of [-1,1]) {
    const eyeX=skull*.27,eyeY=skull*(hip?.61:.25),eyeZ=w*(hip?.62:.57)*s
    if(hip) ell(face,[eyeX,eyeY,eyeZ],[.069,.06,.055],base)
    ell(face,[eyeX+.014,eyeY+.01,eyeZ*1.07],[heavy?.026:.021,heavy?.026:.023,.018],'#312d25')
    const ear=joint(face,[-skull*.43,skull*(hip?.49:.48),w*.41*s])
    const earSize= ele ? [.21,.27,.052] : hip ? [.057,.055,.035] : cat ? [.069,.074,.035] : [.095,.07,.048]
    const flap=ell(ear,[-.022,ele?-.05:.045,w*.10*s],earSize as V,ele?'#a39983':base, cat ? .09 : -.4)
    flap.rotation.x=s*(ele?.22:.75)
    if(!ele) {const inside=ell(ear,[-.015,.056,w*.16*s],[earSize[0]*.57,earSize[1]*.58,.021],cat?dark:'#a88873',-.35);inside.rotation.x=s*.72}
    ears.push(ear)
    if(gir) {rod(face,[-.035,.10,s*.066],[-.069,.248,s*.09],.032,.024,base);ell(face,[-.07,.249,s*.09],[.045,.034,.039],dark)}
    if(bov) {
      const large=id==='buffalo'
      taper(face,[[-.045,.09,s*.06],[-.05,.11,s*.15],[-.10,large?.042:.09,s*.29],[-.13,large?.07:.16,s*.37],[-.07,.23,s*.37]],
        [large?.10:.06,.063,.047,.031,.004],light)
    }
    if(ele) taper(face,[[.165,-.14,s*.095],[.25,-.22,s*.125],[.32,-.165,s*.135]],[.036,.024,.004],light)
    if(hip) ell(face,[skull*1.28,.025,s*w*.35],[.031,.017,.023],dark)
    if(id==='cheetah') taper(face,[[.06,.031,s*w*.55],[.091,-.025,s*w*.58],[.15,-.06,s*w*.47]],[.011,.013,.009],dark)
  }
  if (id==='rhino') {
    taper(face,[[skull*1.23,.018,0],[skull*1.39,.20,0],[skull*1.52,.29,0]],[.083,.041,.004],light)
    taper(face,[[skull*.64,.10,0],[skull*.74,.225,0]],[.064,.007],light)
  }
  const trim=joint(face,[0,0,0])
  if(ele) taper(trim,[[.20,-.10,0],[.235,-.24,0],[.22,-.40,0],[.24,-.53,0],[.31,-.54,0],[.35,-.48,0]],[.099,.083,.064,.048,.042,.033],base)
  if(id==='lion') {
    ell(face,[-.077,-.005,0],[.18,.241,.217],dark)
    for(let i=0;i<12;i++) {
      const a=i*Math.PI/6
      ell(face,[-.021, Math.cos(a)*.151, Math.sin(a)*.142],[.112,.089,.07],i%3===0?'#a06b38':'#825433')
    }
  }
  if(id==='wildebeest') {
    taper(face,[[.06,-.10,0],[-.006,-.25,0],[-.065,-.32,0]],[.073,.048,.005],dark)
    for(let i=0;i<8;i++) ell(root,[.30-.058*i,H+belly-.046,0],[.07,.09,.04],dark)
  }
  const tailLength=cat?.61:heavy?.36:.42
  const points:V[]=cat ? [[0,0,0],[-.20,-.115,.04],[-.36,-.21,.10],[-tailLength,-.16,.145],[-tailLength-.03,-.075,.145]] :
    [[0,0,0],[-.07,-.07,.02],[-.10,-tailLength*.64,.032],[-.091,-tailLength,.05]]
  taper(tail,points,cat?[.047,.037,.032,.027,.018]:[.035,.03,.019,.013],base)
  if (id!=='hippo' && id!=='rhino') ell(tail,points[points.length-1],[cat?.048:.038,cat?.047:.077,.035],dark)
  ;[...legs,...ears,trim,face,head,tail,root].forEach(batch)
  return {root,head,tail,legs,ears,trim}
}

export function disposeFigure(figure: Figure) {
  figure.root.traverse(o=>{if(o instanceof T.Mesh) o.geometry.dispose()})
}
