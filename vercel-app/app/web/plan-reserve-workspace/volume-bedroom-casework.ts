import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';

type Ink=(x:number,y:number)=>number;
type Box={x0:number;x1:number;y0:number;y1:number};
const valid=(p:Point)=>!!p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100&&Number.isFinite(p.x+p.y);
const rim=Array.from({length:16},(_,i)=>[Math.cos(i*Math.PI/8),Math.sin(i*Math.PI/8)]);
const stroke=(ink:Ink,x:number,y:number)=>Math.max(ink(x-1,y),ink(x,y),ink(x+1,y));

// A printed bedside light makes a compact dark disk even when the rings
// merge in a thumbnail. Require the lighter surround, a cabinet edge and
// clear space ahead. Never mirror evidence to the other side of a bed.
function side(ink:Ink,half:number,sign:number){
  let best=0,result:Box|undefined;
  for(let y=half+4;y<=half+12;y++)for(let x=1;x<=7;x++){
    let dark=0,light=0;
    for(const [u,v] of rim){
      if(ink(x+u*2.7,(y+v*2.7)*sign)>112)dark++;
      if(ink(x+u*4.8,(y+v*4.8)*sign)<115)light++;
    }
    if(dark<11||light<9)continue;
    let face=0,front=0;
    for(let i=x+3.5;i<=x+6;i+=.5){
      let support=0,clear=0;
      for(let j=-4;j<=4;j++){
        const d=(y+j)*sign;
        if(ink(i,d)>30&&ink(i,d)<145)support++;
        if(ink(i+2.5,d)<32)clear++;
      }
      if(clear>=6&&support>face){front=i;face=support;}
    }
    if(face<4)continue;
    const score=dark+light+face;
    if(score>best){
      best=score;
      const span=Math.min(5,y-half-.5);
      result={x0:x-(front-x),x1:front,y0:y*sign-span,y1:y*sign+span};
    }
  }
  return result;
}

// Follow a pale, uninterrupted cabinet edge and its backing at the foot
// of the bed. The hatch has to repeat in one direction, with clear strips
// between strokes. A nearby wall, tile grid or dashed bed is insufficient.
function opposite(ink:Ink,length:number,slopes:number[]){
  let best=0,result:Box|undefined;
  for(let x=Math.round(1.38*length);x<=2.2*length;x++){
    const edge=(y:number)=>stroke(ink,x,y)>42&&ink(x-3,y)<45&&ink(x+3,y)<125&&ink(x+1,y)<150;
    let line=0,grey=0;
    for(let y=-13;y<=13;y++){
      if(edge(y))line++;
      const c=ink(x,y);
      if(c>=32&&c<145)grey++;
    }
    if(line<21||grey<12)continue;
    const ends=[-1,1].map(s=>{
      let last=0;
      for(let i=1;i<=88&&i-last<=5;i++)if(edge(s*i))last=i;
      return last*s;
    });
    let [y0,y1]=ends;
    if(y0>-9||y1<9||y1-y0<42||y1-y0>132)continue;
    const hatch=(y:number,s:number)=>{
      let hits=0,gaps=0;
      for(let i=2;i<=6;i++){
        const j=y+s*(i-4),c=ink(x+i,j),off=Math.abs(s)>1.5?3:2;
        if(c>=25&&c<140)hits++;
        if(ink(x+i,j-off)<26&&ink(x+i,j+off)<26)gaps++;
      }
      return hits>=4&&gaps>=3;
    };
    let marks:number[]=[];
    for(const sign of slopes){
      if(!Number.isFinite(sign)||Math.abs(sign)>2.6||Math.abs(sign)<.35)continue;
      const strokes:number[]=[];
      for(let y=y0+2;y<=y1-2;y++)if(hatch(y,sign)){strokes.push(y);y+=3;}
      if(strokes.length>marks.length)marks=strokes;
    }
    if(marks.length<5||marks[marks.length-1]-marks[0]<32||marks[0]>=5||marks[marks.length-1]<=-5)continue;
    y0=Math.max(y0,marks[0]-6);y1=Math.min(y1,marks[marks.length-1]+6);
    let supported=0,depth=0;
    for(let y=y0;y<=y1;y++){
      for(let d=6;d<=13;d++)if(ink(x+d,y)>65){supported++;depth+=d;break;}
    }
    if(supported<.7*(y1-y0+1))continue;
    const score=grey+marks.length+line+.16*(y1-y0);
    if(score>best){
      best=score;
      result={x0:x,x1:x+depth/supported,y0,y1};
    }
  }
  return result;
}

