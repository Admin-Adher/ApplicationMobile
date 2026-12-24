import {distance,foot,axis,across,xy,len,ends,finePaths,type Text,type Bar,type Path,type View} from './plan-fine-vectors';
import type {InkEvidence} from '../plan-ink-types';
import type {Point} from '../plan-intelligence';
import type {Operators} from '../plan-extract-vector';
import type {SheetPixels} from '../plan-extract-raster';
import type {SheetKey} from './plan-pipe-key';

type Row=Bar&{notes:(Point&{code:string;target:Point})[];name?:string};
type Port=Point&{radius:number;ink:string};
type Note=Text&{code:string};
const water=new Map([['CW','Eau froide'],['HW','Eau chaude'],['HWR','Bouclage ECS'],['EFS','Eau froide'],['ECS','Eau chaude'],['DCW','Eau froide'],['DHW','Eau chaude'],['EFD','Eau froide'],['ECD','Eau chaude']]);
const chromatic=(ink:string)=>{
  const rgb=[1,3,5].map(i=>parseInt(ink.slice(i,i+2),16));
  return Math.max(...rgb)-Math.min(...rgb)>=60;
};
const between=(s:Bar,k:number,eps=.25)=>k>=s.lo-eps&&k<=s.hi+eps;
const direction=(s:Bar,t:Text)=>Math.abs(s.vertical?t.v:t.u)>.997;
const assign=(s:Row,t:Note,tip:Point=t)=>s.notes.push({x:t.x,y:t.y,code:t.code,target:foot(s,tip)});

