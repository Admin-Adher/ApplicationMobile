import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Ink=(x:number,y:number)=>number;
const arc=Array.from({length:24},(_,i)=>{
  const t=.1+1.37*i/23;
  return {x:Math.cos(t),y:Math.sin(t)};
});

// The entry beside a washroom swings away from its basin. The open leaf
// must be a distinct stroke. Require both the tip and all four sectors of
// the arc, even where an annotation touches the drawing.
function swing(ink:Ink,lo:number,hi:number,known:boolean){
  let best:{lo:number;hi:number;score:number}|undefined;
  for(let hinge=-23;hinge<=-11;hinge++){
    if(known&&Math.abs(hinge-hi)>2)continue;
    const ray=(y:number)=>Math.max(ink(hinge,y),ink(hinge-.7,y),ink(hinge+.7,y));
    let leaf=0,isolated=0,centered=0;
    for(let i=4;i<=18;i++){
      if(ray(i)>80)leaf++;
      if(ink(hinge,i)>80)centered++;
      if(ink(hinge-2.2,i)<85&&ink(hinge+2.2,i)<85)isolated++;
    }
    if(leaf<14||isolated<5||!known&&centered<7)continue;
    for(let r=19;r<=25;r++){
      const end=hinge-r;
      if(known?Math.abs(end-lo)>2.5:end<lo+3||hinge>hi-3)continue;
      let sill=0,clear=0,back=0,narrow=0;
      for(let i=1;i<=16;i++){
        const x=hinge-r*i/17;
        if(ink(x,0)>101&&Math.max(ink(x,1),ink(x,2),ink(x,-1))>80)sill++;
        if(ink(x,-4)<84&&ink(x,4)<84)narrow++;
        for(const depth of [6,10,14])if(ink(x,-depth)<80)back++;
        if(ink(x-r*.04,r*.35)<85)clear++;
      }
      if(sill<14||clear<11||back<36||narrow<10)continue;
      for(let z=0;z<=3;z++){
        let tip=0;
        for(let i=0;i<5;i++)if(ray(z+r-i)>80)tip++;
        if(tip<4)continue;
        let hits=0,strong=0,thin=0;
        const bins=[0,0,0,0];
        for(const [i,p] of arc.entries()){
          const at=(dr:number)=>ink(hinge-(r+dr)*p.x,z+(r+dr)*p.y);
          const peak=Math.max(at(-.8),at(0),at(.8));
          if(peak<=75)continue;
          hits++;
          bins[Math.floor(i/6)]++;
          if(peak>124)strong++;
          if(at(-2.3)<88&&at(2.3)<88)thin++;
        }
        if(hits<22||strong<16||thin<10||Math.min(...bins)<4)continue;
        const score=hits+strong*.3+thin*.5+leaf+isolated*.6+centered+tip+sill+clear*.2+back*.2;
        if(!best||score>best.score)best={lo:end,hi:hinge,score};
      }
    }
  }
  return best;
}

