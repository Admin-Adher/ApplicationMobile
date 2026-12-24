import {pipeStyles} from './plan-pipe-styles';
import {finePaths,distance,xy,axis,across,foot,len,ends,mid,type Bar,type End,type Text,type View,type Path} from './plan-fine-vectors';
import {vectorWaterCodes,type Callout} from './plan-vector-codes';
import type {Operators} from '../plan-extract-vector';
import type {SheetPixels} from '../plan-extract-raster';
import type {Point} from '../plan-intelligence';
import type {InkEvidence} from '../plan-ink-types';
import type {SheetKey} from './plan-pipe-key';

type Mark=Point&{code:string;target:Point};
type Track=Bar&{marks:Mark[];dots:number;service?:string};
type Link={s:Track;t:Track;end:End;other?:End;at:Point};
const sources=new Map([['CW','Eau froide'],['DCW','Eau froide'],['EFD','Eau froide'],['EFS','Eau froide'],['HW','Eau chaude'],
 ['DHW','Eau chaude'],['ECD','Eau chaude'],['ECS','Eau chaude'],['HWC','Bouclage ECS'],['HWR','Bouclage ECS'],['ECR','Bouclage ECS']]);
const same=(s:Bar,t:Bar)=>s.ink===t.ink&&Math.abs(s.pen-t.pen)<.03;
const track=(s:Bar,dots=0):Track=>({...s,marks:[],dots});
const endAt=(s:Bar,p:Point)=>Math.abs(axis(s,p)-s.lo)<Math.abs(axis(s,p)-s.hi)?'lo':'hi';
const signed=(e:End)=>e==='lo'?-1:1;
const adjacent=(s:Bar,t:Bar)=>s.vertical===t.vertical&&same(s,t)&&Math.abs(s.at-t.at)<.12;
const isService=(name:string)=>sources.has(name);
const pointMark=(s:Track,c:Point,code:string,p:Point)=>s.marks.push({x:c.x,y:c.y,code,target:foot(s,p)});

// Paired edges in mechanical exports have the same pen and coextensive
// endpoints. Ambiguous choices (e.g. hatching) are never used as walls of a pipe.
function pairs(bars:Bar[],h:number){
  const found:Track[]=[];
  const rows=bars.filter(t=>len(t)>h*.42&&t.pen<h*.25);
  rows.sort((a,b)=>a.lo-b.lo);
  let cost=0;
  const near=new Map<Bar,Bar[]>();
  for(let i=0;i<rows.length;i++){
    const a=rows[i];
    for(let n=i+1;n<rows.length&&rows[n].lo-a.lo<.12;n++){
      if(++cost>450000)return [];
      const b=rows[n],w=Math.abs(a.at-b.at);
      if(a.vertical!==b.vertical||!same(a,b)||Math.abs(a.hi-b.hi)>.12||w<a.pen*.7||w>Math.min(h*.29,a.pen*5))continue;
      for(const [x,y]of [[a,b],[b,a]]){if(!near.has(x))near.set(x,[]);near.get(x)!.push(y)}
    }
  }
  for(const [a,ns]of near){
    if(ns.length!==1||a.at>=ns[0].at||near.get(ns[0])?.length!==1)continue;
    found.push(track({...a,at:(a.at+ns[0].at)/2}));
  }
  return found;
}

// Reducers and end collars can be drawn as consecutive paired rectangles.
// Merge only the short sections, never across a perpendicular branch.
function joinCollars(rows:Track[],bars:Bar[],h:number){
  const sorted=[...rows].sort((a,b)=>a.lo-b.lo);
  for(const s of sorted){
    if(!rows.includes(s))continue;
    for(const t of sorted){
      if(t===s||!adjacent(s,t)||t.lo-s.hi<-.04||t.lo-s.hi>h*.16||Math.min(len(s),len(t))>h*1.14||!rows.includes(t))continue;
      const at=xy(s,(s.hi+t.lo)*.5);
      if(rows.some(r=>r.vertical!==s.vertical&&distance(foot(r,at),at)<h*.23))continue;
      if(!bars.some(b=>same(s,b)&&b.vertical!==s.vertical&&len(b)<h*.45&&distance(mid(b),at)<h*.12))continue;
      s.hi=t.hi;rows.splice(rows.indexOf(t),1);
    }
  }
}

