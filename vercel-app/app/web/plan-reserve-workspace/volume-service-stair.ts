import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const samples=Array.from({length:20},(_,i)=>(i+.5)/20);
const count=(f:(t:number)=>boolean)=>samples.filter(f).length;

// Work in the axes of a numbered flight. The two existing doors and their
// common return locate the adjoining service space, never a room label.
// The service face is independently measured from the ink in that space.
export function serviceStair(sheet:SheetPixels,level:VolumeLevel,gate:(gap:WallTrace)=>boolean){
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],doors=level.doors??[],stairs=level.stairs??[];
  if(!(scale>=.75&&scale<=1.2&&w>0&&h>0&&pixels.length===w*h)||
     doors.length<2||doors.length>64||stairs.length>32||walls.length>508||
     level.serviceSinks?.length||level.serviceCounters?.length||level.serviceCabinets?.length)return;
  const fixed=[doors,level.passages,level.halls,level.slidingAccess,level.sideAccess,level.suiteAccess,
    level.jambs,level.rails,level.posts,level.sliders,level.thresholds,level.openings].flatMap(a=>a??[]);
  if(fixed.length>512)return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  for(const [index,poly] of stairs.entries()){
    const run=level.stairRuns?.[index];
    if(poly.length!==4||!run?.ascent||run.arrival||run.steps<12||run.steps>32)continue;
    for(const mirror of [false,true]){
      const start=run.ascent===1?(mirror?2:3):(mirror?1:0);
      const a=px(poly[start]),b=px(poly[start^1]),d=px(poly[3-start]);
      const width=Math.hypot(b.x-a.x,b.y-a.y),span=Math.hypot(d.x-a.x,d.y-a.y);
      if(width<20||width>52||span/run.steps<4||span/run.steps>10)continue;
      const u=(b.x-a.x)/width,v=(b.y-a.y)/width,m=(d.x-a.x)/span,n=(d.y-a.y)/span;
      if(Math.abs(u*m+v*n)>.01)continue;
      const along=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
      const down=(p:Point)=>(px(p).x-a.x)*m+(px(p).y-a.y)*n;
      const box=(line:WallTrace,x=along,y=down)=>({line,x:Math.min(x(line.a),x(line.b)),X:Math.max(x(line.a),x(line.b)),
        y:Math.min(y(line.a),y(line.b)),Y:Math.max(y(line.a),y(line.b))});
      const nearby=doors.map(l=>box(l)).filter(g=>g.x> -18&&g.X< -4&&g.X-g.x<1&&g.Y-g.y>=15&&g.Y-g.y<=30);
      const landing=nearby.filter(g=>g.y>4&&g.Y<span*.5),room=nearby.filter(g=>g.y> -span&&g.Y< -24);
      if(landing.length!==1||room.length!==1||Math.abs(landing[0].x-room[0].x)>1)continue;
      const left=room[0].x,lines=walls.map(l=>box(l));
      const side=lines.filter(l=>Math.abs(l.x-left)<1&&l.X-l.x<1);
      if(!side.some(l=>Math.abs(l.y-room[0].Y)<1&&Math.abs(l.Y-landing[0].y)<1))continue;
      const heads=side.filter(l=>Math.abs(l.Y-room[0].y)<1&&l.y<room[0].y-24);
      if(heads.length!==1)continue;
      const top=heads[0].y;
      const spines=lines.filter(l=>l.x>width+3&&l.X<width+14&&l.X-l.x<.6&&
        Math.abs(l.y-top)<1&&l.Y> -26&&l.Y< -7);
      if(spines.length!==1)continue;
      const spine=spines[0],right=spine.x,base=spine.Y-top;
      // Local x runs from the shaft towards the doors. Local y runs
      // from the end wall towards the stair. Both are in tracing pixels.
      const x=(p:Point)=>right-along(p),y=(p:Point)=>down(p)-top;
      const point=(s:number,t:number)=>({x:(a.x+u*(right-s)+m*(top+t))*scale*100/w,
        y:(a.y+v*(right-s)+n*(top+t))*scale*100/h});
      const line=(s:number,t:number,S:number,T:number)=>({a:point(s,t),b:point(S,T)});
      const quad=(s:number,t:number,S:number,T:number)=>[point(s,T),point(s,t),point(S,t),point(S,T)];
      const dark=(s:number,t:number,limit=150)=>{
        const p=point(s,t),i=Math.floor(p.x*w/100),j=Math.floor(p.y*h/100);
        if(i<0||i>=w||j<0||j>=h)return false;
        const c=pixels[j*w+i];
        return (c&255)+(c>>>8&255)+(c>>>16&255)<3*limit;
      };
      const local=walls.map(l=>box(l,x,y)),horizontal=local.filter(l=>l.Y-l.y<.5);
      const roof=horizontal.filter(l=>Math.abs(l.y)<1&&l.x<=0&&l.X>=right-left-1);
      const lip=horizontal.filter(l=>Math.abs(l.x)<1&&l.X>=18&&l.X<=30&&l.y>16&&l.y<32);
      if(roof.length!==1||lip.length!==1)continue;
      const edge=lip[0],leg=local.filter(l=>l.X-l.x<.5&&l.x<edge.X&&l.x>edge.X-7&&
        Math.abs(l.y-edge.y)<1&&l.Y-l.y>25&&l.Y-l.y<44);
      if(leg.length!==1||base<75||base>140)continue;
      const handle=leg[0];
      // Reject any additional partition, opening or existing fixture
      // in the workspace. The two candidate strokes alone may be retired.
      const crosses=(r:typeof edge)=>r.X>1&&r.x<edge.X+3&&r.Y>2&&r.y<base-1;
      if(local.some(l=>l!==handle&&l!==edge&&crosses(l))||
        fixed.map(l=>box(l,x,y)).some(crosses))continue;
      const inside=(q:Point[])=>q.some(p=>x(p)>0&&x(p)<edge.X+3&&y(p)>0&&y(p)<base);
      if([level.baths,level.basins,level.toilets,level.bidets,level.beds,level.stairs,level.decks,
          level.sofas,level.tables,level.chairs].some(group=>group?.some(inside)))continue;
      // Recover the long inner face and the outer edge of the worktop.
      const lastColumn=(lo:number,hi:number,t:number,T:number)=>{
        for(let i=hi;i>=lo;i-=.5)if(count(k=>dark(i,t+k*(T-t)))>=19)return i;
        return NaN;
      };
      const inner=lastColumn(4,13,9,base-1),front=lastColumn(handle.x-2,handle.x+4,handle.Y+2,base-11);
      if(!(inner>=4&&front-inner>=9&&front-inner<=17))continue;
      const bands:{start:number;end:number}[]=[];
      for(let j=3;j<base-1;j++){
        if(count(k=>dark(inner+2+k*(front-inner-4),j))<18)continue;
        const prev=bands[bands.length-1];
        if(prev&&prev.end===j-1)prev.end=j;
        else bands.push({start:j,end:j});
      }
      const [back,one,two,three]=bands,last=bands[bands.length-1];
      if(bands.length<5||back.start>9||Math.abs(one.start-edge.y)>2||
        two.start-one.end<9||three.start-two.end<9||Math.abs((two.start-one.end)-(three.start-two.end))>2||
        Math.abs(three.end-handle.Y)>5||base-last.end<4||base-last.end>13||last.end-three.end<28)continue;
      const first=lastColumn(edge.X-3,edge.X+4,back.end+1,one.start-1);
      const pair=lastColumn(handle.x,handle.x+5,one.end+1,three.start-1);
      if(!(first>front+1&&pair>handle.x+1&&pair<first))continue;
      // All three furniture outlines must have unfilled interiors. Two
      // matching narrow handles identify the false perpendicular wall.
      if(![[back.end,one.start],[one.end,two.start],[two.end,three.start]].every(([p,q])=>
        count(k=>[inner+4,handle.x-3].every(z=>!dark(z,p+2+k*(q-p-4),195)))>=16)||
        count(k=>dark(handle.x,one.end+k*(three.start-one.end)))<18)continue;
      // Find a rim on four sides, a projecting tap, two light pockets
      // and the repeated diagonal hatching beyond the bowl.
      const begin=three.end,end=last.end;
      const bowlTop=bands.find(r=>r.start>=begin+2&&r.start<=begin+6);
      const bowlBottom=bands.find(r=>r.end>=begin+12&&r.end<=begin+17);
      if(!bowlTop||!bowlBottom||bowlBottom.end-bowlTop.start<9)continue;
      const low=bowlTop.start,high=bowlBottom.end,mid=(low+high)/2;
      const rear=inner+2,outer=front-3;
      if(outer-rear<5||![[rear,outer],[low,high]].every(([p,q],axis)=>[p,q].every(z=>
        count(k=>axis?dark(rear+1+k*(outer-rear-2),z):dark(z,low+1+k*(high-low-2)))>=16))||
        count(k=>dark(inner+1+k*(outer-inner-4),mid))<15||
        ![-1,1].every(sign=>count(k=>!dark(rear+2+k*(outer-rear-4),mid+sign*2.7,175))>=10))continue;
      let stripes=0;
      for(let t=high+2;t<end-8;t+=.5){
        if(count(k=>dark(inner+2+k*6,t+k*6,170))<15||
           count(k=>!dark(inner+2+k*6,t+k*6+2,185))<15)continue;
        stripes++;t+=2;
      }
      if(stripes<2)continue;
      const sinks=[quad(rear,low,outer,high)];
      const counters=[quad(inner,begin,front,end)];
      const cabinets=[quad(inner,back.end,first,one.start),quad(inner,one.end,pair,two.start),
        quad(inner,two.end,pair,three.start)];
      // Keep the landing, its transverse trace, both door spans and the
      // whole printed flight intact. Only join an ink-supported return
      // on the far side of the service shaft, above the landing.
      const lining=line(inner-1.6,0,inner-1.6,base);
      const mate=local.filter(l=>l.X-l.x<1&&l.x< -6&&l.x> -24&&l.y<base-6&&l.Y>base+3);
      if(mate.length!==1||count(k=>dark(mate[0].x+k*(inner-mate[0].x),base))<19)continue;
      const cap=line(mate[0].x,base,inner-1.6,base);
      const cut=[edge.line,handle.line];
      const clear=(q:WallTrace)=>{
        const h=box(q,x,y),parts=Math.ceil(Math.hypot(h.X-h.x,h.Y-h.y)/6);
        if(fixed.map(l=>box(l,x,y)).some(r=>r.x<h.X+1&&r.X>h.x-1&&r.y<h.Y+1&&r.Y>h.y-1))return false;
        const at=(k:number)=>({x:q.a.x+(q.b.x-q.a.x)*k/parts,y:q.a.y+(q.b.y-q.a.y)*k/parts});
        for(let i=0;i<parts;i++)if(!gate({a:at(i),b:at(i+1)}))return false;
        return true;
      };
      if(![cap,lining,...cut,...[...cabinets,...counters].map(q=>({a:q[0],b:q[2]}))].every(clear))continue;
      const add=[lining,cap],repairs=[...cut,lining,cap];
      // A jamb at each end and a clear channel between two pairs of
      // strong tracks distinguish the window from a solid header.
      let opening:WallTrace|undefined;
      const jamb=right-left-4;
      const pane=line(inner,0,jamb,0);
      if(jamb-inner>=24&&clear(pane)&&count(k=>{
        const s=inner+2+k*(jamb-inner-4);
        return [0,1,back.start,back.end-1].every(z=>dark(s,z))&&!dark(s,2,205)&&!dark(s,3,205);
      })>=18&&[inner-2,jamb+2].every(s=>count(k=>dark(s,k*back.end))>=18)){
        opening=pane;
        cut.push(roof[0].line);
        if(roof[0].x<inner)add.push(line(roof[0].x,0,inner,0));
        if(roof[0].X>jamb)add.push(line(jamb,0,roof[0].X,0));
      }
      const headY=-top,foot=headY+span,sideX=right-left,flank=right-width;
      const guards=fixed.map(l=>box(l,x,y));
      const blocked=(r:typeof edge)=>guards.some(g=>g.x<r.X-.5&&g.X>r.x+.5&&g.y<r.Y+1&&g.Y>r.y-1);
      // When the landing wall is filled across its thickness, its shorter
      // echo is just the other drawn face. Keep the through stroke and
      // every connection at its ends, including the adjoining hall.
      const beams=horizontal.filter(l=>l.y<headY&&l.y>=headY-4&&l.x<=mate[0].x&&
        l.X>flank+width*.5&&l.X<flank+width);
      let pier:(WallTrace & {square:true})|undefined;
      if(beams.length===1){
        const beam=beams[0];
        const echoes=horizontal.filter(l=>l.x>=beam.x&&Math.abs(l.x-mate[0].x)<1&&
          l.X>=flank-4&&l.X<=flank&&l.y-beam.y>=2&&l.y-beam.y<=4&&Math.abs(l.y-headY)<1.5);
        if(echoes.length===1){
          const echo=echoes[0];
          if(!blocked(echo)&&count(k=>{
            const s=echo.x+k*(echo.X-echo.x);
            return dark(s,echo.y)&&dark(s,beam.y)&&dark(s,(echo.y+beam.y)/2,170);
          })>=18){
            cut.push(echo.line);
            repairs.push(echo.line);
            // A tread number can mask a short section of both faces.
            // Require the boxed grey pier, paired dark strokes under it,
            // a single narrow break with faint print, then the same fill
            // on the existing beam. Never span a door or blank passage.
            const thick=echo.y-beam.y;
            const jamb=local.filter(l=>Math.abs(l.x-sideX)<.4&&l.X-l.x<.4&&
              l.y<beam.y-12&&l.Y>echo.y+8);
            const face=(s:number)=>dark(s,beam.y,98)&&dark(s,echo.y,120)&&
              dark(s,beam.y+thick*.35,175);
            let gap=0,strokes=0,print=0;
            for(let i=1;i<=16;i++){
              const s=beam.X+i;
              if(face(s))strokes++;
              else if(strokes)break;
              else{
                gap++;
                if([0,1,2,3].some(z=>dark(s,beam.y+z,240)&&!dark(s,beam.y+z,165)))print++;
              }
            }
            if(jamb.length===1&&gap>=4&&gap<=9&&strokes>=4&&print>=2&&
               (level.posts?.length??0)<200&&count(k=>face(beam.X-1-k*9))>=18){
              const flankWall=jamb[0];
              for(let size=8;size<=12;size++){
                const outer=sideX+1,edge=outer-size,top=echo.y-size,mid=echo.y-size/2;
                if(Math.abs(edge-beam.X-gap-strokes)>2||edge-beam.X>17)continue;
                const core=(k:number)=>edge+1+k*(size-2);
                if(count(k=>dark(core(k),top,85)&&dark(core(k),echo.y,135)&&
                  dark(edge,top+1+k*(size-2),85)&&dark(outer,top+1+k*(size-2),85))<16||
                  count(k=>dark(core(k),top+2,170)&&!dark(core(k),top+2,65))<11)continue;
                const link=line(beam.X,beam.y,edge,beam.y),column=line(edge,mid,outer,mid);
                if(local.some(l=>l!==flankWall&&l!==beam&&l!==echo&&l.X>beam.X+.5&&
                  l.x<outer+1&&l.Y>top-.5&&l.y<echo.y+.5)||
                  guards.some(g=>g.X>beam.X-1&&g.x<outer+1&&g.Y>top-1&&g.y<echo.y+1)||
                  !clear(link)||!clear(column))break;
                pier={...column,square:true};
                cut.push(beam.line,flankWall.line);
                add.push(line(beam.x,beam.y,edge,beam.y),line(sideX,flankWall.y,sideX,top),
                  line(sideX,echo.y,sideX,flankWall.Y));
                repairs.push(link,pier);
                break;
              }
            }
          }
        }
      }
      // A tread clipped exactly at the flight outline can leave a short
      // fragment embedded in the heavy flank. Require the same thin edge
      // inside the run, and uninterrupted wall ink beyond that outline.
      const beside=local.filter(l=>l.X-l.x<.6&&l.x<flank-2&&l.x>flank-10&&l.y<=headY&&l.Y>foot);
      if(beside.length===1){
        for(const tip of horizontal){
          // Up to two printed treads obscured by a label can now be
          // recovered below this stroke. Require pitch agreement there.
          const offset=foot-tip.y;
          if(Math.abs(tip.x-beside[0].x)>.5||Math.abs(tip.X-flank)>.5||offset<4||
             (offset>10&&![2,3].some(n=>Math.abs(offset-n*span/run.steps)<1.25))||
             blocked(tip)||count(k=>[-3,0,3].every(z=>dark(tip.x+k*(flank-tip.x),tip.y+z,170)))<18||
             count(k=>{
               const s=flank+2+k*width*.28;
               return dark(s,tip.y,180)&&!dark(s,tip.y-2,210)&&!dark(s,tip.y+2,210);
             })<17)continue;
          cut.push(tip.line);
          repairs.push(tip.line);
        }
      }
      // At the foot, distinguish a thin boundary between two material
      // returns from a full-height wall. Retain the stroke as a low sill.
      // Never cut at the landing or infer a door from the stair direction.
      const lower=local.filter(l=>Math.abs(l.x-sideX)<.5&&l.X-l.x<.5&&
        Math.abs(l.y-landing[0].Y-headY)<1&&l.Y>foot+50);
      const ends=horizontal.filter(l=>Math.abs(l.X-sideX)<.5&&l.x<=flank&&l.y>foot+48&&l.y<foot+115);
      let sill:WallTrace|undefined;
      if(lower.length===1&&ends.length===1){
        const wall=lower[0],end=ends[0].y;
        if(wall.Y>end+4&&wall.Y<end+18)for(let start=end-25;start>=Math.max(end-66,foot+14);start--){
          if(count(k=>dark(sideX-k*8,start)&&dark(sideX-k*8,start-1))<18||
            count(k=>dark(sideX-3.5,start-1-k*10,175)&&dark(sideX-8,start-1-k*10,175))<16||
            count(k=>{
              const t=start+1+k*(end-start-3);
              return dark(sideX,t)&&[3.5,6,9,-2].every(s=>!dark(sideX-s,t,195));
            })<19)continue;
          const threshold=line(sideX,start,sideX,end),turn=line(sideX,start,sideX-9,start);
          if(!clear(threshold)||!clear(turn)||local.some(l=>l!==wall&&l.X>sideX-9&&
             l.x<sideX+2&&l.y<end-1&&l.Y>start+1))break;
          sill=threshold;
          cut.push(wall.line);
          repairs.push(threshold);
          add.push(line(sideX,wall.y,sideX,start),turn,line(sideX,end,sideX,wall.Y));
          break;
        }
      }
      const updated={...level,serviceSinks:sinks,serviceCounters:counters,serviceCabinets:cabinets,
        structuralWalls:[...walls.filter(l=>!cut.includes(l)),...add],
        ...(pier?{posts:[...level.posts??[],pier]}:{}),
        ...(sill?{thresholds:[...level.thresholds??[],sill]}:{}),
        ...(opening?{openings:[...level.openings??[],opening]}:{})};
      return {updated,repairs,gaps:[] as WallTrace[],sinks,opening};
    }
  }
}
