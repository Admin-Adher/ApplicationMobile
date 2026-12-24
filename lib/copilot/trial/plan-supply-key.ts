import {compose,type Operators} from '../plan-extract-vector';
import {distance,foot,axis,across,xy,len,ends,type Text,type Bar,type View} from './plan-fine-vectors';
import type {SheetPixels} from '../plan-extract-raster';
import type {Point} from '../plan-intelligence';
import type {InkEvidence} from '../plan-ink-types';
import type {SheetKey} from './plan-pipe-key';

type Row=Bar&{code?:string; marks:(Point&{code:string;target:Point})[];pieces:number[]};
type Path={op:number;pen:number;ink:string;pts:Point[];id:number};
type Note=Text&{code:string};
const mid=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const near=(s:Row,p:Point)=>distance(p,foot(s,p));
const inside=(s:Row,k:number,d:number)=>s.lo-d<=k&&k<=s.hi+d;
const family=(name:string)=>/^(EFD|EFS|CW)$/.test(name)?'Eau froide':'Eau chaude';
function read(view:View,ops:Operators,layers:Record<string,string>,orphan:boolean){
  let s={m:view.transform,w:1,stroke:'#000000',fill:'#000000',a:1,ca:1};
  const stack:typeof s[]=[],hidden:boolean[]=[],all:Path[]=[];
  let budget=600000;
  for(let i=0;i<ops.fnArray.length;i++){
    const op=ops.fnArray[i],a=ops.argsArray[i];
    if(op===10||op===74||op===76){
      if(stack.length>128)return [];
      stack.push({...s});if(op===74&&a[0])s.m=compose(s.m,a[0]as number[]);
    }else if(op===11||op===75||op===77)s=stack.pop()??s;
    else if(op===12)s.m=compose(s.m,a as number[]);
    else if(op===2)s.w=Number(a[0]);
    else if(op===58)s.stroke=String(a[0]);
    else if(op===59)s.fill=String(a[0]);
    else if(op===9){for(const [k,v]of a[0] as [string,number][]){if(k==='ca')s.ca=v;if(k==='CA')s.a=v}}
    else if(op===69||op===70){
      const gr=a[1]as {id?:string;type?:string};
      hidden.push(!!hidden[hidden.length-1]||a[0]==='OC'&&(!gr?.id||!layers[gr.id]&&!(orphan&&gr.type==='OCG')));
    }else if(op===71)hidden.pop();
    else if(op===91&&!hidden[hidden.length-1]){
      const [paint,vectors]=a as [number,ArrayLike<number>[]];
      if(![20,22,23].includes(paint))continue;
      const ink=paint===20?s.stroke:s.fill,m=s.m;
      if((paint===20?s.a:s.ca)<.65||[1,3,5].every(n=>parseInt(ink.slice(n,n+2),16)>165))continue;
      for(const row of vectors){
        if(!row||row.length>240||row[0]!==0)continue;
        if((budget-=row.length)<0||all.length>18000)return [];
        const pts:Point[]=[];
        for(let j=0;j<row.length;){
          const n=row[j++];if(n===4)continue;
          if(n>1||n===0&&pts.length){pts.length=0;break}
          const u=row[j++],v=row[j++];
          pts.push({x:m[0]*u+m[2]*v+m[4],y:m[1]*u+m[3]*v+m[5]});
        }
        if(pts.length>1)all.push({id:i,pts,op:paint,pen:s.w*Math.hypot(m[0],m[1]),ink});
      }
    }
  }
  return all;
}
function bar(p:Path,a:Point,b:Point,w:number):Row{
  const vertical=Math.abs(a.y-b.y)>Math.abs(a.x-b.x);
  const x=vertical?a.y:a.x,y=vertical?b.y:b.x;
  return {vertical,lo:Math.min(x,y),hi:Math.max(x,y),at:vertical?(a.x+b.x)/2:(a.y+b.y)/2,pen:w,id:p.id,ink:p.ink,pieces:[Math.abs(x-y)],marks:[]};
}
// Filled rectangles and centreline dashes need separate checks. Join
// only a repeated spacing for a given weight, never a free distance
// extrapolation between two nominally collinear items.
function consolidate(raw:Row[],h:number,filled:boolean){
  const bins=new Map<string,Row[]>(),votes=new Map<string,number>(),rows:Row[]=[];
  for(const s of raw){
    const k=[s.ink,s.vertical,s.at.toFixed(1),s.pen.toFixed(2)].join(',');
    if(!bins.has(k))bins.set(k,[]);
    bins.get(k)!.push(s);
  }
  const key=(a:Row,d:number)=>[a.ink,a.pen.toFixed(2),Math.round(d*4)].join(',');
  for(const bin of bins.values()){
    bin.sort((a,b)=>a.lo-b.lo);
    for(let i=1;i<bin.length;i++){
      const d=bin[i].lo-bin[i-1].hi;
      if(d<h*.21||d>h*1.65)continue;
      const k=key(bin[i],d);votes.set(k,1+(votes.get(k)??0));
    }
  }
  for(const bin of bins.values()){
    let last:Row|undefined;
    for(const s of bin){
      const g=last?s.lo-last.hi:Infinity;
      if(last&&(g<.13||(votes.get(key(s,g))??0)>=3&&(!filled||g<s.pen*4.5))){
        last.hi=Math.max(last.hi,s.hi);last.pieces.push(len(s));continue;
      }
      last=s;rows.push(s);
    }
  }
  return rows;
}
function bands(paths:Path[],marks:Note[],h:number){
  const raw:Row[]=[],pointers=paths.filter(t=>t.op===20&&t.pts.length<=4);
  const arrows=paths.filter(t=>t.op!==20&&t.pts.length===3&&distance(t.pts[0],t.pts[2])<h*.48&&distance(t.pts[0],t.pts[1])>h*.59);
  for(const s of paths){
    if(s.op===20||s.pts.length!==6)continue;
    const [a,b,c,d,e,f]=s.pts,w=distance(a,c);
    if(w<h*.07||w>h*.4||distance(b,mid(a,c))>.08||distance(e,mid(d,f))>.08||
       distance(b,e)<w*2.35||Math.abs(distance(d,f)-w)>.08||Math.min(Math.abs(b.x-e.x),Math.abs(b.y-e.y))>.1)continue;
    raw.push(bar(s,b,e,w));
  }
  if(raw.length>1700||pointers.length*arrows.length>950000)return [];
  const rows=consolidate(raw,h,true);
  for(const shaft of pointers){
    const a=shaft.pts[0],end=shaft.pts[shaft.pts.length-1];
    const head=arrows.find(t=>distance(a,mid(t.pts[0],t.pts[2]))<.23);
    if(!head)continue;
    const options=marks.filter(t=>Math.abs(end.y-t.y)<h*.43&&Math.abs(Math.abs(end.x-t.x)-t.w*.5)<h*.66);
    if(options.length!==1)continue;
    const t=options[0],tip=head.pts[1],u=tip.x-a.x,v=tip.y-a.y;
    const q={x:tip.x+Math.sign(u)*h*.27*(Math.abs(u)>=Math.abs(v)?1:0),y:tip.y+Math.sign(v)*h*.27*(Math.abs(v)>Math.abs(u)?1:0)};
    // A leader hits the rim of a round riser. Resolve its centre with
    // the neighbouring pipe end, not the text position.
    const optionsAt=rows.flatMap(s=>ends.map(e=>({s,e,p:xy(s,s[e])})))
      .filter(z=>distance(z.p,tip)<h*.85&&near(z.s,tip)<h*.71);
    const exact=rows.filter(s=>near(s,tip)<h*.4&&Math.abs(across(s,tip)-s.at)>h*.18&&inside(s,axis(s,tip),0));
    let dest=exact.length===1?foot(exact[0],tip):q;
    const intersections=optionsAt.flatMap(({s})=>optionsAt.flatMap(({s:r})=>{
      if(!s.vertical||r.vertical||s.pen!==r.pen)return [];
      const p=xy(s,r.at);
      if(distance(tip,p)>h*.44||near(s,p)>s.pen*2||near(r,p)>r.pen*2)return [];
      return [p];
    }));
    if(intersections.length===1)dest=intersections[0];
    if(intersections.length===0&&optionsAt.length===1){
      const z=optionsAt[0];
      if(Math.abs(across(z.s,tip)-z.s.at)<h*.13)dest=xy(z.s,z.s[z.e]+(z.e==='hi'?1:-1)*z.s.pen*1.58);
    }
    const group=rows.filter(s=>near(s,dest)<s.pen*2.18&&Math.abs(s.at-across(s,dest))<s.pen*.55);
    if(!group.length)continue;
    for(const s of group){
      s.lo=Math.min(s.lo,axis(s,dest));s.hi=Math.max(s.hi,axis(s,dest));
      if(s.code&&s.code!==t.code)continue;
      s.code=t.code;
    }
    const hit=group.filter(s=>s.code===t.code).sort((a,b)=>len(b)-len(a))[0];
    if(hit)hit.marks.push({x:t.x,y:t.y,code:t.code,target:foot(hit,dest)});
  }
  return rows;
}
// Detect the long–short and long–short–short styles and learn which is
// the cold service from unpaired labels on this particular sheet.
function pairedRuns(paths:Path[],marks:Note[],h:number,visible:(p:Point)=>boolean){
  const loops=paths.flatMap(t=>{
    if(t.pts.length<16||t.pts.length>80||distance(t.pts[0],t.pts[t.pts.length-1])>.24)return [];
    const x=t.pts.map(p=>p.x),y=t.pts.map(p=>p.y);
    const w=Math.max(...x)-Math.min(...x),d=Math.max(...y)-Math.min(...y);
    const x0=(Math.min(...x)+Math.max(...x))/2,y0=(Math.min(...y)+Math.max(...y))/2;
    const radii=t.pts.map(q=>Math.hypot(q.x-x0,q.y-y0));
    if(Math.max(...radii)<h*.31||Math.max(...radii)>h*.88||Math.max(...radii)<1.5*Math.min(...radii)||Math.min(...radii)<h*.08)return [];
    return [{x:(Math.min(...x)+Math.max(...x))*.5,y:(Math.min(...y)+Math.max(...y))*.5,id:t.id,pen:t.pen}];
  });
  if(loops.length<3||loops.length>200)return [];
  const raw:Row[]=[];
  for(const p of paths){
    if(p.pts.length>8||p.op!==20||p.pen<h*.025||p.pen>h*.25||loops.some(t=>Math.abs(p.pen-t.pen)<.02))continue;
    for(let i=1;i<p.pts.length;i++){
      const a=p.pts[i-1],b=p.pts[i];
      if(distance(a,b)>h*.45&&Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<.055)
        raw.push(bar(p,a,b,p.pen));
    }
  }
  if(raw.length>4500)return [];
  const rows=consolidate(raw,h,false).filter(s=>[.07,.21,.4,.6,.77,.94].filter(f=>visible(xy(s,s.lo+len(s)*f))).length>=2);
  if(rows.length>1500)return [];
  const collars=paths.flatMap(t=>{
    if(t.pts.length<9||t.pts.length>65)return [];
    const x=t.pts.map(p=>p.x),y=t.pts.map(p=>p.y);
    const w=Math.max(...x)-Math.min(...x),d=Math.max(...y)-Math.min(...y);
    if(w<h*.2||w>h*.93||Math.abs(w-d)>h*.13||distance(t.pts[0],t.pts[t.pts.length-1])>h*.14)return [];
    return [{x:(Math.min(...x)+Math.max(...x))/2,y:(Math.min(...y)+Math.max(...y))/2,r:(w+d)*.25}];
  });
  for(const s of rows)for(const e of ends){
    const hits=collars.filter(q=>Math.abs(s.at-across(s,q))<.2&&Math.abs(distance(q,xy(s,s[e]))-q.r)<h*.11);
    if(hits.length===1)s[e]=axis(s,hits[0]);
  }
  const style=new Map<Row,number>();
  for(const s of rows){
    const small=s.pieces.filter(n=>n>h*.9&&n<h*1.6);
    if(!small.length||s.pieces.every(n=>n<h*3.1))continue;
    const pattern=s.pieces.map(n=>n>h*.9&&n<h*1.6?'s':'L').join('');
    if(pattern.includes('ss'))style.set(s,2);
    else if(pattern.includes('LsL')||pattern.includes('sLs'))style.set(s,1);
  }
  const pairs=marks.map(m=>({m,twin:marks.find(t=>t.code!==m.code&&Math.abs(t.x-m.x)<h*2.7&&Math.abs(t.y-m.y)<h*1.68)}));
  const evidence=loops.flatMap(loop=>{
    const candidates=rows.filter(s=>near(s,loop)<.45);
    if(candidates.length!==1)return [];
    const hits=pairs.filter(({m})=>distance(m,loop)<h*10&&paths.some(p=>Math.abs(p.id-loop.id)<10&&p.op===20&&p.pts.length<=4&&
      p.pts.some(x=>Math.abs(x.y-m.y)<h*.5&&Math.abs(Math.abs(m.x-x.x)-m.w/2)<h*1.37)));
    const texts=new Set(hits.flatMap(({m,twin})=>twin?[m,twin]:[m]));
    if(texts.size===0||texts.size>2)return [];
    return [{loop,s:candidates[0],texts:[...texts]}];
  });
  const votes=new Set<number>();
  for(const e of evidence)if(e.texts.length===1){
    e.s.code=e.texts[0].code;
    const n=style.get(e.s);
    if(n)votes.add(e.s.code==='CW'?n:3-n);
  }
  if(votes.size!==1)return [];
  const cw=[...votes][0];
  for(const [s,n]of style)if(!s.code)s.code=n===cw?'CW':'HW';
  // A pair of leader ellipses points to two different pipes. Assign the
  // second service only once the first one has a known line convention.
  for(const a of evidence){
    const b=evidence.filter(t=>t.s!==a.s&&t.texts.length===2&&t.texts.includes(a.texts[0])&&distance(a.loop,t.loop)<h*2.35);
    if(a.texts.length===2&&a.s.code&&b.length===1&&!b[0].s.code)b[0].s.code=a.s.code==='CW'?'HW':'CW';
  }
  for(const {loop,s,texts}of evidence){
    const note=texts.find(m=>m.code===s.code);
    if(!note||s.marks.some(t=>distance(t,note)<.4))continue;
    s.marks.push({x:note.x,y:note.y,code:note.code,target:foot(s,loop)});
  }
  return rows.filter(s=>style.has(s)||s.marks.length||rows.some(r=>r.marks.length&&Math.abs(r.pen-s.pen)<.03));
}

