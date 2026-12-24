import { inside,crosses,type SheetPixels } from './plan-extract-raster';
import type { PlanFeature,Point } from './plan-intelligence';

type Bay={source:string;polygon:Point[]};

// A leader printed at a loading apron may point at the open edge of a
// recess. Offer only the visible inset, excluding the apron and the leader.
// Its review polygon describes an area, never a fourth wall or a room.
export function openBays(sheet:SheetPixels,features:PlanFeature[]):Bay[]{
  const {width:w,height:h,pixels}=sheet,m=Math.max(w,h);
  if(!Number.isInteger(w)||!Number.isInteger(h)||w*h!==pixels.length||
     Math.min(w,h)<320||m>8192||w*h>4_000_000)return [];
  const rooms=features.filter(f=>f.kind==='room'&&!f.candidate&&!f.reference);
  if(rooms.length<3||rooms.length>200||rooms.some(f=>(f.polygon?.length??0)>128))return [];
  const loading=rooms.filter(f=>{
    if(f.confirmed||f.originalPoint||f.polygon?.length||!Number.isFinite(f.x)||!Number.isFinite(f.y))return false;
    const label=f.label.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase();
    return /\s[A-Z]{1,3}[-.]?\d{1,4}$/.test(label)&&
      /\b(?:LOADING (?:AREA|DOCK|BAY)|QUAI DE (?:DE)?CHARGEMENT|CARGA\s*(?:\/|Y|-)\s*DESCARGA|MUELLE DE CARGA)\b/.test(label);
  });
  if(!loading.length||loading.length>12)return [];
  const u=Math.max(2,Math.round(m*.0025)),outputs:Bay[]=[];
  function recess(f:PlanFeature,dx:number,dy:number){
    const ox=Math.round(f.x*w/100),oy=Math.round(f.y*h/100);
    const pixel=(x:number,y:number)=>{
      const i=ox+dx*x+dy*y,j=oy+dy*x-dx*y;
      if(i<0||i>=w||j<0||j>=h)return 255;
      const p=pixels[j*w+i];
      return p>>>24?((p&255)+(p>>>8&255)+(p>>>16&255))/3:255;
    };
    // Two substantial, parallel wall faces with a wide gap between them.
    function side(sign:number){
      let last=0;
      for(let x=u*2;x<=m*.17;x++){
        let support=0;
        for(let y=u;y<m*.045;y++)if(pixel(x*sign,y)<135)support++;
        if(support<(m*.045-u)*.48)continue;
        if(last&&x-last<=u)return sign*last;
        last=x;
      }
    }
    const l=side(-1),r=side(1);
    if(!l||!r||r-l<m*.05||r-l>m*.20)return;
    const width=r-l;
    const horizontal=(y:number,x0:number,x1:number)=>{
      let dark=0;
      for(let x=x0;x<x1;x++)if(pixel(x,y)<135)dark++;
      return dark/(x1-x0);
    };
    // Both side walls return away from the recess at its open end.
    let open=false;
    for(let y=-u;y<=u;y++){
      if(horizontal(y,l-5*u,l)>.6&&horizontal(y,r,r+5*u)>.6&&horizontal(y,l,r)<.16)open=true;
      if(horizontal(y,l,r)>.45)return;
    }
    if(!open)return;
    let back=0;
    for(let y=u;y<=Math.min(m*.17,width*1.6);y++){
      const support=horizontal(y,l,r);
      if(support<.62)continue;
      if(y<Math.max(m*.04,width*.37)||horizontal(y+1,l,r)<.62)return;
      back=y;break;
    }
    if(!back)return;
    const columns=new Uint16Array(width);
    let count=0,n=0;
    for(let y=u+1;y<back-u;y++){
      let row=0;
      for(let x=l+u;x<r-u;x++){
        const v=pixel(x,y);
        if(v<140){row++;columns[x-l]++}
        if(v<228)count++;
        n++;
      }
      if(row>width*.22)return;
    }
    if(!n||count>n*.10||columns.some(n=>n>back*.22))return;
    for(const sign of [-1,1]){
      let support=0;
      for(let y=u;y<back;y++){
        let dark=0;
        for(let x=0;x<=u;x++)if(pixel((sign===1?r:l)+x*sign,y)<135)dark++;
        if(dark>=2)support++;
      }
      if(support<(back-u)*.54)return;
    }
    const point=(x:number,y:number)=>({x:Math.round((ox+dx*x+dy*y)*1e5/w)/1000,y:Math.round((oy+dy*x-dx*y)*1e5/h)/1000});
    const p=[point(l+1,back-1),point(r-1,back-1),point(r-1,u+1),point(l+1,u+1)];
    if(p.some(a=>a.x<=0||a.x>=100||a.y<=0||a.y>=100))return;
    if(rooms.some(g=>inside(g,p)||g.polygon?.length&&(inside(g.polygon[0],p)||inside(p[0],g.polygon)||crosses(p,g.polygon))))return;
    return p;
  }
  for(const f of loading){
    const candidates:Point[][]=[];
    for(const [x,y] of [[1,0],[0,1],[-1,0],[0,-1]]){
      const shape=recess(f,x,y);
      if(shape)candidates.push(shape);
    }
    if(candidates.length===1)outputs.push({source:f.id,polygon:candidates[0]});
  }
  return outputs;
}