function annotate(rows:Track[],paths:Path[],labels:(Text&{code:string})[],tags:Text[]){
  const leaders=paths.filter(t=>t.p.length===2&&!t.curves);
  if(labels.length*(leaders.length+rows.length)>700000)return;
  let remaining=400000;
  for(const t of labels){
    const orient=Math.abs(t.v)>.99;
    if(!orient&&Math.abs(t.u)<.99)continue;
    const inline=rows.filter(s=>s.vertical===orient&&len(s)>t.w*.74&&
      distance(foot(s,t),t)<t.h*.14&&axis(s,t)>s.lo&&axis(s,t)<s.hi);
    if(inline.length===1){pointMark(inline[0],t,t.code,t);continue}
    if(inline.length)continue;
    const edge=(q:Point)=>Math.hypot(Math.max(0,Math.abs((q.x-t.x)*t.u+(q.y-t.y)*t.v)-t.w*.5),
      (q.y-t.y)*t.u-(q.x-t.x)*t.v);
    const half=tags.find(v=>Math.abs(v.y-t.y)<t.h*1.6&&Math.abs(v.x-t.x)<t.h*1.6&&/INCOMING|ARRIV.E/i.test(v.text));
    const hits:Map<Track,Point>=new Map();
    for(const l of leaders){
      const [a,b]=l.p;
      if(distance(a,b)<t.h*.55||distance(a,b)>t.h*15)continue;
      for(const [near,tip]of [[a,b],[b,a]]){
        if(edge(near)>t.h*.64&&(!half||distance(near,half)>half.w/2+t.h*.8))continue;
        if(edge(tip)<t.h*.5)continue;
        if((remaining-=rows.length)<0)return;
        for(const s of rows){
          if(s.pen<l.pen*1.35||distance(foot(s,tip),tip)>Math.min(1,t.h*.115)||
            Math.abs(across(s,tip)-across(s,near))<distance(near,tip)*.45)continue;
          hits.set(s,tip);
        }
      }
    }
    if(hits.size===1)for(const [s,p]of hits)pointMark(s,t,t.code,p);
  }
}

