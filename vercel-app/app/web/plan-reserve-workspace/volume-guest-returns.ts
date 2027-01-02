import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Frame={P:(x:number,y:number)=>Point;local:(p:Point)=>Point;inside:(p:Point)=>boolean;
  ink:(x:number,y:number)=>boolean;scale:number};
type Wall={a:Point;b:Point;widthPct?:number};
const {abs,min,max}=Math;
const near=(a:number,b:number,d=.7)=>abs(a-b)<d;

// Refine a verified pavilion in its own coordinate system. Never infer
// a door, a terrace or a new opening from the texture alone.
export function guestReturns(n:VolumeLevel,{local,P,inside,ink,scale}:Frame):VolumeLevel{
  if(!n.guestWallView||!n.sliders||!n.wingFloors||!n.decks||!(scale>0)||n.rooms.some(r=>r.confirmed))return n;
  const box=(q:Point[])=>{
    const a=q.map(local),l=min(...a.map(p=>p.x)),r=max(...a.map(p=>p.x)),t=min(...a.map(p=>p.y)),b=max(...a.map(p=>p.y));
    return {q,l,t,r,b,w:r-l,h:b-t,x:(l+r)/2,y:(t+b)/2};
  };
  const trace=<T extends Wall>(s:T)=>({...box([s.a,s.b]),s});
  const deck=n.decks.map(box).find(q=>near(q.l,0,1)&&near(q.b,400,1)&&q.w>145&&q.w<410&&inside({x:q.r,y:q.t}));
  if(!deck)return n;
  const w=deck.r,y=deck.t;
  const spans=n.sliders.map(trace).filter(s=>s.l>0&&s.r<w&&near(s.y,y,2)).sort((a,b)=>a.l-b.l);
  if(spans.some(z=>z.s.stagger||z.s.widthPct||z.s.frameCut||z.h>.25)||
    !(spans.length===1&&(spans[0].s.panels===5||spans[0].s.panels===6)||
      spans.length===2&&spans[0].s.panels===3&&spans[1].s.panels===2))return n;
  const first=spans[0],last=spans[spans.length-1];
  if(first.l>15||w-last.r>16||first!==last&&(first.r>=last.l||last.l-first.r>7))return n;
  const walls=n.guestWallView.map(trace).filter(z=>z.x>=-7&&z.x<w+5&&z.t>=-2&&z.b<y+6);
  const v=walls.filter(z=>z.w<.35),h=walls.filter(z=>z.h<.5);
  const cuts=[...n.passages??[],...n.openings??[],...n.doors??[],...n.suiteAccess??[],...n.slidingAccess??[]].map(trace);
  if(cuts.some(z=>z.r>0&&z.l<w&&z.b>y-12&&z.t<y+5))return n;
  const jambs=h.filter(z=>z.w<16&&near(z.y,y,1));
  const start=jambs.find(z=>near(z.r,first.l)),end=jambs.find(z=>near(z.l,last.r));
  const middle=jambs.find(z=>near(z.l,first.r)&&near(z.r,last.l));
  const divider=v.find(z=>near(z.b,y)&&z.x>first.r&&z.x<last.l);
  if(!start||!end||first!==last&&(!middle||!divider))return n;
  const coverage=(x:number,t:number,u:number,b:number,tol=0)=>{
    let sum=0;
    for(let i=0;i<32;i++){
      const a=x+(u-x)*(i+.5)/32,c=t+(b-t)*(i+.5)/32;
      for(let d=-tol;d<=tol;d++)if(ink(a+(x===u?d:0),c+(t===b?d:0))){sum++;break;}
    }
    return sum;
  };
  // Follow the innermost continuous faces of the two parapets. Reject
  // a filled scan, isolated curtain lines and a missing front edge.
  const face=(x:number,dir:number)=>{
    for(let d=13;d>=3;d-=.25){
      const k=x+dir*d;
      if(coverage(k,y+12,k,deck.b-8)>=28)return k-dir*.5;
    }
    return NaN;
  };
  const l=face(0,1),r=face(w,-1);
  const lip=start.l< -2&&start.l> -7&&coverage(start.l,y+10,start.l,deck.b-9,1)>27?start.l:0;
  if(!(l-lip>=3&&l-lip<=11&&w-r>=3&&w-r<=12)||coverage(l,deck.b-2,r,deck.b-2,2)<27||
    coverage(l+2,y+12,l+2,deck.b-8)>22||coverage(r-2,y+12,r-2,deck.b-8)>22)return n;
  const bands:number[]=[];
  for(let k=y-10;k<=y+11;k+=.25)if(coverage(l+3,k,r-3,k)>=27)bands.push(k);
  if(!bands.length)return n;
  const top=bands[0],bottom=bands[bands.length-1],axis=(top+bottom)/2,depth=bottom-top;
  if(depth<4||depth>13||abs(axis-y)>4||coverage(l+3,axis,r-3,axis,2)<26)return n;
  const edits=new Map<Wall,Wall>(),remove=new Set<Wall>();
  const vert=(a:number,b:number,t:number,u:number)=>({a:P((a+b)/2,t),b:P((a+b)/2,u),widthPct:(b-a)*scale});
  const flank=v.find(z=>near(z.x,0)&&near(z.b,y)),opposite=v.find(z=>near(z.x,w)&&near(z.b,y));
  if(!flank||!opposite)return n;
  // Close the rail to the jambs. Keep each outside face on the slab,
  // including when the extracted track has a second short end stroke.
  for(const [side,jamb,x,u] of [[flank,start,lip,l],[opposite,end,r,w]] as const){
    const from=min(top,y-4);
    edits.set(side.s,vert(side===flank?lip:w-4,side===flank?lip?0:4:w,side.t,from));
    edits.set(jamb.s,vert(x,u,from,bottom));
    for(const z of h)if(z!==jamb&&z.w<12&&z.y>y+1&&z.y<y+6&&
      (side===flank?near(z.r,jamb.r,1):near(z.l,jamb.l,1)))remove.add(z.s);
  }
  // A centre-line cap is appropriate only where there is room on
  // both sides. Trim exterior cross walls at the outside faces.
  for(const z of h)if(z.t<y-6&&!z.s.widthPct&&(near(z.l,0)||near(z.r,w))){
    const head=near(z.y,0);
    edits.set(z.s,{a:P(near(z.l,0)?lip:z.l,z.y),b:P(z.r,z.y),widthPct:(head?5:3)*scale});
  }
  for(const z of v)if(!edits.has(z.s)&&!z.s.widthPct&&(near(z.x,0)||near(z.x,w))){
    const x=near(z.x,0)?lip+2:w-2;
    edits.set(z.s,vert(x-2,x+2,z.t,z.b));
  }
  if(middle&&divider){
    edits.set(middle.s,vert(first.r,last.l,top,bottom));
    edits.set(divider.s,vert(first.r,last.l,divider.t,top));
  }
  for(const z of v)if(z.x>l&&z.x<r&&near(z.b,y,4)&&z.t<top&&z!==divider&&!z.s.widthPct){
    const lip=z.x>r-3?r:z.x+1.5;
    edits.set(z.s,vert(lip-3,lip,z.t,top));
  }
  const sliders=n.sliders.map(s=>{
    if(s!==first.s&&s!==last.s)return s;
    return {...s,a:P(s===first.s?l:last.l,axis),b:P(s===last.s?r:first.r,axis),
      widthPct:depth*scale,stagger:s===first.s?1 as const:-1 as const};
  });
  // When a fitted backing overlaps both runs of a stepped wet
  // partition, merge its thickness into the wall, keeping the recess.
  for(const pad of v)if(pad.s.widthPct&&pad.h>70){
    const upper=v.find(z=>!z.s.widthPct&&near(z.t,pad.t,7)&&z.b<pad.b&&z.b>pad.t+35&&z.x<pad.x&&near(z.x,pad.x,3));
    const lower=upper&&v.find(z=>near(z.t,upper.b)&&z.x>pad.x&&near(z.x,pad.x,2)&&z.b>pad.b);
    if(!upper||!lower||!h.some(z=>near(z.y,upper.b)&&near(z.r,lower.x))||
      coverage(lower.x,upper.t+6,lower.x,lower.b-4,1)<27||
      cuts.some(z=>z.l<lower.x+1&&z.r>upper.x-1&&z.t<lower.b-1&&z.b>upper.t+1))continue;
    remove.add(pad.s);
    edits.set(upper.s,vert(upper.x-3,lower.x+1.5,upper.t,upper.b));
    edits.set(lower.s,vert(lower.x-1.5,lower.x+1.5,upper.b,lower.b));
  }
  // A short door jamb crossing the middle of a transverse wall
  // ends there, unless the ink actually continues beyond the wall.
  for(const z of v)if(z.h<18&&!z.s.widthPct&&!edits.has(z.s)){
    const stop=h.find(a=>a.l<z.x-5&&a.r>z.x+5&&a.y-z.t>2&&a.y-z.t<7&&z.b>a.y+3);
    if(stop&&n.doors?.some(s=>near(trace(s).x,z.x)&&near(trace(s).t,z.b))&&
      coverage(z.x,z.t-2,z.x,z.t+1)<10)edits.set(z.s,vert(z.x-2,z.x+2,stop.y,z.b));
  }
  const doors=n.doors?.map(s=>{
    const z=trace(s);
    if(!inside(z)||s.widthPct||n.swingPairs?.some(q=>near(trace(q).x,z.x)&&near(trace(q).y,z.y)))return s;
    if(z.w<1.3&&z.h>14){
      const a=v.find(k=>near(k.b,z.t)&&near(k.x,z.x)),b=v.find(k=>near(k.t,z.b)&&near(k.x,z.x));
      if(!a||!b)return s;
      const left=trace(edits.get(a.s)??a.s),right=trace(edits.get(b.s)??b.s);
      if(!near(left.x,right.x,.4))return s;
      const x=(left.x+right.x)/2;
      return {...s,a:P(x,local(s.a).y),b:P(x,local(s.b).y),widthPct:left.s.widthPct};
    }
    if(z.h>1.3||z.w<14)return s;
    const a=h.find(k=>near(k.r,z.l)&&near(k.y,z.y)),b=h.find(k=>near(k.l,z.r)&&near(k.y,z.y));
    if(!a||!b||!near(a.y,b.y,.1))return s;
    return {...s,a:P(local(s.a).x,a.y),b:P(local(s.b).x,a.y)};
  });
  // An oblique stair has its own bearing. Continue its landing return
  // along the printed cheek, not parallel to the bedroom partition.
  const extend=(q:Point[])=>q.map(p=>{const z=local(p);return near(z.x,0)?P(lip,z.y):p;});
  const decks=lip?n.decks.map(q=>q===deck.q?extend(q):q):n.decks;
  let wingFloors:NonNullable<VolumeLevel["wingFloors"]>=lip?n.wingFloors.map(g=>({...g,patches:g.patches.map(p=>{
    const z=box(p.points);
    return p.finish==='terrace'&&near(z.l,0)&&near(z.r,w)&&near(z.t,y)?{...p,points:extend(p.points)}:p;
  })})):n.wingFloors;
  for(const [i,q] of (n.stairs??[]).entries()){
    const run=n.stairRuns?.[i],f=box(q);
    if(!run?.inferred||!run.arrival||run.fold||run.exterior||!inside(f)||f.h<100||f.w>55||f.l<w*.6)continue;
    const [a,,,b]=q.map(local);
    if(b.y-a.y<100||b.x-a.x<2||b.x-a.x>9)continue;
    const foot=v.find(z=>near(z.t,b.y,2)&&near(z.x,b.x,2)&&z.h>24&&z.h<65);
    const head=h.find(z=>z.y<3&&z.l<0.5&&near(z.r,w));
    if(!foot||!head||cuts.some(z=>z.l<b.x+1&&z.r>a.x-6&&z.b>0&&z.t<foot.b-3))continue;
    const slope=(b.x-a.x)/(b.y-a.y),x=(t:number)=>b.x+(t-b.y)*slope;
    const t=head.y,u=foot.b;
    if(coverage(x(a.y)-.5,a.y,x(u)-.5,u,1)<28||coverage(x(a.y)-3.5,a.y,x(u)-3.5,u,1)<28||
      coverage(x(a.y)-2,a.y,x(u)-2,u)>23)continue;
    const cheek=(k:number)=>P(x(k)-2,k);
    edits.set(foot.s,{a:cheek(t),b:cheek(u),widthPct:3*scale});
    const right=walls.find(z=>near(z.b,f.b,3)&&near(z.t,t)&&near(z.w,b.x-a.x,1)&&z.l>f.r-2);
    if(right){
      const offset=right.l-local(q[1]).x;
      const at=(p:Point)=>{const a=local(p);return P(a.x-offset+2.4,a.y);};
      if(offset>3&&offset<7)edits.set(right.s,{a:at(right.s.a),b:at(right.s.b),widthPct:3*scale});
    }
    const rear=v.find(z=>z.x<a.x-5&&z.x>a.x-14&&near(z.t,t)&&z.b>b.y);
    if(rear)wingFloors=wingFloors.map(g=>!inside(box(g.outline))?g:{...g,patches:g.patches.flatMap(p=>{
      const k=box(p.points);
      if(p.finish!=='living'||k.b>u+70||k.r<f.r||k.l>rear.x+1||k.t>=u)return [p];
      const points=(a:number,b:number,l:number,r:number)=>[P(l,a),P(r,a),P(r,b),P(l,b)];
      const end=min(u,k.b);
      const main={...p,points:[cheek(k.t),P(k.r,k.t),P(k.r,end),cheek(end)]};
      return [main,...(k.l<rear.x-1?[{...p,points:points(k.t,end,k.l,rear.x)}]:[]),
        ...(k.b>u?[{...p,points:points(u,k.b,k.l,k.r)}]:[])];
    })});
  }
  return {...n,decks,wingFloors,sliders,doors,guestWallView:n.guestWallView.filter(s=>!remove.has(s)).map(s=>edits.get(s)??s)};
}
