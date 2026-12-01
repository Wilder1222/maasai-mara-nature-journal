"""Build the self-contained Mara diorama in Blender.

Run in a separate Blender process: blender -b --factory-startup -P models/build_scene.py
Plan coordinates throughout are (east, south). Mesh helpers accept (east, south, height).
glTF exports convert them to Three.js (east, height, south).
"""
import json
import math
import random
from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public" / "models"
OUT.mkdir(parents=True, exist_ok=True)
TAU = 2 * math.pi
GROUND = 0.62
IDS = ["camp", "elephant", "giraffe", "lion", "rhino", "leopard",
       "zebra", "cheetah", "hippo", "buffalo", "wildebeest"]
SITES = [(-7.35,-3.1),(-3.9,-3.7),(.05,-4.6),(4.85,-3.95),
         (-7.5,2.75),(1.85,-1.10),(.05,1.35),(7.45,-.18),
         (6.95,3.27),(-3.6,2.36),(1.23,4.81)]
PALETTE = {
    "earth": "ac6648", "clay": "c5825c", "ochre": "dfaa71", "edge": "e9c68e",
    "tan": "d6bd80", "meadow": "bcc285", "sage": "a5b480", "steppe": "d2b079",
    "pasture": "c3bc77", "scrub": "c5b68b", "marsh": "9dae89", "gold": "dfc889",
    "dune": "dbbf90", "dry": "cdb181", "moss": "b0b581", "road": "f3d5a0",
    "ruts": "dbad76", "straw": "e3c17b", "reed": "b1a75a", "grass": "9ba360",
    "grassLight": "c5bf74", "grassDark": "73874e", "stone": "a99c83",
    "stoneLight": "c2b59c", "granite": "8b8170", "wood": "6f533a",
    "bark": "886948", "root": "a18355", "leaves": "788e59", "leavesDark": "536e49",
    "leavesLight": "92a364", "olive": "a0a768", "teal": "649b8c", "water": "82b9aa",
    "ripple": "b0d1b5", "pondEdge": "c9bf8e", "tent": "a2a38a",
    "tentLight": "d5c69a", "orange": "b86943", "flame": "ed9746", "ember": "eec575",
    "iron": "57584c", "linen": "eadbbc", "dark": "413d31", "tyre": "36372f",
    "jeep": "a89b67", "jeepLight": "d1be86", "seat": "75583e",
    "glass": "9bbaae", "headlamp": "efe0a5", "rust": "98694e", "rustLight": "ad7655",
    "treeBloom": "b4b27a", "sign": "aa8053",
}
SOILS = ["tan", "sage", "gold", "steppe", "scrub", "moss", "pasture", "dry", "marsh", "meadow", "dune"]


def linear(channel):
    channel /= 255
    return channel / 12.92 if channel < .04045 else ((channel + .055) / 1.055) ** 2.4


def make_material(key, color):
    mat = bpy.data.materials.new(key)
    mat.use_nodes = True
    rgb = tuple(linear(int(color[i:i + 2], 16)) for i in (0, 2, 4))
    shader = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    shader.inputs["Base Color"].default_value = (*rgb, 1)
    shader.inputs["Roughness"].default_value = .91 if key != "water" else .49
    mat.diffuse_color = (*rgb, 1)
    return mat


def mix(a, b, t):
    return tuple(x + (y-x)*t for x, y in zip(a, b))


class Mesh:
    def __init__(self, name):
        self.name, self.vertices, self.faces, self.colors, self.smooth = name, [], [], [], []

    def geometry(self, vertices, faces, color, smooth=False):
        offset = len(self.vertices)
        self.vertices.extend((x, -z, h) for x, z, h in vertices)
        # Converting (east, south, h) to (east, north, h) reverses handedness.
        self.faces.extend([tuple(offset + i for i in reversed(face)) for face in faces])
        self.colors.extend([color]*len(faces))
        self.smooth.extend([smooth]*len(faces))

    def finish(self, collection):
        if not self.faces:
            return
        mesh = bpy.data.meshes.new(self.name)
        mesh.from_pydata(self.vertices, [], self.faces)
        mesh.update()
        keys = list(dict.fromkeys(self.colors))
        for key in keys:
            mesh.materials.append(MATERIALS[key])
        for poly, color, smooth in zip(mesh.polygons, self.colors, self.smooth):
            poly.material_index = keys.index(color)
            poly.use_smooth = smooth
        obj = bpy.data.objects.new(self.name, mesh)
        collection.objects.link(obj)
        return obj


