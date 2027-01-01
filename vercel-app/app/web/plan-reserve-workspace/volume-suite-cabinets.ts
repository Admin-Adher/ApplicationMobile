import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// In the repeated suite modules a pale hatch can be classified as a
// partition. Probe the family of returns in the desk's local coordinates.
// The template alone is never sufficient: verify all four sides, the
// interior hatch, an adjacent wall, the slab and the absence of a door.
export function suiteCabinets(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width,height}=sheet;
  if(level.purpose!=='furniture'||!level.structuralWalls?.length||!level.footprints?.length||
    !level.consoles?.length||!level.beds?.length||!level.baths?.length||level.printScale!==100||
    !level.wardrobes?.length||level.wardrobes.length>80||level.consoles.length>50||level.structuralWalls.length>550||
    pixels.length!==width*height||width<900||height<600)return level;
  const {hypot,min,max,abs}=Math;
  const ratio=level.height/level.width;
  if(!(ratio>0&&ratio<3))return level;
  const to=(q:Point)=>({x:q.x*20,y:q.y*20*ratio});
  const norm=(x:number,y:number)=>({x:x/20,y:y/(20*ratio)});
  const scale=level.width*.0254/72*100/91.44;
  const wardrobes=level.wardrobes.slice(),bayCabinets=[...level.bayCabinets??[]];
  let walls=level.structuralWalls.slice();
  const bars=[level.doors,level.sliders,level.passages,level.openings,level.slidingAccess,
    level.suiteAccess,level.panelTracks,level.rails,level.sideAccess,level.halls].flatMap(a=>a??[]);
  const occupied=[...wardrobes,...bayCabinets,...level.beds,...level.nightstands??[],...level.consoles,
    ...level.baths,...level.basins??[],...level.serviceVoids??[],...level.toilets??[]];
  if(occupied.length>500||bars.length>500||scale<.7||scale>1.5)return level;
  const templates=[
    [80,-56,175,-54.5,114,-44,114,-44.5,175],
    [80,1.5,175,2.7,114,-12.5,114,-12.5,175],
    [80,130.4,79,130,102,117,101.6,117.3,78.5],
    [78,67,25,67,-29,49,-29.5,48.5,24.5],
    [95,54,151.5,55,87,40.5,86.5,39.5,151],
    [95,-21.5,171,-48.3,170.5,-48,155.2,-21.3,155.7],
    [123,-27.6,171,-54,170.7,-54,157,-27.5,157.5],
  ];
  const ink=(p:Point)=>{
    const x=Math.floor(p.x*width/2000),y=Math.floor(p.y*height/(2000*ratio));
    if(x<0||y<0||x>=width||y>=height)return 255;
    const c=pixels[y*width+x];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  let count=0;
  for(const q of level.consoles){
    if(q.length!==4)continue;
    const [,,c,d]=q.map(to),size=hypot(c.x-d.x,c.y-d.y);
    const u=(c.x-d.x)/size,v=(c.y-d.y)/size;
    const point=(x:number,y:number)=>({x:d.x+scale*(u*y-v*x),y:d.y+scale*(v*y+u*x)});
    for(const [length,...values] of templates){
      if(abs(size-length*scale)>1.15*scale||count>=12)continue;
      const ring=[0,2,4,6].map(i=>point(values[i],values[i+1]));
      const [a,b,,e]=ring;
      const len=hypot(b.x-a.x,b.y-a.y),deep=hypot(e.x-a.x,e.y-a.y);
      const X=(p:Point)=>((p.x-a.x)*(b.x-a.x)+(p.y-a.y)*(b.y-a.y))/len;
      const Y=(p:Point)=>((p.x-a.x)*(e.x-a.x)+(p.y-a.y)*(e.y-a.y))/deep;
      const inside=(p:Point,t=1)=>X(p)>t&&X(p)<len-t&&Y(p)>t&&Y(p)<deep-t;
      if(occupied.some(shape=>shape.length&&inside(to(shape.reduce((s,p)=>({x:s.x+p.x/shape.length,y:s.y+p.y/shape.length}),{x:0,y:0})),0)))continue;
      const sample=(p:Point,r:Point,t:number)=>({x:p.x+t*(r.x-p.x),y:p.y+t*(r.y-p.y)});
      if(bars.some(w=>Array.from({length:15},(_,j)=>sample(to(w.a),to(w.b),j/14)).some(p=>inside(p,1.6))))continue;
      if(!ring.every((p,i)=>{
        const r=ring[(i+1)%4],n=hypot(r.x-p.x,r.y-p.y);
        let hit=0;
        for(let j=0;j<28;j++){
          const m=sample(p,r,(j+.5)/28);
          if([-1,0,1].some(k=>ink({x:m.x+k*(p.y-r.y)/n,y:m.y+k*(r.x-p.x)/n})<168))hit++;
        }
        return hit>=23;
      }))continue;
      let marked=0,light=0;
      for(let j=1;j<=20;j++)for(let k=1;k<=7;k++){
        const tone=ink(sample(sample(a,b,j/21),sample(e,ring[2],j/21),k/8));
        if(tone<202)marked++;
        if(tone>225)light++;
      }
      if(marked<12||light<30)continue;
      if(!walls.some(w=>{
        const m=to(w.a),n=to(w.b);
        return max(X(m),X(n))>len*.64&&min(X(m),X(n))<len*.36&&
          max(abs(Y(m)),abs(Y(n)))<8*scale;
      }))continue;
      const out=ring.map(p=>norm(p.x,p.y));
      if(!out.every(p=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100&&level.footprints!.some(poly=>{
        let within=false;
        for(let i=0,j=poly.length-1;i<poly.length;j=i++){
          const a=poly[i],b=poly[j];
          if((a.y>p.y)!==(b.y>p.y)&&p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)within=!within;
        }
        return within;
      })))continue;
      // Furniture faces printed in black are not additional walls.
      walls=walls.filter(w=>{
        if(w.widthPct)return true;
        const p=to(w.a),r=to(w.b);
        return !(min(X(p),X(r))>=-2&&max(X(p),X(r))<=len+2&&
          min(Y(p),Y(r))>deep-3&&max(Y(p),Y(r))<deep+3);
      });
      if(len<25*scale)bayCabinets.push(out);else wardrobes.push(out.slice().reverse());
      occupied.push(out);count++;
    }
  }
  return count?{...level,structuralWalls:walls,wardrobes,bayCabinets}:level;
}
