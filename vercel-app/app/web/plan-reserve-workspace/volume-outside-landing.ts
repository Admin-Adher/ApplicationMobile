import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

// The stair note only seeds a search. A pair of independently visible
// flights, a landing around a doorway and an exterior slab edge must agree.
// Work in a local orthonormal frame. Never transfer geometry to another PDF.
export function outsideLanding(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines']):VolumeLevel{
  const {pixels,width:w,height:h}=sheet,{structuralWalls:walls,footprints:rings,stairs=[],stairRuns=[]}=level;
  if(level.purpose||!walls?.length||walls.length>512||!rings?.length||rings.length>96||
    rings.reduce((n,r)=>n+r.length,0)>4096||!lines?.length||lines.length>3500||
    stairs.length!==stairRuns.length||stairs.length>64||w*h!==pixels.length||Math.max(w,h)>2400||
    Math.min(w,h)<600||!(Math.abs(w*level.height/(h*level.width)-1)<.005))return level;
  const labels=lines.filter(([x,y,t])=>x>0&&x<100&&y>0&&y<100&&typeof t==='string'&&
    /^(?:ESCALERA TIPO|STAIR TYPE|ESCALIER TYPE)\b/i.test(t.trim())).map(([x,y])=>({x,y}));
  if(!labels.length||labels.length>10)return level;
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const fixed=[...level.openings??[],...level.passages??[],...level.sliders??[],...level.rails??[],
    ...level.thresholds??[],...level.jambs??[],...level.suiteAccess??[],...level.sideAccess??[],
    ...level.halls??[],...level.slidingAccess??[],...level.posts??[],...level.panelTracks??[],...level.swingPairs??[]];
  const objects=[...stairs,...level.decks??[],...level.walkways??[],...level.beds??[],...level.tables??[],
    ...level.chairs??[],...level.sofas??[],...level.basins??[],...level.baths??[],...level.toilets??[],
    ...level.fittings?.map(f=>f.ring)??[]];
  if(fixed.length>400||objects.length>480||!level.doors?.length||level.doors.length>96||
    [...walls,...fixed,...level.doors].some(l=>!valid(l.a)||!valid(l.b)))return level;
  let budget=24,found:VolumeLevel|undefined;
  for(const side of walls)for(const origin of [side.a,side.b]){
    const far=origin===side.a?side.b:side.a;
    const ox=origin.x*w/100,oy=origin.y*h/100,dx=far.x*w/100-ox,dy=far.y*h/100-oy,L=Math.hypot(dx,dy);
    if(!(L>=62&&L<=150))continue;
    const c=-dy/L,s=dx/L;
    const xy=(p:Point)=>{
      const x=p.x*w/100-ox,y=p.y*h/100-oy;
      return {x:x*c+y*s,y:y*c-x*s};
    };
    if(labels.map(xy).filter(p=>p.x>-.9*L&&p.x<.3*L&&p.y>.1*L&&p.y<L).length!==1)continue;
    if(--budget<0)return level;
    const point=(x:number,y:number)=>({x:(ox+c*x-s*y)*100/w,y:(oy+s*x+c*y)*100/h});
    const box=(q:Point[])=>{
      const a=q.map(xy),x=a.map(p=>p.x),y=a.map(p=>p.y);
      return {l:Math.min(...x),r:Math.max(...x),t:Math.min(...y),b:Math.max(...y)};
    };
    const span=(line:WallTrace)=>({...box([line.a,line.b]),line});
    const local=walls.map(span);
    const beams=local.filter(p=>Math.abs(p.r)<1&&Math.abs(p.t)<1&&Math.abs(p.b)<1&&p.l< -L&&p.l> -3*L);
    if(beams.length!==1)continue;
    const arm=beams[0];
    const gates=level.doors.map(span).filter(p=>p.r-p.l<1&&p.l>arm.l+2&&p.r< -L&&p.b<1&&
      p.b>-.13*L&&p.t<-.18*L&&p.t>-.42*L);
    if(gates.length!==1)continue;
    const gate=gates[0];
    const backs=local.filter(p=>p.b-p.t<1&&Math.abs(p.t-gate.t)<6&&Math.abs(p.l-gate.l)<10&&
      p.r<-.42*L&&p.r>-.85*L);
    if(backs.length!==1)continue;
    const back=backs[0],D=-back.t,W=-back.r;
    const legs=local.filter(p=>p.r-p.l<1&&Math.abs(p.l+W)<1&&Math.abs(p.b+D)<1&&p.t< -D-10&&p.t>=-L-2);
    if(legs.length!==1||D<L*.2||D>L*.45)continue;
    const leg=legs[0];
    const ink=(x:number,y:number)=>{
      const i=Math.floor(ox+c*x-s*y),j=Math.floor(oy+s*x+c*y);
      if(i<0||j<0||i>=w||j>=h)return 255;
      const v=pixels[j*w+i];
      return ((v&255)+(v>>>8&255)+(v>>>16&255))/3;
    };
    const inkAt=(x:number,y:number)=>Math.min(ink(x-1,y),ink(x,y),ink(x+1,y));
    // Detect a second stringer, a central spine and two regular tread
    // sequences. Only count observed intervals, without assuming ascent.
    const count=Math.floor(L-D);
    const column=(x:number)=>{
      let n=0;
      for(let j=0;j<count;j++)if(inkAt(x,-D-j)<150)n++;
      return n/count;
    };
    if(column(0)<.93||column(-W)<.50)continue;
    let centre=0,best=0;
    for(let i=Math.ceil(.43*W);i<=.57*W;i++){
      const score=column(-i)+column(-i-1)-Math.abs(i-W/2)*.01;
      if(score>best){best=score;centre=i;}
    }
    if(best<1.6)continue;
    const scan=(x:number,end:number)=>{
      const rows:number[]=[];
      for(let j=0;j<count+2;j++){
        let marks=0;
        for(let i=0;i<16;i++)if(ink(x+2+(end-x-4)*i/15,-D-j)<160)marks++;
        rows.push(marks);
      }
      const peaks:number[]=[];
      for(let j=0;j<rows.length;j++){
        if(rows[j]<9)continue;
        const k=peaks.length-1;
        if(k<0||j-peaks[k]>3)peaks.push(j);
        else if(rows[j]>rows[peaks[k]])peaks[k]=j;
      }
      if(peaks.length<7||peaks.length>20||peaks[0]>2)return;
      if(peaks.length>=8&&peaks[peaks.length-1]-peaks[peaks.length-2]>10)peaks.pop();
      const countSteps=peaks.length-1,pitch=(peaks[countSteps]-peaks[0])/countSteps;
      if(pitch<4||pitch>10||peaks.some((j,i)=>Math.abs(j-peaks[0]-pitch*i)>1.65||
         (i&&Math.min(...rows.slice(peaks[i-1]+1,j))>7)))return;
      return {peaks,countSteps,pitch,end:peaks[countSteps]+D};
    };
    const outer=scan(-centre,0),inner=scan(-W,-centre);
    if(!outer||!inner||Math.abs(outer.pitch-inner.pitch)>.55||Math.abs(outer.end-L)>5||
      inner.peaks.some((p,i)=>outer.peaks[i]===undefined||Math.abs(outer.peaks[i]-p)>2))continue;
    const clipped=(p:ReturnType<typeof box>)=>p.r>back.l+3&&p.l<8&&p.b> -L-5&&p.t<7;
    if(objects.some(q=>clipped(box(q)))||[...fixed,...level.doors].some(q=>clipped(span(q)))||
      local.some(q=>![side,back.line,leg.line,arm.line].includes(q.line)&&clipped(q)))continue;
    const near=(p:Point)=>p.x>back.l+5&&p.x<12&&p.y> -L-9&&p.y<12;
    const hosts=rings.filter(q=>q.some(p=>near(xy(p))));
    if(hosts.length!==1)continue;
    const host=hosts[0],pts=host.map(xy);
    const starts=pts.flatMap((p,i)=>near(p)&&!near(pts[(i+pts.length-1)%pts.length])?[i]:[]);
    if(starts.length!==1)continue;
    const first=starts[0],path=host.slice(first).concat(host.slice(0,first));
    const k=path.findIndex(p=>!near(xy(p)));
    if(k<6||!pts.some(p=>Math.hypot(p.x,p.y)<6)||!pts.some(p=>Math.hypot(p.x,p.y+L)<6))continue;
    const prefix=xy(path[path.length-1]),suffix=xy(path[k]);
    if(Math.abs(prefix.y+D)>6||Math.abs(suffix.y)>6||Math.abs(prefix.x-gate.l)>12||Math.abs(suffix.x-gate.l)>12)continue;
    const clippedRing=[point(-W,-D),point(-W,-inner.end),point(-centre,-inner.end),point(-centre,-L),
      point(0,-L),point(0,0),...path.slice(k)];
    if(!clippedRing.every(valid))continue;
    const quad=(x:number,right:number,reach:number)=>[point(x,-D),point(right,-D),point(right,-reach),point(x,-reach)];
    const keep=walls.filter(l=>![side,back.line,leg.line,arm.line].includes(l));
    keep.push({a:point(arm.l,0),b:point(gate.l,0)});
    if(found)return level;
    found={...level,footprints:rings.map(r=>r===host?clippedRing:r),structuralWalls:keep,
      rails:[...level.rails??[],side,back.line,leg.line,{a:point(gate.l,0),b:origin}],
      stairs:[...stairs,quad(-W,-centre,inner.end),quad(-centre,0,outer.end)],
      stairRuns:[...stairRuns,{steps:inner.countSteps},{steps:outer.countSteps}]};
  }
  return found??level;
}