// A long dash and its short dots are one stroke. Learn the repeat interval
// from this sheet. Preserve boundaries where the number of dots changes.
function dotted(bars:Bar[],h:number){
  const bins=new Map<string,Bar[]>();
  for(const s of bars){
    const key=[s.vertical,s.at.toFixed(1),s.pen.toFixed(2),s.ink].join('/');
    if(!bins.has(key))bins.set(key,[]);
    bins.get(key)!.push(s);
  }
  const lines:Track[]=[];
  for(const bin of bins.values()){
    const sorted=bin.sort((a,b)=>a.lo-b.lo);
    const group:Bar[]=[];
    for(const t of sorted){
      const last=group[group.length-1];
      if(last&&Math.abs(last.hi-t.lo)<.09&&last.id===t.id)last.hi=t.hi;
      else group.push({...t});
    }
    for(let i=0;i<group.length;i++){
      const a=group[i];if(len(a)<h*.87)continue;
      let j=i,dots=0;
      const gap=group[i+1]?.lo-a.hi;
      while(gap>h*.07&&gap<h*.83&&j+2<group.length){
        let n=j+1;
        while(n<group.length&&len(group[n])<h*.36&&Math.abs(group[n].lo-group[n-1].hi-gap)<h*.06)n++;
        if(n===j+1||n>=group.length||n>j+5||len(group[n])<h*.7||Math.abs(group[n].lo-group[n-1].hi-gap)>h*.06||
          (dots&&n-j-1!==dots))break;
        dots=n-j-1;j=n;
      }
      if(dots||len(a)>h*1.15)lines.push(track({...a,hi:group[j].hi},dots));
      i=j;
    }
  }
  return lines;
}
function loops(rows:Track[],marks:Callout[]){
  for(const t of marks){
    const hit=rows.filter(s=>s.dots&&distance(t.tip,foot(s,t.tip))<t.h*.34);
    if(hit.length===1)pointMark(hit[0],t,t.code,t.tip);
  }
}
function cap(paths:Path[],h:number){
  const result:Point[]=[];
  for(const {curves,p} of paths){
    if(curves!==3||p.length!==10)continue;
    const pts=[p[0],p[3],p[6],p[9]];
    const [a,b,c]=pts;
    const x=b.x-a.x,y=b.y-a.y,u=c.x-a.x,v=c.y-a.y,det=2*(x*v-y*u);
    if(Math.abs(det)<.01)continue;
    const at={x:a.x+((x*x+y*y)*v-(u*u+v*v)*y)/det,y:a.y+((u*u+v*v)*x-(x*x+y*y)*u)/det};
    const radius=distance(at,a);
    if(radius<h*.19||radius>h*.95||distance(at,p[9])>radius*1.08||distance(at,p[9])<radius*.92)continue;
    if(p.every(q=>distance(q,at)<radius*1.42)&&pts.every((q,i)=>!i||distance(q,pts[i-1])>radius))result.push(at);
  }
  return result;
}
function joinRows(rows:Track[],h:number,dashed:boolean,bars:Bar[]){
  const links:Link[]=[];let budget=4000000;
  // Close a small elbow or tee only at its endpoints, with matching pens.
  for(const s of rows)for(const end of ends){
    const choices:Link[]=[];
    for(const t of rows){
      if(t===s||!same(s,t)||t.vertical===s.vertical)continue;
      const at=xy(s,t.at),k=endAt(t,at);
      const gap=(t.at-s[end])*signed(end),offset=(s.at-t[k])*signed(k);
      const limit=dashed?.16:h*.64;
      if(!dashed&&Math.max(gap,offset)>h*.31){
        if((budget-=bars.length)<0)return [];
        if(offset<0||gap<0||!bars.some(b=>same(s,b)&&len(b)<h*.7&&distance(mid(b),at)<h*.27))continue;
      }
      if(gap<-.15||gap>limit||offset>limit)continue;
      if(dashed&&s.dots&&t.dots&&s.dots!==t.dots)continue;
      if(!dashed&&gap>.45&&offset<-.2)continue;
      choices.push({s,t,at,end,other:offset>=-.15?k:undefined});
    }
    if(choices.length===1)links.push(choices[0]);
  }
  if(!dashed){
    // Gaps in double lines may contain the fitting geometry. Never bridge
    // empty paper or a pair with different paint.
    const short=bars.filter(t=>len(t)<h*1.2);
    for(const s of rows)for(const t of rows){
      if(s===t||!adjacent(s,t)||t.lo-s.hi<.1||t.lo-s.hi>h*.99)continue;
      if(rows.some(r=>r!==s&&r!==t&&adjacent(s,r)&&r.lo>s.hi&&r.hi<t.lo))continue;
      const pos=xy(s,(s.hi+t.lo)*.5);
      if((budget-=short.length)<0)return [];
      const witness=short.filter(x=>same(x,s)&&distance(mid(x),pos)<h*.57);
      if(witness.length<2||!witness.some(x=>x.vertical!==s.vertical))continue;
      links.push({s,t,end:'hi',other:'lo',at:pos});
    }
  }
  return links;
}

