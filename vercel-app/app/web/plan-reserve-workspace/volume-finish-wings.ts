import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {FixtureFinish} from './volume-fixture-finishes';

type Bar={a:Point;b:Point;widthPct?:number};
const {abs,min,max,hypot,floor}=Math;
const valid=(p:Point)=>p&&p.x>0&&p.x<100&&p.y>0&&p.y<100;
const mid=(a:number,b:number)=>(a+b)/2;

// Register each pool, its sliding doors and its returns independently.
// Do not rotate furniture or the source sheet to align a material.
export function finishWings(sheet:SheetPixels,n:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet;
  const {structuralWalls:walls,sliders,rails,beds,doors,terracePools:pools}=n;
  if(n.cover||n.purpose||n.wingFloors||!walls?.length||!sliders?.length||!rails?.length||
    !beds?.length||!doors?.length||!pools?.length||!n.footprints?.length||!n.bathInsets?.length||
    min(w,h)<400||max(w,h)>4200||pixels.length!==w*h||walls.length>900||sliders.length>80||
    rails.length>100||pools.length>12||n.footprints.length>60||n.footprints.some(q=>q.length>2000)||
    n.rooms.some(r=>r.kind==='room'&&!r.candidate&&!r.reference&&!r.inferred&&!r.learned))return n;
  const access=[doors,sliders,n.openings,n.passages,n.slidingAccess,n.panelTracks,n.swingPairs,
    n.sideAccess,n.suiteAccess,n.thresholds,n.halls].flatMap(a=>a??[]);
  if(access.length>500||[...walls,...rails,...access].some(q=>!valid(q.a)||!valid(q.b)))return n;
  for(const group of [pools,beds,n.nightstands,n.bedsideShelves,n.wardrobes,n.consoles,
    n.bathInsets,n.bedroomInsets,n.livingInsets,n.utilityInsets,n.laundryInsets]){
    if(group&&(group.length>160||group.some(q=>q.length!==4||!q.every(valid))))return n;
  }
  const floors:NonNullable<VolumeLevel['wingFloors']>=[];
  const repaired=new Map<Bar,Bar>(),extras:Bar[]=[],remove=new Set<Bar>();
  const panels=[...n.fittedBacks??[]],tops=[...n.bedsideShelves??[]],desks=[...n.consoles??[]];
  const unit=20*h/w;
  const len=({a,b}:Bar)=>hypot((b.x-a.x)*20,(b.y-a.y)*unit);
  const paired=new Set<Bar>();
  const seen=new Set<Point[]>();
  let runsOut=n.stairRuns;
  for(const rim of rails){
    const L=len(rim);
    if(!rim.lip||L<100)continue;
    const u=(rim.b.x-rim.a.x)*20/L,v=(rim.b.y-rim.a.y)*unit/L;
    const X=(q:Point)=>(q.x-rim.a.x)*20*u+(q.y-rim.a.y)*unit*v;
    const Y=(q:Point)=>(q.y-rim.a.y)*unit*u-(q.x-rim.a.x)*20*v;
    const p=(x:number,y:number)=>({x:rim.a.x+(x*u-y*v)/20,y:rim.a.y+(x*v+y*u)/unit});
    const box=(l:number,t:number,r:number,b:number)=>[p(l,t),p(r,t),p(r,b),p(l,b)];
    const bounds=(q:Point[])=>({l:min(...q.map(X)),r:max(...q.map(X)),t:min(...q.map(Y)),b:max(...q.map(Y))});
    const span=(s:Bar)=>({...bounds([s.a,s.b]),s,g:(s.widthPct??0)*20});
    const pool=pools.find(q=>!seen.has(q)&&q.every(a=>X(a)>0&&X(a)<L&&Y(a)<0)&&bounds(q).b> -42);
    if(!pool)continue;
    const basin=bounds(pool);
    const horizontal=(s:ReturnType<typeof span>)=>s.b-s.t<1&&s.r-s.l>3;
    const vertical=(s:ReturnType<typeof span>)=>s.r-s.l<1&&s.b-s.t>3;
    const bays=sliders.map(span).filter(s=>horizontal(s)&&s.l>=-2&&s.r<=L+2&&s.b<0);
    const living=bays.find(q=>q.l<basin.l&&q.r>basin.r&&q.b<basin.t&&q.b>basin.t-(basin.r-basin.l));
    if(!living)continue;
    const width=living.r-living.l;
    const windows=bays.filter(q=>q.t>living.b&&q.r-q.l>width*.35);
    const high=bays.find(q=>q.t<living.t-width&&abs(q.l-living.l)<10&&abs(q.r-living.r)<10);
    if(!high||!windows.length||windows.some(q=>q.r>living.l+1&&q.l<living.r-1))continue;
    const start=high.t;
    // Respect an earlier measured region and never borrow a neighbouring bay.
    if(n.measuredFloors){
      const o=bounds(n.measuredFloors.outline);
      if(o.l<basin.r&&o.r>basin.l&&o.t<basin.b&&o.b>basin.t)continue;
    }
    const local=(q:Point[])=>q.every(a=>X(a)>=-14&&X(a)<=L+14&&Y(a)>start-width*.22&&Y(a)<1);
    const bedding=beds.filter(local).map(bounds);
    const runs=[living,...windows].sort((a,b)=>a.l-b.l);
    if(!bedding.length||abs(runs[0].l)>15||abs(runs[runs.length-1].r-L)>15||
      runs.some((s,i)=>i>0&&abs(s.l-runs[i-1].r)>13)||
      windows.some(s=>!bedding.some(b=>b.l>=s.l-6&&b.r<=s.r+6&&b.b<s.b&&s.b-b.b<width)))continue;
    const bars=walls.map(span).filter(s=>s.l>=-18&&s.r<=L+18&&s.t>=start-width*.25&&s.b<=3);
    const cross=bars.filter(horizontal),long=bars.filter(vertical);
    const wet=n.bathInsets.filter(local).map(bounds),dry=(n.bedroomInsets??[]).filter(local).map(bounds);
    const common=(n.livingInsets??[]).filter(local).map(bounds);
    if(!wet.length||!dry.length||!common.length||!long.some(s=>abs(s.l)<16&&s.b> -22)||
      !long.some(s=>abs(s.r-L)<16&&s.b> -22))continue;
    const outline=box(-15,start-width*.22,L+15,2);
    if(!outline.every(valid))continue;
    const ink=(x:number,y:number)=>{
      const q=p(x,y);
      if(!valid(q))return 255;
      const c=pixels[floor(q.y*h/100)*w+floor(q.x*w/100)];
      return max(c&255,c>>>8&255,c>>>16&255);
    };
    const stroke=(x:number,y:number,x2:number,y2:number,limit=140)=>{
      let hits=0;
      for(let j=0;j<40;j++){
        const f=(j+.5)/40;
        if(ink(x+f*(x2-x),y+f*(y2-y))<limit)hits++;
      }
      return hits;
    };
    const patches:FixtureFinish[]=[];
    const patch=(finish:FixtureFinish['finish'],a:number,b:number,c:number,d:number)=>{
      if(c>a&&d>b)patches.push({finish,points:box(a,b,c,d),localGrid:true,printed:true});
    };
    const cut=(s:typeof living)=>mid(s.t,s.b);
    const wide=common.some(q=>q.r-q.l>width*.66);
    if(wide){
      // A screened loggia has its own exterior floor, separated from
      // the kitchen by a sliding access and from the closet by a wall.
      const screen=rails.find(t=>t.slats&&horizontal(span(t))&&local([t.a,t.b]));
      if(screen){
        const edge=span(screen);
        const back=cross.find(s=>abs(s.l-edge.l)<5&&abs(s.r-edge.r)<5&&s.t>edge.b&&s.b<edge.b+width);
        if(back&&n.slidingAccess?.some(t=>abs(X(t.a)-edge.r)<3&&Y(t.a)>edge.b&&Y(t.b)<back.t))
          patch('terrace',edge.l,edge.b,edge.r,back.t);
      }
      const entrance=doors.map(span).find(s=>vertical(s)&&abs(s.r-living.r)<width*.12&&s.t>start&&s.b<living.t);
      if(entrance){
        const head=cross.find(q=>q.g&&abs(q.l-entrance.l)<3&&q.r>entrance.l+10&&q.b<entrance.t&&entrance.t-q.b<12);
        const sill=cross.find(q=>q.g&&abs(q.l-entrance.l)<3&&q.r>entrance.l+10&&q.t>entrance.b&&q.t-entrance.b<12);
        const edge=head&&sill&&abs(head.r-sill.r)<1&&n.footprints.flatMap(ring=>ring.map((a,i)=>
          span({a,b:ring[(i+1)%ring.length]}))).find(q=>vertical(q)&&abs(q.r-head.r)<1.5&&q.t<head.t&&q.b>sill.b);
        if(head&&sill&&edge){
          const face=(y:number)=>X(edge.s.a)+(y-Y(edge.s.a))*(X(edge.s.b)-X(edge.s.a))/(Y(edge.s.b)-Y(edge.s.a));
          patch('living',entrance.l-1,head.t,face(entrance.t),sill.b);
          // The end cut of a skew bridge follows the facade, not the
          // bearing of the flight. Preserve both corners at the far wing.
          if(runsOut&&runsOut.length<=64&&n.roofPatches&&n.roofPatches.length<=80){
            const corners=n.roofPatches.filter(q=>q.length<=64&&q.every(valid)).flat();
            runsOut=runsOut.map(run=>{
              const e=run.exterior,q=e?.bridge;
              if(!run.arrival||!e?.tail||q?.length!==4||!q.every(valid))return run;
              const [a,b,c,d]=q,spanY=Y(a)-Y(d);
              if(spanY<32||spanY>width||Y(d)>head.t||head.t-Y(d)>8||Y(a)<sill.b||
                X(a)<edge.l+1||X(a)>edge.r+spanY*.24||abs(X(d)-edge.r)>3||
                X(b)-X(a)<spanY||X(c)-X(d)<spanY||abs(Y(b)-Y(a))>spanY*.15||abs(Y(c)-Y(d))>spanY*.15)return run;
              const roof=corners.find(t=>abs(X(t)-face(Y(t)))<.7&&abs(Y(t)-Y(a))<3);
              if(!roof||![b,c].every(t=>corners.some(r=>len({a:t,b:r})<.6)))return run;
              const extend=(l:Point,r:Point)=>{
                const u=X(l)-face(Y(l)),v=X(r)-face(Y(r));
                const y=Y(l)-u*(Y(r)-Y(l))/(v-u);
                return p(face(y),y);
              };
              const lo=extend(a,b),hi=extend(d,c);
              if(!valid(lo)||!valid(hi)||abs(Y(lo)-Y(roof))>3||Y(hi)>head.t)return run;
              return {...run,exterior:{...e,bridge:[p(face(Y(roof)),Y(roof)),b,c,hi]}};
            });
          }
        }else patch('living',entrance.l-1,entrance.t,L+9,entrance.b);
      }
    }else{
      // A central room with sleeping wings on both sides.
      const west=windows.find(s=>s.r<living.l),east=windows.find(s=>s.l>living.r);
      if(!west||!east)continue;
      const entry=doors.map(span).filter(s=>horizontal(s)&&s.l>living.r&&s.r<east.r&&s.b<living.t);
      const turn=entry.filter(s=>s.l<living.r+width*.25).sort((a,b)=>b.b-a.b)[0];
      const lobby=doors.map(span).find(s=>horizontal(s)&&s.r<living.l&&s.r>living.l-width*.25&&s.b<living.t&&s.b>living.t-width);
      const upper=doors.map(span).find(s=>horizontal(s)&&lobby&&s.r<living.l&&s.r>living.l-width*.25&&s.b<lobby.t&&s.b>lobby.t-width);
      if(!turn||!lobby||!upper)continue;
      patch('living',living.l-3,start,living.r+2,cut(living));
      patch('living',mid(upper.l,lobby.l)-3,upper.t,living.l,lobby.b);
      const hall=entry.find(s=>s.b<turn.t&&s.l<turn.r);
      const landing=hall&&entry.filter(s=>s.b<hall.t).sort((a,b)=>b.b-a.b)[0];
      if(hall&&landing)patch('living',living.r,landing.b,east.r+6,hall.b);
      const sideDoor=doors.map(span).find(s=>vertical(s)&&s.l<lobby.l&&s.r>west.l&&s.t>upper.b&&s.b<lobby.t);
      if(sideDoor){
        const jambs=cross.filter(s=>s.r<=sideDoor.r+1&&s.l<sideDoor.l&&s.b>upper.b&&s.t<lobby.t);
        const cap=jambs.filter(s=>s.b<=sideDoor.t).sort((a,b)=>b.b-a.b)[0];
        const sill=jambs.filter(s=>s.t>=sideDoor.b).sort((a,b)=>a.t-b.t)[0];
        if(cap&&sill)patch('living',0,cap.t,sideDoor.r,sill.b);
      }
      const partition=long.find(q=>q.l>turn.r&&q.l<turn.r+width*.25&&q.t<turn.t+4&&q.b>turn.t);
      const base=cross.find(q=>q.l>turn.r&&q.r>east.r-5&&q.b<east.t&&q.t>turn.t+width*.3);
      if(!base||!partition)continue;
      patch('bedroom',east.l-1,turn.t,partition.r,base.b);
      patch('bedroom',east.l-1,base.t,east.r,cut(east));
      patch('bedroom',west.l,lobby.t,living.l-3,cut(west));
      patch('bedroom',west.l,start,living.l-3,upper.b);
    }
    for(const q of common){
      const reaches=q.r-q.l>width*.65&&abs(q.b-living.t)<6;
      patch('living',q.l-1,abs(q.t-start)<5?start:q.t-1,q.r+1,reaches?cut(living):q.b+1);
    }
    for(const q of dry)patch('bedroom',q.l-.7,q.t-.7,q.r+.7,q.b+.7);
    for(const q of (n.utilityInsets??[]).filter(local).map(bounds))patch('kitchen',q.l-.5,q.t-.5,q.r+.5,q.b+.5);
    for(const q of (n.laundryInsets??[]).filter(local).map(bounds))patch('laundry',q.l-.5,q.t-.5,q.r+.5,q.b+.5);
    for(const q of wet){
      const bottom=cross.find(s=>s.g>1&&abs(s.t-q.b)<3&&s.l<=q.l+2&&s.r>=q.r-2);
      patch('bath',q.l,q.t,q.r,bottom?bottom.t:q.b);
    }
    for(const [i,s] of runs.entries()){
      const a=i?mid(runs[i-1].r,s.l):s.l,b=i+1<runs.length?mid(s.r,runs[i+1].l):s.r;
      patch('terrace',a,cut(s),b,0);
    }
    if(patches.length>100||patches.some(q=>!q.points.every(valid)))continue;
    seen.add(pool);
    floors.push({outline,patches});
    const doorsHere=access.map(span);
    const clear=(l:number,t:number,r:number,b:number)=>!doorsHere.some(q=>q.r>l&&q.l<r&&q.t<b&&q.b>t);
    function line(x:number,y:number,r:number,b:number,g:number){
      return {a:p(x,y),b:p(r,b),widthPct:g/20};
    }
    const closets=(n.wardrobes??[]).filter(local).map(bounds);
    // A twin stroke behind a bed and a transverse web establish the
    // profile, but do not establish glazing. Keep the two extents and
    // model their edges without assigning glass or filling the opening.
    const candidates=(n.openings??[]).filter(o=>o.glassPct&&!o.casement&&local([o.a,o.b]));
    for(const a of candidates){
      const f=span(a),g=a.glassPct!*20;
      if(!vertical(f)||g<6||!bedding.some(q=>abs(q.l-f.l-g/2)<3&&q.t<f.b&&q.b>f.b))continue;
      const b=candidates.find(o=>o!==a&&abs(X(o.a)-f.l)<1&&abs(o.glassPct!-a.glassPct!)<.01&&Y(o.a)>f.b&&Y(o.a)<f.b+g);
      if(!b||!vertical(span(b))||!long.some(s=>abs(s.l-f.l)<1&&abs(s.t-f.b)<1&&abs(s.b-span(b).t)<1))continue;
      const stop=span(b).b;
      if(![-1,1].every(sign=>[.21,.26,.31,.36,.41].some(d=>stroke(f.l+sign*g*d,f.t,f.l+sign*g*d,stop)>36)))continue;
      paired.add(a);paired.add(b);
    }
    // A cabinet end can stop at the carcass rather than the wall face.
    // Continue only the backed end, never across the dressing entrance.
    for(const s of cross){
      if(!s.g||s.r-s.l<10||!closets.some(q=>abs(q.b-s.t)<4&&q.l<s.r&&q.r>s.l))continue;
      const side=long.find(q=>q.g&&q.t<s.t&&q.b>s.b&&s.l-q.r-q.g/2>0&&s.l-q.r-q.g/2<2);
      if(side&&clear(side.r,s.t-1,s.l,s.b+1)){
        const y=mid(s.t,s.b);
        const ridge=[-1,0,1,2].find(d=>stroke(side.r,y+d,s.r-2,y+d)>33);
        if(ridge!==undefined)repaired.set(s.s,line(side.r,y,s.r,y,s.g));
      }
      const end=long.find(q=>!q.g&&abs(q.l-s.l)<1&&q.t<s.t&&q.b>s.b&&q.b-q.t<8);
      const far=long.find(q=>q.g&&q.t<s.t&&q.b>s.b&&abs(q.l-q.g/2-s.r)<1);
      if(end&&far&&end.l<s.r-6&&clear(s.l-2,s.t-2,far.l,s.b+2)&&
        stroke(s.l+1,s.t-1,s.r,s.t-1)>32&&stroke(s.l+1,s.b+1,s.r,s.b+1)>32){
        repaired.set(s.s,line(end.l-1.5,s.t,far.l,s.t,max(2.6,s.g)));
        remove.add(end.s);
      }
    }
    // A thin threshold may continue as a thick wall under a wet room.
    // The ink behind the face must persist across the entire span.
    for(const s of cross){
      const bath=wet.find(b=>b.b<s.t-3&&b.b>s.t-11&&abs(b.r-s.r)<7&&abs(b.l-s.l)<8);
      if(!bath||s.g<=0||s.g>2||s.r-s.l<20||!clear(bath.l+1,bath.b+.5,bath.r-1,s.b))continue;
      const gap=s.t+s.g/2-bath.b;
      if([0,.18,.5,.84,.96].every(f=>stroke(bath.l+1,bath.b+gap*f,bath.r-1,bath.b+gap*f,169)>=30))
        repaired.set(s.s,line(s.l,bath.b+gap/2,s.r,bath.b+gap/2,gap));
    }
    // Read the continuous room-side face through a change in thickness.
    // Use the adjoining jamb as the stop for the horizontal return.
    for(const a of long){
      if(a.g<=0||a.g>3||a.b-a.t<24)continue;
      const b=long.find(q=>q.g&&q.l>a.r+1&&q.r<a.r+5&&abs(a.b-q.t)<5&&q.b-q.t>15);
      const c=b&&long.find(q=>q.g>b.g*2&&abs(q.t-b.b)<1&&abs(q.l+q.g/2-b.l-b.g/2)<1);
      const sill=b&&cross.find(q=>!q.g&&abs(q.t-b.t)<1&&abs(q.r-b.l)<2&&q.l<a.l);
      if(!b||!c||!sill)continue;
      const face=b.l+b.g/2,rear=a.l-a.g/2;
      if(!clear(rear,a.t+1,face,b.t-.5)||![-.8,-.4,0].some(o=>stroke(face+o,a.t+2,face+o,b.b-1)>34)||
        stroke(rear+.5,a.t+2,rear+.5,b.t-1)<34)continue;
      repaired.set(a.s,line(mid(rear,face),a.t,mid(rear,face),b.t+1,face-rear));
      repaired.set(sill.s,line(sill.l,b.t,face,b.t,b.g));
    }
    for(const bed of beds.filter(local)){
      const q=bounds(bed);
      const pair=tops.map(bounds).filter(s=>abs(s.r-q.r)<1&&s.l>q.l&&s.b>q.t-40&&s.t<q.b+40);
      const above=pair.find(s=>s.b<q.t),below=pair.find(s=>s.t>q.b);
      const side=long.find(s=>s.g&&s.t<q.t&&s.b>q.b&&s.l-s.g/2>q.r+.6&&s.l-s.g/2<q.r+3);
      if(side&&above&&below&&abs(X(bed[0])-q.r)<1&&abs(X(bed[1])-q.r)<1&&
        !panels.some(f=>f.panel.some(z=>abs(X(z)-q.r)<3&&Y(z)>above.t-4&&Y(z)<below.b+4))&&
        stroke(side.l,above.t,side.l,below.b)>34&&stroke(q.r+.4,above.t,q.r+.4,below.b,230)>30&&
        clear(q.r,above.t,side.l,below.b)){
        const back=side.l-side.g/2;
        panels.push({panel:[p(back,above.t),p(back,below.b),p(X(bed[1]),below.b),p(X(bed[0]),above.t)],body:bed});
      }
      const stand=n.nightstands?.find(t=>{
        const s=bounds(t);
        return abs(q.r-s.r)<1&&s.l>q.l&&s.t>q.b+1&&s.t<q.b+5&&s.b-s.t>12&&
          !tops.some(z=>bounds(z).l<s.r&&bounds(z).r>s.l&&bounds(z).t<s.b&&bounds(z).b>s.t);
      });
      if(stand&&panels.some(t=>t.body===bed||t.panel.some(z=>abs(X(z)-q.r)<1&&abs(Y(z)-bounds(stand).b)<8))){
        const s=bounds(stand),t=q.b+.35;
        const edge=[.3,.6,.9,1.2,1.5].filter(d=>stroke(s.l+1,s.b+d,s.r-1,s.b+d,228)>30).pop();
        if(edge&&stroke(s.l+1,t,s.r-1,t,229)>27&&clear(s.l,t,s.r,s.b+edge))
          tops.push([p(s.l,t),p(s.l,s.b+edge),p(s.r,s.b+edge),p(s.r,t)]);
      }
    }
    // A short row of cubbies at right angles to a desk has a common
    // perimeter. Keep its three separate fronts inside a single casing.
    for(const desk of desks.filter(local).map(bounds)){
      if(desk.b-desk.t<5*(desk.r-desk.l)||desk.r-desk.l<5)continue;
      const ends=desks.map((q,i)=>({...bounds(q),i})).filter(s=>abs(s.t-desk.b)<1&&s.l>=desk.l-1&&
        s.r<desk.r+7&&s.b-s.t>4&&s.b-s.t<18).sort((a,b)=>a.l-b.l);
      if(ends.length<2||ends.length>8||ends.some((s,i)=>abs(s.b-ends[0].b)>1||i&&abs(ends[i-1].r-s.l)>1))continue;
      const a=ends[0],z=ends[ends.length-1];
      if(abs(a.l-desk.l)>1||!clear(a.l,a.t,z.r,a.b)||![a.t+1,a.b-1].every(y=>stroke(a.l,y,z.r,y)>30))continue;
      const g=1.1;
      for(const [i,t] of ends.entries()){
        const l=i?mid(ends[i-1].r,t.l):a.l,r=i+1<ends.length?mid(t.r,ends[i+1].l):z.r-g;
        desks[t.i]=box(l,a.t+g,r,a.b-g);
      }
      extras.push(line(a.l,a.t+g/2,z.r,a.t+g/2,g),line(a.l,a.b-g/2,z.r,a.b-g/2,g),
        line(z.r-g/2,a.t+g,z.r-g/2,a.b-g,g));
    }
  }
  if(!floors.length||[...repaired.values(),...extras].some(s=>!valid(s.a)||!valid(s.b)||len(s)<.5))return n;
  return registerLanding(sheet,{...n,...(runsOut?{stairRuns:runsOut}:{}),wingFloors:floors,structuralWalls:[...walls.filter(s=>!remove.has(s)).map(s=>repaired.get(s)??s),...extras],
    ...(paired.size?{openings:n.openings?.map(s=>paired.has(s)?{...s,pairedProfile:true}:s)}:{}),
    fittedBacks:panels,bedsideShelves:tops,consoles:desks});
}

