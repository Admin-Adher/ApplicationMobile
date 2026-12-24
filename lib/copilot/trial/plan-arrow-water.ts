import type {Point} from '../plan-intelligence';
import type {InkEvidence} from '../plan-ink-types';
import type {Operators} from '../plan-extract-vector';
import type {SheetPixels} from '../plan-extract-raster';
import type {SheetKey} from './plan-pipe-key';
import {finePaths,distance,foot,xy,len,ends,type View,type Path,type Bar} from './plan-fine-vectors';

type Size = Point & {stroke:Point;code:string;h:number;span:number;pen:number;ink:string};
type Leader = Size & {target:Point};
type Pipe = Bar & {marks:Leader[];name?:string};
const midpoint=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const services=new Map([['CW','Eau froide'],['HW','Eau chaude'],['HWR','Bouclage ECS']]);

// Some single-stroke CAD fonts draw W with an inverted V and two separate
// stems. Work in the baseline frame, including on rotated pages. Require
// the paired inch ticks and a size immediately before the service code.
export function penSizes(paths:Path[]):Size[]{
  const out:Size[]=[];
  for(let i=4;i<paths.length-2;i++){
    const {p,pen,ink,curves}=paths[i];
    if(curves||p.length!==3||paths[i+1].p.length!==2||paths[i+2].p.length!==2)continue;
    const [a,b,c]=p,w=distance(a,c);
    if(w<1.6||w>30||Math.abs(distance(a,b)-distance(b,c))>.17*w)continue;
    const u=(c.x-a.x)/w,v=(c.y-a.y)/w;
    const x=(t:Point)=>((t.x-a.x)*u+(t.y-a.y)*v)/w;
    const y=(t:Point)=>((t.y-a.y)*u-(t.x-a.x)*v)/w;
    if(y(b)>-.39||y(b)<-1.42)continue;
    const stems=[paths[i+1].p,paths[i+2].p].sort((a,b)=>x(a[0])-x(b[0]));
    const h=-Math.min(...stems[0].map(y));
    if(h<.68||h>2||w*h>32||w*h<2||Math.abs(y(b)/h+.68)>.26)continue;
    const same=(t:Path)=>t.ink===ink&&Math.abs(t.pen-pen)<.04&&!t.curves;
    const upright=(p:Point[])=>p.length===2&&Math.abs(x(p[0])-x(p[1]))<.13&&
      Math.abs(Math.max(...p.map(y)))<h*.17&&Math.abs(Math.min(...p.map(y))+h)<h*.17;
    if(!stems.every(upright)||Math.abs(x(stems[0][0]))>.17||Math.abs(x(stems[1][0])-1)>.17)continue;
    let start=i-1,right=1,code='';
    const prev=paths[start].p;
    const leftOf=(p:Point[])=>Math.min(...p.map(x)),rightOf=(p:Point[])=>Math.max(...p.map(x));
    if(prev.length>=5){
      const l=leftOf(prev),r=rightOf(prev);
      if(r>0||r<-.62||r-l<.4||r-l>1.5||Math.abs(Math.min(...prev.map(y))+h)>.22*h||Math.abs(Math.max(...prev.map(y)))>.16*h||
        [prev[0],prev[prev.length-1]].some(q=>r-x(q)>.28)||Math.abs(y(prev[0])-y(prev[prev.length-1]))<.34*h||
        !prev.some(q=>x(q)<l+.17&&Math.abs(y(q)+h/2)<h*.26))continue;
      code='CW';
    }else{
      start=i-3;if(start<3)continue;
      const parts=paths.slice(start,i).map(t=>t.p),legs=parts.filter(upright).sort((a,b)=>x(a[0])-x(b[0]));
      const beam=parts.find(t=>t.length===2&&t.every(q=>Math.abs(y(q)+h/2)<h*.16));
      if(!beam||legs.length!==2||rightOf(beam)>.03||rightOf(beam)<-.64||rightOf(beam)-leftOf(beam)<.36||
         Math.abs(x(legs[0][0])-leftOf(beam))>.19||Math.abs(x(legs[1][0])-rightOf(beam))>.19)continue;
      code='HW';
      const stem=paths[i+3]?.p,loop=paths[i+4]?.p;
      if(stem&&upright(stem)&&x(stem[0])>1&&x(stem[0])<1.55){
        if(!loop||loop.length<6||!same(paths[i+3])||!same(paths[i+4])||Math.abs(x(stem[0])-leftOf(loop))>.18||
           rightOf(loop)-leftOf(loop)<.4||rightOf(loop)>2.8||Math.abs(y(loop[0])+h)>.2*h||
           Math.abs(y(loop[loop.length-1]))>.2*h||!loop.slice(2,-1).some(q=>Math.abs(x(q)-x(stem[0]))<.32&&Math.abs(y(q)+h*.5)<.2*h))continue;
        code='HWR';right=rightOf(loop);
      }
    }
    const l=leftOf(paths[start].p),ticks=paths.slice(start-2,start);
    if(!paths.slice(start-2,i+3).every(same)||ticks.length!==2||!ticks.every(t=>t.p.length===2&&Math.abs(x(t.p[0])-x(t.p[1]))<.1&&
      leftOf(t.p)>l-1.7&&rightOf(t.p)<l&&Math.abs(Math.min(...t.p.map(y))+h)<.22*h&&
      Math.abs(Math.max(...t.p.map(y))+.68*h)<.2*h))continue;
    const gap=Math.abs(x(ticks[0].p[0])-x(ticks[1].p[0]));
    if(gap<.08||gap>.5)continue;
    let left=Math.min(...ticks.map(t=>leftOf(t.p)));
    const prefix=left;
    for(let n=start-3;n>=0&&n>=start-17;n--){
      const t=paths[n],lo=leftOf(t.p),hi=rightOf(t.p);
      if(!same(t)||hi>l||left-hi>h*.87||lo<l-7*h||hi-lo>1.32*h||!t.p.every(q=>y(q)>-h*1.42&&y(q)<h*.45))break;
      left=Math.min(left,lo);
    }
    if(prefix-left<.24*h)continue;
    const centre=(left+right)*w/2;
    out.push({stroke:b,x:a.x+u*centre+v*h*w/2,y:a.y+v*centre-u*h*w/2,code,h:h*w,span:(right-left)*w,pen,ink});
    if(out.length>250)return [];
  }
  return out;
}

