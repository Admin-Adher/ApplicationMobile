import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const length=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

// Separate direction votes can run through the same thick stroke in a
// rotated wing. Keep its local axis only if the two traces share the ink
// between them. Never straighten an independent angled wall.
export function skewReturns(sheet:SheetPixels,level:VolumeLevel):WallTrace[]{
  const {pixels,width:w,height:h}=sheet;
  const walls=level.structuralWalls??[],doors=level.doors??[],rings=level.footprints??[],sinks=level.basins??[];
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<48||
     Math.max(w,h)>2400||w*h>4_000_000||w*h!==pixels.length||
     !walls.length||walls.length>512||doors.length>200||!rings.length||rings.length>16||sinks.length>96||
     sinks.some(r=>r.length!==4||!r.every(valid))||
     [...walls,...doors].some(l=>!valid(l.a)||!valid(l.b)))return walls;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const tone=(x:number,y:number)=>{
    if(x<0||y<0||x>=w||y>=h)return 255;
    const c=pixels[Math.floor(y)*w+Math.floor(x)];
    return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  const frame=(wall:WallTrace)=>{
    const a=px(wall.a),b=px(wall.b),len=length(a,b);
    const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
    const t=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const d=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    const at=(s:number,z:number)=>tone(a.x+s*u-z*v,a.y+s*v+z*u);
    return {wall,a,b,len,u,v,t,d,at};
  };
  type Line=ReturnType<typeof frame>;
  const lines=walls.map(frame),access=doors.map(frame),remove=new Set<WallTrace>();
  const doubled=new Map<Line,Line>();
  const basins=sinks.map(q=>q.map(px));
  const parallel=(l:Line,m:Line)=>Math.abs(l.u*m.u+l.v*m.v)>.98;
  const near=(l:Line,p:Point)=>l.t(p)>=-3&&l.t(p)<=l.len+3&&Math.abs(l.d(p))<=3;
  // A second vote sometimes continues along the thin closed leaf of a
  // detected door. Require the exact jamb, the opposite end and clear
  // paper on both sides. A nearby access alone is insufficient.
  function leaf(l:Line,end:Point,tip:Point){
    return access.some(door=>{
      if(!parallel(l,door)||door.len<12||door.len>40||
         Math.min(length(end,door.a)+length(tip,door.b),length(end,door.b)+length(tip,door.a))>3)return false;
      let clear=0;
      for(let j=2;j<=18;j++){
        const t=door.len*j/20;
        if(door.at(t,-2.5)>185&&door.at(t,2.5)>185&&
           Math.min(door.at(t,-.6),door.at(t,0),door.at(t,.6))<145)clear++;
      }
      return clear>=13;
    });
  }
  // A fine annotation crossing a doubled wall can appear to be a return.
  // It has a free end and continues in fine ink on the opposite side.
  function grid(l:Line,bar:Line){
    if(l.len<18||l.len>60||Math.abs(l.u*bar.u+l.v*bar.v)>.18)return false;
    const [tip,free]=Math.abs(bar.d(l.a))<Math.abs(bar.d(l.b))?[l.a,l.b]:[l.b,l.a];
    if(bar.d(tip)*bar.d(free)>=0||Math.abs(bar.d(tip))>7||
       bar.t(tip)<5||bar.t(tip)>bar.len-5||lines.some(r=>r!==l&&near(r,free)))return false;
    const sign=tip===l.b?1:-1;
    const fine=(s:number,z:number)=>{
      const t=sign>0?s:l.len-s,c=l.at(t,z);
      return c>85&&c<170&&l.at(t,z-2)>195&&l.at(t,z+2)>195;
    };
    let thin=0;
    for(let i=0;i<16;i++)if(fine(l.len*(.05+.68*i/15),0))thin++;
    if(thin<12)return false;
    for(let z=-2;z<=2;z+=.5){
      let beyond=0;
      for(let i=2;i<=16;i++)if(fine(l.len+i,z))beyond++;
      if(beyond>=5)return true;
    }
    return false;
  }
  // A short second trace along the back of a pair of basins can be a
  // counter edge. Require both transverse walls to end on the same long,
  // independently printed backing, beyond both ends of this trace.
  function counter(l:Line,local:Line[]){
    if(l.len<35||l.len>65||basins.length<2)return false;
    const pair=basins.filter(([a,b])=>Math.max(Math.abs(l.d(a)),Math.abs(l.d(b)))<1.5&&
      Math.min(l.t(a),l.t(b))>2&&Math.max(l.t(a),l.t(b))<l.len-2);
    if(pair.length!==2)return false;
    const spacing=Math.abs(l.t(pair[0][0])-l.t(pair[1][0]));
    const sign=Math.sign(l.d(pair[0][3]));
    if(spacing<16||spacing>29||!pair.every(([a,b,c,d])=>length(a,b)>8&&length(a,b)<16&&
      [c,d].every(p=>l.d(p)*sign>5&&l.d(p)*sign<12)))return false;
    return local.some(back=>{
      if(back.len<2*l.len||Math.abs(l.u*back.v-l.v*back.u)>.02||
         ![l.a,l.b].every(p=>back.t(p)>6&&back.t(p)<back.len-6&&
           back.d(p)*(back.u*l.u+back.v*l.v)*sign>3&&Math.abs(back.d(p))<7))return false;
      if(![0,l.len].every(t=>local.some(r=>r.len>=14&&Math.abs(r.u*l.u+r.v*l.v)<.15&&
         [r.a,r.b].some(p=>Math.abs(l.t(p)-t)<4&&Math.abs(back.d(p))<1.2))))return false;
      for(let j=0;j<32;j++){
        const t=back.t(l.a)+(back.t(l.b)-back.t(l.a))*j/31;
        if(Math.min(back.at(t,-1),back.at(t,0),back.at(t,1))>150)return false;
      }
      return true;
    });
  }
  let probes=0;
  for(const ring of rings){
    if(ring.length!==4||!ring.every(valid))continue;
    const box=frame({a:ring[0],b:ring[1]}),c=px(ring[2]),d=px(ring[3]);
    const depth=box.d(d);
    if(!(box.len>50&&Math.abs(depth)>50)||Math.abs(box.t(d))>1||
       Math.abs(box.d(c)-depth)>1||Math.abs(box.t(c)-box.len)>1)continue;
    const inside=(p:Point)=>box.t(p)>=-2&&box.t(p)<=box.len+2&&
      box.d(p)>=Math.min(depth,0)-2&&box.d(p)<=Math.max(depth,0)+2;
    const skew=(l:Line)=>Math.min(Math.abs(l.u*box.u+l.v*box.v),Math.abs(l.u*box.v-l.v*box.u));
    const local=lines.filter(l=>inside(l.a)&&inside(l.b));
    const axes=local.filter(l=>l.len>=3&&skew(l)<.018);
    if(!axes.some(l=>l.len>=40&&axes.some(k=>k.len>=40&&!parallel(l,k))))continue;
    for(const l of axes)if(counter(l,local))remove.add(l.wall);
    // Keep an observed jamb that ends exactly at a door. The alternative
    // vote can run slightly behind it, leaving the door floating.
    const candidates=local.filter(l=>l.len>=5&&l.len<90&&skew(l)>.05&&skew(l)<.18&&
      !access.some(r=>[l.a,l.b].some(p=>Math.min(length(p,r.a),length(p,r.b))<.2)));
    const bars=new Set<Line>();
    for(const l of candidates)for(const bar of axes){
      if(remove.has(bar.wall)||!parallel(l,bar)||Math.max(Math.abs(bar.d(l.a)),Math.abs(bar.d(l.b)))>6.5)continue;
      const [a,b]=bar.t(l.a)<bar.t(l.b)?[l.a,l.b]:[l.b,l.a];
      const start=bar.t(a),end=bar.t(b),lo=Math.max(0,start),hi=Math.min(bar.len,end);
      if(hi-lo<Math.min(l.len,bar.len)*.8)continue;
      if(++probes>1024)return walls;
      const covered=(tail:number,tip:Point,p:Point)=>{
        if(tail<=1.5)return true;
        if(tail<=11&&hi-lo>=l.len*.8&&axes.some(r=>r!==bar&&near(r,p)&&
           (!parallel(r,bar)||(Math.abs(r.d(p))<1&&near(r,tip)))))return true;
        // A short jamb ends flush at the wall. A second vote may continue
        // across its thickness to the corner of the adjacent hand basin.
        const other=p===bar.a?bar.b:bar.a;
        if(tail<=7&&bar.len<8&&access.some(r=>Math.min(length(r.a,other),length(r.b,other))<.2)&&
           axes.some(r=>!parallel(r,bar)&&Math.abs(r.d(p))<.7&&r.t(p)>5&&r.t(p)<r.len-5)&&
           basins.some(([a,b])=>Math.min(length(a,tip),length(b,tip))<1.5))return true;
        return leaf(l,p,tip);
      };
      if(!covered(-start,a,bar.a)||!covered(end-bar.len,b,bar.b))continue;
      let solid=0,faint=0,detached=0;
      for(let i=0;i<24;i++){
        const t=lo+(hi-lo)*(i+.5)/24;
        const delta=bar.d(a)+(bar.d(b)-bar.d(a))*(t-start)/(end-start);
        let hits=0;
        for(let k=0;k<=5;k++)if(bar.at(t,delta*k/5)<160)hits++;
        if(hits>=5)solid++;
        else if(bar.at(t,0)<150&&bar.at(t,delta)>175)faint++;
        if(hits<4&&bar.at(t,delta)<150)detached++;
      }
      // A projection may wander off the stroke and into white paper.
      // Reject any split with a distinct dark edge on the far side.
      if(solid<22&&!(bar.len>2*l.len&&hi-lo>l.len*.97&&solid>=15&&
         solid+faint>=22&&detached===0))continue;
      remove.add(l.wall);
      doubled.set(l,bar);
      bars.add(bar);
      break;
    }
    for(const l of candidates)if(!remove.has(l.wall)){
      for(const bar of bars)if(grid(l,bar)){remove.add(l.wall);break;}
    }
  }
  if(!remove.size)return walls;
  const kept=walls.filter(l=>!remove.has(l));
  // Two corners may have snapped to different points on the discarded
  // stroke. Restore the intersection only inside continuous wall ink,
  // with no intervening opening, third support or independent end.
  const protectedLines=[doors,level.passages,level.halls,level.slidingAccess,level.suiteAccess,
    level.sideAccess,level.sliders,level.thresholds,level.openings,level.rails,level.posts,level.panelTracks];
  if(!doubled.size||protectedLines.some(a=>a&&a.length>200))return kept;
  const guards=protectedLines.flatMap(a=>a??[]);
  if(guards.length>640||guards.some(g=>!valid(g?.a)||!valid(g.b)))return kept;
  const guard=guards.map(frame);
  const edits=new Map<WallTrace,WallTrace>();
  const move=(l:Line,p:Point,tip:Point)=>p===l.a?{a:tip,b:l.wall.b}:{a:l.wall.a,b:tip};
  for(const [old,bar] of doubled){
    if(bar.len<20||remove.has(bar.wall)||edits.has(bar.wall))continue;
    for(const p of [bar.a,bar.b]){
      if(Math.abs(old.d(p))>.4||old.t(p)<3||old.t(p)>old.len-3||guard.some(g=>near(g,p)))continue;
      const links=lines.filter(r=>r!==bar&&!remove.has(r.wall)&&near(r,p));
      if(links.length!==1)continue;
      const r=links[0],q=length(r.a,p)<length(r.b,p)?r.a:r.b;
      if(edits.has(r.wall)||r.len<16||Math.abs(r.u*bar.u+r.v*bar.v)>.02||
         Math.abs(old.d(q))>.4||Math.abs(bar.d(q))>.55||guard.some(g=>near(g,q)))continue;
      const t=-r.d(bar.a)/(bar.v*r.u-bar.u*r.v);
      const extension=p===bar.a?-t:t-bar.len;
      if(!(extension>1&&extension<3))continue;
      const tip={x:bar.a.x+t*bar.u,y:bar.a.y+t*bar.v};
      if(length(q,tip)>.55||!Array.from({length:10},(_,i)=>.12+.76*(i+.5)/10)
        .every(k=>tone(p.x+k*(tip.x-p.x),p.y+k*(tip.y-p.y))<135))continue;
      const joint={x:tip.x*100/w,y:tip.y*100/h};
      edits.set(bar.wall,move(bar,p,joint));
      edits.set(r.wall,move(r,q,joint));
      break;
    }
  }
  return edits.size?kept.map(l=>edits.get(l)??l):kept;
}
