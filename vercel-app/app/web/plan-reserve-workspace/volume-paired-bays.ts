import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, PlanFeature, Point } from '../../../../lib/copilot/plan-intelligence';
import type { Bay } from './volume-bays';

// A furnished room beyond a heavy threshold can lose its mask along thin glazing.
// Look for two independently evidenced matching bays on this page. Never
// generate one from the other or extend the footprint into a blank patio.
export function pairedBays(sheet:SheetPixels,analysis:PlanAnalysis,rooms:PlanFeature[],slab:Uint8Array):Bay[]{
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  const items=analysis.interiors??[];
  if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<100||extent>2400||w*h>4_000_000||
     pixels.length!==w*h||slab.length!==w*h||rooms.length>512||items.length>2048||
     rooms.some(r=>r.confirmed))return [];
  const anchors=new Set(rooms.filter(r=>r.kind==='room'&&!r.axis&&!r.reference&&r.polygon).map(r=>r.polygon));
  if(anchors.size<2)return [];
  const hits:{bay:Bay;width:number;depth:number;centre:Point}[]=[];
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const from=(p:Point)=>({x:p.x*100/w,y:p.y*100/h});
  const valid=(p:Point)=>p.x>=0&&p.x<100&&p.y>=0&&p.y<100;
  const length=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
  const slot=(p:Point)=>Math.floor(p.x)+w*Math.floor(p.y);
  const dark=(p:Point)=>{
    if(!(p.x>=0&&p.x<w&&p.y>=0&&p.y<h))return false;
    const c=pixels[slot(p)];
    return (c&255)+(c>>>8&255)+(c>>>16&255)<3*177;
  };
  // Include fragments here. Even an uncertain terrace rules out an extension.
  const terraces=items.filter(i=>i.terrace);
  if(terraces.some(t=>!t.polygon||t.polygon.length<3||t.polygon.length>512||!t.polygon.every(valid))||
     terraces.reduce((n,t)=>n+t.polygon!.length,0)>4096)return [];
  let attempts=0;
  for(const item of items){
    if(item.clue!=='closed'||item.fragment||item.sharedFor||item.terrace||!item.polygon||
      !anchors.has(item.polygon)||item.polygon.length>8||item.polygon.length<4||!item.polygon.every(valid))continue;
    const poly=item.polygon.map(px),n=poly.length;
    for(let i=0;i<n;i++){
      const a=poly[i],b=poly[(i+1)%n],c=poly[(i+2)%n],d=poly[(i+n-1)%n];
      const width=length(a,b),short=length(b,c);
      if(width<Math.max(80,extent*.05)||width>extent*.16||short<width*.55||short>width||
         Math.abs(length(a,d)-short)>short*.1)continue;
      const u=(b.x-a.x)/width,v=(b.y-a.y)/width;
      const sign=(c.y-b.y)*u-(c.x-b.x)*v>0?1:-1;
      const at=(x:number,y:number)=>({x:a.x+u*x+v*y*sign,y:a.y+v*x-u*y*sign});
      const local=(p:Point)=>{
        const q=px(p),dx=q.x-a.x,dy=q.y-a.y;
        return {x:u*dx+v*dy,y:(v*dx-u*dy)*sign};
      };
      // The anchor must lie behind this edge and be supported by the
      // existing slab. Never use a rejected or transferred room as a seed.
      if(item.polygon.some(p=>local(p).y>1))continue;
      if(length(at(0,-short),d)>short*.1||length(at(width,-short),c)>short*.05)continue;
      if(![.2,.5,.8].every(x=>[.25,.5,.75].every(y=>slab[slot(at(x*width,-short*y))])))continue;
      if(++attempts>24)return [];
      const radius=Math.max(2,Math.round(extent*.0015));
      const line=(vertical:boolean,offset:number,start:number,end:number)=>{
        let missed=0,dense=0,gap=0;
        for(let k=start;k<end;k++){
          let count=0;
          for(let j=-radius;j<=radius;j++)if(dark(vertical?at(offset+j,k):at(k,offset+j)))count++;
          if(count>=2)dense++;
          if(count)gap=0;
          else if(++gap>radius*2||++missed>(end-start)*.04)return -1;
        }
        return dense/Math.ceil(end-start);
      };
      // Stop at the first qualifying cross-wall, even if it is too close.
      if(line(false,radius,1,width-1)<.95)continue;
      const side=(x:number,depth:number)=>{
        let best=.8,offset:number|undefined;
        for(let k=-radius*2;k<=radius*2;k++){
          const score=line(true,x+k,1,depth);
          if(score>best){best=score;offset=x+k;}
        }
        return offset;
      };
      for(let depth=Math.ceil(width*.15);depth<=Math.min(width*2.2,extent*.22);depth++){
        if(line(false,depth,2,width-2)<.9)continue;
        if(depth<width*1.15)break;
        const left=side(0,depth),right=side(width,depth);
        if(left===undefined||right===undefined)break;
        const outline=[at(left,0),at(right,0),at(right,depth),at(left,depth)].map(from);
        if(!outline.every(valid))break;
        // A long side must also abut existing floor. A freestanding patio
        // or a rectangle suspended between buildings cannot qualify.
        const adjacent=(x:number)=>{
          let seen=0;
          for(let k=0;k<20;k++){
            const p=at(x,depth*(k+.5)/20);
            if(p.x>=0&&p.x<w&&p.y>=0&&p.y<h&&slab[slot(p)])seen++;
          }
          return seen>=14;
        };
        if(!adjacent(-width*.15)&&!adjacent(width*1.15))break;
        // Reject even partial overlap with the bounds of any terrace in
        // these local axes. Do not recover another measured interior here.
        if(terraces.some(t=>{
          const pts=t.polygon!.map(local);
          return !pts.every(p=>p.x<left)&&!pts.every(p=>p.x>right)&&
            !pts.every(p=>p.y<0)&&!pts.every(p=>p.y>depth);
        })||items.some(item=>{
          const p=local(item);
          return p.x>left&&p.x<right&&p.y>0&&p.y<depth;
        }))break;
        let existing=0;
        const ink=[0,0,0,0];
        for(let x=0;x<40;x++)for(let y=0;y<40;y++){
          const q=at(width*(.1+.02*x),depth*(.1+.02*y));
          if(slab[slot(q)])existing++;
          if(dark(q))ink[Number(x>=20)+2*Number(y>=20)]++;
        }
        if(existing>320||ink.some(n=>n<19||n>145))break;
        hits.push({width,depth,centre:at(width/2,depth/2),bay:{outline,returns:[]}});
        break;
      }
    }
  }
  if(hits.length!==2)return [];
  return hits.filter(a=>hits.some(b=>a!==b&&length(a.centre,b.centre)>Math.max(a.depth,b.depth)+Math.max(a.width,b.width)&&
    Math.abs(a.width-b.width)<Math.min(a.width,b.width)*.05&&Math.abs(a.depth-b.depth)<Math.min(a.depth,b.depth)*.05)).map(h=>h.bay);
}
