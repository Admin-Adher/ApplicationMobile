import {continuousFinish} from './volume-continuous-finish';
import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeReport, auditVolume } from './volume-audit';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

// A finish plan can trace both sides of a sliding track as structural
// walls. Work in raster pixels, using the terrace returns for the jambs.
export function tileOpenings(sheet:SheetPixels,level:VolumeLevel,report:VolumeReport,
    options:NonNullable<Parameters<typeof auditVolume>[2]>,inspect:typeof auditVolume){
  const prior={level,report};
  const {pixels,width:w,height:h}=sheet;
  const {structuralWalls:walls,terracePools,poolShelves,kitchens}=level;
  const site=report.sites?.find(s=>s.status==='review'&&s.kind==='wall');
  if(level.cover||level.purpose||level.envelope||options.conservative||options.watch?.length||
    !site||report.remaining!==1||report.sites?.length!==report.repaired+1||
    !walls?.length||walls.length>500||terracePools?.length!==1||poolShelves?.length!==1||
    kitchens?.length!==1||!level.footprints?.length||level.rooms.some(r=>r.confirmed)||
    !Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<200||Math.max(w,h)>2400||
    w*h!==pixels.length)return prior;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const point=(x:number,y:number)=>({x:x*100/w,y:y*100/h});
  const line=(x:number,y:number,r:number,b:number)=>({a:point(x,y),b:point(r,b)});
  const bounds=(l:WallTrace)=>{
    const a=px(l.a),b=px(l.b);
    return {l:Math.min(a.x,b.x),r:Math.max(a.x,b.x),t:Math.min(a.y,b.y),b:Math.max(a.y,b.y),line:l};
  };
  const rect=(q:Point[])=>q.length===4&&q[0].x===q[3].x&&q[1].x===q[2].x&&
    q[0].y===q[1].y&&q[3].y===q[2].y?bounds({a:q[0],b:q[2]}):undefined;
  const pool=rect(terracePools[0]),shelf=rect(poolShelves[0]),island=rect(kitchens[0].top);
  if(!pool||!shelf||!island||shelf.t!==pool.t||shelf.b!==pool.b||shelf.r!==pool.r||
    !(shelf.l>pool.l&&shelf.l<pool.r&&island.l>pool.l&&island.r<pool.r&&island.b<pool.t))return prior;
  const traces=walls.map(bounds);
  const one=(fn:(q:typeof traces[number])=>boolean)=>{
    const matches=traces.filter(fn);
    return matches.length===1?matches[0]:undefined;
  };
  const span=pool.r-pool.l;
  const flank=(q:typeof pool)=>q.r-q.l<.5&&q.t<pool.t&&q.b>pool.b;
  const left=one(q=>flank(q)&&q.l<pool.l&&q.l>pool.l-span*.1);
  const right=one(q=>flank(q)&&q.l>pool.r&&q.l<pool.r+span*.1);
  if(!left||!right||right.t>left.t)return prior;
  const x=left.l,r=right.l,y=left.t,pitch=(r-x)/5;
  const mark=px(site);
  if(!(pitch>32&&pitch<160&&x>10&&r<w-10&&island.b<y&&pool.b<h-5&&
    mark.x>x+3&&mark.x<x+pitch*.3&&mark.y<y&&mark.y>y-pitch*2))return prior;
  const broad=(q:typeof pool)=>q.b-q.t<.5&&Math.abs(q.l-x)<pitch*.2&&q.r>r-pitch*.35;
  const outer=one(q=>broad(q)&&Math.abs(q.t-y)<1);
  const inner=one(q=>broad(q)&&q.t>y+4&&q.t<y+pitch*.25);
  if(!outer||!inner)return prior;
  const gauge=inner.t-y;
  const post=one(q=>Math.abs(q.l-x)<1&&q.r-q.l<.5&&q.b<island.t&&q.t<q.b-gauge);
  if(!post||post.b<3*gauge)return prior;
  const back=one(q=>broad(q)&&Math.abs(q.t-post.b)<1);
  const sill=one(q=>broad(q)&&Math.abs(q.t-post.b+gauge)<2);
  if(!back||!sill||back.r<r||sill.r<r)return prior;
  const tone=(u:number,v:number)=>{
    if(u<0||u>=w||v<0||v>=h)return 255;
    const c=pixels[Math.floor(v)*w+Math.floor(u)];
    return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  const row=(v:number,l=x,end=r)=>{
    let hits=0;
    for(let i=0;i<50;i++)if(tone(l+(end-l)*(i+.5)/50,v)<115)hits++;
    return hits>=47;
  };
  // Both outlines, all four staggered joints and a centred motion arrow
  // over each of the three moving leaves are required on both facades.
  function track(v:number,sign:number){
    if(!row(v)||!row(v+sign*gauge))return false;
    for(let j=1;j<=4;j++){
      const joint=x+pitch*j;
      let step=0;
      for(let d=1;d<gauge;d++){
        const k=v+sign*d;
        if(Math.max(tone(joint-pitch*.2,k),tone(joint+pitch*.2,k))>185&&
          [-2,-1,0,1,2].some(t=>tone(joint+t,k)<100))step++;
      }
      if(step<2)return false;
      if(j===4)break;
      const mid=joint+pitch/2;
      let arrow=false;
      for(let d=2;d<=gauge*.55;d++){
        let contrast=0;
        for(let i=-3;i<=3;i++){
          const a=mid+i,b=v+sign*(gauge+d);
          contrast+=Math.min(tone(a-pitch*.32,b),tone(a+pitch*.32,b))-tone(a,b);
        }
        if(contrast>7*55)arrow=true;
      }
      if(!arrow)return false;
    }
    return true;
  }
  const north=[-1,0,1].map(t=>back.t+t).find(k=>track(k,1));
  if(north===undefined||!track(inner.t,-1)||!row(sill.t))return prior;

  // The missing wall beside the lower jamb has two parallel faces and
  // turns back twice. Trace the uninterrupted rear face past the joinery.
  const turn=Array.from({length:Math.ceil(gauge*1.6)},(_,i)=>y-i-3)
    .find(v=>row(v,x,mark.x)&&v>mark.y);
  if(!turn)return prior;
  const candidates=[];
  for(let u=Math.floor(mark.x)-2;u>Math.max(x,mark.x-gauge*.7);u--){
    let start=Math.floor(mark.y),stop=start;
    if(tone(u,start)>=135)continue;
    while(start>island.b&&tone(u,start-1)<135)start--;
    while(stop<turn&&tone(u,stop+1)<135)stop++;
    if(stop-start>pitch&&stop<turn-1&&turn-stop<gauge*.8&&row(stop,x,u))candidates.push({u,start,stop});
  }
  if(candidates.length!==1)return prior;
  const {u,start,stop}=candidates[0];
  const spine=(u+.5+mark.x)/2,bend=(turn+stop+.5)/2;
  let face=0;
  for(let v=start;v<=stop;v++)if(tone(mark.x,v)<145&&tone(spine,v)>175)face++;
  if(face<(stop-start)*.6)return prior;
  for(let v=turn;v<y;v++)if(tone(x,v)>140)return prior;
  const protectedLines=[...level.openings??[],...level.sliders??[],...level.doors??[],...level.passages??[],
    ...level.slidingAccess??[],...level.thresholds??[],...level.rails??[],...level.posts??[],
    ...level.halls??[],...level.sideAccess??[],...level.suiteAccess??[],...level.panelTracks??[],
    ...level.swingPairs??[]].map(bounds);
  const remove=new Set([outer.line,inner.line,back.line,sill.line]);
  // A shelf edge ends exactly at both water lines. A thick boundary,
  // a continuation beyond the pool or a crossing wall must survive.
  const rim=one(q=>Math.max(Math.abs(q.l-pool.r),Math.abs(q.r-pool.r),
    Math.abs(q.t-pool.t),Math.abs(q.b-pool.b))<1.6);
  if(rim){
    let thin=0;
    for(let i=0;i<40;i++){
      const v=pool.t+(pool.b-pool.t)*(i+.5)/40;
      if(tone(rim.l,v)<100&&Math.min(tone(rim.l-2,v),tone(rim.l+2,v))>145)thin++;
    }
    if(thin>=32&&[rim.t-4,rim.b+4].every(v=>tone(rim.l,v)>130)&&
      ![...traces,...protectedLines].some(q=>q!==rim&&q.l<=rim.r&&q.r>=rim.l&&q.t<rim.b&&q.b>rim.t))
      remove.add(rim.line);
  }
  // The terrace terminates in three narrow, separated strokes outside
  // the water. Keep the low rail only between the two side walls.
  const rails=[...level.rails??[],line(x,sill.t,r,sill.t)];
  const front=one(q=>broad(q)&&q.l<=x+1&&q.r>=r&&q.t>pool.b&&q.t<pool.b+pitch*.5&&
    Math.abs(q.t-right.b)<1&&q.t<=left.b);
  if(front&&row(front.t)&&![...traces,...protectedLines].some(q=>q!==front&&q.r>x+1&&q.l<r-1&&
    q.b>=front.t-2&&q.t<=front.t+2)&&[-1,1].every(sign=>{
      let light=0;
      for(let i=0;i<40;i++)if(tone(x+(r-x)*(i+.5)/40,front.t+sign*1.5)>160)light++;
      return light>=36&&[3,4,5].some(d=>row(front.t+sign*d));
    })){
    remove.add(front.line);
    rails.push(line(x,front.t,r,front.t));
  }
  const kept=walls.filter(q=>!remove.has(q));
  const barriers=[...kept.map(bounds),...protectedLines];
  if(barriers.some(q=>q.r>x+1&&q.l<r-1&&
    ((q.b>=sill.t&&q.t<=north+gauge)||(q.b>=y&&q.t<=inner.t)||
      (q.l<mark.x+1&&q.b>=start&&q.t<=y))))return prior;
  for(const q of traces.filter(q=>remove.has(q.line)&&q!==rim)){
    if(q.l<x-1)kept.push({...q.line,...line(q.l,q.t,x,q.t)});
    if(q.r>r+1)kept.push({...q.line,...line(r,q.t,q.r,q.t)});
  }
  kept.push(line(spine,start,spine,bend),line(spine,bend,x,bend),line(x,bend,x,y));
  // Close the kitchen jamb to the existing offset partition only when
  // both legs of that return are printed, with no opening in between.
  const offset=one(q=>q.r-q.l<.5&&q.l>x+2&&q.l<x+2*gauge&&q.t>north+gauge&&q.t<north+3*gauge);
  if(offset&&row(offset.t,x,offset.l)&&!barriers.some(q=>q.r>=x&&q.l<=offset.l&&
    q.b>post.b&&q.t<offset.t)){
    let solid=true;
    for(let v=post.b;v<offset.t;v++)if(tone(x,v)>140)solid=false;
    if(solid)kept.push(line(x,post.b,x,offset.t),line(x,offset.t,offset.l,offset.t));
  }
  const glazing=(v:number)=>({...line(x,v,r,v),panels:5,widthPct:gauge*100/w,frameCut:true});
  const candidate={...level,structuralWalls:kept,rails,
    sliders:[...level.sliders??[],glazing(north+gauge/2),glazing(y+gauge/2)]};
  const check=inspect(sheet,candidate,options).report;
  if(check.remaining!==0||check.repaired!==0||!check.sites||check.sites.length)return prior;
  const issues=report.issues.map(i=>i.kind==='wall'?{...i,count:i.count+(i.status==='corrected'?1:-1)}:i)
    .filter(i=>i.count>0);
  if(!issues.some(i=>i.kind==='wall'&&i.status==='corrected'))issues.push({kind:'wall',status:'corrected',count:1});
  return {level:continuousFinish(candidate,options.lines),report:{...report,issues,repaired:report.repaired+1,remaining:0,
    sites:report.sites.map(s=>s===site?{...s,status:'corrected' as const}:s)}};
}