function callouts(sizes:Size[],heads:Point[][],paths:Path[],visible:(p:Point)=>boolean){
  const out:Leader[]=[];
  // Index only the ends of candidate leaders, not every text stroke.
  const byCell=new Map<string,{p:Point[];pen:number;ink:string}[]>();
  const cell=(x:number,y:number)=>[Math.floor(x/4),Math.floor(y/4)].join(',');
  for(const s of paths){
    if(s.curves||s.p.length<2||s.p.length>4||distance(s.p[0],s.p[1])<1.6)continue;
    for(const p of [s.p,s.p.slice().reverse()]){
      const k=cell(p[0].x,p[0].y);
      if(!byCell.has(k))byCell.set(k,[]);
      byCell.get(k)!.push({p,pen:s.pen,ink:s.ink});
    }
  }
  let budget=180000;
  for(const head of heads){
    // Use the narrow isosceles triangle's altitude, irrespective of how
    // the exporter ordered its three vertices.
    const tip=head.find((q,i)=>distance(head[(i+1)%3],head[(i+2)%3])<distance(q,head[(i+1)%3])*.55);
    if(!tip)continue;
    const [a,b]=head.filter(t=>t!==tip),base=midpoint(a,b);
    const d=distance(tip,base),width=distance(a,b);
    if(d<1.8||d>40||width<.11*d||Math.abs(distance(a,tip)-distance(b,tip))>width*.16||!visible(tip))continue;
    const hits=new Set<Size>();
    for(const x of [-2,2])for(const y of [-2,2])for(const {p,pen,ink}of byCell.get(cell(base.x+x,base.y+y))??[]){
      if((budget-=sizes.length)<0)return [];
      if(distance(p[0],base)>d*.065||distance(tip,p[1])<d+distance(base,p[1])*.99)continue;
      const end=p[p.length-1];
      for(const size of sizes){
        if(pen!==size.pen||ink!==size.ink||d<size.h*.5||d>size.h*1.6||
           distance(tip,size)>size.h*24||Math.abs(distance(size,end)-size.span/2)>size.h*.78)continue;
        const start=p[p.length-2],edge=distance(start,end);
        if(distance(start,size)-distance(size,end)<edge*.91)continue;
        hits.add(size);
      }
    }
    if(hits.size===1){
      const size=[...hits][0];if(visible(size.stroke))out.push({...size,target:tip});
    }
  }
  return out.filter(t=>out.filter(s=>distance(t,s)<.1).length===1);
}
function graph(paths:Path[],bars:Bar[],marks:Leader[],h:number,visible:(p:Point)=>boolean):InkEvidence|undefined {
  if(marks.length*bars.length>3500000)return;
  const anchors=marks.flatMap(m=>{
    const hits=bars.filter(s=>len(s)>h*2&&s.pen>m.pen*1.04&&s.pen<h*.42&&
      s.ink===m.ink&&distance(foot(s,m.target),m.target)<h*.05);
    return hits.length===1?[{s:hits[0],m}]:[];
  });
  const sample=anchors[0]?.s;
  if(!sample||anchors.length<3||anchors.some(a=>a.s.pen!==sample.pen||a.s.ink!==sample.ink))return;
  const same=(s:Bar|Path)=>s.ink===sample.ink&&s.pen===sample.pen;
  const arcs=paths.filter(t=>same(t)&&t.curves===2&&t.p.length===7);
  if(arcs.length>1200)return;
  const caps=arcs.flatMap(t=>{
    const p=t.p,at=midpoint(p[0],p[6]),r=distance(p[0],at);
    if(r<h*.105||r>h*.55||Math.abs(distance(p[3],at)-r)>r*.08||
       Math.abs(distance(p[0],p[3])-Math.SQRT2*r)>r*.09)return [];
    return [{at,r}];
  });
  if(caps.length<3||caps.length>600)return;
  // Determine fitting size on the page rather than treating every short
  // plotting gap as a join. Use the same pen and a continuous cross-line
  // as evidence of a jump, not a tee.
  const r=caps.map(c=>c.r).sort((a,b)=>a-b)[caps.length>>1];
  const raw=bars.filter(s=>same(s)&&len(s)>r*1.79&&paths[s.id].p.length===2);
  if(raw.length>2500)return;
  const rows:Pipe[]=[],bins=new Map<string,Bar[]>();
  for(const b of raw){
    const k=String(b.vertical)+b.at.toFixed(2);
    if(!bins.has(k))bins.set(k,[]);
    bins.get(k)!.push(b);
  }
  const main=raw.filter(t=>len(t)>h*3);
  const close=(a:number,b:number)=>Math.abs(a-b)<r*.17;
  let budget=1000000;
  for(const bin of bins.values()){
    let last:Pipe|undefined;
    for(const s of bin.sort((a,b)=>a.lo-b.lo)){
      if(last){
        const gap=s.lo-last.hi;
        if((budget-=main.length)<0)return;
        if(gap<r*.13||close(gap,2*r)&&main.some(t=>t.vertical!==s.vertical&&close(t.at,s.lo-r)&&s.at>t.lo+r&&s.at<t.hi-r)){
          last.hi=Math.max(last.hi,s.hi);continue;
        }
      }
      last={...s,marks:[]};rows.push(last);
    }
  }
  const pipes=rows.filter(s=>len(s)>r*4.6&&visible(xy(s,(s.lo+s.hi)/2)));
  if(pipes.length>650)return;
  for(const {m,s}of anchors){
    const hit=pipes.find(p=>p.vertical===s.vertical&&close(p.at,s.at)&&distance(foot(p,m.target),m.target)<.3);
    if(!hit)continue;
    if(hit.name&&hit.name!==m.code)return;
    hit.name=m.code;hit.marks.push(m);
  }
  const labelled=pipes.filter(s=>!!s.name);
  if(labelled.length<2)return;
  const adj=new Map<Pipe,Set<Pipe>>(pipes.map(p=>[p,new Set()]));
  let arcBudget=650000;
  for(const s of pipes)for(const e of ends){
    const candidates=pipes.filter(t=>{
      if(s.vertical===t.vertical||s.at<t.lo-r*.1||s.at>t.hi+r*.1)return false;
      if(close(t.at,s[e]))return true;
      if(!close(t.at,s[e]+(e==='lo'?-r:r))||(arcBudget-=arcs.length)<0)return false;
      const at=xy(s,t.at);
      return arcs.some(q=>q.p.some(p=>distance(p,at)<r*1.14)&&q.p.every(p=>distance(p,at)<r*1.5));
    });
    if(arcBudget<0)return;
    if(candidates.length!==1)continue;
    const t=candidates[0];
    if(s.name&&t.name&&s.name!==t.name)continue;
    s[e]=t.at;
    adj.get(s)!.add(t);adj.get(t)!.add(s);
  }
  // Propagate labels only along proven endpoints. If the unmarked portion
  // reaches multiple services, leave it unclassified.
  const done=new Set<Pipe>();
  for(const seed of pipes){
    if(seed.name||done.has(seed))continue;
    const component=new Set([seed]),names=new Set<string>();
    for(const p of component){
      done.add(p);
      for(const next of adj.get(p)!)if(next.name)names.add(next.name);else component.add(next);
    }
    if(names.size===1)for(const p of component)p.name=[...names][0];
  }
  const group=(s:Pipe)=>'arrow/'+s.name;
  const chosen=pipes.filter(s=>s.name);
  if(chosen.length>210)return;
  const devices:InkEvidence['devices']=[];
  for(const p of chosen)for(const e of ends){
    const at=xy(p,p[e]);
    const cap=caps.find(c=>close(c.r,r)&&distance(c.at,at)<r*.16);
    if(!cap||chosen.some(s=>s!==p&&distance(foot(s,at),at)<.4)||!visible(at))continue;
    // A terminal symbol has a semicircle and a short perpendicular collar
    // one diameter behind the terminal, unlike an isolated wall fillet.
    const collar=xy(p,p[e]+(e==='lo'?2*r:-2*r));
    if(!raw.some(t=>t.vertical!==p.vertical&&close(len(t),2*r)&&distance(xy(t,(t.lo+t.hi)/2),collar)<r*.2))continue;
    devices.push({group:group(p),at,label:'Raccord terminal'});
  }
  if(devices.length<2)return;
  return {runs:chosen.map(s=>({a:xy(s,s.lo),b:xy(s,s.hi),service:services.get(s.name!)!,group:group(s),tags:s.marks})),devices};
}
export function arrowWater(view:View,ops:Operators,sheet:SheetPixels,layers:Record<string,string>,key:SheetKey){
  if(ops.fnArray.length>180000||!sheet.width||!sheet.height)return;
  // Do not reconstruct a second vector index unless the sheet contains
  // all three signatures, including a polyline followed by two stems.
  let heads=0,doubleCurves=0,stems=0,letters=0;
  for(let i=0;i<ops.fnArray.length;i++){
    if(ops.fnArray[i]!==91)continue;
    const [op,paths]=ops.argsArray[i] as [number,ArrayLike<number>[]];
    const p=paths?.[0];
    if(!p)continue;
    if((op===26||op===27||op===22||op===23)&&p.length>=9&&p.length<=11&&p[3]===1&&p[6]===1)heads++;
    if(op===20&&p.length===17&&p[3]===2&&p[10]===2)doubleCurves++;
    if(op===20&&p.length===9&&p[3]===1&&p[6]===1)stems=2;
    else if(stems&&op===20&&p.length===6&&p[3]===1){
      if(--stems===0)letters++;
    }else stems=0;
    if(heads>=3&&doubleCurves>=3&&letters>=3)break;
  }
  if(heads<3||doubleCurves<3||letters<3)return;
  const tris:Point[][]=[],vectors=finePaths(view,ops,layers,true,tris);
  if(!vectors||vectors.orphan||tris.length<3)return;
  const sizes=penSizes(vectors.paths).filter(t=>!key.codes.has(t.code)||key.codes.get(t.code)===services.get(t.code));
  if(sizes.length<3)return;
  const visible=(p:Point)=>{
    const x=Math.floor(p.x*sheet.width/view.width),y=Math.floor(p.y*sheet.height/view.height);
    for(let j=Math.max(y-1,0);j<=Math.min(y+1,sheet.height-1);j++)for(let i=Math.max(x-1,0);i<=Math.min(x+1,sheet.width-1);i++){
      const c=sheet.pixels[j*sheet.width+i];
      if(c>>>24>155&&Math.min(c&255,c>>>8&255,c>>>16&255)<235)return true;
    }
    return false;
  };
  const calls=callouts(sizes,tris,vectors.paths,visible);
  if(calls.length<3)return;
  return graph(vectors.paths,vectors.bars,calls,calls.map(c=>c.h).sort((a,b)=>a-b)[calls.length>>1],visible);
}
