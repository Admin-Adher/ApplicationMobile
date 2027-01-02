import {entryFaces} from './volume-entry-steps';
import {terraceReturns} from './volume-terrace-returns';
import {sideGlass} from './volume-side-glass';
import {bridgeRails} from './volume-bridge-rails';
import {flightView} from './volume-flight-view';
import {landingGuard} from './volume-landing-guard';
import {poolSurface} from './volume-pool-surface';
import {liftCar} from './volume-lift-car';
import {windowBand} from './volume-window-band';
import {revealWindow} from './volume-reveal-window';
import {readingLamp} from './volume-reading-lamp';
import {loungeRenderer,paintRug} from './volume-lounge-mesh';
import {worktopRenderer} from './volume-worktop-mesh';
import {bedRenderer} from './volume-bed-linen';
import {material,surfaceBasis} from './volume-furniture-materials';
import {bedsideRenderer,bedsideUnits,bedsideRise} from './volume-bedside-mesh';
import {paintFinishes} from './volume-floor-materials';
import {defaultCeiling} from './volume-heights';
import { sofaGroups } from './volume-sofa-groups';
import type { FloorElevation } from './volume-elevation';
import { deskCut, interiorDeskSeat } from './volume-desk-returns';
import { wallEnds, wallGauge } from './volume-jamb-ends';
export { wallGauge } from './volume-jamb-ends';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom, type ProjectedFloor } from './volume-geometry';
import { showerRenderer } from './volume-shower-mesh';
import { serviceRenderer, fittingAtWall, fittingContacts, fittingRenderer } from './volume-service-mesh';

