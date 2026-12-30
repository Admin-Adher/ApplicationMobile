import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';
import { galleryProfile } from './volume-gallery';
import { printedStep, throughPassages } from './volume-walkway';

const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
type PixelLine={a:Point;b:Point;length:number;dx:number;dy:number};

// Keep a line across a through passage at threshold height only when a
// measured external step, a centre mark, two long flanks and the sheet's
// neighbouring facade all agree. Never open a wall based on its aspect.
export function tracePassage(raster:SheetPixels,walls:WallTrace[],footprints:Point[][],
  sliders:WallTrace[]):{walls:WallTrace[];thresholds:WallTrace[]} {
  const empty={walls,thresholds:[] as WallTrace[]};
  const {width:w,height:h,pixels}=raster,extent=Math.max(w,h);
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<64||extent>2400||
    w*h>4_000_000||w*h!==pixels.length||!walls.length||walls.length>512||
    sliders.length>100||!footprints.length||footprints.reduce((n,r)=>n+r.length,0)>4096||
    footprints.some(r=>r.length<3||!r.every(valid))||
    [...walls,...sliders].some(l=>!valid(l.a)||!valid(l.b)))return empty;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  function line(l:WallTrace):PixelLine{
    const a=px(l.a),b=px(l.b),length=Math.hypot(b.x-a.x,b.y-a.y);
    return {a,b,length,dx:(b.x-a.x)/(length||1),dy:(b.y-a.y)/(length||1)};
  }
  const lines=walls.map(line),panels=sliders.map(line),rings=footprints.map(r=>r.map(px));
  function inside(p:Point){
    let inSlab=false;
    for(const ring of rings){
      let a=ring[ring.length-1];
      for(const b of ring){
        if((a.y>p.y)!==(b.y>p.y)&&p.x<a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y))inSlab=!inSlab;
        a=b;
      }
    }
    return inSlab;
  }
  function detect({a,length,dx,dy}:PixelLine,sign:number){
    if(length<36||length>extent*.12)return;
    const at=(t:number,d:number)=>({x:a.x+dx*t-sign*dy*d,y:a.y+dy*t+sign*dx*d});
    const along=(p:Point)=>(p.x-a.x)*dx+(p.y-a.y)*dy;
    const across=(p:Point)=>((p.y-a.y)*dx-(p.x-a.x)*dy)*sign;
    const tone=(t:number,d:number)=>{
      const p=at(t,d),x=Math.floor(p.x),y=Math.floor(p.y);
      if(x<0||x>=w||y<0||y>=h)return 255;
      const color=pixels[y*w+x];return ((color&255)+(color>>>8&255)+(color>>>16&255))/3;
    };
    const bracing:number[]=[];
    for(const l of lines){
      if(l.length<2.6*length||Math.abs(dx*l.dx+dy*l.dy)>.034)continue;
      const first=across(l.a),second=across(l.b);
      if(Math.abs(Math.min(first,second))>length*.08||Math.max(first,second)<length*2.5)continue;
      const u=along(first<second?l.a:l.b);
      if(u>=-1&&u<=length+1)bracing.push(Math.max(0,Math.min(length,u)));
    }
    if(bracing.length!==2)return;
    const [left,right]=bracing.sort((x,y)=>x-y),gap=right-left;
    if(gap<32||left>length*.18||right<length*.82)return;
    const neighbours=panels.filter(l=>l.length>=gap*.55&&Math.abs(dx*l.dy-dy*l.dx)<.045&&
      across(l.a)>gap*.3&&across(l.a)<gap*2);
    if(!neighbours.some(l=>{
      const end=Math.max(along(l.a),along(l.b));
      return end<=left+2&&end>left-gap*1.35&&neighbours.some(r=>{
        const start=Math.min(along(r.a),along(r.b));
        return start>=right-2&&start<right+gap*1.35&&Math.abs(across(l.a)-across(r.a))<gap*.085;
      });
    }))return;
    if(![.22,.5,.78].every(u=>{
      const t=left+gap*u;
      return !inside(at(t,-gap*.25))&&[.25,1.15,2.4].every(n=>inside(at(t,n*gap)));
    }))return;
    if(printedStep(tone,left,right))return {left,right};
  }
  const result:WallTrace[]=[],thresholds:WallTrace[]=[];
  if(sliders.length>=2)for(const [i,l] of lines.entries()){
    const hit=detect(l,1)??detect(l,-1);
    if(!hit){result.push(walls[i]);continue;}
    const at=(t:number)=>({x:(l.a.x+l.dx*t)*100/w,y:(l.a.y+l.dy*t)*100/h});
    const a=at(hit.left),b=at(hit.right);
    if(hit.left>.1)result.push({a:walls[i].a,b:a});
    if(l.length-hit.right>.1)result.push({a:b,b:walls[i].b});
    thresholds.push({a,b});
  }
  if(thresholds.length)return thresholds.length<=16?{walls:result,thresholds}:empty;

  // A thin tread may have no extruded wall at all. In that case the
  // gallery, its end returns and the full-depth passage supply independent
  // evidence. Only draw a sill on an existing slab, never remove a wall.
  const profile=galleryProfile(raster,footprints,false);
  if(!profile?.sides)return empty;
  const {point,u,v}=profile;
  for(const {start,end,sill} of throughPassages(profile)){
    const gap=end-start;
    if(![.22,.5,.78].every(k=>{
      const x=start+gap*k;
      return !inside(px(point(x,sill+gap*.25)))&&[.25,1.15,2.4].every(n=>inside(px(point(x,sill-n*gap))));
    }))continue;
    if(walls.some(({a,b})=>Math.max(Math.abs(v(a)-sill),Math.abs(v(b)-sill))<3&&
       Math.min(u(a),u(b))<end-gap*.1&&Math.max(u(a),u(b))>start+gap*.1))continue;
    thresholds.push({a:point(start,sill),b:point(end,sill)});
  }
  return thresholds.length&&thresholds.length<=16?{walls,thresholds}:empty;
}
