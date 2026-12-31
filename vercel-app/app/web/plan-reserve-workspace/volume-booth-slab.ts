import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { diningBooths } from './volume-dining-booths';
import { insideRoom } from './volume-geometry';

// A flood fill can escape through a glass façade and follow the edge of a
// bench. Only bridge a short recess if a continuous heavy stroke runs past
// both ends AND the recess cuts through a drawn table and a matching chair.
export function repairBoothSlab(sheet:SheetPixels,footprints:Point[][]){
  const {pixels,width:w,height:h}=sheet;
  if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<32||Math.max(w,h)>2400||
    w*h>4_000_000||w*h!==pixels.length||!footprints.length||footprints.length>64)return footprints;
  const points=footprints.flat();
  if(points.length>2500||!points.every(p=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100))return footprints;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const ink=(x:number,y:number)=>{
    if(x<0||x>=w||y<0||y>=h)return false;
    const c=pixels[y*w+x];
    return (c&255)+(c>>>8&255)+(c>>>16&255)<=3*226;
  };
  function settings(){
    const xs=points.map(p=>p.x*w/100),ys=points.map(p=>p.y*h/100);
    const bounds={left:Math.floor(Math.min(...xs)),top:Math.floor(Math.min(...ys)),
      right:Math.ceil(Math.max(...xs)),bottom:Math.ceil(Math.max(...ys))};
    return diningBooths(bounds,ink,(x,y)=>({x,y}),()=>true);
  }
  let evidence:ReturnType<typeof settings>|undefined;
  const result=footprints.slice();
  let changes=0,checks=0;
  for(const [index,ring] of footprints.entries()){
    if(ring.length<8||ring.length>512)continue;
    const poly=ring.map(px),n=poly.length;
    const at=(i:number)=>poly[(i+n)%n];
    if(poly.reduce((sum,p,i)=>sum+p.x*at(i+1).y-p.y*at(i+1).x,0)<=0)continue;
    const remove=new Set<number>();
    for(let i=0;i<n;i++){
      const a=at(i),before=at(i-1),dx=a.x-before.x,dy=a.y-before.y;
      if(Math.min(Math.abs(dx),Math.abs(dy))>.01||Math.max(Math.abs(dx),Math.abs(dy))<24)continue;
      const u=Math.abs(dx)>1?Math.sign(dx):0,v=Math.abs(dy)>1?Math.sign(dy):0;
      const along=(p:Point)=>u*(p.x-a.x)+v*(p.y-a.y);
      const depth=(p:Point)=>u*(p.y-a.y)-v*(p.x-a.x);
      if(depth(at(i+1))<2)continue;
      let reach=0,span=0;
      for(let step=2;step<=Math.min(18,n-3);step++){
        const j=i+step,b=at(j),prev=at(j-1),next=at(j+1),len=along(b);
        reach=Math.max(reach,depth(prev));span=Math.max(span,along(prev));
        if(reach>130||along(prev)<-1||span>145||depth(prev)<-1)break;
        if(len<14||len>145||len<span-1||reach<28||Math.abs(depth(b))>1.1||
          along(next)-len<24||Math.abs(depth(next)-depth(b))>.01||depth(prev)-depth(b)<2)continue;
        if(++checks>32)return footprints;
        // The entire opening and both shoulders must be drawn. A grid
        // line or a single threshold stroke is insufficient.
        let solid=0;
        for(let d=-2;d<=8;d++){
          let clear=true;
          for(let s=-10;s<=len+10;s++){
            if(!ink(Math.round(a.x+s*u-d*v),Math.round(a.y+s*v+d*u))){clear=false;break;}
          }
          solid=clear?solid+1:0;
          if(solid>=3)break;
        }
        if(solid<3)continue;
        // No detached slab, inner courtyard or unrelated edge may enter
        // the repair. Keep a second recess separate from this one.
        const blocked=footprints.some((r,k)=>r.some((p,l)=>{
          if(index===k&&((l-i+n)%n<=step||l===(i+n-1)%n))return false;
          const c=px(p),d=px(r[(l+1)%r.length]);
          return Math.max(along(c),along(d))>=0&&Math.min(along(c),along(d))<=len&&
            Math.max(depth(c),depth(d))>=-1&&Math.min(depth(c),depth(d))<=reach;
        }));
        if(blocked)continue;
        evidence??=settings();
        if(!evidence.tables.length)return footprints;
        const notch=Array.from({length:step+1},(_,k)=>at(i+k));
        const cut=(quad:Point[])=>{
          const [a,b,,d]=quad;
          let hits=0;
          for(const s of [.2,.5,.8])for(const t of [.2,.5,.8]){
            if(insideRoom({x:a.x+s*(b.x-a.x)+t*(d.x-a.x),y:a.y+s*(b.y-a.y)+t*(d.y-a.y)},notch))hits++;
          }
          return hits>=2;
        };
        const {tables,chairs}=evidence;
        if(!tables.some((q,k)=>cut(q)&&(cut(chairs[2*k])||cut(chairs[2*k+1]))))continue;
        // Keep the existing endpoints, including a one-pixel difference
        // between the two raster runs. Do not shift the neighbouring walls.
        for(let k=i+1;k<j;k++)remove.add(k%n);
        changes++;
        if(changes>12)return footprints;
        i=j-1;
        break;
      }
    }
    if(remove.size)result[index]=ring.filter((_,k)=>!remove.has(k));
  }
  return changes?result:footprints;
}