// A single-line export needs two independent, sized inline notes. Join
// facing stubs only when the interruption is the occupied text interval.
function thinLines(bars:Bar[],labels:(Text&{code:string})[],h:number){
  const sized=labels.filter(t=>/\d/.test(t.text));
  if(sized.length<2)return [];
  const lines=bars.filter(s=>len(s)>h*.85&&s.pen<h*.18).map(s=>track(s));
  if(lines.length>760)return [];
  for(const t of sized){
    const sameAxis=lines.filter(s=>(s.vertical?Math.abs(t.v):Math.abs(t.u))>.998&&
      Math.abs(across(s,t)-s.at)<h*.095);
    const hits=sameAxis.filter(s=>s.lo<axis(s,t)-t.w*.37&&s.hi>axis(s,t)+t.w*.37);
    if(hits.length===1){pointMark(hits[0],t,t.code,t);continue}
    if(hits.length)continue;
    const left=sameAxis.filter(s=>Math.abs(axis(s,t)-s.hi-t.w/2)<h*.53);
    const right=sameAxis.filter(s=>Math.abs(s.lo-axis(s,t)-t.w/2)<h*.53);
    if(left.length!==1||right.length!==1)continue;
    const [a,b]=[left[0],right[0]];
    if(!adjacent(a,b)||a.hi>=b.lo||a===b)continue;
    a.hi=b.hi;a.marks.push(...b.marks);pointMark(a,t,t.code,t);lines.splice(lines.indexOf(b),1);
  }
  const seeds=lines.filter(s=>s.marks.length>0);
  if(seeds.length<2)return [];
  return lines.filter(s=>seeds.some(t=>same(s,t)));
}

