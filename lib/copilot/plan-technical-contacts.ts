// Coordinates stay in the rendered page frame until the final conversion to
// percentages. In particular, a circle on a wide page is still a circle.
type Point={x:number;y:number};
type Device=Point&{kind:'equipment';label:string};
type Stroke={a:Point;b:Point;layer:string;label:string};
type View={width:number;height:number};
type Raster=View&{pixels:Uint32Array};
type Rect=Point&{u:number;v:number};
type Shape='circle'|'rectangle';
type Layer={id:string;label:string;only?:string};
type Read=(p:ArrayLike<number>,i:number)=>Point;
export type Outline={outline?:Shape};
type Contact=Point&{layer:string;label:string};
// Radius uses the longer page edge as a single isotropic reference.
export type Junction=Contact&{radius:number};
export type Port=Contact&{equipment:Device};

const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const center=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});

// Hollow polygonal symbols are also drawn as small closed polylines. Do not
// mistake their perimeter for wiring, even when the PDF omits the bounds.
export function compactLoop(path:ArrayLike<number>,read:Read,unit:number){
  if(path.length<13||path[0]!==0||path[3]!==1)return false;
  const start=read(path,1);
  let p=start;
  for(let i=3;i<path.length;i+=3){
    if(path[i]===4)return i>=12;
    if(path[i]!==1||i+2>=path.length)return false;
    p=read(path,i+1);
    if(distance(start,p)>unit*.025)return false;
  }
  return distance(start,p)<unit*.00001;
}

// Four quarter-circle cubics. Reject control points of arcs, ellipses,
// rounded rectangles and paths with holes or additional subpaths.
function circle(path:ArrayLike<number>,read:Read){
  if(path.length<31||path.length>33||path[0]!==0||
    path[3]!==2||path[10]!==2||path[17]!==2||path[24]!==2)return;
  for(let i=31;i<path.length;i++)if(path[i]!==4)return;
  const start=read(path,1),p=center(start,read(path,15)),r=distance(start,p);
  if(!(r>0&&Number.isFinite(r)))return;
  const sign=(start.x-p.x)*(read(path,8).y-p.y)-(start.y-p.y)*(read(path,8).x-p.x)>0?1:-1;
  let dx=start.x-p.x,dy=start.y-p.y;
  for(let j=4;j<=25;j+=7){
    const u=-sign*dy,v=sign*dx,k=.552285;
    if(distance(read(path,j),{x:p.x+dx+k*u,y:p.y+dy+k*v})>.055*r||
       distance(read(path,j+2),{x:p.x+u+k*dx,y:p.y+v+k*dy})>.055*r||
       distance(read(path,j+4),{x:p.x+u,y:p.y+v})>.035*r)return;
    dx=u;dy=v;
  }
  return {p,r};
}

// An axis-aligned bounding box alone does not establish an equipment
// contour. Verify all four sides, including the implicit closing edge.
export function outline(path:ArrayLike<number>,read:Read):Shape|undefined{
  if(circle(path,read))return 'circle';
  if(path.length<13||path.length>17||path[0]!==0||path[3]!==1||path[6]!==1||path[9]!==1)return;
  const a=read(path,1),b=read(path,4),c=read(path,7),d=read(path,10);
  if(path[12]===1){
    if(path.length<15||distance(a,read(path,13))>.0001)return;
  }else if(path[12]!==4)return;
  for(let i=path[12]===4?13:15;i<path.length;i++)if(path[i]!==4)return;
  const near=(a:number,b:number)=>Math.abs(a-b)<.0001;
  if((near(a.x,b.x)&&near(c.x,d.x)&&near(a.y,d.y)&&near(b.y,c.y))||
     (near(a.y,b.y)&&near(c.y,d.y)&&near(a.x,d.x)&&near(b.x,c.x)))return 'rectangle';
}

const services:Record<string,string[]>={
  'Circuit électrique':['Prise électrique','Tableau électrique','Équipement électrique','Luminaire','Luminaire suspendu','Ventilateur de plafond'],
  'Réseau incendie':['Sprinkler'],
  'Eau froide':['Vanne','Appareil sanitaire'],
  'Eau chaude':['Vanne','Appareil sanitaire'],
  'Évacuation sanitaire':['Appareil sanitaire'],
  'Gaine de ventilation':['Diffuseur CVC','Grille de reprise CVC','Équipement CVC'],
};

function centeredContact(box:Rect&Outline,p:Point,other:Point,tol:number){
  const u=(box.u-box.x)/2,v=(box.v-box.y)/2;
  const x=p.x-box.x-u,y=p.y-box.y-v;
  // A lead must end at the symbol's rim, directed into its centre.
  if(box.outline==='circle'){
    if(Math.abs(Math.hypot(x,y)-u)>tol)return false;
  }else if(!(Math.abs(x)<tol&&Math.abs(Math.abs(y)-v)<tol||
      Math.abs(y)<tol&&Math.abs(Math.abs(x)-u)<tol))return false;
  return (other.x-p.x)*x+(other.y-p.y)*y>.999*distance(p,other)*Math.hypot(x,y);
}