// Resolve the small bearing left by the coarse flight detector. Sample
// both the longitudinal axis and the independent sequence of nosings.
function refineFlight(sheet:SheetPixels,quad:Point[],count:number){
  const {width:w,height:h,pixels}=sheet;
  const px=(a:Point)=>({x:a.x*w/100,y:a.y*h/100});
  const [a,b,c,d]=quad.map(px),x=mid(a.x,b.x),y=mid(a.y,b.y);
  const W=hypot(b.x-a.x,b.y-a.y),L=hypot(c.x-b.x,c.y-b.y);
  if(!Number.isInteger(count)||count<5||count>32||W<20||W>40||L/count<4||L/count>9||
    abs(hypot(c.x-d.x,c.y-d.y)-W)>1||abs(hypot(a.x-d.x,a.y-d.y)-L)>1)return;
  const u=(b.x-a.x)/W,v=(b.y-a.y)/W;
  if(hypot(c.x-b.x+v*L,c.y-b.y-u*L)>1)return;
  const centroid=(across:number,along:number,axis:boolean)=>{
    let sum=0,moment=0;
    const limit=axis?15:10;
    for(let i=-limit;i<=limit;i++){
      const s=across+(axis?i/5:0),t=along+(axis?0:i/5);
      const ix=floor(x+s*u-t*v),iy=floor(y+s*v+t*u);
      if(ix<0||ix>=w||iy<0||iy>=h)return;
      const rgb=pixels[iy*w+ix];
      const ink=max(0,255-max(rgb&255,rgb>>>8&255,rgb>>>16&255)-(axis?(L>75?150:95):45));
      sum+=ink;moment+=ink*i/5;
    }
    if(axis?sum>55&&sum<970:sum>180)return moment/sum;
  };
  function fit(axis:boolean,along=0){
    let n=0,s=0,t=0,st=0,ss=0;
    for(let i=axis?2:-9;i<=(axis?L-1:9);i+=.5){
      if(!axis&&abs(i)<2)continue;
      const j=axis?centroid(0,i,true):centroid(i,along,false);
      if(j===undefined)continue;
      n++;s+=i;t+=j;st+=i*j;ss+=i*i;
    }
    if(n<(axis?L*.65:15)||ss*n-s*s<=0)return;
    const slope=(st*n-s*t)/(ss*n-s*s);
    return {slope,offset:(t-s*slope)/n};
  }
  const axis=fit(true);
  if(!axis)return;
  const slopes:number[]=[];
  for(let i=0;i<=count;i++){
    const row=fit(false,i*L/count);
    if(row&&abs(row.slope)<.075)slopes.push(row.slope);
  }
  if(slopes.length<count*.75)return;
  slopes.sort((a,b)=>a-b);
  const median=slopes[floor(slopes.length/2)];
  if(abs(axis.slope+median)>.018||abs(axis.slope)>.05||abs(axis.offset)>1.5)return;
  // Short runs have fewer axis samples. Use the transverse fit too.
  const skew=L>75?-axis.slope:(median-axis.slope)/2;
  const tick=Math.PI/180*(L>75?.1:.2);
  const angle=Math.round(Math.atan(skew)/tick)*tick;
  const co=Math.cos(angle),si=Math.sin(angle);
  const point=(s:number,t:number)=>{
    const dx=axis.offset+co*s-si*t,dy=si*s+co*t;
    return {x:(x+u*dx-v*dy)*100/w,y:(y+v*dx+u*dy)*100/h};
  };
  const out=[point(-W/2,0),point(W/2,0),point(W/2,L),point(-W/2,L)];
  if(out.every(valid)&&out.every((q,i)=>hypot(px(q).x-px(quad[i]).x,px(q).y-px(quad[i]).y)<3.5))return out;
}