def box(mesh, x, z, h, sx, sz, sh, color, yaw=0):
    verts = []
    c, s = math.cos(yaw), math.sin(yaw)
    for H in (-.5, .5):
        for X,Z in [(-.5,-.5),(.5,-.5),(.5,.5),(-.5,.5)]:
            a,b = sx*X, sz*Z
            verts.append((x+c*a-s*b,z+s*a+c*b,h+H*sh))
    faces = [(3,2,1,0),(4,5,6,7)] + [(i,(i+1)%4,(i+1)%4+4,i+4) for i in range(4)]
    mesh.geometry(verts, faces, color)


def branch(mesh, start, end, r1, r2, color, n=7):
    start, end = Vector(start), Vector(end)
    axis = (end - start).normalized()
    normal = axis.cross(Vector((1,0,0)) if abs(axis.x)<.8 else Vector((0,1,0))).normalized()
    side = axis.cross(normal)
    directions = [normal*math.cos(TAU*i/n)+side*math.sin(TAU*i/n) for i in range(n)]
    pts = [p+d*r for p,r in [(start,r1),(end,r2)] for d in directions]
    faces = [tuple(reversed(range(n))),tuple(range(n,2*n))]
    faces += [(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
    mesh.geometry(pts,faces,color)


def pebble(mesh, x,z,h, rx,rz,rh, color, rng, n=9, smooth=False):
    rings = []
    offset = rng.uniform(0,TAU)
    for size, level, angle in [(.62,-.80,0),(.99,-.13,.23),(.87,.48,.11),(.44,.84,.33)]:
        row = []
        for i in range(n):
            a = TAU*(i+angle)/n + offset
            r = size*rng.uniform(.93,1.07)
            row.append((x+rx*r*math.cos(a),z+rz*r*math.sin(a),h+rh*(level+rng.uniform(-.07,.07))))
        rings.extend(row)
    verts = [(x,z,h-rh)] + rings + [(x,z,h+rh)]
    end = len(verts)-1
    faces = [(0,1+(i+1)%n,i+1) for i in range(n)]
    for ring in range(3):
        for i in range(n):
            a=1+ring*n+i
            b=1+ring*n+(i+1)%n
            faces.extend([(a,b,b+n),(a,b+n,a+n)])
    faces.extend((end-n+i,end-n+(i+1)%n,end) for i in range(n))
    mesh.geometry(verts,faces,color,smooth)


def disk(mesh,x,z,h,rx,rz,color,rng,n=23,wobble=.10):
    origin=rng.random()*TAU
    rim=[]
    for i in range(n):
        a=TAU*i/n
        size=1+wobble*math.sin(3*a+origin)+wobble*.53*math.cos(5*a-origin)
        rim.append((x+rx*math.cos(a)*size,z+rz*math.sin(a)*size,h))
    mesh.geometry([(x,z,h)]+rim,[(0,i+1,(i+1)%n+1) for i in range(n)],color)


def clip(poly, a, b):
    dx,dz = b[0]-a[0], b[1]-a[1]
    limit = (b[0]**2+b[1]**2-a[0]**2-a[1]**2)/2
    dot = lambda p: p[0]*dx+p[1]*dz-limit
    out = []
    for p,q in zip(poly,poly[1:]+poly[:1]):
        v,w = dot(p),dot(q)
        if v<=0:
            out.append(p)
        if (v<=0)!=(w<=0):
            out.append(mix(p,q,v/(v-w)))
    return out


def warp(x,z):
    return (x+.27*math.sin(z*1.5+x*.45)+.10*math.sin(x*1.9-z*.55),
            z+.23*math.sin(x*1.35-z*.6)+.09*math.cos(x*.6+z*1.9))


def polygons():
    outline=[]
    for i in range(112):
        a=TAU*i/112
        r=1+.026*math.cos(a*7+.2)+.03*math.cos(a*3-.6)+.018*math.sin(a*11+.4)
        outline.append((10.6*r*math.cos(a),7.0*r*math.sin(a)))
    cells=[]
    for site in SITES:
        poly=outline
        for other in SITES:
            if other != site:
                poly=clip(poly,site,other)
        rim=[]
        for p,q in zip(poly,poly[1:]+poly[:1]):
            # Quantizing the shared endpoints makes the subdivision symmetric for both neighbors.
            p,q = tuple(round(x,6) for x in p),tuple(round(x,6) for x in q)
            pieces=max(1,int(math.ceil(math.dist(p,q)/.32)))
            for i in range(pieces):
                rim.append(warp(*mix(p,q,i/pieces)))
        cells.append(rim)
    return cells


def contains(poly,x,z):
    inside=False
    for (x1,z1),(x2,z2) in zip(poly,poly[1:]+poly[:1]):
        if (z1>z)!=(z2>z) and x<(x2-x1)*(z-z1)/(z2-z1)+x1:
            inside=not inside
    return inside


def terrain(name,rim,soil):
    mesh=Mesh("terrain_"+name)
    n=len(rim)
    cx=sum(x for x,z in rim)/n
    cz=sum(z for x,z in rim)/n
    # The three clay strata have undulating contacts cut through the same solid.
    rings=[]
    for height in [-.77,-.46,-.07,.48,GROUND]:
        layer=[]
        for x,z in rim:
            delta=.033*math.sin(x*1.25+z*.75)+.019*math.cos(x*.75-z*1.4)
            level=height+(delta if -.77<height<GROUND else 0)
            inset=.987 if height==-.77 else 1
            layer.append((cx+(x-cx)*inset,cz+(z-cz)*inset,level))
        rings.append(layer)
    for i,color in enumerate(["earth","clay","ochre",soil]):
        mesh.geometry(rings[i]+rings[i+1],[(j,(j+1)%n,(j+1)%n+n,j+n) for j in range(n)],color)
    # Triangulate the wavy perimeter using Blender's tessellator; this also works at concave corners.
    from mathutils.geometry import tessellate_polygon
    coords=[Vector((x,z,GROUND)) for x,z in rim]
    triangles=tessellate_polygon([coords])
    mesh.geometry(rings[-1],triangles,soil)
    mesh.geometry(rings[0],[tuple(reversed(f)) for f in triangles],"earth")
    mesh.finish(COLLECTIONS[name])


def catmull(p0,p1,p2,p3,t):
    return tuple(.5*(2*b+(-a+c)*t+(2*a-5*b+4*c-d)*t*t+
                        (-a+3*b-3*c+d)*t*t*t) for a,b,c,d in zip(p0,p1,p2,p3))


STOPS = [(x,z+.48) for x,z in SITES]
CONTROLS = [STOPS[0],(-6,-3.02),STOPS[1],(-1.7,-3.66),STOPS[2],(2.6,-4.2),
            STOPS[3],(5.45,-2.82),(4.0,-2.12),(.22,-2.25),(-3.62,-1.9),
            (-6.4,-1.47),(-8.18,-.3),(-8.34,1.55),STOPS[4],(-6.57,2.00),
            (-5.95,.79),(-3.75,.02),(-.9,-.12),STOPS[5],(2.24,.50),STOPS[6],
            (1.51,2.48),(4.10,1.10),STOPS[7],(8.53,1.52),STOPS[8],(5.00,3.49),
            (2.69,3.30),(-.04,3.68),STOPS[9],(-3.38,4.02),(-1.30,4.99),STOPS[10]]


def route():
    points=[]
    marks={}
    for i in range(len(CONTROLS)-1):
        if CONTROLS[i] in STOPS:
            marks[STOPS.index(CONTROLS[i])]=len(points)
        a,b,c,d=CONTROLS[max(0,i-1)],CONTROLS[i],CONTROLS[i+1],CONTROLS[min(i+2,len(CONTROLS)-1)]
        steps=max(7,math.ceil(math.dist(b,c)/.17))
        points.extend(catmull(a,b,c,d,j/steps) for j in range(steps))
    marks[10]=len(points)
    points.append(CONTROLS[-1])
    return points,marks


def road_paint(points):
    ribbons={name:Mesh("path_"+name) for name in IDS}
    normals=[]
    for i,p in enumerate(points):
        before,after=points[max(i-1,0)],points[min(i+1,len(points)-1)]
        dx,dz=after[0]-before[0],after[1]-before[1]
        norm=math.hypot(dx,dz)
        normals.append((-dz/norm,dx/norm))
    def edge(i,offset,height):
        x,z=points[i]; nx,nz=normals[i]
        return (x+nx*offset,z+nz*offset,height)
    for i in range(len(points)-1):
        m=mix(points[i],points[i+1],.5)
        tile=next((k for k,poly in enumerate(CELLS) if contains(poly,*m)),None)
        if tile is None:
            raise ValueError("Route leaves island")
        mesh=ribbons[IDS[tile]]
        for left,right,color,high in [(-.245,.245,"road",.014),(-.132,-.104,"ruts",.018),(.104,.132,"ruts",.018)]:
            mesh.geometry([edge(i,left,GROUND+high),edge(i+1,left,GROUND+high),
                           edge(i+1,right,GROUND+high),edge(i,right,GROUND+high)],[(0,1,2,3)],color)
    for name,mesh in ribbons.items():
        mesh.finish(COLLECTIONS[name])


def acacia(name,x,z,size,rng):
    """Umbrella thorn with a visible gnarled trunk and separate irregular canopy plates."""
    mesh=Mesh(name)
    def world(p):
        return (x+p[0]*size,z+p[1]*size,GROUND+p[2]*size)
    def limb(a,b,r,s,mat):
        branch(mesh,world(a),world(b),r*size,s*size,mat)
    lean=rng.uniform(-.18,.18)
    crotch=(lean,.03,.78)
    limb((0,0,-.03),(.03,0,.39),.120,.087,"bark")
    limb((.03,0,.39),crotch,.09,.073,"wood")
    for j in range(4):
        a=j*TAU/4+rng.uniform(-.18,.18)
        limb((0,0,.16),(.23*math.cos(a),.20*math.sin(a),.01),.069,.014,"bark")
    orientation=rng.random()*TAU
    for j in range(6):
        a=TAU*j/6+orientation
        length=rng.uniform(.43,.64)
        end=(lean+length*math.cos(a),.02+length*math.sin(a),rng.uniform(1.22,1.45))
        middle=(lean+length*.57*math.cos(a),.02+length*.57*math.sin(a),.93+rng.uniform(0,.09))
        limb(crotch,middle,.062,.042,"wood")
        limb(middle,end,.046,.022,"bark")
        tip=(end[0]+.18*math.cos(a+.85),end[1]+.18*math.sin(a+.85),end[2]+.1)
        limb(middle,tip,.035,.011,"bark")
        px,pz,ph=world(end)
        pebble(mesh,px,pz,ph+.022*size,.48*size,.44*size,.19*size,
               rng.choice(["leaves","leavesLight","leaves","leavesDark"]),rng,n=8)
        px,pz,ph=world(tip)
        pebble(mesh,px,pz,ph,.30*size,.27*size,.12*size,"leavesLight",rng,n=7)
    px,pz,ph=world((lean,.01,1.5))
    pebble(mesh,px,pz,ph,.57*size,.52*size,.19*size,"leaves",rng,n=10)
    return mesh


def tuft(mesh,x,z,s,rng,colors,wet=False):
    for i in range(7 if wet else 5):
        a=rng.random()*TAU
        w=rng.uniform(.014,.035)*s
        offset=rng.uniform(.005,.06)*s
        lean=rng.uniform(.045,.13)*s
        h=rng.uniform(.13,.29)*s*(1.5 if wet else 1)
        dx,dz=math.cos(a),math.sin(a)
        px,pz=x+offset*dx,z+offset*dz
        verts=[(px-dz*w,pz+dx*w,GROUND),(px+dz*w,pz-dx*w,GROUND),
               (px+dx*lean,pz+dz*lean,GROUND+h),(px+dx*lean*.25,pz+dz*lean*.25,GROUND+h*.44)]
        mesh.geometry(verts,[(0,1,3),(1,2,3),(2,0,3)],rng.choice(colors))


def thicket(mesh,x,z,s,rng):
    for _ in range(5):
        px,pz=x+rng.uniform(-.18,.18)*s,z+rng.uniform(-.18,.18)*s
        h=rng.uniform(.10,.19)*s
        pebble(mesh,px,pz,GROUND+h*.72,s*.23,s*.18,h,
               rng.choice(["leaves","grassDark","olive","leavesLight"]),rng,n=6)


def pond(name,x,z,rx,rz,rng):
    mesh=Mesh(name)
    disk(mesh,x,z,GROUND+.024,rx*1.09,rz*1.1,"pondEdge",rng)
    disk(mesh,x,z,GROUND+.030,rx,rz,"teal",rng)
    disk(mesh,x+.025,z,GROUND+.035,rx*.86,rz*.81,"water",rng)
    for j in range(7):
        a=TAU*j/7
        px=x+math.cos(a)*rx*rng.uniform(.23,.64)
        pz=z+math.sin(a)*rz*rng.uniform(.20,.56)
        span=rx*rng.uniform(.07,.17)
        branch(mesh,(px-span,pz,GROUND+.045),(px+span,pz+.015,GROUND+.045),.009,.007,"ripple",5)
    for a in [.42,.67,2.9,3.2,4.6,4.75,5.0]:
        px,pz=x+math.cos(a)*rx,z+math.sin(a)*rz
        tuft(mesh,px,pz,.75,rng,["reed","grassDark","grass"],wet=True)
        if a in [.42,3.2]:
            pebble(mesh,px-.1,pz,GROUND+.07,.14,.1,.09,"stoneLight",rng)
    return mesh


def outcrop(name,x,z,s,rng):
    mesh=Mesh(name)
    for dx,dz,rx,rz,rh in [(-.33,.0,.61,.55,.36),(.15,.08,.72,.40,.44),
                             (-.10,-.12,.60,.35,.31),(.60,.12,.26,.23,.20),(-.55,.33,.19,.16,.12)]:
        H=GROUND+rh*s*(1.71 if (dx,dz)==(-.10,-.12) else .66)
        pebble(mesh,x+dx*s,z+dz*s,H,rx*s,rz*s,rh*s,rng.choice(["stone","stoneLight","granite"]),rng,8)
    return mesh


def mound(name,x,z,s,rng):
    mesh=Mesh(name)
    for dx,dz,rad,h in [(0,0,.36,.91),(.22,.08,.20,.47),(-.2,.02,.18,.39),
                         (-.02,-.14,.20,.68),(.20,-.15,.13,.28)]:
        p=(x+dx*s,z+dz*s,GROUND)
        q=(p[0]+.03*s,p[1],GROUND+h*.48*s)
        r=(p[0]+.04*s,p[1]-.03*s,GROUND+h*s)
        branch(mesh,p,q,rad*s,rad*.57*s,"rustLight",9)
        branch(mesh,q,r,rad*.57*s,.026*s,"rustLight",9)
    return mesh


def camp(x,z,rng):
    mesh=Mesh("camp_canvas_tent")
    # Raised A-frame fly, open dark entrance and an independent striped awning.
    g=GROUND+.05
    front=z+.34
    verts=[(x-.59,z-.59,g),(x+.59,z-.59,g),(x,z-.59,g+.84),
           (x-.59,front,g),(x+.59,front,g),(x,front,g+.84)]
    mesh.geometry(verts,[(0,3,5,2),(2,5,4,1)],"tentLight")
    mesh.geometry(verts,[(2,1,0)],"tent")
    mesh.geometry([(x-.51,front-.06,g),(x+.51,front-.06,g),(x,front-.06,g+.74)],[(0,2,1)],"dark")
    mesh.geometry([(x-.59,front,g),(x-.28,front+.025,g+.09),(x,front,g+.84)],[(0,2,1)],"tent")
    mesh.geometry([(x+.59,front,g),(x+.26,front+.025,g+.095),(x,front,g+.84)],[(0,1,2)],"tent")
    box(mesh,x,z-.1,g-.026,1.22,1.16,.075,"wood")
    for dz in [-.64,.38]:
        branch(mesh,(x,z+dz,GROUND),(x,z+dz,GROUND+.97),.027,.021,"wood",6)
    for dx in [-.59,.59]:
        for dz in [-.55,.30]:
            branch(mesh,(x+dx*.58,z+dz,GROUND+.46),(x+dx*1.48,z+dz+.12,GROUND+.03),.010,.010,"linen",5)
    mesh.finish(COLLECTIONS["camp"])
    fire=Mesh("campfire_hearth")
    fx,fz=x+1.00,z+.25
    disk(fire,fx,fz,GROUND+.013,.36,.30,"earth",rng)
    for j in range(10):
        a=TAU*j/10
        pebble(fire,fx+.26*math.cos(a),fz+.24*math.sin(a),GROUND+.05,.083,.075,.065,"granite",rng,n=6)
    for a in [0,1.3,2.5]:
        branch(fire,(fx-.19*math.cos(a),fz-.19*math.sin(a),GROUND+.062),
               (fx+.19*math.cos(a),fz+.19*math.sin(a),GROUND+.08),.055,.04,"wood")
    for dx,dz,rad,h in [(0,0,.13,.33),(.10,.035,.07,.19),(-.095,-.01,.085,.22),(0,.07,.055,.17)]:
        branch(fire,(fx+dx,fz+dz,GROUND+.09),(fx+dx+.035,fz+dz,GROUND+h+.08),rad,.007,
               "ember" if dx==0 and dz else "flame",6)
    fire.finish(COLLECTIONS["camp"])
    kit=Mesh("camp_field_gear")
    for dx,dz in [(-.74,.15),(-.92,.35)]:
        box(kit,x+dx,z+dz,GROUND+.115,.26,.25,.23,"sign",.15)
        box(kit,x+dx,z+dz,GROUND+.234,.27,.25,.025,"tentLight",.15)
    for dx,dz in [(.64,-.17),(1.29,.48)]:
        branch(kit,(x+dx-.13,z+dz,GROUND+.15),(x+dx+.15,z+dz,GROUND+.15),.10,.09,"bark")
    kit.finish(COLLECTIONS["camp"])


def trail_sign(name,x,z,rng):
    mesh=Mesh("sign_"+name)
    branch(mesh,(x,z,GROUND),(x+.015,z,GROUND+.47),.040,.032,"bark")
    box(mesh,x+.05,z,GROUND+.40,.33,.062,.13,"sign",-.12)
    box(mesh,x+.05,z+.032,GROUND+.40,.13,.009,.026,"linen",-.12)
    return mesh


def snare(x,z):
    mesh=Mesh("trap_wildebeest")
    # A discarded wire loop tangled on two stakes, the collectable at the last stop.
    for dx,dz in [(-.20,-.03),(.20,.01)]:
        branch(mesh,(x+dx,z+dz,GROUND),(x+dx,z+dz+.03,GROUND+.22),.034,.024,"bark")
    for j in range(20):
        a,b=TAU*j/20,TAU*(j+1)/20
        p=(x+.20*math.cos(a),z+.08*math.sin(a),GROUND+.22+.14*math.sin(a))
        q=(x+.20*math.cos(b),z+.08*math.sin(b),GROUND+.22+.14*math.sin(b))
        branch(mesh,p,q,.016,.016,"iron",5)
    return mesh


def jeep():
    m=Mesh("Safari_Jeep")
    # All dimensions are local. The axle line is horizontal and the hood faces +south (+Z in glTF).
    box(m,0,.01,.246,.48,.91,.11,"dark")
    box(m,0,.04,.335,.46,.79,.15,"jeep")
    box(m,0,.288,.424,.45,.34,.094,"jeepLight")
    box(m,0,-.316,.424,.45,.105,.20,"jeep")
    for x in [-.22,.22]:
        for z in [-.23,.27]:
            box(m,x,z,.325,.13,.30,.077,"jeepLight")
        box(m,x,-.07,.414,.038,.33,.13,"jeep")
        branch(m,(x,-.335,.45),(x,-.295,.70),.015,.016,"iron")
        branch(m,(x,.10,.45),(x,.052,.70),.015,.015,"iron")
        box(m,x,-.46,.37,.075,.018,.060,"orange")
    box(m,0,-.132,.705,.53,.54,.048,"tentLight")
    box(m,0,.102,.515,.43,.022,.14,"glass")
    branch(m,(-.23,.097,.59),(.23,.097,.59),.014,.014,"iron")
    for x in [-.115,.115]:
        box(m,x,-.128,.422,.16,.18,.06,"seat")
        box(m,x,-.189,.484,.15,.035,.12,"seat")
        box(m,x,.47,.39,.09,.025,.061,"headlamp")
    for x in [-.066,-.033,0,.033,.066]:
        box(m,x,.47,.374,.013,.024,.07,"dark")
    box(m,0,.492,.287,.53,.077,.056,"iron")
    for x in [-.254,.254]:
        for z in [-.26,.27]:
            sign=1 if x>0 else -1
            branch(m,(x-.055,z,.166),(x+.055,z,.166),.162,.162,"tyre",16)
            branch(m,(x+.052*sign,z,.166),(x+.064*sign,z,.166),.081,.074,"jeepLight",12)
            branch(m,(x+.063*sign,z,.166),(x+.071*sign,z,.166),.04,.037,"iron",10)
    branch(m,(0,-.433,.413),(0,-.516,.413),.142,.142,"tyre",16)
    branch(m,(0,-.511,.413),(0,-.53,.413),.071,.071,"jeepLight",12)
    m.finish(COLLECTIONS["jeep"])
