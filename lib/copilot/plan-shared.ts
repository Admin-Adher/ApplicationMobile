import { inside,crosses,type SheetPixels } from './plan-extract-raster';
import type { Interior, PlanFeature,Point } from './plan-intelligence';

type Hint=Interior&{sharedFor:[string,string]};

// Two coded workstations can occupy a single room. Look for an outer
// frame and uninterrupted space, rather than drawing a wall between names.
export function sharedWorkspaces(sheet:SheetPixels,features:PlanFeature[]):Hint[]{
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  if(!Number.isInteger(w)||!Number.isInteger(h)||w*h!==pixels.length||
     Math.min(w,h)<200||extent>8192||w*h>4_000_000)return [];
  const rooms=features.filter(f=>f.kind==='room'&&!f.candidate&&!f.reference);
  if(rooms.length<8||rooms.length>200)return [];
  const entries=rooms.map(f=>{
    const text=f.label.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase();
    const m=/(?:^|\s)([A-Z]{1,3})[-.]?\d{1,4}$/.exec(text);
    return {f,code:m?.[0].trim(),prefix:m?.[1],office:/\b(?:ASIST|ASSIST|DIREC|MANAGER|ENGINEER|INGENI|DEPART|ADMIN|OFFICE|BUREAU|OFICINA|GEREN)/.test(text),
      words:(text.slice(0,m?.index).match(/[A-Z]{6,}/g)??[])
        .filter(s=>!/^(ASIST|ASSIST|DIREC|MANAGER|DEPART|OFFICE|BUREAU|OFICINA|GEREN)/.test(s))};
  });
  const labels=entries.filter(a=>a.code&&!a.f.polygon?.length&&!a.f.confirmed&&!a.f.originalPoint&&a.words.length);
  if(new Set(entries.map(a=>a.code).filter(Boolean)).size<8)return [];
  const unit=Math.max(2,Math.round(extent*.002));
  const result:Hint[]=[];
  function frame(a:Point,b:Point){
    const horizontal=Math.abs(a.x-b.x)*w>Math.abs(a.y-b.y)*h;
    const u=(p:Point)=>Math.round((horizontal?p.y*h:p.x*w)/100);
    const v=(p:Point)=>Math.round((horizontal?p.x*w:p.y*h)/100);
    const left=Math.min(u(a),u(b)),right=Math.max(u(a),u(b));
    const top=Math.min(v(a),v(b)),bottom=Math.max(v(a),v(b));
    const d=bottom-top;
    if(![left,right,top,bottom].every(Number.isFinite)||d<extent*.016||d>extent*.055||right-left>d*.45||
       Math.min(left,top)<extent*.055||right>(horizontal?h:w)-extent*.055||bottom>(horizontal?w:h)-extent*.055)return;
    const gray=(x:number,y:number)=>{
      const p=pixels[horizontal?x*w+y:y*w+x];
      return p>>>24?((p&255)+(p>>>8&255)+(p>>>16&255))/3:255;
    };
    function edge(start:number,step:number,lo:number,hi:number,side:boolean){
      for(let t=unit;t<=d;t++){
        const s=start+step*t;
        let hits=0;
        for(let i=lo;i<hi;i++)if((side?gray(s,i):gray(i,s))<110)hits++;
        if(hits>=(hi-lo)*(side ? .43 : .72))return s-step;
      }
    }
    const l=edge(left,-1,top-unit,bottom+unit,true),r=edge(right,1,top-unit,bottom+unit,true);
    if(!l||!r||r-l<d*.65||r-l>d*1.65)return;
    const t=edge(top,-1,l,r,false),e=edge(bottom,1,l,r,false);
    if(!t||!e||e-t<1.4*d||e-t>2.8*d)return;
    // The two flanks and the end walls must actually exist. Require
    // a door-sized opening on a flank, with substantial wall on both sides.
    const side=(s:number,step:number)=>{
      let hits=0,run=0,gap=0,end=0;
      for(let i=t;i<e;i++){
        let dark=false;
        for(let j=0;j<=unit;j++)if(gray(s+step*j,i)<110)dark=true;
        if(dark){hits++;run=0}
        else if(++run>gap){gap=run;end=i}
      }
      return {valid:hits>=(e-t)*.72,door:gap>=unit*2&&gap<=unit*7&&end-gap>t+unit&&end<e-unit};
    }
    const first=side(l,-1),second=side(r,1);
    if(!first.valid||!second.valid||(!first.door&&!second.door))return;
    let grayDetail=0,n=0;
    const columns=new Uint16Array(r-l);
    for(let i=t+unit;i<e-unit;i++){
      let row=0;
      for(let j=l+unit;j<r-unit;j++){
        const value=gray(j,i);
        if(value<130){row++;columns[j-l]++}
        if(value>145&&value<225)grayDetail++;
        n++;
      }
      if(row>(r-l-2*unit)*.48)return;
    }
    if(grayDetail<n*.045||columns.some(n=>n>(e-t-2*unit)*.48))return;
    const point=(x:number,y:number)=>({x:Math.round((horizontal?y:x)*100000/w)/1000,y:Math.round((horizontal?x:y)*100000/h)/1000});
    const p=[point(l+1,t+1),point(r-1,t+1),point(r-1,e-1),point(l+1,e-1)];
    if(!inside(a,p)||!inside(b,p))return;
    for(const f of rooms){
      if(f===a||f===b)continue;
      if(inside(f,p)||f.polygon?.length&&(inside(f.polygon[0],p)||inside(p[0],f.polygon)||crosses(p,f.polygon)))return;
    }
    return {...point((l+r)/2,(t+e)/2),polygon:p};
  }
  let budget=60;
  for(let i=0;i<labels.length;i++)for(let j=i+1;j<labels.length;j++){
    const a=labels[i],b=labels[j];
    if(!a.office||!b.office||a.prefix!==b.prefix||a.code===b.code||a.f.id===b.f.id||!a.words.some(s=>b.words.includes(s)))continue;
    if(--budget<0)return result;
    const area=frame(a.f,b.f);
    if(area)result.push({...area,sharedFor:[a.f.id,b.f.id],clue:'closed',supplement:true});
  }
  return result;
}