export function supplyKey(view:View,ops:Operators,sheet:SheetPixels,tags:Text[],layers:Record<string,string>,key:SheetKey):InkEvidence|undefined{
  if(ops.fnArray.length>180000||!sheet.width||!sheet.height)return;
  const notes=tags.flatMap(t=>{
    if(key.legend.has(t)||t.h<2||t.h>30)return [];
    const code=t.text.toUpperCase().match(/^(EFD|ECD|EFS|ECS)\s*,?\s*(?:EB|EH|UP|DN)\s+(?:NPS|DN)\s*[0-9]/)?.[1];
    return code&&(!key.codes.has(code)||key.codes.get(code)===family(code))?[{...t,code}]:[];
  });
  const filled=notes.length>=3;
  if(!filled){
    for(let i=0;i<tags.length;i++){
      const t=tags[i],code=t.text.toUpperCase().match(/^(?:\(X\))?[0-9 /]*["″](CW|HW)$/)?.[1];
      if(!code||t.h<3||t.h>30||key.legend.has(t)||Math.abs(t.u)<.995)continue;
      let start=t.x-t.w/2;
      if(/^["″]/.test(t.text))for(let j=i-1;j>=0&&j>=i-5;j--){
        const q=tags[j];
        if(!/^(?:\(X\))?[0-9 /]+$/.test(q.text)||Math.abs(q.y-t.y)>t.h*.67||q.x>t.x||start-(q.x+q.w/2)>t.h*.8)break;
        start=Math.min(start,q.x-q.w/2);
      }
      notes.push({...t,x:(start+t.x+t.w/2)/2,w:t.x+t.w/2-start,code});
    }
    if(notes.filter(t=>t.code==='CW').length<3||notes.filter(t=>t.code==='HW').length<2)return;
  }
  if(notes.length>180)return;
  const h=notes.map(t=>t.h).sort((a,b)=>a-b)[notes.length>>1];
  const visible=(p:Point)=>{
    const x=Math.floor(p.x*sheet.width/view.width),y=Math.floor(p.y*sheet.height/view.height);
    for(let j=Math.max(y-1,0);j<=Math.min(y+1,sheet.height-1);j++)for(let i=Math.max(x-1,0);i<=Math.min(x+1,sheet.width-1);i++){
      const c=sheet.pixels[j*sheet.width+i];
      if(c>>>24>155&&Math.min(c&255,c>>>8&255,c>>>16&255)<235)return true;
    }
    return false;
  };
  const paths=read(view,ops,layers,!filled&&!Object.keys(layers).length);
  const rows=filled?bands(paths,notes,h):pairedRuns(paths,notes,h,visible);
  if(rows.length>700||rows.filter(r=>r.marks.length).length<2)return;
  const neighbours=new Map<Row,Set<Row>>(rows.map(r=>[r,new Set()]));
  for(const a of rows)for(const e of ends){
    if(!filled){
      const on=rows.filter(b=>b!==a&&a.vertical===b.vertical&&Math.abs(a.at-b.at)<.12&&
        Math.abs(b[e==='lo'?'hi':'lo']-a[e])<.24&&a.ink===b.ink);
      if(on.length===1){neighbours.get(a)!.add(on[0]);neighbours.get(on[0])!.add(a)}
    }
    const near=rows.filter(b=>a.vertical!==b.vertical&&a.ink===b.ink&&Math.abs(b.at-a[e])<.28&&inside(b,a.at,.28));
    if(near.length===1){
      const b=near[0];neighbours.get(a)!.add(b);neighbours.get(b)!.add(a);
    }
  }
  for(let n=0;n<16;n++){
    const add=new Map<Row,string>();
    for(const s of rows){
      if(s.code)continue;
      const codes=new Set([...neighbours.get(s)!].flatMap(b=>b.code?[b.code]:[]));
      if(codes.size===1)add.set(s,[...codes][0]);
    }
    if(!add.size)break;
    for(const [s,k]of add)s.code=k;
  }
  const connected=new Set(rows.filter(r=>r.marks.length));
  for(const s of connected)for(const t of neighbours.get(s)!)if(t.code===s.code)connected.add(t);
  const chosen=rows.filter(t=>t.code&&connected.has(t));
  const group=(s:Row)=>'key/'+s.code+'/'+s.ink;
  const devices:InkEvidence['devices']=[];
  for(const s of chosen){
    if(!filled||len(s)>h*1.7||s.marks.length)continue;
    for(const e of ends){
      const at=xy(s,s[e]),other=xy(s,e==='lo'?s.hi:s.lo);
      if(!chosen.some(t=>t!==s&&t.code===s.code&&near(t,other)<.31)||chosen.some(t=>t!==s&&near(t,at)<.31))continue;
      if(!chosen.some(t=>t!==s&&t.vertical===s.vertical&&Math.abs(len(t)-len(s))<h*.22&&t.pen===s.pen))continue;
      devices.push({at,group:group(s),label:'Raccord terminal'});
    }
  }
  return {runs:chosen.map(t=>({a:xy(t,t.lo),b:xy(t,t.hi),service:family(t.code!),tags:t.marks,group:group(t)})),devices};
}
