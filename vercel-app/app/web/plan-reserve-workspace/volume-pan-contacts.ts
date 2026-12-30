import { insideRoom, type VolumeLevel } from './volume-geometry';
import { defaultCeiling, metersAtScale } from './volume-heights';
import { wallGauge } from './volume-jamb-ends';
import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

const mid=(p:Point,q:Point)=>({x:(p.x+q.x)/2,y:(p.y+q.y)/2});
const distance=(p:Point,q:Point)=>Math.hypot(p.x-q.x,p.y-q.y);
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const equipment=['toilets','bidets','basins','baths','insetCounters','wardrobes','serviceCounters',
  'serviceCabinets','serviceSinks','stairs','decks','beds','sofas','armchairs','chairs','loungers',
  'rugs','tables','lowTables','coffeeTables','sideTables','nightstands','consoles','bayCabinets','benches'] as const;

// Seat only an existing fixture against a unique observed backing. Keep
// the nose of the printed pan and its width. The rear of a cistern and
// the back of a rounded bidet are slightly inset from the symbol box.
export function seatPans(sheet:SheetPixels,level:VolumeLevel) {
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],rings=level.footprints??[];
  const breadth=level.metersPerWidth??metersAtScale(level.width,level.printScale);
  if(!(breadth&&Number.isFinite(breadth)&&breadth>0&&scale>=.75&&scale<=1.2)||
     !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<50||pixels.length!==w*h||
     !walls.length||walls.length>512||!rings.length||rings.length>128||
     rings.some(r=>r.length<3||r.length>512||!r.every(valid)))return;
  const half=wallGauge(defaultCeiling*w/scale/breadth,0)*.5;
  if(half<1||half>4)return;
  const lines=[level.doors,level.passages,level.openings,level.sliders,level.halls,level.jambs,
    level.suiteAccess,level.sideAccess,level.slidingAccess,level.posts,level.rails,level.thresholds,
    level.swingPairs,level.panelTracks].flatMap(a=>a??[]);
  const items=equipment.flatMap(k=>level[k]??[]);
  if(lines.length>512||items.length>1024||items.some(q=>q.length!==4||!q.every(valid))||
     [...walls,...lines].some(l=>!valid(l.a)||!valid(l.b)))return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const point=(p:Point)=>({x:p.x*100*scale/w,y:p.y*100*scale/h});
  const supported=(p:Point)=>valid(p)&&rings.reduce((hit,r)=>hit!==insideRoom(p,r),false);
  const changed:Point[][]=[];
  function seat(q:Point[],wc:boolean){
    const [a,b,c,d]=q.map(px),width=distance(a,b),depth=distance(a,d);
    if(width<5||width>12||depth<8||depth>18||Math.abs(width-distance(c,d))>.1||
       Math.abs(depth-distance(b,c))>.1)return q;
    const rear=mid(a,b),front=mid(c,d);
    const lip=wc?.995:.99,back=wc?.0125:.01;
    const nose={x:rear.x+(front.x-rear.x)*lip,y:rear.y+(front.y-rear.y)*lip};
    const candidates=walls.flatMap(line=>{
      const p=px(line.a),r=px(line.b),len=distance(p,r);
      if(len<width+8)return [];
      const sign=Math.sign((r.x-p.x)*(b.x-a.x)+(r.y-p.y)*(b.y-a.y));
      const u=sign*(r.x-p.x)/len,v=sign*(r.y-p.y)/len;
      if(!sign||Math.abs((b.x-a.x)*v-(b.y-a.y)*u)>width*.04)return [];
      const facing=Math.sign((front.y-rear.y)*u-(front.x-rear.x)*v);
      const x=(t:Point)=>(t.x-nose.x)*u+(t.y-nose.y)*v;
      const y=(t:Point)=>((t.y-nose.y)*u-(t.x-nose.x)*v)*facing;
      if(Math.min(x(p),x(r))>-width*.5-4||Math.max(x(p),x(r))<width*.5+4)return [];
      const size=(-y(p)-half)/(lip-back);
      if(size<depth*.81||size>depth*1.14)return [];
      const at=(s:number,t:number)=>({x:nose.x+s*u-t*v*facing,y:nose.y+s*v+t*u*facing});
      return [{line,size,x,y,at,axis:y(p)}];
    });
    if(candidates.length!==1)return q;
    const {line,size,x,y,at,axis}=candidates[0];
    const corner=(s:number,t:number)=>point(at(s*width*.5,(t-lip)*size));
    const next=[corner(-1,0),corner(1,0),corner(1,1),corner(-1,1)];
    if(next.every((t,i)=>distance(px(t),px(q[i]))<1e-5)||!next.every(supported))return q;
    // Both shoulders must show the same continuous stroke beyond the
    // symbol. A cistern outline alone cannot establish a wall.
    const ink=(p:Point)=>{
      const i=Math.floor(p.x*scale),j=Math.floor(p.y*scale);
      if(i<0||j<0||i>=w||j>=h)return false;
      const color=pixels[j*w+i];
      return (color&255)+(color>>>8&255)+(color>>>16&255)<465;
    };
    if(![-.5,0,.5,1,1.5,2].some(offset=>[-1,1].every(sign=>{
      let n=0,clear=0;
      for(let j=0;j<8;j++){
        const s=sign*(width*.5+1+j*.5);
        if(ink(at(s,axis+offset)))n++;
        if(!ink(at(s,axis+half+2.5)))clear++;
      }
      return n>=7&&clear>=5;
    })))return q;
    // Protect the swept envelope of both boxes, including an access
    // crossing it with neither endpoint inside. Never cross a slab hole.
    const start=Math.min(-size*lip,y(a),y(b))-.3;
    const overlaps=(path:Point[])=>{
      const pts=path.map(px),xs=pts.map(x),ys=pts.map(y);
      return Math.min(...xs)<width*.5+.4&&Math.max(...xs)>-width*.5-.4&&
        Math.min(...ys)<.8&&Math.max(...ys)>start;
    };
    const blocked=(l:WallTrace)=>l!==line&&overlaps([l.a,l.b]);
    if(lines.some(blocked)||walls.some(blocked)||items.some(other=>other!==q&&overlaps(other))||
       changed.some(overlaps)||rings.some(r=>r.some((p,i)=>overlaps([p,r[(i+1)%r.length]]))))return q;
    changed.push(next);
    return next;
  }
  const toilets=(level.toilets??[]).map(q=>seat(q,true));
  const bidets=(level.bidets??[]).map(q=>seat(q,false));
  if(changed.length)return {toilets,bidets,changed};
}
