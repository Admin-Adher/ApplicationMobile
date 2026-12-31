import {paintFinishes} from './volume-floor-materials';
import {defaultCeiling} from './volume-heights';
import { sofaGroups } from './volume-sofa-groups';
import type { FloorElevation } from './volume-elevation';
import { deskCut } from './volume-desk-returns';
import { wallEnds, wallGauge } from './volume-jamb-ends';
export { wallGauge } from './volume-jamb-ends';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom, type ProjectedFloor } from './volume-geometry';
import { showerRenderer } from './volume-shower-mesh';
import { fittingAtWall, fittingContacts, fittingRenderer } from './volume-service-mesh';

type Face=Point & {z:number};
type RGB=[number,number,number];
const clamp=(v:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,v));

type Kitchen=NonNullable<ProjectedFloor['kitchens']>[number];
function quadAt([a,b,c,d]:Point[],u:number,v:number){
  return {
    x:(a.x+(b.x-a.x)*u)*(1-v)+(d.x+(c.x-d.x)*u)*v,
    y:(a.y+(b.y-a.y)*u)*(1-v)+(d.y+(c.y-d.y)*u)*v,
  };
}
function subQuad(q:Point[],u:number,v:number,x:number,y:number){
  return [quadAt(q,u,v),quadAt(q,x,v),quadAt(q,x,y),quadAt(q,u,y)];
}
// A signed area test stays unchanged under orbit and foreshortening.
function kitchenBase(top:Point[],sink:Point[]){
  const [a,b,,d]=top;
  const side=(p:Point)=>(p.x-a.x)*(d.y-a.y)-(p.y-a.y)*(d.x-a.x);
  return (side(sink[0])+side(sink[2]))/side(b)>1
    ?subQuad(top,.345,.034,.986,.966):subQuad(top,.014,.034,.655,.966);
}

// Coordinates in the fixture's projected frame. Keep the shadow in the
// same frame as the porcelain even when the camera or the room is rotated.
const tank={left:.05,right:.95,center:.13,depth:.235};
const pan={center:.615,radius:.38,foot:.65};
export function panContact([a,b,,d]:Point[],wc:boolean):Point[][]{
  const at=(u:number,v:number)=>({x:a.x+(b.x-a.x)*u+(d.x-a.x)*v,y:a.y+(b.y-a.y)*u+(d.y-a.y)*v});
  const foot=Array.from({length:24},(_,i)=>{
    const theta=i*Math.PI/12;
    return at(.5+.49*pan.foot*Math.cos(theta),(wc?pan.center:.5)+(wc?pan.radius:.49)*pan.foot*Math.sin(theta));
  });
  if(!wc)return [foot];
  const front=tank.center+tank.depth/2,back=tank.center-tank.depth/2;
  return [foot,[at(tank.left,back),at(tank.right,back),at(tank.right,front),at(tank.left,front)]];
}

// Illustrative supports only. Resolve proximity in the basin's own axes
// so yaw, foreshortening and zoom cannot change the pairing.
export function vanityTops(f:ProjectedFloor):Point[][]{
  if(!f.basins.length)return [];
  const lines=[...f.walls,...f.openings,...f.doors,...f.passages,...f.jambs,...f.halls,
    ...f.sideAccess,...f.suiteAccess,...f.slidingAccess,...f.sliders,...f.thresholds,...f.posts,...f.rails];
  for(const path of f.footprints)path.forEach((a,i)=>lines.push({a,b:path[(i+1)%path.length]}));
  const fixtures=[...f.basins,...f.baths,...f.toilets,...f.bidets,...f.stairs,...f.beds,
    ...f.sofas,...f.armchairs,...f.lowTables,...f.sideTables,...f.tables,...f.chairs,...f.loungers,...f.coffeeTables,
    ...(f.kitchens??[]).flatMap(k=>[k.top,...k.seats]),
    ...f.wardrobes??[],...f.nightstands??[],...f.consoles??[],...f.bayCabinets??[],...f.benches??[]];
  const frames=f.basins.map((q,i)=>{
    if(f.basinFaces?.[i])return;
    if(f.insetCounters?.some(top=>insideRoom({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2},top)))return;
    const [a,b,,d]=q,ux=b.x-a.x,uy=b.y-a.y,vx=d.x-a.x,vy=d.y-a.y;
    const det=ux*vy-uy*vx;
    if(!(Math.abs(det)>1e-8))return;
    const local=(p:Point)=>({x:((p.x-a.x)*vy-(p.y-a.y)*vx)/det,y:((p.y-a.y)*ux-(p.x-a.x)*uy)/det});
    const at=(u:number,v:number)=>({x:a.x+ux*u+vx*v,y:a.y+uy*u+vy*v});
    const matches=f.basins.filter((other,j)=>{
      if(f.basinFaces?.[j])return false;
      if(q===other)return false;
      const [p,r,s,t]=other.map(local);
      const separation=Math.abs((p.x+s.x-1)/2);
      return separation>1.08&&separation<2&&Math.abs((p.y+s.y-1)/2)<.12&&
        Math.abs(Math.abs(r.x-p.x)-1)<.15&&Math.abs(t.y-p.y-1)<.15&&
        Math.abs(r.y-p.y)<.08&&Math.abs(t.x-p.x)<.08;
    });
    return {q,local,at,mate:matches.length===1?matches[0]:undefined};
  });
  const tops:Point[][]=[];
  const used=new Set<Point[]>();
  for(const frame of frames){
    if(!frame||used.has(frame.q))continue;
    const {q,local,at,mate}=frame;
    const pair=mate&&frames.some(t=>t?.q===mate&&t.mate===q)?mate:undefined;
    const points=pair?pair.map(local):[];
    const left=Math.min(0,...points.map(p=>p.x))-.12,right=Math.max(1,...points.map(p=>p.x))+.12;
    const back=Math.min(0,...points.map(p=>p.y))-.18,front=Math.max(1,...points.map(p=>p.y))+.12;
    // Test the whole slab, including short returns ending inside the gap.
    // Check separating axes of the rectangle, then the line's normal.
    const cross=lines.some(({a,b})=>{
      const p=local(a),r=local(b);
      if(Math.min(p.x,r.x)>right||Math.max(p.x,r.x)<left||Math.min(p.y,r.y)>front||Math.max(p.y,r.y)<back)return false;
      const dx=r.x-p.x,dy=r.y-p.y;
      return Math.abs(dx*(front+back-2*p.y)-dy*(left+right-2*p.x))<=Math.abs(dx)*(front-back)+Math.abs(dy)*(right-left);
    });
    const occupied=fixtures.some(other=>{
      if(other===q||other===pair)return false;
      const ring=other.map(local);
      return !ring.every(p=>p.x<left)&&!ring.every(p=>p.x>right)&&!ring.every(p=>p.y<back)&&!ring.every(p=>p.y>front);
    });
    if(pair)used.add(pair);
    if(cross||occupied){
      tops.push(q);
      if(pair)tops.push(pair);
    }else tops.push([at(left,back),at(right,back),at(right,front),at(left,front)]);
  }
  return tops;
}

// A small seamless limestone sample, generated once. Sample in floor
// coordinates so the grain follows the stone through pan, zoom and orbit.
let grain:Int8Array|undefined;
function limestone(){
  if(grain)return grain;
  const tile=new Int8Array(256*256);
  const wave=(x:number)=>Math.sin(x*Math.PI/128);
  let seed=217;
  for(let y=0;y<256;y++)for(let x=0;x<256;x++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const pore=seed/4294967296;
    const band=y+5*wave(x)+2*wave(3*x+y)+.7*wave(8*x-5*y);
    const vein=wave(band*9+x+2*wave(4*y));
    const cloud=wave(2*x+3*y)+wave(5*band-x)+.65*wave(7*x-8*y);
    const fleck=pore<.034?-12:pore>.957?7:7*(pore-.5);
    tile[(y<<8)+x]=Math.round(2.1*cloud+2*vein+fleck-(vein<-.94?4:0));
  }
  grain=tile;
  return tile;
}

// The nominal rise represents defaultCeiling metres in this projection.
// A manual ceiling changes the cut plane, never the scale of the furniture.
// If the plane is too low, keep the parts of each assembly in proportion.
export function renderElevation(profile:FloorElevation|undefined,rise:number,nominalRise:number){
  if(!profile)return;
  const unit=nominalRise/(rise*defaultCeiling);
  if(!(unit>0&&Number.isFinite(unit)))return;
  const height=(meters:number)=>Math.min(1,meters*unit);
  const wetUnit=Math.min(unit,1/profile.basinRim);
  return {
    opening:height(profile.opening),wardrobe:height(profile.wardrobe),nightstand:height(profile.nightstand),
    headboard:height(profile.headboard),headboardBase:profile.headboardBase*Math.min(unit,1/profile.headboard),
    tubRim:profile.tubRim*wetUnit,deck:(profile.tubRim-.04)*wetUnit,
    basinRim:height(profile.basinRim),counter:profile.counter*wetUnit,wetUnit,
  };
}

// Nearby corners alone do not prove the orientation of a dressing.
// Undo the projected tilt and require both fronts to face the aisle.
export function dressingSpan(a:Point,b:Point,first:Point[],last:Point[],sine:number){
  const dx=b.x-a.x,dy=(b.y-a.y)/sine;
  const facing=([p,q,,r]:Point[],sign:number)=>{
    const u=q.x-p.x,v=(q.y-p.y)/sine;
    return Math.abs(dx*u+dy*v)<.2*Math.abs(dx*v-dy*u)&&
      sign*((p.x-r.x)*dx+(p.y-r.y)*dy/sine)>0;
  };
  return facing(first,1)&&facing(last,-1);
}

