import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';
import {sittingRoom,type SittingPiece} from './volume-sitting-room';
import {sofaGroups} from './volume-sofa-groups';

// A lightly printed, rounded arm can shorten the measured sofa by a pixel.
// Re-register the symbols against its full-width console, without changing
// the sofa or relaxing the checks on any individual symbol.
export function skewLounge(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet;
  const {sofas,consoles,armchairs,lowTables,footprints}=level;
  if(!sofas?.length||sofas.length>64||!consoles?.length||consoles.length>100||
    !armchairs?.length||!lowTables?.length||!footprints?.length||footprints.length>64||
    level.cover||level.purpose||pixels.length!==w*h||w*h>4e6)return level;
  const dist=(a:Point,b:Point)=>Math.hypot((b.x-a.x)*w,(b.y-a.y)*h)/100;
  const onFloor=(q:Point[])=>q.every(p=>footprints.reduce((odd,r)=>insideRoom(p,r)!==odd,false));
  const items:SittingPiece[]=[...level.sittingPieces??[]];
  let rugs=[...level.rugs??[]];
  for(const {main,side} of sofaGroups(sofas)){
    if(!side||main.length!==4)continue;
    const [a,b,c,d]=main,L=dist(a,b);
    if(!(L>54&&L<98))continue;
    const u=(b.x-a.x)*w/(100*L),v=(b.y-a.y)*h/(100*L);
    const sign=Math.sign(u*(d.y-a.y)*h-v*(d.x-a.x)*w);
    if(!sign)continue;
    const local=(x:number,y:number)=>({x:a.x+(x*u-y*sign*v)*100/w,y:a.y+(x*v+y*sign*u)*100/h});
    const backs=consoles.filter(q=>q.length===4&&dist(q[0],local(0,-.04*L))<2&&
      dist(q[1],local(L,-.04*L))<3&&dist(q[2],local(L,-.17*L))<3&&dist(q[3],local(0,-.17*L))<2);
    if(backs.length!==1)continue;
    const span=dist(backs[0][0],backs[0][1]),scale=span/76.2;
    if(span-L<.3||span-L>2.5)continue;
    const point=(x:number,y:number)=>local(x*scale,y*scale);
    const box=(x:number,y:number,r:number,s:number)=>[point(x,y),point(r,y),point(r,s),point(x,s)];
    const frame=box(-9,-5,110,94);
    if(!onFloor(frame)||items.some(t=>t.ring.some(p=>insideRoom(p,frame))))continue;
    const end={x:d.x+(c.x-d.x)*span/L,y:d.y+(c.y-d.y)*span/L};
    const group=sittingRoom(sheet,{...level,rugs,sofas:[[a,local(span,0),end,d],side],sittingPieces:undefined});
    const pieces=group.sittingPieces;
    if(!pieces?.length||!pieces.every(p=>onFloor(p.ring)))continue;
    // The longer bench has its own outline. Require four distinct grey
    // strokes, independent of the dark section line crossing the group.
    const bench=box(91.4,25,103.5,64.3);
    const stroke=(p:Point,q:Point)=>{
      const x=p.x*w/100,y=p.y*h/100,dx=q.x*w/100-x,dy=q.y*h/100-y,n=Math.hypot(dx,dy);
      let hits=0;
      for(let i=0;i<32;i++){
        const f=(i+.5)/32;
        if([-.8,0,.8].some(k=>{
          const z=pixels[Math.floor(y+dy*f+k*dx/n)*w+Math.floor(x+dx*f-k*dy/n)];
          const ink=z&255;
          return z>>>24>230&&ink>110&&ink<240&&Math.abs(ink-(z>>>16&255))<45;
        }))hits++;
      }
      return hits>=25;
    };
    if(!pieces.some(t=>t.kind==='bench')&&bench.every((p,i)=>stroke(p,bench[(i+1)%4]))&&
      ![level.benches,level.consoles,level.sideTables,level.lowTables,armchairs,level.tables,
        level.fittings?.map(t=>t.ring)].some(list=>list?.some(q=>q.some(p=>insideRoom(p,bench))||
          bench.some(p=>insideRoom(p,q)))))pieces.push({kind:'bench',ring:bench});
    items.push(...pieces);
    if(group.rugs)rugs=group.rugs;
  }
  return items.length===(level.sittingPieces?.length??0)?level:{...level,rugs,sittingPieces:items};
}
