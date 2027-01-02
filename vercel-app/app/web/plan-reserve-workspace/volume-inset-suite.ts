import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { WallTrace } from './volume-walls';
import { insideRoom,type VolumeLevel } from './volume-geometry';

type Point=WallTrace['a'];
type Ink=(x:number,y:number)=>number;
const taps=Array.from({length:36},(_,i)=>(i+.5)/36);
const count=(f:(t:number)=>boolean)=>taps.filter(f).length;
const mid=(p:Point,q:Point)=>({x:(p.x+q.x)/2,y:(p.y+q.y)/2});

// Require two printed faces along the run, including the middle third.
// The frame is in drawing units, independent of the page rotation.
function pair(ink:Ink,x:number,start:number,end:number){
  let score=0,streak=0;
  for(const t of taps){
    const y=start+t*(end-start);
    const face=(s:number)=>Math.max(ink(x+s,y),ink(x+1.6*s,y),ink(x+2.2*s,y));
    const a=face(-1),b=face(1);
    if(Math.min(a,b)>100&&Math.max(a,b)>153){score++;streak=0;}
    else if(++streak>=4)return 0;
  }
  return score;
}

// A sill facing an enclosed entrance may be read as a solid wall.
// Require two equally spaced lines OUTSIDE the slab, both end caps,
// white channels, a thin sill and no continuation past the steps.
function landing(ink:Ink,start:number,end:number){
  for(let step=5;step<=8;step+=.5){
    const cap=(y:number)=>count(t=>Math.max(...[-.7,0,.7].map(d=>ink(-2*step*t,y+d)))>57)>=28;
    for(let lo=start+3;lo<start+13;lo++){
      if(!cap(lo))continue;
      for(let hi=end-2;hi>=end-10;hi--){
        if(hi-lo<24||hi-lo>46||!cap(hi))continue;
        const both=count(t=>{
          const y=lo+2+t*(hi-lo-4);
          return ink(-step,y)>90&&ink(-step*2,y)>42&&ink(-step/2,y)<65&&ink(-step*1.5,y)<65&&
            Math.max(ink(0,y),ink(.5,y))>145&&ink(2.5,y)<68;
        });
        if(both<27)continue;
        let through=0;
        for(const y of [lo-4,lo-7,hi+4,hi+7])for(const x of [-step,-step*2])if(ink(x,y)>55)through++;
        if(through<=2)return {lo,hi};
      }
    }
  }
}

// On a two-panel track a direction arrow occupies one half. Both
// flanks of its head must project beyond a narrow, isolated shaft.
function slide(ink:Ink,axis:number,lo:number,hi:number){
  if(hi-lo<32||hi-lo>58)return;
  const center=(hi+lo)/2;
  if(count(t=>[-1,1].every(s=>ink(axis+2*s,lo+2+t*(hi-lo-4))>147))<29)return;
  for(let offset=4;offset<=8;offset+=.5)for(let y=center-7;y<=center-3;y+=.5){
    const x=axis+offset;
    if(count(t=>ink(x,y-3-t*9)>95)<30||count(t=>ink(x+1.5,y-3-t*9)<75)<29)continue;
    if(![-1,1].every(s=>Math.max(ink(x+1.3*s,y-1),ink(x+1.3*s,y-1.6))>119&&
       ink(x+1.3*s,y+2)<75&&ink(x+1.3*s,y-4)<90))continue;
    if(ink(x,y)>120&&ink(x,y+3)<75)return {start:lo+2,end:center};
  }
}

