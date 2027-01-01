import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {WallTrace} from './volume-walls';
import type {VolumeLevel} from './volume-geometry';

type P=WallTrace['a'];
const valid=(p:P)=>p.x>0&&p.x<100&&p.y>0&&p.y<100;
const dot=(a:P,b:P)=>a.x*b.x+a.y*b.y;
const sub=(a:P,b:P)=>({x:a.x-b.x,y:a.y-b.y});

// When both strokes stop early, a local bounding box alone is not proof.
// Require a continuous pair of dark printed runs on *each* leg, support
// from this floor and no intervening aperture, partition or equipment.
export function printedCorners(sheet:SheetPixels,level:VolumeLevel):VolumeLevel {
  const {pixels,width:w,height:h}=sheet,{structuralWalls:walls,footprints:rings,beds}=level;
  if(level.purpose||!walls?.length||walls.length>480||!beds||beds.length<3||beds.length>80||
    !rings?.length||rings.length>96||Math.min(w,h)<600||Math.max(w,h)>2400||
    w*h!==pixels.length||!Number.isInteger(w)||!Number.isInteger(h))return level;
  const fixed=[...level.doors??[],...level.openings??[],...level.passages??[],...level.jambs??[],
    ...level.slidingAccess??[],...level.thresholds??[],...level.sliders??[],...level.sideAccess??[],
    ...level.halls??[],...level.suiteAccess??[],...level.rails??[],...level.panelTracks??[],...level.posts??[]];
  const objects=[...beds,...level.stairs??[],...level.baths??[],...level.toilets??[],...level.bidets??[],
    ...level.basins??[],...level.wardrobes??[],...level.tables??[],...level.consoles??[],...level.nightstands??[],
    ...level.fittings?.map(q=>q.ring)??[]];
  if(fixed.length>480||[...fixed,...walls].some(l=>!valid(l.a)||!valid(l.b))||
    objects.length>480||objects.some(q=>q.length!==4||!q.every(valid))||
    rings.some(r=>r.length<3||!r.every(valid))||rings.reduce((n,r)=>n+r.length,0)>4096)return level;
  const px=(p:P)=>({x:p.x*w/100,y:p.y*h/100});
  const sheetPoint=(p:P)=>({x:p.x*100/w,y:p.y*100/h});
  const floor=(p:P)=>{
    let ok=false;
    for(const ring of rings)for(let i=0;i<ring.length;i++){
      const a=ring[i],b=ring[(i+1)%ring.length];
      if((a.y>p.y)!==(b.y>p.y)&&a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y)>p.x)ok=!ok;
    }
    return ok;
  };
  const endpoints=walls.flatMap(l=>[l.a,l.b].map((p,i)=>{
    const from=px(p),d=sub(from,px(i?l.a:l.b)),len=Math.hypot(d.x,d.y);
    return {p,from,len,dir:{x:d.x/len,y:d.y/len}};
  })).filter(a=>a.len>21);
  const added:WallTrace[]=[];
  let budget=640;
  for(let i=0;i<endpoints.length;i++)for(let j=i+1;j<endpoints.length;j++){
    const a=endpoints[i],b=endpoints[j];
    if(Math.abs(dot(a.dir,b.dir))>.025)continue;
    const delta=sub(b.from,a.from),u=dot(delta,a.dir),v=-dot(delta,b.dir);
    if(Math.min(u,v)<11||Math.max(u,v)>48||Math.max(u,v)>1.65*Math.min(u,v))continue;
    if(--budget<0)return level;
    const corner=sheetPoint({x:a.from.x+u*a.dir.x,y:a.from.y+u*a.dir.y});
    if(!valid(corner))continue;
    const check=(e:typeof a,len:number)=>{
      const {from,dir}=e;
      const at=(x:number,y:number)=>({x:from.x+x*dir.x-y*dir.y,y:from.y+x*dir.y+y*dir.x});
      const ink=(x:number,y:number)=>{
        const p=at(x,y),q=pixels[Math.floor(p.y)*w+Math.floor(p.x)]??0xffffffff;
        return ((q&255)+(q>>>8&255)+(q>>>16&255))/3;
      };
      const count=Math.floor(len)-2;
      let dense=0,weak=0,left=0,right=0;
      for(let x=1;x<=count;x++){
        const tones=[-3,-2,-1,0,1,2,3].map(y=>ink(x,y));
        if(Math.min(...tones.slice(2,5))<125)dense++;
        if(tones.filter(t=>t<155).length>=3)weak++;
        if(ink(x,-5)>192)left++;
        if(ink(x,5)>192)right++;
      }
      if(dense<count*.95||weak<count*.83||Math.max(left,right)<count*.6)return false;
      const spans=(q:P[],margin:number)=>{
        let l=Infinity,r=-Infinity,t=Infinity,h=-Infinity;
        for(const p of q){
          const d=sub(px(p),from),x=dot(d,dir),y=d.y*dir.x-d.x*dir.y;
          l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);h=Math.max(h,y);
        }
        return l<len-2&&r>2&&t<margin&&h>-margin;
      };
      return ![...walls,...added].some(l=>spans([l.a,l.b],2.5))&&!fixed.some(l=>spans([l.a,l.b],4))&&
        !objects.some(r=>spans(r,1))&&[-3,0,3].some(y=>[.15,.5,.85].every(t=>floor(sheetPoint(at(len*t,y)))));
    };
    if(check(a,u)&&check(b,v)){

      added.push({a:a.p,b:corner},{a:corner,b:b.p});
    }
  }
  return !added.length||added.length>16?level:{...level,structuralWalls:[...walls,...added]};
}
