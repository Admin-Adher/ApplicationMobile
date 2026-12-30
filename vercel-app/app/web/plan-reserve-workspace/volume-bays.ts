import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, PlanFeature, Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

export type Bay = {outline:Point[]; returns:WallTrace[]};

// A threshold can be continuous on paper even when a stair or a furniture
// symbol cuts the room mask in two. Work in the local axes of an observed
// terrace. Require four independent printed edges, a thick transverse
// threshold, and measured interiors on both sides of the internal partition.
// Never use the page axes, room name, bounding box or a neighbouring unit.
export function measuredBays(sheet:SheetPixels,analysis:PlanAnalysis,rooms:PlanFeature[]):Bay[] {
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  const items=analysis.interiors??[],result:Bay[]=[];
  if(items.length>2048 || rooms.length>512 || !rooms.length || !Number.isSafeInteger(w) ||
    !Number.isSafeInteger(h) || Math.min(w,h)<100 || extent>2400 || w*h>4000000 || pixels.length!==w*h)return [];
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const from=(p:Point)=>({x:p.x*100/w,y:p.y*100/h});
  const length=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
  const dark=(p:Point)=>{
    if(!(p.x>=0&&p.x<w&&p.y>=0&&p.y<h))return false;
    const c=pixels[Math.floor(p.y)*w+Math.floor(p.x)];
    return (c&255)+(c>>>8&255)+(c>>>16&255)<3*177;
  };
  const centres=items.filter(i=>i.polygon && !i.terrace && !i.fragment && !i.sharedFor && valid(i));
  let attempts=0;
  for(const item of items){
    if(item.clue!=='closed'||item.fragment||item.sharedFor||item.polygon?.length!==4||!item.polygon.every(valid))continue;
    const quad=item.polygon.map(px);
    for(let i=0;i<4;i++){
      const a=quad[i],b=quad[(i+1)%4],c=quad[(i+2)%4],d=quad[(i+3)%4];
      const width=length(a,b),short=length(b,c);
      if(width<Math.max(52,extent*.045)||width>extent*.16||short<width*.14||short>width*.46||
        Math.abs(length(c,d)-width)>width*.025 || Math.abs(length(a,d)-short)>short*.05)continue;
      const u=(b.x-a.x)/width,v=(b.y-a.y)/width;
      const sign=(c.y-b.y)*u-(c.x-b.x)*v>0?1:-1;
      const at=(x:number,y:number)=>({x:a.x+u*x+v*y*sign,y:a.y+v*x-u*y*sign});
      const local=(p:Point)=>{
        const q=px(p),dx=q.x-a.x,dy=q.y-a.y;
        return {x:u*dx+v*dy,y:(v*dx-u*dy)*sign};
      };
      if(length(at(0,-short),d)>short*.08||length(at(width,-short),c)>short*.08)continue;
      const within=(p:Point)=>p.x>0&&p.x<width&&p.y>0&&p.y<width*2;
      if(!rooms.some(r=>r.kind==='room' && !r.axis && !r.confirmed && within(local(r))))continue;
      const anchors=centres.map(r=>({...local(r),clue:r.clue})).filter(within);
      if(anchors.length<3||!anchors.some(r=>['bath','wc','wash'].includes(r.clue)))continue;
      if(++attempts>32)return result;
      // A printed sliding track is substantially thicker than a dashed
      // dimension line. Reject a gap even if both jambs line up.
      const band=Math.max(4,Math.round(width*.055));
      let heavy=0;
      for(let x=0;x<width;x++){
        let n=0;
        for(let y=-1;y<=band;y++)if(dark(at(x,y)))n++;
        if(n>=band*.42)heavy++;
      }
      if(heavy<width*.86)continue;
      const radius=Math.max(1,Math.round(extent*.0008));
      const continuous=(vertical:boolean,offset:number,start:number,end:number)=>{
        let missed=0,dense=0,gap=0;
        for(let k=start;k<end;k++){
          let n=0;
          for(let j=-radius;j<=radius;j++)if(dark(vertical?at(offset+j,k):at(k,offset+j)))n++;
          if(n>=2)dense++;
          if(n)gap=0;
          else if(++gap>radius||++missed>(end-start)*.04)return -1;
        }
        return dense/(end-start);
      };
      // Stop at the first qualifying rear wall. Each side must continue
      // all the way from this wall to the same threshold.
      const limit=Math.min(width*2,extent*.21);
      const side=(x:number,dir:number,depth:number)=>{
        let best=.55,value:number|undefined;
        for(let step=-2;step<=band;step++){
          const score=continuous(true,x+dir*step,1,depth);
          if(score>best){best=score;value=x+dir*step;}
        }
        return value;
      };
      for(let depth=Math.ceil(width*.85);depth<=limit;depth++){
        if(continuous(false,depth,1,width-1)<.45)continue;
        const seen=anchors.filter(r=>r.y<depth);
        if(!seen.some(r=>r.x<width*.46)||!seen.some(r=>r.x>width*.54)||
          !seen.some(r=>r.y>depth*.65)||!seen.some(r=>r.y<depth*.38)||
          !seen.some(r=>['bath','wc','wash'].includes(r.clue)))continue;
        const left=side(0,-1,depth),right=side(width,1,depth);
        if(left===undefined||right===undefined)continue;
        const corners=[at(left,0),at(right,0),at(right,depth),at(left,depth)];
        const outline=corners.map(from);
        if(!outline.every(valid))break;
        // A confirmed edit is authoritative, even if it is smaller than
        // the imprint. Ignore the whole repair rather than overriding it.
        if(rooms.some(r=>r.confirmed && r.polygon?.some(q=>{
          const p=local(q);
          return p.x>=left&&p.x<=right&&p.y>=0&&p.y<=depth;
        })))break;
        const returns=[1,2,3].map(j=>({a:outline[j],b:outline[(j+1)%4]}));
        if(!result.some(r=>length(px(r.outline[0]),corners[0])<band))result.push({outline,returns});
        break;
      }
    }
  }
  return result;
}

// The original wall traces remain the only input to storey registration.
// Replace only fragments on the same ink line. Never draw across the glass.
export function completeReturns(sheet:SheetPixels,walls:WallTrace[],bays:Bay[]){
  if(!bays.length||!walls.length)return walls;
  const {width:w,height:h}=sheet;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  let result=walls;
  for(const bay of bays)for(const edge of bay.returns){
    const a=px(edge.a),b=px(edge.b),len=Math.hypot(b.x-a.x,b.y-a.y);
    const tolerance=Math.max(2,Math.max(w,h)*.003);
    const along=(q:Point)=>{
      const p=px(q),x=p.x-a.x,y=p.y-a.y;
      const d=(x*(b.x-a.x)+y*(b.y-a.y))/len;
      return d>=-tolerance&&d<=len+tolerance&&Math.abs(x*(b.y-a.y)-y*(b.x-a.x))<=tolerance*len;
    };
    result=result.filter(l=>!(along(l.a)&&along(l.b)));
    result.push(edge);
  }
  return result.length<=480?result:walls;
}