// A bridge between a square lift lobby and a recessed, angled entrance.
// Both stairs must start on this deck. Do not straighten arbitrary slab
// contours, extend across a door, or infer the continuation above a cut.
export function registerLanding(sheet:SheetPixels,n:VolumeLevel):VolumeLevel{
  const {stairs,stairRuns:runs,walkways,footprints:rings,measuredFloors:zone,wingFloors:wings,doors}=n;
  const quad=(q?:Point[]):q is Point[]=>q?.length===4&&q.every(valid);
  if(!stairs||!runs||stairs.length!==runs.length||runs.length>64||!walkways?.length||walkways.length>16||
    !rings?.length||rings.length>60||rings.some(q=>q.length>2000||!q.every(valid))||
    !zone||zone.patches.length>120||!wings?.length||wings.length>12||!doors?.length||
    doors.length>96||sheet.width<400||sheet.height<400||sheet.pixels.length!==sheet.width*sheet.height)return n;
  const dx=(p:Point,q:Point)=>(p.x-q.x)*sheet.width/100;
  const dy=(p:Point,q:Point)=>(p.y-q.y)*sheet.height/100;
  const distance=(p:Point,q:Point)=>hypot(dx(p,q),dy(p,q));
  const mix=(p:Point,q:Point,t:number)=>({x:p.x+t*(q.x-p.x),y:p.y+t*(q.y-p.y)});
  const project=(a:Point,b:Point,p:Point)=> (dx(p,a)*dx(b,a)+dy(p,a)*dy(b,a))/distance(a,b);
  const side=(a:Point,b:Point,p:Point)=> (dx(b,a)*dy(p,a)-dy(b,a)*dx(p,a))/distance(a,b);
  for(const [index,run] of runs.entries()){
    const down=run.exterior,deck=down?.bridge;
    if(!run.arrival||!run.inferred||!down?.lowerSteps||!quad(down.tail)||!quad(deck)||!quad(down.entry)||!quad(stairs[index]))continue;
    const [a,b,c,d]=deck,width=distance(b,c),length=distance(a,b);
    if(width<32||width>95||length<width*1.5||length>width*4||abs(distance(a,d)-width)>6)continue;
    const onDeck=(p:Point)=>abs(side(a,b,p))<.2&&project(a,b,p)>0&&project(a,b,p)<length;
    const walk=walkways.find(q=>quad(q)&&[q[1],q[2]].every(p=>abs(side(a,d,p))<.3&&
      project(a,d,p)>0&&project(a,d,p)<distance(a,d)));
    if(!walk||!down.entry.slice(0,2).every(onDeck))continue;
    const upIndex=runs.findIndex(r=>r.inferred&&r.ascent===1&&!r.arrival&&r.exterior?.visibleFraction&&
      !r.exterior.turn&&quad(r.exterior.entry)&&r.exterior.entry.slice(0,2).every(onDeck));
    const up=runs[upIndex]?.exterior;
    if(!up||!quad(stairs[upIndex]))continue;
    // The local grain must cover the whole landing, including the strip
    // previously filled by a separately oriented walkway material.
    const lift=wings.flatMap(w=>w.patches).filter(q=>q.finish==='living'&&quad(q.points)&&
      distance(q.points[1],walk[1])<7&&distance(q.points[2],walk[2])<7);
    if(lift.length!==1)continue;
    const t=(p:Point)=>project(b,c,p),s=(p:Point)=>side(b,c,p);
    const inside=(p:Point)=>t(p)>0&&t(p)<width&&s(p)>0;
    const door=doors.filter(o=>inside(o.a)&&inside(o.b)&&s(o.a)<width*.65&&s(o.a)>width*.2&&
      abs(s(o.b)-s(o.a))<1.5&&abs(t(o.b)-t(o.a))>width*.35);
    if(door.length!==1)continue;
    const threshold=zone.patches.filter(q=>q.finish==='living'&&quad(q.points)&&
      [q.points[0],q.points[3]].every(p=>inside(p)&&s(p)<min(s(door[0].a),s(door[0].b)))&&
      t(q.points[0])>max(t(door[0].a),t(door[0].b))&&t(q.points[3])<min(t(door[0].a),t(door[0].b)));
    if(threshold.length!==1)continue;
    const candidates=rings.filter(r=>r.some(p=>distance(p,b)<3)&&r.some(p=>distance(p,c)<3));
    if(candidates.length!==1)continue;
    const ring=candidates[0],edge=ring.filter(p=>abs(s(p))<3&&t(p)>0&&t(p)<width);
    const first=ring.indexOf(edge[0]),last=ring.indexOf(edge[edge.length-1]);
    if(edge.length<4||first<1||last>=ring.length-1||last-first+1!==edge.length||
      edge.some((p,i)=>i&&t(p)<=t(edge[i-1]))||t(ring[first-1])>=0||t(ring[last+1])<=width)continue;
    const extend=(p:Point,q:Point)=>{
      const h=s(q)-s(p);
      if(h<width*.3)return;
      const z=mix(p,q,-s(p)/h);
      if(t(z)>0&&t(z)<width&&valid(z))return z;
    };
    const [l,r,h,j]=threshold[0].points;
    const start=extend(l,r),end=extend(j,h);
    if(!start||!end)continue;
    const [p0,p1,p2,p3]=lift[0].points;
    const meet=(p:Point,q:Point)=>mix(p,q,side(a,d,p)/(side(a,d,p)-side(a,d,q)));
    const near=meet(p0,p1),far=meet(p3,p2);
    if(!valid(near)||!valid(far)||distance(near,walk[1])>4||distance(far,walk[2])>4)continue;
    const updated=stairs.slice(),flights=runs.slice();
    for(const i of [index,upIndex]){
      const current=runs[i],e=current.exterior!;
      const revised=refineFlight(sheet,stairs[i],current.steps-(e.lowerSteps??0));
      if(!revised)continue;
      const [left,right,f2,f3]=revised;
      const foot=(p:Point,q:Point)=>mix(p,q,side(a,b,p)/(side(a,b,p)-side(a,b,q)));
      const entry=[foot(left,f3),foot(right,f2),right,left];
      if(!entry.every(valid)||!entry.slice(0,2).every(onDeck)||entry.some((p,k)=>distance(p,e.entry[k])>4)||
        [left,right].some(p=>side(a,b,p)<=0))continue;
      const tail=e.tail&&e.lowerSteps?refineFlight(sheet,e.tail,e.lowerSteps):undefined;
      updated[i]=revised;
      flights[i]={...current,exterior:{...e,entry,...(tail?{tail}:{})}};
    }
    const contour=[...ring.slice(0,first),b,c,...ring.slice(last+1)];
    return {...n,stairs:updated,stairRuns:flights,footprints:rings.map(q=>q===ring?contour:q),
      measuredFloors:{...zone,patches:zone.patches.map(q=>q===threshold[0]?{...q,points:[start,r,h,end]}:q)},
      wingFloors:wings.map(w=>({...w,patches:w.patches.map(q=>q===lift[0]?{...q,points:[p0,near,far,p3]}:q)}))};
  }
  return n;
}