// A crossing annotation can fragment just one mattress. Recover its own
// outline, not a reflected copy. Both dashed sides and the dashed foot,
// two separate pillows and an outer bedside mark must all be present.
function adjacent(ink:Ink,width:number,length:number,sign:number){
  if(width<26||width>32||length<40||length>47)return;
  const half=width/2;
  const pale=(x:number,y:number)=>{
    const value=ink(x,y*sign);
    return value>37&&value<140;
  };
  const dashed=(n:number,sample:(i:number)=>boolean)=>{
    let amount=0,gap=0,space=0;
    for(let i=0;i<n;i++){
      if(sample(i)){amount++;gap=0;}
      else space=Math.max(space,++gap);
    }
    return amount>=.36*n&&amount<=.84*n&&space>=3?amount:0;
  };
  const edge=(start:number)=>{
    let best=0,at=0;
    for(let y=start;y<=start+6;y+=.5){
      const value=dashed(length-12,i=>pale(i+12,y));
      if(value>best){best=value;at=y;}
    }
    return at;
  };
  const lo=edge(half+10),hi=edge(lo+width-2);
  if(!lo||!hi)return;
  const mid=(lo+hi)/2;
  const lamp=side(ink,hi,sign);
  if(!lamp)return;
  let foot=0,best=0;
  for(let x=length-1;x<=length+3;x+=.5){
    const value=dashed(hi-lo,i=>pale(x,lo+i));
    if(value>best){best=value;foot=x;}
  }
  if(!foot)return;
  const pillow=(offset:number)=>{
    for(let x=9;x<=13;x++){
      let marked=0,white=0;
      for(let j=3;j<=11;j++){
        const y=mid+j*offset;
        if(pale(x,y)||pale(x+.8,y))marked++;
        if(ink(x-3,y*sign)<30)white++;
      }
      if(marked>=7&&white>=6)return true;
    }
    return false;
  };
  if(!pillow(-1)||!pillow(1))return;
  for(const s of [-1,1]){
    let cap=0;
    for(let x=3;x<=9;x++)if([1,2,3].some(j=>pale(x,mid+j*s)))cap++;
    if(cap<5)return;
  }
  return {x0:1,x1:foot,y0:sign>0?lo:-hi,y1:sign>0?hi:-lo};
}

