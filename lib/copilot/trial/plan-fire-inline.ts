import {distance,middle,type Path,type View} from './plan-fire-ink-paths';
import {gap,near,seen,service,type FireText,type Edge} from './plan-fire-upright';
import type {SheetPixels} from '../plan-extract-raster';
import type {InkEvidence} from '../plan-ink-types';
import type {Point} from '../plan-intelligence';

export type Bar={cross:number;lo:number;hi:number;vertical:boolean;pen:number;source:string};
export const along=(b:Bar,p:Point)=>b.vertical?p.y:p.x;
export const offset=(b:Bar,p:Point)=>Math.abs((b.vertical?p.x:p.y)-b.cross);
export const xy=(b:Bar,u:number)=>b.vertical?{x:b.cross,y:u}:{x:u,y:b.cross};
export const line=(b:Bar,group:string):Edge=>({a:xy(b,b.lo),b:xy(b,b.hi),service,group,pen:b.pen});
export function bars(paths:Path[],minLength:number){
  const groups=new Map<string,Bar[]>();
  let count=0;
  for(const p of paths){
    if(p.oval||p.pts.length>4)continue;
    for(let i=1;i<p.pts.length;i++){
      const a=p.pts[i-1],b=p.pts[i];
      if(distance(a,b)<minLength||Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))>.025)continue;
      const vertical=Math.abs(a.x-b.x)<.025,cross=vertical?a.x:a.y;
      const key=[vertical,Math.round(cross*20),p.width.toFixed(2),p.source].join('|');
      const [lo,hi]=[vertical?a.y:a.x,vertical?b.y:b.x].sort((a,b)=>a-b);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key)!.push({cross,lo,hi,vertical,pen:p.width,source:p.source});
      if(++count>6500)return [];
    }
  }
  return [...groups.values()].map(g=>g.sort((a,b)=>a.lo-b.lo));
}

// An in-line name can be horizontal even on a vertical main. Require
// two facing tips with the same pen and a unique word inside the break.
export function inlineMains(view:View,paths:Path[],sheet:SheetPixels,tags:FireText[]):InkEvidence|undefined {
  const hints=tags.filter(t=>/^(?:SP|SPR|SK|DSP)$/i.test(t.text)&&t.h>2&&t.h<25);
  if(hints.length<3||hints.length>350||!tags.some(t=>/\b(?:SPRINKLERS?|FIRE PROTECTION)\b/i.test(t.text)))return;
  const h=hints.map(t=>t.h).sort((a,b)=>a-b)[Math.floor(hints.length/2)];
  const runs:Edge[]=[];
  const groups=bars(paths,h*1.6);
  for(const group of groups){
    let current=group[0],marks:FireText[]=[];
    const emit=()=>{
      if(!marks.length)return;
      const e=line(current,'inline-'+current.source);
      if(![current.lo+h,current.hi-h].every(t=>seen(view,sheet,xy(current,t))))return;
      e.tags=marks.map(({x,y,text})=>({x,y,code:text.toUpperCase()}));
      runs.push(e);
    };
    for(const next of group.slice(1)){
      const length=next.lo-current.hi;
      if(length<.1){current.hi=Math.max(current.hi,next.hi);continue}
      const matches=hints.filter(t=>offset(current,t)<.23*t.h&&
        Math.abs(along(current,t)-(next.lo+current.hi)*.5)<.44*t.h&&length>=t.h*.9&&length<t.h*3.4);
      if(matches.length===1){marks.push(matches[0]);current.hi=next.hi}
      else{emit();current=next;marks=[]}
    }
    emit();
  }
  if(runs.length<3||runs.length>250)return;
  const devices:InkEvidence['devices']=[];
  const segments=groups.flat();
  for(const p of paths){
    if(p.oval||p.pts.length<4||p.pts.length>5)continue;
    const [a,b,c,d,e]=p.pts;
    const w=distance(a,b),l=distance(b,c);
    if(w<.35*h||w>2*h||Math.abs(w-distance(c,d))>.12*w||l<.8*h||l>3*h)continue;
    const valve=e&&distance(a,e)<.08*w&&distance(middle(a,d),middle(b,c))<.08*w&&
      distance(middle(a,b),middle(c,d))>.75*w;
    const cap=!e&&distance(a,d)>.9*l&&distance(a,d)<1.1*l&&
      Math.abs((a.x-b.x)*(b.x-c.x)+(a.y-b.y)*(b.y-c.y))<.12*w*l;
    if(!valve&&!cap)continue;
    const at=valve?middle(a,d):middle(b,c);
    const matches=runs.filter(r=>r.group==='inline-'+p.source&&Math.abs(r.pen-p.width)<.05&&
      near(at,r)<(cap?.4:.9)*l&&gap(r,at)<=(cap?.4:.9)*l&&
      Math.abs((r.b.x-r.a.x)*(at.y-r.a.y)-(r.b.y-r.a.y)*(at.x-r.a.x))<.14*l*distance(r.a,r.b));
    if(matches.length!==1||!seen(view,sheet,at))continue;
    const r=matches[0];
    const port=distance(at,r.a)<distance(at,r.b)?r.a:r.b;
    if(cap&&distance(port,at)>.25*l)continue;
    if(valve){
      const other={x:at.x*2-port.x,y:at.y*2-port.y};
      const tail=segments.filter(b=>b.source===p.source&&Math.abs(b.pen-r.pen)<.05&&
        offset(b,other)<.12&&offset(b,port)<.12&&Math.min(Math.abs(b.lo-along(b,other)),Math.abs(b.hi-along(b,other)))<.17);
      if(tail.length===1){
        const edge=line(tail[0],r.group);
        if(seen(view,sheet,middle(edge.a,edge.b))&&!runs.some(m=>near(edge.a,m)<.2&&near(edge.b,m)<.2))runs.push(edge);
      }
    }
    if(devices.length>=300||runs.length>500)return;
    devices.push({at:cap?port:at,port,radius:l*.5,group:r.group,label:cap?'Bouchon':'Vanne'});
  }
  if(devices.length>=2)return {runs,devices};
}
