import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom,type VolumeLevel } from './volume-geometry';

// Called only for a verified bank of recycling modules. A revision cloud
// can bite into the apron, although the original rim is still printed.
// Keep the original endpoints and every vertex outside this one frontage.
export function recyclingFloor(sheet:SheetPixels,level:VolumeLevel,modules:Point[][]){
  const rings=level.footprints??[],{width:w,height:h,pixels}=sheet;
  const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<64||h<64||w*h>4e6||pixels.length!==w*h||
    modules.length!==3||!modules.every(q=>q.length===4&&q.every(valid))||
    level.rooms.length>600||!rings.length||rings.length>64||rings.reduce((n,r)=>n+r.length,0)>4096||
    rings.some(r=>r.length<3||!r.every(valid)))return rings;
  const [a,b,,d]=modules[0];
  const dx=(b.x-a.x)*w/100,dy=(b.y-a.y)*h/100,pitch=Math.hypot(dx,dy);
  if(pitch<16||pitch>200)return rings;
  const ux=dx/pitch,uy=dy/pitch,sign=Math.sign((d.y-a.y)*h*ux-(d.x-a.x)*w*uy);
  const local=(p:Point)=>{
    const x=(p.x-a.x)*w/100,y=(p.y-a.y)*h/100;
    return {u:x*ux+y*uy,v:sign*(y*ux-x*uy)};
  };
  const depth=local(d).v;
  if(depth<.4*pitch||depth>.95*pitch)return rings;
  const boxes=modules.map(q=>q.map(local)).sort((l,r)=>l[0].u-r[0].u);
  if(boxes.some(([l,r,s,t],i)=>Math.abs(l.v)>.06*pitch||Math.abs(r.v)>.06*pitch||
    Math.abs(t.v-depth)>.06*pitch||Math.abs(s.v-depth)>.06*pitch||Math.abs(t.u-l.u)>.04*pitch||
    Math.abs(s.u-r.u)>.04*pitch||Math.abs(r.u-l.u-pitch)>.1*pitch||
    i>0&&Math.abs(l.u-boxes[i-1][1].u)>.1*pitch))return rings;
  const left=boxes[0][0].u,right=boxes[2][1].u;
  const zones=level.rooms.filter(r=>r.kind==='room'&&!r.candidate&&!r.reference&&!r.inferred&&!r.learned&&
    r.polygon?.length===4&&r.polygon.every(valid)&&insideRoom(r,r.polygon)&&
    /\b(?:reciclaje|recycling|recyclage)\b/i.test(r.label)).map(r=>r.polygon!.map(local)).filter(q=>
      Math.abs(Math.min(...q.map(p=>p.u))-left)<.15*pitch&&Math.abs(Math.max(...q.map(p=>p.u))-right)<.15*pitch&&
      Math.abs(Math.min(...q.map(p=>p.v))-depth)<.15*pitch);
  if(zones.length!==1)return rings;
  const front=Math.max(...zones[0].map(p=>p.v));
  if(front-depth<.4*pitch||front-depth>1.5*pitch)return rings;
  const outer=rings.filter(r=>modules.every(q=>q.every(p=>insideRoom(p,r))));
  if(outer.length!==1)return rings;
  const ring=outer[0],localRing=ring.map(local);
  const near=localRing.map(({u,v})=>u>=left-.12*pitch&&u<=right+.12*pitch&&
    v>=front-.25*pitch&&v<=front+.25*pitch);
  const start=near.findIndex((hit,i)=>hit&&!near[(i+near.length-1)%near.length]);
  if(start<0)return rings;
  const run:number[]=[];
  for(let i=start;near[i];i=(i+1)%near.length)run.push(i);
  if(run.length<8||run.length!==near.filter(Boolean).length)return rings;
  const first=localRing[start],last=localRing[run[run.length-1]],span=last.u-first.u;
  if(Math.abs(span)<.7*(right-left)||Math.abs(last.v-first.v)>1||first.v<front-1)return rings;
  let dips=0,inDip=false;
  for(let k=0;k<run.length;k++){
    const p=localRing[run[k]],delta=first.v-p.v;
    if(delta< -1||delta>.32*pitch||k&&(p.u-localRing[run[k-1]].u)*Math.sign(span)<-.1)return rings;
    if(delta>.06*pitch&&!inDip){dips++;inDip=true;}
    if(delta<1)inDip=false;
  }
  if(dips<2)return rings;
  // A continuous dark line behind the coloured mark and clear paper
  // immediately outside it distinguish a true rim from a dashed grid.
  function dark(u:number,v:number){
    const x=Math.floor(a.x*w/100+u*ux-sign*v*uy),y=Math.floor(a.y*h/100+u*uy+sign*v*ux);
    if(x<0||x>=w||y<0||y>=h)return false;
    const c=pixels[y*w+x];
    return (c&255)<115&&(c>>>8&255)<115&&(c>>>16&255)<115;
  }
  const n=Math.ceil(Math.abs(span));
  let printed=0,outside=0;
  for(let i=0;i<n;i++){
    const t=(i+.5)/n,u=first.u+span*t,v=first.v+(last.v-first.v)*t;
    if(dark(u,v-.5)||dark(u,v+.5))printed++;
    if(dark(u,v+2.5))outside++;
  }
  if(printed<n*.96||outside>n*.08)return rings;
  const remove=new Set(run.slice(1,-1));
  // A cutout must be strictly contained in one measured equipment
  // footprint. Require the same defect under every module, never fill
  // unrelated holes in the aisle or outside this bank.
  const holes=boxes.map(([l,r,,t])=>rings.filter(q=>q!==ring&&q.every(p=>{
    const {u,v}=local(p);
    return u>l.u&&u<r.u&&v>l.v&&v<t.v;
  })));
  const fill=new Set(holes.every(group=>group.length===1)?holes.flat():[]);
  return rings.filter(r=>!fill.has(r)).map(r=>r===ring?r.filter((_,i)=>!remove.has(i)):r);
}