type Face=Point & {z:number};
type RGB=[number,number,number];
const clamp=(v:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,v));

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
  const depth=new Float32Array(width*height),railPixels:number[]=[];
  let captureRail=false;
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
  if(detail&&!tile&&stoneScale>80)material(stone,'stone');
  const dx=datum?.axis.x??1,dy=(datum?.axis.y??0)/sine;
  const density=144/(Math.max(1,stoneScale)*Math.max(.0001,Math.hypot(dx,dy)));
  const ux=dx*density,uy=dy*density;
  function face(p:Face[],rgb:RGB,shade:number,top:boolean) {
    const pattern=top&&rgb===stone?tile:undefined;
    const surface=detail&&!pattern?surfaceBasis(p,rgb,top,sine,stoneScale):undefined;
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
        if(captureRail)railPixels.push(k);
        const h=z/rise;
        let light=top?shade:shade*(.89+.14*h-.106/(1+h*16));
        if(pattern){
          const col=Math.floor(u+(x-start)*ux)&255,row=Math.floor(v-(x-start)*uy)&255;
          light+=pattern[(row<<8)+col]/225;
        }
        if(surface){
          const dx=x+.5-surface.origin.x,dy=(y+.5+z-surface.origin.y-surface.origin.z)/sine;
          const s=Math.floor(dx*surface.u+dy*surface.v)&255;
          const t=Math.floor(top?dy*surface.u-dx*surface.v:(z-surface.origin.z)*surface.density)&255;
          light+=surface.tile[(t<<8)+s]*surface.amplitude;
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
  function lining([a,b,c,d]:Point[],gauge:number,low=false){
    const toward=(p:Point,q:Point)=>{
      const dx=q.x-p.x,dy=(q.y-p.y)/sine,t=Math.min(1,gauge*.5/Math.max(.001,Math.hypot(dx,dy)));
      return {x:p.x+t*dx,y:p.y+t*dy*sine};
    };
    const ring=[a,b,toward(c,b),toward(d,a)];
    if((b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x)<0)ring.reverse();
    prism(ring,0,low?.12:1,white,crown);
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
  function post(a:Point,b:Point,gauge:number,square=false,to=1){
    // Only a measured square has two equal dimensions. Undo the tilt
    // on its printed edge before applying the same depth in plan.
    const span=Math.hypot(a.x-b.x,(a.y-b.y)/sine);
    if(!square||!(span>0&&span<=4*gauge))return strip(a,b,gauge*(to===1?.93:.72),0,to);
    strip(a,b,span,0,to,blue?[212,224,246]:[227,224,218],blue?[226,237,254]:[197,193,184]);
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
  function doorway(a:Point,b:Point,gauge:number,closed=false,cutaway=false){
    const along=(f:number)=>({x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f});
    strip(a,b,gauge*.89,0,.012,timber,blue?[192,211,243]:[218,204,182]);
    if(cutaway){
      if(closed)strip(along(.075),along(.925),gauge*.34,.02,.12,[155,115,78],[210,177,139]);
      return;
    }
    for(const t of [0,1]){
      const inside=t===0?.08:.92;
      jamb(along(t),along(inside),gauge);
    }
    // A verified swing receives a visible closed leaf. Its hinge side
    // and opening angle are left unspecified unless separately detected.
    if(closed){
    const top=levels?.opening??.76;
    const wood:RGB=blue?[141,167,202]:[155,115,78];
    const edge:RGB=blue?[192,211,238]:[210,177,139];
    strip(along(.075),along(.925),gauge*.34,.02,top,wood,edge);
    strip(along(.075),along(.925),gauge*.39,top*.96,top,edge,edge);
    }
    lintel(a,b,gauge);
  }
  function singleTrack(a:Point,b:Point,gauge:number,cut:boolean){
    const along=(f:number)=>({x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f});
    const top=cut?.12:levels?.opening??.76;
    const wood:RGB=blue?[141,167,202]:[155,115,78];
    const edge:RGB=blue?[113,141,177]:[122,85,56];
    strip(a,b,gauge*.67,0,.012,[136,139,145],[187,187,183]);
    strip(a,b,gauge*.38,.012,top,wood,wood);
    for(const t of [0,1])strip(along(t),along(t===0?.045:.955),gauge*.53,.012,top,edge,edge);
    if(!cut)lintel(a,b,gauge);
  }
  // An interior track is neither a facade bay nor a pair of solid
  // walls. Draw both leaves at rest on separate, parallel guides.
  function track(a:Point,b:Point,gauge:number,cut=false){
    const dx=b.x-a.x,dy=(b.y-a.y)/sine,span=Math.hypot(dx,dy);
    if(!(span>.01))return;
    const frame:RGB=blue?[104,142,191]:[128,140,146];
    const panel:RGB=blue?[187,211,242]:[211,222,224];
    const pos=(t:number,d:number)=>({x:a.x+dx*t-d*dy/span,y:a.y+sine*(dy*t+d*dx/span)});
    // Keep the two staggered runners legible from directly above. A
    // frame-coloured sill used to hide both offsets in the plan view.
    const scale=cut?.12/.845:levels?levels.opening/.845:1;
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
    if(!cut)lintel(a,b,gauge);
  }
  function swing(a:Point,b:Point,gauge:number,cut=false){
    const dx=b.x-a.x,dy=(b.y-a.y)/sine;
    // Show one closed leaf. Its travel is a floor marking, not an
    // extra door or another solid surface through the passage.
    const top=cut?.12:levels?.opening??.75;
    strip(a,b,gauge*.22,levels?top/30:.025,top,timber,timber);
    if(!cut)lintel(a,b,gauge);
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
  function slider(a:Point,b:Point,gauge:number,panels?:number,stagger?:1|-1,low=false) {
    // Slider tracks, unlike a punched window, run down to the floor.
    const glass:RGB=blue?[188,212,247]:[214,225,230],frame:RGB=[132,141,150];
    const along=(f:number)=>({x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f});
    if(stagger&&(panels===2||panels===3||panels===4||panels===5||panels===6)){
      const dx=b.x-a.x,dy=(b.y-a.y)/sine,len=Math.hypot(dx,dy);
      if(len<.01)return;
      // Paired banks share the same runners and meet in the middle.
      const tracks=panels>4?3:panels;
      const pitch=gauge/tracks;
      const end=Math.min(.08,Math.max(.5,pitch*.45)/len);
      strip(a,b,gauge,0,.016,frame,frame);
      if(!low)strip(a,b,gauge,.91,1);
      for(let i=0;i<panels;i++){
        const runner=panels>4?Math.min(i,panels-1-i):i;
        const d=(runner-(tracks-1)/2)*pitch*stagger;
        const at=(t:number)=>{
          const q=along(t);
          return {x:q.x-dy*d/len,y:q.y+dx*d*sine/len};
        };
        strip(at(0),at(1),pitch*.38,.016,.028,frame,frame);
        const x=i/panels,y=(i+1)/panels;
        strip(at(x),at(y),pitch*.5,.028,low?.06:.91,glass,glass);
        strip(at(x),at(x+end),pitch*.78,.028,low?.07:.91,frame,frame);
        strip(at(y-end),at(y),pitch*.78,.028,low?.07:.91,frame,frame);
        if(!low)strip(at(x),at(y),pitch*.8,.875,.91,frame,frame);
      }
      return;
    }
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
  const bed=bedRenderer({width,height,rise,nominalRise,tilt,blue,detail,levels,rgba,depth});
  const {sittingPiece,livingPiece,lounger,diningTable,patioPiece,roundTable,loungeFitting}=
    loungeRenderer({width,height,rise,sine,unit,blue,detail,stone,quadAt,panel,face});
  // Extrude either winding of a fitted panel, including tapered ends.
  function panel(points:Point[],from:number,to:number,body:RGB,lid:RGB){
    const [a,b,,d]=points;
    prism((b.x-a.x)*(d.y-a.y)<(b.y-a.y)*(d.x-a.x)?points.slice().reverse():points,from,to,body,lid);
  }
  const {kitchen,vanity,bathDeck,basin,fittedVanity}=worktopRenderer({width,height,sine,rise,blue,detail,
    unit,levels,stone,quadAt,subQuad,face,panel,strip,kitchenBase});
  const bedside=bedsideRenderer({sine,rise,blue,detail,width,height,stone,
    top:bedsideRise({rise,nominalRise,elevation:profile})/rise,quadAt,panel});
  const {serviceModule,recyclingUnit}=serviceRenderer({width,height,rise,sine,unit,blue,detail,panel,strip,quadAt,subQuad,face});
  // A symbol's first edge faces the room. Keep the casing in plan,
  // with an illustrative mounting height in perspective.
  function wallDetail(q:Point[],hatch:boolean,cut:boolean){
    if(q.length!==4||!q.every(p=>Number.isFinite(p.x+p.y)))return;
    const rim:RGB=blue?[96,124,165]:[100,99,94];
    const front:RGB=blue?[181,205,232]:hatch?[214,207,192]:[106,108,105];
    const side:RGB=blue?[125,151,192]:[139,130,114];
    const bottom=cut?0:(hatch ? .28 : .26),top=cut ? .14 : (hatch ? .46 : .59);
    panel(q,bottom,top,rim,side);
    panel(subQuad(q,.045,-.045,.955,0),bottom+.045*(top-bottom),top-.045*(top-bottom),front,front);
    if(hatch){
      panel(subQuad(q,.1,-.09,.17,-.045),bottom+.44*(top-bottom),bottom+.56*(top-bottom),rim,side);
      if(cut)panel(subQuad(q,.06,.55,.94,.92),top,top+.004,side,front);
    }
  }
  // Cap the enclosed compartment at the same plane as its returns.
  // The strokes are a section convention, not a material or a door.
  function liningInsert(q:Point[],cut:boolean){
    if(q.length!==4||!q.every(p=>Number.isFinite(p.x+p.y)))return;
    const top=cut ? .12 : 1;
    const fill:RGB=blue?[183,205,228]:[212,214,209];
    const ink:RGB=blue?[134,160,197]:[165,170,165];
    panel(q,0,top,white,fill);
    if(cut)for(const y of [.23,.52,.81]){
      const stroke=[quadAt(q,.05,y+.125),quadAt(q,.95,y-.125),
        quadAt(q,.95,y-.103),quadAt(q,.05,y+.147)];
      panel(stroke,top,top+.0001,ink,ink);
    }
  }
  function wallPanel(points:Point[]){panel(points,0,1,white,crown);}
  function backing(points:Point[]){
    panel(points,levels?.headboardBase??0,levels?.headboard??.32*Math.min(1,nominalRise/rise),
      material(blue?[187,202,233]:[175,151,126],'fabric'),material(blue?[208,220,246]:[204,180,158],'wood'));
  }
  // The first edge faces the aisle. Keep the recessed base, illustrative
  // door leaves and hardware inside the measured footprint, even for a
  // tapered bay or a mirrored return. Only the plan outline is measured.
  function wardrobe(points:Point[],kind:'wardrobes'|'nightstands'|'consoles'|'bayCabinets'|'benches'='wardrobes',tables:Point[][]=[],single=false,sharedTop=false,writing=false,seats?:Point[][]){
    if(points.length!==4||!points.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y))||
       points.every(p=>p.x<0)||points.every(p=>p.x>width)||
       points.every(p=>p.y<0)||points.every(p=>p.y>height+rise))return;
    const [a,b,c,d]=points;
    const span=(p:Point,q:Point)=>Math.hypot(p.x-q.x,(p.y-q.y)/sine);
    const run=span(a,b),depth=(span(a,d)+span(b,c))*.5;
    if(!(depth>.1&&run>.1&&Math.abs((b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x))>.01))return;
    if(kind==='nightstands')return bedside({ring:points,drawer:.5,span:1});
    const count=single?1:clamp(Math.round(run/depth),1,10);
    // Both models finish at z=.82, including their top board.
    const vertical=levels&&kind==='wardrobes'?levels.wardrobe/.82:
      kind==='consoles'?.32:kind==='benches'?.20:kind==='bayCabinets'?.74:1;
    const edge=material(blue?[110,136,179]:[132,94,66],'wood');
    const oak=material(blue?[173,195,228]:[202,157,110],'wood');
    const cap=material(blue?[198,217,243]:[223,185,142],'wood');
    const pull=material(blue?[136,165,204]:[181,132,67],'metal');
    const gilded=material(blue?[206,222,247]:[251,216,148],'metal');
    const leather=material(blue?[155,178,218]:[165,119,83],'leather');
    const weave=material(blue?[184,204,238]:[202,169,129],'cane');
    const cloth=material(blue?[192,210,239]:[211,193,164],'fabric');
    const fine=detail&&depth>15&&run>21;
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
        face([base[i],base[j],lid[j],lid[i]],i===2?[color[0],color[1],color[2]]:color,shade*(i===0?1:i===2?.86:.9),false);
      }
      face(lid,top,shade,true);
    };
    if(kind==='benches'){
      for(const x of [.058,.905])for(const v of [.081,.835]){
        plank(x,x+.037,v,v+.084,0,.47,edge,oak);
        plank(x,x+.037,v,v+.084,0,.056,pull,gilded);
      }
      plank(.021,.979,.055,.945,.394,.538,edge,oak);
      plank(.012,.988,.029,.971,.535,.59,oak,cap);
      const n=single?1:clamp(Math.round(run/(depth*1.28)),1,4);
      for(let i=0;i<n;i++){
        const left=(i+.02)/n,right=(i+.98)/n;
        plank(left,right,.034,.966,.585,.711,leather,cloth);
        plank(left,right,.026,.974,.71,.736,cap,cap);
        plank(left,right,.034,.966,.732,.826,cloth,cloth);
        plank(left+.012/n,right-.012/n,.058,.942,.825,.858,cloth,cloth);
        if(fine)for(const v of [.105,.886])plank(left+.043/n,right-.043/n,v,v+.009,.858,.86,oak,oak);
      }
      return;
    }
    if(kind==='consoles'){
      const cut=deskCut(points,tables,sine);
      const section=(lo:number,hi:number,top:number,continuous=false)=>{
        const span=hi-lo;
        if(span<=.002)return;
        plank(lo+span*.025,hi-span*.025,.17,.97,0,.105,edge,edge);
        const n=clamp(Math.round(run*span/(depth*1.37)),1,9);
        // Only a long uninterrupted sideboard has room for an open shelf.
        // Keep the entire desk cutout (including mirrored desks) unobstructed.
        const shelf=!cut&&run*span>depth*7&&n>=5;
        const a=lo+span*Math.floor((n-1)/2)/n,b=hi-(a-lo);
        if(shelf){
          const back=material(blue?[85,111,161]:[104,72,49],'wood');
          plank(lo,a,.09,.996,.101,top-.037,edge,oak);
          plank(b,hi,.09,.996,.101,top-.037,edge,oak);
          plank(a,b,.939,.996,.101,top-.037,back,back);
          plank(a,b,.057,.95,.101,.136,edge,oak);
          plank(a,b,.081,.95,.408,.434,oak,cap);
          plank(a,b,.061,.95,top-.075,top-.037,edge,oak);
        }else plank(lo,hi,.09,.996,.101,top-.037,edge,oak);
        for(let i=0;i<n;i++){
          const l=lo+span*(i+.022)/n,r=lo+span*(i+.978)/n;
          const w=r-l,m=(r+l)/2;
          if(shelf&&m>a&&m<b)continue;
          const drawers=n<=2||i===0||i===n-1;
          if(drawers){
            const mid=(top+.06)/2;
            for(const [z,h] of [[.125,mid-.012],[mid+.013,top-.067]]){
              plank(l,r,.045,.099,z,h,oak,cap);
              const center=(z+h)*.5;
              if(fine){
                plank(l+w*.022,r-w*.022,.036,.048,z+.015,h-.015,oak,cap,1.035);
                for(const x of [m-w*.122,m+w*.122])plank(x-w*.017,x+w*.017,.011,.05,center-.011,center+.011,pull,gilded);
                plank(m-w*.154,m+w*.154,.002,.023,center-.014,center+.014,pull,gilded);
              }
            }
          }else{
            plank(l,r,.052,.11,.123,top-.062,oak,cap);
            plank(l+w*.071,r-w*.071,.046,.065,.16,top-.103,weave,oak);
            const x=i%2?r-w*.09:l+w*.09;
            plank(x-w*.021,x+w*.021,.003,.055,.324,.491,pull,gilded);
          }
        }
        plank(lo,hi,.025,1,top-.044,top-.033,pull,gilded);
        const stoneTop=material(blue?[202,219,241]:[225,211,188],'stone');
        plank(lo,hi,0,1,top-.032,top,n<=2&&!sharedTop&&!continuous?oak:stoneTop,n<=2&&!sharedTop&&!continuous?cap:stoneTop);
        if(fine&&cut&&span*run>depth*1.32){
          const pad=Math.min(span*.75,.90*depth/run);
          const x=lo+(span-pad)*.5;
          plank(x,x+pad,.092,.936,top,top+.001,edge,edge);
          plank(x+pad*.015,x+pad*.985,.109,.917,top+.001,top+.002,leather,leather);
        }
      };
      const center=writing&&seats?interiorDeskSeat(points,seats,sine):undefined;
      if(center!==undefined){
        const left=center-.106,right=center+.106;
        section(0,left,.818,true);section(right,1,.818,true);
        plank(left,right,.93,1,.13,.78,edge,oak);
        plank(left,right,0,1,.773,.818,oak,material(blue?[202,219,241]:[225,211,188],'stone'));
      }else if(writing){
        // Drawer bank stops at the chair. Carry the work surface over
        // the open knee space, with a thin end cheek at the return.
        section(0,.775,.818);
        plank(.775,1,.93,1,.13,.78,edge,oak);
        plank(.981,1,.055,1,0,.79,edge,oak);
        plank(.775,1,0,1,.773,.818,oak,material(blue?[202,219,241]:[225,211,188],'stone'));
        plank(.807,.974,.088,.85,.818,.821,edge,leather);
        if(fine)plank(.812,.969,.105,.832,.821,.824,leather,weave);
      }else if(cut){
        // Leave the observed circular table recess open.
        section(0,cut.l,.708);section(cut.h,1,.708);
        plank(cut.l,cut.h,cut.depth,1,0,.71,oak,cap);
      }else section(0,1,.818);
      return;
    }
    plank(.018,.982,.152,.991,0,.049,edge,edge);
    plank(0,1,.095,1,.048,.81,oak,edge);
    plank(.006,.994,.081,.099,.048,.805,edge,edge);
    plank(0,1,.077,1,.805,.82,oak,cap);
    // Edge banding shows the joint between touching units without a slot.
    if(fine){
      const lip=Math.min(.009,.8/run);
      plank(0,lip,.077,1,.818,.8202,oak,oak);
      plank(1-lip,1,.077,1,.818,.8202,oak,oak);
    }
    for(let i=0;i<count;i++){
      const left=(i+.016)/count,right=(i+.984)/count;
      plank(left,right,.033,.086,.055,.807,oak,cap,i%2?.985:1.02);
      const l=left+.072/count,r=right-.072/count;
      if(fine){
        const inset=kind==='bayCabinets'?weave:oak;
        // Two recessed infill panels, rails and a continuous brass pull.
        for(const [z,t] of [[.083,.295],[.333,.783]]){
          plank(l,r,.026,.036,z,t,edge,oak);
          plank(l+.014/count,r-.014/count,.024,.031,z+.006,t-.006,inset,cap,.96);
        }
        const x=i%2?left+.055/count:right-.055/count;
        for(const z of [.361,.483])plank(x-.016/count,x+.016/count,.008,.035,z-.011,z+.011,pull,gilded);
        plank(x-.019/count,x+.019/count,.002,.014,.337,.501,pull,gilded);
        plank(left,right,.033,.087,.807,.816,oak,cap);
        if(i>0&&i%2===0){
          const x=i/count,g=.007/count;
          face([at(x-g,.108,.82),at(x+g,.108,.82),at(x+g,1,.82),at(x-g,1,.82)],edge,.9,true);
        }
      }
    }
  }
  // Local coordinates follow the printed fixture, including rotated units.
  // Extrude rounded ceramic shells with a recessed bowl. Only horizontal
  // dimensions come from the drawing. Keep utility sinks independent.
  function fixture([a,b,c,d]:Point[],kind:'baths'|'basins'|'toilets'|'bidets'|'serviceSinks',tap?:{u:number;v:number},rectangular=false,hand=false,fitted=false,wallTap=false){
    const q=[a,b,c,d];
    if(q.some(p=>!p||!Number.isFinite(p.x+p.y))||!(sine>0&&rise>0)||
       q.every(p=>p.x<0)||q.every(p=>p.x>width)||q.every(p=>p.y<0)||q.every(p=>p.y>height+rise)||
       Math.abs((b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x))<.001)return;
    if(kind==='basins'||kind==='serviceSinks')return basin(q,kind,rectangular,hand,fitted,wallTap);
    const wc=kind==='toilets',tub=kind==='baths';
    const porcelain=material(blue?[191,210,239]:[225,233,235],'ceramic');
    const glaze=material(blue?[222,236,255]:[248,249,246],'ceramic');
    const bowl:RGB=blue?[163,192,226]:[175,196,202];
    const chrome=material(blue?[105,140,188]:[121,146,153],'metal');
    const nickel=material(blue?[175,207,242]:[200,215,220],'metal');
    const seal:RGB=blue?[73,99,148]:[76,91,99];
    const span=(p:Point,r:Point)=>Math.hypot(p.x-r.x,(p.y-r.y)/sine);
    const w=span(a,b),h=span(a,d),size=Math.min(w,h);
    const fine=detail&&size>24,close=fine&&size>80;
    const measured=tub?levels:undefined;
    const top=measured?measured.tubRim:!tub?.154:fitted?.56*unit:.20;
    // Keep the entire well above the surround, including at a low ceiling.
    const recess=measured?measured.wetUnit*.03:fitted?.03*unit:.036;
    const hardware=measured?measured.wetUnit*defaultCeiling:1;
    const above=(offset:number)=>Math.min(1,top+offset*hardware);
    const at=(u:number,v:number,z:number):Face=>{
      const p=quadAt(q,u,v);
      return {x:p.x,y:p.y-z*rise,z:z*rise};
    };
    const n=close?48:fine?32:12;
    const oval=(u:number,v:number,rx:number,ry:number,z:number,power=1,count=n)=>{
      const signed=(x:number)=>Math.sign(x)*Math.abs(x)**power;
      return Array.from({length:count},(_,i)=>{
        const t=i*2*Math.PI/count;
        return at(u+rx*signed(Math.cos(t)),v+ry*signed(Math.sin(t)),z);
      });
    };
    const join=(lower:Face[],upper:Face[],color:RGB,shade:number,contrast:number)=>{
      for(let i=0;i<lower.length;i++){
        const j=(i+1)%lower.length;
        const t=(i+.5)*2*Math.PI/lower.length;
        face([lower[i],lower[j],upper[j],upper[i]],color,shade+contrast*Math.sin(t-.73),true);
      }
    };
    const disk=(u:number,v:number,r:number,z:number,c:RGB)=>
      face(oval(u,v,r*size/w,r*size/h,z,1,fine?16:8),c,1,true);
    const cylinder=(u:number,v:number,r:number,lo:number,hi:number)=>{
      const section=(z:number)=>oval(u,v,r*size/w,r*size/h,z,1,fine?14:6);
      const cap=section(hi);
      join(section(lo),cap,chrome,1.08,.38);
      face(cap,nickel,1,true);
      if(fine)disk(u,v,r*.79,hi,glaze);
    };
    const outer=wc?1:tub?.38:.80;
    const ring=(radius:number,z:number,power=outer)=>
      oval(.5,wc?pan.center:.5,.49*radius,(wc?pan.radius:.49)*radius,z,power);
    const foot=ring(tub?.91:pan.foot,0,tub?outer:1);
    const base=ring(tub?.928:.66,top*.095,tub?outer:1);
    const waist=ring(tub?.962:.69,top*(tub?.78:.49));
    const shoulder=ring(.986,top*.86);
    const rim=ring(1,top*.956),edge=ring(.986,top);
    if(fine){
      join(foot,base,porcelain,.76,.10);
      join(base,waist,porcelain,.86,.10);
      join(waist,shoulder,porcelain,.87,.12);
      join(shoulder,rim,glaze,.91,.08);
    }else join(foot,rim,porcelain,.85,.11);
    join(rim,edge,glaze,.97,.07);
    const lipRadius=wc?.66:tub?.79:.764;
    const inside=(radius:number,z:number)=>tub||wc?ring(radius,z,tub?.57:1):
      oval(.5,.568,.49*radius,.423*radius,z,.85);
    const lip=inside(lipRadius,top),well=inside(wc?.42:.66,top-recess);
    join(lip,edge,glaze,1,.026);
    if(fine){
      const cove=inside(lipRadius*.956,top-recess*.28);
      join(lip,cove,porcelain,.93,.12);
      join(cove,well,porcelain,.84,.12);
      // A soft edge reflection leaves the middle of the water plane clear.
      const surface=inside(wc?.378:.616,top-recess);
      join(well,surface,bowl,.97,.11);
      face(surface,bowl,1,true);
      if(close){
        const tint:RGB=blue?[182,207,238]:[202,219,222];
        const halo=inside(wc?.385:.623,top-recess);
        for(const start of [4,27])for(let i=start;i<start+6;i++){
          face([surface[i],surface[i+1],halo[i+1],halo[i]],tint,.94+.067*Math.sin((i-start)*.59),true);
        }
      }
    }else face(well,bowl,1,true);
    if(!fine)join(lip,well,porcelain,.88,.09);
    if(wc){
      // A separate ring leaves the opening clear. The first edge backs
      // onto the wall, so the hinges always sit next to the cistern.
      // A low ceramic bridge ties the foot and hinge plate to the tank.
      panel(subQuad(q,.339,.187,.661,.346),.026,.144,porcelain,porcelain);
      panel(subQuad(q,.263,.206,.737,.334),.141,.154,porcelain,glaze);
      const seat=(r:number,z:number)=>oval(.5,pan.center,.49*r,pan.radius*r,z,.96);
      const bottom=seat(.944,.156),roll=seat(.953,.165),lid=seat(.927,.169);
      const hole=seat(.69,.169);
      join(seat(.90,.154),bottom,seal,.94,.06);
      join(bottom,roll,porcelain,.86,.11);
      join(roll,lid,glaze,.97,.08);
      join(lid,hole,crown,1,.02);
      join(hole,seat(.66,.156),porcelain,.89,.12);
      if(fine){
        for(const u of [.318,.682]){
          cylinder(u,.272,.042,.154,.160);
          strip(quadAt(q,u,.271),quadAt(q,u,.326),size*.044,.158,.164,chrome,nickel);
        }
      }
      const cistern=(r:number,z:number)=>oval(.5,tank.center,(tank.right-tank.left)*.5*r,
        tank.depth*.5*r,z,.31,fine?24:8);
      join(cistern(.95,0),cistern(.92,.151),porcelain,.85,.09);
      join(cistern(.92,.151),cistern(.98,.163),porcelain,.9,.09);
      join(cistern(.98,.163),cistern(.985,.272),glaze,.91,.08);
      join(cistern(.985,.272),cistern(.985,.275),chrome,.94,.08);
      join(cistern(.985,.275),cistern(1,.282),porcelain,.93,.05);
      const cap=cistern(.974,.285);
      join(cistern(1,.282),cap,glaze,.96,.08);
      face(cap,crown,1,true);
      face(oval(.5,tank.center,.092,.04,.286,.65,16),chrome,1,true);
      if(fine){
        disk(.466,tank.center,.04,.288,nickel);
        disk(.547,tank.center,.029,.289,glaze);
      }
      return;
    }
    const corner=tub&&tap&&Number.isFinite(tap.u+tap.v)&&tap.u>.035&&tap.u<.965&&tap.v>.035&&tap.v<.965?tap:undefined;
    const u=corner?(corner.u<.5?.09:.91):.5;
    const v=corner?(corner.v<.5?.09:.91):tub?.074:.105;
    const end=corner??{u:.5,v:tub?.265:.355};
    const longU=w>h;
    const side=corner&&(longU?u:v)>.5?1:-1;
    const drainU=tub&&longU?.5+side*.208:.5;
    const drainV=tub?(longU?.5:.5+side*.208):.417;
    const water=top-recess;
    disk(drainU,drainV,.048,water+recess*.025,seal);
    disk(drainU,drainV,.039,water+recess*.046,nickel);
    if(fine)disk(drainU,drainV,.029,water+recess*.06,chrome);
    if(tub&&fine){
      // Place the overflow just inside the sloped wall at the tap end.
      // Its chrome flange follows the well, never the outer deck.
      const notch=(r:number,t:number,z:number)=>longU?at(.5+side*r,.5+t,z):at(.5+t,.5+side*r,z);
      const slot=(s:number,r:number,offset:number,color:RGB)=>{
        const outline=Array.from({length:16},(_,i)=>{
          const a=Math.PI*i/8,d=r*Math.sin(a);
          return notch(.353+d*.013-offset,s*Math.cos(a),water+recess*(.65+d*.19));
        });
        face(outline,color,1,true);
      };
      slot(.05,1,0,nickel);
      slot(.038,.6,.004,seal);
    }
    if(wallTap)return;
    // Keep the mounting flange inside the printed outline, even at a
    // corner. The end of the spout uses the original detected tip.
    const r=tub?.021:.033,baseZ=above(tub?.042:.045),high=above(tub?.052:.054);
    cylinder(u,v,r*1.65,top-.004,above(.006));
    cylinder(u,v,r,above(.006),high);
    const p=quadAt(q,u,v),tip=quadAt(q,end.u,end.v);
    strip(p,tip,size*r*1.67,baseZ,high,chrome,nickel);
    cylinder(end.u,end.v,r*.86,above(tub?.029:.031),high);
    if(fine){
      strip(p,tip,size*r*.94,high,above(tub?.053:.055),nickel,glaze);
      if(!tub){
        cylinder(.586,.105,.023,above(.021),above(.05));
        strip(p,quadAt(q,.586,.105),size*.03,above(.029),above(.036),chrome,nickel);
      }
    }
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
  function stair(points:Point[],steps:number,ascent:1|-1,factor=1,base=0,full=factor,folded=false) {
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
    captureRail=folded;
    const railHeight=folded?.30*Math.min(1,full):Math.min(.32*unit,.36*full), gauge=Math.min(width*.043,depth*.17);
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
    captureRail=false;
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
  const furniture=fittingRenderer({width,height,rise,sine,unit,blue,detail,panel,face,strip,quadAt,subQuad,serviceModule});
  const shower=showerRenderer({sine,unit,rise,blue,detail,quadAt,subQuad,face,panel});
  const fitting=(kind:Parameters<typeof furniture>[0],q:Point[],floor?:Point[],backing?:[number,number],cabinet?:Point[],sharedFloor=false,basinSpan?:[number,number],padded=false)=>{
    if(q.length===4&&q.every(p=>Number.isFinite(p.x+p.y))){
      if(loungeFitting(kind,q,padded))return;
      if(kind==='bedStand')return bedside({ring:q.slice().reverse(),drawer:.5,span:1});
      if(kind==='wcBowl'||kind==='washBasin')return fixture(q,kind==='wcBowl'?'toilets':'basins');
      if(kind==='shower')return shower(q,floor,backing,sharedFloor);
      if(kind==='closetBay')return wardrobe([q[2],q[3],q[0],q[1]],'wardrobes',[],true);
      if(kind==='bidetBowl')return fixture(q,'bidets');
      if(kind==='bathTub')return fixture(q,'baths',{u:.86,v:.72},false,false,true);
      if(kind==='vanityDouble'||kind==='vanitySingle'||kind==='vanityRight')return fittedVanity(q,kind,cabinet,basinSpan);
    }
    return furniture(kind,q);
  };
  // Unlabelled symbols are diagrammatic. Do not assign a function to
  // a simple rectangle or a crossed square. Keep the floor visible.
  function guestMark(kind:import('./volume-geometry').GuestMark['kind'],q:Point[]){
    const steel:RGB=blue?[122,161,205]:[114,141,148],cap:RGB=blue?[194,219,241]:[212,223,223];
    const wood:RGB=blue?[144,182,214]:[166,137,107],light:RGB=blue?[202,223,242]:[218,198,168];
    if(kind==='support'){
      for(const x of [.08,.87])panel(subQuad(q,x,.08,x+.05,.92),.69*unit,.78*unit,steel,cap);
      panel(q,.78*unit,.823*unit,steel,cap);return;
    }
    if(kind==='shelf'||kind==='block'){
      const top=kind==='shelf'?.95:.76;
      panel(q,(top-.055)*unit,top*unit,wood,light);
      if(kind==='block')panel(subQuad(q,.025,.02,.975,.98),.04*unit,(top-.055)*unit,wood,light);
      return;
    }
    if(kind==='round'){
      const circle=(r:number)=>Array.from({length:24},(_,i)=>quadAt(q,.5+r*Math.cos(i*Math.PI/12),.5+r*Math.sin(i*Math.PI/12)));
      panel(circle(.5),0,.38*unit,steel,cap);panel(circle(.435),.38*unit,.39*unit,cap,steel);
      panel(subQuad(q,.46,.32,.54,.68),.39*unit,.408*unit,steel,cap);return;
    }
    const at=.013*unit;
    panel(q,0,at,steel,steel);
    panel(subQuad(q,.025,.046,.975,.954),at,at*1.1,light,kind==='cross'?cap:light);
    if(kind==='cross')for(const [a,b] of [[0,1],[1,0]]){
      const offset=b>a?.05:-.05;
      panel([quadAt(q,0,a),quadAt(q,1,b-offset),quadAt(q,1,b),quadAt(q,0,a+offset)],at*1.1,at*1.4,steel,steel);
    }
  }
  return {depth,railPixels,guestMark,platform,strip,bedside,lift:(q:Point[],cut:boolean,empty=false)=>liftCar(q,cut,panel,empty),casement:(a:Point,b:Point,gauge:number,cut:boolean,deep:boolean)=>revealWindow(a,b,gauge,sine,cut,blue,deep,strip),voidFloor:(q:Point[])=>panel(q,0,.001,[132,136,135],[163,169,168]),tableLamp:(q:Point[],desk=false)=>readingLamp(q,panel,desk ? .818*.32 : bedsideRise({rise,nominalRise,elevation:profile})/rise,blue,detail),serviceModule,fitting,recyclingUnit,lining,wallDetail,liningInsert,wallPanel,bathDeck,post,track,singleTrack,swing,vanity,backing,wardrobe,fixture,opening,doorway,jamb,lintel,slider,bed,stair,sittingPiece,livingPiece,lounger,roundTable,diningTable,patioPiece,kitchen,finish};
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
    // These columns belong to the descending stair. Draw from its lower
    // datum in the same depth buffer as the treads, never above the floor.
    const supports=f.posts.filter(q=>q.flight===index);
    const complete=[...supports.flatMap(q=>[q.a,q.b]),...polygon,...run.fold?.lower??[],...run.landing??[],...exterior?.turn?.flat()??[],...exterior?.tail??[],...exterior?.entry??[],...cutaway?[]:exterior?.bridge??[]];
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
    if(run.fold&&run.arrival&&!cutaway){
      for(const post of supports){
        const a=screen(post.a),b=screen(post.b);
        const size=Math.hypot(a.x-b.x,(a.y-b.y)/Math.sin(f.tilt));
        mesh.strip(a,b,size,0,factor,[215,210,199],[188,184,175]);
      }
    }
    if(run.fold&&run.landing){
      const {lower,steps}=run.fold,join=factor*steps/run.steps;
      mesh.stair(lower.map(screen),steps,-1,join,0,factor,true);
      mesh.platform(run.landing.map(screen),join);
      landingGuard(run.landing.map(screen),Math.sin(f.tilt),join,factor,blue,mesh.strip);
      mesh.stair(upper,run.steps-steps,-1,factor-join,join,factor,true);
    }else if(exterior?.tail&&exterior.lowerSteps){
      // Divide the same rise at the measured landing. Both sections share
      // the same step height, even when the flight changes its bearing.
      const lower=exterior.tail.map(screen),n=exterior.lowerSteps;
      const join=factor*n/run.steps;
      mesh.stair(lower,n,-1,join,0,factor);
      mesh.platform([upper[3],upper[2],lower[1],lower[0]],join);
      mesh.stair(upper,run.steps-n,-1,factor-join,join,factor);
      if(!cutaway&&exterior.bridge)mesh.platform(exterior.bridge.map(screen),factor);
    }else{
      const top=factor*(exterior?.visibleFraction??1);
      mesh.stair(upper,run.steps,run.ascent,top,0,factor);
      // The cut outlines the return, not its height. Continue the last
      // visible tread only in the single-flight representation.
      if(exterior?.visibleFraction&&exterior.turn){
        const panels=exterior.turn.map(q=>q.map(screen));
        for(const q of panels)mesh.platform(q,top);
        const [[c,d,h,l],[,,e,r],[,foot,g]]=panels;
        const gauge=Math.hypot(c.x-d.x,(c.y-d.y)/Math.sin(f.tilt))*.065;
        for(const [a,b] of [[c,l],[l,r],[r,e],[e,g],[g,foot],[foot,h],[h,d]])
          mesh.strip(a,b,gauge,top,top+.055,blue?[98,122,150]:[142,127,108],blue?[173,193,215]:[211,194,172]);
      }
    }
    if(exterior&&!cutaway)mesh.platform(exterior.entry.map(screen),run.arrival?factor:0);
    mesh.finish();
    part.putImageData(pixels,0,0);
    ctx.save();
    if(!cutaway&&!exterior&&!run.fold){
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
      if(!level.cover && !level.roofPatches?.length && level.footprints.length>1 && base.footprints.length){
        ctx.save();ctx.translate(0,dy);
        ctx.strokeStyle='rgba(80,94,129,.39)';ctx.setLineDash([4,3]);
        ctx.stroke(rings(base.footprints));ctx.restore();
      }
    }
    ctx.restore();
  }
  let railCarry:number[]=[];
  for(const f of scene){
    const incoming=railCarry;railCarry=[];
    const paths=f.footprints.length?f.footprints:f.rooms.map(r=>r.points);
    if(!paths.length)continue;
    const slab=rings(paths);
    const blue=scene.length>1&&f.active;
    const {edge,visible}=flightView(scene,f,assembled),rise=f.rise;
    const vanities=[...vanityTops(f),...f.insetCounters,...f.serviceCounters];
    const bedsides=bedsideUnits(f.nightstands??[],f.bedsideShelves);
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
    const through=assembled?f.stairs.flatMap((q,i)=>{
      const r=f.stairRuns[i];
      return !r?.paired?[]:r.fold&&r.landing?[q,r.fold.lower,r.landing]:[q];
    }):[];
    ctx.save();
    if(through.length){
      // Reveal the existing lower flight through its registered opening.
      // Clip the slab and its shadows together, including edge openings.
      const visible=rings(through);
      visible.rect(-padX,-padY,w,h);
      ctx.clip(visible,'evenodd');
    }
    if(f.roofPatches?.length){
      // A low, separate finish on the exposed roof only. Preserve all
      // breaks between fragments and leave the underlying access visible.
      const surface=rings(f.roofPatches);
      ctx.save();
      const depth=Math.min(6,thickness*.63);
      ctx.save();
      ctx.translate(0,depth);
      ctx.fillStyle='#849395';
      if(!moving){
        ctx.shadowOffsetY=scale*(assembled?2:5);
        ctx.shadowColor='rgba(36,51,60,.18)';
        ctx.shadowBlur=scale*6;
      }
      ctx.fill(surface,'evenodd');
      ctx.restore();
      const wash=ctx.createLinearGradient(edge.left,edge.top,edge.right,edge.bottom);
      wash.addColorStop(0,'#c8d3d4');wash.addColorStop(.52,'#e1e7e7');wash.addColorStop(1,'#b3c0c3');
      ctx.fillStyle=wash;ctx.fill(surface,'evenodd');
      ctx.lineWidth=1;ctx.strokeStyle='#8c9fa2';ctx.stroke(surface);
      if(!moving){
        ctx.clip(surface,'evenodd');
        ctx.shadowOffsetX=scale*Math.min(20,rise*.4);
        ctx.shadowOffsetY=scale*Math.min(26,rise*.55);
        ctx.shadowBlur=scale*clamp(rise*.3,3,18);
        ctx.shadowColor='rgba(36,48,54,.24)';ctx.fillStyle='#8b9698';ctx.fill(slab,'evenodd');
      }
      for(const outlet of f.roofOutlets??[]){
        const size=clamp(f.finishUnit*.15,1.6,10);
        ctx.save();
        ctx.shadowColor='transparent';
        ctx.clip(surface,'evenodd');
        ctx.translate(outlet.x,outlet.y);ctx.scale(1,Math.sin(f.tilt));
        ctx.lineWidth=Math.max(.6,size*.19);
        ctx.strokeStyle='#4b6269';ctx.fillStyle='#e2ebeb';
        ctx.beginPath();ctx.arc(0,0,size,0,Math.PI*2);ctx.fill();ctx.stroke();
        ctx.fillStyle='#46606b';ctx.beginPath();ctx.arc(0,0,size*.51,0,Math.PI*2);ctx.fill();
        ctx.restore();
      }
      ctx.restore();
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
    // Draw below the slab and the wall buffer, without cutting stair voids.
    for(const q of f.entrySteps??[]){
      ctx.save();
      ctx.lineWidth=.72;
      ctx.strokeStyle=blue?'#8497ba':'#a2907c';
      for(const face of entryFaces(q,f.finishUnit,f.tilt)){
        const path=rings([face.points]);
        ctx.fillStyle=face.kind==='tread'?(blue?'#dce6fa':'#ede0ca'):
          face.kind==='riser'?(blue?'#aab9d3':'#bcaa91'):(blue?'#95a7c7':'#aa9883');
        ctx.fill(path);ctx.stroke(path);
      }
      ctx.restore();
    }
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
    for(const deck of [...f.decks,...(showFinishes?[]:f.walkways??[])]){
      if(showFinishes&&f.fixtureZones?.some(z=>z.localGrid&&z.finish==="terrace"&&z.points.every(p=>deck.some(d=>Math.hypot(p.x-d.x,p.y-d.y)<.05))))continue;
      const [a,b]=deck;
      const finish=ctx.createLinearGradient(a.x,a.y,b.x,b.y);
      finish.addColorStop(0,blue?'#c2d5ee':'#d7c6b3');
      finish.addColorStop(.28,blue?'#d1e1f7':'#eadac6');
      finish.addColorStop(1,blue?'#d8e6fa':'#ede2d1');
      ctx.fillStyle=finish;
      ctx.fill(rings([deck]));
    }
    // A flat rug follows the slab, beneath contact shadows and furniture.
    if(f.terracePools?.length)poolSurface(ctx,f,blue,moving);
    for(const rug of f.rugs)paintRug(ctx,rug,blue,!moving);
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
        for(const {ring} of bedsides)lounge.push(subQuad(ring,.045,.19,.955,.954));
        for(const kind of ['wardrobes','consoles','bayCabinets','benches'] as const)
          for(const cabinet of f[kind]??[])lounge.push(inset(cabinet,.93));
        for(const piece of f.sittingPieces??[])if(piece.kind!=='seat'&&piece.kind!=='tableLamp')lounge.push(inset(piece.ring,.7));
        for(const chair of [...f.armchairs,...f.sideTables])lounge.push(inset(chair,.59));
        ctx.fillStyle='#cec8bc'; ctx.fill(rings([...f.baths,...vanities.map(r=>inset(r,.8)),
          ...f.toilets.flatMap(q=>panContact(q,true)),...f.bidets.flatMap(q=>panContact(q,false)),...f.beds.map(q=>subQuad(q,.08,.096,.92,.92)),
          ...lounge,...f.recycling??[],...f.equipment??[],...f.racks??[],...f.loungers.map(q=>inset(q,.79)),...f.chairs.map(q=>inset(q,.64)),...f.coffeeTables.map(q=>inset(q,.72))]));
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
        if(!visible[i])continue;
        if(run.exterior||(run.arrival && !(assembled&&run.paired)))flightLayer(ctx,f,i,blue,false);
        continue;
      }
      const shape=rings(run?.landing?[stair,run.landing]:[stair]);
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
        (f.furnitureRise??f.nominalRise??rise)*scale,datum,f.elevation);
      for(const deck of f.decks){
        const measured=terraceReturns(deck,f.sliders,Math.sin(f.tilt));
        if(measured){
          for(const {a,b,width} of measured){
            mesh.strip(screen(a),screen(b),width*scale,0,.24);
            mesh.strip(screen(a),screen(b),width*scale,.24,.27,blue?[164,182,214]:[194,182,163]);
          }
          continue;
        }
        for(let j=0;j<3;j++){
          const a=screen(deck[j]),b=screen(deck[j+1]),g=gauge*scale;
          mesh.strip(a,b,g*.66,0,.24,undefined,undefined,g*.30);
          mesh.strip(a,b,g*.75,.24,.27,blue?[164,182,214]:[194,182,163],undefined,g*.32);
        }
      }
      for(const {a,b,lip,slats,gauge:measured} of f.rails){
        const thickness=measured?Math.max(.75,measured*scale):gauge*scale*.72;
        if(lip){
          // A slab nosing outside the glazing stays at floor level.
          mesh.strip(screen(a),screen(b),thickness,0,.012,[184,178,171],[209,205,196]);
        }else if(slats){
          // Keep the outside face and head flush with the two adjoining
          // frames. The space between each pair of battens remains open.
          const at=(t:number)=>screen({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
          mesh.strip(at(0),at(1),thickness,0,.018);
          for(let i=0;i<slats;i++)mesh.strip(at((i+.32)/slats),at((i+.68)/slats),thickness,
            .018,cutaway?.12:.91,blue?[149,171,205]:[182,164,136],blue?[200,216,239]:[216,202,176]);
          if(!cutaway)mesh.strip(at(0),at(1),thickness,.91,1);
        }else if(measured&&!cutaway){
          mesh.strip(screen(a),screen(b),thickness,0,.018);
          mesh.strip(screen(a),screen(b),thickness,.91,1);
        }else mesh.strip(screen(a),screen(b),thickness,0,.12);
      }
      for(const m of f.guestMarks??[])mesh.guestMark(m.kind,m.ring.map(screen));
      for(const q of f.recycling??[])mesh.recyclingUnit(q.map(screen));
      for(const q of f.equipment??[])mesh.serviceModule(q.map(screen),false);
      for(const q of f.racks??[])mesh.serviceModule(q.map(screen),true);
      for(const q of fittings??[]){
        const shared=showFinishes&&q.kind==='shower'&&(f.rooms.some(r=>r.finish==='bath'&&
          q.ring.every(p=>insideRoom(p,r.finishPoints??r.points)))||
          !!f.wetZones?.some(z=>q.ring.every(p=>insideRoom(p,z))));
        mesh.fitting(q.kind,q.ring.map(screen),q.showerFloor?.map(screen),q.showerBacking,q.cabinet?.map(screen),shared,q.basinSpan,q.poolCushion);
      }
      for(const {a,b,square,flight} of f.posts){
        // Keep the square footprint visible from above, even if an
        // assembled lower floor supplies the paired flight.
        mesh.post(screen(a),screen(b),gauge*scale,square,flight!==undefined?.016:cutaway?.12:1);
      }
      // Louver spacing and elevation are illustrative. No transparent pane.
      for(const q of f.ventGrilles??[]){
        const [a,b,,d]=q.map(screen),depth=Math.hypot(d.x-a.x,d.y-a.y);
        mesh.strip(a,b,depth,0,cutaway?.105:1,[73,83,86],[78,88,91]);
        for(let i=0;i<(cutaway?2:11);i++){
          const z=.03+i*(cutaway?.044:.084);
          mesh.strip(a,b,depth*1.04,z,z+.034,[137,148,149],[173,183,184]);
        }
      }
      // A measured slider and its solid return share both faces at every zoom.
      for(const {a,b,panels,gauge:measured,frameCut,stagger} of f.sliders){
        const thickness=measured?Math.max(.75,measured*scale):gauge*scale*(cutaway?.72:1);
        if(stagger)mesh.slider(screen(a),screen(b),thickness,panels,stagger,cutaway);
        else if(cutaway&&frameCut){
          mesh.strip(screen(a),screen(b),thickness,0,.04,[133,146,153],[201,214,220]);
          mesh.strip(screen(a),screen(b),thickness*.29,.04,.055,[133,146,153],[114,135,145]);
        }else if(cutaway)mesh.strip(screen(a),screen(b),thickness,0,.12);
        else mesh.slider(screen(a),screen(b),thickness,panels);
      }
      for(const {a,b} of f.thresholds)mesh.strip(screen(a),screen(b),gauge*scale,0,.022,[207,206,205],[222,221,219]);
      for(const [i,stair] of f.stairs.entries()){
        const run=f.stairRuns[i];
        if(!run?.ascent||!visible[i]||run.arrival||run.exterior)continue;
        // A projecting flight must share the wall depth buffer. Painting
        // these surfaces in separate layers hides treads at shallow angles.
        const factor=f.stairFactor;
        if(run.fold&&run.landing){
          const {lower,steps}=run.fold,join=factor*steps/run.steps;
          mesh.stair(lower.map(screen),steps,-1,join,0,factor,true);
          mesh.platform(run.landing.map(screen),join);
          landingGuard(run.landing.map(screen),Math.sin(f.tilt),join,factor,blue,mesh.strip);
          mesh.stair(stair.map(screen),run.steps-steps,-1,factor-join,join,factor,true);
        }else mesh.stair(stair.map(screen),run.steps,run.ascent,factor);
      }
      for(const q of f.wardrobes??[])mesh.wardrobe(q.map(screen));
      // Cabinet detectors store the back first. The mesh models the
      // front first, including its pull and the toe recess underneath.
      const tables=f.tables.map(q=>q.map(screen));
      const deskSeats=f.deskLights?.length?f.chairs.map(q=>q.map(screen)):undefined;
      for(const kind of ['consoles','bayCabinets','benches'] as const)
        for(const [a,b,c,d] of f[kind]??[])mesh.wardrobe([d,c,b,a].map(screen),kind,tables,
          // A printed junction already separates adjacent modules.
          kind==='benches'&&f.benches.some(([p,q,r,s])=>{
            const span=(x:Point,y:Point)=>Math.hypot(x.x-y.x,(x.y-y.y)/Math.sin(f.tilt));
            const close=(x:Point,y:Point)=>span(x,y)<.13*span(d,a);
            return p!==a&&((close(p,b)&&close(s,c))||(close(q,a)&&close(r,d)));
          }),
          kind==='consoles'&&f.consoles.some(q=>q[0]!==a&&[q[2],q[3]].some(p=>(p.x===c.x&&p.y===c.y)||(p.x===d.x&&p.y===d.y))),
          kind==='consoles'&&f.deskLights?.some(lamp=>insideRoom(lamp[0],[a,b,c,d]))&&
          f.chairs.some(q=>q.some(t=>insideRoom(t,[a,b,{x:2*c.x-b.x,y:2*c.y-b.y},{x:2*d.x-a.x,y:2*d.y-a.y}]))),
          deskSeats);
      for(const q of bedsides)mesh.bedside({...q,ring:q.ring.map(screen)});
      for(const q of f.serviceVoids??[])mesh.voidFloor(q.map(screen));
      for(const q of f.liningInserts??[])mesh.liningInsert(q.map(screen),cutaway);
      for(const q of f.wallHatches??[])mesh.wallDetail(q.map(screen),true,cutaway);
      for(const q of f.wallPanels??[])mesh.wallDetail(q.map(screen),false,cutaway);
      for(const q of f.liftWells??[])mesh.lift(q.map(screen),cutaway,true);
      for(const q of f.liftCars??[])mesh.lift(q.map(screen),cutaway);
      for(const q of f.deskLights??[])mesh.tableLamp(q.map(screen),true);
      for(const q of f.bedsideLights??[])mesh.tableLamp(q.map(screen));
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
          if(backing)mesh.lining(backing.map(screen),gauge*scale,cutaway);
          const builtIn=kind==='baths'&&(f.bathSurrounds??[]).some(deck=>
            insideRoom({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2},deck));
          mesh.fixture(q.map(screen),kind,kind==='baths'?f.bathTaps[i]:undefined,inset||!!backing,!!backing,inset||builtIn);
        }
      for(const {a,b,panels} of f.panelTracks){
        if(panels!==1){mesh.track(screen(a),screen(b),gauge*scale,cutaway);continue;}
        // One closed sliding leaf, with no swing arc or duplicate lintel.
        mesh.singleTrack(screen(a),screen(b),gauge*scale,cutaway);
      }
      for(const {a,b} of f.swingPairs)mesh.swing(screen(a),screen(b),gauge*scale,cutaway);
      // A recessed approach stays passable. Only a confirmed dressing
      // receives a lintel above its two runners.
      for(const {a,b} of f.slidingAccess){
        if(f.panelTracks.some(t=>t.panels&&t.a.x===a.x&&t.a.y===a.y&&t.b.x===b.x&&t.b.y===b.y))continue;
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
      for(const bed of f.beds){
        // A shared backing already carries the head of the bed. The
        // projected edge stays collinear under pan, zoom and rotation.
        const fitted=f.headboardBackings?.some(([,,a,b])=>{
          const x=b.x-a.x,y=b.y-a.y,d=x*x+y*y;
          if(!d)return false;
          const along=(p:Point)=>((p.x-a.x)*x+(p.y-a.y)*y)/d;
          return Math.abs(along(bed[0])-along(bed[1]))<.8&&bed.slice(0,2).every(p=>
            along(p)>=-1e-6&&along(p)<=1.000001&&Math.abs((p.x-a.x)*y-(p.y-a.y)*x)<d*1e-6);
        });
        mesh.bed(bed.map(screen),fitted);
      }
      for(const {main,side} of sofaGroups(f.sofas)){
        mesh.livingPiece(main.map(screen),'sofas',side?'main':undefined,
          !side&&f.threePanelBacks?.includes(f.sofas.indexOf(main)));
        if(side)mesh.livingPiece(side.map(screen),'sofas','side');
      }
      for(const kind of ['armchairs','lowTables'] as const)
        for(const item of f[kind]){
          if(kind==='armchairs'&&f.sittingPieces?.some(t=>t.kind==='seat'&&t.ring[0].x===item[0].x&&t.ring[0].y===item[0].y))
            mesh.sittingPiece(item.map(screen),'seat');
          else mesh.livingPiece(item.map(screen),kind);
        }
      for(const piece of f.sittingPieces??[])if(piece.kind!=='seat')mesh.sittingPiece(piece.ring.map(screen),piece.kind);
      for(const table of f.sideTables)mesh.roundTable(table.map(screen),false);
      for(const seat of f.loungers)mesh.lounger(seat.map(screen));
      for(const chair of f.chairs)mesh.patioPiece(chair.map(screen),true,f.slattedSeating);
      for(const table of f.coffeeTables)mesh.patioPiece(table.map(screen),false,false,!!fittings?.some(t=>t.poolCushion));
      for(const [i,table] of tables.entries())mesh.diningTable(table,f.squareTables?.some(q=>
        q.every((p,j)=>p.x===f.tables[i][j].x&&p.y===f.tables[i][j].y)));
      for(const {a,b,casement,deepReveal,glassDepth,pairedProfile} of f.openings){
        if(glassDepth)sideGlass(screen(a),screen(b),glassDepth*scale,Math.sin(f.tilt),cutaway,blue,mesh.strip,pairedProfile);
        else if(casement){
          const band=windowBand(a,b,f.walls,f.tilt,gauge);
          mesh.casement(screen(band.a),screen(band.b),band.depth*scale,cutaway,!!deepReveal);
        }
        else if(!cutaway)mesh.opening(screen(a),screen(b),gauge*scale);
      }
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
      for(const {a,b,gauge:measured} of [...f.doors,...f.passages]){
        if(f.swingPairs.some(q=>(q.a.x===a.x&&q.a.y===a.y&&q.b.x===b.x&&q.b.y===b.y)||(q.b.x===a.x&&q.b.y===a.y&&q.a.x===b.x&&q.a.y===b.y)))continue;
        mesh.doorway(screen(a),screen(b),measured?Math.max(.75,measured*scale):gauge*scale,true,cutaway);
      }
      mesh.finish();
      if(assembled&&scene.length>1&&(incoming.length||mesh.railPixels.length)){
        railCarry=bridgeRails(incoming,mesh,pixels.data,light.width,x0,y0,
          rise*scale*f.stairFactor,thickness*scale,(x,y)=>ctx.isPointInPath(slab,x,y,'evenodd'));
      }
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
