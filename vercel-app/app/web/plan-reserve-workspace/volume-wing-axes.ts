import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Wall={a:Point;b:Point;widthPct?:number};
const {abs,hypot,min,max}=Math;
const near=(a:number,b:number,d=2)=>abs(a-b)<d;

// Recheck long runs in the measured orientation of detached wings.
// This precedes the door audit. An axis vote at page scale may split
// on a single pale pixel or follow a dimension line across two rooms.
export function wingAxes(sheet:SheetPixels,n:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet,{structuralWalls:walls,footprints:rings}=n;
  if(!n.cover||n.purpose!=='furniture'||!walls?.length||walls.length>480||!rings||rings.length<2||
    rings.length>12||!n.decks||n.decks.length!==rings.length||!n.baths?.length||!n.beds?.length||
    !n.toilets?.length||n.rooms.some(r=>r.confirmed)||n.doors?.length||n.slidingAccess?.length||
    [n.baths,n.beds,n.toilets,n.bidets,n.stairs,n.rails,n.passages,n.openings,n.sliders,n.thresholds].some(q=>q&&q.length>160)||
    w<=0||h<=0||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w*h!==pixels.length||w*h>4000000)return n;
  const replaced=new Set<Wall>();
  const changes=new Map<Wall,Wall[]>(),add:Wall[]=[];
  for(const ring of rings){
    if(ring.length!==4)continue;
    const [o,e,,d]=ring,X=(e.x-o.x)*w,Y=(e.y-o.y)*h,width=hypot(X,Y),c=X/width,s=Y/width;
    const scale=hypot((d.x-o.x)*w,(d.y-o.y)*h)/400,D=width/scale;
    if(!(D>145&&D<410&&scale>45&&scale<145))continue;
    const local=(p:Point)=>({x:((p.x-o.x)*w*c+(p.y-o.y)*h*s)/scale,y:((p.y-o.y)*h*c-(p.x-o.x)*w*s)/scale});
    const P=(x:number,y:number)=>({x:o.x+(x*c-y*s)*scale/w,y:o.y+(x*s+y*c)*scale/h});
    if(!near(local(d).x,0,1)||!near(local(d).y,400,1)||!near(local(ring[2]).x,D,1)||!near(local(ring[2]).y,400,1))continue;
    const box=(q:Point[])=>{
      const a=q.map(local),l=min(...a.map(p=>p.x)),r=max(...a.map(p=>p.x)),t=min(...a.map(p=>p.y)),b=max(...a.map(p=>p.y));
      return {l,r,t,b,x:(l+r)/2,y:(t+b)/2,w:r-l,h:b-t};
    };
    const deck=n.decks.filter(q=>q.length===4).map(box).find(q=>near(q.l,0)&&near(q.r,D)&&near(q.b,400)&&q.t>285&&q.t<345);
    if(!deck)continue;
    const H=deck.t;
    const inside=({x,y}:Point)=>x>0&&x<D&&y>0&&y<H;
    const items=(q?:Point[][])=>(q??[]).filter(r=>r.length===4).map(box).filter(inside);
    const beds=items(n.beds),baths=items(n.baths),wc=items(n.toilets);
    if(!beds.length||baths.length!==1||!wc.length)continue;
    const runs=walls.filter(z=>!z.widthPct).map(z=>({...box([z.a,z.b]),z})).filter(inside);
    const vertical=runs.filter(q=>q.w<1.6&&q.h>10),cross=runs.filter(q=>q.h<2&&q.w>20);
    const ink=(x:number,y:number)=>{
      const p=P(x,y),i=Math.floor(p.x*w/100),j=Math.floor(p.y*h/100);
      if(i<0||j<0||i>=w||j>=h)return false;
      const k=pixels[j*w+i];
      return (k&255)+(k>>8&255)+(k>>16&255)<540;
    };
    const count=(test:(f:number)=>boolean)=>{
      let hits=0;
      for(let i=0;i<48;i++)if(test((i+.5)/48))hits++;
      return hits;
    };
    const along=(x:number,t:number,b:number)=>count(f=>ink(x,t+f*(b-t)));
    const across=(y:number,l:number,r:number)=>count(f=>ink(l+f*(r-l),y));
    const v=(x:number,t:number,b:number)=>({a:P(x,t),b:P(x,b)});
    const cuts=[...n.passages??[],...n.openings??[],...n.sliders??[],...n.thresholds??[]].map(z=>box([z.a,z.b]));
    const obstructed=(x:number,t:number,b:number)=>cuts.some(z=>z.l<x+1&&z.r>x-1&&z.t<b-2&&z.b>t+2);
    // Opposed washrooms. Follow the measured back of the dressing and
    // the inset on the living side down to the glazed facade.
    if(wc.length===2&&beds.length===1&&baths[0].w>baths[0].h&&items(n.bidets).length===1){
      let host=cross.find(q=>q.r>D-4&&q.y>H*.38&&q.y<H*.57&&q.w>D*.36);
      const head=cross.find(q=>q.t< H*.25&&q.b>baths[0].b&&q.l<baths[0].l-40&&q.r>baths[0].r);
      if(!head)continue;
      const base=runs.find(q=>q.h<4&&q.y>head.y+60&&q.y<head.y+110&&q.l<beds[0].l&&q.r>beds[0].r&&q.r<D*.52);
      const back=vertical.find(q=>base&&near(q.b,base.y,3)&&q.x>head.l+44&&q.x<baths[0].l-13&&q.t>head.y+24);
      if(base&&back&&!obstructed(back.x,head.y,back.t)&&along(back.x+.5,head.y+3,back.t)>39&&
        along(back.x+1,head.y+3,back.t)>39){
        const t=head.y+12;
        if(along(back.x+.5,t,back.t)>41)changes.set(back.z,[v(back.x,t,back.b)]);
      }
      // The crossing can be split into two overlapping observations.
      // Use the axis of the level run, stopping at the outside face.
      const tail=cross.find(q=>q.r>D-4&&q.y>H*.38&&q.y<H*.57&&q.w>D*.27&&q.h>1);
      const start=cross.find(q=>tail&&q.h<.4&&near(q.y,tail.y,2)&&q.l<tail.l-10&&q.r>tail.l+12&&q.r<tail.r);
      if(!host&&tail&&start&&across(start.y,start.l,D)>30){
        host={...start,r:D,w:D-start.l};
        changes.set(tail.z,[]);
        changes.set(start.z,[{a:P(start.l,start.y),b:P(D,start.y)}]);
        for(const z of vertical){
          if(z.x<=start.l||z.x>=D)continue;
          if(near(z.b,start.y,3)&&z.b>start.y+1)changes.set(z.z,[v(z.x,z.t,start.y)]);
          if(near(z.t,0,2)&&z.t<-1&&z.b<head.y)changes.set(z.z,[v(z.x,0,z.b)]);
        }
      }else if(host&&host.r>D&&host.h<.4&&host.l>D*.45){
        changes.set(host.z,[{a:P(host.l,host.y),b:P(D,host.y)}]);
      }
      if(!host||vertical.some(q=>q.x>D-30&&q.x<D-8&&q.b>H-25))continue;
      let x=0,best=40;
      for(let k=D-26;k<D-13;k+=.5){
        const hits=along(k,host.y,H-3);
        if(hits>best&&along(k+3,host.y,H-3)>=30&&along(k+7,host.y,H-3)<30){x=k;best=hits;}
      }
      if(x&&!obstructed(x,host.y,H)&&across(H-3,x,D)>20)add.push(v(x+1,host.y,H));
    }
    const bath=baths[0];
    if(wc.length!==1||bath.h<bath.w||beds.some(z=>z.x>D/2)||bath.l<D*.6)continue;
    const transverse=cross.find(q=>q.l<25&&q.r>D*.46&&q.y>wc[0].t-18&&q.y<wc[0].b);
    if(!transverse)continue;
    const ledge=runs.find(q=>q.l>9&&q.l<32&&q.w>29&&q.w<72&&q.h<6&&q.y>transverse.y+12&&q.y<transverse.y+32);
    if(!ledge)continue;
    // The thin end of a cross wall can stop inside the exterior wall.
    // Finish it on the exterior axis only when the return is printed.
    if(transverse.l>0&&transverse.l<3&&transverse.h<.4&&ledge.l>12&&
      walls.some(z=>{const q=box([z.a,z.b]);return near(q.x,0,.4)&&q.w<.4&&near(q.t,0,1)&&near(q.b,H,1);})&&
      across(transverse.y,4,ledge.l)>28&&!obstructed(2,transverse.y-3,transverse.y+3)){
      changes.set(transverse.z,[{a:P(0,transverse.y),b:P(transverse.r,transverse.y)}]);
    }
    // A cabinet end on an angled upper landing can be misclassified
    // as a separate partition through the cabinet.
    if(items(n.stairs).length===1&&beds.length===2){
      const end=vertical.find(q=>near(q.x,ledge.r)&&near(q.t,transverse.y)&&near(q.b,ledge.y,4));
      const spine=runs.find(q=>q.h>H*.6&&q.w<6&&q.x>ledge.r+25&&q.x<wc[0].l&&q.b>H);
      const lower=runs.find(q=>q.h<6&&q.w>30&&q.y<bath.t&&q.y>bath.t-12&&spine&&near(q.l,spine.x,18));
      if(end&&spine&&lower&&across(ledge.y-1,ledge.l,ledge.r)>32&&along(end.x,transverse.y,ledge.y)>=31){
        const a=local(spine.z.a),b=local(spine.z.b);
        const point=(y:number)=>P(a.x+(b.x-a.x)*(y-a.y)/(b.y-a.y)+spine.w/3,y);
        changes.set(end.z,[]);
        changes.set(spine.z,[{a:point(lower.y-1.5),b:point(spine.b)}]);
      }
    }
    // An angled dimension or revision line is not a continuous
    // return. Require both the long lining and its printed junction.
    if(!items(n.stairs).length&&beds.length===1&&ledge.h>2&&ledge.h<6){
      const diagonal=runs.find(q=>q.h>H*.6&&q.w>18&&q.w<35&&q.l>bath.l&&q.t<transverse.t);
      if(!diagonal)continue;
      let x=0,best=41;
      for(let k=ledge.l-3;k<=ledge.l+6;k+=.25){
        const hits=min(along(k-1,2,H-4),along(k+1,2,H-4));
        if(hits>best){best=hits;x=k;}
      }
      if(!x||obstructed(x,2,H)||vertical.some(q=>near(q.x,x,3)&&q.h>H*.5))continue;
      let y=0;
      for(let k=ledge.t;k<ledge.b+2;k+=.25)if(across(k,x,ledge.r)>44)y=k;
      if(!y)continue;
      const p=local(diagonal.z.a),q=local(diagonal.z.b);
      if(count(f=>ink(p.x+f*(q.x-p.x),p.y+f*(q.y-p.y)))>36)continue;
      const prior=n.rails?.find(z=>{
        const q=box([z.a,z.b]);
        return near(q.x,x,1)&&q.w<.6&&q.t<4&&q.b>y&&q.b<H*.5;
      });
      if(!prior)continue;
      changes.set(diagonal.z,[]);
      // The oblique duplicate crosses the same door as the supported
      // transverse wall. Keep the trace joining the recess.
      const duplicate=runs.find(q=>q.w>40&&q.h>5&&q.h<12&&q.l>ledge.r&&q.r<=transverse.r&&
        q.t<transverse.y&&q.b>transverse.y&&q.w>q.h*6);
      if(duplicate)changes.set(duplicate.z,[]);
      const divider=vertical.find(q=>q.t>wc[0].b&&q.t<wc[0].b+26&&q.b>H-2&&q.x>ledge.r+45&&q.x<wc[0].l);
      const rail=vertical.find(q=>q.t>wc[0].b&&q.t<wc[0].b+26&&q.b>bath.b-4&&near(q.x,wc[0].r,5));
      if(divider&&rail){
        const face=vertical.find(q=>q.t>rail.t+10&&q.t<rail.t+30&&near(q.x,rail.x-20,3)&&q.b< H*.6&&q.h>55);
        const parallel=vertical.find(q=>q.t>H*.54&&q.b<bath.t&&near(q.x,divider.x-5)&&q.h<35);
        if(face&&parallel&&near(face.b,parallel.t,5)&&along(rail.x,face.t,face.b)>32&&along(divider.x+1.5,parallel.t,parallel.b)>28){
          changes.set(face.z,[]);
          changes.set(parallel.z,[]);
        }
      }
      changes.set(ledge.z,[{a:P(x-1,y-.5),b:P(ledge.r,y-.5)}]);
      replaced.add(prior);
      const source=box([prior.a,prior.b]);
      add.push(v(source.x,source.t,H));
    }
  }
  if(!changes.size&&!add.length)return n;
  const next=walls.flatMap(z=>changes.get(z)??[z]).concat(add);
  return next.length<=480?{...n,structuralWalls:next,...(replaced.size?{rails:n.rails?.filter(z=>!replaced.has(z))}:{})}:n;
}
