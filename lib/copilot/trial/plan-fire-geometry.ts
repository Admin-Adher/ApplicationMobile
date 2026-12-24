import {distance,middle,type Path,type View} from './plan-fire-ink-paths';
import type {SheetPixels} from '../plan-extract-raster';
import type {InkEvidence,InkRun} from '../plan-ink-types';
import type {Point} from '../plan-intelligence';

type Text=Point&{h:number;w:number;u:number;v:number;text:string};
type Stroke={a:Point;b:Point};
type Mark=Point&{h:number;u:number;v:number;code:string};
type Head={at:Point;r:number;pen:number;cross:boolean};
type Line=Stroke&{marks:(Point&{code:string;target?:Point})[]};
const service='Réseau incendie';
const len=(s:Stroke)=>distance(s.a,s.b);
const dot=(a:Point,b:Point)=>a.x*b.x+a.y*b.y;
const diff=(a:Point,b:Point)=>({x:a.x-b.x,y:a.y-b.y});
const direction=({a,b}:Stroke)=>({x:(b.x-a.x)/distance(a,b),y:(b.y-a.y)/distance(a,b)});
const offset=(p:Point,d:Point,s:number)=>({x:p.x+d.x*s,y:p.y+d.y*s});
const axis=(m:Mark)=>({x:m.u,y:m.v});
const radial=(p:Point,s:Stroke)=>Math.min(distance(p,s.a),distance(p,s.b));
function foot(p:Point,s:Stroke){
  const u=direction(s);
  return offset(s.a,u,Math.min(len(s),Math.max(0,dot(diff(p,s.a),u))));
}
const gap=(p:Point,s:Stroke)=>distance(p,foot(p,s));
const span=(l:Line)=>[l.a,l.b];

// Stroke fonts may print a single capital in several paths. Use the stem
// of the second letter to establish a local writing frame, then verify the
// S bends and the adjacent K arms or P bowl without assuming a CAD font ID.
export function strokeCodes(paths:Path[]):Mark[]{
  const out:Mark[]=[];
  for(let i=1;i<paths.length-1;i++){
    const stem=paths[i],s=paths[i-1],arm=paths[i+1];
    if(stem.pts.length!==2||s.oval||s.pts.length<9||arm.oval||arm.pts.length<3||
      s.source!==stem.source||arm.source!==stem.source)continue;
    const a=stem.pts[0],b=stem.pts[1],h=distance(a,b);
    if(!(h>1.5&&h<30)||stem.width>h*.25)continue;
    const origin=middle(a,b);
    for(const sign of [1,-1]){
      const down={x:sign*(b.x-a.x)/h,y:sign*(b.y-a.y)/h};
      const right={x:down.y,y:-down.x};
      const project=(p:Point)=>({x:dot(diff(p,origin),right)/h,y:dot(diff(p,origin),down)/h});
      const arc=s.pts.map(project);
      if(arc.some(p=>p.x< -1.5||p.x>.06||Math.abs(p.y)>.71))continue;
      const left=Math.min(...arc.map(t=>t.x)),rightmost=Math.max(...arc.map(t=>t.x));
      if(left>-.65||rightmost<-.55||rightmost-left<.38)continue;
      const mid=(left+rightmost)/2,edge=(rightmost-left)*.21;
      const has=(x:number,y:number)=>arc.some(p=>(p.x-mid)*x>edge&&Math.abs(p.y-y)<.21);
      // A slant, a C, and a digit 5 lack one of these opposing lobes.
      if(!has(-1,-.28)||!has(1,.28)||!has(-1,.38)||!has(1,-.38)||
        !arc.some(p=>Math.abs(p.x-mid)<.23&&Math.abs(p.y)<.2))continue;
      const pts=arm.pts.map(project);
      if(pts.some(p=>p.x<-.2||p.x>1.4||Math.abs(p.y)>.65))continue;
      const far=Math.max(...pts.map(t=>t.x));
      if(far<.36||!pts.some(p=>Math.abs(p.x)<.22&&Math.abs(p.y)<.19))continue;
      const k=pts.some(p=>p.x>far*.7&&p.y>.34)&&pts.some(p=>p.x>far*.7&&p.y<-.34);
      const bowl=pts.length>=5&&pts.every(p=>p.y<.14)&&pts.some(p=>p.x<.22&&p.y<-.28)&&
        pts.some(p=>p.x>far*.8&&p.y<-.11);
      if(k||bowl){
        const centre=offset(origin,right,(left+far)*h/2);
        out.push({...centre,code:k?'SK':'SP',h,u:right.x,v:right.y});
        break;
      }
    }
  }
  return out;
}