// Small orthographic depth buffer, independent of WebGL and remote assets.
// At the same screen pixel a larger projected height is nearer the camera.
// Resolve junctions per pixel instead of painting walls by centre depth.
export function lightBuffer(width:number,height:number,rgba:Uint8ClampedArray,rise:number,
  tilt:number,blue:boolean,detail:boolean,nominalRise=rise,datum?:{origin:Point;axis:Point},profile?:FloorElevation) {
  const depth=new Float32Array(width*height);
  const sine=Math.sin(tilt);
  const white:RGB=blue?[225,233,255]:[246,242,237];
  const crown:RGB=blue?[237,245,255]:[255,254,251];
  // Scaled fixtures use illustrative metric heights independent of the
  // ceiling control. Unscaled drawings retain the nominal storey ratio.
  const unit=nominalRise/(rise*defaultCeiling);
  const levels=renderElevation(profile,rise,nominalRise);
  const stone:RGB=blue?[217,229,248]:[226,215,196];
  const stoneScale=nominalRise/(defaultCeiling*Math.cos(tilt));
  const tile=detail&&datum&&stoneScale>45?limestone():undefined;
  const dx=datum?.axis.x??1,dy=(datum?.axis.y??0)/sine;
  const density=144/(Math.max(1,stoneScale)*Math.max(.0001,Math.hypot(dx,dy)));
  const ux=dx*density,uy=dy*density;
  function face(p:Face[],rgb:RGB,shade:number,top:boolean) {
    const pattern=top&&rgb===stone?tile:undefined;
    const low=Math.max(0,Math.ceil(Math.min(...p.map(v=>v.y))-.5));
    const high=Math.min(height,Math.ceil(Math.max(...p.map(v=>v.y))-.5));
    for(let y=low;y<high;y++){
      let x0=Infinity,x1=-Infinity,z0=0,z1=0;
      for(let j=0;j<p.length;j++){
        const a=p[j],b=p[(j+1)%p.length];
        if((a.y>y+.5)===(b.y>y+.5))continue;
        const t=(y+.5-a.y)/(b.y-a.y),x=a.x+(b.x-a.x)*t,z=a.z+(b.z-a.z)*t;
        if(x<x0){x0=x;z0=z;}
        if(x>x1){x1=x;z1=z;}
      }
      if(!(x0<x1))continue;
      const dz=(z1-z0)/(x1-x0),end=Math.min(width,Math.ceil(x1-.5));
      const start=Math.max(0,Math.ceil(x0-.5));
      let u=0,v=0;
      if(pattern&&datum){
        const x=start+.5-datum.origin.x,row=(y+.5+p[0].z-datum.origin.y)/sine;
        u=x*ux+row*uy;v=row*ux-x*uy;
      }
      for(let x=start;x<end;x++){
        const k=y*width+x,z=z0+(x+.5-x0)*dz;
        if(depth[k]>z+.0001)continue;
        depth[k]=z;
        const h=z/rise;
        let light=top?shade:shade*(.89+.14*h-.106/(1+h*16));
        if(pattern){
          const col=Math.floor(u+(x-start)*ux)&255,row=Math.floor(v-(x-start)*uy)&255;
          light+=pattern[(row<<8)+col]/225;
        }
        const i=k*4;
        rgba[i]=rgb[0]*light;rgba[i+1]=rgb[1]*light;rgba[i+2]=rgb[2]*light;rgba[i+3]=255;
      }
    }
  }
  // Extrude a strip of fixed physical thickness, including the end returns.
  function strip(a:Point,b:Point,gauge:number,from=0,to=1,body=white,lid=crown,extend=0,finish=extend) {
    const dx=b.x-a.x,dy=(b.y-a.y)/sine,len=Math.hypot(dx,dy);
    if(!(len>.01))return;
    const u=dx/len,v=dy/len;
    const point=(p:Point,side:number,end:number)=>({
      x:p.x+u*end*(end<0?extend:finish)-v*side*gauge*.5,
      y:p.y+(v*end*(end<0?extend:finish)+u*side*gauge*.5)*sine,
    });
    const ring=[point(a,-1,-1),point(b,-1,1),point(b,1,1),point(a,1,-1)];
    prism(ring,from,to,body,lid);
  }
  // Fill the measured face only up to the visible side of the existing
  // wall. Both edges can have different bearings in a tapered lining.
  function lining([a,b,c,d]:Point[],gauge:number){
    const toward=(p:Point,q:Point)=>{
      const dx=q.x-p.x,dy=(q.y-p.y)/sine,t=Math.min(1,gauge*.5/Math.max(.001,Math.hypot(dx,dy)));
      return {x:p.x+t*dx,y:p.y+t*dy*sine};
    };
    const ring=[a,b,toward(c,b),toward(d,a)];
    if((b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x)<0)ring.reverse();
    prism(ring,0,1,white,crown);
  }
  function prism(ring:Point[],from:number,to:number,body:RGB,lid:RGB){
    const lift=(p:Point,f:number)=>({x:p.x,y:p.y-f*rise,z:f*rise});
    const top=ring.map(p=>lift(p,to));
    for(let i=0;i<ring.length;i++){
      const n=(i+1)%ring.length, p=ring[i],q=ring[n];
      if(q.x>=p.x)continue;
      const nx=(q.y-p.y)/sine,ny=p.x-q.x;
      // Cool light from the upper left and a diffuse bounce off the slab.
      const light=.9+.124*(-nx*.93+ny*.38)/Math.max(.001,Math.hypot(nx,ny));
      face([lift(p,from),lift(q,from),top[n],top[i]],body,light,false);
    }
    face(top,lid,1,true);
  }
  function post(a:Point,b:Point,gauge:number,square=false){
    // Only a measured square has two equal dimensions. Undo the tilt
    // on its printed edge before applying the same depth in plan.
    const span=Math.hypot(a.x-b.x,(a.y-b.y)/sine);
    if(!square||!(span>0&&span<=4*gauge))return strip(a,b,gauge*.93);
    strip(a,b,span,0,1,blue?[212,224,246]:[227,224,218],blue?[226,237,254]:[197,193,184]);
  }
  function opening(a:Point,b:Point,gauge:number) {
    // Symbolic glazing only. Sill, head and mullion heights are illustrative.
    const glass:RGB=blue?[208,220,246]:[233,235,239],frame:RGB=[150,151,154];
    const along=(f:number)=>({x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f});
    strip(a,b,gauge,0,.19);
    strip(a,b,gauge*.58,.19,.91,glass,glass);
    strip(a,b,gauge,.91,1);
    strip(a,b,gauge*1.03,.185,.21,frame,[235,235,237]);
    strip(a,b,gauge*.83,.88,.92,frame,frame);
    const length=Math.hypot(a.x-b.x,(a.y-b.y)/sine);
    const post=Math.min(.09,Math.max(1,gauge*.16)/length);
    for(const t of (length>gauge*6?[0,.5,1]:[0,1])){
      strip(along(Math.max(0,t-post*.64)),along(Math.min(1,t+post*.64)),gauge*.81,.20,.89,frame,frame);
    }
  }
  // Only confirmed interior spans receive a head. The ordinary cutaway
  // has no reliable opening height and leaves the lintel off.
  const timber:RGB=blue?[148,178,224]:[179,154,124];
  function lintel(a:Point,b:Point,gauge:number){
    if(levels&&levels.opening<1)strip(a,b,gauge,levels.opening,1);
  }
  function jamb(a:Point,b:Point,gauge:number){
    strip(a,b,gauge*1.04,0,levels?.opening??.76,timber,timber);
  }
  function doorway(a:Point,b:Point,gauge:number){
    const along=(f:number)=>({x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f});
    strip(a,b,gauge*.89,0,.012,timber,blue?[192,211,243]:[218,204,182]);
    for(const t of [0,1]){
      const inside=t===0?.08:.92;
      jamb(along(t),along(inside),gauge);
    }
    lintel(a,b,gauge);
  }
  // An interior track is neither a facade bay nor a pair of solid
  // walls. Draw both leaves at rest on separate, parallel guides.
  function track(a:Point,b:Point,gauge:number){
    const dx=b.x-a.x,dy=(b.y-a.y)/sine,span=Math.hypot(dx,dy);
    if(!(span>.01))return;
    const frame:RGB=blue?[104,142,191]:[128,140,146];
    const panel:RGB=blue?[187,211,242]:[211,222,224];
    const pos=(t:number,d:number)=>({x:a.x+dx*t-d*dy/span,y:a.y+sine*(dy*t+d*dx/span)});
    // Keep the two staggered runners legible from directly above. A
    // frame-coloured sill used to hide both offsets in the plan view.
    const scale=levels?levels.opening/.845:1;
    strip(a,b,gauge*.58,0,.022*scale,frame,blue?[192,211,243]:[223,224,220]);
    for(const dir of [-1,1]){
      const at=(t:number)=>pos((dir<0?0:.49)+.51*t,dir*gauge*.14);
      strip(at(0),at(1),gauge*.15,.022*scale,.82*scale,panel,panel);
      strip(at(0),at(1),gauge*.19,.82*scale,.84*scale,frame,frame);
      const inset=Math.min(.09,.34*gauge/span);
      for(const t of [0,1])strip(at(t),at(t===0?inset:1-inset),gauge*.19,.022*scale,.84*scale,frame,frame);
      const end=dir<0?1:0;
      strip(at(end),at(end===0?inset:1-inset),gauge*.28,.84*scale,.845*scale,frame,blue?[76,117,166]:[85,101,108]);
    }
    lintel(a,b,gauge);
  }
  function swing(a:Point,b:Point,gauge:number){
    const dx=b.x-a.x,dy=(b.y-a.y)/sine;
    // Show one closed leaf. Its travel is a floor marking, not an
    // extra door or another solid surface through the passage.
    const top=levels?.opening??.75;
    strip(a,b,gauge*.22,levels?top/30:.025,top,timber,timber);
    lintel(a,b,gauge);
    const tint:RGB=blue?[139,165,203]:[174,164,146];
    for(const sign of [-1,1]){
      let last=b;
      for(let j=1;j<=16;j++){
        const angle=sign*j*Math.PI/32,u=Math.cos(angle),v=Math.sin(angle);
        const point={x:a.x+dx*u-dy*v,y:a.y+(dy*u+dx*v)*sine};
        strip(last,point,gauge*.045,0,.003,tint,tint);
        last=point;
      }
    }
  }
  function slider(a:Point,b:Point,gauge:number,panels?:number) {
    // Slider tracks, unlike a punched window, run down to the floor.
    const glass:RGB=blue?[188,212,247]:[214,225,230],frame:RGB=[132,141,150];
    const along=(f:number)=>({x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f});
    strip(a,b,gauge*.28,0,.91,glass,glass);
    strip(a,b,gauge*.84,0,.05,frame,frame);
    strip(a,b,gauge*.7,.866,.91,frame,frame);
    strip(a,b,gauge,.91,1);
    const length=Math.hypot(a.x-b.x,(a.y-b.y)/sine);
    const post=Math.min(.09,Math.max(1,gauge*.15)/length);
    const count=panels===2||panels===4||panels===5||panels===6?panels:3;
    for(let i=0;i<=count;i++){
      const t=i/count;
      strip(along(Math.max(0,t-post*.6)),along(Math.min(1,t+post*.6)),gauge*.62,.045,.9,frame,frame);
    }
  }
  // Local coordinates run from the headboard to the foot of a drawn bed.
  // Only the footprint comes from the source. Linen is a visual convention.
  function bed(r:Point[]) {
    const [a,b,,d]=r;
    const at=(x:number,y:number)=>({x:a.x+x*(b.x-a.x)+y*(d.x-a.x),y:a.y+x*(b.y-a.y)+y*(d.y-a.y)});
    const length=Math.hypot(a.x-d.x,(a.y-d.y)/sine);
    const h=levels?Math.min(levels.headboard/.296,clamp(length*Math.cos(tilt)/nominalRise,.46,1.15)*nominalRise/rise)
      :clamp(length*Math.cos(tilt)/rise,.46,1.15);
    const box=(x0:number,x1:number,y0:number,y1:number,z0:number,z1:number,color:RGB,top:RGB)=>
      strip(at(x0,(y0+y1)/2),at(x1,(y0+y1)/2),length*(y1-y0),z0*h,z1*h,color,top);
    const linen:RGB=blue?[226,237,254]:[255,253,248],oat:RGB=blue?[187,202,233]:[175,151,126];
    box(.02,.98,levels?.048:.02,.99,0,.137,oat,oat);
    box(.025,.975,levels?.048:.06,.98,.136,.239,linen,linen);
    box(.02,.98,.33,1,.195,.255,oat,blue?[215,226,249]:[210,189,167]);
    box(.02,.98,.29,.36,.225,.273,linen,linen);
    box(.062,.485,.08,.267,.233,.296,oat,linen);
    box(.515,.938,.08,.267,.233,.296,oat,linen);
    const runner:RGB=blue?[120,149,203]:[126,157,154];
    box(.019,.981,.75,.91,.252,.263,runner,runner);
    if(levels)strip(at(0,.024),at(1,.024),length*.048,levels.headboardBase,levels.headboard,oat,linen);
    else box(0,1,0,.048,0,.416,oat,linen);
  }
  // a–b follows the measured back edge. Heights, seams and upholstery
  // are illustrative. Keep the whole assembly inside its printed extent.
  function livingPiece([a,b,c,d]:Point[],kind:'sofas'|'armchairs'|'lowTables',corner?:'main'|'side'){
    if([a,b,c,d].every(p=>p.x<0)||[a,b,c,d].every(p=>p.x>width)||
       [a,b,c,d].every(p=>p.y<0)||[a,b,c,d].every(p=>p.y>height+rise))return;
    const at=(u:number,v:number)=>({x:a.x+(b.x-a.x)*u+(d.x-a.x)*v,y:a.y+(b.y-a.y)*u+(d.y-a.y)*v});
    const depth=Math.hypot(a.x-d.x,(a.y-d.y)/sine);
    const timber:RGB=blue?[135,155,192]:[149,117,90],oak:RGB=blue?[196,214,238]:[210,177,140];
    if(kind==='lowTables'){
      for(const v of [.17,.83])strip(at(.12,v),at(.88,v),depth*.075,0,.113,timber,timber);
      strip(at(.04,.5),at(.96,.5),depth*.85,.045,.055,timber,oak);
      strip(at(0,.5),at(1,.5),depth,.11,.13,timber,oak);
      return;
    }
    const chair=kind==='armchairs';
    const fabric:RGB=blue?[173,198,231]:chair?[133,164,159]:[210,194,177];
    const linen:RGB=blue?[213,227,249]:chair?[166,192,185]:[242,230,212];
    const accent:RGB=blue?[123,157,208]:[122,158,153];
    // Taper the top of each upholstered part. A larger exponent rounds
    // the armchair while preserving the straighter lines of the sofa.
    const n=detail?20:8;
    function cushion(u:number,v:number,w:number,h:number,bottom:number,top:number,r:number,color:RGB){
      const shape=(x:number)=>Math.sign(x)*Math.abs(x)**r;
      const rim=(scale:number,z:number)=>Array.from({length:n},(_,i)=>{
        const angle=i*2*Math.PI/n;
        const p=at(u+.5*w*shape(Math.cos(angle))*scale,v+.5*h*shape(Math.sin(angle))*scale);
        return {x:p.x,y:p.y-z*rise,z:z*rise};
      });
      const base=rim(1,bottom),lip=rim(1,top-.014),cap=rim(.91,top);
      for(let i=0;i<n;i++){
        const j=(i+1)%n;
        const dx=lip[j].x-lip[i].x,dy=(lip[j].y-lip[i].y)/sine;
        const shade=.91+.105*dy/Math.max(.001,Math.hypot(dx,dy));
        face([base[i],base[j],lip[j],lip[i]],color,shade,false);
        face([lip[i],lip[j],cap[j],cap[i]],color,.51+.5*shade,true);
      }
      face(cap,color,1,true);
    }
    if(chair){
      cushion(.5,.53,.74,.72,0,.12,1,timber);
      cushion(.5,.55,.88,.88,.095,.16,.78,linen);
      const arm=(i:number)=>at(.5+.445*Math.cos(i*Math.PI/14),.52-.46*Math.sin(i*Math.PI/14));
      for(let i=0;i<14;i++)strip(arm(i),arm(i+1),depth*.105,.08,.28,fabric,linen,depth*.013);
      for(const x of [.055,.945])strip(at(x,.51),at(x,.87),depth*.105,.08,.28,fabric,linen);
      return;
    }
    strip(at(.07,.5),at(.93,.5),depth*.83,0,.06,timber,timber);
    cushion(.5,.5,.995,.98,.045,.124,.23,fabric);
    if(corner){
      // The modules meet at the start of their back edges. Keep that
      // seat open and continue the backrest around the outer corner.
      const span=Math.hypot(b.x-a.x,(b.y-a.y)/sine);
      const end=Math.min(.14,.20*depth/span),nSeats=clamp(Math.round(span/depth),1,6);
      const pitch=(1-end)/nSeats;
      cushion(1-end/2,.5,end,.98,.09,.221,.28,fabric);
      for(let i=0;i<nSeats;i++){
        const x=(i+.5)*pitch;
        cushion(x,.61,pitch*.99,.755,.117,.164,.25,linen);
        cushion(x,.145,pitch,.29,.11,.297,.34,fabric);
      }
      if(corner==='main')cushion(end*.5,.643,end,.71,.11,.297,.34,fabric);
      if(detail&&nSeats>1)cushion(1-end-pitch*.5,.39,pitch*.69,.21,.158,.255,.47,accent);
      return;
    }
    for(const x of [.044,.956])cushion(x,.5,.087,.98,.09,.221,.28,fabric);
    for(let i=0;i<3;i++){
      const x=.23+i*.27;
      cushion(x,.61,.269,.755,.117,.164,.25,linen);
      cushion(x,.17,.27,.325,.11,.297,.34,fabric);
    }
    if(detail){
      cushion(.21,.39,.19,.205,.158,.255,.47,accent);
      cushion(.79,.41,.19,.215,.158,.255,.47,accent);
    }
  }
  function lounger([a,b,c,d]:Point[]) {
    const span=Math.hypot(a.x-b.x,(a.y-b.y)/sine);
    const mid=(p:Point,q:Point)=>({x:(p.x+q.x)/2,y:(p.y+q.y)/2});
    const frame:RGB=blue?[138,162,200]:[166,137,110];
    const cushion:RGB=blue?[210,224,246]:[247,239,220];
    strip(mid(a,b),mid(d,c),span,0,.105,frame,frame);
    strip(mid(a,b),mid(d,c),span*.9,.10,.165,frame,cushion);
    strip(a,d,span*.13,.09,.235,frame,frame);
  }
  // Extrude either winding of a fitted panel, including tapered ends.
  function panel(points:Point[],from:number,to:number,body:RGB,lid:RGB){
    const [a,b,,d]=points;
    prism((b.x-a.x)*(d.y-a.y)<(b.y-a.y)*(d.x-a.x)?points.slice().reverse():points,from,to,body,lid);
  }
  // Keep the surround lower than both the bath rim and recessed well.
  function bathDeck(points:Point[]){
    const top=levels?.deck??.52*unit,base=levels?top-.035*levels.wetUnit:.485*unit;
    panel(points,0,base,blue?[186,203,225]:[211,199,181],stone);
    panel(points,base,top,stone,stone);
  }
  function bedsideShelf(q:Point[]){
    const top=levels?.nightstand??.24*.82;
    const trim:RGB=blue?[135,159,201]:[132,95,67];
    panel(q,top-.005,top+.009,trim,trim);
    panel(subQuad(q,.01,.054,.99,.99),top+.009,top+.011,trim,blue?[205,221,242]:[199,164,128]);
  }
  // The footprint comes from the drawing. The shelves and the low work
  // surface are visual conventions and carry no measured elevation.
  function serviceModule(q:Point[],shelf:boolean){
    const dark:RGB=blue?[91,117,166]:[90,111,118];
    const steel:RGB=blue?[161,186,222]:[164,180,180];
    const top:RGB=blue?[204,218,244]:[212,222,221];
    const h=Math.min(.76,(shelf?1.72:.88)*unit);
    if(shelf){
      for(const s of [.035,.88])for(const t of [.035,.88])
        panel(subQuad(q,s,t,s+.085,t+.085),0,h,dark,steel);
      for(const f of [.09,.37,.65,.93]){
        panel(q,h*f,h*(f+.05),steel,top);
      }
    }else{
      panel(subQuad(q,.08,.08,.92,.92),0,h*.14,dark,steel);
      panel(subQuad(q,.025,.025,.975,.975),h*.14,h*.9,steel,top);
      panel(q,h*.9,h*.96,dark,steel);
      panel(q,h*.96,h,steel,top);
    }
  }
  function recyclingUnit(q:Point[]){
    const shell:RGB=blue?[121,150,197]:[114,141,139];
    const trim:RGB=blue?[195,214,241]:[212,222,215];
    const dark:RGB=blue?[51,76,108]:[50,72,76];
    const h=Math.min(.57,unit*1.04);
    panel(subQuad(q,.055,.06,.945,.94),0,h*.09,dark,dark);
    panel(subQuad(q,.012,.015,.988,.985),h*.09,h*.92,shell,shell);
    // Two recessed mouths. Draw the lid around the voids, not over them.
    panel(subQuad(q,.006,.008,.994,.992),h*.92,h*.94,dark,dark);
    for(const [u,v,x,y] of [[.006,.008,.994,.19],[.006,.72,.994,.992],
      [.006,.19,.12,.72],[.44,.19,.52,.72],[.84,.19,.994,.72]]){
      panel(subQuad(q,u,v,x,y),h*.94,h,trim,trim);
    }
    for(const u of [.12,.52]){
      panel(subQuad(q,u,.19,u+.32,.72),h*.94,h*.952,dark,dark);
      panel(subQuad(q,u+.045,.644,u+.275,.718),h*.952,h*.99,shell,shell);
    }
  }
  function wallPanel(points:Point[]){panel(points,0,1,white,crown);}
  function backing(points:Point[]){
    panel(points,levels?.headboardBase??0,levels?.headboard??.32,
      blue?[187,202,233]:[175,151,126],blue?[208,220,246]:[204,180,158]);
  }
  function vanity(points:Point[],cabinet=false,fitted=false,abutment?:Point[],service=false,flush=false){
    const [a,b,c,d]=points;
    const at=(u:number,v:number)=>({
      x:(a.x+(b.x-a.x)*u)*(1-v)+(d.x+(c.x-d.x)*u)*v,
      y:(a.y+(b.y-a.y)*u)*(1-v)+(d.y+(c.y-d.y)*u)*v,
    });
    const inset=(u:number,v:number)=>[at(u,flush?0:v),at(1-u,flush?0:v),at(1-u,1-v),at(u,1-v)];
    const base:RGB=blue?[138,159,192]:[149,123,98],wood:RGB=blue?[182,202,229]:[215,190,161];
    if(fitted||(levels&&!cabinet&&!service)){
      const top=levels?.counter??.80*unit,under=levels?top-.035*levels.wetUnit:.765*unit;
      const toe=.075*(levels?.wetUnit??unit);
      panel(inset(.04,.11),0,toe,base,base);
      panel(inset(.01,.035),toe,under,wood,wood);
      if(abutment){
        // Full side panel between the two tops, flush with the bath.
        // Keep the ordinary toe recess on the rest of the vanity.
        const [p,,,q]=abutment;
        const behind=(r:Point)=>({x:r.x+(a.x-d.x)*.07,y:r.y+(a.y-d.y)*.07});
        panel([p,q,behind(q),behind(p)],0,under,stone,stone);
      }
      panel(points,under,top,stone,stone);
      return;
    }
    panel(inset(.08,.12),0,.033,base,base);
    panel(inset(.025,.045),.033,.228,wood,wood);
    if(cabinet){
      panel(inset(.008,.01),.228,.306,wood,stone);
      panel(inset(.2,.475),.306,.312,base,wood);
    }else panel(points,.228,.25,stone,stone);
  }
  // The first edge faces the aisle. Keep the recessed base, illustrative
  // door leaves and hardware inside the measured footprint, even for a
  // tapered bay or a mirrored return. Only the plan outline is measured.
  function wardrobe(points:Point[],kind:'wardrobes'|'nightstands'|'consoles'|'bayCabinets'|'benches'='wardrobes',tables:Point[][]=[],single=false){
    if(points.length!==4||!points.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y))||
       points.every(p=>p.x<0)||points.every(p=>p.x>width)||
       points.every(p=>p.y<0)||points.every(p=>p.y>height+rise))return;
    const [a,b,c,d]=points;
    const span=(p:Point,q:Point)=>Math.hypot(p.x-q.x,(p.y-q.y)/sine);
    const run=span(a,b),depth=(span(a,d)+span(b,c))*.5;
    if(!(depth>.1&&run>.1&&Math.abs((b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x))>.01))return;
    const count=single||kind==='nightstands'?1:clamp(Math.round(run/depth),1,10);
    // Both models finish at z=.82, including their top board.
    const vertical=levels&&kind==='wardrobes'?levels.wardrobe/.82:levels&&kind==='nightstands'?levels.nightstand/.82:
      kind==='nightstands'?.24:kind==='consoles'?.32:kind==='benches'?.20:kind==='bayCabinets'?.74:1;
    const edge:RGB=blue?[110,136,179]:[132,94,66];
    const oak:RGB=blue?[173,195,228]:[207,167,119];
    const cap:RGB=blue?[198,217,243]:[226,197,158];
    const pull:RGB=blue?[102,126,161]:[110,88,60];
    const at=(u:number,v:number,z:number):Face=>({
      x:(a.x+(b.x-a.x)*u)*(1-v)+(d.x+(c.x-d.x)*u)*v,
      y:(a.y+(b.y-a.y)*u)*(1-v)+(d.y+(c.y-d.y)*u)*v-z*rise*vertical,z:z*rise*vertical,
    });
    const plank=(left:number,right:number,front:number,back:number,lo:number,hi:number,
      color:RGB,top:RGB,shade=1)=>{
      const rect=(z:number)=>[at(left,front,z),at(right,front,z),at(right,back,z),at(left,back,z)];
      const base=rect(lo),lid=rect(hi);
      for(let i=0;i<4;i++){
        const j=(i+1)%4;
        face([base[i],base[j],lid[j],lid[i]],color,shade*(i===0?1:i===2?.86:.9),false);
      }
      face(lid,top,shade,true);
    };
    if(kind==='benches'){
      plank(.03,.97,.07,.93,0,.62,edge,oak);
      plank(.006,.994,.01,.99,.62,.86,oak,blue?[203,218,238]:[221,209,187]);
      return;
    }
    if(kind==='nightstands'||kind==='consoles'){
      const cut=kind==='consoles'&&deskCut(points,tables,sine);
      if(cut){
        // The circular table occupies the break in the fitted front.
        for(const [lo,hi] of [[0,cut.l],[cut.h,1]]){
          plank(lo+.005,hi-.005,.12,.98,0,.10,edge,edge);
          plank(lo,hi,.05,1,.10,.65,oak,edge);
          plank(lo,hi,0,1,.65,.71,oak,cap);
        }
        plank(cut.l,cut.h,cut.depth,1,0,.71,oak,cap);
        return;
      }
      plank(.026,.974,.14,.95,0,.12,edge,edge);
      plank(.006,.994,.073,.994,.12,.76,edge,oak);
      const n=kind==='consoles'?Math.max(1,Math.round(count*.62)):1;
      for(let j=0;j<n;j++){
        const l=(j+.018)/n,r=(j+.982)/n;
        plank(l,r,.024,.08,.14,.73,oak,oak,j%2?.99:1.04);
        if(detail&&run/n>10)plank(l+.3/n,r-.3/n,.004,.03,.58,.619,pull,cap);
      }
      if(kind==='consoles'){
        plank(0,1,0,1,.76,.816,oak,edge);
        plank(.007,.993,.045,.995,.816,.82,edge,blue?[205,221,242]:[200,166,132]);
      }else plank(0,1,0,1,.76,.82,oak,blue?[210,224,242]:[218,193,166]);
      return;
    }
    plank(.018,.982,.13,.98,0,.037,edge,edge);
    plank(0,1,.085,1,.037,.81,oak,edge);
    plank(.006,.994,.075,.086,.04,.81,edge,edge);
    // Narrow shadow reveals separate the front edges from the continuous
    // oak cap. A few subtle bands follow the grain along the long axis.
    plank(0,1,.107,1,.81,.82,oak,cap);
    if(detail&&depth>12){
      for(const [v,w,shade] of [[.135,.018,1.055],[.21,.07,.98],[.39,.029,.97],[.54,.12,1.015],[.81,.031,.975]]){
        face([at(0,v,.82),at(1,v,.82),at(1,v+w,.82),at(0,v+w,.82)],cap,shade,true);
      }
    }
    for(let i=0;i<count;i++){
      const left=(i+.014)/count,right=(i+.986)/count;
      plank(left,right,.026,.086,.04,.816,oak,oak,i%2?.985:1.02);
      if(i>0&&i%2===0&&run/count>12){
        const x=i/count,g=.012/count;
        face([at(x-g,.108,.82),at(x+g,.108,.82),at(x+g,1,.82),at(x-g,1,.82)],cap,.88,true);
      }
      if(detail&&run/count>6){
        const x=i%2?left+.076/count:right-.076/count;
        plank(x-.017/count,x+.017/count,.003,.027,.325,.474,pull,cap);
        // Matching end grain at each door joint reads from directly above.
        face([at(left,.026,.816),at(right,.026,.816),at(right,.053,.816),at(left,.053,.816)],cap,1,true);
      }
    }
  }
  // Local coordinates follow the printed fixture, including rotated units.
  // Extrude rounded ceramic shells with a recessed bowl. Only horizontal
  // dimensions come from the drawing. Keep utility sinks independent.
  function fixture([a,b,c,d]:Point[],kind:'baths'|'basins'|'toilets'|'bidets'|'serviceSinks',tap?:{u:number;v:number},rectangular=false,hand=false,fitted=false,wallTap=false){
    if([a,b,c,d].every(p=>p.x<0)||[a,b,c,d].every(p=>p.x>width)||
       [a,b,c,d].every(p=>p.y<0)||[a,b,c,d].every(p=>p.y>height+rise))return;
    const wc=kind==='toilets',bidet=kind==='bidets',tub=kind==='baths';
    const porcelain:RGB=blue?[191,210,239]:[225,233,235],bowl:RGB=blue?[163,192,226]:[175,196,202];
    const chrome:RGB=blue?[105,140,188]:[121,146,153];
    const pos=(u:number,v:number)=>({x:a.x+(b.x-a.x)*u+(d.x-a.x)*v,y:a.y+(b.y-a.y)*u+(d.y-a.y)*v});
    const depth=Math.hypot(a.x-d.x,(a.y-d.y)/sine);
    const measured=kind==='basins'||tub?levels:undefined;
    const top=measured?(tub?measured.tubRim:measured.basinRim):fitted?(tub?.56:.88)*unit:wc||bidet?.154:tub?.20:.30;
    // A counter is solid in the depth buffer. Keep the recessed well
    // above its face even when a low-profile ceramic rim is specified.
    const recess=measured?(tub?.03*measured.wetUnit:clamp((top-measured.counter)*.9,0,.055*measured.wetUnit)):
      fitted?(tub?.03:.055)*unit:.036;
    const base=tub||wc||bidet?0:measured?measured.counter-.03*measured.wetUnit:fitted?.77*unit:top-.075;
    const hardware=measured?measured.wetUnit*defaultCeiling:1;
    const above=(offset:number)=>measured?Math.min(1,top+offset*hardware):top+offset;
    const n=detail?32:12;
    const ring=(radius:number,z:number,round:number)=>{
      const power=(x:number)=>Math.sign(x)*Math.abs(x)**round;
      return Array.from({length:n},(_,i)=>{
        const t=2*Math.PI*i/n;
        const p=pos(.5+.49*radius*power(Math.cos(t)),(wc?pan.center:.5)+(wc?pan.radius:.49)*radius*power(Math.sin(t)));
        return {...p,y:p.y-z*rise,z:z*rise};
      });
    };
    const join=(lower:Face[],upper:Face[],color:RGB,flat:boolean)=>{
      for(let i=0;i<n;i++){
        const j=(i+1)%n;
        face([lower[i],lower[j],upper[j],upper[i]],color,flat?1:.91+.08*Math.sin(2*Math.PI*i/n),flat);
      }
    };
    const rim=ring(1,top,wc?1:bidet?.82:hand?.21:.38);
    const lip=ring(wc?.66:hand?.82:rectangular?.61:.79,top,tub?.57:rectangular?.32:1);
    const well=ring(wc?.42:hand?.70:rectangular?.48:.66,top-recess,tub?.57:rectangular?.32:1);
    join(ring(wc||bidet?pan.foot:.92,base,wc||bidet?1:.38),rim,porcelain,false);
    face(well,bowl,1,true);
    join(well,lip,porcelain,false);
    join(lip,rim,crown,true);
    if(wc){
      strip(pos(tank.left,tank.center),pos(tank.right,tank.center),depth*tank.depth,0,.285,porcelain,crown);
      strip(pos(.44,tank.center),pos(.56,tank.center),depth*.05,.285,.289,chrome,chrome);
    }else if(hand){
      // A wall-hung basin has a flat mounting flange behind the rounded rim.
      strip(pos(.12,.031),pos(.88,.031),depth*.064,above(-.071),top,porcelain,crown);
      strip(pos(.46,.065),pos(.54,.065),depth*.10,top,above(.045),chrome,chrome);
      strip(pos(.5,.065),pos(.5,.56),depth*.075,above(.035),above(.045),chrome,chrome);
      strip(pos(.45,.32),pos(.55,.32),depth*.07,above(-.036),above(-.03),chrome,chrome);
    }else if(tub&&tap){
      const {u,v}=tap,unit=Math.min(depth,Math.hypot(a.x-b.x,(a.y-b.y)/sine));
      const x=u<.5?.046:.954,y=v<.5?.046:.954;
      strip(pos(x-.06,y),pos(x+.06,y),unit*.105,above(-.03),above(.048),chrome,chrome);
      strip(pos(x,y),pos(u,v),unit*.065,above(.038),above(.052),chrome,chrome);
      strip(pos(.46,.5),pos(.54,.5),unit*.065,top-recess,top-recess+.007*hardware,chrome,chrome);
    }else{
      if(!wallTap){
        strip(pos(.455,.085),pos(.545,.085),depth*.075,top,above(.035),chrome,chrome);
        strip(pos(.47,.165),pos(.53,.165),depth*.19,above(.025),above(.035),chrome,chrome);
      }
      strip(pos(.46,.31),pos(.54,.31),depth*.04,top-recess,measured?Math.min(top,top-recess+.006*hardware):top-recess+.006,chrome,chrome);
    }
  }
  // Illustrative heights in metres. Only the outlines supplied by the
  // detector carry equipment or seats. Keep the dining end clear below.
  function kitchen({top,sink,hob,hobStyle,seats,single}:Kitchen){
    const points=[...top,...seats.flat()];
    if(points.every(p=>p.x<0)||points.every(p=>p.x>width)||
       points.every(p=>p.y<0)||points.every(p=>p.y>height+rise))return;
    const m=Math.min(unit,1/1.26);
    const timber:RGB=blue?[153,176,213]:[175,138,103],oak:RGB=blue?[187,204,233]:[218,188,153];
    const dark:RGB=blue?[68,89,127]:[78,73,65],steel:RGB=blue?[138,165,203]:[149,163,168];
    const silver:RGB=blue?[188,211,240]:[210,219,220],fabric:RGB=blue?[170,197,231]:[150,178,171];
    const span=(p:Point,q:Point)=>Math.hypot(p.x-q.x,(p.y-q.y)/sine);
    const fine=detail&&span(sink[0],sink[1])>20;
    const box=(q:Point[],lo:number,hi:number,body:RGB,lid=body)=>panel(q,lo*m,hi*m,body,lid);
    const lift=(p:Point,z:number)=>({x:p.x,y:p.y-z*m*rise,z:z*m*rise});
    const disc=(q:Point[],u:number,v:number,rx:number,ry:number,z:number,round=1)=>{
      const power=(x:number)=>Math.sign(x)*Math.abs(x)**round;
      const n=fine?24:8;
      return Array.from({length:n},(_,i)=>{
        const t=i*2*Math.PI/n;
        return lift(quadAt(q,u+rx*power(Math.cos(t)),v+ry*power(Math.sin(t))),z);
      });
    };
    const base=seats.length?kitchenBase(top,sink):subQuad(top,.014,.034,.986,.966);
    box(subQuad(base,.02,.08,.98,.92),0,.085,dark);
    box(subQuad(base,.003,.022,.997,.978),.085,.855,timber);
    // Flush wood fronts and a narrow shadow gap below the stone.
    for(let i=0;i<5;i++){
      const lo=i/5+.002,hi=(i+1)/5-.002;
      box(subQuad(base,lo,.004,hi,.025),.092,.827,oak);
      box(subQuad(base,lo,.975,hi,.996),.092,.827,oak);
    }
    // Leave a real opening through the slab. Filling the whole top first
    // would occlude both inset bowls in the depth buffer.
    for(let i=0;i<4;i++){
      const j=(i+1)%4;
      box([top[i],top[j],sink[j],sink[i]],.855,.90,stone);
    }
    box(sink,.855,.863,steel);
    for(const u of single?[.5]:[.26,.74]){
      const rim=disc(sink,u,.48,single?.47:.235,.475,.909,.2);
      const lip=disc(sink,u,.48,single?.43:.208,.415,.909,.22);
      const well=disc(sink,u,.48,single?.38:.176,.35,.865,.25);
      face(well,steel,1,true);
      for(let i=0;i<rim.length;i++){
        const j=(i+1)%rim.length;
        face([well[i],well[j],lip[j],lip[i]],silver,.81+.09*Math.sin(i*2*Math.PI/rim.length),true);
        face([lip[i],lip[j],rim[j],rim[i]],silver,1,true);
      }
      face(disc(sink,u,.49,.038,.071,.868),dark,1,true);
      if(fine)face(disc(sink,u,.49,.027,.049,.87),silver,1,true);
    }
    const tap=(u:number,v:number)=>quadAt(sink,u,v);
    const gauge=span(sink[0],sink[3])*.07;
    const mount=single?.5:.39,spout=single?.5:.29;
    strip(tap(mount-.025,.94),tap(mount+.025,.94),gauge*1.35,.90*m,.94*m,dark,silver);
    strip(tap(mount-.018,.94),tap(mount+.018,.94),gauge,.93*m,1.22*m,dark,steel);
    strip(tap(mount,.96),tap(spout,.47),gauge,1.18*m,1.22*m,dark,steel);
    strip(tap(spout-.018,.49),tap(spout+.018,.49),gauge,1.135*m,1.22*m,dark,silver);
    if(hob){
      const glass:RGB=blue?[48,70,111]:[55,61,64];
      box(hob,.90,.915,steel,silver);
      box(subQuad(hob,.02,.03,.98,.97),.915,.92,glass);
      if(hobStyle==='outlined'){
        // A separate inset and four fine diagonals, without making
        // assumptions about fuel, controls or individual burners.
        const rim=subQuad(hob,.028,.044,.972,.956);
        const centre=subQuad(hob,.33,.29,.67,.71);
        for(let i=0;i<4;i++){
          const j=(i+1)%4;
          face([rim[i],rim[j],centre[j],centre[i]].map(p=>lift(p,.924)),
            glass,[1.12,1.04,.92,.99][i],true);
          if(fine)strip(rim[i],centre[i],Math.min(.9,span(hob[0],hob[1])*.009),.924*m,.926*m,steel,steel);
        }
        box(centre,.924,.928,steel);
        box(subQuad(centre,.025,.04,.975,.96),.928,.93,glass);
      }else{
        if(fine){
          const grate:RGB=blue?[82,107,152]:[89,96,98];
          for(let i=1;i<=9;i++)box(subQuad(hob,.02,i/10-.014,.98,i/10+.014),.92,.926,grate);
          for(const x of [.34,.66])box(subQuad(hob,x-.006,.04,x+.006,.96),.92,.93,steel);
        }
        const ratio=Math.min(2.4,span(hob[0],hob[1])/span(hob[0],hob[3]));
        for(const [x,y,r] of [[.18,.28,.086],[.18,.72,.093],[.5,.5,.122],[.82,.28,.093],[.82,.72,.086]]){
          face(disc(hob,x,y,r,r*ratio,.934),silver,1,true);
          face(disc(hob,x,y,r*.79,r*ratio*.79,.94),glass,1,true);
          if(fine)face(disc(hob,x,y,r*.48,r*ratio*.48,.942),steel,1,true);
        }
      }
    }
    for(const q of seats){
      // Edge 0–3 faces away from the worktop. Leave the space below
      // the seat open, including in the low-detail orbit preview.
      for(const u of [.12,.87])for(const v of [.14,.86])
        box(subQuad(q,u-.04,v-.04,u+.04,v+.04),0,.61,timber);
      box(subQuad(q,.84,.14,.90,.86),.20,.232,timber);
      box(subQuad(q,.08,.065,.95,.935),.58,.616,timber,oak);
      if(!fine){
        box(subQuad(q,.09,.07,.94,.93),.616,.65,fabric);
        box(subQuad(q,.015,.07,.13,.93),.60,.91,timber,fabric);
        continue;
      }
      const edge=disc(q,.52,.5,.44,.45,.616,.35),pad=disc(q,.52,.5,.41,.42,.65,.35);
      for(let i=0;i<edge.length;i++){
        const j=(i+1)%edge.length;
        face([edge[i],edge[j],pad[j],pad[i]],fabric,.92,true);
      }
      face(pad,fabric,1,true);
      // The short curved back wraps the outside of the seat.
      const back=(t:number)=>quadAt(q,.065+.14*(2*t-1)**2,.06+.88*t);
      const thick=span(q[0],q[1])*.11;
      for(let i=0;i<6;i++)strip(back(i/6),back((i+1)/6),thick,.60*m,.91*m,timber,oak,thick*.1);
    }
  }
  function patioPiece([a,b,c,d]:Point[],chair:boolean,slats=false) {
    const span=Math.hypot(a.x-b.x,(a.y-b.y)/sine);
    const mid=(p:Point,q:Point)=>({x:(p.x+q.x)/2,y:(p.y+q.y)/2});
    const frame:RGB=blue?[129,152,188]:[138,110,85];
    const top:RGB=blue?[199,216,240]:chair?[165,183,173]:[213,185,151];
    const height=chair?.153:.12;
    strip(mid(a,b),mid(d,c),span*.69,0,height-.02,frame,frame);
    strip(mid(a,b),mid(d,c),span,height-.025,height,frame,top);
    if(chair&&slats&&detail&&span>12){
      const on=(p:Point,q:Point,u:number)=>({x:p.x+(q.x-p.x)*u,y:p.y+(q.y-p.y)*u});
      const run=Math.hypot(a.x-d.x,(a.y-d.y)/sine);
      for(let j=0;j<7;j++){
        const f=(j+.5)/7,start=on(a,d,f),end=on(b,c,f);
        strip(on(start,end,.14),on(start,end,.98),run*.112,height,height+.006,frame,blue?[186,206,237]:[195,206,193]);
      }
    }
    if(chair)strip(a,d,span*.16,height-.02,.27,frame,top);
  }
  // Circular symbols are stored in square bounds. Long dining tops
  // carry their four measured corners, with the long side first.
  function diningTable(points:Point[],square=false) {
    const [a,b,,d]=points;
    const length=Math.hypot(b.x-a.x,(b.y-a.y)/sine);
    const width=Math.hypot(d.x-a.x,(d.y-a.y)/sine);
    if(!(width>0&&length>0))return;
    if(!square&&length<width*1.7)return roundTable(points);
    const edge:RGB=blue?[127,154,202]:[141,112,85];
    const top:RGB=blue?[204,221,245]:[216,188,153];
    const at=(u:number,v:number)=>({x:a.x+(b.x-a.x)*u+(d.x-a.x)*v,
      y:a.y+(b.y-a.y)*u+(d.y-a.y)*v});
    // Illustrative pedestal supports and height, contained in the top.
    for(const t of [.22,.78])strip(at(t,.21),at(t,.79),width*.14,0,.70*unit,edge,edge);
    const cross=(b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x);
    prism(cross<0?points.slice().reverse():points,.70*unit,.75*unit,edge,top);
  }
  function roundTable([a,b,c]:Point[]) {
    const base={x:(a.x+c.x)/2,y:(a.y+c.y)/2};
    const radius=Math.hypot(a.x-b.x,(a.y-b.y)/sine)/2;
    const edge:RGB=blue?[127,154,202]:[141,112,85];
    const top:RGB=blue?[204,221,245]:[216,188,153];
    const pos=(x:number,y:number)=>({x:base.x+x*radius,y:base.y+y*radius*sine});
    strip(pos(-.27,0),pos(.27,0),radius*.54,0,.156,edge,edge);
    const slices=detail?36:14;
    const ring=(z:number)=>Array.from({length:slices},(_,i)=>{
      const angle=i*2*Math.PI/slices;
      const p=pos(Math.cos(angle),Math.sin(angle));
      return {x:p.x,y:p.y-z*rise,z:z*rise};
    });
    const rim=ring(.18),underside=ring(.148);
    for(let i=0;i<slices;i++){
      const j=(i+1)%slices;
      face([underside[i],underside[j],rim[j],rim[i]],edge,.88+.1*Math.sin(i*2*Math.PI/slices),false);
    }
    face(rim,top,1,true);
  }
  // A numbered flight has an observed direction. Fit all treads inside
  // the run and follow the upper floor when its spacing is known.
  function platform(points:Point[],height:number){
    const ring=points.slice();
    if(ring.length!==4)return;
    const [a,b,,d]=ring;
    if((b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x)<0)ring.reverse();
    prism(ring,Math.max(0,height-.055),height,blue?[126,149,183]:[176,156,132],blue?[207,224,246]:[237,228,214]);
  }
  function stair(points:Point[],steps:number,ascent:1|-1,factor=1,base=0,full=factor) {
    if(points.length!==4 || !Number.isInteger(steps)||steps<2||steps>48 ||
       (ascent!==1 && ascent!==-1))return;
    const [a,b,c,d]=points;
    const at=(p:Point,q:Point,t:number)=>({x:p.x+(q.x-p.x)*t,y:p.y+(q.y-p.y)*t});
    const depth=Math.hypot(d.x-a.x,(d.y-a.y)/sine)/steps;
    if(!(depth>0))return;
    const width=Math.hypot(b.x-a.x,(b.y-a.y)/sine);
    if(!(width>0&&factor>0&&factor<=4))return;
    const riser:RGB=blue?[111,134,170]:[155,130,101];
    const lip:RGB=blue?[100,124,170]:[125,100,75];
    const step=factor/steps;
    for(let i=0;i<steps;i++){
      const along=(i+.5)/steps, z=step*(ascent===1?i+1:steps-i);
      const shade=Math.round((1-z/factor)*50);
      const tread:RGB=blue?[222-shade,236-shade,255-shade]:[247-shade,231-shade,210-shade];
      // The stair slab follows the slope. A solid triangular block would
      // close the entire space beneath a flight when seen from the side.
      strip(at(a,d,along),at(b,c,along),depth*1.005,Math.max(0,base+z-step*2.15),base+z,riser,tread);
      const nose=along-ascent*.415/steps;
      strip(at(a,d,nose),at(b,c,nose),depth*.16,base+z-step*.15,base+z,riser,lip);
    }
    if(width<5 || steps<5)return;
    // Illustrative slim handrails and supports, inside the detected width.
    // All interpolations stay in the local frame even after a camera orbit.
    const metal:RGB=blue?[49,78,125]:[78,75,69];
    const glint:RGB=blue?[141,167,197]:[189,169,137];
    const railHeight=Math.min(.32*unit,.36*full), gauge=Math.min(width*.043,depth*.17);
    for(const side of [.052,.948]){
      const start=at(a,b,side),end=at(d,c,side);
      const support=(i:number)=>{
        const p=at(start,end,(i+.5)/steps);
        const z=base+step*(ascent===1?i+1:steps-i);
        const half=gauge/(2*width);
        const v=at(a,d,(i+.5)/steps),w=at(b,c,(i+.5)/steps);
        strip(at(v,w,side-half),at(v,w,side+half),gauge,z,z+railHeight,metal,glint);
        return {...p,y:p.y-(z+railHeight)*rise,z:(z+railHeight)*rise};
      };
      const low=support(0),high=support(steps-1);
      const pieces=Math.ceil((steps-1)/5);
      for(let j=1;j<pieces;j++)support(Math.round(j*(steps-1)/pieces));
      const dx=high.x-low.x,dy=high.y-low.y;
      const h=Math.max(.001,Math.hypot(dx,dy));
      const shift=(p:Face,s:number)=>({x:p.x-s*gauge*dy/h,y:p.y+s*gauge*dx/h,z:p.z});
      face([shift(low,-.65),shift(high,-.65),shift(high,.65),shift(low,.65)],metal,1,true);
      face([shift(low,-.53),shift(high,-.53),shift(high,-.16),shift(low,-.16)],glint,1,true);
    }
  }
  // Short-range contact shadow where a near return meets a wall. Suppress
  // sampling on the bright top cut and at distant, unrelated occluders.
  function finish() {
    if(!detail)return;
    const steps=Array.from({length:9},(_,i)=>Math.round(1+rise*.0028*i*i));
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const k=y*width+x,z=depth[k];
      if(z<=0||z>=rise-.001)continue;
      let v=0;
      for(let sample=0;sample<steps.length;sample++){
        const r=steps[sample];
        const left=x>=r?depth[k-r]-z:0,right=x+r<width?depth[k+r]-z:0;
        if(left>r*.5&&left<rise*.85)v+=.008;
        if(right>r*.5&&right<rise*.85)v+=.007;
      }
      if(v>0)for(let i=k*4;i<k*4+3;i++)rgba[i]*=1-v;
    }
  }
  const furniture=fittingRenderer({width,height,rise,sine,unit,blue,detail,panel,strip,quadAt,subQuad,serviceModule});
  const shower=showerRenderer({sine,unit,rise,blue,detail,quadAt,subQuad,face,panel});
  const fitting=(kind:Parameters<typeof furniture>[0],q:Point[],floor?:Point[],backing?:[number,number],cabinet?:Point[],sharedFloor=false)=>{
    if(q.length===4&&q.every(p=>Number.isFinite(p.x+p.y))){
      if(kind==='wcBowl'||kind==='washBasin')return fixture(q,kind==='wcBowl'?'toilets':'basins');
      if(kind==='shower')return shower(q,floor,backing,sharedFloor);
      if(kind==='closetBay')return wardrobe([q[2],q[3],q[0],q[1]],'wardrobes',[],true);
      if(kind==='bidetBowl')return fixture(q,'bidets');
      if(kind==='bathTub')return fixture(q,'baths',{u:.86,v:.72},false,false,true);
      if(kind==='vanityDouble'||kind==='vanitySingle'||kind==='vanityRight'){
        // One continuous cabinet. The first edge carries the wall taps,
        // so the two bowls keep their spacing when the plan turns.
        vanity(cabinet??q,false,true,undefined,false,!!cabinet);
        const double=kind==='vanityDouble',right=kind==='vanityRight';
        const centers=double?[.27,.77]:[right?.73:.5];
        const radius=double?.10:right?.13:.18;
        if(detail){
          const n=double?4:2,scale=levels?.wetUnit??unit;
          const lip=(levels?.counter??.80*unit)-.048*scale;
          const wood:RGB=blue?[155,182,214]:[196,161,125],metal:RGB=blue?[99,141,197]:[112,120,119];
          for(let i=0;i<n;i++){
            const start=.014+i*.972/n,end=start+.972/n-.005;
            panel(subQuad(q,start,.96,end,.98),.088*scale,lip,wood,wood);
            const c=(start+end)/2,r=.10/n;
            panel(subQuad(q,c-r,.98,c+r,.997),lip-.09*scale,lip-.063*scale,metal,metal);
          }
        }
        for(const x of centers){
          fixture(subQuad(q,x-radius,.36,x+radius,.89),'basins',undefined,true,false,true,true);
          const base=levels?.counter??.80*unit,top=(levels?.basinRim??.88*unit)+.10*(levels?.wetUnit??unit);
          const chrome:RGB=blue?[105,140,188]:[121,146,153];
          const p=quadAt(q,x,.075),end=quadAt(q,x,.51);
          const g=.09*Math.hypot(end.x-p.x,(end.y-p.y)/sine);
          strip(p,quadAt(q,x,.12),g*1.5,base,top,chrome,chrome);
          strip(p,end,g,top-.026*unit,top,chrome,chrome);
        }
        return;
      }
    }
    return furniture(kind,q);
  };
  return {platform,strip,bedsideShelf,serviceModule,fitting,recyclingUnit,lining,wallPanel,bathDeck,post,track,swing,vanity,backing,wardrobe,fixture,opening,doorway,jamb,lintel,slider,bed,stair,livingPiece,lounger,roundTable,diningTable,patioPiece,kitchen,finish};
}

