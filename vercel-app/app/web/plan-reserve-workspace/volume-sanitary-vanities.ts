import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { clearRegions } from './volume-clear-regions';

// In light linework the taps can be the only dark marks in the cabinet.
// Use them to propose an axis, then demand both full rectangular wells,
// a shared hatched top and an uninterrupted backing on the original sheet.
export function paleVanities(tone:Uint8Array,w:number,h:number,rings:Point[][]){
  const mask=new Uint8Array(tone.length).fill(2);
  const pts=rings.flat(),xs=pts.map(p=>p.x*w/100),ys=pts.map(p=>p.y*h/100);
  const l=Math.max(1,Math.floor(Math.min(...xs))),t=Math.max(1,Math.floor(Math.min(...ys)));
  const r=Math.min(w-1,Math.ceil(Math.max(...xs))),b=Math.min(h-1,Math.ceil(Math.max(...ys)));
  for(let j=t;j<b;j++)for(let k=j*w+l;k<j*w+r;k++)mask[k]=Number(tone[k]>=123);
  const taps=[];
  for(const p of clearRegions(mask,w,new Int32Array(mask.length),2,7)){
    if(p.xx+p.yy<1.46)taps.push(p);
    if(taps.length>3000)return [];
  }
  taps.sort((a,b)=>a.x-b.x);
  const groups:{top:Point[];wells:Point[][];first:number;second:number}[]=[];
  let checks=0;
  for(let i=0;i<taps.length;i++)for(let j=i+1;j<taps.length;j++){
    const a=taps[i],b=taps[j],dx=b.x-a.x,dy=b.y-a.y;
    if(dx>40)break;
    const sq=dx*dx+dy*dy;
    if(sq<19*19||sq>40*40)continue;
    const length=Math.sqrt(sq);
    if(++checks>90000)return [];
    const u=dx/length,v=dy/length;
    if([a,b].some(p=>p.xx*u*u+p.yy*v*v+2*p.xy*u*v>.48))continue;
    for(const sign of [-1,1]){
      const read=(s:number,d:number)=>{
        const x=Math.floor(a.x+s*u-d*v*sign),y=Math.floor(a.y+s*v+d*u*sign);
        return x<0||x>=w||y<0||y>=h?255:tone[y*w+x];
      };
      if(![-3.4,-4.4,-5.4].some(d=>read(0,d)<125&&read(length,d)<125&&
        read(length/2,d)<125&&read(4,d)<125&&read(length-4,d)<125))continue;
      // Measure the wall and the front lip, leaving open space beyond it.
      let back=0,front=0,best=0;
      for(let d=-1.5;d>=-6;d-=.4){
        let dark=0;
        for(let s=-6;s<=length+6;s++)if(read(s,d)<125)dark++;
        if(dark>=.94*(length+12)){back=d;break;}
      }
      if(!back)continue;
      for(let d=7.6;d<=11;d+=.25){
        let hits=0;
        for(let s=-6;s<=length+6;s++){
          const lip=Math.min(read(s,d),read(s,d-.6),read(s,d+.6));
          if(lip<217&&lip>=125&&read(s,d+2)>221)hits++;
        }
        if(hits>best){best=hits;front=d;}
      }
      if(best<.88*(length+12))continue;
      function well(mid:number){
        // Annotation lines and solid equipment cannot substitute for a
        // grey rim. Allow only the narrow dark tap at the back edge.
        const rim=(s:number,d:number,vertical:boolean)=>{
          let value=255;
          for(let k=-1;k<=1;k+=.5)value=Math.min(value,vertical?read(s+k,d):read(s,d+k));
          return value>=115&&value<(vertical?221:217);
        };
        let rear=0,lip=0,clear=0;
        for(let k=-5;k<=5;k++){
          if(rim(mid+k,0,false))rear++;
          if(rim(mid+k,6.4,false))lip++;
        }
        if(rear<8||lip<10)return false;
        for(const side of [-1,1]){
          let hits=0;
          for(let k=1;k<=6;k++)if(rim(mid+6*side,k,true))hits++;
          if(hits<4)return false;
        }
        for(let k=-4;k<=4;k++)for(let d=2;d<=5;d++){
          const z=read(mid+k,d);
          if(z<120)return false;
          if(z>226)clear++;
        }
        return clear>=17;
      }
      if(!well(0)||!well(length))continue;
      let hatched=false;
      for(const slope of [-1,1])for(let s=8;s<length-8;s+=.5){
        let hits=0;
        for(let d=-2;d<=2;d++){
          const x=s+d*slope,y=3.5+d,z=read(x,y);
          if(z>=135&&z<223&&Math.max(read(x+2.25,y),read(x-2.25,y))>=229)hits++;
        }
        if(hits>=4)hatched=true;
      }
      if(!hatched)continue;
      // Stop at a transverse wall or at the end of the actual lip. Do
      // not run the counter on into another piece of furniture.
      function end(dir:number){
        let last=6;
        for(let k=7;k<=24;k++){
          const x=dir<0?-k:length+k;
          let dark=0;
          for(let d=-2;d<8;d++)if(read(x,d)<145)dark++;
          if(dark>=7||k-last>2)return last;
          if(Math.min(read(x,front),read(x,front+.7))<222)last=k;
        }
        return 0;
      }
      const left=end(-1),right=end(1);
      if(left<9||right<9)continue;
      const point=(s:number,d:number)=>({x:(a.x+s*u-d*v*sign)*100/w,y:(a.y+s*v+d*u*sign)*100/h});
      const box=(x:number,y:number,r:number,b:number)=>[point(x,y),point(r,y),point(r,b),point(x,b)];
      groups.push({first:i,second:j,top:box(-left,back,length+right,front),
        wells:[box(-6,0,6,6.4),box(length-6,0,length+6,6.4)]});
      if(groups.length>32)return [];
    }
  }
  // Reject ambiguous matches instead of assigning a shared tap twice.
  return groups.filter(g=>!groups.some(h=>g!==h&&[g.first,g.second].some(k=>k===h.first||k===h.second)));
}