// Infer a common drawing pen from repeating head symbols. A plain circle
// is not sufficient. Require a centred bar or two crossing diameters.
function symbols(paths:Path[]){
  const heads:Head[]=[],skip=new Set<Path>(),circles:{at:Point;r:number}[]=[];
  for(let i=0;i<paths.length;i++){
    const p=paths[i];if(!p.oval||p.elbow)continue;
    const at=middle(p.pts[0],p.pts[2]),r=distance(at,p.pts[0]);
    if(r<1.2||r>11||Math.abs(distance(at,p.pts[1])-r)>r*.05)continue;
    const bars=paths.slice(Math.max(0,i-3),i+4).filter(q=>q.pts.length===2&&
      distance(middle(q.pts[0],q.pts[1]),at)<.12*r&&
      q.pts.every(pt=>Math.abs(distance(pt,at)-r)<.29*r));
    if(!bars.length){circles.push({at,r});continue;}
    if(bars.length>2)continue;
    const cross=bars.length===2;
    if(cross&&Math.abs(dot(diff(bars[0].pts[0],at),diff(bars[1].pts[0],at)))>r*r*.2)continue;
    if(!cross&&Math.abs(bars[0].width-p.width)>p.width*.2)continue;
    heads.push({at,r,pen:p.width,cross});
    for(const bar of bars)skip.add(bar);
  }
  return {heads,skip,circles};
}
function inline(m:Mark,e:Stroke){
  return Math.abs(dot(axis(m),direction(e)))>.995&&gap(m,e)<.25*m.h&&
    len(e)>2.6*m.h;
}
function repeatedLines(paths:Path[],marks:(Mark&{w:number})[],visible:(p:Point)=>boolean){
  const runs:InkRun[]=[];
  if(marks.length<2||marks.length>150||paths.length*marks.length>1e6)return runs;
  const fragments:({path:Path}&Stroke)[]=[];
  const printed=new Set<Mark>();
  for(const p of paths){
    if(p.pts.length!==2||p.oval)continue;
    const seg={a:p.pts[0],b:p.pts[1]};
    if(len(seg)<1.5)continue;
    fragments.push({path:p,...seg});
    const hits=marks.filter(t=>inline(t,seg)&&radial(t,seg)>t.h*.8);
    if(hits.length<2||!hits.every(t=>t.code===hits[0].code&&Math.abs(t.h-hits[0].h)<t.h*.2))continue;
    const m=hits[0];
    if(!hits.some(t=>distance(t,m)>m.h*2.7)||p.width<m.h*.016||p.width>m.h*.3)continue;
    // A long thin line from the architectural background can almost
    // coincide with the label. Require supporting ink between the words.
    if(!visible(middle(seg.a,seg.b))||!visible(seg.a)||!visible(seg.b))continue;
    const tags=hits.map(t=>({x:t.x,y:t.y,code:t.code}));
    for(const t of hits)printed.add(t);
    runs.push({...seg,service,group:'inline-fire/'+runs.length,tags});
  }
  // Other exports actually stop the stroke around each printed word.
  // Joining demands two flanking ends per word and a shared middle stroke.
  const breaks=new Map<Path,{mark:Mark;next:Path}>();
  for(const t of marks){
    if(printed.has(t)||t.w<.4*t.h||t.w>4*t.h)continue;
    const u=axis(t),v={x:-u.y,y:u.x};
    const near=fragments.filter(e=>e.path.width>=.016*t.h&&e.path.width<=.3*t.h&&
      len(e)>t.h*.8&&radial(t,e)<t.w/2+t.h*.6&&Math.abs(dot(u,direction(e)))>.998&&
      [e.a,e.b].every(q=>Math.abs(dot(v,diff(q,t)))<.22*t.h));
    if(near.length!==2)continue;
    const a=near.find(e=>[e.a,e.b].every(q=>dot(u,diff(q,t))<-.42*t.w));
    const b=near.find(e=>[e.a,e.b].every(q=>dot(u,diff(q,t))>.42*t.w));
    if(!a||!b||a.path.source!==b.path.source||Math.abs(a.path.width-b.path.width)>.05*a.path.width)continue;
    if(Math.abs(dot(v,diff(a.a,b.a)))>.06*t.h||!visible(middle(a.a,a.b))||!visible(middle(b.a,b.b)))continue;
    breaks.set(a.path,{mark:t,next:b.path});
  }
  const tails=new Set([...breaks.values()].map(q=>q.next));
  for(const [first,entry]of breaks){
    if(tails.has(first))continue;
    const u=axis(entry.mark),tags:Mark[]=[];
    let next=first;
    while(breaks.has(next)&&tags.length<12){
      const step=breaks.get(next)!;
      if(step.mark.code!==entry.mark.code||dot(axis(step.mark),u)<.998)break;
      tags.push(step.mark);next=step.next;
    }
    if(tags.length<2)continue;
    const points=first.pts.concat(next.pts).sort((a,b)=>dot(u,diff(a,b)));
    const a=points[0],b=points[points.length-1];
    if(!tags.every(t=>inline(t,{a,b})))continue;
    runs.push({a,b,service,group:'inline-fire/'+runs.length,tags:tags.map(({x,y,code})=>({x,y,code}))});
  }
  return runs;
}