export function bedroomCasework(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet,scale=Math.max(w,h)/2000;
  const {beds=[],footprints=[],structuralWalls:walls=[],bedroomOwners:owners}=level;
  if(!Number.isFinite(level.width+level.height)||level.width<=0||level.height<=0||
    !beds.length||beds.length>48||!footprints.length||footprints.length>64||walls.length>512||
    !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||w*h!==pixels?.length||
    w*h>4e6||scale<.75||scale>1.2||Math.abs(w/h*level.height/level.width-1)>.02||
    footprints.reduce((n,r)=>n+r.length,0)>4096||footprints.some(r=>r.length<3||!r.every(valid))||
    (level.fittings?.length??0)>320||(level.kitchens?.length??0)>48)return level;
  if(owners&&(['beds','nightstands','consoles'] as const).some(k=>
    !Array.isArray(owners[k])||owners[k].length!==(level[k]?.length??0)))return level;
  const groups=[beds,level.stairs,level.baths,level.basins,level.toilets,level.bidets,level.wardrobes,level.nightstands,
    level.bedsideShelves,level.consoles,level.bayCabinets,level.benches,level.sofas,level.armchairs,level.lowTables,
    level.sideTables,level.tables,level.chairs,level.loungers,level.coffeeTables,level.equipment,level.racks,level.recycling,
    level.squareTables,level.serviceSinks,level.serviceCounters,level.serviceCabinets,level.insetCounters,
    level.kitchens?.map(q=>q.top),level.fittings?.map(q=>q.ring)];
  const spans=[walls,level.posts,level.rails,level.openings,level.sliders,level.doors,level.passages,level.suiteAccess,
    level.slidingAccess,level.sideAccess,level.halls,level.thresholds,level.jambs];
  if(groups.reduce((n,g)=>n+(g?.length??0),0)>640||spans.reduce((n,g)=>n+(g?.length??0),0)>768)return level;
  const occupied=groups.flatMap(g=>g??[]),bars=spans.flatMap(g=>g??[]);
  if(occupied.some(q=>!q||q.length<3||q.length>64||!q.every(valid))||bars.some(l=>!valid(l?.a)||!valid(l.b)))return level;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const mattresses=beds.slice();
  const nightstands=[...level.nightstands??[]],consoles=[...level.consoles??[]];
  const next=owners&&{beds:[...owners.beds],nightstands:[...owners.nightstands],consoles:[...owners.consoles]};
  let changed=false;
  for(const [index,bed] of mattresses.entries()){
    if(bed.length!==4)continue;
    const [a,b,c,d]=bed.map(px);
    const length=Math.hypot(d.x-a.x,d.y-a.y),width=Math.hypot(b.x-a.x,b.y-a.y);
    if(length<36||length>52||width<25||width>49)continue;
    const u=(d.x-a.x)/length,v=(d.y-a.y)/length,s=(b.x-a.x)/width,t=(b.y-a.y)/width;
    if(Math.abs(u*s+v*t)>.02||Math.hypot(c.x-b.x-d.x+a.x,c.y-b.y-d.y+a.y)>1)continue;
    const ox=(a.x+b.x)/2,oy=(a.y+b.y)/2;
    const X=(x:number,y:number)=>ox+x*u+y*s,Y=(x:number,y:number)=>oy+x*v+y*t;
    const point=(x:number,y:number)=>({x:X(x,y)*scale*100/w,y:Y(x,y)*scale*100/h});
    const local=(p:Point)=>{
      const {x,y}=px(p),det=u*t-v*s;
      return {x:((x-ox)*t-(y-oy)*s)/det,y:((y-oy)*u-(x-ox)*v)/det};
    };
    const ink:Ink=(x,y)=>{
      const i=Math.floor(X(x,y)*scale),j=Math.floor(Y(x,y)*scale);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const rgb=pixels[j*w+i];
      return 255-((rgb&255)+(rgb>>>8&255)+(rgb>>>16&255))/3;
    };
    function add(box:Box|undefined,key:'nightstands'|'consoles'|'beds'){
      if(!box||key==='consoles'&&consoles.length>=100||key==='nightstands'&&nightstands.length>=100)return;
      let {x0,x1}=box;
      const {y0,y1}=box;
      const bedside=key==='nightstands';
      // Shrink the rear of a unit at a measured wall or slab edge.
      // Never move its front and never reduce it to a sliver.
      const fit=()=>{
        if(key==='beds'){x0+=.5;return x0<=2.5;}
        if(bedside)x0+=.5;
        else x1-=.5;
        return x1-x0>=6;
      };
      const blocks=(p:Point,q:Point,pad:number)=>{
        const a=local(p),b=local(q);
        if(Math.max(a.y,b.y)<y0-pad||Math.min(a.y,b.y)>y1+pad)return false;
        const clamp=(n:number)=>Math.max(0,Math.min(1,n));
        const at=(y:number)=>a.x+(b.x-a.x)*clamp((y-a.y)/(b.y-a.y));
        const l=a.y===b.y?a.x:at(y0-pad),r=a.y===b.y?b.x:at(y1+pad);
        return Math.max(l,r)>=x0-pad&&Math.min(l,r)<=x1+pad;
      };
      // Do not reach through a partition into the next room. Test the
      // sight line from the bed to the new item on the same piece of slab.
      const hidden=(p:Point,q:Point)=>{
        const a=local(p),b=local(q);
        if(key==='consoles'){
          if((a.y>0)===(b.y>0))return false;
          const x=a.x-a.y*(b.x-a.x)/(b.y-a.y);
          return length-1<x&&x<x0;
        }
        const x=key==='beds'?length/2:5;
        if((a.x>x)===(b.x>x))return false;
        const y=a.y+(x-a.x)*(b.y-a.y)/(b.x-a.x);
        return y0>0?y>width/2-1&&y<y0:y<-width/2+1&&y>y1;
      };
      for(const l of bars){
        if(hidden(l.a,l.b))return;
        while(blocks(l.a,l.b,1.5))if(!fit())return;
      }
      let inside=false;
      for(const ring of footprints){
        for(let i=0;i<ring.length;i++){
          const a=ring[i],b=ring[(i+1)%ring.length];
          if(hidden(a,b))return;
          while(blocks(a,b,0))if(!fit())return;
          const p=local(a),q=local(b);
          if((p.y>y0)!==(q.y>y0)&&p.x+(q.x-p.x)*(y0-p.y)/(q.y-p.y)>(key==='consoles'?x0:x1))inside=!inside;
        }
      }
      if(!inside)return;
      for(const item of occupied){
        const points=item.map(local);
        if(points.every(p=>p.x<x0)||points.every(p=>p.x>x1)||points.every(p=>p.y<y0)||points.every(p=>p.y>y1))continue;
        return;
      }
      const q=[point(x0,y0),point(x0,y1),point(x1,y1),point(x1,y0)];
      if(!q.every(valid))return;
      (key==='beds'?mattresses:bedside?nightstands:consoles).push(q);
      next?.[key].push(next.beds[index]??'');
      occupied.push(q);changed=true;
    }
    for(const sign of [-1,1]){
      const table=side(ink,width/2,sign);
      add(table,'nightstands');
      if(table&&index<beds.length&&mattresses.length<48)add(adjacent(ink,width,length,sign),'beds');
    }
    add(opposite(ink,length,[(u-v)/(t-s),-(u+v)/(t+s)]),'consoles');
  }
  return changed?{...level,beds:mattresses,nightstands,consoles,...(next?{bedroomOwners:next}:{})}:level;
}
