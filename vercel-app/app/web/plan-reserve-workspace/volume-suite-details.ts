import {wallGauge} from './volume-jamb-ends';
import {defaultCeiling,metersAtScale} from './volume-heights';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Wall={a:Point;b:Point;widthPct?:number};
type Bar={v:boolean;k:number;a:number;b:number};
type Frame={
  local:(p:Point)=>Point;
  P:(x:number,y:number)=>Point;
  inside:(p:Point)=>boolean;
  ink:(x:number,y:number)=>boolean;
  scale:number;
};
const {abs,min,max}=Math;
const box=(points:Point[])=>{
  const l=min(...points.map(p=>p.x)),t=min(...points.map(p=>p.y));
  const r=max(...points.map(p=>p.x)),b=max(...points.map(p=>p.y));
  return {l,t,r,b,x:(l+r)/2,y:(t+b)/2};
};

// Fit the back edge only. The drawer fronts and the unequal lengths
// of the two tables come from the drawing, independently of the bed.
export function suiteDetails(n:VolumeLevel,{local,P,inside,ink,scale}:Frame){
  const walls=n.guestWallView;
  if(!walls?.length||!n.nightstands?.length||!n.beds?.length||!n.headboardBackings?.length||
    !Number.isFinite(scale)||scale<=0||n.nightstands.length>100||n.nightstands.some(q=>q.length!==4))return n;
  const breadth=n.metersPerWidth??metersAtScale(n.width,n.printScale);
  const half=breadth&&breadth>0?wallGauge(defaultCeiling*100/(scale*breadth),0)*.5:1.75;
  const bounds=(q:Point[])=>box(q.map(local));
  const room=(q:Point[])=>inside(bounds(q));
  const line=({a,b}:Wall):Bar=>{
    const {l,t,r,b:end,x,y}=bounds([a,b]);
    return r-l<end-t?{v:true,k:x,a:t,b:end}:{v:false,k:y,a:l,b:r};
  };
  const inRoom=(z:Wall)=>room([z.a,z.b]);
  const traces=walls.filter(inRoom).map(wall=>({...line(wall),wall}));
  const cuts=[...n.passages??[],...n.doors??[],...n.slidingAccess??[],...n.suiteAccess??[]].filter(inRoom).map(line);
  const tables=n.nightstands.slice(),lights=[...n.bedsideLights??[]];
  const beds=n.beds.filter(room);
  const wet=(n.toilets??[]).filter(room);
  const storage=(n.wardrobes??[]).filter(room).map(bounds);
  const suite=wet.length>1&&storage.length>=2&&beds.length===1;
  for(const [index,table] of tables.entries()){
    if(!room(table))continue;
    const [a,b,c,d]=table.map(local),t=bounds(table),back=(a.x+b.x)/2;
    const dir=Math.sign(t.x-back);
    if(abs(a.x-b.x)>2||abs(a.y-b.y)<10||abs(c.x-b.x)<6||abs(d.x-a.x)>17)continue;
    const bed=beds.find(q=>{
      const [p,r]=q.map(local);
      return abs(p.x-back)<3&&abs(r.x-back)<3&&dir*(bounds(q).x-back)>15&&
        min(abs(max(r.y,p.y)-t.t),abs(min(r.y,p.y)-t.b))<10;
    });
    if(!bed)continue;
    const pad=n.headboardBackings.find(q=>q[0].x===bed[0].x&&q[0].y===bed[0].y);
    if(!pad)continue;
    const rear=local(pad[2]).x;
    const candidates=traces.filter(z=>z.v&&abs(z.k-rear)<3.5&&z.a<=t.t+2&&z.b>=t.b-3&&z.b-z.a>75);
    if(candidates.length!==1)continue;
    const z=candidates[0],p=local(z.wall.a),r=local(z.wall.b);
    if(abs(p.x-r.x)>6||cuts.some(q=>q.v&&abs(q.k-z.k)<8&&q.b>t.t&&q.a<t.b))continue;
    const face=(y:number)=>p.x+(y-p.y)*(r.x-p.x)/(r.y-p.y)+dir*(z.wall.widthPct?z.wall.widthPct/scale*.5:half);
    const gap=[a,b].map(q=>dir*(q.x-face(q.y)));
    if(min(...gap)<-.6||max(...gap)>8||max(...gap)<.2)continue;
    tables[index]=[P(face(a.y),a.y),P(face(b.y),b.y),table[2],table[3]];
    // The pair of small hatched circles is on the bed side of the
    // longer suite tops. Do not copy lights to short or free-standing units.
    if(suite&&t.b-t.t>22&&t.b-t.t<44&&!lights.some(q=>{
      const u=bounds(q);return u.x>t.l-5&&u.x<t.r+5&&u.y>t.t-2&&u.y<t.b+2;
    })){
      const y=t.y<bounds(bed).y?t.b-6:t.t+6,x=face(y)+dir*6;
      let hits=0;
      for(let j=0;j<20;j++){
        const theta=Math.PI*j/10;
        if([3.5,4.5,5.5].some(r=>ink(x+r*Math.cos(theta),y+r*Math.sin(theta))))hits++;
      }
      if(hits>=8)lights.push([P(x-6,y-6),P(x+6,y-6),P(x+6,y+6),P(x-6,y+6)]);
    }
  }
  const fitted={...n,nightstands:tables,...(lights.length?{bedsideLights:lights}:{})};
  if(!suite||!n.slidingAccess?.length)return fitted;
  const tracks=[...n.panelTracks??[]],sliding=n.slidingAccess.slice(),view=walls.slice();
  const rail=(s:Bar)=>{
    let scores=0;
    for(let i=0;i<24;i++){
      const u=s.a+(s.b-s.a)*(i+.5)/24;
      const dark=(d:number)=>s.v?ink(s.k+d,u):ink(u,s.k+d);
      if([-5,-4,-3,-2].some(dark)&&[2,3,4,5].some(dark))scores++;
    }
    return scores>=18;
  };
  const existing=(z:Bar)=>tracks.map(line).some(q=>q.v===z.v&&abs(q.k-z.k)<4&&q.a<z.b&&q.b>z.a);
  const gaps=sliding.filter(inRoom).map(q=>({...line(q),q}));
  // A single sliding leaf at each end of the aisle and at the
  // vestibule. A generic gap alone is insufficient to draw a door.
  for(const z of gaps){
    if(z.v||z.b-z.a<18||z.b-z.a>44||existing(z))continue;
    const flank=storage.some(a=>min(abs(a.r-z.a),abs(a.l-z.b))<10&&min(abs(a.t-z.k),abs(a.b-z.k))<8);
    const jambs=traces.filter(a=>!a.v&&abs(a.k-z.k)<4);
    if(!flank||!jambs.some(a=>abs(a.b-z.a)<4)||!jambs.some(a=>abs(a.a-z.b)<4))continue;
    let hits=0;
    for(let j=0;j<24;j++){
      const x=z.a+(z.b-z.a)*(j+.5)/24;
      if([-2,-1,0,1,2].some(d=>ink(x,z.k+d)))hits++;
    }
    if(hits>=20)tracks.push({...z.q,panels:1});
  }
  const at=(s:Bar,u:number)=>s.v?P(s.k,u):P(u,s.k);
  function screen(z:typeof traces[number],a:number,b:number,trimEnd=false){
    const s={...z,a,b};
    if(b-a<30||b-a>109||existing(s)||!rail(s)||cuts.some(c=>c.v===s.v&&abs(c.k-s.k)<4&&c.a<b-2&&c.b>a+2))return;
    const i=view.indexOf(z.wall);
    if(i<0)return;
    const part=(l:number,r:number)=>({...z.wall,a:at(z,l),b:at(z,r)});
    view.splice(i,1,...(a-z.a>2?[part(z.a,a)]:[]),...(!trimEnd&&z.b-b>2?[part(b,z.b)]:[]));
    const q={a:at(z,a),b:at(z,b)};
    tracks.push({...q,panels:2});
    sliding.push(q);
  }
  // Recover the parallel runners beside the two opposed wardrobes.
  // Keep the solid jamb on the far side of the opening.
  for(const a of storage){
    if(a.b-a.t<60)continue;
    const b=storage.find(q=>q.l-a.r>24&&q.l-a.r<58&&abs(q.t-a.t)<6&&abs(q.b-a.b)<6);
    if(!b||gaps.filter(g=>!g.v&&g.a>a.r-3&&g.b<b.l+3&&min(abs(g.k-a.t),abs(g.k-a.b))<9).length!==2)continue;
    const side=traces.find(z=>z.v&&abs(z.k-a.l)<6&&abs(z.a-a.t)<9&&abs(z.b-a.b)<9);
    if(side)screen(side,side.a,side.b);
    const end=traces.find(z=>!z.v&&abs(z.k-b.t)<9&&abs(z.a-b.l)<10&&z.b-b.r>40);
    if(end&&n.baths?.some(q=>{const t=bounds(q);return t.x>b.r&&t.x<end.b&&t.b<end.k&&end.k-t.b<45;}))
      screen(end,b.r,end.b);
  }
  for(const pan of wet){
    const t=bounds(pan);
    const wall=traces.find(z=>z.v&&t.x-z.k>15&&t.x-z.k<40&&z.a<4&&t.y-z.b>14&&t.y-z.b<44);
    if(!wall)continue;
    const bottom=traces.find(z=>!z.v&&abs(z.k-wall.b)<8&&z.a<wall.k&&z.b>wall.k);
    if(bottom&&n.doors?.some(q=>{const d=line(q);return !d.v&&abs(d.k-bottom.k)<4&&d.a>wall.k&&d.a-wall.k<24;}))
      screen(wall,wall.a,min(wall.b,bottom.k),true);
  }
  return {...fitted,panelTracks:tracks,slidingAccess:sliding,guestWallView:view};
}
