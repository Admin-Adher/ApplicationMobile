import {readWords} from './plan-letter-shapes';
import {distance,xy,axis,across,foot,len,ends,mid,type Bar,type End,type Text,type Path} from './plan-fine-vectors';
import {inlineWaterCodes} from './plan-vector-codes';
import type {Point} from '../plan-intelligence';
import type {InkEvidence} from '../plan-ink-types';
type Note=Text&{code:string};
type Line=Bar&{tags:(Point&{code:string;target:Point})[];name?:string};
const same=(a:Bar,b:Bar)=>a.ink===b.ink&&Math.abs(a.pen-b.pen)<.03;
const along=(s:Bar,t:Text)=>Math.abs(s.vertical?t.v:t.u)>.99;
const key=(s:Bar)=>[s.ink,s.pen.toFixed(2),s.vertical,s.at.toFixed(1)].join('/');
const between=(s:Bar,n:number)=>n>=s.lo-.15&&n<=s.hi+.15;
const side=(e:End)=>e==='hi'?1:-1;

// Only a closed hourglass symbol permits bridging a valve. A plain gap does
// not provide any evidence that its two sides carry the same service.
function valves(paths:Path[],h:number){
  const out:Point[]=[];
  for(const {p,curves} of paths){
    if(curves||p.length!==5||distance(p[0],p[4])>h*.04)continue;
    const [a,b,c,d]=p;
    const diagonal=(s:Point,t:Point)=>Math.abs(s.x-t.x)>h*.28&&Math.abs(s.y-t.y)>h*.28;
    if(!diagonal(a,b)||!diagonal(c,d)||distance(a,b)>2.8*h||distance(b,c)>2*h)continue;
    if(Math.hypot(a.x+b.x-c.x-d.x,a.y+b.y-c.y-d.y)>.1*h)continue;
    out.push({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
  }
  return out;
}

// Infer repeated interruptions in a single stroke style independently of
// colour or the name of the CAD layer. Offset text is considered later.
function linesFromStrokes(bars:Bar[],paths:Path[],notes:Note[],h:number,drawn:boolean){
  const nearby=bars.filter(b=>len(b)>h*1.25&&b.pen>=h*.032&&b.pen<h*.35);
  if(nearby.length*notes.length>1200000)return [];
  const pens=new Set(nearby.filter(b=>notes.some(t=>along(b,t)&&distance(t,foot(b,t))<t.w/2+h*1.6&&
    (!drawn||Math.abs(across(b,t)-b.at)<h*.18))).map(b=>b.pen.toFixed(2)));
  const body=bars.filter(b=>len(b)>h*.19&&pens.has(b.pen.toFixed(2)));
  const bins=new Map<string,Bar[]>();
  for(const b of body){
    const k=key(b);
    if(!bins.has(k))bins.set(k,[]);
    bins.get(k)!.push(b);
  }
  const valvesAt=valves(paths,h).concat(polygonPorts(paths,h,true));
  const corners=paths.filter(t=>t.p.length>2||distance(t.p[0],t.p[1])<h*1.35);
  const jumps:Point[]=[];
  for(const bin of bins.values()){
    const sorted=bin.sort((a,b)=>a.lo-b.lo);
    for(let i=1;i<sorted.length;i++){
      const n=sorted[i],p=sorted[i-1];
      if(n.lo-p.hi>h*.3&&n.lo-p.hi<h*1.45)jumps.push(xy(p,(p.hi+n.lo)/2));
    }
  }
  const intervals=new Map<string,number>();
  for(const bin of bins.values())for(let j=1;j<bin.length;j++){
    const d=bin[j].lo-bin[j-1].hi;
    if(d<h*.3||d>h*1.62)continue;
    const k=bin[j].pen.toFixed(2)+'/'+Math.round(d*4);
    intervals.set(k,(intervals.get(k)??0)+1);
  }
  const lines:Line[]=[];
  let budget=13000000;
  for(const adjacent of bins.values()){
    const ordered=adjacent.sort((a,b)=>a.lo-b.lo);
    const group:Line[]=[];
    for(const s of ordered){
      const last=group[group.length-1];
      if(last&&s.lo<=last.hi+.14)last.hi=Math.max(last.hi,s.hi);
      else group.push({...s,tags:[]});
    }
    const repeats=group.slice(1).map((s,i)=>s.lo-group[i].hi);
    const repeated=(n:number)=>!drawn&&n>h*.18&&n<h*1.65&&repeats.filter(t=>Math.abs(t-n)<h*.035).length>=2&&
      (intervals.get(group[0].pen.toFixed(2)+'/'+Math.round(n*4))??0)>=4;
    if(group.length>550)continue;
    let prev:Line|undefined;
    for(const b of group){
      const a=prev;
      prev=b;
      if(!a||b.lo-a.hi>h*6){lines.push(b);continue}
      const span=b.lo-a.hi,pt=xy(a,(b.lo+a.hi)*.5);
      const ink=notes.filter(t=>along(a,t)&&Math.abs(across(a,t)-a.at)<h*.11&&
          Math.abs(axis(a,t)-axis(a,pt))<h*.48&&Math.abs(span-t.w)<h*1.1);
      const glyph=ink.length===1?ink[0]:undefined;
      const valve=valvesAt.some(v=>distance(v,pt)<h*.12);
      if((budget-=body.length+corners.length*.08)<0)return [];
      const cross=span<h*1.6&&body.some(t=>t.vertical!==a.vertical&&t.ink===a.ink&&len(t)>h*1.5&&
        Math.abs(t.at-axis(a,pt))<h*.16&&a.at>t.lo+h*.2&&a.at<t.hi-h*.2);
      const crossingPair=!drawn&&span<h*1.5&&[-1,1].every(d=>body.some(t=>t.vertical!==a.vertical&&t.ink===a.ink&&
        Math.abs(t.at-axis(a,pt))<h*.11&&Math.min(Math.abs(t.hi-a.at),Math.abs(t.lo-a.at))<h*.12&&
        (axis(t,mid(t))-a.at)*d>h*.52));
      const insert=span<h*1.6&&bars.some(t=>t.vertical===a.vertical&&t.ink===a.ink&&Math.abs(t.at-a.at)<.12&&
        t.lo>=a.hi-.24&&t.hi<=b.lo+.24&&len(t)>span*.75);
      const twin=span<h*1.5&&jumps.filter(q=>distance(q,pt)<h*.095).length===2&&
        body.some(t=>t.vertical!==a.vertical&&Math.abs(t.at-axis(a,pt))<h*.09&&Math.abs(distance(foot(t,pt),pt)-span/2)<h*.14);
      const symbol=span<h*1.45&&corners.some(q=>q.curves>=3&&q.ink===a.ink&&
        q.p.every(v=>distance(v,pt)<h*.72)&&q.p.some(v=>distance(v,pt)>h*.24));
      if(glyph||repeated(span)||valve||cross||insert||twin||symbol||crossingPair){
        a.hi=b.hi;prev=a;
        if(glyph)a.tags.push({x:glyph.x,y:glyph.y,code:glyph.code,target:foot(a,glyph)});
      }else lines.push(b);
    }
  }
  return lines.filter(s=>len(s)>h*.79||s.tags.length>0);
}

function parallel(lines:Line[],notes:Note[],paths:Path[],h:number){
  let cost=650000;
  for(const t of notes){
    if(lines.some(l=>l.tags.some(n=>distance(n,t)<.1)))continue;
    const choices=lines.filter(s=>along(s,t)&&len(s)>t.w*.64&&between(s,axis(s,t))&&
      Math.abs(across(s,t)-s.at)<h*1.32).sort((a,b)=>distance(t,foot(a,t))-distance(t,foot(b,t)));
    if(choices.length){
      if(choices.length>1&&distance(t,foot(choices[1],t))-distance(t,foot(choices[0],t))<h*.34)continue;
      const s=choices[0];s.tags.push({x:t.x,y:t.y,code:t.code,target:foot(s,t)});continue;
    }
    const hits=new Map<Line,Point>();
    for(const l of paths){
      if(l.p.length!==2||l.pen>h*.13)continue;
      for(const [a,b]of [[l.p[0],l.p[1]],[l.p[1],l.p[0]]]){
        if(distance(t,a)>t.w*.56+h*.55||distance(t,b)<h*1.8||distance(t,b)>h*16)continue;
        if((cost-=lines.length)<0)return;
        for(const s of lines){
          if(s.pen<l.pen*1.4||distance(b,foot(s,b))>h*.92||
            Math.abs(across(s,b)-across(s,a))<distance(a,b)*.45)continue;
          hits.set(s,foot(s,b));
        }
      }
    }
    if(hits.size===1)for(const [s,target]of hits)s.tags.push({x:t.x,y:t.y,code:t.code,target});
  }
}

function polygonPorts(paths:Path[],h:number,closed=false){
  const pts:Point[]=[];
  // Open semicircles in stroke fonts are sometimes written one chord per
  // operation. A chain must trace a circular arc around a common centre.
  for(let i=0;i<paths.length;i++){
    if(paths[i].p.length!==2||distance(paths[i].p[0],paths[i].p[1])>h*.5)continue;
    const chain=paths[i].p.slice();
    for(let n=i+1;n<Math.min(i+22,paths.length);n++){
      const v=paths[n].p;if(v.length!==2||distance(v[0],v[1])>h*.5)break;
      if(distance(chain[0],v[1])<.09)chain.unshift(v[0]);
      else if(distance(chain[chain.length-1],v[0])<.09)chain.push(v[1]);
      else break;
    }
    if(chain.length<7)continue;
    const [a,b,c]=[chain[0],chain[chain.length>>2],chain[chain.length>>1]];
    const u=b.x-a.x,v=b.y-a.y,x=c.x-a.x,y=c.y-a.y,d=2*(u*y-v*x);
    if(Math.abs(d)<.15)continue;
    const ax=a.x+((u*u+v*v)*y-(x*x+y*y)*v)/d;
    const ay=a.y+((x*x+y*y)*u-(u*u+v*v)*x)/d;
    const at={x:ax,y:ay},r=distance(at,chain[0]);
    if((distance(chain[0],chain[chain.length-1])<r*.57)===closed&&r>h*.28&&r<h*1.15&&chain.every(p=>Math.abs(distance(at,p)-r)<r*.17)&&
       chain.reduce((d,p,j)=>j?d+distance(chain[j-1],p):0,0)>r*3.6){if(!pts.some(p=>distance(p,at)<h*.08))pts.push(at);i+=chain.length-2}
  }
  return pts;
}
export function pipeStyles(bars:Bar[],paths:Path[],labels:Note[],ports:Point[],service:(code:string)=>string|undefined,visible:(p:Point)=>boolean):InkEvidence|undefined{
  const outline=inlineWaterCodes(paths);
  if(outline.length<2&&labels.length<2&&paths.length>8){
    const words=readWords(paths,['CW','HW','HWR','EFS','ECS','EFD','ECD','DCW','DHW']);
    for(const t of words){
      if(!service(t.text)||!visible(t)||outline.some(n=>distance(t,n)<t.h))continue;
      outline.push({...t,code:t.text});
    }
  }
  const drawn=outline.length>=2;
  const notes=drawn?outline:labels.filter(t=>/\d/.test(t.text));
  if(notes.length<2||notes.length>240)return;
  const h=notes.map(t=>t.h).sort((a,b)=>a-b)[notes.length>>1];
  const lines=linesFromStrokes(bars,paths,notes,h,drawn);
  if(lines.length>1000||lines.length<2)return;
  parallel(lines,notes,paths,h);
  const seeds=lines.filter(t=>t.tags.length>0);
  if(seeds.length<2)return;
  const rows=lines.filter(t=>seeds.some(s=>same(s,t))&&
    [.1,.25,.5,.75,.9].filter(f=>visible(xy(t,t.lo+len(t)*f))).length>=2);
  const arcs=ports.concat(polygonPorts(paths,h));
  const graph=new Map<Line,Line[]>();
  const pairs:{s:Line;t:Line;end:End;k?:End}[]=[];
  for(const s of rows){
    graph.set(s,[]);
    for(const end of ends){
      const options:typeof pairs=[];
      for(const t of rows){
        if(t.vertical===s.vertical||!same(s,t))continue;
        const gap=(t.at-s[end])*side(end);
        if(gap<-.15||gap>h*.81)continue;
        if(Math.abs(gap)<.15&&between(t,s.at)){options.push({s,t,end});continue}
        const k=Math.abs(s.at-t.lo)<Math.abs(s.at-t.hi)?'lo':'hi';
        if(gap<h*.12||Math.abs((s.at-t[k])*side(k)-gap)>.23)continue;
        const at=xy(s,s[end]),to=xy(t,t[k]);
        if(paths.some(l=>l.p.length>=2&&Math.abs(s.pen-l.pen)<.04&&
          l.p.some(q=>distance(q,at)<.12)&&l.p.some(q=>distance(q,to)<gap*1.26)))options.push({s,t,end,k});
      }
      if(options.length===1)pairs.push(options[0]);
    }
  }
  for(const {s,t} of pairs){graph.get(s)!.push(t);graph.get(t)!.push(s)}
  // Direct evidence wins. In a disputed component stop propagation at
  // the change of service. Never connect two ports across that boundary.
  for(const s of rows){
    const names=new Set(s.tags.map(t=>service(t.code)));
    if(names.size===1)s.name=[...names][0];
  }
  for(let depth=0;depth<16;depth++){
    const update=new Map<Line,string>();
    for(const s of rows){
      if(s.name||s.tags.length)continue;
      const names=new Set(graph.get(s)!.map(t=>t.name).filter(n=>n&&!/Bouclage|retour/.test(n)));
      if(names.size===1)update.set(s,[...names][0]!);
    }
    if(!update.size)break;
    for(const [s,label]of update)s.name=label;
  }
  for(const {s,t,end,k}of pairs){
    if(!s.name||s.name!==t.name)continue;
    s[end]=t.at;if(k)t[k]=s.at;
  }
  const group=(s:Line)=>'supply/'+s.ink+'/'+s.name+'/'+s.pen.toFixed(2);
  const devices:InkEvidence['devices']=[];
  const selected=rows.filter(s=>s.name);
  for(const s of selected){
    if(!s.name||/Bouclage|retour/.test(s.name))continue;
    for(const k of ends){
      const p=xy(s,s[k]);
      if(selected.some(t=>t!==s&&distance(p,foot(t,p))<.2))continue;
      const choices=arcs.filter(q=>Math.abs(across(s,q)-s.at)<h*.09&&
         (axis(s,q)-s[k])*side(k)>=-.24&&distance(q,p)<h*.82&&visible(q));
      if(choices.length!==1)continue;
      s[k]=axis(s,choices[0]);devices.push({at:xy(s,s[k]),label:'Raccord terminal',group:group(s)});
    }
  }
  const runs=selected.map(t=>({a:xy(t,t.lo),b:xy(t,t.hi),service:t.name!,tags:t.tags,group:group(t)}));
  if(runs.length>300||runs.filter(s=>s.tags.length).length<2)return;
  return {runs,devices};
}
