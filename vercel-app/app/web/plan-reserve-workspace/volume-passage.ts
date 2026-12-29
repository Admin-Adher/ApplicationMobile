import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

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
    w*h>4_000_000||w*h!==pixels.length||!walls.length||walls.length>512||sliders.length<2||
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
    const center=(left+right)*.5;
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
    function dark(d:number,limit:number) {
      let count=0;
      for(let k=0;k<23;k++) if(tone(left+gap*(.11+.78*k/22),d)<limit)count++;
      return count;
    }
    if(Math.max(dark(-1,155),dark(0,155),dark(1,155))<19)return;
    // Ignore isolated thin grid traces. A sustained cross-wall or a
    // cluttered strip is incompatible with a clear passage.
    let solid=0,ink=0,rows=0;
    for(let d=Math.ceil(gap*.18);d<=gap*2.5;d++){
      const n=dark(d,185);ink+=n;rows++;
      solid=n>=17?solid+1:0;
      if(solid>=2)return;
    }
    if(ink>rows*23*.11)return;
    // A second fine stroke bounded by returns just outside the slab and
    // a central stem continuing beyond the main line distinguish a tread
    // from ordinary paired wall edges. Do not infer the rise or direction.
    for(let step=5;step<=gap*.18;step++){
      if(dark(-step,212)<19||dark(-step-2,185)>8)continue;
      let clear=true;
      for(let d=2;d<=step-2;d++)if(dark(-d,180)>5)clear=false;
      if(!clear)continue;
      function stem(from:number,to:number){
        let n=0,total=0;
        for(let d=2-step;d<=-2;d++){
          let found=false;
          for(let t=from;t<=to;t++)if(tone(t,d)<195){found=true;break;}
          if(found)n++;
          total++;
        }
        return total>1&&n>=total*.75;
      }
      if(!stem(left-gap*.04,left+gap*.1)||!stem(right-gap*.1,right+gap*.04)||
         !stem(center-gap*.045,center+gap*.045))continue;
      let mark=0;
      for(let d=1;d<=Math.floor(gap*.14);d++){
        for(let t=center-gap*.04;t<=center+gap*.04;t++)if(tone(t,d)<130){mark++;break;}
      }
      if(mark<gap*.085)continue;
      return {left,right};
    }
  }
  const result:WallTrace[]=[],thresholds:WallTrace[]=[];
  for(const [i,l] of lines.entries()){
    const hit=detect(l,1)??detect(l,-1);
    if(!hit){result.push(walls[i]);continue;}
    const at=(t:number)=>({x:(l.a.x+l.dx*t)*100/w,y:(l.a.y+l.dy*t)*100/h});
    const a=at(hit.left),b=at(hit.right);
    if(hit.left>.1)result.push({a:walls[i].a,b:a});
    if(l.length-hit.right>.1)result.push({a:b,b:walls[i].b});
    thresholds.push({a,b});
  }
  return thresholds.length&&thresholds.length<=16?{walls:result,thresholds}:empty;
}