// Only these explicitly drawn symbols can mask a short gap along the
// centreline. A diamond needs two opposite tips and the valve must
// have both diagonals. Never join arbitrary nearby line ends.
function fitting(pts:Point[],a:Point,b:Point){
  const n=distance(a,b);
  if(n<1.6||n>25)return false;
  const near=(p:Point,q:Point)=>distance(p,q)<.08*n;
  const u=direction({a,b}),v={x:-u.y,y:u.x};
  if(pts.length===5&&near(pts[0],pts[4])){
    const k=pts.slice(0,4).findIndex(p=>near(p,a));
    if(k===-1||!near(pts[(k+2)%4],b))return false;
    const c=pts[(k+1)%4],d=pts[(k+3)%4];
    return near(middle(c,d),middle(a,b))&&Math.abs(dot(diff(c,d),u))<.12*n&&
      distance(c,d)>.6*n&&distance(c,d)<2.5*n;
  }
  if(pts.length!==4)return false;
  const [p,q,r,s]=pts;
  const ends=[middle(p,s),middle(q,r)];
  if(!ends.some(e=>near(e,a))||!ends.some(e=>near(e,b)))return false;
  return near(middle(p,q),middle(a,b))&&near(middle(r,s),middle(a,b))&&
    distance(q,r)>n*.35&&distance(q,r)<n*1.6&&Math.abs(dot(diff(q,r),v))>.9*distance(q,r);
}
function unify(lines:Line[],heads:Head[],valves:Path[],marks:Mark[]){
  const removed=new Set<Line>();
  const masks=marks.filter(t=>t.code==='SK');
  for(const a of lines){
    if(removed.has(a))continue;
    const u=direction(a);
    for(const b of lines){
      if(a===b||removed.has(b)||Math.abs(dot(u,direction(b)))<.9994)continue;
      const v={x:-u.y,y:u.x};
      if(span(b).some(t=>Math.abs(dot(diff(t,a.a),v))>.28))continue;
      const ordered=span(a).concat(span(b)).sort((m,n)=>dot(diff(m,n),u));
      const [m,x,y,n]=ordered,d=distance(x,y);
      const gap=len(a)+len(b)<distance(m,n)-.28;
      if(gap){
        if(d>22)continue;
        if(!heads.some(h=>h.cross&&distance(h.at,middle(x,y))<h.r*.1&&Math.abs(d-2*h.r)<.15*h.r)&&
          !valves.some(f=>fitting(f.pts,x,y))&&
          !masks.some(t=>d>.5*t.h&&d<.82*t.h&&Math.abs(dot(axis(t),u))>.99&&
            Math.abs(dot(v,diff(t,x)))<t.h*.14&&
            Math.abs(distance(t,middle(x,y))/t.h-2.08)<.23))continue;
      }
      a.a=m;a.b=n;removed.add(b);
    }
  }
  return lines.filter(t=>!removed.has(t));
}