function dotVisible(sheet:Raster|undefined,view:View,p:Point,r:number){
  if(!sheet||sheet.pixels.length!==sheet.width*sheet.height)return true;
  const sx=sheet.width/view.width,sy=sheet.height/view.height;
  // A white knockout can be drawn on top of a previously filled dot.
  for(const [a,b] of [[0,0],[-.35,-.35],[-.35,.35],[.35,-.35],[.35,.35]]){
    const x=Math.floor((p.x+r*a)*sx),y=Math.floor((p.y+r*b)*sy);
    const c=sheet.pixels[y*sheet.width+x];
    if((c>>>24)<180||((c&255)+(c>>>8&255)+(c>>>16&255))>660)return false;
  }
  return true;
}

type Segment={a:Point;b:Point;stroke:Stroke};
function touches(p:Point,{a,b}:Segment,tol:number){
  if(p.x<Math.min(a.x,b.x)-tol||p.x>Math.max(a.x,b.x)+tol||
     p.y<Math.min(a.y,b.y)-tol||p.y>Math.max(a.y,b.y)+tol)return false;
  return Math.abs((b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x))<tol*distance(a,b);
}

// Require at least three distinct rays of the same network at the dot.
// Repeated strokes, hollow markers and a dot on an isolated line do not join.
function branches(p:Point,r:number,lines:Segment[],tol:number){
  const rays:Point[]=[];
  for(const line of lines){
    if(!touches(p,line,tol))continue;
    for(const q of [line.a,line.b]){
      const len=distance(p,q);
      if(len<=r+tol)continue;
      const x=(q.x-p.x)/len,y=(q.y-p.y)/len;
      if(rays.some(d=>d.x*x+d.y*y>.998))continue;
      rays.push({x,y});
      if(rays.length>=3)return true;
    }
  }
  return false;
}

export function technicalContacts(view:View,pct:(p:Point)=>Point,sheet?:Raster){
  const unit=Math.min(view.width,view.height);
  const dots=new Map<string,{p:Point;r:number;layer:Layer}>();
  const devices:{equipment:Device;box:Rect&Outline;only?:string}[]=[];
  const junctions:Junction[]=[],ports:Port[]=[];
  const raw=(p:Point)=>({x:p.x*view.width/100,y:p.y*view.height/100});
  function dot(path:ArrayLike<number>,read:Read,layer:Layer,filled:boolean,valid:(p:Point)=>boolean){
    const disk=circle(path,read);
    if(!disk||dots.size>=1000)return;
    const {p,r}=disk;
    if(!valid({x:p.x-r,y:p.y-r})||!valid({x:p.x+r,y:p.y+r}))return;
    const c=pct(p),key=JSON.stringify([layer.id,c.x,c.y]);
    if(!filled){dots.delete(key);return;}
    if(r>=unit*.00045&&r<=unit*.006)dots.set(key,{p,r,layer});
  }
  function device(equipment:Device,box:Rect&Outline,layer:Layer){
    if(box.outline)devices.push({equipment,box,only:layer.only});
  }
  function resolve(strokes:Stroke[]){
    if(!strokes.length||(!dots.size&&!devices.length))return;
    const tol=unit*.00008;
    const byLayer=new Map<string,Segment[]>();
    const all=strokes.map(stroke=>{
      const s={a:raw(stroke.a),b:raw(stroke.b),stroke};
      if(!byLayer.has(stroke.layer))byLayer.set(stroke.layer,[]);
      byLayer.get(stroke.layer)!.push(s);
      return s;
    });
    for(const {p,r,layer}of dots.values()){
      const lines=byLayer.get(layer.id);
      if(lines&&branches(p,r,lines,tol)&&dotVisible(sheet,view,p,r)){
        junctions.push({...pct(p),layer:layer.id,label:layer.label,radius:100*r/Math.max(view.width,view.height)});
      }
    }
    for(const [layer,segments]of byLayer){
      const label=segments[0].stroke.label;
      const eligible=devices.filter(d=>(!d.only||d.only===label)&&services[label]?.includes(d.equipment.label));
      if(!eligible.length)continue;
      for(const s of segments){
        if(distance(s.a,s.b)<unit*.002)continue;
        for(const [p,other] of [[s.a,s.b],[s.b,s.a]]){
          const matches=eligible.filter(d=>centeredContact(d.box,p,other,tol));
          if(matches.length!==1||all.some(t=>t!==s&&touches(p,t,tol)))continue;
          ports.push({...pct(p),layer,label,equipment:matches[0].equipment});
        }
      }
    }
  }
  return {junctions,ports,dot,device,resolve};
}