export function fineWater(view:View,ops:Operators,sheet:SheetPixels,tags:Text[],layers:Record<string,string>,key:SheetKey):InkEvidence|undefined{
  const labels=tags.flatMap(t=>{
    if(key.legend.has(t)||t.h<2||t.h>30)return [];
    const code=t.text.toUpperCase().replace(/\./g,'').match(/^(?:[\d\s"″/Ø⌀-]+)?([A-Z]{2,5})(?: SERVICE)?$/)?.[1];
    return code&&isService(code)?[{...t,code}]:[];
  });
  if(ops.fnArray.length>300000||!sheet.width||!sheet.height||sheet.pixels.length!==sheet.width*sheet.height)return;
  const vectors=finePaths(view,ops,layers);
  if(!vectors)return;
  const {bars,paths,orphan}=vectors;
  const visible=(p:Point)=>{
    const x=Math.floor(p.x*sheet.width/view.width),y=Math.floor(p.y*sheet.height/view.height);
    for(let i=Math.max(x-1,0);i<=Math.min(x+1,sheet.width-1);i++)for(let j=Math.max(y-1,0);j<=Math.min(y+1,sheet.height-1);j++){
      const c=sheet.pixels[j*sheet.width+i];
      if(c>>>24>155&&Math.min(c&255,c>>>8&255,c>>>16&255)<195)return true;
    }
    return false;
  };
  const codes=vectorWaterCodes(paths).filter(t=>visible(t.tip)&&(!orphan||visible(t)));
  const dashed=codes.length>=2;
  const fallback=()=>pipeStyles(bars,paths,labels,cap(paths,8),c=>key.codes.get(c)??sources.get(c),visible);
  const tagsUsed=dashed?codes:labels;
  if(tagsUsed.length<2)return fallback();if(tagsUsed.length>240)return;
  const h=tagsUsed.map(t=>t.h).sort((a,b)=>a-b)[tagsUsed.length>>1];
  let rows=dashed?dotted(bars,h):pairs(bars,h);
  if(rows.length>760)return;
  let single=false;
  if(dashed)loops(rows,codes);
  else {
    joinCollars(rows,bars,h);
    annotate(rows,paths,labels,tags);
    if(rows.filter(s=>s.marks.length).length<2){
      single=true;rows=thinLines(bars,labels,h);
    }
  }
  if(orphan||single)for(let i=rows.length-1;i>=0;i--){
    const s=rows[i];
    let dark=0;
    for(let j=0;j<13;j++)if(visible(xy(s,s.lo+len(s)*j/12)))dark++;
    if(dark<7)rows.splice(i,1);
  }
  const seeds=rows.filter(t=>t.marks.length);
  if(seeds.length<2)return fallback();
  const ports=dashed||single?cap(paths,h):[];
  // A break across a different service is a jump, not a tee. Require
  // a drawn continuation and a port or repeated dash sequence beyond it.
  if(dashed)for(const s of [...rows]){
    if(!rows.includes(s))continue;
    const next=rows.filter(t=>adjacent(s,t)&&t.lo-s.hi>h*.75&&t.lo-s.hi<h*1.75&&
      (s.dots||t.dots||ports.some(p=>distance(p,xy(s,s.lo))<.42||distance(p,xy(t,t.hi))<.42)));
    if(next.length!==1)continue;
    const t=next[0],at=xy(s,(s.hi+t.lo)*.5);
    if(rows.filter(u=>u.vertical!==s.vertical&&u.dots&&same(u,s)&&distance(at,foot(u,at))<h*.18).length!==1)continue;
    s.hi=t.hi;s.marks.push(...t.marks);s.dots=Math.max(s.dots,t.dots);rows.splice(rows.indexOf(t),1);
  }
  const links=joinRows(rows,h,dashed||single,bars);
  const done=new Set<Track>(),accepted:Track[]=[];
  for(const seed of rows){
    if(!seed.marks.length||done.has(seed))continue;
    const component=new Set([seed]);
    for(const v of component)for(const l of links){
      if(l.s===v)component.add(l.t);
      if(l.t===v)component.add(l.s);
    }
    const names=new Set<string>();
    for(const v of component){
      done.add(v);
      for(const m of v.marks)names.add(key.codes.get(m.code)??sources.get(m.code)!);
    }
    if(names.size!==1||component.size>100)continue;
    const svc=[...names][0];
    for(const v of component){v.service=svc;accepted.push(v)}
  }
  for(const l of links){
    if(!l.s.service||l.s.service!==l.t.service)continue;
    l.s[l.end]=axis(l.s,l.at);
    if(l.other)l.t[l.other]=axis(l.t,l.at);
  }
  const devices:InkEvidence['devices']=[];
  const group=(s:Track)=>'fine/'+s.service+'/'+s.ink;
  for(const s of accepted){
    for(const end of ends){
      const at=xy(s,s[end]);
      if(accepted.some(t=>t!==s&&t.service===s.service&&distance(foot(t,at),at)<.2))continue;
      if(dashed||single){
        if(ports.some(p=>distance(p,at)<.48))devices.push({at,label:'Raccord terminal',group:group(s)});
        continue;
      }
      const note=tags.filter(v=>/^(?:WH|P|SK|WC|LAV|L|SH|UR|EV|DW)-\d{1,3}[A-Z]?$/.test(v.text)&&distance(at,v)<h*7)
        .sort((a,b)=>distance(a,at)-distance(b,at));
      if(!note.length||note[1]&&distance(note[1],at)-distance(note[0],at)<h*.9)continue;
      const v=note[0];
      if(/^WH-/.test(v.text)&&(Math.abs(across(s,v)-s.at)>h*.65||(axis(s,v)-s[end])*signed(end)<0))continue;
      if(!/^WH-/.test(v.text)&&distance(at,v)>h*4&&!tags.some(q=>q.text.includes(v.text)&&q!==v&&distance(at,q)<h*30))continue;
      if(Math.abs(across(s,v)-s.at)<h*.8&&(axis(s,v)-s[end])*signed(end)>h){
        const caps=bars.filter(b=>same(b,s)&&b.vertical!==s.vertical&&Math.abs(across(b,at)-b.at)<h*1.82&&
          len(b)>h*.35&&len(b)<h*.78&&Math.abs(axis(b,at)-(b.lo+b.hi)*.5)<.2&&(b.at-s[end])*signed(end)>=0);
        if(caps.length===1)s[end]=caps[0].at;
      }
      const p=xy(s,s[end]);
      if(!paths.some(q=>q.pen===s.pen&&q.p.length>2&&q.p.some(z=>distance(z,p)<h*.27))&&
        !bars.some(b=>same(s,b)&&b.vertical!==s.vertical&&distance(foot(b,p),p)<.16&&len(b)>h*.35))continue;
      if(/^WH-/.test(v.text)&&distance(p,v)>h*2.7)continue;
      devices.push({at:p,label:v.text,group:group(s)});
    }
  }
  const runs=accepted.map(s=>({a:xy(s,s.lo),b:xy(s,s.hi),service:s.service!,group:group(s),tags:s.marks}));
  return {runs,devices};
}
