import {risers} from './plan-fire-risers';
import {inlineMains} from './plan-fire-inline';
import {preaction} from './plan-fire-preaction';
import {readWords} from './plan-letter-shapes';
import {uprightSprinklers} from './plan-fire-upright';
import {sprinklerMains} from './plan-fire-mains';
import {geometricFire} from './plan-fire-geometry';
import {discSprinklers} from './plan-fire-ink-discs';
import type {Operators} from '../plan-extract-vector';
import type {SheetPixels} from '../plan-extract-raster';
import type {InkEvidence} from '../plan-ink-types';
import type {Point} from '../plan-intelligence';
import {firePaths,distance,middle,type Path,type View} from './plan-fire-ink-paths';

type Tag=Point&{h:number;w:number;u:number;v:number;text:string};
type Mark={code:string;tag:Point;target?:Point;h:number;u:number;v:number};
type Edge={a:Point;b:Point;id:number;marks:Mark[]};
const along=(m:Mark,p:Point)=>(p.x-m.tag.x)*m.u+(p.y-m.tag.y)*m.v;
const across=(m:Mark,p:Point)=>Math.abs((p.x-m.tag.x)*m.v-(p.y-m.tag.y)*m.u);
function foot(e:Edge,p:Point){
  const u=e.b.x-e.a.x,v=e.b.y-e.a.y;
  const t=Math.max(0,Math.min(1,((p.x-e.a.x)*u+(p.y-e.a.y)*v)/(u*u+v*v)));
  return {x:e.a.x+t*u,y:e.a.y+t*v};
}
const gap=(e:Edge,p:Point)=>distance(foot(e,p),p);
const end=(p:Path)=>p.pts[p.pts.length-1];

