import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];

// Some dimension drawings show three separate, thin, offset leaves. No
// continuous rail exists to lift as a structural line. Look between two
// long jambs, where one of them stops and resumes on the far side.
export function steppedGlazing(sheet:SheetPixels,level:VolumeLevel,supported:(p:Point)=>boolean){
  const {pixels,width:w,height:h}=sheet,walls=level.structuralWalls??[];
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<120||
     Math.max(w,h)>2400||w*h>4e6||pixels.length!==w*h||
     level.sliders?.length||walls.length<3||walls.length>128)return;
  const vertical=walls.filter(({a,b})=>Math.abs(a.x-b.x)*w<50&&Math.abs(a.y-b.y)*h>7200)
    .map(({a,b})=>({x:Math.floor(a.x*w/100),top:Math.floor(Math.min(a.y,b.y)*h/100),
      bottom:Math.floor(Math.max(a.y,b.y)*h/100)}));
  if(vertical.length<3||vertical.length>40)return;
  const blocked=[level.jambs,level.doors,level.passages,level.openings,level.thresholds,level.rails,level.posts,
    level.halls,level.slidingAccess,level.suiteAccess,level.sideAccess,level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  if(blocked.length>512)return;
  let budget=24;
  for(const first of vertical)for(const next of vertical){
    const gap=next.top-first.bottom;
    if(gap<7||gap>23||Math.abs(first.x-next.x)>8)continue;
    const cy=Math.round((first.bottom+next.top)/2);
    for(const across of vertical){
      if(across.top>cy-36||across.bottom<cy+36)continue;
      const sign=Math.sign(first.x-across.x),len=Math.abs(first.x-across.x);
      if(len<126||len>340||cy<24||cy+16>=h)continue;
      if(--budget<0)return;
      const ink=(t:number,d:number)=>{
        const x=across.x+sign*Math.round(t),y=cy+d;
        const p=pixels[y*w+x];
        return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
      };
      // The brightest spaces alternate from one side of the channel to
      // the other. Require a sustained blade in each third, plus pale
      // paper beyond it. Exclude a uniform line or wall hatch.
      const blade=(leaf:number,d:number)=>{
        let dark=0,clear=0;
        for(let i=0;i<32;i++){
          const x=len*(leaf+.08+i*.84/31)/3;
          if(ink(x,d)<163)dark++;
          if(ink(x,d-4)>204&&ink(x,d+4)>204)clear++;
        }
        return dark>=30&&clear>=28;
      };
      const rows=[0,1,2].map(leaf=>{
        for(let d=-6;d<=6;d++)if(blade(leaf,d))return d;
        return NaN;
      });
      const [a,b,c]=rows;
      if(!(a>c+3&&a-c<=8&&a>b&&b>c&&a-b<=4&&b-c<=4))continue;
      // Two equally spaced arrows, each pointing at the next leaf.
      const arrow=(leaf:number,d:number)=>{
        const x=Math.round(len*(leaf+.5)/3),rad=Math.round(len*.035);
        for(let t=x-2*rad;t<x+rad;t++){
          if(ink(t,d)>196)continue;
          const start=t;
          while(t<x+rad*3&&ink(t,d)<=196)t++;
          if(t-start<len*.078||t-start>len*.145||Math.abs((t+start)/2-x)>rad||
              ink(start-3,d)<214||ink(t+2,d)<214)continue;
          if([-1,1].every(s=>Math.min(ink(t-2,d+2*s),ink(t-3,d+2*s),ink(t-4,d+2*s))<194&&
            ink(start+2,d+2*s)>214&&ink(x,d+2*s)>214))return true;
        }
        return false;
      };
      let arrows=false;
      for(let d=c-12;d<c-2;d++)if(arrow(0,d)&&arrow(1,d))arrows=true;
      if(!arrows)continue;
      const y=cy+b+.5,l=Math.min(across.x,first.x),r=l+len;
      const overlaps=({a,b}:WallTrace)=>Math.max(a.x,b.x)*w/100>l+7&&Math.min(a.x,b.x)*w/100<r-7&&
        Math.max(a.y,b.y)*h/100>=y-6&&Math.min(a.y,b.y)*h/100<=y+6;
      if(walls.some(overlaps)||blocked.some(overlaps))continue;
      const at=(x:number)=>({x:(x+.5)*100/w,y:y*100/h});
      if(![.04,.25,.5,.75,.96].every(t=>supported(at(l+t*len))))continue;
      return {walls,sliders:[{a:at(l+(sign>0?5:2)),b:at(r-(sign>0?2:5)),panels:3}]};
    }
  }
}