// Keep the outer slab unchanged. An internal, offset bathroom line can
// be recovered only at an existing tub divider and confirmed double swing.
export function insetSuite(sheet:SheetPixels,level:VolumeLevel,gate:(l:WallTrace)=>boolean){
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],rings=level.footprints??[],doors=level.doors??[];
  if(!(scale>=.75&&scale<=1.2)||pixels.length!==w*h||!walls.length||walls.length>500||
     !doors.length||doors.length>64||!level.baths?.length||!level.basins?.length||rings.length>80)return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const blocks=[...doors,...level.slidingAccess??[],...level.suiteAccess??[],...level.passages??[],
    ...level.sliders??[],...level.openings??[],...level.thresholds??[],...level.sideAccess??[],...level.halls??[]];
  const sinks=level.basins.map(q=>mid(q[0],q[2])),baths=level.baths.map(q=>mid(q[0],q[2]));
  for(const ring of rings){
    if(ring.length!==4)continue;
    for(let i=0;i<4;i++)for(const side of [1,-1]){
      const a=px(ring[i]),b=px(ring[(i+side+4)%4]),c=px(ring[(i-side+4)%4]);
      const width=Math.hypot(b.x-a.x,b.y-a.y),depth=Math.hypot(c.x-a.x,c.y-a.y);
      if(width<110||width>250||depth<width*1.2)continue;
      const u=(b.x-a.x)/width,v=(b.y-a.y)/width;
      if(Math.abs((c.x-a.x)*u+(c.y-a.y)*v)>2)continue;
      const sign=Math.sign((c.y-a.y)*u-(c.x-a.x)*v);
      const x=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
      const y=(p:Point)=>sign*((px(p).y-a.y)*u-(px(p).x-a.x)*v);
      const point=(s:number,d:number)=>({x:(a.x+s*u-d*v*sign)*100*scale/w,y:(a.y+s*v+d*u*sign)*100*scale/h});
      const line=(s:number,d:number,z:number,k:number)=>({a:point(s,d),b:point(z,k)});
      const ink:Ink=(s,d)=>{
        const i=Math.floor((a.x+s*u-d*v*sign)*scale),j=Math.floor((a.y+s*v+d*u*sign)*scale);
        if(i<0||j<0||i>=w||j>=h)return 0;
        const z=pixels[j*w+i];
        return 255-((z&255)+(z>>>8&255)+(z>>>16&255))/3;
      };
      const tubs=baths.filter(p=>x(p)>50&&x(p)<width-30&&y(p)>15&&y(p)<40);
      if(tubs.length!==1)continue;
      const tub=tubs[0],near=sinks.filter(p=>x(p)>10&&x(p)<x(tub)-20&&Math.abs(y(p)-y(tub))<5);
      if(near.length!==2||Math.abs(x(near[0])-x(near[1]))<14)continue;
      const local=(l:WallTrace)=>({l,x:Math.min(x(l.a),x(l.b)),X:Math.max(x(l.a),x(l.b)),
        y:Math.min(y(l.a),y(l.b)),Y:Math.max(y(l.a),y(l.b))});
      const all=walls.map(local),fixed=blocks.map(local),entries=doors.map(local);
      const along=all.filter(l=>l.X-l.x<1.6),across=all.filter(l=>l.Y-l.y<1.6);
      const pivot=entries.find(l=>l.X-l.x<1&&l.x>Math.max(...near.map(x))&&l.x<x(tub)&&
        l.y>y(tub)+7&&l.y<y(tub)+26);
      const divider=along.find(l=>l.x>x(tub)+16&&l.x<width-20&&l.y>6&&l.y<y(tub)-6&&l.Y>y(tub)+24);
      if(!pivot||!divider)continue;
      const rear=divider.y;
      const split=along.find(l=>Math.abs(l.x-pivot.x)<1&&Math.abs(l.y)<1&&Math.abs(l.Y-pivot.y)<1);
      // Different rasterizers can stop the divider on either face of
      // the same stroke. Use the line crossing the pivot as the datum.
      const hosts=across.filter(l=>Math.abs(l.y-divider.Y)<2.6&&l.x<pivot.x&&Math.abs(l.X-divider.x)<1);
      if(!split||hosts.length!==1)continue;
      const host=hosts[0],front=host.y;
      if(front-pivot.Y<2||front-pivot.Y>11)continue;
      if(Math.abs(front-divider.Y)>=1&&count(t=>ink(divider.x,front+(divider.Y-front)*t)>112)<30)continue;
      const upright=(lo:number,hi:number)=>{
        let axis=0,best=27;
        for(let t=lo;t<=hi;t+=.5){
          const hits=pair(ink,t,rear+2,front-2);
          if(hits>best||(axis&&hits===best&&lo>width/2)){best=hits;axis=t;}
        }
        return axis;
      };
      const left=upright(7,Math.min(...near.map(x))-9),right=upright(divider.x+14,width-7);
      const horizontal:Ink=(s,d)=>ink(d,s);
      if(!left||!right||Math.max(pair(horizontal,rear,left,right),pair(horizontal,rear+1,left,right))<27||
        pair(horizontal,front,divider.x,right)<28)continue;
      const collides=(q:WallTrace,tolerance=1)=>{
        const p=local(q);
        return fixed.some(r=>r.X>p.x-tolerance&&r.x<p.X+tolerance&&r.Y>p.y-tolerance&&r.y<p.Y+tolerance);
      };
      // The clearance gate scales its corridor with a doorway's span.
      // Audit long walls in short, overlapping sections to check the full
      // footprint without treating an entire facade as one swinging leaf.
      const clear=(l:WallTrace)=>{
        const n=Math.ceil(Math.hypot(x(l.a)-x(l.b),y(l.a)-y(l.b))/8);
        const at=(t:number)=>({x:l.a.x+t*(l.b.x-l.a.x),y:l.a.y+t*(l.b.y-l.a.y)});
        for(let i=0;i<n;i++)if(!gate({a:at(Math.max(0,i-.2)/n),b:at(Math.min(n,i+1.2)/n)}))return false;
        return n>0;
      };
      const add=[line(left,rear,right,rear),line(left,rear,left,front),line(right,rear,right,front),
        line(divider.x,front,right,front)];
      const duplicate=along.some(l=>l.Y>rear+5&&l.y<front-5&&
        (Math.abs(l.x-left)<3||Math.abs(l.x-right)<3))||
        across.some(l=>Math.abs(l.y-rear)<3&&l.X>left+3&&l.x<right-3);
      if(duplicate||add.some(l=>!clear(l)||collides(l)))continue;
      const changes=new Map<WallTrace,WallTrace[]>();
      changes.set(split.l,[line(split.x,rear,split.x,split.Y)]);
      const arrow=slide(ink,divider.x,rear,front);
      let sliding:WallTrace|undefined,track:WallTrace|undefined;
      if(arrow){
        const gap=line(divider.x,arrow.start,divider.x,arrow.end);
        if(clear(gap)&&!collides(gap)&&!all.some(l=>l!==divider&&l.x<divider.x+1&&l.X>divider.x-1&&
          l.y<arrow.end-1&&l.Y>arrow.start+1)){
          sliding=gap;
          // The arrow describes the travel of one leaf, not an empty
          // cut in a masonry wall. Keep the passable half separate from
          // the full, closed track used by the viewer.
          track=line(divider.x,rear,divider.x,front);
          changes.set(divider.l,[]);
        }
      }
      // Remove only the overlapping fragment at the foot of the divider.
      for(const l of across)if(l!==host&&l.x>pivot.x&&l.x<divider.x&&l.X>divider.x&&l.X<right+1&&
        Math.abs(l.y-front)<3.5&&!collides(l.l))changes.set(l.l,[]);
      const edge=along.find(l=>Math.abs(l.x-width)<1&&l.y<1&&l.Y>front+width*.8&&l.Y<depth);
      if(edge&&pair(ink,right,front+2,edge.Y-22)>=29){
        for(let foot=edge.Y-10;foot>edge.Y-24;foot--){
          if(pair(horizontal,foot,right,width)<28)continue;
          const leg=line(right,front,right,foot),cap=line(right,foot,width,foot);
          const traces=along.filter(l=>Math.abs(l.x-right)<3&&l.Y>front&&l.y<foot);
          const trace=traces[0];
          // A trace extrapolated through a curtain or a slider must not
          // block the glazed facade. Require the printed turn, an ink
          // break beyond it and a slider crossing the projected end.
          const overrun=traces.length===1&&Math.abs(trace.x-right)<1.5&&Math.abs(trace.y-front)<2.6&&
            Math.abs(trace.Y-edge.Y)<2&&count(t=>ink(trace.x,foot+2+t*(trace.Y-foot-6))<164)>=25&&
            level.sliders?.map(local).some(l=>l.x<trace.x&&l.X>trace.x&&Math.abs(l.y-trace.Y)<2);
          if(clear(leg)&&!collides(leg)&&!collides(cap)&&(!traces.length||overrun)){
            if(overrun)changes.set(trace.l,[]);
            add.push(leg,cap);
          }
          break;
        }
      }
      // The end of the wardrobe must stop at the WC jamb. Never extend
      // the face beyond the door, even if a fine line continues inside.
      for(const d of entries){
        if(d.Y-d.y>1||d.x<8||d.X>pivot.x||d.y<front+35||d.y>front+75)continue;
        const end=along.find(l=>Math.abs(l.x-d.x)<1.5&&l.Y>d.y+2&&l.Y<d.y+6&&l.y>front&&l.y<front+16);
        if(end&&across.some(l=>Math.abs(l.X-d.x)<1&&Math.abs(l.y-d.y)<1)&&
          count(t=>ink(end.x,d.y+(end.Y-d.y)*t)>140)>=28&&
          count(t=>ink(end.x-1.6,end.Y+1.5+t*4)<75)>=30)
          changes.set(end.l,[line(end.x,end.y,d.x,d.y)]);
        // A thick partition may have been traced on its centreline at
        // the sliding track and on one face at the WC. Straighten the
        // junction only when BOTH ink faces continue beyond the door.
        const jamb=across.find(l=>Math.abs(l.x-d.X)<1&&Math.abs(l.y-d.y)<1);
        if(!jamb)continue;
        const track=(level.slidingAccess??[]).map(local).find(l=>l.X-l.x<1&&l.y>front&&l.Y<d.y&&
          l.x-jamb.X>1&&l.x-jamb.X<3);
        if(!track)continue;
        const upper=all.find(l=>Math.abs(l.X-track.x)<.5&&Math.abs(l.x-jamb.X)<.5&&
          Math.abs(l.y-track.Y)<.5&&Math.abs(l.Y-d.y)<.5);
        const lower=along.find(l=>Math.abs(l.x-jamb.X)<.5&&Math.abs(l.y-d.y)<.5&&l.Y-d.y>14);
        if(!upper||!lower||!across.some(l=>Math.abs(l.y-lower.Y)<1&&l.x<d.x&&l.X>track.x)||
          pair(ink,track.x,track.Y,d.y)<33||pair(ink,track.x,d.y,lower.Y)<33)continue;
        const straight=line(track.x,track.Y,track.x,lower.Y);
        if(!clear(straight)||fixed.some(l=>l.l!==track.l&&l.x<track.x+1&&l.X>track.x-1&&
          l.y<lower.Y&&l.Y>track.Y))continue;
        changes.set(upper.l,[straight]);changes.set(lower.l,[]);
        changes.set(jamb.l,[line(jamb.x,d.y,track.x,d.y)]);
      }
      let access:WallTrace|undefined;
      const face=along.find(l=>Math.abs(l.x)<1&&l.y<1&&l.Y>front+width*.8);
      // Join transverse strokes ending at the inner face of a thick
      // outside wall to its centreline, never across a clear opening.
      if(face)for(const l of across){
        if(l.x<2||l.x>7||l.X<left||l.y<front-1||l.y>front+width*.6||changes.has(l.l))continue;
        if(count(t=>Math.max(...[-1,0,1].map(d=>ink(t*l.x,l.y+d)))>120)>=29&&
          !collides(line(0,l.y,l.x,l.y)))changes.set(l.l,[line(0,l.y,l.X,l.y)]);
      }
      if(face)for(const d of entries){
        if(d.Y-d.y>1||d.x<10||d.X>width*.45||d.y<front+70||d.y>face.Y-14)continue;
        const back=across.find(l=>l.x<8&&l.x>=-1&&l.X>d.X&&l.X<width*.55&&d.y-l.y>36&&d.y-l.y<66);
        if(!back||!along.some(l=>l.x>d.X&&l.x<d.X+8&&l.y<=back.y+1&&l.Y>=d.y))continue;
        const step=landing(ink,back.y,d.y);
        if(!step)continue;
        const gap=line(0,step.lo,0,step.hi);
        if(collides(gap,3)||![.12,.5,.88].every(t=>{
          const y=step.lo+t*(step.hi-step.lo);
          return insideRoom(point(4,y),ring)&&!rings.some(r=>insideRoom(point(-4,y),r));
        }))continue;
        access=gap;
        changes.set(face.l,[line(0,face.y,0,step.lo),line(0,step.hi,0,face.Y)]);
        break;
      }
      // A single, double-acting door requires a closed leaf plus two
      // independent quarter arcs centred at the very same hinge.
      const radius=pivot.Y-pivot.y;
      const sweep=(z:number,direction:number)=>[-1,1].every(s=>count(t=>{
        const angle=.19+1.18*t;
        return [-.55,0,.55].some(d=>ink(pivot.x+s*(radius+d)*Math.sin(angle),
          z+direction*(radius+d)*Math.cos(angle))>85);
      })>=28);
      const hinge=radius>=11&&radius<=27&&count(t=>ink(pivot.x,pivot.y+radius*t)>115)>28&&
        sweep(pivot.Y,-1)&&!sweep(pivot.y,1)?line(pivot.x,pivot.Y,pivot.x,pivot.y):undefined;
      // A vector skin near an oval can pull its short axis off the
      // measured track. Align only an almost parallel, inset tub that
      // remains wholly between the two jambs. Keep its centre and span.
      const fitted=track?level.baths.map(q=>{
        const center=mid(q[0],q[2]);
        if(Math.hypot(x(center)-x(tub),y(center)-y(tub))>1)return q;
        const [p,r,,s]=q;
        const dx=x(s)-x(p),dy=y(r)-y(p);
        if(Math.abs(dx)<20||Math.abs(dy)<8||Math.abs(y(s)-y(p))<.1||Math.abs(y(s)-y(p))>.06*Math.abs(dx)||
            Math.abs(x(r)-x(p))>.06*Math.abs(dy))return q;
        const half=Math.sign(dx)*Math.hypot(dx,y(s)-y(p))/2;
        const rise=Math.sign(dy)*Math.hypot(dy,x(r)-x(p))/2;
        if(x(center)-Math.abs(half)<pivot.x+2||x(center)+Math.abs(half)>divider.x-2||
           y(center)-Math.abs(rise)<rear+1||y(center)+Math.abs(rise)>pivot.y-1)return q;
        const corner=(u:number,v:number)=>point(x(center)+u*half,y(center)+v*rise);
        return [corner(-1,-1),corner(-1,1),corner(1,1),corner(1,-1)];
      }):level.baths;
      // A section marker crossing the backing can produce two sheet-
      // horizontal fragments and one oblique stroke. Reject only the
      // complete cluster over a verified inset, never a joined return.
      if(track&&hinge&&access&&sliding){
        const marks=all.filter(t=>!changes.has(t.l)&&!('widthPct' in t.l)&&
          t.x>left+8&&t.X<divider.x-6&&t.y> -3&&t.y<rear-4&&t.Y>rear&&t.Y<rear+10&&
          t.X-t.x>7&&t.X-t.x<42&&t.Y-t.y>7);
        const flat=marks.filter(t=>Math.abs(t.l.a.y-t.l.b.y)<.01);
        const stem=marks.find(t=>t.Y-t.y>1.5*(t.X-t.x)&&t.y<2&&t.Y>rear+4);
        if(marks.length===3&&flat.length===2&&stem&&flat.every(t=>t.x<stem.X&&t.X>stem.x)&&
          marks.every(t=>!collides(t.l)&&!all.some(k=>!marks.includes(k)&&[k.l.a,k.l.b].some(p=>
            [t.l.a,t.l.b].some(q=>Math.hypot(x(p)-x(q),y(p)-y(q))<1.5)))))
          for(const t of marks)changes.set(t.l,[]);
      }
      const structuralWalls=[...walls.flatMap(l=>changes.get(l)??[l]),...add];
      return {updated:{...level,structuralWalls,
        ...(track?{panelTracks:[...level.panelTracks??[],track],
          ...(fitted.some((q,i)=>q!==level.baths![i])?{baths:fitted}:{})}:{}),
        ...(hinge?{swingPairs:[...level.swingPairs??[],hinge]}:{}),
        ...(access?{suiteAccess:[...level.suiteAccess??[],access]}:{}),
        ...(sliding?{slidingAccess:[...level.slidingAccess??[],sliding]}:{})},add,access,sliding};
    }
  }
}