// SHX lettering can be exported as pen movements, with no text item.
// Check the paired S and P outlines in the local writing frame. Require
// either a preceding closed D, or two quote strokes and a dimension.
function letters(paths:Path[],tags:Tag[]){
  const marks:Mark[]=[];
  for(const t of tags){
    const s=t.text.toUpperCase().replace(/\s/g,'');
    if(s==='DSP'||/^\d{1,2}(?:-?\d\/\d)?["″]SP$/.test(s))
      marks.push({tag:{x:t.x,y:t.y},code:s==='DSP'?'DSP':'SP',h:t.h,u:t.u,v:t.v});
  }
  for(let i=2;i<paths.length;i++){
    const p=paths[i].pts,s=paths[i-1].pts,d=paths[i-2].pts;
    if(p.length!==11||s.length!==20)continue;
    const h=distance(p[0],p[1]),u=(p[1].y-p[0].y)/-h,v=(p[1].x-p[0].x)/h;
    if(!(h>2&&h<24))continue;
    const m={tag:p[0],h,u,v,code:'SP'};
    if(Math.abs(along(m,p[10]))>.08*h||Math.abs(across(m,p[10])/h-.48)>.08||
      Math.abs(across(m,s[0])/h-.86)>.08||Math.abs(across(m,s[19])/h-.14)>.08||
      along(m,s[0])>-.12*h||along(m,s[0])<-.45*h||along(m,s[19])>-.60*h||along(m,s[19])< -1.2*h)continue;
    const dry=d.length===13&&distance(d[0],d[12])<.08*h&&Math.abs(distance(d[0],d[1])-h)<.12*h&&across(m,d[0])<.12*h;
    if(!dry&&(i<4||d.length!==8||paths[i-3].pts.length!==8||distance(d[0],paths[i-3].pts[0])>.55*h))continue;
    let first=i-2;
    if(!dry){
      first=i-4;
      if(paths[first].pts.length===14&&first>=4&&paths[first-1].pts.length===2&&
        paths[first-2].pts.length===4&&paths[first-3].pts.length===2&&paths[first-4].pts.length===4&&
        distance(paths[first-4].pts[0],p[0])<7*h)first-=4;
    }
    const a=along(m,paths[first].pts[0]),b=along(m,p[5]);
    if(a>=0||a< -8*h)continue;
    const tag={x:p[0].x+u*(a+b)/2+v*h/2,y:p[0].y+v*(a+b)/2-u*h/2};
    marks.push({...m,tag,code:dry?'DSP':'SP'});
  }
  return marks;
}

export function fireInk(view:View,ops:Operators,sheet:SheetPixels,tags:Tag[],layers:Record<string,string>,budget=65000):InkEvidence|undefined {
  if(!sheet.width||!sheet.height||sheet.width*sheet.height!==sheet.pixels.length)return;
  const fireSheet=tags.some(t=>/\b(?:FIRE PROTECTION|SPRINKLERS?|PROTECTION INCENDIE|EXTINCTION AUTOMATIQUE)\b/i.test(t.text));
  if(fireSheet&&tags.filter(t=>/ RISER$/i.test(t.text)).length>=2){
    const bank=risers(view,firePaths(view,ops,layers,true,true,true,true,true),sheet,tags);
    if(bank)return bank;
  }
  if(!tags.length||fireSheet&&tags.filter(t=>/^(?:SP|SPR|SK|DSP)$/i.test(t.text)).length>=3){
    const fg=firePaths(view,ops,layers,true,true,true,true,true);
    const words=tags.length?tags:readWords(fg.filter(p=>!p.oval).map(p=>({p:p.pts,pen:p.width})),['SP','SPR','SK','DSP','SPRINKLER']);
    const inline=inlineMains(view,fg,sheet,words);
    if(inline)return inline;
  }
  if(fireSheet&&tags.filter(t=>/(?:^|[\s"″])(?:SPR?|SK|SPRINKLER)\.?(?:\s+MAIN)?$/i.test(t.text)).length>=2){
    const strokes=firePaths(view,ops,layers,true,true,true);
    const upright=uprightSprinklers(view,strokes,sheet,tags,budget);
    if(upright)return upright;
    const mains=sprinklerMains(view,strokes,sheet,tags,budget);
    if(mains)return mains;
  }
  if(sheet.width*sheet.height===sheet.pixels.length&&tags.some(t=>/\b(?:FIRE PROTECTION|FIRE SPRINKLER|SPRINKLER (?:PLAN|LEGEND)|PROTECTION INCENDIE|EXTINCTION AUTOMATIQUE)\b/i.test(t.text))){
    const drawn=geometricFire(view,firePaths(view,ops,layers,false,true),sheet,tags,budget);
    if(drawn)return drawn;
  }
  // A single text item may be a whole annotation. Estimate each token
  // along its own baseline rather than applying the centre of the note
  // to words from different positions. For plotted fonts exclude rings
  // overlapping the letterforms before invoking the shared classifier.
  const title=fireSheet||tags.some(t=>/^(?:SP|FP)[ -]?\d{2,4}(?:\.\d+)?$/i.test(t.text));
  if(title&&(tags.length<250||tags.some(t=>/\b(?:DRY|WET|PA)\b/i.test(t.text)))){
    const paths=firePaths(view,ops,layers,true,true,true,true);
    const words:Tag[]=[];
    for(const t of tags)for(const m of t.text.toUpperCase().matchAll(/\b(?:DRY|WET|PA|SP|DSP|PIPE|SPRINKLER)\b/g)){
      const step=t.w/t.text.length,mid=step*(m.index+m[0].length/2)-t.w/2;
      words.push({...t,x:t.x+t.u*mid,y:t.y+t.v*mid,w:step*m[0].length,text:m[0]});
    }
    if(paths.length>100&&words.filter(t=>t.text==='PA').length<2){
      const drawn=readWords(paths.filter(p=>!p.oval).map(p=>({p:p.pts,pen:p.width})),['PA','WET','DRY','PIPE','SPRINKLER','SP','DSP']);
      words.push(...drawn);
      if(drawn.some(t=>t.text==='SPRINKLER')||fireSheet){
        const upright=uprightSprinklers(view,paths,sheet,drawn,budget);
        if(upright)return upright;
      }
    }
    const dry=preaction(view,paths,sheet,words,budget);
    if(dry)return dry;
  }
  if(tags.some(t=>/\bSPRINKLER (?:PART )?PLANS?\b/i.test(t.text))&&
    tags.some(t=>/\d\s*["″]\s*SPR?\.?\s+(DN|UP)\b/i.test(t.text))){
    const discs=discSprinklers(view,firePaths(view,ops,layers,true),sheet,tags);
    if(discs)return discs;
  }
  if(!tags.some(t=>/\b(?:FIRE PROTECTION|SPRINKLER (?:PLAN|LEGEND)|PROTECTION INCENDIE)\b/i.test(t.text))||
    sheet.width*sheet.height!==sheet.pixels.length)return;
  const paths=firePaths(view,ops,layers),marks=letters(paths,tags);
  if(marks.length<2||marks.length>500)return;
  // A repeated, half-hatched circle is a stronger head signature than
  // a circle alone. Use its size and stroke weight to find the pipe pen.
  const heads:{at:Point;r:number;w:number}[]=[],leaders=new Set<number>();
  const calls:{at:Point;m:Mark}[]=[];
  for(let i=0;i<paths.length-1;i++){
    const p=paths[i],q=paths[i+1];
    if(!p.oval)continue;
    const at=middle(p.pts[0],p.pts[2]),r=distance(at,p.pts[0]),s=distance(at,p.pts[1]);
    if(r<1||r>20||s<.5||s>20)continue;
    if(Math.abs(r-s)<.06*r){
      if(q.pts.length!==2||distance(middle(q.pts[0],end(q)),at)>.1*r||Math.abs(distance(q.pts[0],at)-r)>.1*r)continue;
      const hatch=paths.slice(i+2,i+12).filter(st=>st.pts.length===2&&st.width===p.width&&
        st.pts.every(x=>distance(x,at)<1.1*r));
      if(hatch.length>=6){
        heads.push({at,r,w:p.width});
        // Removing the layers must not turn a hatch or diameter into a branch.
        for(let j=i+1;j<paths.length&&j<i+90;j++){
          const stroke=paths[j];
          if(stroke.oval||!stroke.pts.every(x=>distance(x,at)<1.1*r))break;
          leaders.add(j);
        }
      }
    }else if(q.pts.length<=3&&distance(q.pts[0],at)<Math.max(r,s)*1.3){
      leaders.add(i+1);
      const hits=marks.filter(m=>m.code==='SP'&&across(m,end(q))<.55*m.h&&
        along(m,end(q))<-.6*m.h&&along(m,end(q))> -5.2*m.h);
      if(hits.length===1)calls.push({at,m:hits[0]});
    }
  }
  if(heads.length<3||heads.length>500||calls.length<2)return;
  const ref=heads[Math.floor(heads.length/2)],d=2*ref.r;
  const raw:Edge[]=[];
  for(let i=0;i<paths.length;i++){
    const p=paths[i];
    if(leaders.has(i)||p.oval||p.pts.length>4||Math.abs(p.width-ref.w)>.08*ref.w||
      /(?:TEXT|MFP-HEADS)$/i.test(p.source))continue;
    if(!p.pts.some((v,j)=>j>0&&distance(v,p.pts[j-1])>.72*d))continue;
    if(p.pts.length===2&&distance(p.pts[0],end(p))<1.10*d&&
      heads.some(h=>distance(h.at,middle(p.pts[0],end(p)))<.10*d))continue;
    if(p.pts.length>=3&&p.pts.some((v,j)=>j>0&&distance(v,p.pts[j-1])<.38*d))continue;
    for(let j=1;j<p.pts.length;j++){
      const a=p.pts[j-1],b=p.pts[j];
      if(distance(a,b)>.38*d)raw.push({a,b,id:i,marks:[]});
    }
  }
  if(raw.length>2500)return;
  // Recover the recurring dash gap from aligned consecutive paths.
  function space(a:Edge,b:Edge){
    const len=distance(a.a,a.b),x=(a.b.x-a.a.x)/len,y=(a.b.y-a.a.y)/len;
    if([b.a,b.b].some(p=>Math.abs((p.x-a.a.x)*y-(p.y-a.a.y)*x)>.035*d))return Infinity;
    if((b.b.x-b.a.x)*x+(b.b.y-b.a.y)*y<0)return Infinity;
    return (b.a.x-a.b.x)*x+(b.a.y-a.b.y)*y;
  }
  const counts=new Map<number,number>();
  for(let i=1;i<raw.length;i++){
    const a=raw[i-1],b=raw[i],n=space(a,b);
    if(b.id===a.id+1&&n>.35*d&&n<1.6*d&&distance(a.a,a.b)>n&&distance(b.a,b.b)>n){
      const k=Math.round(n*5);
      counts.set(k,(counts.get(k)??0)+1);
    }
  }
  const cadence=[...counts].sort((a,b)=>b[1]-a[1])[0];
  const edges:Edge[]=[];
  for(const e of raw){
    const last=edges[edges.length-1];
    if(last&&e.id===last.id+1){
      const n=space(last,e);
      if((n>=-.35*d&&n<.1*d)||(cadence&&cadence[1]>=5&&Math.abs(n-cadence[0]/5)<.055*d)){
        last.b=e.b;last.id=e.id;continue;
      }
    }
    edges.push(e);
  }
  if(edges.length>1200)return;
  for(const c of calls){
    const hits=edges.filter(e=>gap(e,c.at)<.36*d);
    if(hits.length===1)hits[0].marks.push({...c.m,target:foot(hits[0],c.at)});
  }
  // DSP interrupts its own baseline. Reject isolated swatches and
  // allow a break only when two distinct ends straddle the text.
  for(const m of marks)if(m.code==='DSP'){
    const near=edges.filter(e=>across(m,e.a)<.28*m.h&&across(m,e.b)<.28*m.h&&
      Math.min(Math.abs(along(m,e.a)),Math.abs(along(m,e.b)))<1.8*m.h);
    if(near.length!==2)continue;
    const ends=near.map(e=>distance(m.tag,e.a)<distance(m.tag,e.b)?e.a:e.b);
    if(along(m,ends[0])*along(m,ends[1])>=0||distance(ends[0],ends[1])<1.9*m.h)continue;
    const first=near[0],second=near[1];
    if(space(first,second)<1.9*m.h||space(first,second)>3.5*m.h)continue;
    if([...first.marks,...second.marks].some(t=>t.code!==m.code))continue;
    first.b=second.b;first.marks.push(...second.marks,m);edges.splice(edges.indexOf(second),1);
  }
  const visible=(p:Point)=>{
    const x=Math.floor(p.x*sheet.width/view.width),y=Math.floor(p.y*sheet.height/view.height);
    for(let j=Math.max(0,y-1);j<=Math.min(y+1,sheet.height-1);j++)for(let i=Math.max(0,x-1);i<=Math.min(x+1,sheet.width-1);i++){
      const c=sheet.pixels[j*sheet.width+i];
      if(c>>>24&&(c&255)+(c>>>8&255)+(c>>>16&255)<3*202)return true;
    }
    return false;
  };
  // With no layer boundaries, crowded short strokes inside valve
  // symbols can touch the pipe without belonging to its centreline.
  const dense=new Set<Edge>();
  for(const a of edges){
    if(paths[a.id].source||a.marks.length||distance(a.a,a.b)>2.5*d)continue;
    const c=middle(a.a,a.b);
    if(edges.filter(b=>distance(c,b.a)<2*d&&distance(c,b.b)<2*d).length>=5)dense.add(a);
  }
  const points=heads.filter(h=>Math.abs(h.r-ref.r)<.1*d&&visible(h.at));
  const result:InkEvidence={runs:[],devices:[]};
  const covered=dense;
  for(const start of edges){
    if(covered.has(start))continue;
    const part=[start];covered.add(start);
    for(const a of part){
      for(const b of edges)if(!covered.has(b)&&
        (gap(a,b.a)<=.60||gap(a,b.b)<=.60||gap(b,a.a)<=.60||gap(b,a.b)<=.60)){
        covered.add(b);part.push(b);
      }
    }
    const terminals=points.filter(h=>part.some(e=>gap(e,h.at)<.5*d));
    const dry=part.some(e=>e.marks.some(m=>m.code==='DSP'));
    const wet=part.some(e=>e.marks.some(m=>m.code==='SP'));
    if(dry&&wet||!wet&&!dry||dry&&part.length<2||wet&&!terminals.length)continue;
    const group=dry?'sprinkler-dry':'sprinkler';
    for(const e of part){
      const tags=e.marks.map(m=>({...m.tag,code:m.code,...(m.target?{target:m.target}:{})}));
      if(!visible(e.a)&&!visible(e.b)&&!visible(middle(e.a,e.b)))continue;
      result.runs.push({a:e.a,b:e.b,group,service:'Réseau incendie',...(tags.length?{tags}:{})});
    }
    for(const h of terminals){
      const best=part.reduce((a,b)=>gap(a,h.at)<gap(b,h.at)?a:b);
      const at=foot(best,h.at);
      // The pipe must reach the inner third of a uniquely identified head.
      // Keep the true centre and the contact point separate.
      if(distance(h.at,at)<=Math.min(1,h.r/3)&&!edges.some(s=>s!==best&&gap(s,h.at)<h.r))
        result.devices.push({at:h.at,port:at,label:'Sprinkler',group});
    }
  }
  return result.runs.length?result:undefined;
}
