import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const length=(p:Point,q:Point)=>Math.hypot(p.x-q.x,p.y-q.y);

// A pair of construction axes can be traced as walls where they cross
// a dark post at a jamb. Require both thin extensions beyond the junction,
// interrupted structural ink and a printed end to the opposite return.
export function entryGrid(sheet:SheetPixels,level:VolumeLevel,gate:(gap:WallTrace)=>boolean):WallTrace[]{
  const walls=level.structuralWalls??[],doors=level.doors??[];
  const {width:w,height:h,pixels}=sheet;
  if(!doors.length||doors.length>64||walls.length>512||w*h!==pixels.length||Math.max(w,h)>2400)return walls;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const ink=(x:number,y:number)=>{
    if(x<0||y<0||x>=w||y>=h)return 0;
    const c=pixels[Math.floor(y)*w+Math.floor(x)];
    return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  const remove=new Set<WallTrace>(),caps:WallTrace[]=[];
  for(const door of doors)for(const reverse of [false,true]){
    const a=px(reverse?door.b:door.a),b=px(reverse?door.a:door.b),size=length(a,b);
    if(!(size>=15&&size<=48))continue;
    // Measure the whole configuration in door widths, with no assumption
    // about the orientation of either the building or the sheet grid.
    const u=(b.x-a.x)/size,v=(b.y-a.y)/size;
    const local=(point:Point)=>{
      const p=px(point),dx=(p.x-a.x)/size,dy=(p.y-a.y)/size;
      return {x:dx*u+dy*v,y:dy*u-dx*v,point};
    };
    const lines=walls.map(wall=>{
      const p=local(wall.a),q=local(wall.b);
      return p.x<q.x?{wall,p,q}:{wall,p:q,q:p};
    });
    const jambs=lines.filter(({p,q})=>Math.max(Math.abs(p.y),Math.abs(q.y))<.055);
    const near=jambs.filter(({p,q})=>Math.abs(q.x)<.06&&p.x<-.3&&p.x> -1);
    const far=jambs.filter(({p,q})=>Math.abs(p.x-1)<.06&&q.x>1.3&&q.x<2);
    if(near.length!==1||far.length!==1)continue;
    const left=near[0].p.x,right=far[0].q.x;
    const across=lines.filter(({p,q})=>Math.abs(p.x-left)<.16&&Math.abs(q.x-right)<.085&&
      Math.abs(p.y)<.22&&Math.abs(q.y)>.8&&Math.abs(q.y)<1.65);
    if(across.length!==1)continue;
    const main=across[0],side=Math.sign(main.q.y);
    const dx=main.q.x-main.p.x,dy=main.q.y-main.p.y;
    const transverse=lines.filter(({p,q})=>Math.abs(p.x-left)<.16&&q.x<-.08&&q.x>left+.12&&
      Math.abs(q.y)<.08&&p.y*side>.52&&p.y*side<1.38&&
      Math.abs((q.x-p.x)*dx+(q.y-p.y)*dy)<.08*length(p,q)*length(main.p,main.q));
    if(transverse.length!==1)continue;
    const cross=transverse[0];
    const returns=lines.filter(({p,q})=>Math.abs(p.x-q.x)<.08&&Math.min(p.y*side,q.y*side)<-.6&&
      Math.abs(Math.max(p.y*side,q.y*side)-Math.abs(main.q.y))<.085)
      .map(({p,q})=>p.y*side>0?p:q);
    const outer=returns.filter(p=>Math.abs(p.x-right)<.08);
    const inner=returns.filter(p=>p.x>.98&&right-p.x>.28&&right-p.x<.75);
    if(inner.length!==1||outer.length!==1)continue;
    const cap={a:inner[0].point,b:outer[0].point};
    if(lines.some(({p,q})=>p.x<right-.12&&q.x>inner[0].x+.12&&
      Math.max(Math.abs(p.y-main.q.y),Math.abs(q.y-main.q.y))<.15)||!gate(cap))continue;
    function sample(p:Point,q:Point){
      const start=px(p),end=px(q),len=length(start,end),x=(end.x-start.x)/len,y=(end.y-start.y)/len;
      return (t:number,d:number)=>ink(start.x+t*len*x-d*y,start.y+t*len*y+d*x);
    }
    // A real angled partition may also meet a grid. Its solid core,
    // or a missing fine continuation, must veto either removal.
    function axis(p:Point,q:Point,start:number,end:number,forward:boolean){
      const read=sample(p,q),len=length(px(p),px(q));
      let weak=0,visible=0;
      for(let i=0;i<20;i++){
        const t=start+(end-start)*(i+.5)/20;
        const mark=Math.max(read(t,-.6),read(t,0),read(t,.6));
        if(mark<181)weak++;
        if(mark>69&&mark<181)visible++;
      }
      if(weak<10||visible<8)return false;
      for(let d=-3;d<=3;d+=.5){
        let fine=0;
        for(let i=0;i<16;i++){
          const delta=(.32+.48*i/15)*size/len;
          const t=forward?1+delta:-delta;
          const mark=read(t,d);
          if(mark>69&&mark<185&&read(t,d-2)<65&&read(t,d+2)<65)fine++;
        }
        if(fine>=13)return true;
      }
      return false;
    }
    if(!axis(main.p.point,main.q.point,.36,.68,true)||!axis(cross.q.point,cross.p.point,.15,.46,false))continue;
    const end=sample(cap.a,cap.b);
    let heavy=0,clear=0;
    for(let i=0;i<16;i++){
      const t=(i+1)/17;
      if(Math.max(end(t,0),end(t,-side),end(t,-2*side))>191&&end(t,-2*side)>124)heavy++;
      if(end(t,2*side)<65)clear++;
    }
    if(heavy<14||clear<13||remove.has(main.wall)||remove.has(cross.wall))continue;
    remove.add(main.wall);remove.add(cross.wall);caps.push(cap);
  }
  return caps.length?[...walls.filter(w=>!remove.has(w)),...caps]:walls;
}
