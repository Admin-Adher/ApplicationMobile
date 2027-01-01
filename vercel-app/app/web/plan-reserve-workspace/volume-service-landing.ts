import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// Landing beside an offset washroom. Use the inside faces of the well
// as a coordinate frame. Do not copy this layout to an empty shaft.
export function serviceLanding(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width,height}=sheet;
  if(level.purpose||!level.liftCars?.length||!level.doors?.length||!level.structuralWalls?.length||
    !level.fittings?.length||!level.footprints?.length||pixels.length!==width*height||
    level.liftCars.length>16||level.structuralWalls.length>950||level.footprints.length>400||
    level.doors.length>200||level.fittings.length>=320||level.footprints.some(q=>q.length>4000))return level;
  const {abs,min,max,hypot}=Math;
  const px=(q:Point)=>({x:q.x*width/100,y:q.y*height/100});
  for(const car of level.liftCars){
    if(car.length!==4)continue;
    const [a,b,,d]=car.map(px);
    const dx=(b.x-a.x)/44.2,dy=(b.y-a.y)/44.2,k=dx*dx+dy*dy;
    if(!(k>.4&&k<6)||hypot(d.x-a.x+dy*44.2,d.y-a.y-dx*44.2)>1.4)continue;
    const p=(x:number,y:number)=>({x:(a.x+x*dx-y*dy)*100/width,y:(a.y+x*dy+y*dx)*100/height});
    const rel=(q:Point)=>{
      const r=px(q),x=r.x-a.x,y=r.y-a.y;
      return {x:(x*dx+y*dy)/k,y:(y*dx-x*dy)/k};
    };
    const close=(x:number,y:number,u:number,v:number,tol=1.6)=>(w:{a:Point;b:Point})=>{
      const l=rel(w.a),r=rel(w.b);
      return max(abs(min(l.x,r.x)-x),abs(min(l.y,r.y)-y),abs(max(l.x,r.x)-u),abs(max(l.y,r.y)-v))<tol;
    };
    const match=(kind:string,x:number,y:number)=>level.fittings!.findIndex(t=>{
      if(t.kind!==kind||t.ring.length!==4)return false;
      const [a,,c]=t.ring.map(rel);
      return hypot((a.x+c.x)/2-x,(a.y+c.y)/2-y)<2;
    });
    const toilet=match('wcBowl',-20,43),washer=match('washer',-34,147);
    const wc=level.doors.findIndex(close(-40,73,-24,73)),laundry=level.doors.findIndex(close(-44,113,-24,113));
    if(min(toilet,washer,wc,laundry)<0||match('vanitySingle',-27,30)>=0)continue;
    const inside=(t:Point)=>{const q=rel(t);return q.x> -65&&q.x<53&&q.y> -10&&q.y<156;};
    if([level.sliders,level.passages,level.slidingAccess,level.openings,level.halls,level.sideAccess,
        level.doors.filter((_,i)=>i!==wc&&i!==laundry)].some(g=>g?.some(w=>inside(w.a)||inside(w.b)))||
       [level.wardrobes,level.beds,level.stairs,level.consoles].some(g=>g?.some(q=>q.some(inside))))continue;
    const src=level.structuralWalls;
    const traces=[[-63,-4,-6,-4],[44,50,44,70],[-62,73,-40,73],[-24,73,2,73],
      [-62,113,-44,113],[-24,113,2,113],[-43,9,-43,73],[-4,-10,-4,-6],
      [-21,113,-21,159],[-47,23,-6,23],[2,73,2,113],[-59,-10,-59,20],[-58,93,-58,119],
      [-58,142,-58,166],[-47,113,-47,159],[47,153,47,157]];
    const remove=traces.map(([x,y,u,v])=>src.findIndex(close(x,y,u,v)));
    if(remove.includes(-1))continue;
    const ink=(x:number,y:number)=>{
      const q=px(p(x,y)),i=Math.floor(q.x),j=Math.floor(q.y);
      if(i<0||j<0||i>=width||j>=height)return 255;
      const c=pixels[j*width+i];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    };
    const score=(fn:(i:number)=>boolean)=>{
      let n=0;for(let i=0;i<24;i++)if(fn(i))n++;return n/24;
    };
    const peak=(f:(t:number)=>number)=>max(...[-1,-.5,0,.5,1].map(f));
    const across=(x:number,u:number,y:number,c=178)=>peak(t=>score(i=>ink(x+(u-x)*i/23,y+t)<c));
    const along=(x:number,y:number,v:number,c=178)=>peak(t=>score(i=>ink(x+t,y+(v-y)*i/23)<c));
    const solid=(x:number,y:number)=>score(i=>ink(x+i%6,y+Math.floor(i/6))<167)>.85;
    // Swing leaves on three different sides. Confirm the arc away
    // from each leaf, the intervening wall ends and the hatch outline.
    const arc=(x:number,y:number,r:number,s:number,t:number)=>score(i=>{
      const rad=s+(t-s)*i/23;
      return [-1,0,1].some(off=>ink(x+(r+off)*Math.cos(rad),y+(r+off)*Math.sin(rad))<231);
    });
    if(along(-7,-27,-10,214)<.7||across(52,71,153,215)<.74||across(-22,1,81,215)<.72||
       arc(-7,-7,21.5,3.2,4.6)<.2||arc(50.5,153,21.3,-1.49,-.1)<.18||arc(1.6,81.3,24,1.66,3)<.6||
       across(-56,-46,8)<.75||along(-46,12,65)<.78||across(-43,-7,22)<.82||
       along(-12,26,54)<.8||across(-22,-12,54)<.8||along(-22,54,70)<.82||
       across(-40,-14,35,227)<.67||across(-33,-21,33.5,227)<.62||
       along(-47,118,156)<.8||along(-22,119,155)<.8||across(-20,48,115)<.85||
       !solid(-19,119)||!solid(33,118)||along(43,51,70)<.77||across(42,51,71)<.74||
       along(-62,18,67,223)<.5||along(-63,118,156,224)<.5)continue;
    // Discard the two negative rings following the vanity and offset
    // return. Lock the outside at the corridor edge through both jambs.
    const hole=(q:Point[],x:number,y:number,r:number,b:number)=>{
      const pts=q.map(rel),xs=pts.map(t=>t.x),ys=pts.map(t=>t.y);
      return q.length>=6&&q.length<=16&&max(abs(min(...xs)-x),abs(max(...xs)-r),abs(min(...ys)-y),abs(max(...ys)-b))<2;
    };
    let sealed=false;
    const footprints=level.footprints.filter(q=>!hole(q,-41,24,-14,35)&&!hole(q,-15,48,2,70)).map(q=>{
      const pts=q.map(rel),i=pts.findIndex(t=>t.x>50&&t.x<54&&t.y>30&&t.y<36);
      const j=pts.findIndex((t,k)=>k>i&&t.x>50&&t.x<54&&t.y>157&&t.y<160);
      if(i<0||j<i+9||!pts.slice(i,j).every(t=>t.y>=30&&t.y<160&&t.x>=-22&&t.x<54)||
         !pts.slice(i,j).some(t=>t.y>152&&t.x< -16))return q;
      sealed=true;
      return [...q.slice(0,i),p(52.1,pts[i].y),p(52.1,pts[j].y),...q.slice(j+1)];
    });
    if(!sealed||level.footprints.length-footprints.length!==2)continue;
    const line=(x:number,y:number,u:number,v:number,g:number)=>({a:p(x,y),b:p(u,v),widthPct:g*Math.sqrt(k)*100/width});
    const box=(x:number,y:number,r:number,b:number)=>[p(x,y),p(x,b),p(r,b),p(r,y)];
    const walls=src.filter((w,i)=>!remove.includes(i)&&!close(-61,164,-61,165,.85)(w));
    const h=(l:number,r:number,t:number,b:number)=>walls.push(line(l,(t+b)/2,r,(t+b)/2,b-t));
    const v=(l:number,r:number,t:number,b:number)=>walls.push(line((l+r)/2,t,(l+r)/2,b,r-l));
    const doors=level.doors.slice(),fittings=level.fittings.slice();
    doors[wc]=line(-40.2,72.4,-23.1,72.4,1.6);
    doors[laundry]=line(-43.3,114.6,-22.7,114.6,2.8);
    doors.push(line(-28.7,-7.2,-7,-7.2,4.6),line(1.35,81.3,1.35,105.3,3.1),line(50.6,131.8,50.6,152.9,3));
    // Keep the lift walls and threshold intact. The stippled landing
    // continues past the short side enclosure without a transverse wall.
    h(-62,-28.7,-9.8,-4.6);h(-7,52.1,-9.8,-5.56);v(49.74,52.1,-5.57,71.9);
    v(-62,-57.3,-4.6,10.8);h(-57.3,-43.1,7.6,10.8);v(-47,-43.1,10.8,23.5);
    h(-43.1,-5.56,21,23.5);h(-43.1,-10.6,23.5,25.6);
    v(-47,-40.9,23.5,69.1);v(-13.4,-10.6,25.6,53.3);
    h(-23.1,-10.6,53.3,56.1);v(-23.1,-20.3,56.1,69.2);
    h(-23.1,2.9,69.2,73.2);h(-61.8,-40.2,69.1,73.2);
    v(-.7,2.9,49.76,69.2);v(41.1,43.6,49.76,69.6);h(41.1,49.76,69.6,71.9);
    v(-.2,2.9,73.2,81.3);v(-.2,2.9,105.3,114.6);
    v(-61.8,-56.4,73.2,82.5);v(-61.8,-56.4,105.2,113.2);
    h(-61.8,-43.3,113.2,117.5);h(-22.7,-.2,113.2,116);h(-.2,52.1,114.6,118.2);
    v(-50.7,-44.9,117.5,157.8);v(-22.7,-19.7,116,157.8);
    h(-19.7,-10.3,116,129);h(30.9,41.3,118.2,127.4);
    h(41.3,49.1,125.4,127.4);v(49.1,52.1,118.2,131.8);v(49.1,52.1,152.9,157.3);
    h(47.2,49.1,127.4,131.8);h(47.2,49.1,152.9,157.3);
    h(-61.8,-50.7,157,160);h(-50.7,-1.86,156.9,157.96);
    v(-61.8,-57.8,159.9,164.95);
    const serviceVoids=[...level.serviceVoids??[],box(-10.6,23.5,-5.56,49.8),box(-10.6,49.8,-.7,56.1),
      box(-20.3,56.1,-.7,69.2),box(43.6,49.8,49.76,69.6),box(41.3,118.2,49.1,125.4)];
    const consoles=[...level.consoles??[],box(-47,17,-61.8,69.1),box(-50.7,117.5,-63.8,157)];
    const walkways=[...level.walkways??[],box(2.9,49.8,41.1,71.9),box(2.9,71.9,52.1,114.6)];
    const bathInsets=[...level.bathInsets??[],box(-41.1,25.4,-13.3,53.5),box(-41.1,53.3,-23,72.7)];
    const laundryInsets=[...level.laundryInsets??[],box(-45,114.6,-22.6,157.15)];
    // The recess behind the WC, the connecting hall and the room next
    // to the laundry share a neutral finish. Stop at the offset piers.
    const utilityInsets=[...level.utilityInsets??[],
      box(-57.5,-4.8,-5.56,7.8),box(-43.3,7.6,-5.56,21.2),box(-28.8,-9.8,-6.9,-4.6),
      box(-56.6,73,-.05,113.4),box(-63.8,82.4,-56.4,105.3),box(-.2,81.2,2.9,105.4),
      box(-10.5,118,30.9,129.2),box(30.9,127.4,47.3,129.2),
      box(-19.9,128.9,47.3,157.05),box(47.2,131.7,52.1,153),
      box(-57.9,159.7,-1.7,188.4),box(-62,164.9,-57.7,185.2),box(-39.6,188.1,-17.4,191.2),
      box(-64,10.6,-46.9,69.3),box(-64,117.4,-50.6,157.1)];
    const halls=[...level.halls??[],{a:p(-59.1,82.5),b:p(-59.1,105.2)}];
    fittings[washer]={...fittings[washer],ring:[p(-26.1,154.7),p(-41.1,154.7),p(-41.1,139.6),p(-26.1,139.6)]};
    fittings[toilet]={...fittings[toilet],ring:box(-13.23,39.2,-27.9,47.4)};
    fittings.push({kind:'vanitySingle',room:'',ring:[p(-40.9,25.6),p(-13.4,25.6),p(-13.4,35),p(-40.9,35)]});
    return {...level,structuralWalls:walls,footprints,walkways,doors,consoles,fittings,halls,bathInsets,laundryInsets,utilityInsets,serviceVoids};
  }
  return level;
}