export function wcEntry(sheet:SheetPixels,level:VolumeLevel,gate:(gap:WallTrace)=>boolean){
  const walls=level.structuralWalls??[],sinks=level.basins??[],pans=level.toilets??[],doors=level.doors??[];
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const keep={walls,gaps:[] as WallTrace[]};
  if(scale<.75||scale>1.2||w*h!==pixels.length||walls.length>512||doors.length>64||
     sinks.length>100||pans.length>100||!walls.length||!sinks.length||!pans.length)return keep;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const center=(r:Point[])=>px({x:(r[0].x+r[2].x)/2,y:(r[0].y+r[2].y)/2});
  const changes=new Map<WallTrace,WallTrace[]>();
  const gaps:WallTrace[]=[];
  let budget=60;
  for(const pan of pans){
    if(pan.length!==4)continue;
    const c=center(pan);
    const candidates=sinks.filter(s=>{
      if(s.length!==4)return false;
      const a=center(s),d=Math.hypot(c.x-a.x,c.y-a.y);
      if(d<26||d>39)return false;
      return [pan,s].every((r,i)=>{
        const p=px(r[0]),q=px(r[3]),dx=q.x-p.x,dy=q.y-p.y;
        return (i?1:-1)*((c.x-a.x)*dx+(c.y-a.y)*dy)>.976*d*Math.hypot(dx,dy);
      });
    });
    if(candidates.length!==1)continue;
    const sink=center(candidates[0]),d=Math.hypot(c.x-sink.x,c.y-sink.y);
    const accepted:{wall:WallTrace;rest:WallTrace[];gap?:WallTrace}[]=[];
    for(const source of [...doors,...walls]){
      const known=doors.includes(source);
      const a=px(source.a),b=px(source.b),len=Math.hypot(a.x-b.x,a.y-b.y);
      if(!(known?len>=18&&len<=27:len>=32))continue;
      const dot=((b.x-a.x)*(c.x-sink.x)+(b.y-a.y)*(c.y-sink.y))/(len*d);
      if(!(Math.abs(dot)>.997))continue;
      const u=(b.x-a.x)*Math.sign(dot)/len,v=(b.y-a.y)*Math.sign(dot)/len;
      const x=(p:Point)=>(p.x-sink.x)*u+(p.y-sink.y)*v;
      const y=(p:Point)=>(p.y-sink.y)*u-(p.x-sink.x)*v;
      const base=y(a),side=-Math.sign(base),lo=Math.min(x(a),x(b)),hi=Math.max(x(a),x(b));
      if(Math.abs(base)<3||Math.abs(base)>13||lo> -29||hi< -23||known&&hi> -10)continue;
      if(--budget<0)return keep;
      const ink:Ink=(t,z)=>{
        const i=Math.floor((sink.x+u*t-v*(base+side*z))*scale),j=Math.floor((sink.y+v*t+u*(base+side*z))*scale);
        if(i<0||i>=w||j<0||j>=h)return 0;
        const p=pixels[j*w+i];
        return 255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
      };
      const mark=swing(ink,lo,hi,known);
      if(!mark)continue;
      const start=known?lo:mark.lo,end=known?hi:mark.hi;
      const X=(p:Point)=>x(px(p)),Y=(p:Point)=>y(px(p))-base;
      const across=(l:WallTrace)=>Math.min(X(l.a),X(l.b))<end-2&&Math.max(X(l.a),X(l.b))>start+2&&
        Math.max(Y(l.a),Y(l.b))> -4&&Math.min(Y(l.a),Y(l.b))<4;
      const blocked=walls.filter(across);
      if(blocked.length!==1||!known&&blocked[0]!==source)continue;
      const wall=blocked[0],p=X(wall.a),q=X(wall.b);
      if(Math.min(p,q)>start-2||Math.max(p,q)<end+2)continue;
      const at=(t:number)=>{
        const k=(t-p)/(q-p);
        return {x:wall.a.x+k*(wall.b.x-wall.a.x),y:wall.a.y+k*(wall.b.y-wall.a.y)};
      };
      const cut={a:at(p<q?start:end),b:at(p<q?end:start)};
      // A duplicate centreline must stay inside the printed sill from
      // jamb to jamb. Never cut a separate parallel wall behind a door.
      if(known){
        const y0=Y(at(start)),y1=Y(at(end));
        if(Math.max(Math.abs(y0),Math.abs(y1))>2.2)continue;
        let marks=0;
        for(let i=1;i<=16;i++)if(ink(start+(end-start)*i/17,side*(y0+(y1-y0)*i/17))>96)marks++;
        if(marks<14)continue;
        if(![start,end].every(t=>walls.some(l=>l!==wall&&[l.a,l.b].some(p=>
          Math.abs(X(p)-t)<.5&&Math.abs(Y(p))<.5)&&Math.max(Math.abs(Y(l.a)),Math.abs(Y(l.b)))<1)))continue;
      }
      if(!gate(cut)||known&&!gate(source)||doors.filter(across).length!==(known?1:0)||
        [...level.passages??[],...level.sideAccess??[],
        ...level.halls??[],...level.slidingAccess??[],...level.suiteAccess??[],...level.openings??[]]
        .some(across))continue;
      accepted.push({wall,gap:known?undefined:cut,rest:[{a:wall.a,b:cut.a},{a:cut.b,b:wall.b}]});
    }
    if(accepted.length!==1)continue;
    const {wall,gap,rest}=accepted[0];
    if(changes.has(wall)||changes.size>=16)return keep;
    if(gap)gaps.push(gap);
    changes.set(wall,rest);
  }
  if(!changes.size||walls.length+changes.size>512||doors.length+gaps.length>64)return keep;
  return {walls:walls.flatMap(l=>changes.get(l)??[l]),gaps};
}
