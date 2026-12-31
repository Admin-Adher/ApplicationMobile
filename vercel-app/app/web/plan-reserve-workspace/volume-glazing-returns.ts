import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];

// A short neck between a capped partition and a glazed track is below
// the length threshold of the main wall detector. Work in the rail's
// local axes. Both strokes must run to the rail on the original sheet.
export function glazingReturns(sheet:SheetPixels,level:VolumeLevel,clear:(strip:Point[])=>boolean){
  const {width:w,height:h,pixels}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],glass=level.sliders??[],added:WallTrace[]=[];
  if(!glass.length||glass.length>100||walls.length<3||walls.length>=512||
    !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||
    scale<.75||scale>1.2||w*h>4e6||pixels.length!==w*h)return added;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const traces=walls.map(l=>({a:px(l.a),b:px(l.b)}));
  const caps=traces.filter(({a,b})=>{
    const len=Math.hypot(a.x-b.x,a.y-b.y);
    return len>=8&&len<=20;
  });
  let budget=64;
  for(const slider of glass){
    const a=px(slider.a),b=px(slider.b),len=Math.hypot(b.x-a.x,b.y-a.y);
    const panels=slider.panels??0;
    if(!(len>=64&&len<=320&&Number.isInteger(panels)&&panels>=2&&panels<=6))continue;
    const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
    const along=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const across=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    const at=(t:number,d:number)=>({x:(a.x+t*u-d*v)*scale*100/w,y:(a.y+t*v+d*u)*scale*100/h});
    for(const cap of caps){
      const x=along(cap.a),y=along(cap.b),z=across(cap.a),q=across(cap.b);
      const middle=(x+y)/2,distance=Math.abs(z+q)/2,side=Math.sign(z+q);
      const step=len/panels,joint=Math.round(middle/step);
      if(distance<9||distance>19||Math.abs(z-q)>.5||joint<1||joint>=panels||
         Math.abs(middle-joint*step)>step*.14)continue;
      if(--budget<0)return [];
      // Both sides of the cap must already extend into the room.
      if(![cap.a,cap.b].every(p=>traces.some(l=>[l.a,l.b].some(tip=>{
        const back=tip===l.a?l.b:l.a;
        return Math.hypot(tip.x-p.x,tip.y-p.y)<2&&side*(across(back)-across(tip))>25&&
          Math.abs(along(back)-along(tip))<Math.abs(across(back)-across(tip))*.05;
      }))))continue;
      const tone=(s:number,d:number)=>{
        const t=middle+s,i=Math.floor((a.x+t*u-side*d*v)*scale),j=Math.floor((a.y+t*v+side*d*u)*scale);
        if(i<0||i>=w||j<0||j>=h)return 255;
        const c=pixels[j*w+i];
        return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      // The end cap and rail must still be inked on both sides.
      if(![-3.5,3.5].every(t=>tone(t,0)<130&&tone(t,distance)<130))continue;
      const count=Math.ceil(distance-5);
      let best=-1,offset=0,radius=0;
      for(let s=-1.5;s<=1.5;s+=.25)for(const half of [1.25,1.5,1.75,2]){
        let score=0,open=0;
        for(let i=0;i<count;i++){
          const d=3+(distance-5.5)*i/(count-1);
          const edge=(t:number)=>Math.min(tone(t-.35,d),tone(t,d),tone(t+.35,d));
          const left=edge(s-half),right=edge(s+half),center=tone(s,d);
          if(Math.max(left,right)>125){score=-1;break;}
          if(center>120&&tone(s-half-1.6,d)>175&&tone(s+half+1.6,d)>175)open++;
          score+=center-(left+right)*.5;
        }
        if(open>=count*.62&&score>count*100&&score>best){best=score;offset=s;radius=half;}
      }
      if(best<0)continue;
      // Include both joins in the continuity check, where the clear
      // channel disappears into the printed end cap or the track.
      const continuous=(s:number)=>{
        for(let d=0;d<distance;d+=.5){
          if(Math.min(tone(s-.5,d),tone(s,d),tone(s+.5,d))>145)return false;
        }
        return true;
      };
      if(!continuous(offset-radius)||!continuous(offset+radius))continue;
      const t=middle+offset;
      // Leave the track intact. The rendered wall end meets the inner
      // face of the frame, never continuing through it onto the deck.
      const depth=z+(q-z)*(t-x)/(y-x);
      const point=(dx:number,d:number)=>at(t+dx,d);
      const band=[point(-2,depth*.96),point(2,depth*.96),point(2,side),point(-2,side)];
      const tip=at(t,side*1.5),end=px(tip);
      if(!clear(band)||added.some(l=>Math.hypot(px(l.b).x-end.x,px(l.b).y-end.y)<4))continue;
      added.push({a:at(t,depth),b:tip});
    }
  }
  return added;
}
