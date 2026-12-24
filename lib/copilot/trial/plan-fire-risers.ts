import {distance,middle,type Path,type View} from './plan-fire-ink-paths';
import {gap,near,seen,projection,type FireText,type Edge} from './plan-fire-upright';
import {along,bars,line,offset,xy,type Bar} from './plan-fire-inline';
import type {SheetPixels} from '../plan-extract-raster';
import type {InkEvidence} from '../plan-ink-types';
import type {Point} from '../plan-intelligence';

type Call=FireText&{code:string;at:Point;pen:number;riser:boolean};
const end=(p:Path)=>p.pts[p.pts.length-1];

// Follow a dimensioned callout back from its shelf to the arrowhead.
// The words in a room label or a title never qualify as a riser.
function leaders(paths:Path[],tags:FireText[]){
  const calls:Call[]=[];
  const triangles=paths.filter(p=>p.pts.length===4&&distance(p.pts[0],end(p))<.08);
  const straight=paths.filter(p=>p.pts.length===2);
  if(triangles.length>400||straight.length>12000)return [];
  for(const t of tags){
    const m=/^\d+(?:\.\d+)?\s*["″]\s*(?:STORZ\s+)?([A-Z]{2,8})(\s+RISER)?$/i.exec(t.text);
    if(!m||!m[2]&&!/^(FDC|RPZ)$/i.test(m[1])||Math.abs(t.u)<.995||t.h<3||t.h>22)continue;
    const shelf=straight.filter(p=>Math.abs(p.pts[0].y-end(p).y)<.12&&Math.abs(t.y-end(p).y)<.3*t.h&&
      Math.abs(Math.abs(t.x-end(p).x)-t.w*.5)<1.1*t.h&&distance(p.pts[0],end(p))<2*t.h);
    if(shelf.length!==1)continue;
    const s=shelf[0];
    const shaft=straight.filter(p=>p!==s&&p.width===s.width&&p.source===s.source&&distance(end(p),s.pts[0])<.15&&
      distance(p.pts[0],end(p))>1.3*t.h&&distance(p.pts[0],end(p))<14*t.h);
    if(shaft.length!==1)continue;
    const at=shaft[0].pts[0];
    if(!triangles.some(p=>distance(p.pts[0],at)<.12&&p.source===s.source&&distance(p.pts[1],at)>.4*t.h))continue;
    calls.push({...t,at,pen:s.width,riser:!!m[2],code:m[1].toUpperCase()});
    if(calls.length>50)return [];
  }
  return calls;
}

export function risers(view:View,paths:Path[],sheet:SheetPixels,tags:FireText[]):InkEvidence|undefined {
  const calls=leaders(paths,tags);
  if(calls.filter(t=>t.riser).length<2)return;
  const h=calls[0].h;
  const rings:Point[]=[];
  for(const p of paths){
    if(p.pts.length<5||distance(p.pts[0],end(p))>.1)continue;
    const at=middle(p.pts[0],p.pts[Math.floor(p.pts.length/2)]),r=distance(at,p.pts[0]);
    if(r<h*.14||r>h*.43||!p.pts.every(pt=>Math.abs(distance(at,pt)-r)<.14*r)||!seen(view,sheet,at))continue;
    rings.push(at);
    if(rings.length>450)return;
  }
  if(rings.length<4)return;
  // Infer the pipe pen by repeated strokes departing from the centre
  // of printed sprinkler heads. The thin leaders are excluded entirely.
  const pens=new Map<number,number>();
  for(const p of paths)if(p.pts.length===2&&p.width>calls[0].pen*1.6&&distance(p.pts[0],end(p))>h*.15&&
    rings.some(t=>distance(p.pts[0],t)<h*.05)){
    pens.set(p.width,1+(pens.get(p.width)??0));
  }
  const pen=[...pens].sort((a,b)=>b[1]-a[1])[0];
  if(!pen||pen[1]<6)return;
  const pipes=paths.filter(p=>Math.abs(p.width-pen[0])<.03);
  if(pipes.length>6500)return;
  const groups=bars(pipes,.15);
  const raw=groups.flat();
  const diagonals=pipes.filter(p=>p.pts.length===2&&Math.min(Math.abs(p.pts[0].x-end(p).x),Math.abs(p.pts[0].y-end(p).y))>h*.1);
  const curved=pipes.filter(p=>p.pts.length>=5&&distance(p.pts[0],end(p))>h*.24);
  const runs:Bar[]=[];
  for(const g of groups){
    let b={...g[0]};
    const save=()=>{if(b.hi-b.lo>h*.49)runs.push(b)};
    for(const next of g.slice(1)){
      const hole=next.lo-b.hi;
      const mid=xy(b,(next.lo+b.hi)*.5);
      // A reducer, a line jump over another main, or a backflow
      // assembly interrupts the centre line but has a visible symbol.
      const reducer=hole<h*.55&&diagonals.some(p=>distance(mid,middle(p.pts[0],end(p)))<h*.18);
      const jump=hole<h*.88&&hole>h*.55&&raw.some(p=>b.vertical!==p.vertical&&offset(p,mid)<hole*.33&&along(p,mid)>p.lo&&along(p,mid)<p.hi);
      const backflow=hole<h*3.4&&calls.some(t=>t.code==='RPZ'&&distance(t.at,mid)<hole*.7)&&
        diagonals.filter(p=>distance(mid,middle(p.pts[0],end(p)))<hole*.5).length>=4;
      if(hole<h*.19||reducer||jump||backflow)b.hi=Math.max(next.hi,b.hi);
      else{save();b={...next}}
    }
    save();
  }
  if(runs.length>500)return;
  const cuts=new Map<Bar,number[]>();
  const fittings=new Map<Bar,Point[]>();
  const transverse=(b:Bar,p:Point)=>Math.min(Math.abs(b.lo-along(b,p)),Math.abs(b.hi-along(b,p)));
  for(const x of runs.filter(b=>!b.vertical))for(const y of runs.filter(b=>b.vertical&&x.source===b.source)){
    const p={x:y.cross,y:x.cross};
    const dx=Math.max(x.lo-p.x,p.x-x.hi),dy=Math.max(y.lo-p.y,p.y-y.hi);
    if(Math.max(dx,dy)>h*.52)continue;
    const elbow=dx>0&&dy>0&&curved.some(q=>{
      const a=q.pts[0],b=end(q);
      return distance(a,p)<h*.55&&distance(b,p)<h*.55&&
        Math.min(offset(x,a)+offset(y,b),offset(y,a)+offset(x,b))<h*.05;
    });
    if(elbow||dx>.18*h&&dy<-h&&calls.some(t=>t.riser&&distance(t.at,p)<h*.48)){
      x.lo=Math.min(x.lo,p.x);x.hi=Math.max(x.hi,p.x);
      y.lo=Math.min(y.lo,p.y);y.hi=Math.max(y.hi,p.y);
    }
    if(dx<-h&&dy<-h){
      const ends=raw.filter(t=>transverse(t,p)<.08&&offset(t,p)<.08);
      // Two drawn stubs, a short symmetrical through-fitting and
      // matching perpendicular flanges distinguish a four-port cross.
      if(!ends.some(e=>!e.vertical&&e.lo<p.x-h*.23)||!ends.some(e=>!e.vertical&&e.hi>p.x+h*.23)||
        !raw.some(e=>e.vertical&&offset(e,p)<.08&&Math.abs((e.lo+e.hi)*.5-p.y)<.08&&e.hi-e.lo>h*.55&&e.hi-e.lo<h)||
        ![-1,1].every(sign=>raw.some(e=>e.vertical&&(e.cross-p.x)*sign>h*.35&&(e.cross-p.x)*sign<h*.57&&
          e.lo<=p.y+.06&&e.hi>=p.y-.06&&e.hi-e.lo>h*.17&&e.hi-e.lo<h*.6)))continue;
      if(!cuts.has(x))cuts.set(x,[]);
      cuts.get(x)!.push(p.x);
      if(!fittings.has(y))fittings.set(y,[]);
      fittings.get(y)!.push(p);
    }
  }
  const edges:Edge[]=[];
  for(const b of runs){
    const values=[b.lo,...(cuts.get(b)??[]).sort((a,b)=>a-b),b.hi];
    for(let i=1;i<values.length;i++){
      const e:Edge=line({...b,lo:values[i-1],hi:values[i]},'riser-'+b.source);
      if(fittings.has(b))e.fittings=fittings.get(b);
      if(!seen(view,sheet,middle(e.a,e.b)))continue;
      edges.push(e);
    }
  }
  const devices:InkEvidence['devices']=[];
  const keep=new Set<Edge>();
  for(const t of calls){
    const hits=edges.filter(e=>gap(e,t.at)<.53*h&&(t.code==='RPZ'?Math.abs(e.a.x-e.b.x)<.05:Math.abs(e.a.y-e.b.y)<.05));
    if(hits.length!==1)continue;
    const e=hits[0],target=projection(e,t.at);
    if(t.riser){
      const bank=edges.find(m=>m!==e&&Math.abs(m.a.x-m.b.x)<.05&&gap(m,t.at)<.55*h&&
        Math.min(gap(m,e.a),gap(m,e.b))<h*.52&&distance(m.a,m.b)>4*h);
      if(!bank)continue;
      // Do not jump between circuits via a shared riser bank.
      bank.group='header';keep.add(bank);
      // A paired flange on both axes at the end of the bank marks
      // its feed elbow. Keep it separate from downstream risers.
      for(const feed of edges){
        if(feed===e||feed.group!==e.group||Math.abs(feed.a.y-feed.b.y)>.05||distance(feed.a,feed.b)<h*3)continue;
        const turn={x:bank.a.x,y:feed.a.y};
        if(near(turn,feed)>h*.32||near(turn,bank)>h*.32||gap(feed,turn)>.09||gap(bank,turn)>.09)continue;
        const flange=raw.filter(t=>offset(t,turn)<.09&&transverse(t,turn)<.08&&t.hi-t.lo>h*.18&&t.hi-t.lo<h*.32);
        if(![true,false].every(v=>[-1,1].every(d=>flange.some(t=>t.vertical===v&&d*(t.hi+t.lo-2*along(t,turn))>0))))continue;
        (distance(turn,feed.a)<distance(turn,feed.b)?feed.a:feed.b).x=turn.x;
        (distance(turn,bank.a)<distance(turn,bank.b)?bank.a:bank.b).y=turn.y;
        feed.group=bank.group;keep.add(feed);
      }
      (Math.abs(e.a.x-bank.a.x)<Math.abs(e.b.x-bank.a.x)?e.a:e.b).x=bank.a.x;
      target.x=bank.a.x;
    }else if(t.code==='FDC'&&near(target,e)<.3*h){
      devices.push({at:target,group:e.group,label:'Prise incendie'});
    }
    (e.tags??=[]).push({x:t.x,y:t.y,target,code:t.code});keep.add(e);
  }
  for(const at of rings){
    const hits=edges.filter(e=>gap(e,at)<h*.036);
    if(hits.length!==1)continue;
    const e=hits[0];
    const dp=tags.find(t=>/^DP$/i.test(t.text)&&distance(t,at)<h*1.85);
    if(dp)(e.tags??=[]).push({x:dp.x,y:dp.y,code:'DP',target:at});
    devices.push({at,group:e.group,label:'Sprinkler'});
  }
  for(const t of tags.filter(t=>/^FHV$/i.test(t.text))){
    const hits=edges.filter(e=>near(t,e)<h*1.95&&distance(e.a,e.b)>h*2&&Math.abs(e.a.x-e.b.x)<.05);
    if(hits.length!==1)continue;
    const e=hits[0],target=projection(e,t);
    const stubs=raw.filter(v=>v.vertical&&offset(v,target)<.12&&transverse(v,target)<h*.35&&v.hi-v.lo>.18*h&&v.hi-v.lo<.32*h);
    const centre=stubs.find(v=>stubs.some(u=>Math.abs(v.hi-u.lo)<.06));
    if(centre)target.y=centre.hi;
    (e.tags??=[]).push({x:t.x,y:t.y,code:'FHV',target});
    devices.push({at:target,group:e.group,label:'Vanne incendie'});
  }
  // Restrict output to the component of a confirmed riser label.
  for(let i=0;i<24;i++){
    const n=keep.size;
    for(const e of edges)if(!keep.has(e)&&[...keep].some(m=>m.group===e.group&&
      Math.min(gap(e,m.a),gap(e,m.b),gap(m,e.a),gap(m,e.b))<.17))keep.add(e);
    if(n===keep.size)break;
  }
  const attached=devices.filter(t=>[...keep].some(e=>e.group===t.group&&gap(e,t.at)<.45));
  if(keep.size<5||keep.size>350||attached.length<3)return;
  return {runs:[...keep],devices:attached};
}