export function geometricFire(view:View,paths:Path[],sheet:SheetPixels,tags:Text[],budget=65000):InkEvidence|undefined {
  if(paths.length<1||paths.length>50000||!view.width||!view.height)return;
  const visible=(p:Point)=>{
    const x=Math.floor(p.x*sheet.width/view.width),y=Math.floor(p.y*sheet.height/view.height);
    for(let b=Math.max(0,y-1);b<=Math.min(y+1,sheet.height-1);b++)for(let a=Math.max(0,x-1);a<=Math.min(x+1,sheet.width-1);a++){
      const c=sheet.pixels[b*sheet.width+a];
      if(c>>>24&&(c&255)+(c>>>8&255)+(c>>>16&255)<3*220)return true;
    }
    return false;
  };
  const labels=tags.map(t=>({...t,code:t.text.toUpperCase().replace(/\./g,'').trim()}))
    .filter(t=>/^(FL|FIRE|SK|SP|SPR|SPRINKLER|RIA)$/.test(t.code)&&t.h>1);
  if(budget<520)return;
  const runs=repeatedLines(paths,labels.filter(t=>t.code==='FL'||t.code==='RIA'),visible);
  if(runs.length>Math.min(120,budget/520))return;
  const out:InkEvidence={runs,devices:[]};
  const finish=()=>out.runs.length?out:undefined;
  const marks:Mark[]=[...strokeCodes(paths),...labels].filter(t=>/^(SK|SP|SPR)$/.test(t.code));
  if(marks.length<2||marks.length>180)return finish();
  const {heads,skip,circles}=symbols(paths);
  if(heads.length<3||heads.length>1500||circles.length>1500)return finish();
  const seed=heads.filter(h=>!h.cross);
  if(seed.length<3)return finish();
  const bins=new Map<string,Head[]>();
  for(const h of seed){
    const key=Math.round(h.pen*20)+'/'+Math.round(h.r*2);
    if(!bins.has(key))bins.set(key,[]);
    bins.get(key)!.push(h);
  }
  const main=[...bins.values()].sort((a,b)=>b.length-a.length)[0];
  const {r,pen}=main[0];
  if(main.length<3||!pen||pen>r*.7)return finish();
  const targets=heads.filter(h=>Math.abs(h.r-r)<r*.13&&(h.cross||Math.abs(h.pen-pen)<pen*.1));
  const raw:Line[]=[],valves:Path[]=[],leaders:Path[]=[];
  for(const p of paths){
    if(skip.has(p)||p.oval)continue;
    const pts=p.pts;
    if(pts.length===3&&p.width<pen&&Math.abs(pts[0].x-pts[1].x)>r&&Math.abs(pts[0].y-pts[1].y)>r)leaders.push(p);
    if((pts.length===4||pts.length===5)&&p.width>=.48*pen&&p.width<=1.2*pen&&
      pts.every(q=>distance(q,pts[0])<r*5)&&distance(pts[0],pts[1])>r&&
      Math.min(Math.abs(pts[0].x-pts[1].x),Math.abs(pts[0].y-pts[1].y))>.4*r)valves.push(p);
    if(Math.abs(p.width-pen)>pen*.06||pts.length>16)continue;

    for(let j=1;j<pts.length;j++){
      const a=pts[j-1],b=pts[j],size=distance(a,b);
      if(size<r*1.23||Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))>size*.014)continue;
      // Components small enough to describe a valve aren't extra pipes.
      if(pts.length>2&&size<r*2.7&&pts.every(q=>distance(q,a)<r*4))continue;
      raw.push({a,b,marks:[]});
    }
  }
  if(!raw.length||raw.length>1150||valves.length>300||leaders.length>3400)return finish();
  // Two passes allow successive fittings to be traversed in either order.
  const lines=unify(unify(raw,targets,valves,marks),targets,valves,marks);
  for(const t of marks){
    const under=lines.filter(e=>inline(t,e));
    if(under.length===1){
      under[0].marks.push({x:t.x,y:t.y,code:t.code});
      continue;
    }
    // A riser code sits on the shoulder of a leader. Project the leader
    // through its arrowhead to a small ring touching exactly one pipe.
    if(t.code!=='SP'||under.length)continue;
    const u=axis(t),v={x:-t.v,y:t.u};
    const shoulders=leaders.filter(({pts:[a,b,c]})=>{
      const delta=diff(t,c);
      return Math.abs(dot(delta,v))<.35*t.h&&dot(delta,u)>t.h*.65&&dot(delta,u)<t.h*4.8&&
        dot(diff(c,b),u)>t.h*.3&&Math.abs(dot(diff(c,b),v))<.1*t.h&&distance(a,b)>2*t.h;
    });
    if(shoulders.length!==1)continue;
    const [tip,base]=shoulders[0].pts;
    const d=direction({a:base,b:tip});
    const ring=circles.filter(q=>q.r>t.h*.22&&q.r<t.h*1.4&&distance(q.at,tip)<t.h*3.2&&
      gap(q.at,{a:tip,b:offset(tip,d,t.h*3.2)})<q.r*.85);
    if(ring.length!==1)continue;
    const pts=lines.filter(e=>Math.abs(radial(ring[0].at,e)-ring[0].r)<ring[0].r*.19);
    if(pts.length===1)pts[0].marks.push({x:t.x,y:t.y,code:t.code,target:foot(ring[0].at,pts[0])});
  }
  const used=new Set<Line>();
  type Pipe={e:Line;group:string;depth:number;ends:InkEvidence['devices']};
  const ordered:Pipe[]=[];

  for(const initial of lines){
    if(!initial.marks.length||used.has(initial))continue;
    const group='sprinkler-circuit/'+ordered.length;
    const part=[initial];used.add(initial);
    const adjacent=new Map<Line,Line[]>();
    const touch=(a:Line,b:Line)=>{
      if(!adjacent.has(a))adjacent.set(a,[]);
      adjacent.get(a)!.push(b);
    };
    for(const a of part){
      for(const b of lines){
        if(a===b)continue;
        const endpoint=span(a).some(p=>radial(p,b)<.46);
        const tee=Math.abs(dot(direction(a),direction(b)))<.05&&
          (span(a).some(p=>gap(p,b)<.46)||span(b).some(p=>gap(p,a)<.46));
        if(endpoint||tee){
          touch(a,b);if(!used.has(b)){part.push(b);used.add(b);}
        }
      }
    }
    const queue=part.filter(e=>e.marks.length>0);
    const pipes=new Map<Line,Pipe>(queue.map(e=>[e,{e,group,depth:0,ends:[]}]));
    for(const a of queue){
      for(const b of adjacent.get(a)??[])if(!pipes.has(b)){
        pipes.set(b,{e:b,group,depth:pipes.get(a)!.depth+1,ends:[]});queue.push(b);
      }
    }
    let count=0;
    for(const h of targets){
      if(!visible(h.at))continue;
      const candidates=part.filter(e=>gap(h.at,e)<h.r*1.11);
      if(candidates.length!==1)continue;
      const e=candidates[0],port=foot(h.at,e),sep=distance(port,h.at);
      if(sep>h.r*.15&&Math.abs(sep-h.r)>h.r*.12)continue;
      if(sep>h.r*.15&&Math.abs(dot(diff(port,h.at),direction(e)))<.95*sep)continue;
      pipes.get(e)!.ends.push({at:h.at,port,radius:h.r,label:'Sprinkler',group});count++;
    }
    if(count>=2)ordered.push(...pipes.values());
  }
  // Budget the drawing, its physical connections and its terminal links
  // together. Keep the labelled trunks first, then accessible outlets.
  let room=budget-400-runs.length*520,links=0;
  ordered.sort((a,b)=>a.depth-b.depth||b.ends.length-a.ends.length||len(a.e)-len(b.e));
  for(const {e,group,ends} of ordered){
    const cost=325+e.marks.length*142+ends.length*240;
    links+=1+ends.length;
    if(cost>room||links>280)break;
    room-=cost;
    out.runs.push({a:e.a,b:e.b,service,group,...(e.marks.length?{tags:e.marks}:{})});
    out.devices.push(...ends);
  }
  return finish();
}
