import type {VolumeLevel} from './volume-geometry';
import type {Point} from '../../../../lib/copilot/plan-intelligence';

// Called only for registered storeys. Pair each oblique start with a
// unique landing on the opposite flight. Keep an unpaired cut unchanged.
export function linkReturns(lower:VolumeLevel,upper:VolumeLevel):VolumeLevel[]{
  const starts=lower.stairRuns,ends=upper.stairRuns;
  if(!starts||!ends||!lower.stairs||!upper.stairs||starts.length!==lower.stairs.length||ends.length!==upper.stairs.length||starts.length>32||ends.length>32)return [lower,upper];
  const pos=(p:Point)=>({x:(p.x+(upper.offset?.x??0))*(upper.viewScale??1)-(lower.offset?.x??0),y:(p.y+(upper.offset?.y??0))*(upper.viewScale??1)-(lower.offset?.y??0)});
  const ratio=lower.height/lower.width;
  const diff=(a:Point,b:Point)=>Math.hypot((a.x-b.x)*20,(a.y-b.y)*20*ratio);
  const footprints=[...lower.footprints??[]];
  const stairs=lower.stairs.slice(),runs=starts.slice(),above=ends.slice();
  let changed=false;
  // On slab projections the foot may be truncated by a section line.
  // Allow this only for two independent, opposed and unambiguous wells.
  // The destination landing is authoritative. Never transfer an ascent
  // from an unmarked symbol or overwrite a printed contradictory count.
  const rect=(q:Point[])=>q?.length===4&&q[0].y===q[1].y&&q[2].y===q[3].y&&
    q[0].x===q[3].x&&q[1].x===q[2].x&&q[0].x<q[1].x&&q[0].y<q[3].y;
  if(starts.length===2&&ends.length===2&&starts.every(r=>!r.ascent&&!r.arrival&&!r.fold&&!r.exterior)&&
    ends.every(r=>r.arrival&&r.ascent&&!r.exterior&&!r.fold&&!r.paired&&r.steps>=15&&r.steps<=24)&&
    ends[0].ascent!==ends[1].ascent&&Math.abs(ends[0].steps-ends[1].steps)<=1){
    const matches=stairs.map((q,i)=>upper.stairs!.flatMap((ring,j)=>{
      const t=ring.map(pos);
      if(!rect(q)||!rect(t)||starts[i].steps<14||!t.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100))return [];
      const width=diff(t[0],t[1]),length=diff(t[0],t[3]),pitch=length/ends[j].steps;
      if(Math.abs(diff(q[0],q[1])/width-1)>.38||Math.abs(q[0].x+q[1].x-t[0].x-t[1].x)*10>width*.16||
        Math.abs(diff(q[0],q[3])/starts[i].steps/pitch-1)>.09)return [];
      const rise=ends[j].ascent===1?3:0;
      if(Math.abs(q[rise].y-t[rise].y)*20*ratio>pitch*1.25||
        Math.abs(q[3-rise].y-t[3-rise].y)*20*ratio>pitch*5.2)return [];
      return [{j,t}];
    }));
    if(matches.every(m=>m.length===1)&&matches[0][0].j!==matches[1][0].j){
      for(const [i,[{j,t}]] of matches.entries()){
        stairs[i]=t;runs[i]={steps:ends[j].steps,ascent:ends[j].ascent,inferred:true};
        above[j]={...ends[j],paired:true};
      }
      changed=true;
    }
  }
  // Once the two sheets agree on ascent and count, place the measured
  // landing edge at the upper sill. The bottom edge stays on its plan.
  for(const [i,r] of starts.entries()){
    if(!r.ascent||r.exterior||r.arrival||r.fold||!rect(stairs[i]))continue;
    const q=stairs[i],pitch=diff(q[0],q[3])/r.steps;
    const pick=ends.flatMap((e,j)=>{
      const ring=upper.stairs![j].map(pos);
      if(!e.paired||!e.arrival||e.fold||e.ascent!==r.ascent||e.steps!==r.steps||!rect(ring)||
        !q.every((p,k)=>diff(p,ring[k])<pitch*1.6))return [];
      return [ring];
    });
    if(pick.length!==1||q.every((p,j)=>(j<2)!==(r.ascent===-1)||diff(p,pick[0][j])<1e-6))continue;
    stairs[i]=q.map((p,j)=>(j<2)===(r.ascent===-1)?pick[0][j]:p);
    changed=true;
  }
  const shared=new Set<number>();
  for(const [i,start] of starts.entries()){
    if(start?.fold&&!start.arrival&&stairs[i].length===4){
      // Snap the last tread to the registered arrival. When the sheet
      // cuts the stair, use the actual slab lip between the two stringers.
      const [a,b,c,d]=stairs[i];
      const tolerance=upper.viewScale?7:2;
      const candidates=ends.flatMap((e,j)=>{
        const q=upper.stairs![j];
        if(!e?.fold||!e.arrival||e.paired||e.steps!==start.steps||e.fold.steps!==start.fold!.steps||q.length!==4)return [];
        const ring=q.map(pos);
        return ring.every((p,k)=>diff(p,stairs[i][k])<tolerance)?[{ring,j}]:[];
      });
      if(candidates.length===1){
        const {ring,j}=candidates[0],end=ends[j];
        if(end.landing?.length===4&&end.fold?.lower.length===4&&start.fold.lower.length===4&&!above[j].paired&&end.fold.lower.every((p,k)=>diff(pos(p),start.fold!.lower[k])<tolerance)){
          stairs[i]=ring;
          runs[i]={...start,landing:end.landing.map(pos),fold:{...end.fold,lower:end.fold.lower.map(pos)}};
          above[j]={...end,paired:true};changed=true;
        }
        continue;
      }
      const rims:Point[][]=[];
      if(!candidates.length&&start.fold.steps===9)for(const ring of upper.footprints??[]){
        for(let j=0;j<ring.length;j++){
          const left=pos(ring[j]),right=pos(ring[(j+1)%ring.length]);
          if(diff(a,left)<3&&diff(b,right)<3&&diff(left,right)>=diff(a,b)){
            const f=diff(a,b)/diff(left,right);
            rims.push([{x:right.x+(left.x-right.x)*f,y:right.y+(left.y-right.y)*f},right]);
          }
        }
      }
      if(rims.length===1&&rims[0].length===2&&diff(a,rims[0][0])<2&&diff(b,rims[0][1])<2){
        stairs[i]=[rims[0][0],rims[0][1],c,d];
        changed=true;
      }
      continue;
    }
    if(!start?.exterior?.visibleFraction||start.arrival||start.ascent!==1||start.steps!==6||stairs[i]?.length!==4)continue;
    const [a,b,c,d]=stairs[i],sign=Math.sign(d.y-a.y);
    // Where the upper drawing already supplies the complete bent run,
    // suppress the duplicate lower cut only if both foot corners match.
    const tails=ends.filter(r=>{
      const q=r?.exterior?.tail;
      return r?.arrival&&q?.length===4&&diff(pos(q[3]),a)<3&&diff(pos(q[2]),b)<3;
    });
    if(tails.length===1){shared.add(i);changed=true;continue}
    const matches=ends.flatMap((end,j)=>{
      const q=upper.stairs?.[j];
      if(!q||q.length!==4||!end?.arrival||end.exterior||end.fold||end.paired||
         !end.ascent||end.steps!==17||end.ascent!==-sign)return [];
      const up=(end.ascent===1?[q[3],q[2],q[1],q[0]]:q).map(pos);
      const near=sign<0?up[3]:up[2],far=sign<0?up[2]:up[3];
      if(!(diff(near,d)<23&&diff(near,d)>4&&diff(far,c)>48&&diff(far,c)<66&&
         diff(far,near)>20&&diff(far,near)<25&&Math.abs(diff(a,d)/start.steps-diff(up[0],up[3])/end.steps)<.3))return [];
      return [{j,up,far}];
    });
    if(matches.length!==1)continue;
    const {j,up,far}=matches[0];
    if(above[j].paired)continue;
    const move=(t:Point,dx:number,dy:number)=>({x:t.x+dx/20,y:t.y+dy/20/ratio});
    const landing=[move(c,0,-10*sign),move(far,0,-.8*sign),move(far,0,29*sign),move(c,-8*sign,31*sign)];
    if(!landing.every(t=>t.x>0&&t.y>0&&t.x<100&&t.y<100))continue;
    footprints.push(start.exterior.entry);
    stairs[i]=up;
    runs[i]={steps:start.steps+ends[j].steps,ascent:-1,inferred:true,landing,fold:{lower:[d,c,b,a],steps:start.steps}};
    above[j]={...ends[j],paired:true};
    changed=true;
  }
  for(const i of [...shared].reverse()){stairs.splice(i,1);runs.splice(i,1)}
  return changed?[{...lower,stairs,stairRuns:runs.length===starts.length&&runs.every((r,i)=>r===starts[i])?starts:runs,footprints},{...upper,stairRuns:above}]:[lower,upper];
}
