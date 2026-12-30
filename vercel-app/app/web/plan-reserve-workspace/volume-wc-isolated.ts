import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const length=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);

// Use the rear edge of a single pan as the origin. Local x follows that
// edge and positive y points into the room, including on rotated wings.
export function isolatedWC(sheet:SheetPixels,level:VolumeLevel,gate:(line:WallTrace)=>boolean){
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const pans=level.toilets??[],walls=level.structuralWalls??[],doors=level.doors??[];
  if(!(scale>=.75&&scale<=1.2&&w>0&&h>0&&w*h===pixels.length)||
     !pans.length||pans.length>100||!walls.length||walls.length>512)return;
  const fixed=[doors,level.passages,level.halls,level.sideAccess,level.suiteAccess,
    level.slidingAccess,level.openings,level.sliders,level.thresholds,level.jambs,
    level.posts,level.rails].flatMap(a=>a??[]);
  if(fixed.length>512)return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const add:WallTrace[]=[],changes=new Map<WallTrace,WallTrace>(),repairs:WallTrace[]=[];
  for(const pan of pans){
    if(pan.length!==4)continue;
    const [a,b,,d]=pan.map(px),size=length(a,d);
    if(!(size>=10&&size<=16&&length(a,b)>=6&&length(a,b)<=10))continue;
    const ox=(a.x+b.x)/2,oy=(a.y+b.y)/2,u=(d.x-a.x)/size,v=(d.y-a.y)/size;
    const x=(p:Point)=>(px(p).x-ox)*v-(px(p).y-oy)*u;
    const y=(p:Point)=>(px(p).x-ox)*u+(px(p).y-oy)*v;
    const at=(s:number,t:number)=>({x:(ox+s*v+t*u)*100*scale/w,y:(oy-s*u+t*v)*100*scale/h});
    // Never use this as a fallback for a rejected two-sided shaft.
    if(pans.some(q=>q!==pan&&q.length===4&&Math.abs(x(q[0])+x(q[2]))<16&&
       y(q[0])<0&&y(q[0])> -28&&y(q[3])<y(q[0])-7))continue;
    const dark=(s:number,t:number,limit=145)=>{
      const i=Math.floor((ox+s*v+t*u)*scale),j=Math.floor((oy-s*u+t*v)*scale);
      if(i<0||i>=w||j<0||j>=h)return false;
      const p=pixels[j*w+i];
      return (p&255)+(p>>>8&255)+(p>>>16&255)<3*limit;
    };
    const frame=(line:WallTrace)=>{
      const p=y(line.a)<y(line.b)?line.a:line.b,q=p===line.a?line.b:line.a;
      return {line,p,q,start:y(p),end:y(q),lo:Math.min(x(p),x(q)),hi:Math.max(x(p),x(q))};
    };
    const all=[...walls,...add].map(frame);
    const along=all.filter(r=>r.end-r.start<2.5&&r.lo< -9&&r.hi>9);
    // Measure depth at the fixture, not at a distant end of a skewed
    // exterior wall running the length of the building.
    const depthAt=(r:typeof along[number],s:number)=>y(r.p)+(s-x(r.p))*(y(r.q)-y(r.p))/(x(r.q)-x(r.p));
    const back=along.filter(r=>depthAt(r,0)>=-14&&depthAt(r,0)<=-4);
    if(back.length!==1)continue;
    const transverse=all.filter(r=>r.end>7&&r.start<6&&r.hi-r.lo<Math.max(1,(r.end-r.start)*.14));
    const position=(r:typeof back[number],t:number)=>x(r.p)+(x(r.q)-x(r.p))*(t-r.start)/(r.end-r.start);
    const fixedSpans=fixed.map(frame);
    const clear=(line:WallTrace)=>{
      const r=frame(line);
      if(fixedSpans.some(l=>l.lo<r.hi+1.75&&l.hi>r.lo-1.75&&l.start<r.end+1.75&&l.end>r.start-1.75))return false;
      const n=Math.ceil(length(px(line.a),px(line.b))/5);
      const part=(k:number)=>({x:line.a.x+(line.b.x-line.a.x)*k/n,y:line.a.y+(line.b.y-line.a.y)*k/n});
      for(let k=0;k<n;k++)if(!gate({a:part(k),b:part(k+1)}))return false;
      return n>0;
    };
    const extend=(r:typeof back[number],p:Point)=>r.line.a===r.p?{a:p,b:r.q}:{a:r.q,b:p};
    const near=along.filter(r=>r.start> -3&&r.end<2);
    if(near.length){
      // The rear is already present. An accessible side entrance can
      // leave a short return detached. Require both printed wall faces
      // across the break, with the opposite end at a known access.
      if(near.length!==1)continue;
      const end=near[0];
      const sides=transverse.filter(r=>r.start>2&&r.start<6&&r.end>23&&r.end<42&&
        Math.abs(x(r.p))>10&&Math.abs(x(r.p))<18&&
        (level.sideAccess??[]).some(l=>[l.a,l.b].some(p=>length(px(p),px(r.q))<1)));
      if(sides.length!==1)continue;
      const side=sides[0],s=x(side.p);
      if(s<end.lo+2||s>end.hi-2||Math.abs(x(side.q)-s)>1||changes.has(side.line))continue;
      const t=depthAt(end,s);
      const link={a:at(s,t),b:side.p};
      if(side.start-t<2||side.start-t>6||!clear(link)||
        all.some(l=>l!==end&&l!==side&&l.hi>s-1&&l.lo<s+1&&l.end>t&&l.start<side.start))continue;
      if(![-1,1].every(sign=>[2,2.5,3].some(offset=>{
        for(let k=0;k<16;k++)if(!dark(s+sign*offset,t+1+k))return false;
        return true;
      })))continue;
      changes.set(side.line,extend(side,link.a));
      repairs.push(link);
      continue;
    }
    // A real lining spans two transverse returns. One must terminate at
    // a known door. A tank, a dash or a nearby annotation alone cannot
    // provide a full-length stroke between them.
    const depth=-1.25;
    const ends=transverse.filter(r=>r.start<=0&&Math.abs(position(r,depth))>=8&&Math.abs(position(r,depth))<=20);
    if(ends.length!==2||!ends.some(r=>doors.some(l=>[l.a,l.b].some(p=>length(px(p),px(r.q))<1))))continue;
    const [left,right]=ends.sort((p,q)=>position(p,depth)-position(q,depth));
    const lo=position(left,depth),hi=position(right,depth);
    if(lo>=0||hi<=0||hi-lo<22||hi-lo>40||back[0].lo>lo||back[0].hi<hi)continue;
    const face={a:at(lo,depth),b:at(hi,depth)};
    if(!clear(face)||all.some(r=>r!==left&&r!==right&&r.hi>lo+1&&r.lo<hi-1&&
      r.start<depth+1&&r.end>depth-1))continue;
    const n=Math.ceil(hi-lo);
    let ink=0,heavy=0,spine=0,miss=0;
    for(let k=0;k<n;k++){
      const s=lo+(hi-lo)*(k+.5)/n;
      if(dark(s,0))ink++;
      if([-1.5,-.75,0,.75,1.5].some(offset=>dark(s,depthAt(back[0],s)+offset)))spine++;
      if([-.6,0,.6].some(t=>dark(s,t,110))){heavy++;miss=0;}
      else if(++miss>1)break;
    }
    if(ink<n*.82||heavy<n*.92||spine<n*.78||[-1,1].some(sign=>[-1,0,1].every(s=>dark(s,5+sign,180))))continue;
    const edits=new Map<WallTrace,WallTrace>();
    for(const r of ends){
      if(r.start<=depth)continue;
      if(changes.has(r.line))break;
      const supported=(target:number)=>{
        const corner=position(r,target);
        if(!clear({a:r.p,b:at(corner,target)})||all.some(l=>l!==r&&l!==back[0]&&
           l.lo<corner+1&&l.hi>corner-1&&l.start<r.start&&l.end>target))return false;
        return [0,-.75,.75,-1.5,1.5,-2,2].some(offset=>{
          for(let k=0;k<=12;k++){
            const t=r.start+(target-r.start)*k/12;
            if(!dark(position(r,t)+offset,t))return false;
          }
          return true;
        });
      };
      // The outer edge can continue behind the lining. Only join all
      // the way to the spine if the ink reaches it without interruption.
      const wall=back[0],start=depthAt(wall,position(r,depth));
      const target=start>=-7&&supported(start)?start:depth;
      if(target===depth&&!supported(depth))break;
      edits.set(r.line,extend(r,at(position(r,target),target)));
    }
    if(ends.some(r=>r.start>depth&&!edits.has(r.line)))continue;
    for(const [old,line] of edits)changes.set(old,line);
    add.push(face);
    repairs.push(face);
  }
  if(repairs.length&&repairs.length<=32&&walls.length+add.length<=512)
    return {updated:{...level,structuralWalls:[...walls.map(l=>changes.get(l)??l),...add]},repairs};
}
