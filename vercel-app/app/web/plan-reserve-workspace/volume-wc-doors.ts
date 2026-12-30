import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Ink=(x:number,y:number)=>number;

// A compact WC often has the leaf drawn right against the pan. A thin
// sector of arc, open leaf, jambs and double sill must agree independently.
// Never transfer a successful opening to another room.
function symbol(ink:Ink,d:number){
  let best:{lo:number;hi:number;y:number;score:number}|undefined;
  const dark=(u:number,v:number)=>Math.max(ink(u-.65,v),ink(u,v),ink(u+.65,v));
  for(let x=Math.round(d)-12;x<=Math.round(d)-7;x++){
    let leaf=0,light=0;
    for(let i=1;i<=10;i++){
      if(dark(x,i)>77)leaf++;
      if(ink(x-3,i)<77&&Math.min(ink(x+2,i),ink(x+3,i),ink(x+4,i))<100)light++;
    }
    if(leaf<9||light<5)continue;
    for(let y=13;y<=18;y++)for(let r=16;r<=20;r++){
      const lo=x-r;
      if(lo<0||lo>10)continue;
      let rim=0,clear=0,channel=0;
      for(let j=2;j<r-1;j++){
        const s=lo+j;
        if(Math.max(ink(s,y-3),ink(s,y-2))>74&&Math.max(ink(s,y+1),ink(s,y+2))>115)rim++;
        if(Math.min(ink(s,y-1),ink(s,y),ink(s,y+.5))<130)channel++;
        if(ink(s,y-5)<77)clear++;
      }
      if(rim<(r-3)*.74||channel<(r-3)*.66||clear<(r-3)*.6)continue;
      let sides=0;
      for(const a of [lo-1.6,x+1.6])for(let t=-2;t<=2;t++)if(dark(a,y+t)>128)sides++;
      if(sides<7)continue;
      // The jambs must be denser than the two lines of the sill itself.
      const density=(t:number)=>ink(t,y-2)+ink(t,y-1)+ink(t,y)+ink(t,y+1);
      const middle=(density(x-r*.35)+density(x-r*.65))/2;
      if([lo-2,x+2].some(t=>Math.max(density(t),density(t+1),density(t-1))<middle+90))continue;
      let marks=0,thin=0;
      for(let i=0;i<12;i++){
        const t=.61+i*.035;
        const at=(dr:number)=>ink(x-(r+dr)*Math.cos(t),y-(r+dr)*Math.sin(t));
        if(Math.max(at(-.8),at(0),at(.8))>63){
          marks++;
          if(at(-2)<95&&at(2)<100)thin++;
        }
      }
      if(marks<8||thin<5)continue;
      const score=leaf+light+sides+marks+thin+rim+channel+clear-Math.abs(r-d*.6);
      if(!best||score>best.score)best={lo,hi:x,y,score};
    }
  }
  return best;
}

export function wcDoors(sheet:SheetPixels,level:VolumeLevel,gate:(gap:WallTrace)=>boolean){
  const walls=level.structuralWalls??[],sinks=level.basins??[],pans=level.toilets??[];
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const keep={walls,gaps:[] as WallTrace[]};
  if(scale<.75||scale>1.2||w*h!==pixels.length||walls.length>512||pans.length>100||sinks.length>100||
     !walls.length||!pans.length||!sinks.length)return keep;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const center=(r:Point[])=>px({x:(r[0].x+r[2].x)/2,y:(r[0].y+r[2].y)/2});
  const changes=new Map<WallTrace,WallTrace[]>();
  const gaps:WallTrace[]=[];
  for(const pan of pans){
    if(pan.length!==4)continue;
    const c=center(pan);
    const candidates=sinks.filter(s=>{
      if(s.length!==4)return false;
      const a=center(s),d=Math.hypot(c.x-a.x,c.y-a.y);
      if(d<26||d>39)return false;
      // Front faces oppose each other along the same axis.
      return [pan,s].every((r,i)=>{
        const p=px(r[0]),q=px(r[3]),dx=q.x-p.x,dy=q.y-p.y;
        return (i?1:-1)*((c.x-a.x)*dx+(c.y-a.y)*dy)>.976*d*Math.hypot(dx,dy);
      });
    });
    if(candidates.length!==1)continue;
    const a=center(candidates[0]),d=Math.hypot(c.x-a.x,c.y-a.y),u=(c.x-a.x)/d,v=(c.y-a.y)/d;
    const X=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
    const accepted:{wall:WallTrace;gap:WallTrace;rest:WallTrace[]}[]=[];
    for(const sign of [-1,1]){
      const Y=(p:Point)=>((px(p).y-a.y)*u-(px(p).x-a.x)*v)*sign;
      const faces=walls.filter(l=>Math.min(X(l.a),X(l.b))<0&&Math.max(X(l.a),X(l.b))>d&&
        Math.abs(Y(l.a)-Y(l.b))<4&&Math.min(Y(l.a),Y(l.b))>11&&Math.max(Y(l.a),Y(l.b))<20);
      if(faces.length!==1)continue;
      const wall=faces[0];
      const ink=(x:number,y:number)=>{
        const i=Math.floor((a.x+u*x-v*y*sign)*scale),j=Math.floor((a.y+v*x+u*y*sign)*scale);
        if(i<0||j<0||i>=w||j>=h)return 0;
        const c=pixels[j*w+i];
        return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      const mark=symbol(ink,d);
      if(!mark)continue;
      const at=(x:number)=>{
        const t=(x-X(wall.a))/(X(wall.b)-X(wall.a));
        return {x:wall.a.x+t*(wall.b.x-wall.a.x),y:wall.a.y+t*(wall.b.y-wall.a.y)};
      };
      const {lo,hi,y}=mark;
      if(Math.abs(Y(at((lo+hi)/2))-y)>3)continue;
      const forward=X(wall.a)<X(wall.b);
      const gap={a:at(forward?lo:hi),b:at(forward?hi:lo)};
      const across=(l:WallTrace)=>Math.min(X(l.a),X(l.b))<hi-2&&Math.max(X(l.a),X(l.b))>lo+2&&
        Math.max(Y(l.a),Y(l.b))>y-4&&Math.min(Y(l.a),Y(l.b))<y+4;
      if(!gate(gap)||walls.some(l=>l!==wall&&across(l))||
         [...level.doors??[],...level.passages??[],...level.sideAccess??[],...level.slidingAccess??[]].some(across))continue;
      accepted.push({gap,wall,rest:[{a:wall.a,b:gap.a},{a:gap.b,b:wall.b}]});
    }
    if(accepted.length!==1)continue;
    const {gap,wall,rest}=accepted[0];
    if(changes.has(wall)||gaps.length>=16)return keep;
    gaps.push(gap);
    changes.set(wall,rest);
  }
  if(!changes.size||walls.length+changes.size>512)return keep;
  return {walls:walls.flatMap(l=>changes.get(l)??[l]),gaps};
}
