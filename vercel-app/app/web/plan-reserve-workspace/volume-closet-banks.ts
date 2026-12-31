import type {PlanFeature,Point} from '../../../../lib/copilot/plan-intelligence';
import type {Fitting,FittingKind} from './volume-fittings';
import {insideRoom,type VolumeLevel} from './volume-geometry';

type Wall=NonNullable<VolumeLevel['structuralWalls']>[number];
type Room=PlanFeature&{polygon:Point[]};
type Cross=(q:Point[],a:Point,b:Point)=>boolean;
const near=(x:number,y:number,d=.02)=>Math.abs(x-y)<=d;
const edges=(p:Point[],q:Point[],test:Cross)=>q.some((a,i)=>test(p,a,q[(i+1)%q.length]));

// A bank is atomic. No edited wall list escapes the room check until
// every bay, including the two ends of the run, has passed the same checks.
export function closetBanks(level:VolumeLevel,rings:Point[][],frames:unknown,barriers:{a:Point;b:Point}[],
  occupied:Point[][],crosses:Cross,touches:(a:Point[],b:Point[])=>boolean){
  let walls=level.structuralWalls??[];
  const fittings:Fitting[]=[],pending:{room:string;kind:FittingKind}[]=[];
  const {width,height,footprints=[]}=level;
  if(!walls.length||walls.length>900||!footprints.length||rings.length>160||level.purpose==='ceiling')
    return {walls,fittings,pending};
  const rooms=level.rooms.filter((r):r is Room=>r.kind==='room'&&!r.axis&&!r.candidate&&!r.reference&&
    !r.inferred&&!r.learned&&!!r.polygon&&r.polygon.length>=3&&r.polygon.length<=256);
  const sx=width/100,sy=height/100,pt=(x:number,y:number)=>({x:x/sx,y:y/sy});
  const groups=new Map<Room,Point[][]>();
  for(const q of rings){
    if(q.length!==4||!q.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100))continue;
    const c={x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2};
    const owner=rooms.filter(r=>insideRoom(c,r.polygon));
    if(owner.length!==1||!/^\s*(CLOSET|DRESSING|PLACARD|ARMARIO|VESTIDOR|(?:WALK[- ]IN )?WARDROBE)\b/i.test(owner[0].label))continue;
    const room=owner[0];
    groups.set(room,[...groups.get(room)??[],q]);
  }
  const labels:number[][]=Array.isArray(frames)&&frames.length<=24?
    frames.filter(f=>Array.isArray(f)&&f.length===4&&f.every(Number.isFinite)):[];
  const taken=[...occupied,...(level.fittings??[]).map(f=>f.ring),...level.equipment??[],...level.racks??[]];
  const free=(q:Point[])=>!barriers.some(w=>crosses(q,w.a,w.b))&&!taken.some(p=>touches(q,p));
  const inside=(q:Point[],r:Room)=>q.every(p=>insideRoom(p,r.polygon)&&
    footprints.reduce((odd,s)=>odd!==insideRoom(p,s),false))&&!edges(q,r.polygon,crosses)&&
    !footprints.some(s=>edges(q,s,crosses))&&!rooms.some(s=>s!==r&&touches(q,s.polygon));

  function fit(group:Point[][],room:Room){
    if(group.length<2||group.length>9||group.some(q=>!free(q)||
      walls.some(w=>w.widthPct!=null&&crosses(q,w.a,w.b))||
      rings.some(p=>!group.includes(p)&&touches(p,q))))return;
    // Local u follows AB and v runs from the back to the sliding faces.
    const [a,b]=group[0],x=Math.sign(b.x-a.x),y=Math.sign(b.y-a.y);
    if(Math.abs(x)+Math.abs(y)!==1)return;
    const uv=(p:Point)=>({u:p.x*sx*x+p.y*sy*y,v:p.y*sy*x-p.x*sx*y});
    const map=(u:number,v:number)=>pt(x*u-y*v,y*u+x*v);
    const rect=(l:number,r:number,t:number,b:number)=>[map(l,t),map(r,t),map(r,b),map(l,b)];
    const run=group.map(q=>{
      const [a,b,c,d]=q.map(uv);
      return {lo:a.u,hi:b.u,back:a.v,front:d.v,ok:near(a.v,b.v)&&near(b.u,c.u)&&near(c.v,d.v)&&near(a.u,d.u)};
    }).sort((a,b)=>a.lo-b.lo);
    const first=run[0],last=run[run.length-1],depth=first.front-first.back;
    const faces=run.map(p=>p.front),stagger=Math.max(...faces)-Math.min(...faces);
    if(stagger<.018*depth||stagger>.13*depth)return;
    if(run.some((p,i)=>!p.ok||p.front-p.back<10||p.front-p.back>95||p.hi-p.lo<.95*depth||
       p.hi-p.lo>2.3*depth||(i&&!near(p.lo,run[i-1].hi))))return;
    const tags=labels.flatMap(([l,t,r,b])=>{
      const h=b-t;
      if(!(l>0&&t>0&&r<width&&b<height&&5<h&&h<20&&3.5*h<r-l&&r-l<4.5*h))return [];
      const q=[pt(l,t),pt(r,t),pt(r,b),pt(l,b)],points=q.map(uv);
      if(!inside(q,room)||!free(q))return [];
      const u=points.map(p=>p.u),v=points.map(p=>p.v);
      return run.some(z=>z.lo<=(u[0]+u[2])/2&&z.hi>=(u[0]+u[2])/2&&near(Math.min(...v),z.front,5))?
        [{l,t,r,b,lo:Math.min(...u),hi:Math.max(...u)}]:[];
    });
    const tag=tags.length===1?tags[0]:undefined;
    const traces=walls.map(w=>({w,a:uv(w.a),b:uv(w.b)}));
    const host=traces.filter(({a,b})=>a.v===b.v&&near(a.v,first.back,2.2)&&
      Math.min(a.u,b.u)<=first.lo+2.2&&Math.max(a.u,b.u)>=last.hi-2.2);
    const changes=new Map<Wall,Wall|undefined>();
    if(host.length===1&&run.every(p=>near(p.back,first.back))){
      const axis=host[0].a.v;
      for(const {w,a,b} of traces){
        if(w.widthPct!=null||w===host[0].w)continue;
        // An explicitly verified room number may interrupt a front stroke.
        if(tag&&w.a.y===w.b.y&&[tag.t,tag.b].some(z=>near(w.a.y*sy,z,1.6))&&
          near(Math.min(w.a.x,w.b.x)*sx,tag.l,2.6)&&near(Math.max(w.a.x,w.b.x)*sx,tag.r,2.6)){
          changes.set(w,undefined);
        }else if(a.v===b.v){
          const lo=Math.min(a.u,b.u),hi=Math.max(a.u,b.u);
          // A live raster may clip the outermost leaf to the room edge.
          if(run.some(p=>near(a.v,p.front,1.95)&&hi-lo>.55*(p.hi-p.lo)&&
            (near(lo,p.lo,p===first?4:3.2)||tag&&near(lo,tag.hi,1.6))&&
            (near(hi,p.hi,p===last?4:3.2)||tag&&near(hi,tag.lo,1.6))))
            changes.set(w,undefined);
        }else if(a.u===b.u){
          // A transverse raster run may continue behind the common wall.
          // Keep the entire tail and the common wall at the measured axis.
          const lo=Math.min(a.v,b.v),hi=Math.max(a.v,b.v);
          if(run.some((p,i)=>i>0&&near(a.u,p.lo,1.55)&&lo>=axis-.28*depth&&lo<=p.back+.2*depth&&
            hi-lo>=.73*depth&&near(hi,Math.max(p.front,run[i-1].front),.16*depth))){
            const cut=map(a.u,axis);
            changes.set(w,lo>=axis?undefined:a.v<b.v?{...w,b:cut}:{...w,a:cut});
          }
        }
      }
    }
    // Include the ends of the candidate traces, even beyond the cabinet
    // footprint. A continuation, obstacle, or opening cancels the whole edit.
    for(const [w,tail] of changes){
      const start=uv(tail&&tail.a===w.a?tail.b:w.a);
      const end=uv(tail&&tail.b===w.b?tail.a:w.b);
      const band=rect(Math.min(start.u,end.u)-.1,Math.max(start.u,end.u)+.1,
                      Math.min(start.v,end.v)-.1,Math.max(start.v,end.v)+.1);
      if(!free(band)||rooms.some(r=>r!==room&&touches(band,r.polygon))||
        footprints.some(s=>edges(band,s,crosses))||walls.some(z=>!changes.has(z)&&
        (w.a.x===w.b.x?z.a.x===z.b.x:z.a.y===z.b.y)&&crosses(band,z.a,z.b)))return;
    }
    const next=walls.flatMap(w=>changes.has(w)?changes.get(w)??[]:w);
    // The tiny shared seam may not hide a continuing transverse wall.
    if(next.some(w=>w!==host[0]?.w&&group.some(q=>crosses(q,w.a,w.b))))return;
    for(const pen of [.05,.5,1.05,1.6,2.2]){
      const fitted=run.map(p=>rect(p.lo+(p===first?pen:.05),p.hi-(p===last?pen:.05),p.back+pen,p.front-.05));
      if(fitted.every(q=>inside(q,room)&&!next.some(w=>crosses(q,w.a,w.b))))return {fitted,next};
    }
  }

  for(const [owner,group] of groups){
    const room=owner.label.slice(0,100),kind='closetBay' as const;
    const match=fit(group,owner);
    if(!match){pending.push(...group.map(()=>({room,kind})));continue;}
    walls=match.next;
    for(const ring of match.fitted)fittings.push({kind,ring,room});
  }
  return {walls,fittings,pending};
}
