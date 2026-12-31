import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { wallGauge } from './volume-jamb-ends';
import { deskCut } from './volume-desk-returns';
import { insideRoom, type VolumeLevel } from './volume-geometry';
import { defaultCeiling, metersAtScale } from './volume-heights';
import type { WallTrace } from './volume-walls';

const kinds=['wardrobes','consoles','bayCabinets'] as const;
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

// A thick printed partition may be represented by a thinner extrusion.
// Fit only the rear of a measured built-in to the rendered wall face.
// Its aisle edge, the cabinet ends and the underlying plan stay fixed.
export function caseworkContact(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],rings=level.footprints??[];
  const fixed=[level.sliders,level.doors,level.passages,level.halls,level.slidingAccess,level.suiteAccess,
    level.sideAccess,level.rails,level.openings,level.thresholds,level.jambs,level.posts,level.panelTracks,
    level.swingPairs].flatMap(a=>a??[]);
  const occupied=[level.wardrobes,level.consoles,level.bayCabinets,level.nightstands,level.benches,
    level.beds,level.stairs,level.toilets,level.bidets,level.basins,level.baths,level.sofas,level.tables,
    level.sideTables,level.lowTables,level.coffeeTables,level.chairs,level.armchairs,level.loungers,
    level.serviceCounters,level.serviceCabinets,level.serviceSinks,level.insetCounters].flatMap(a=>a??[]);
  const breadth=level.metersPerWidth??metersAtScale(level.width,level.printScale);
  if(!breadth||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||
     scale<.75||scale>1.2||w*h!==pixels.length||w*h>4e6||!walls.length||walls.length>512||
     !rings.length||rings.length>128||rings.reduce((n,r)=>n+r.length,0)>4096||
     rings.some(q=>q.length<3||!q.every(valid))||fixed.length>768||occupied.length>768||
     occupied.some(q=>q.length!==4||!q.every(valid))||[...walls,...fixed].some(l=>!valid(l.a)||!valid(l.b))||
     kinds.some(k=>(level[k]?.length??0)>100))return level;
  // Same width-to-height ratio as wallGauge, in unprojected sheet units.
  const half=wallGauge(defaultCeiling*w/(scale*breadth),0)*.5;
  if(!(half>.5&&half<5))return level;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const tables=(level.tables??[]).map(q=>q.map(px));
  const result={...level};
  const linings:Point[][]=[];
  const replacements=new Map<WallTrace,WallTrace[]>();
  let changed=false;
  for(const kind of kinds){
    const group=level[kind];
    if(!group?.length)continue;
    const updated=group.map(q=>{
      // Wardrobe detections store the front first. Fitted desks and
      // bay cases use the opposite order, as in the mesh renderer.
      const [i,j,k,l]=kind==='wardrobes'?[3,2,1,0]:[0,1,2,3];
      const a=px(q[i]),b=px(q[j]);
      const run=Math.hypot(b.x-a.x,b.y-a.y);
      if(run<18||run>175)return q;
      const u=(b.x-a.x)/run,v=(b.y-a.y)/run;
      const X=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
      const normal=(p:Point)=>(px(p).y-a.y)*u-(px(p).x-a.x)*v;
      const sign=-Math.sign(normal(q[l])),Y=(p:Point)=>normal(p)*sign,depth=-Y(q[l]);
      if(depth<6||depth>21||Math.abs(depth+Y(q[k]))>2||Math.abs(X(q[l]))>1||Math.abs(X(q[k])-run)>1)return q;
      const support=walls.filter(w=>{
        const s=X(w.a),t=X(w.b);
        return Math.min(s,t)<1&&Math.max(s,t)>run-1&&Math.abs(Y(w.a)-Y(w.b))<.035*Math.abs(s-t)&&
          Math.min(Y(w.a),Y(w.b))<11&&Math.max(Y(w.a),Y(w.b))>-.5;
      });
      const at=(x:number,y:number)=>({x:(a.x+x*u-y*v*sign)*100*scale/w,y:(a.y+x*v+y*u*sign)*100*scale/h});
      const tone=(x:number,y:number)=>{
        const col=Math.floor((a.x+x*u-y*v*sign)*scale),row=Math.floor((a.y+x*v+y*u*sign)*scale);
        if(col<0||col>=w||row<0||row>=h)return 255;
        const c=pixels[row*w+col];
        return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      // A stepped partition cannot be followed by moving a whole desk.
      // Keep the aisle and add just the measured lining behind it. Work
      // along the back of the unit, independent of the drawing rotation.
      if(!support.length&&!level.caseworkLinings?.length&&kind!=='bayCabinets'){
        const segments=walls.flatMap(line=>{
          const [p,r]=X(line.a)<X(line.b)?[line.a,line.b]:[line.b,line.a];
          const s=X(p),t=X(r),slope=(Y(r)-Y(p))/(t-s);
          if(t-s<12||Math.abs(slope)>.06||t<-.9||s>run+.9)return [];
          const y=(x:number)=>Y(p)+(x-s)*slope;
          return [{line,s,t,y,offset:y((Math.max(0,s)+Math.min(run,t))*.5)}];
        });
        const near=segments.filter(l=>l.offset>.6&&l.offset<=10.5).sort((a,b)=>a.s-b.s);
        const outer=segments.filter(l=>l.s<1&&l.t>run-1&&l.offset>11&&l.offset<16);
        const bands:{left:number;right:number;back:(x:number)=>number}[]=[];
        if(near.length>=2&&near.length<=4&&near[0].s<1&&near[near.length-1].t>run-1){
          let left=0;
          for(const [n,l] of near.entries()){
            const next=near[n+1],join=next?next.s-l.t:0;
            if(join>3.1||join< -6)return q;
            const right=next?(next.s+l.t)*.5:run;
            if(right-left<10||Math.min(l.y(left),l.y(right))<.5||
               Math.max(l.y(left),l.y(right))>Math.min(depth*.8,10.5))return q;
            bands.push({left,right,back:l.y});
            left=right;
          }
          if(!near.some(l=>l.offset>half+.4))return q;
        }else if(near.length===1&&outer.length===1&&near[0].offset<half+1&&
                 (near[0].s<1||near[0].t>run-1)){
          // Inner leaf interrupted at a built-in. Keep the cavity between
          // this leaf and the remote exterior wall completely empty.
          const xs=Array.from({length:48},(_,i)=>(i+.5)*run/48);
          const edge=(x:number,y:number)=>[-.5,0,.5].some(d=>tone(x,y+d)<160);
          if(xs.filter(x=>edge(x,outer[0].y(x))).length<38)return q;
          let limit=0;
          for(let d=3;d<=7;d+=.5)if(xs.filter(x=>edge(x,d)).length>=43)limit=d;
          if(!limit)return q;
          bands.push({left:0,right:run,back:()=>limit});
        }else return q;
        const axis=Array.from({length:Math.ceil(run)},(_,i)=>(i+.5)*run/Math.ceil(run));
        let misses=0,streak=0,texture=0,light=0,thick=0;
        for(const x of axis){
          const hues=[0,.5,1,1.5,2,2.5,3].map(d=>tone(x,d));
          if(hues.some((h,i)=>h<170&&hues[i+2]<170))thick++;
          if(Math.min(...hues)>=156){
            misses++;
            if(++streak>=4)return q;
          }else streak=0;
          for(const d of [.3,.5,.7]){
            if(tone(x,-depth*d)<168)texture++;
            if(tone(x,-depth*d)>190)light++;
          }
        }
        if(thick<axis.length*.5||misses>axis.length*.09||texture<axis.length*.2||light<axis.length*.64)return q;
        // A short inner trace can steal the back of a long console.
        // Follow the measured end boards only if BOTH connect to the
        // remote partition and the channel between them is clear.
        if(kind==='consoles'&&near.length===1&&outer.length===1&&bands.length===1&&
           depth>=6&&depth<10&&run>=45&&run<=155&&near[0].t-near[0].s<run*.8&&
           !replacements.has(near[0].line)&&walls.length+2*replacements.size<=510){
          const remote=outer[0],inner=near[0];
          const limit=bands[0].back(0);
          const cut=(points:Point[])=>deskCut([...points].reverse().map(px),tables,1);
          const room=(ps:Point[])=>ps.some(p=>X(p)>-half)&&ps.some(p=>X(p)<run+half)&&
            ps.some(p=>Y(p)>-.05)&&ps.some(p=>Y(p)<remote.y(X(p))-.1);
          const clear=limit>=half+1&&limit<half+3.5&&remote.s<0&&remote.t>run&&
            inner.s>=-3&&inner.t<=run+3&&!cut(q)&&!fixed.some(l=>room([l.a,l.b]))&&
            !occupied.some(r=>r!==q&&room(r))&&!rings.some(r=>r.some((p,n)=>room([p,r[(n+1)%r.length]])))&&
            !walls.some(l=>l!==inner.line&&l!==remote.line&&room([l.a,l.b]));
          if(clear){
            const cap=(x:number,dir:number)=>{
              for(let d=-.25;d<=2.5;d+=.25){
                const edge=x+d*dir;
                let dark=0;
                for(let n=0;n<16;n++){
                  const y=limit+(remote.y(edge)-limit-1)*(n+.5)/16;
                  if(tone(edge,y)<110)dark++;
                }
                if(dark>=14)return true;
              }
              return false;
            };
            const onSlab=(p:Point)=>valid(p)&&rings.reduce((hit,r)=>hit!==insideRoom(p,r),false);
            const next=[at(0,limit-half),at(run,limit-half),q[2],q[3]];
            const left=at(0,limit),right=at(run,limit);
            const start=at(0,remote.y(0)),end=at(run,remote.y(run));
            if(cap(0,-1)&&cap(run,1)&&[...next,start,end,left,right].every(onSlab)&&
               axis.filter(x=>tone(x,(limit+remote.y(x))*.5)>185).length>=run*.65&&
               axis.filter(x=>Math.min(tone(x,limit-half),tone(x,limit-half+.5))<165).length>=run*.78){
              replacements.set(inner.line,[{a:start,b:left},{a:left,b:right},{a:right,b:end}]);
              occupied.push(next);
              return next;
            }
          }
        }
        const pieces:Point[][]=[];
        for(const {left,right,back} of bands){
          const overlaps=(ps:Point[],margin=.05,inset=0)=>ps.some(p=>X(p)>left+margin)&&ps.some(p=>X(p)<right-margin)&&
            ps.some(p=>Y(p)>-.05)&&ps.some(p=>Y(p)<back(X(p))+.05-inset);
          if(fixed.some(l=>overlaps([l.a,l.b]))||occupied.some(r=>r!==q&&overlaps(r,.05,.06))||
             walls.some(l=>!near.some(w=>w.line===l)&&overlaps([l.a,l.b],.8,half))||
             rings.some(r=>r.some((p,i)=>overlaps([p,r[(i+1)%r.length]]))))return q;
          const part=[at(left,0),at(right,0),at(right,back(right)),at(left,back(left))];
          if(!part.every(p=>valid(p)&&rings.reduce((hit,r)=>hit!==insideRoom(p,r),false)))return q;
          pieces.push(part);
        }
        if(linings.length+pieces.length<=100){linings.push(...pieces);occupied.push(...pieces);}
        return q;
      }
      if(support.length!==1)return q;
      const wall=support[0],slope=(Y(wall.b)-Y(wall.a))/(X(wall.b)-X(wall.a));
      const distance=(x:number)=>Y(wall.a)+slope*(x-X(wall.a));
      const gap=(x:number)=>distance(x)-half*Math.hypot(1,slope);
      const lo=Math.min(gap(0),gap(run)),hi=Math.max(gap(0),gap(run));
      if(lo<-.25||hi<.3||hi>Math.min(7.5,depth*.75)||hi-lo>2)return q;
      // Test the whole contact strip. A second wall, a crossing opening,
      // an adjoining fixture or a hole in the slab vetoes the adjustment.
      const overlaps=(points:Point[])=>points.some(p=>X(p)>.05)&&points.some(p=>X(p)<run-.05)&&
        points.some(p=>Y(p)>-.05)&&points.some(p=>Y(p)<gap(X(p))+.05);
      const crosses=(w:WallTrace)=>w!==wall&&overlaps([w.a,w.b]);
      // A perpendicular end panel can occupy the last fraction of a
      // pixel of the cabinet. Openings never receive this tolerance.
      const blocks=(w:WallTrace)=>crosses(w)&&Math.max(X(w.a),X(w.b))>.75&&Math.min(X(w.a),X(w.b))<run-.75;
      if(walls.some(blocks)||fixed.some(crosses)||occupied.some(r=>r!==q&&overlaps(r))||
         rings.some(r=>r.some((p,n)=>overlaps([p,r[(n+1)%r.length]]))))return q;
      const onSlab=(p:Point)=>valid(p)&&rings.reduce((inside,r)=>inside!==insideRoom(p,r),false);
      const next=[...q];
      next[i]=at(0,Math.max(0,gap(0)));
      next[j]=at(run,Math.max(0,gap(run)));
      if(!next.every(onSlab))return q;
      // Require continuous printed backing across the cabinet, with
      // no white channel separating it from the structural trace.
      let solid=0,paper=0,hatch=0;
      for(let n=0;n<40;n++){
        const x=run*(n+.5)/40;
        for(const y of [.35,.55,.75]){
          if(tone(x,-depth*y)>190)paper++;
          if(tone(x,-depth*y)<155)hatch++;
        }
        let ink=0;
        for(let m=0;m<=12;m++)if(tone(x,distance(x)*m/12)<180)ink++;
        if(ink>=10&&Math.min(tone(x,0),tone(x,.5),tone(x,1))<145)solid++;
      }
      if(paper<25)return q;
      if(solid<36){
        // A hollow partition has two distinct printed faces. Require
        // hatching right up to a continuous inner face plus a parallel
        // second face. Never bridge two separate furniture outlines.
        if(hatch<20)return q;
        const axis=Array.from({length:40},(_,n)=>run*(n+.5)/40);
        const stroke=(y:number)=>axis.filter(x=>tone(x,y)<170).length>=36;
        let face=-1;
        for(let y=0;y<=3;y+=.25)if(stroke(y)){face=y;break;}
        if(face<0||face>distance(run/2)-1)return q;
        // A single thin outline beside a separate parallel stroke
        // does not establish a shared face.
        if(axis.filter(x=>tone(x,face-1)<170||tone(x,face+1)<170).length<30)return q;
        if(face>1&&axis.filter(x=>tone(x,face-1.5)<170).length<7)return q;
        let second=false;
        for(let y=Math.max(face+1.5,distance(run/2)-1);y<=distance(run/2)+2;y+=.25)if(stroke(y))second=true;
        if(!second)return q;
      }
      if(kind==='consoles'){
        const cut=(points:Point[])=>deskCut([...points].reverse().map(px),tables,1);
        if(!!cut(q)!==!!cut(next))return q;
      }
      occupied.push(next);
      return next;
    });
    if(updated.some((q,i)=>q!==group[i])){result[kind]=updated;changed=true;}
  }
  if(replacements.size)result.structuralWalls=walls.flatMap(l=>replacements.get(l)??[l]);
  if(linings.length)return {...result,caseworkLinings:linings};
  return changed?result:level;
}