// A connection mark can be encoded as one cubic circle or as short
// independent chords. Fit a circle to connected chords and reject all
// chains that do not wrap most of the circumference.
function ports(paths:Path[],h:number){
  const found:Port[]=[];
  for(let i=0;i<paths.length;i++){
    const s=paths[i],p=[...s.p];
    if(s.curves===4&&p.length===13&&distance(p[0],p[12])<.21){
      const x=(p[0].x+p[6].x)*.5,y=(p[0].y+p[6].y)*.5,r=distance(p[0],{x,y});
      if(r>h*.16&&r<h*.76&&Math.abs(distance(p[3],{x,y})-r)<r*.13)
        found.push({x,y,radius:r,ink:s.ink});
      continue;
    }
    if(s.curves||p.length!==2||distance(p[0],p[1])>h*.36)continue;
    for(let n=i+1;n<=i+26&&n<paths.length;n++){
      const t=paths[n];if(t.p.length!==2||t.ink!==s.ink||distance(t.p[0],t.p[1])>h*.36)break;
      if(distance(p[0],t.p[1])<.075)p.unshift(t.p[0]);
      else if(distance(p[p.length-1],t.p[0])<.075)p.push(t.p[1]);
      else break;
    }
    if(p.length<8)continue;
    const a=p[0],b=p[p.length>>2],c=p[p.length>>1];
    const ux=b.x-a.x,uy=b.y-a.y,vx=c.x-a.x,vy=c.y-a.y,m=ux*ux+uy*uy,n=vx*vx+vy*vy,det=2*(ux*vy-uy*vx);
    if(Math.abs(det)<.5)continue;
    const centre={x:a.x+(vy*m-uy*n)/det,y:a.y+(ux*n-vx*m)/det};
    const radius=distance(a,centre);
    if(radius<h*.16||radius>h*.72||p.some(q=>Math.abs(distance(q,centre)-radius)>radius*.21)||
      p.reduce((d,q,j)=>d+(j?distance(q,p[j-1]):0),0)<3.7*radius)continue;
    found.push({...centre,radius,ink:s.ink});i+=p.length-2;
  }
  return found;
}
function merge(bars:Bar[],h:number,hair:boolean,notes:Note[],ports:Port[]){
  const bins=new Map<string,Bar[]>(),rows:Row[]=[];
  for(const s of bars){
    const key=[s.vertical,s.at.toFixed(1),s.pen.toFixed(2),s.ink].join('/');
    if(!bins.has(key))bins.set(key,[]);
    bins.get(key)!.push(s);
  }
  // Estimate the dash length from repeated aligned gaps of the same style.
  const spaces=new Map<string,number>();
  const pattern=(b:Bar,gap:number)=>[b.ink,b.pen.toFixed(2),Math.round(gap*3)].join('/');
  for(const bin of bins.values()){
    bin.sort((s,t)=>s.lo-t.lo);
    if(hair)continue;
    for(let j=1;j<bin.length;j++){
      const g=bin[j].lo-bin[j-1].hi;
      if(g>h*.24&&g<h*.6){const k=pattern(bin[j],g);spaces.set(k,(spaces.get(k)??0)+1)}
    }
  }
  const leaders=new Set<Bar>();
  let work=2000000;
  for(const bin of bins.values()){
    let r:Row|undefined;
    for(const s of bin){
      if(r){
        const g=s.lo-r.hi;
        const port=!hair&&g>0&&g<h&&ports.some(p=>s.ink===p.ink&&Math.abs(across(s,p)-s.at)<h*.06&&
          Math.abs(axis(s,p)-s.lo+g/2)+g/2<p.radius+h*.26);
        const dashed=!hair&&(spaces.get(pattern(s,g))??0)>=3;
        const labelled=!hair&&g>h&&g<h*6&&notes.some(t=>direction(s,t)&&Math.abs(across(s,t)-s.at)<h*.18&&
          Math.abs(axis(s,t)-(r!.hi+s.lo)/2)<h*.5&&Math.abs(t.w-g)<h);
        if(g<=Math.max(.15,s.pen*2.35)||port||dashed||labelled){r.hi=Math.max(r.hi,s.hi);continue}
      }
      r={...s,notes:[]};rows.push(r);
    }
  }
  if(hair){
    // Callout legs from a paired dimension are annotation strokes.
    for(const t of notes){
      if((work-=rows.length)<0)return [];
      for(const s of rows){
        if(!direction(s,t)||Math.abs(across(s,t)-s.at)>h*.76)continue;
        if(ends.some(k=>Math.abs(Math.abs(s[k]-axis(s,t))-t.w*.5)<h*1.14)&&
          !between(s,axis(s,t))&&len(s)>2*h)leaders.add(s);
      }
    }
  }
  return rows.filter(s=>len(s)>(hair?h*3.2:h*.77)&&!leaders.has(s));
}

