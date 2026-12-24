import { inside,crosses,type SheetPixels } from './plan-extract-raster';
import type { PlanFeature,Point } from './plan-intelligence';

type Band={a:number;b:number;left:number;right:number;count:number};
type Run={a:number;b:number};
type Cell={l:number;r:number;t:number;b:number};

// A neighbouring part of a building may be screened in light grey.
// Look for multiple detailed bays enclosed by the SAME faint linework.
// These are review-only sectors. No transferred names, usage or pins.
export function screenedAreas(sheet:SheetPixels,features:PlanFeature[]):Point[][]{
  const {width:w,height:h,pixels}=sheet,m=Math.max(w,h);
  if(!Number.isInteger(w)||!Number.isInteger(h)||w*h!==pixels.length||
     Math.min(w,h)<320||m>8192||w*h>4_000_000)return [];
  const rooms=features.filter(f=>f.kind==='room'&&!f.candidate&&!f.reference);
  if(rooms.length<8||rooms.length>200||rooms.some(f=>(f.polygon?.length??0)>128))return [];
  const codes=rooms.map(f=>/(?:^|\s)([A-Z]{1,3}[-.]?\d{1,4})$/i.exec(f.label.trim())?.[1].toUpperCase());
  if(new Set(codes.filter(Boolean)).size<8)return [];
  const ink=new Uint8Array(w*h),u=Math.max(1,Math.round(m*.001));
  for(let i=0;i<ink.length;i++){
    const p=pixels[i],v=p>>>24?((p&255)+(p>>>8&255)+(p>>>16&255))/3:255;
    ink[i]=v>=238?0:v>150?1:2;
  }
  // Merge nearby parallel strokes and short breaks from callouts.
  const bands:Band[]=[];
  for(let y=0;y<h;y++){
    let first=-1,last=-1,n=0;
    for(let x=0;x<=w;x++){
      if(x<w&&ink[y*w+x]===1){
        if(first<0)first=x;
        last=x;n++;continue;
      }
      if(first<0||x<w&&x-last<=m*.011)continue;
      const len=last+1-first;
      if(len>=m*.085&&len<m*.33&&n>=len*.70){
        const band=bands.find(z=>y-z.b<=m*.003&&Math.abs(z.left-first)+Math.abs(z.right-last-1)<m*.082);
        if(band){
          band.b=y;
          band.left+=(first-band.left)/++band.count;
          band.right+=(last+1-band.right)/band.count;
        }else bands.push({a:y,b:y,left:first,right:last+1,count:1});
        if(bands.length>160)return [];
      }
      first=-1;n=0;
    }
  }
  // Each divider needs several columns of consistent grey, or a clear
  // black return wall. Thin axes and the sides of shelves are too weak.
  function row(a:Band,b:Band,left:number,right:number){
    const t=a.b+1,end=b.a,dh=end-t;
    const runs:Run[]=[];
    const gap=Math.max(1,Math.round(u*.5));
    let black=false;
    for(let x=Math.max(0,left-u*8);x<=Math.min(right+u*8,w-1);x++){
      let faint=0,dark=0;
      for(let y=t;y<end;y++){
        const v=ink[y*w+x];
        if(v===1)faint++;if(v===2)dark++;
      }
      if(faint<dh*.75&&dark<dh*.9)continue;
      if(dark>=dh*.9&&(Math.abs(x-left)<=u*8||Math.abs(x-right)<=u*8))black=true;
      const last=runs[runs.length-1];
      if(last&&x-last.b<=gap+1)last.b=x;
      else runs.push({a:x,b:x});
    }
    if(!black)return;
    const posts=runs.filter(z=>z.b-z.a+1>=u+1);
    // Outer posts and their returns must both be visible.
    const start=posts.find(z=>Math.abs(z.a-left)<=u*8);
    const stop=posts.slice().reverse().find(z=>Math.abs(z.b-right)<=u*8);
    if(!start||!stop)return;
    const edges=[start,...posts.filter(p=>p.a-start.b>m*.017&&stop.a-p.b>m*.017),stop];
    if(edges.length<4||edges.length>11)return;
    // A missing narrow wall can merge two neighbouring bays. Withhold
    // the whole group if the repetitive spacing is no longer credible.
    const widths=edges.slice(1).map((edge,i)=>edge.a-edges[i].b-1);
    if(Math.max(...widths)>1.5*Math.min(...widths))return;
    const cells:Cell[]=[];
    for(let i=1;i<edges.length;i++){
      const l=edges[i-1].b+1,r=edges[i].a;
      const width=r-l;
      if(width<m*.019||width>m*.07||width<dh*.32||width>dh*2)return;
      // Reject blank grids, solid fills and busy foreground schedules.
      // An internal cross-wall must be supported across this bay itself.
      let detail=0,heavy=0,samples=0,split=0,run=0,peak=0;
      for(let y=t+u*2;y<end-u*2;y++){
        let grey=0;
        for(let x=l+u*2;x<r-u*2;x++){
          const v=ink[y*w+x];
          if(v===1)grey++;
          if(v===2)heavy++;
          samples++;
        }
        detail+=grey;
        const f=grey/(width-4*u);
        if(f>=.60&&Math.min(y-t,end-y)>=m*.018){
          peak=Math.max(peak,f);
          if(++run>=u+1&&peak>.83){
            if(split&&y-split>u*3)return;
            split=y-Math.floor(run/2);
          }
        } else {run=0;peak=0}
      }
      if(detail<samples*.055||detail>samples*.36||heavy>samples*.15)return;
      if(split)cells.push({l,r,t,b:split-u+1},{l,r,t:split+u+1,b:end});
      else cells.push({l,r,t,b:end});
    }
    return {cells,edges};
  }
  const eligible=bands.filter(b=>b.count>=2&&b.b-b.a<=m*.009);
  if(eligible.length>48)return [];
  const aligned=(p:Band,q:Band)=>Math.abs(p.left-q.left)<m*.017&&Math.abs(p.right-q.right)<m*.017;
  const pair=(p:Band,q:Band)=>q.a-p.b>m*.028&&q.a-p.b<m*.09&&aligned(p,q);
  let budget=24;
  for(let i=0;i<eligible.length;i++)for(let j=i+1;j<eligible.length;j++){
    const a=eligible[i],b=eligible[j];
    if(!pair(a,b))continue;
    for(let k=j+1;k<eligible.length;k++){
      const c=eligible[k];
      if(!pair(b,c)||!aligned(a,c))continue;
      if(--budget<0)return [];
      const left=Math.round((a.left+b.left+c.left)/3),right=Math.round((a.right+b.right+c.right)/3);
      const top=row(a,b,left,right),bottom=row(b,c,left,right);
      if(!top||!bottom)continue;
      // An uninterrupted table would repeat all vertical rules.
      if(top.edges.every(p=>bottom.edges.some(q=>Math.abs(q.a-p.a)<=u*2)))continue;
      const point=(x:number,y:number):Point=>({x:Math.round(x*1e5/w)/1000,y:Math.round(y*1e5/h)/1000});
      const result:Point[][]=[];
      for(const {l,r,t,b} of [...top.cells,...bottom.cells]){
        const p=[point(l,t),point(r,t),point(r,b),point(l,b)];
        if(rooms.some(f=>inside(f,p)||f.polygon?.length&&
           (inside(p[0],f.polygon)||inside(f.polygon[0],p)||crosses(p,f.polygon))))continue;
        result.push(p);
      }
      if(result.length>=4&&result.length<=18)return result;
    }
  }
  return [];
}
