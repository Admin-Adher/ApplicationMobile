import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import {loggiaSeating} from './volume-loggia-seating';

// A return beside a recessed pool can be filled to the inner face of
// the bedroom wall. Follow the two leaves through the return, leaving
// the solid pier in line with the sliding door and the slab lip outside.
export function poolEnd(sheet:SheetPixels,level:VolumeLevel):VolumeLevel {
  const {pixels,width:w,height:h}=sheet;
  const {structuralWalls:walls,sliders,rails,footprints,terracePools:pools}=level;
  if(level.cover||level.purpose||!walls||walls.length>900||!sliders||sliders.length>80||
    !pools?.length||pools.length>20||!rails||rails.length>160||!footprints||
    footprints.flat().length>4096||pixels.length!==w*h||w*h>4e6)return level;
  const {hypot,abs,min,max,floor}=Math;
  for(const bay of sliders){
    if(bay.panels!==3||bay.frameCut)continue;
    const dx=(bay.b.x-bay.a.x)*w/100,dy=(bay.b.y-bay.a.y)*h/100;
    const length=hypot(dx,dy),u=dx/length,v=dy/length;
    if(!(length>65&&length<165))continue;
    const local=(p:Point)=>{
      const x=(p.x-bay.b.x)*w/100,y=(p.y-bay.b.y)*h/100;
      return {x:x*u+y*v,y:y*u-x*v};
    };
    const point=(x:number,y:number)=>({x:bay.b.x+(x*u-y*v)*100/w,y:bay.b.y+(x*v+y*u)*100/h});
    const edge=(q:{a:Point;b:Point})=>({a:local(q.a),b:local(q.b)});
    const section=(q:{a:Point;b:Point})=>{
      const {a,b}=edge(q);
      return {l:min(a.x,b.x),r:max(a.x,b.x),t:min(a.y,b.y),b:max(a.y,b.y)};
    };
    const lip=rails.find(q=>{
      const p=section(q);
      return q.lip&&p.r>length*.08&&p.r<length*.14&&p.l< -2*length&&
        p.t>length*.73&&p.b<length*.94&&p.b-p.t<.5;
    });
    if(!lip)continue;
    const guard=rails.find(q=>{
      const {a,b}=edge(q);
      return !q.lip&&!q.slats&&abs(b.y-a.y)<.5&&b.y>.6*length&&b.y<.78*length&&
        abs(b.x+length)<.08*length&&a.x< -2*length&&a.x> -2.8*length;
    });
    if(!guard)continue;
    const {a:start,b:end}=edge(guard),depth=end.y;
    if(!pools.some(q=>q.length===4&&q.map(local).every(p=>p.x>start.x&&p.x<end.x&&p.y>0&&p.y<depth)))continue;
    const strip=walls.find(q=>{
      const p=section(q);
      return abs(p.l-end.x)<.5&&abs(p.r)<.5&&p.b-p.t<.5&&abs(p.t-depth)<length*.03;
    });
    const side=walls.find(q=>{
      const p=section(q);
      return p.r-p.l<.4&&abs(p.l)<.4&&p.t< -length&&p.t> -1.4*length&&abs(p.b)<.04*length;
    });
    const block=walls.find(q=>{
      const p=section(q);
      return p.r-p.l<.4&&p.l>0&&p.l<.07*length&&abs(p.t)<.04*length&&
        abs(p.b-section(lip).t)<1&&((q.widthPct??0)*w/100)>.085*length;
    });
    if(!strip||!side||!block)continue;
    const top=section(side).t,base=section(lip).t;
    const cuts=[...level.openings??[],...level.doors??[],...level.passages??[],...sliders,...rails,...walls];
    if(cuts.some(q=>{
      if(q===bay||q===guard||q===lip||q===side||q===strip||q===block)return false;
      const p=section(q);
      return p.r>-.02*length&&p.l<.14*length&&p.b>top+1&&p.t<base-1||
        p.r>end.x+1&&p.l<0&&p.t<depth+2&&p.b>depth-2;
    }))continue;
    const tone=(x:number,y:number)=>{
      const p=point(x,y),i=floor(p.x*w/100),j=floor(p.y*h/100);
      if(i<0||j<0||i>=w||j>=h)return 255;
      const n=pixels[j*w+i];
      return n>>>24>225?max(n&255,n>>>8&255,n>>>16&255):255;
    };
    const count=(test:(t:number)=>boolean)=>{
      let hits=0;
      for(let j=0;j<40;j++)if(test((j+.5)/40))hits++;
      return hits;
    };
    // Test the same ink bands on the confirmed rail and its continuation.
    const delta=length*.019;
    if([start.x,end.x].some((x,i)=>{
      const span=i?-end.x:end.x-start.x;
      return count(t=>tone(x+t*span,depth)<175&&tone(x+t*span,depth-delta)<175&&
        tone(x+t*span,depth+delta*3)>190)<33;
    }))continue;
    for(const ring of footprints){
      const xy=ring.map(local);
      const ix=xy.findIndex(p=>abs(p.y-top)<.04*length&&p.x>.08*length&&p.x<.13*length);
      const stop=xy.findIndex((p,i)=>i>ix&&abs(p.y-base)<1.5&&abs(p.x-section(lip).r)<1);
      if(ix<0||stop<ix+3||stop-ix>14)continue;
      const a=xy[ix],inner=xy.slice(ix+1,stop),width=a.x;
      // Do not fill an existing recess that contains another volume.
      if([...footprints.filter(q=>q!==ring),...level.serviceVoids??[],...level.stairs??[],
         ...level.walkways??[],...level.wardrobes??[],...level.decks??[]].some(q=>{
        const pts=q.map(local);
        return pts.some(p=>p.x>1&&p.x<width&&p.y>top&&p.y<base);
      }))continue;
      if(abs(inner[0].x)>.02*length||abs(inner[0].y-a.y)>.5||
         inner.some(p=>p.x< -1||p.x>width+2||p.y<a.y-.5||p.y>base))continue;
      const leaf=width*.25;
      const supported=(lo:number,hi:number)=>count(t=>{
        const y=lo+(hi-lo)*t;
        return [0,leaf,width-leaf,width].every(x=>[0,.8,-.8].some(k=>tone(x+k,y)<175))&&tone(width*.45,y)>192;
      })>=32;
      if(!supported(top+2,-width*1.3)||!supported(width*.5,base-width*.5))continue;
      const bar=(x:number,y:number,r:number,b:number,g:number)=>({a:point(x,y),b:point(r,b),widthPct:g*100/w});
      const line=(y:number)=>count(t=>tone(width*(.12+t*.76),y)<170);
      let pier=NaN;
      for(let j=.6*width;j<1.4*width;j+=.5)if(line(-j)>34)pier=-j;
      if(!Number.isFinite(pier)||line(.5)<34||line(pier/2)<34)continue;
      const innerX=leaf*.25,outerX=width-leaf/2,foot=xy[stop].y;
      const inset=(y:number,b:number)=>[point(innerX+leaf/2,y),point(width-leaf,y),
        point(width-leaf,b),point(innerX+leaf/2,b)];
      if(line(a.y)<31&&line(a.y-1)<31)continue;
      const finish=point(width,foot);
      // Show the other track in section only where both jambs span
      // the pool guard and both parallel frame strokes are printed.
      const facing=sliders.find(q=>{
        const p=section(q);
        return q.panels===4&&p.b-p.t<1&&abs(p.l-start.x)<1&&abs(p.r-end.x)<1&&
          p.t<-.55*length&&p.t>-.9*length&&count(t=>{
            const x=p.l+(p.r-p.l)*t;
            return tone(x,p.t-2*delta)<190&&tone(x,p.t+delta)<190;
          })>=34;
      });
      const out:VolumeLevel={...level,
        footprints:footprints.map(q=>q===ring?[...q.slice(0,ix+1),finish,...q.slice(stop+1)]:q),
        structuralWalls:[...walls.filter(q=>q!==strip&&q!==side&&q!==block),
          bar(innerX,top,innerX,foot,leaf),bar(outerX,a.y,outerX,foot,leaf),
          bar(innerX,a.y+leaf/2,outerX,a.y+leaf/2,leaf),
          bar(innerX+leaf/2,(pier+1)/2,width-leaf,(pier+1)/2,1-pier),
          bar(innerX,foot-leaf/2,outerX,foot-leaf/2,leaf)],
        serviceVoids:[...level.serviceVoids??[],inset(top,pier),inset(1,foot-leaf)],
        rails:rails.map(q=>q===guard?{...q,b:point(innerX-leaf/2,depth)}:q===lip?
          {...q,b:point(width,base)}:q),
        sliders:sliders.map(q=>q===bay||q===facing?{...q,frameCut:true}:q)};
      return loggiaSeating(sheet,out,true);
    }
  }
  return level;
}