function hydraulicLabels(tags:Text[],key:SheetKey){
  const notes:Note[]=[],pairs:{t:Text;notes:Note[]}[]=[];
  for(const t of tags){
    if(key.legend.has(t)||t.h<2||t.h>30||!t.text.match(/\d/)||t.text.length>50)continue;
    const chunks=t.text.toUpperCase().replace(/\./g,'').split('+');
    if(chunks.length>2)continue;
    const labels:Note[]=[];
    for(const s of chunks){
      const code=s.trim().match(/^[\d\s"″'′/Ø⌀-]+([A-Z]{2,5})$/)?.[1];
      if(!code||!water.has(code))continue;
      const along=chunks.length===1?0:(labels.length?1:-1)*t.w*.25;
      labels.push({...t,x:t.x+t.u*along,y:t.y+t.v*along,code});
    }
    if(chunks.length===1)notes.push(...labels);
    else if(labels.length===2&&new Set(labels.map(t=>water.get(t.code))).size===2)pairs.push({t,notes:labels});
  }
  return {notes,pairs};
}

export function supplyStrokes(view:View,ops:Operators,sheet:SheetPixels,tags:Text[],layers:Record<string,string>,key:SheetKey):InkEvidence|undefined{
  const {notes,pairs}=hydraulicLabels(tags,key);
  if(notes.length<3||notes.length+pairs.length>240||ops.fnArray.length>270000||!sheet.width||!sheet.height)return;
  const vectors=finePaths(view,ops,layers,true);
  if(!vectors||vectors.orphan)return;
  const h=notes.map(t=>t.h).sort((a,b)=>a-b)[notes.length>>1];
  const hair=pairs.length>=2&&vectors.bars.filter(s=>s.pen===0).length>20;
  const use=(s:{pen:number;ink:string})=>hair?s.pen===0:chromatic(s.ink)&&s.pen<h*.3;
  const paths=vectors.paths.filter(use),bars=vectors.bars.filter(use);
  if(!bars.length||bars.length>10000||paths.length>25000)return;
  const points=ports(paths,h);
  const rows=merge(bars,h,hair,notes,points);
  if(rows.length<3||rows.length>1300)return;
  if(points.length<3||points.length>480)return;
  const service=(code:string)=>key.codes.get(code)??water.get(code);
  const visible=(p:Point)=>{
    const x=Math.floor(p.x*sheet.width/view.width),y=Math.floor(p.y*sheet.height/view.height);
    for(let j=Math.max(y-1,0);j<=Math.min(y+1,sheet.height-1);j++)for(let i=Math.max(x-1,0);i<=Math.min(x+1,sheet.width-1);i++){
      const c=sheet.pixels[j*sheet.width+i];
      if(c>>>24>155&&Math.min(c&255,c>>>8&255,c>>>16&255)<250)return true;
    }
    return false;
  };
  if(hair){
    // Consecutive plotting operations can differ by one device step.
    for(let i=rows.length-1;i>=0;i--){
      const r=rows[i];
      const same=rows.slice(0,i).find(s=>s.vertical===r.vertical&&Math.abs(s.at-r.at)<.19&&s.lo<=r.hi+.18&&s.hi>=r.lo-.18);
      if(same){same.lo=Math.min(same.lo,r.lo);same.hi=Math.max(same.hi,r.hi);rows.splice(i,1)}
    }
    const balloons=paths.filter(t=>!t.curves&&t.p.length>=6&&t.p.length<=9&&distance(t.p[0],t.p[t.p.length-1])<.25)
      .map(t=>{const x=t.p.map(p=>p.x),y=t.p.map(p=>p.y);
        return {x:(Math.min(...x)+Math.max(...x))/2,y:(Math.min(...y)+Math.max(...y))/2,w:Math.max(...x)-Math.min(...x)}});
    for(let i=rows.length-1;i>=0;i--)if(balloons.some(p=>p.w>h*1.7&&distance(foot(rows[i],p),p)<.33))rows.splice(i,1);
  }
  // Elongated loop at the end of a dimension leader. The two sides of
  // a loop straddle the duct or pipe; neither is a supply stroke.
  const calls:{tip:Point;vertical:boolean;pair:Note[]}[]=[];
  if(hair){
    const loops=paths.filter(q=>q.curves===1&&q.p.length===4&&distance(q.p[0],q.p[3])>h*.87&&distance(q.p[0],q.p[3])<h*3.2);
    if(loops.length>650)return;
    const pending=new Set<Row>();
    for(const a of loops){
      const p=a.p[0],q=a.p[3],vertical=Math.abs(q.y-p.y)>Math.abs(q.x-p.x);
      if(Math.min(Math.abs(q.x-p.x),Math.abs(q.y-p.y))>.27)continue;
      const opposite=loops.find(b=>b!==a&&distance(b.p[0],q)<h*.43&&distance(b.p[3],p)<h*.43&&distance(b.p[0],q)>h*.06);
      if(!opposite||opposite.id<a.id)continue;
      const tip={x:(p.x+q.x+opposite.p[0].x+opposite.p[3].x)*.25,y:(p.y+q.y+opposite.p[0].y+opposite.p[3].y)*.25};
      for(const row of rows){
        if(row.vertical!==vertical||Math.abs(across(row,tip)-row.at)>h*.09||Math.min(...ends.map(e=>Math.abs(axis(row,tip)-row[e])))>h*1.35)continue;
        pending.add(row);
        const start=xy(row,Math.abs(row.lo-axis(row,tip))>Math.abs(row.hi-axis(row,tip))?row.lo:row.hi);
        const legs=rows.filter(t=>t.vertical!==vertical&&distance(foot(t,start),start)<.26&&ends.some(e=>distance(xy(t,t[e]),start)<.26));
        const origins=[start];
        if(legs.length===1){
          const l=legs[0];
          origins.push(xy(l,Math.abs(l.lo-axis(l,start))>Math.abs(l.hi-axis(l,start))?l.lo:l.hi));
        }
        const matches=pairs.filter(({t})=>origins.some(a=>Math.abs(t.y-a.y)<h*.85&&Math.abs(Math.abs(t.x-a.x)-t.w*.5)<h*2.7));
        if(matches.length!==1)continue;
        if(legs.length===1&&origins.length===2&&Math.abs(matches[0].t.y-start.y)>h*.85)pending.add(legs[0]);
        calls.push({tip,vertical,pair:matches[0].notes});
      }
    }
    for(let i=rows.length-1;i>=0;i--)if(pending.has(rows[i]))rows.splice(i,1);
  }
  for(const t of notes){
    const options=rows.filter(s=>direction(s,t)&&between(s,axis(s,t))&&Math.abs(across(s,t)-s.at)<h*(hair?1.85:.18))
      .sort((a,b)=>distance(t,foot(a,t))-distance(t,foot(b,t)));
    if(options.length===0||options[1]&&distance(t,foot(options[1],t))-distance(t,foot(options[0],t))<h*.31)continue;
    assign(options[0],t);
  }
  const population=new Map<string,Set<string>>();
  for(const s of rows){
    const names=new Set(s.notes.map(n=>service(n.code)));
    if(names.size===1)s.name=[...names][0];
    if(!population.has(s.ink))population.set(s.ink,new Set());
    for(const n of names)if(n)population.get(s.ink)!.add(n);
  }
  if(!hair){
    // Learn the graphic convention on this sheet only. A single blue or
    // red line never proves its service, nor does the hue transfer to another PDF.
    for(const s of rows){
      const names=population.get(s.ink)!;
      if(names.size!==1||rows.filter(q=>q.ink===s.ink&&q.notes.length>0).length<2)continue;
      s.name=[...names][0];
    }
  }
  if(hair)for(const r of rows){
    if(!r.notes.length||r.vertical)continue;
    for(const t of rows)if(t.vertical&&r.name&&t.name===r.name&&between(t,r.at)&&
        Math.abs(r.hi-t.at)<h*.74&&r.hi>t.at)r.hi=t.at;
  }
  const anchored=rows.filter(s=>s.name&&s.notes.length);
  if(anchored.length<2)return;
  const pool=rows.filter(t=>[.15,.42,.8].some(f=>visible(xy(t,t.lo+len(t)*f))));
  // A real tee must end on a run. At a crossover leave both runs intact.
  // Allow the small gap of the printed connector or a centred jump over a
  // second service, never arbitrary nearest-neighbour snapping.
  const adj=new Map<Row,Set<Row>>(pool.map(r=>[r,new Set()]));
  for(const s of pool)for(const e of ends){
    const best=pool.filter(t=>s!==t&&t.vertical!==s.vertical&&s.ink===t.ink&&Math.abs(s.pen-t.pen)<.03&&
      between(t,s.at,hair?.23:2.5*s.pen)&&Math.abs(t.at-s[e])<=(hair?.25:s.pen*2.5));
    if(!best.length&&!hair){
      for(const t of pool){
        if(s.ink!==t.ink||t.vertical===s.vertical||!between(t,s.at,.25)||Math.abs(t.at-s[e])>h*.79)continue;
        if(pool.some(n=>n.ink!==s.ink&&n.vertical===t.vertical&&between(n,s.at)&&
          (n.at-s[e])*(n.at-t.at)<0&&Math.abs(n.at-s[e])<h*.32))best.push(t);
      }
    }
    if(best.length!==1)continue;
    const t=best[0];
    if(s.name&&t.name&&s.name!==t.name)continue;
    if(!hair){s[e]=t.at;t.lo=Math.min(t.lo,s.at);t.hi=Math.max(t.hi,s.at)}
    adj.get(s)!.add(t);adj.get(t)!.add(s);
  }
  if(hair){
    const targetRows=calls.map(c=>({...c,hits:pool.filter(t=>t.vertical!==c.vertical&&between(t,axis(t,c.tip))&&
      Math.abs(across(t,c.tip)-t.at)<h*1.64&&len(t)>h*5)})).filter(c=>c.hits.length===2);
    // Paired annotations give a set, not an ordering. Resolve the pair
    // only from an already identified run or from a proven connection.
    const propagate=()=>{
      for(let d=0;d<14;d++){
        const step=new Map<Row,string>();
        for(const row of pool)if(!row.name&&!row.notes.length){
          const types=new Set([...adj.get(row)!].map(r=>r.name).filter(Boolean));
          if(types.size===1)step.set(row,[...types][0]!);
        }
        for(const {hits,pair}of targetRows){
          const types=pair.map(n=>service(n.code));
          for(const [a,b] of [hits,hits.slice().reverse()]){
            if(!a.name||b.name||!types.includes(a.name))continue;
            const name=types.find(n=>n!==a.name);
            if(name&&(!step.has(b)||step.get(b)===name))step.set(b,name);
          }
        }
        if(!step.size)break;
        for(const [r,n]of step)r.name=n;
      }
    };
    propagate();
    for(const {tip,hits,pair}of targetRows){
      if(!hits[0].name||!hits[1].name||hits[0].name===hits[1].name||pair.some(n=>!hits.some(r=>r.name===service(n.code))))continue;
      for(const n of pair){
        const r=hits.find(t=>t.name===service(n.code))!;
        assign(r,n,tip);
        if(!anchored.includes(r))anchored.push(r);
      }
    }
  }
  const reached=new Set<Row>(anchored.filter(t=>adj.has(t)));
  for(const s of reached)for(const t of adj.get(s)!)if(t.name===s.name)reached.add(t);
  if(hair){
    // Isolated offset notes can be beside a dimension line. Demand
    // at least one labelled neighbour, a connector or a repeated label.
    for(const r of reached)if(r.notes.length<2&&!points.some(p=>distance(foot(r,p),p)<p.radius*1.1)&&
      ![...adj.get(r)!].some(t=>t.name===r.name&&reached.has(t)))reached.delete(r);
  }
  const group=(s:Row)=>'drawn/'+s.ink+'/'+s.name;
  const devices:InkEvidence['devices']=[];
  for(const p of points){
    const near=[...reached].filter(r=>r.ink===p.ink&&distance(p,foot(r,p))<=p.radius*1.1&&
      Math.abs(across(r,p)-r.at)<p.radius*.29);
    if(!near.length||near.length>2||!visible(p))continue;
    const s=near[0];
    if(near.length===2&&(!adj.get(s)?.has(near[1])||s.name!==near[1].name))continue;
    s.lo=Math.min(s.lo,axis(s,p));s.hi=Math.max(s.hi,axis(s,p));
    devices.push({at:{x:p.x,y:p.y},group:group(s),label:'Raccord terminal'});
  }
  if(devices.length<2||reached.size>250)return;
  return {runs:[...reached].map(s=>({a:xy(s,s.lo),b:xy(s,s.hi),service:s.name!,group:group(s),tags:s.notes})),devices};
}
