import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

// A partition meeting a mullion can pick up the far rail as part of
// the wall. Trim only a free tip, with the printed track, a clear slot
// across the tip and blank paper beyond. Keep the registration untouched.
export function glazingTips(sheet:SheetPixels,level:VolumeLevel):VolumeLevel {
  const {width:w,height:h,pixels}=sheet,{structuralWalls:walls,sliders}=level;
  if(level.purpose&&level.purpose!=='furniture'||!walls?.length||!sliders?.length||walls.length>512||sliders.length>80||
    !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<200||Math.max(w,h)>2400||
    w*h>4e6||pixels.length!==w*h)return level;
  const blocked=[...level.rails??[],...level.doors??[],...level.openings??[],...level.passages??[],
    ...level.thresholds??[],...level.sideAccess??[],...level.suiteAccess??[],...level.slidingAccess??[],
    ...level.halls??[],...level.jambs??[],...level.posts??[],...level.panelTracks??[],...level.swingPairs??[]];
  if(blocked.length>512||[...blocked,...walls,...sliders].some(l=>!valid(l.a)||!valid(l.b)))return level;
  const result=walls.slice();
  let edits=0,budget=40;
  for(const slider of sliders){
    const panels=slider.panels??0;
    const x=slider.a.x*w/100,y=slider.a.y*h/100,dx=slider.b.x*w/100-x,dy=slider.b.y*h/100-y;
    const len=Math.hypot(dx,dy),u=dx/len,v=dy/len;
    if(!Number.isInteger(panels)||panels<2||panels>6||len/panels<22||len/panels>62)continue;
    const along=(p:Point)=>(p.x*w/100-x)*u+(p.y*h/100-y)*v;
    const normal=(p:Point)=>(p.y*h/100-y)*u-(p.x*w/100-x)*v;
    for(const [i,wall] of walls.entries()){
      const a=normal(wall.a),b=normal(wall.b);
      if(a*b>=0||Math.max(Math.abs(a),Math.abs(b))<28||Math.abs(along(wall.a)-along(wall.b))>.04*Math.abs(a-b))continue;
      const tip=Math.abs(a)<Math.abs(b)?a:b;
      if(Math.abs(tip)<3||Math.abs(tip)>8)continue;
      const t=along(wall.a)+(along(wall.b)-along(wall.a))*a/(a-b);
      const joint=Math.round(t*panels/len);
      if(joint<1||joint>=panels||Math.abs(t-joint*len/panels)>3)continue;
      if(--budget<0||result[i]!==wall)return level;
      const sign=Math.sign(tip);
      const conflict=(l:WallTrace)=>{
        if(l===wall||l===slider)return false;
        const p=along(l.a)-t,q=along(l.b)-t,r=normal(l.a)*sign,s=normal(l.b)*sign;
        return Math.max(p,q)>=-4&&Math.min(p,q)<=4&&Math.max(r,s)>=-2&&Math.min(r,s)<=Math.abs(tip)+3;
      };
      if([...walls,...sliders,...blocked].some(conflict))continue;
      const ink=(off:number,d:number)=>{
        const col=Math.floor(x+(t+off)*u-d*sign*v),row=Math.floor(y+(t+off)*v+d*sign*u);
        if(col<0||col>=w||row<0||row>=h)return 0;
        const k=pixels[row*w+col];
        return ((k&255)+(k>>>8&255)+(k>>>16&255))/3;
      };
      let rails=0,clear=0,slot=false;
      for(let d=-2;d<=7;d++){
        let marks=0;
        for(let off=-15;off<=15;off++)if(ink(off,d)<145)marks++;
        if(marks>=29)rails++;
        if(d>0&&d<Math.abs(tip)&&[-1,0,1].some(shift=>[-1,0,1].every(off=>ink(shift+off,d)>190)))slot=true;
      }
      if(rails<3||!slot)continue;
      for(let d=11;d<=19;d++)if([-3,-2,-1,0,1,2,3].every(off=>ink(off,d)>180))clear++;
      if(clear<8)continue;
      const end={x:wall.a.x+(wall.b.x-wall.a.x)*a/(a-b),y:wall.a.y+(wall.b.y-wall.a.y)*a/(a-b)};
      result[i]=tip===a?{...wall,a:end}:{...wall,b:end};
      edits++;
    }
  }
  return edits?{...level,structuralWalls:result}:level;
}
