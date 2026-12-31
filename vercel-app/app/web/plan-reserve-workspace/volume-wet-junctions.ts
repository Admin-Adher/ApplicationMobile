import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';

type Segment={a:Point;b:Point;widthPct?:number};
const eps=1e-7;
const between=(v:number,a:number,b:number,pad=eps)=>v>=Math.min(a,b)-pad&&v<=Math.max(a,b)+pad;

// Reconcile the two faces of a wet-room partition with its single
// centreline in the model. Work in sheet space once. A camera move must
// never change which returns, openings or corner joints are visible.
export function wetJunctions(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {structuralWalls:walls,footprints:slabs,fittings=[]}=level;
  const {width:w,height:h,pixels}=sheet;
  if(level.purpose==='ceiling'||!walls?.length||walls.length>900||!slabs?.length||
    !(w>0&&h>0&&w*h===pixels.length&&level.width>0&&level.height>0))return level;
  const wet=new Set(fittings.filter(f=>['vanitySingle','vanityRight','vanityDouble',
    'bathTub','wcBowl','bidetBowl','shower'].includes(f.kind)).map(f=>f.room));
  if(!wet.size)return level;
  const sx=level.width/100,sy=level.height/100;
  const rooms=level.rooms.filter(r=>r.kind==='room'&&!r.axis&&!r.candidate&&!r.reference&&
    !r.inferred&&!r.learned&&r.polygon?.length&&wet.has(r.label)).map(r=>r.polygon!);
  const borders=rooms.map(q=>{
    const xs=q.map(p=>p.x),ys=q.map(p=>p.y);
    return {l:Math.min(...xs),r:Math.max(...xs),t:Math.min(...ys),b:Math.max(...ys)};
  });
  const local=(p:Point)=>borders.some(q=>between(p.x,q.l,q.r,22/sx)&&between(p.y,q.t,q.b,22/sy));
  const protectedLines=[level.openings,level.doors,level.passages,level.slidingAccess,level.thresholds,
    level.posts,level.sliders,level.halls,level.jambs,level.rails,level.panelTracks,level.swingPairs,
    level.sideAccess,level.suiteAccess].flatMap(a=>a??[]);
  const occupied=[...fittings.map(f=>f.ring),...level.baths??[],...level.basins??[],...level.toilets??[],
    ...level.beds??[],...level.stairs??[],...level.insetCounters??[],...level.wardrobes??[],...level.decks??[]];
  const move=(line:Segment,p:Point,end:Point,basis:Segment[],trimOnly=false)=>{
    const dir=Math.abs(p.x-end.x)<eps?'y':Math.abs(p.y-end.y)<eps?'x':undefined;
    if(!dir||line.widthPct!=null)return p;
    const side=dir==='x'?'y':'x',scale=dir==='x'?sx:sy,across=dir==='x'?sy:sx;
    const length=Math.abs(p[dir]-end[dir])*scale;
    if(length<24)return p;
    const sign=Math.sign(p[dir]-end[dir]);
    // The host must actually span the intersection. No nearest-neighbour
    // snapping between the tips of unrelated or oblique segments.
    const options=basis.filter(l=>l!==line&&l.widthPct==null&&
      Math.abs(l.a[dir]-l.b[dir])<eps&&Math.abs(l.a[side]-l.b[side])*across>=24&&
      between(p[side],l.a[side],l.b[side])&&Math.abs(p[dir]-l.a[dir])*scale<=23);
    const crossed=options.filter(l=>(l.a[dir]-p[dir])*sign<=eps);
    // When the endpoint already crosses one wall, a second parallel
    // wall farther away is not an invitation to extend through it.
    if(crossed.length>1||(!crossed.length&&options.length!==1))return p;
    const host=crossed[0]??options[0],at=host.a[dir],d=(at-p[dir])*scale*sign;
    if(Math.abs(d)<eps||d>(trimOnly?0:12)||Math.abs(d)>length*.29||options.length>1&&Math.abs(d)>6)return p;
    const joint={...p,[dir]:at};
    if(!local(joint)||!slabs.reduce((yes,s)=>yes!==insideRoom(joint,s),false))return p;
    const meets=(l:Segment,pad:number)=>
      Math.min(l.a[dir],l.b[dir])<=Math.max(p[dir],at)+pad/scale&&
      Math.max(l.a[dir],l.b[dir])>=Math.min(p[dir],at)-pad/scale&&
      between(p[side],l.a[side],l.b[side],pad/across);
    if(protectedLines.some(l=>meets(l,3)))return p;
    // At a split T the two backing segments can end on either side
    // of the junction. They must be on exactly the same axis.
    const continuation=(l:Segment)=>[l.a,l.b].every(t=>Math.abs(t[side]-p[side])<eps)&&
      Math.max((l.a[dir]-at)*sign,(l.b[dir]-at)*sign)*scale>24;
    if(basis.some(l=>l!==line&&l!==host&&meets(l,.1)&&!continuation(l)))return p;
    const sample=(t:number)=>({...p,[dir]:p[dir]+(at-p[dir])*t});
    const ink=(t:number)=>{
      const q=sample(t),x=Math.floor(q.x*w/100),y=Math.floor(q.y*h/100);
      let count=0;
      for(let j=-3;j<=3;j++){
        const a=x+(dir==='y'?j:0),b=y+(dir==='x'?j:0);
        if(a<0||b<0||a>=w||b>=h)continue;
        const c=pixels[b*w+a];
        if((c&255)+(c>>>8&255)+(c>>>16&255)<315)count++;
      }
      return count;
    };
    // Never cut off a short return that visibly continues beyond
    // this candidate in the source.
    if(d< -3&&[-.4,-.7,-1].every(t=>ink(t)>=3))return p;
    if(d>0){
      // Two aligned ends and a thick transverse stroke must be present
      // in the actual drawing. Never span a void, fixture or empty gap.
      if(![0,.12,.25].some(t=>ink(t)>=2)||![.75,.88,1].some(t=>ink(t)>=2)||
         ![.3,.4,.5,.6,.7].some(t=>ink(t)>=3))return p;
      if(!slabs.reduce((yes,s)=>yes!==insideRoom(p,s),false))return p;
      if(occupied.some(q=>insideRoom(sample(.5),q))||[...slabs,...occupied].some(q=>
        q.some((a,i)=>meets({a,b:q[(i+1)%q.length]},.01))))return p;
    }else if(d< -10){
      // A dimension arrow has a narrow shaft, a broad terminal stroke
      // and no heavy line beyond its tip. Keep real projecting walls.
      const elbow=Math.min(Math.abs(p[side]-host.a[side]),Math.abs(p[side]-host.b[side]))<eps;
      const arrow=elbow&&[.04,.12,.2].some(t=>ink(t)>=4)&&[.32,.42,.52,.62,.72].every(t=>ink(t)<=2);
      // A facade with transverse hatch strokes can also produce a
      // short false tail. Require clear breaks before and after the tip.
      const hatch=!elbow&&d>=-14&&Math.abs(host.a[side]-host.b[side])*across>length*4&&
        [.2,.3,.4,.5,.6,.7,.8].filter(t=>ink(t)<=1).length>=2&&
        [.2,.3,.4,.5,.6,.7,.8].filter(t=>ink(t)>=5).length>=2;
      if(!(arrow||hatch)||![-.28,-.45].every(t=>ink(t)<=2))return p;
    }
    return joint;
  };
  const join=(basis:Segment[],trimOnly=false)=>basis.map(l=>{
    const a=move(l,l.a,l.b,basis,trimOnly),b=move(l,l.b,l.a,basis,trimOnly);
    return a===l.a&&b===l.b?l:{...l,a,b};
  });
  const next=join(walls);
  if(!next.some((l,i)=>l!==walls[i]))return level;
  // Finish the other arm of an L after the first reaches its host.
  // Never chain extensions from newly created material.
  return {...level,structuralWalls:join(next,true)};
}