function rings(paths:Point[][]) {
  const shape=new Path2D();
  for(const path of paths){
    if(path.length<3)continue;
    shape.moveTo(path[0].x,path[0].y);
    for(let i=1;i<path.length;i++)shape.lineTo(path[i].x,path[i].y);
    shape.closePath();
  }
  return shape;
}

export function paintModel(canvas:HTMLCanvasElement,scene:ProjectedFloor[],w:number,h:number,
  padX:number,padY:number,focus:string|undefined,assembled:boolean,moving:boolean,inspectStair?:number,cutaway=false,showFinishes=true) {
  if(!(w>0 && h>0 && scene.length && typeof Path2D!=='undefined'))return false;
  const scale=Math.min(moving ? .92 : 1.9,Math.sqrt((moving?600000:2100000)/(w*h)),4096/Math.max(w,h));
  const width=Math.ceil(w*scale),height=Math.ceil(h*scale);
  if(canvas.width!==width)canvas.width=width;
  if(canvas.height!==height)canvas.height=height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if(!ctx)return false;
  ctx.setTransform(scale,0,0,scale,padX*scale,padY*scale);
  ctx.clearRect(-padX,-padY,width/scale,height/scale);
  const light=document.createElement('canvas');
  // Use a local depth origin at the foot of the stairs. In particular,
  // descending treads sit below the floor's normal zero-depth plane.
  function flightLayer(ctx:CanvasRenderingContext2D,f:ProjectedFloor,index:number,blue:boolean,cutaway:boolean){
    const run=f.stairRuns[index],polygon=f.stairs[index];
    if(!run?.ascent||!polygon)return;
    const delta=run.arrival ? f.rise*f.stairFactor : 0;
    const exterior=run.exterior;
    const complete=[...polygon,...exterior?.tail??[],...exterior?.entry??[],...cutaway?[]:exterior?.bridge??[]];
    const xs=complete.map(p=>p.x),ys=complete.map(p=>p.y);
    const x0=Math.max(0,Math.floor((padX+Math.min(...xs)-2)*scale));
    const y0=Math.max(0,Math.floor((padY+Math.min(...ys)+delta-f.rise*(f.stairFactor+.4)-2)*scale));
    const x1=Math.min(width,Math.ceil((padX+Math.max(...xs)+2)*scale));
    const y1=Math.min(height,Math.ceil((padY+Math.max(...ys)+delta+2)*scale));
    if(x1<=x0||y1<=y0)return;
    light.width=x1-x0;light.height=y1-y0;
    const part=light.getContext('2d',{willReadFrequently:true});
    if(!part)return;
    const pixels=part.createImageData(light.width,light.height);
    const mesh=lightBuffer(light.width,light.height,pixels.data,f.rise*scale,f.tilt,blue,!moving,
      (f.nominalRise??f.rise)*scale);
    const screen=(p:Point)=>({x:(padX+p.x)*scale-x0,y:(padY+p.y+delta)*scale-y0});
    const upper=polygon.map(screen),factor=f.stairFactor;
    if(exterior?.tail&&exterior.lowerSteps){
      // Divide the same rise at the measured landing. Both sections share
      // the same step height, even when the flight changes its bearing.
      const lower=exterior.tail.map(screen),n=exterior.lowerSteps;
      const join=factor*n/run.steps;
      mesh.stair(lower,n,-1,join,0,factor);
      mesh.platform([upper[3],upper[2],lower[1],lower[0]],join);
      mesh.stair(upper,run.steps-n,-1,factor-join,join,factor);
      if(!cutaway&&exterior.bridge)mesh.platform(exterior.bridge.map(screen),factor);
    }else{
      mesh.stair(upper,run.steps,run.ascent,factor*(exterior?.visibleFraction??1),0,factor);
    }
    if(exterior&&!cutaway)mesh.platform(exterior.entry.map(screen),run.arrival?factor:0);
    mesh.finish();
    part.putImageData(pixels,0,0);
    ctx.save();
    if(!cutaway&&!exterior){
      const opening=rings([polygon]);
      ctx.fillStyle=blue?'#465f82':'#60584e';ctx.fill(opening);
      ctx.clip(opening);
    }else if(!moving){
      ctx.shadowOffsetY=9*scale;ctx.shadowColor='rgba(28,38,53,.22)';ctx.shadowBlur=14*scale;
    }
    ctx.resetTransform();
    ctx.drawImage(light,x0,y0);
    ctx.restore();
  }
  const base=scene[0];
  const anchor=base.guides;
  if(anchor && !assembled){
    ctx.save();
    ctx.setLineDash([2,4]);ctx.lineWidth=1;
    ctx.strokeStyle='rgba(77,83,115,.45)';
    for(const level of scene.slice(1)){
      if(!level.guides)continue;
      // Registration guides are paper coordinates, never extra structure.
      const dy=level.guides[0].y-anchor[0].y;
      const ends=[0,1,2,3].map(i=>anchor[i]).sort((a,b)=>a.x-b.x);
      for(const p of [ends[0],ends[3]]){
        ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(p.x,p.y+dy);ctx.stroke();
      }
      if(!level.cover && level.footprints.length>1 && base.footprints.length){
        ctx.save();ctx.translate(0,dy);
        ctx.strokeStyle='rgba(80,94,129,.39)';ctx.setLineDash([4,3]);
        ctx.stroke(rings(base.footprints));ctx.restore();
      }
    }
    ctx.restore();
  }
  for(const f of scene){
    const paths=f.footprints.length?f.footprints:f.rooms.map(r=>r.points);
    if(!paths.length)continue;
    const slab=rings(paths);
    const blue=scene.length>1&&f.active;
    const {edge,rise}=f;
    const vanities=[...vanityTops(f),...f.insetCounters,...f.serviceCounters];
    const gauge=wallGauge(f.nominalRise??rise,f.tilt);
    const fittings=f.fittings?.map(q=>fittingAtWall(q,f.walls,Math.sin(f.tilt),gauge,scale));
    const thickness=clamp(rise*.105,2,13);
    const walls=new Path2D();
    for(const wall of f.walls){
      walls.moveTo(wall.a.x,wall.a.y);
      walls.lineTo(wall.b.x,wall.b.y);
    }
    ctx.save();
    ctx.lineJoin='round';
    const through=assembled?f.stairs.filter((_,i)=>f.stairRuns[i]?.paired):[];
    ctx.save();
    if(through.length){
      // Reveal the existing lower flight through its registered opening.
      // Clip the slab and its shadows together, including edge openings.
      const visible=rings(through);
      visible.rect(-padX,-padY,w,h);
      ctx.clip(visible,'evenodd');
    }
    if(f.cover){
      // A low roof plane, not a walkable level. Never add a room, a
      // vertical perimeter or a measurement. Keep stair voids independent.
      const border=rings([f.cover.outer]);
      const roof=rings([f.cover.outer,...f.stairs]);
      ctx.save();
      ctx.translate(0,thickness);
      ctx.fillStyle=blue?'#8ea6ce':'#c3c0bd';
      if(!moving){
        ctx.shadowOffsetY=scale*(assembled?3:12);
        ctx.shadowColor='rgba(44,40,47,.23)';ctx.shadowBlur=scale*(assembled?6:20);
      }
      ctx.fill(roof,'evenodd');
      ctx.restore();
      ctx.save();
      const finish=ctx.createLinearGradient(edge.left,edge.top,edge.right,edge.bottom);
      finish.addColorStop(0,blue?'#dce7fa':'#e6e7e6');
      finish.addColorStop(.52,blue?'#e7edfc':'#f0eeea');
      finish.addColorStop(1,blue?'#d5e0f6':'#dbdddb');
      ctx.fillStyle=finish;
      ctx.fill(roof,'evenodd');
      ctx.strokeStyle=blue?'#456dde':'#aca69e';
      ctx.lineWidth=blue?1.4:1;ctx.stroke(border);
      ctx.strokeStyle=blue?'#a7bce2':'#cecac4';ctx.stroke(rings([f.cover.inner]));
      if(!moving){
        // Catch the shadows of the actual walls on this roof alone.
        ctx.clip(roof,'evenodd');
        ctx.shadowOffsetX=scale*Math.min(36,rise*.55);
        ctx.shadowOffsetY=scale*Math.min(40,rise*.72);
        ctx.shadowColor='rgba(53,50,45,.21)';
        ctx.shadowBlur=scale*clamp(rise*.4,3,26);
        ctx.fillStyle='rgba(72,66,59,.8)';
        ctx.fill(slab,'evenodd');
      }
      ctx.restore();
    }
    ctx.save();
    ctx.translate(0,thickness);
    ctx.fillStyle=blue?'#96ade0':'#bdb8b3';
    if(!moving){
      ctx.shadowOffsetY=(f.cover?thickness*.7:clamp(rise*.3,6,25))*scale;
      ctx.shadowOffsetX=clamp(rise*.12,3,14)*scale;
      ctx.shadowColor='rgba(40,34,41,.25)';
      ctx.shadowBlur=scale*(f.cover?6:clamp(rise*.54,10,42));
    }
    ctx.fill(slab,'evenodd');
    ctx.shadowColor='rgba(40,36,39,.2)';
    ctx.shadowBlur=moving?0:scale*6;
    ctx.shadowOffsetX=0;ctx.shadowOffsetY=moving?0:scale*3;
    ctx.fill(slab,'evenodd');
    if(blue&&!assembled){
      ctx.shadowColor='transparent';
      ctx.lineWidth=2;ctx.strokeStyle='#205eff';ctx.stroke(slab);
    }
    ctx.restore();
    const stone=ctx.createLinearGradient(edge.left,edge.top,edge.right,edge.bottom);
    stone.addColorStop(0,blue?'#dce7ff':'#ebe6df');
    stone.addColorStop(.52,blue?'#eaf0ff':'#f6f1ed');
    stone.addColorStop(1,blue?'#d4e2ff':'#ece6de');
    ctx.fillStyle=stone;
    ctx.fill(slab,'evenodd');
    ctx.save();
    ctx.clip(slab,'evenodd');
    if(showFinishes)paintFinishes(ctx,f,rings,moving,blue);
    // A restrained finish distinguishes the measured outdoor side of
    // a threshold. The colour and the parapet height are illustrative.
    // Exterior paving shares only this finish. The walk remains level and open.
    for(const deck of [...f.decks,...f.walkways??[]]){
      const [a,b]=deck;
      const finish=ctx.createLinearGradient(a.x,a.y,b.x,b.y);
      finish.addColorStop(0,blue?'#c2d5ee':'#d7c6b3');
      finish.addColorStop(.28,blue?'#d1e1f7':'#eadac6');
      finish.addColorStop(1,blue?'#d8e6fa':'#ede2d1');
      ctx.fillStyle=finish;
      ctx.fill(rings([deck]));
    }
    // A flat rug follows the slab, beneath contact shadows and furniture.
    for(const rug of f.rugs){
      const [a,b,c]=rug;
      const textile=ctx.createLinearGradient(a.x,a.y,c.x,c.y);
      textile.addColorStop(0,blue?'#c3d6f1':'#d6cebf');
      textile.addColorStop(1,blue?'#dce8f8':'#e5ded2');
      ctx.fillStyle=textile;
      ctx.fill(rings([rug]));
      if(!moving){
        const center={x:(a.x+c.x)/2,y:(a.y+c.y)/2};
        ctx.lineWidth=clamp(Math.hypot(a.x-b.x,a.y-b.y)*.006,.4,2);
        ctx.strokeStyle=blue?'#b4cbe7':'#c3b9a7';
        for(const scale of [.91,.955]){
          const inset=rug.map(p=>({x:center.x+(p.x-center.x)*scale,y:center.y+(p.y-center.y)*scale}));
          ctx.stroke(rings([inset]));
        }
      }
    }
    if(f.active && focus){
      const selected=f.rooms.find(r=>r.id===focus);
      if(selected){
        const path=rings([selected.points]);
        ctx.fillStyle='rgba(41,104,255,.39)';
        ctx.fill(path);ctx.lineWidth=3;ctx.strokeStyle='#184af6';ctx.stroke(path);
      }
    }
    if(!moving){
      if(f.fittings?.length||f.recycling?.length||f.equipment?.length||f.racks?.length||f.kitchens?.length||f.sofas.length||f.beds.length||f.loungers.length||f.tables.length||f.baths.length||vanities.length||f.toilets.length||f.bidets.length||f.wardrobes?.length||f.nightstands?.length||f.consoles?.length||f.bayCabinets?.length||f.benches?.length){
        ctx.save();
        ctx.shadowColor='rgba(68,49,33,.42)';
        ctx.shadowOffsetY=scale*rise*.055;
        ctx.shadowBlur=scale*rise*.11;
        // Keep contact shadows under the feet. A solid quadrilateral
        // beneath a curved chair would look like a second plinth.
        const inset=(r:Point[],scale:number)=>{
          const center={x:(r[0].x+r[2].x)/2,y:(r[0].y+r[2].y)/2};
          return r.map(p=>({x:center.x+(p.x-center.x)*scale,y:center.y+(p.y-center.y)*scale}));
        };
        const lounge=[...f.sofas,...f.lowTables].map(r=>inset(r,.85));
        for(const q of fittings??[])lounge.push(...fittingContacts(q,Math.sin(f.tilt),subQuad));
        for(const {top,sink,seats} of f.kitchens??[])lounge.push(inset(seats.length?kitchenBase(top,sink):top,.92));
        for(const kind of ['wardrobes','nightstands','consoles','bayCabinets','benches'] as const)
          for(const cabinet of f[kind]??[])lounge.push(inset(cabinet,.93));
        for(const chair of [...f.armchairs,...f.sideTables])lounge.push(inset(chair,.59));
        ctx.fillStyle='#cec8bc'; ctx.fill(rings([...f.baths,...vanities.map(r=>inset(r,.8)),
          ...f.toilets.flatMap(q=>panContact(q,true)),...f.bidets.flatMap(q=>panContact(q,false)),...f.beds,
          ...lounge,...f.recycling??[],...f.equipment??[],...f.racks??[],...f.loungers,...f.chairs,...f.coffeeTables]));
        ctx.restore();
      }
      // Low sun, broad sky and contact occlusion. Clip the shadows to the
      // measured surface so light cannot create a bridge over a courtyard.
      ctx.strokeStyle='#b9b4b1';
      ctx.lineWidth=gauge*.91;
      for(const [blur,dx,dy,color] of [[.33,.16,.095,.34],[.11,.02,.02,.32],[.052,0,0,.3]]){
        ctx.shadowBlur=scale*Math.min(36,Math.max(1,blur*rise));
        ctx.shadowOffsetX=scale*dx*rise;
        ctx.shadowOffsetY=scale*dy*rise;
        ctx.shadowColor='rgba(51,41,39,'+color+')';
        ctx.stroke(walls);
      }
    }
    ctx.restore();
    ctx.restore();
    // Without a direction on this sheet keep a recessed stair symbol.
    // Count the visible intervals without guessing a second flight.
    for(const [i,stair] of f.stairs.entries()){
      const run=f.stairRuns[i];
      if(run?.ascent){
        if(run.exterior||(run.arrival && !(assembled&&run.paired)))flightLayer(ctx,f,i,blue,false);
        continue;
      }
      const shape=rings([stair]);
      ctx.fillStyle=blue?'#c2d2ef':'#d9c9b4';ctx.fill(shape);
      ctx.strokeStyle=blue?'#637da5':'#857057';ctx.lineWidth=.85;ctx.stroke(shape);
      const [a,b,c,d]=stair;
      const len=Math.hypot((a.x-d.x),(a.y-d.y)/Math.sin(f.tilt));
      const span=Math.hypot(a.x-b.x,(a.y-b.y)/Math.sin(f.tilt));
      const ticks=run?.steps??clamp(Math.round(4*len/Math.max(1,span)),5,24);
      ctx.beginPath();
      for(let j=1;j<ticks;j++){
        ctx.moveTo(a.x+(d.x-a.x)*j/ticks,a.y+(d.y-a.y)*j/ticks);
        ctx.lineTo(b.x+(c.x-b.x)*j/ticks,b.y+(c.y-b.y)*j/ticks);
      }
      ctx.stroke();
    }
    // Bound the depth and colour allocations to the visible floor.
    const x0=Math.max(0,Math.floor((padX+edge.left-gauge*2)*scale));
    const x1=Math.min(width,Math.ceil((padX+edge.right+gauge*2)*scale));
    const upper=f.stairRuns.some(run=>run?.ascent&&!run.arrival)?f.stairFactor+.4:f.stairFactor;
    const y0=Math.max(0,Math.floor((padY+edge.top-rise*upper-gauge*2)*scale));
    const y1=Math.min(height,Math.ceil((padY+edge.bottom+gauge*2)*scale));
    if(x1>x0 && y1>y0){
      light.width=x1-x0;light.height=y1-y0;
      const part=light.getContext('2d',{willReadFrequently:true});
      if(!part)return false;
      const pixels=part.createImageData(light.width,light.height);
      const screen=(p:Point)=>({x:(padX+p.x)*scale-x0,y:(padY+p.y)*scale-y0});
      const m=f.texture?.matrix;
      const datum=m?{origin:screen({x:m[4],y:m[5]}),axis:{x:m[0],y:m[1]}}:undefined;
      const mesh=lightBuffer(light.width,light.height,pixels.data,rise*scale,f.tilt,blue,!moving,
        (f.nominalRise??rise)*scale,datum,f.elevation);
      for(const deck of f.decks)for(let j=0;j<3;j++){
        const a=screen(deck[j]),b=screen(deck[j+1]),g=gauge*scale;
        mesh.strip(a,b,g*.66,0,.24,undefined,undefined,g*.30);
        mesh.strip(a,b,g*.75,.24,.27,blue?[164,182,214]:[194,182,163],undefined,g*.32);
      }
      for(const {a,b} of f.rails)mesh.strip(screen(a),screen(b),gauge*scale*.72,0,.12);
      for(const q of f.recycling??[])mesh.recyclingUnit(q.map(screen));
      for(const q of f.equipment??[])mesh.serviceModule(q.map(screen),false);
      for(const q of f.racks??[])mesh.serviceModule(q.map(screen),true);
      for(const q of fittings??[]){
        const shared=showFinishes&&q.kind==='shower'&&(f.rooms.some(r=>r.finish==='bath'&&
          q.ring.every(p=>insideRoom(p,r.finishPoints??r.points)))||
          !!f.wetZones?.some(z=>q.ring.every(p=>insideRoom(p,z))));
        mesh.fitting(q.kind,q.ring.map(screen),q.showerFloor?.map(screen),q.showerBacking,q.cabinet?.map(screen),shared);
      }
      if(!cutaway)for(const {a,b,square} of f.posts)mesh.post(screen(a),screen(b),gauge*scale,square);
      if(cutaway)for(const {a,b} of [...f.sliders,...f.posts])mesh.strip(screen(a),screen(b),gauge*scale*.72,0,.12);
      else for(const {a,b,panels} of f.sliders)mesh.slider(screen(a),screen(b),gauge*scale,panels);
      for(const {a,b} of f.thresholds)mesh.strip(screen(a),screen(b),gauge*scale,0,.022,[207,206,205],[222,221,219]);
      for(const [i,stair] of f.stairs.entries()){
        const run=f.stairRuns[i];
        if(run?.ascent&&!run.arrival&&!run.exterior)mesh.stair(stair.map(screen),run.steps,run.ascent,f.stairFactor);
      }
      for(const q of f.wardrobes??[])mesh.wardrobe(q.map(screen));
      // Cabinet detectors store the back first. The mesh models the
      // front first, including its pull and the toe recess underneath.
      const tables=f.tables.map(q=>q.map(screen));
      for(const kind of ['nightstands','consoles','bayCabinets','benches'] as const)
        for(const [a,b,c,d] of f[kind]??[])mesh.wardrobe([d,c,b,a].map(screen),kind,tables);
      for(const q of f.bedsideShelves??[])mesh.bedsideShelf(q.map(screen));
      for(const q of f.bathSurrounds??[])mesh.bathDeck(q.map(screen));
      for(const q of vanities){
        const fitted=f.insetCounters.includes(q);
        const deck=fitted?(f.bathSurrounds??[]).find(([p])=>
          [q[2],q[3]].some(r=>r.x===p.x&&r.y===p.y)):undefined;
        mesh.vanity(q.map(screen),false,fitted,deck?.map(screen),f.serviceCounters.includes(q));
      }
      for(const {top,sink,hob,hobStyle,seats,single} of f.kitchens??[]){
        mesh.kitchen({single,hobStyle,top:top.map(screen),sink:sink.map(screen),hob:hob?.map(screen),seats:seats.map(q=>q.map(screen))});
      }
      for(const q of f.serviceCabinets)mesh.vanity(q.map(screen),true);
      for(const q of f.serviceSinks)mesh.fixture(q.map(screen),'serviceSinks');
      for(const kind of ['baths','basins','toilets','bidets'] as const)
        for(const [i,q] of f[kind].entries()){
          const inset=kind==='basins'&&f.insetCounters.some(top=>
            insideRoom({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2},top));
          const backing=kind==='basins'?f.basinFaces?.[i]:undefined;
          if(backing)mesh.lining(backing.map(screen),gauge*scale);
          const builtIn=kind==='baths'&&(f.bathSurrounds??[]).some(deck=>
            insideRoom({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2},deck));
          mesh.fixture(q.map(screen),kind,kind==='baths'?f.bathTaps[i]:undefined,inset||!!backing,!!backing,inset||builtIn);
        }
      for(const {a,b} of f.panelTracks)mesh.track(screen(a),screen(b),gauge*scale);
      for(const {a,b} of f.swingPairs)mesh.swing(screen(a),screen(b),gauge*scale);
      // A recessed approach stays passable. Only a confirmed dressing
      // receives a lintel above its two runners.
      for(const {a,b} of f.slidingAccess){
        // Only show dressing runners when two distinct aisle fronts
        // flank the measured opening. Leave the entire passage clear.
        const sine=Math.sin(f.tilt);
        const gap=(p:Point,q:Point)=>Math.hypot(p.x-q.x,(p.y-q.y)/sine);
        const span=gap(a,b);
        const nextTo=(v:Point)=>f.wardrobes?.find(([p,q])=>Math.min(gap(v,p),gap(v,q))<.46*span);
        const first=nextTo(a),last=nextTo(b);
        if(first&&last&&first!==last&&span>.01){
          if(f.elevation&&dressingSpan(a,b,first,last,sine))mesh.lintel(screen(a),screen(b),gauge*scale);
          const dx=(b.x-a.x)/span,dy=(b.y-a.y)/sine/span;
          for(const d of [-.16,.16]){
            const rail=(p:Point)=>screen({x:p.x-d*dy*gauge,y:p.y+d*dx*gauge*sine});
            mesh.strip(rail(a),rail(b),gauge*scale*.13,0,.005,[138,137,135],[165,163,158]);
          }
          continue;
        }
        if(!f.insetCounters.some(([p,q,,r])=>{
          const dx=q.x-p.x,dy=(q.y-p.y)/Math.sin(f.tilt);
          const length=Math.hypot(dx,dy),sin=Math.sin(f.tilt);
          const along=(x:Point)=>((x.x-p.x)*dx+(x.y-p.y)*dy/sin)/(length*length);
          const side=(x:Point)=>((x.y-p.y)*dx/sin-(x.x-p.x)*dy)/(length*length);
          return length>0&&[a,b].every(v=>along(v)>.05&&along(v)<.95&&side(v)*side(r)>0&&
            Math.abs(side(v))>.65&&Math.abs(side(v))<1.3)&&Math.abs(side(a)-side(b))<.04;
        }))continue;
        mesh.strip(screen(a),screen(b),gauge*scale*.32,0,.012,[184,178,171],[199,195,189]);
      }
      if(!cutaway)for(const q of f.caseworkLinings??[])mesh.wallPanel(q.map(screen));
      for(const q of f.headboardBackings??[])mesh.backing(q.map(screen));
      for(const bed of f.beds)mesh.bed(bed.map(screen));
      for(const {main,side} of sofaGroups(f.sofas)){
        mesh.livingPiece(main.map(screen),'sofas',side?'main':undefined);
        if(side)mesh.livingPiece(side.map(screen),'sofas','side');
      }
      for(const kind of ['armchairs','lowTables'] as const)
        for(const item of f[kind])mesh.livingPiece(item.map(screen),kind);
      for(const table of f.sideTables)mesh.roundTable(table.map(screen));
      for(const seat of f.loungers)mesh.lounger(seat.map(screen));
      for(const chair of f.chairs)mesh.patioPiece(chair.map(screen),true,f.slattedSeating);
      for(const table of f.coffeeTables)mesh.patioPiece(table.map(screen),false);
      for(const [i,table] of tables.entries())mesh.diningTable(table,f.squareTables?.some(q=>
        q.every((p,j)=>p.x===f.tables[i][j].x&&p.y===f.tables[i][j].y)));
      if(!cutaway)for(const {a,b} of f.openings)mesh.opening(screen(a),screen(b),gauge*scale);
      const cap=wallEnds([...f.doors,...f.passages,...f.halls,...f.sideAccess,...f.suiteAccess,...f.slidingAccess,
        ...f.sliders,...f.openings,...f.panelTracks],f.tilt,gauge*scale,f.walls);
      for(const {a,b,gauge:measured} of f.walls){
        const thickness=measured?Math.max(.75,measured*scale):gauge*scale;
        mesh.strip(screen(a),screen(b),thickness,0,cutaway?.12:1,undefined,undefined,
          measured?0:cap(a,b),measured?0:cap(b,a));
      }
      if(!cutaway)for(const {a,b} of f.jambs){
        mesh.jamb(screen(a),screen(b),gauge*scale);
        mesh.lintel(screen(a),screen(b),gauge*scale);
      }
      if(!cutaway)for(const {a,b} of [...f.doors,...f.passages])mesh.doorway(screen(a),screen(b),gauge*scale);
      mesh.finish();
      part.putImageData(pixels,0,0);
      ctx.save();
      ctx.resetTransform();
      ctx.drawImage(light,x0,y0);
      ctx.restore();
      // The blue overlay is an interactive highlight, not a new wall.
      // Carry it to the cut plane so that a small selected room is still
      // visible when a partition hides its floor.
      const selected=f.active && focus ? f.rooms.find(room=>room.id===focus) : undefined;
      if(selected){
        const points=selected.points;
        const roof=points.map(p=>({x:p.x,y:p.y-rise}));
        ctx.save();
        ctx.fillStyle='rgba(25,92,255,.13)';
        points.forEach((a,i)=>{
          const j=(i+1)%points.length,b=points[j];
          if(a.x<=b.x)return;
          ctx.fill(rings([[a,b,roof[j],roof[i]]]));
        });
        const top=rings([roof]);
        ctx.strokeStyle='#164cfc';ctx.lineWidth=1.6;
        ctx.fillStyle='rgba(33,90,254,.24)';ctx.fill(top);ctx.stroke(top);
        ctx.restore();
      }
    }
    ctx.restore();
  }
  const active=scene.find(f=>f.active);
  if(active && inspectStair!==undefined && active.stairs[inspectStair] && active.stairRuns[inspectStair]?.ascent){
    // A selected stair is a cutaway. Keep a faint context for orientation
    // while showing the complete flight, even behind a wall or upper slab.
    ctx.save();
    ctx.fillStyle='rgba(245,247,250,.88)';ctx.fillRect(-padX,-padY,w,h);
    flightLayer(ctx,active,inspectStair,false,true);
    ctx.restore();
  }
  return true;
}
