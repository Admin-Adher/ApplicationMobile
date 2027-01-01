import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

// At preview scale the overlap of multiple sliding leaves can read as a
// solid wall. Require two rails, two successive changes in the depth of
// the dark band, folds on the room side and an isolated exterior arrow.
export function curtainedBays(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet,{structuralWalls:walls,beds,footprints:rings}=level;
  if(level.purpose||!walls?.length||walls.length>512||!rings?.length||rings.length>96||
    rings.reduce((n,r)=>n+r.length,0)>4096||!beds?.length||beds.length>96||
    !Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<600||Math.max(w,h)>2400||
    w*h!==pixels.length||!(Math.abs(w*level.height/(h*level.width)-1)<.005))return level;
  const fixed=[...level.rails??[],...level.openings??[],...level.sliders??[],...level.doors??[],
    ...level.passages??[],...level.thresholds??[],...level.jambs??[],...level.halls??[],...level.sideAccess??[],
    ...level.suiteAccess??[],...level.slidingAccess??[],...level.posts??[],...level.panelTracks??[],...level.swingPairs??[]];
  const objects=[...beds,...level.stairs??[],...level.baths??[],...level.toilets??[],...level.basins??[],
    ...level.sofas??[],...level.tables??[],...level.fittings?.map(f=>f.ring)??[]];
  if(fixed.length>480||objects.length>512)return level;
  const replace=new Map<WallTrace,WallTrace[]>(),sliders:(WallTrace&{panels:number})[]=[];
  let budget=180;
  for(const wall of walls)for(const start of [wall.a,wall.b])for(const sign of [-1,1]){
    if(wall.widthPct!==undefined||replace.has(wall))continue;
    const end=start===wall.a?wall.b:wall.a;
    const ox=start.x*w/100,oy=start.y*h/100,dx=end.x*w/100-ox,dy=end.y*h/100-oy,L=Math.hypot(dx,dy);
    if(!(L>=72&&L<=145))continue;
    const c=dx/L,s=dy/L;
    const local=(p:WallTrace['a'])=>{
      const x=p.x*w/100-ox,y=p.y*h/100-oy;
      return {x:x*c+y*s,y:sign*(x*s-y*c)};
    };
    if(!beds.some(r=>r.length===4&&r.map(local).every(p=>p.x>0&&p.x<L&&p.y< -16&&p.y> -1.6*L)))continue;
    if(--budget<0)return level;
    const v=(x:number,y:number)=>{
      const i=Math.floor(ox+c*x+s*sign*y),j=Math.floor(oy+s*x-c*sign*y);
      if(i<0||j<0||i>=w||j>=h)return 255;
      const a=pixels[j*w+i];
      return Math.max(a&255,a>>>8&255,a>>>16&255);
    };
    const avg=(a:number,b:number,f:(x:number)=>number)=>{
      let sum=0,count=0;
      for(let x=Math.ceil(a*L);x<=b*L;x++){sum+=f(x);count++;}
      return count?sum/count:255;
    };
    const row=(t:number,d:number)=>avg(t-.072,t+.072,x=>v(x,d));
    if(avg(.1,.84,x=>v(x,0))>40||avg(.1,.84,x=>Math.min(v(x,-4),v(x,-5)))>74||
      row(.18,-2)<82||row(.48,-2)>49||row(.48,-3)<51||row(.75,-3)>35||row(.75,-2)>35)continue;
    // The overlap grows by one stroke around each third of the width.
    const transition=(d:number,lo:number,hi:number)=>{
      for(let x=Math.round(L*lo);x<L*hi;x++){
        if(avg((x-8)/L,(x-1)/L,t=>v(t,d))>61&&avg(x/L,(x+8)/L,t=>v(t,d))<32)return x;
      }
      return 0;
    };
    const step=transition(-2,.23,.39),next=transition(-3,.54,.73);
    if(!step||!next||next-step<L*.21||next-step>L*.4)continue;
    const folds=(lo:number,hi:number,d:number)=>{
      let dark=0,light=0,changes=0,state=0;
      for(let x=Math.round(lo*L);x<hi*L;x++){
        const a=v(x,d);
        if(a>180){light++;if(state===1)changes++;state=-1;}
        if(a<110){dark++;if(state===-1)changes++;state=1;}
      }
      return dark>=4&&light>=3&&changes>=4;
    };
    const curtains=(l:number,r:number)=>[-11,-10,-9,-8].some(d=>folds(l,r,d)&&folds(l,r,d+3));
    if(!curtains(.12,.29)||!curtains(.66,.84)||
      [-11,-10,-9,-8,-7,4,5].some(y=>row(.46,y)<225))continue;
    const arrow=(x:number)=>Math.min(v(x,4),v(x,5))<158;
    let match=false;
    for(let i=5;i<.28*L;i++){
      if(!arrow(i))continue;
      const from=i;
      while(i<.38*L&&arrow(i))i++;
      if(i-from<.09*L||i-from>.22*L||v(from-2,4)<205||v(i+2,4)<205)continue;
      if([i-1,i-2,i-3,i-4].some(x=>v(x,3)<157&&Math.min(v(x,5),v(x,6))<185)&&
        [from+1,from+2].every(x=>v(x,6)>195))match=true;
    }
    if(!match)continue;
    let left=0,right=0;
    for(let i=1;i<.15*L;i++)if(v(i,-2)<115&&v(i+1,-2)>155&&v(i+2,-2)>155){left=i;break;}
    for(let i=Math.ceil(.8*L);i<L;i++)if(v(i,4)<110&&v(i,5)<110){right=i;break;}
    if(!left||!right||Math.abs((right-left)/3-(next-step))>L*.08)continue;
    for(const q of walls){
      const a=local(q.a),b=local(q.b);
      if(Math.abs(a.x-b.x)>1||Math.abs(a.y-b.y)<16||Math.min(Math.abs(a.y),Math.abs(b.y))>2)continue;
      if(a.x>right-3&&a.x<right)right=a.x;
      if(a.x<left+3&&a.x>left)left=a.x;
    }
    const spans=(r:WallTrace['a'][],margin:number)=>{
      const p=r.map(local);
      return p.some(a=>a.x>left+1)&&p.some(a=>a.x<right-1)&&p.some(a=>a.y<margin)&&p.some(a=>a.y> -margin);
    };
    if(fixed.some(q=>spans([q.a,q.b],5))||objects.some(r=>spans(r,4))||
      walls.some(q=>q!==wall&&spans([q.a,q.b],3)))continue;
    const at=(x:number)=>({x:(ox+c*x)*100/w,y:(oy+s*x)*100/h});
    const supported=(x:number)=>{
      let inside=false;
      const p=at(x);
      for(const r of rings)for(let i=0;i<r.length;i++){
        const a=r[i],b=r[(i+1)%r.length];
        if((a.y>p.y)!==(b.y>p.y)&&a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y)>p.x)inside=!inside;
      }
      return inside;
    };
    if(![left,step,next,right].every(supported))continue;
    const a=at(left),b=at(right);
    replace.set(wall,[{a:start,b:a},{a:b,b:end}]);
    sliders.push({a,b,panels:3});
    if(sliders.length>16)return level;
  }
  return !sliders.length?level:{...level,structuralWalls:walls.flatMap(q=>replace.get(q)??[q]),
    sliders:[...level.sliders??[],...sliders]};
}
