import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Ink=(x:number,y:number)=>number;

// The opening and the pocket share rails. A thin pair of lines is not
// sufficient. Require two dense stops, an interrupted centre track, free
// space to walk through and a denser continuation beyond a stop.
function pocket(ink:Ink){
  let best:{x:number;start:number;end:number;score:number}|undefined;
  for(let x=-13;x<=-6;x+=.5){
    const row=(t:number)=>{
      let sum=0;
      for(let i=-3;i<=3;i++)sum+=ink(x+i,t);
      return sum/7;
    };
    const stops=[];
    for(let i=2;i<=54;i++)if(row(i)>181)stops.push(i);
    for(const start of stops)for(const end of stops){
      const size=end-start;
      if(size<18||size>24)continue;
      let rails=0,space=0,depth=0,light=0,centre=0;
      for(let i=1;i<=16;i++){
        const t=start+size*i/17;
        const dark=(s:number)=>Math.max(ink(x+s,t),ink(x+s-.7,t),ink(x+s+.7,t));
        if(dark(-3)>94&&dark(3)>94)rails++;
        if(dark(0)>125)centre++;
        if(Math.min(ink(x-2,t),ink(x-1.5,t),ink(x+1.5,t),ink(x+2,t))<91)light++;
        if([-8,-6,6,8].every(d=>ink(x+d,t)<84))space++;
        depth+=row(t);
      }
      depth/=16;
      if(rails<13||centre<13||light<11||space<11||depth>166)continue;
      const beyond=(s:number,dir:number)=>{
        let dense=0;
        for(let i=4;i<=16;i++)if(row(s+dir*i)>depth+19)dense++;
        return dense;
      };
      const a=beyond(start,-1),b=beyond(end,1);
      if(Math.max(a,b)<10)continue;
      const score=rails+centre+light+space+(row(start)+row(end)-2*depth)/15;
      if(!best||score>best.score)best={x,start,end,score};
    }
  }
  return best;
}

export function dressingPassages(sheet:SheetPixels,level:VolumeLevel,entries:WallTrace[],gate:(gap:WallTrace)=>boolean){
  const walls=level.structuralWalls??[],sinks=level.basins??[],pans=level.toilets??[];
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const keep={walls,gaps:[] as WallTrace[]};
  if(scale<.75||scale>1.2||w*h!==pixels.length||walls.length>512||pans.length>100||sinks.length>100||
     entries.length>16||!walls.length||!pans.length||!sinks.length)return keep;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const center=(r:Point[])=>px({x:(r[0].x+r[2].x)/2,y:(r[0].y+r[2].y)/2});
  const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
  const changes=new Map<WallTrace,WallTrace[]>();
  const gaps:WallTrace[]=[];
  for(const entry of entries){
    const ends=[px(entry.a),px(entry.b)];
    const near=sinks.filter(s=>s.length===4).map(center).filter(p=>Math.min(...ends.map(e=>dist(p,e)))<21);
    if(near.length!==1)continue;
    const c=near[0],targets=pans.filter(q=>q.length===4).map(center).filter(p=>dist(p,c)>26&&dist(p,c)<39);
    if(targets.length!==1)continue;
    const q=targets[0],d=dist(q,c),u=(q.x-c.x)/d,v=(q.y-c.y)/d;
    const o=ends.sort((a,b)=>dist(c,a)-dist(c,b))[0];
    const sign=Math.sign((o.y-c.y)*u-(o.x-c.x)*v);
    const X=(p:Point)=>(px(p).x-o.x)*u+(px(p).y-o.y)*v;
    const Y=(p:Point)=>((px(p).y-o.y)*u-(px(p).x-o.x)*v)*sign;
    const world=(x:number,y:number)=>({x:(o.x+u*x-v*y*sign)*scale*100/w,y:(o.y+v*x+u*y*sign)*scale*100/h});
    const mark=pocket((x,y)=>{
      const p=world(x,y),i=Math.floor(p.x*w/100),j=Math.floor(p.y*h/100);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const z=pixels[j*w+i];
      return 255-((z&255)+(z>>>8&255)+(z>>>16&255))/3;
    });
    if(!mark)continue;
    const {x,start,end}=mark;
    const gap={a:world(x,start),b:world(x,end)};
    if(!gate(gap))continue;
    const blocks=(l:WallTrace)=>Math.min(X(l.a),X(l.b))<x+5&&Math.max(X(l.a),X(l.b))>x-5&&
      Math.min(Y(l.a),Y(l.b))<end-1&&Math.max(Y(l.a),Y(l.b))>start+1;
    const faces=walls.filter(blocks);
    const fixed=[level.doors,level.passages,level.halls,level.sideAccess,level.suiteAccess,level.slidingAccess,
      level.sliders,level.rails,level.posts,level.thresholds,level.openings].flatMap(a=>a??[]);
    if(!faces.length||faces.length>4||fixed.some(blocks))continue;
    const trim=new Map<WallTrace,WallTrace[]>();
    for(const line of faces){
      const [a,b]=Y(line.a)<Y(line.b)?[line.a,line.b]:[line.b,line.a];
      const len=Y(b)-Y(a);
      if(len<5||Math.abs(X(a)-X(b))>.13*len||changes.has(line))break;
      const at=(t:number)=>world(X(a)+(X(b)-X(a))*(t-Y(a))/len,t);
      if([start,end].some(t=>Math.abs(X(at(t))-x)>4.8))break;
      const rest:WallTrace[]=[];
      if(Y(a)<start-.5)rest.push({a,b:at(start)});
      if(Y(b)>end+.5)rest.push({a:at(end),b});
      if(!rest.length&&len>8)break;
      trim.set(line,rest);
    }
    if(trim.size!==faces.length)continue;
    gaps.push(gap);
    for(const [line,rest] of trim)changes.set(line,rest);
  }
  if(!changes.size)return keep;
  const result=walls.flatMap(l=>changes.get(l)??[l]);
  return result.length>512?keep:{walls:result,gaps};
}
