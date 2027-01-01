import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {VolumeLevel} from './volume-geometry';
import type {FixtureFinish} from './volume-fixture-finishes';

type Bar={a:Point;b:Point;widthPct?:number};
const {abs,hypot,min,max,floor}=Math;
const valid=(p:Point)=>p&&p.x>0&&p.x<100&&p.y>0&&p.y<100;
const mid=(a:number,b:number)=>(a+b)/2;

// Work in the axes of a pair of terrace edges, never the sheet axes.
// Two opposed doorways and paired wet rooms distinguish an access bridge
// from a window, or a gap between unrelated exterior walls.
export function alignedJunctions(sheet:SheetPixels,n:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet;
  const {structuralWalls:walls,rails,doors,openings,sliders,footprints,beds}=n;
  if(n.cover||n.purpose||n.measuredFloors||!walls?.length||!rails?.length||!doors?.length||
    !openings?.length||!sliders?.length||!footprints?.length||!beds?.length||
    !n.terracePools?.length||!n.fittings?.length||min(w,h)<400||max(w,h)>4200||pixels.length!==w*h||
    walls.length>900||rails.length>100||doors.length>140||beds.length>100||footprints.length>60||
    footprints.some(r=>r.length>2000)||n.fittings.length>250||[n.nightstands,n.bedsideShelves,n.bedsideLights,n.utilityInsets,n.bedroomInsets,n.bathInsets].some(g=>g&&(g.length>150||g.some(q=>q.length!==4||!q.every(valid)))))return n;
  const access=[doors,openings,sliders,n.suiteAccess,n.slidingAccess,n.sideAccess,n.panelTracks,n.swingPairs,
    n.halls,n.passages,n.thresholds].flatMap(a=>a??[]);
  if(access.length>500||[...walls,...rails,...access].some(t=>!valid(t.a)||!valid(t.b)))return n;
  const H=2000*h/w;
  const px=(p:Point)=>p.x*20,py=(p:Point)=>p.y*H/100;
  const length=({a,b}:Bar)=>hypot(px(a)-px(b),py(a)-py(b));
  const lips=rails.filter(t=>t.lip&&length(t)>110);
  if(lips.length>24)return n;
  for(const edge of lips){
    const len=length(edge),u=(px(edge.b)-px(edge.a))/len,v=(py(edge.b)-py(edge.a))/len;
    const X=(p:Point)=>(px(p)-px(edge.b))*u+(py(p)-py(edge.b))*v;
    const Y=(p:Point)=>(py(p)-py(edge.b))*u-(px(p)-px(edge.b))*v;
    const outer=lips.find(t=>abs(X(t.a)+len)<2&&abs(X(t.b))<2&&Y(t.a)>4&&Y(t.a)<25&&abs(Y(t.a)-Y(t.b))<1);
    if(!outer||!n.terracePools.some(r=>r.length===4&&r.every(p=>X(p)<0&&X(p)>-len&&Y(p)<0)&&
      max(...r.map(Y))>-40))continue;
    for(const door of doors){
      if(abs(X(door.a))>18||abs(X(door.a)-X(door.b))>2||length(door)<12||length(door)>35||
        max(Y(door.a),Y(door.b))> -60)continue;
      const x0=mid(X(door.a),X(door.b)),y0=min(Y(door.a),Y(door.b));
      const x=(p:Point)=>X(p)-x0,y=(p:Point)=>Y(p)-y0;
      const p=(a:number,b:number)=>({x:(px(edge.b)+(a+x0)*u-(b+y0)*v)/20,y:(py(edge.b)+(a+x0)*v+(b+y0)*u)*100/H});
      const box=(l:number,t:number,r:number,b:number)=>[p(l,t),p(r,t),p(r,b),p(l,b)];
      const bounds=(q:Point[])=>({l:min(...q.map(x)),r:max(...q.map(x)),t:min(...q.map(y)),b:max(...q.map(y))});
      const span=<T extends Bar>(s:T)=>({...bounds([s.a,s.b]),s});
      const vertical=(s:ReturnType<typeof span>)=>s.r-s.l<3&&s.b-s.t>4;
      const horizontal=(s:ReturnType<typeof span>)=>s.b-s.t<3&&s.r-s.l>5;
      const depth=length(door);
      const inner=doors.map(span).find(d=>vertical(d)&&d.r< -depth&&d.l> -4*depth&&abs(d.t)<3&&abs(d.b-depth)<3);
      if(!inner)continue;
      const left=mid(inner.l,inner.r);
      const holes=openings.map(span).filter(o=>vertical(o)&&abs(o.l)<depth*.5&&o.b-o.t<depth);
      const up=holes.find(o=>o.b<0&&o.t> -3*depth),down=holes.find(o=>o.t>depth&&o.b<5*depth);
      if(!up||!down)continue;
      const aw=walls.map(span),windows=sliders.map(span).filter(d=>horizontal(d)&&abs(d.r)<depth&&d.l<left);
      const top=windows.find(d=>d.b<up.t-depth),base=windows.find(d=>d.t>down.b+depth);
      if(!top||!base)continue;
      const start=top.t,end=base.b;
      const faces=aw.filter(t=>vertical(t)&&abs(t.r)<depth*.55&&t.t>=start-2&&t.b<=end+2);
      const first=faces.find(t=>abs(t.t-start)<2&&t.b<up.t);
      const last=faces.find(t=>abs(t.b-end)<2&&t.t>down.b);
      if(!first||!last||abs(first.r-last.r)>3)continue;
      let ax=mid(first.r,last.r);
      const across=aw.filter(t=>horizontal(t)&&abs(t.l-left)<6&&abs(t.r-ax)<6);
      const high=across.find(t=>abs(t.t-first.b)<4),low=across.find(t=>t.t>down.b&&t.b<=last.t+3);
      const sill=across.find(t=>abs(t.b)<7),lintel=across.find(t=>abs(t.t-depth)<10);
      if(!high||!low||!sill||!lintel)continue;
      const roomTop=mid(high.t,high.b),roomBottom=mid(low.t,low.b);
      const wet=n.fittings.filter(t=>t.ring.length===4&&t.ring.every(q=>x(q)>left-2&&x(q)<ax+2));
      if(![up,down].every(o=>wet.some(t=>t.kind==='vanitySingle'&&min(...t.ring.map(y))<o.t&&max(...t.ring.map(y))>o.b)))continue;
      const ink=(a:number,b:number)=>{
        const q=p(a,b);
        if(!valid(q))return 255;
        const c=pixels[floor(q.y*h/100)*w+floor(q.x*w/100)],r=c&255,g=c>>>8&255,k=c>>>16&255;
        return max(r,g,k)-min(r,g,k)>36?255:max(r,g,k);
      };
      const support=(a:number,b:number,c:number,d:number)=>{
        let count=0;
        for(let i=0;i<48;i++){
          const f=(i+.5)/48;
          if(ink(a+(c-a)*f,b+(d-b)*f)<125)count++;
        }
        return count;
      };
      // Require independent longitudinal strokes through the break.
      const backing=faces.find(t=>abs(t.t-low.t)<5&&t.b<last.t&&abs(t.r-last.r)<2);
      const gaps=access.map(span).filter(t=>t.l<ax+5&&t.r>ax-5&&t.b>start+2&&t.t<end-2&&t.s!==door&&t.s!==up.s&&t.s!==down.s);
      if(!backing||gaps.length||last.t-backing.b<2||last.t-backing.b>depth*1.6||
        !beds.some(q=>q.length===4&&q.every(a=>x(a)>left-8&&x(a)<ax)&&min(...q.map(y))<backing.b&&max(...q.map(y))>last.t))continue;
      const offsets=Array.from({length:25},(_,i)=>ax-5+i*.4);
      const good=offsets.filter(a=>support(a,backing.b,a,last.t)>=42&&support(a,roomBottom+4,a,end-3)>=36);
      const external=good.filter(a=>a>ax&&support(a,start+3,a,roomTop-3)>=31&&
        support(a,roomTop+3,a,up.t-2)>=34&&support(a,down.b+2,a,roomBottom-3)>=34).pop();
      if(external===undefined||external-ax<1||!good.some(a=>a<ax&&external-a>3))continue;
      // Use the common outside face and keep the original backing behind
      // the furniture. A dimension crossing a bed must not cut a doorway.
      const rear=mid(first.r-(first.s.widthPct??.2)*10,last.r-(last.s.widthPct??.2)*10);
      ax=mid(rear,external);
      const gauge=external-rear;
      const joint=(t:typeof high)=>{
        const center=mid(t.t,t.b),ys=Array.from({length:29},(_,i)=>center-7+i*.5);
        const bands=ys.filter(b=>support(left+5,b,ax-5,b)>32);
        if(!bands.length)return;
        const lo=min(...bands),hi=max(...bands);
        if(hi-lo<1||hi-lo>11)return;
        return {at:mid(lo,hi),width:hi-lo+.5};
      };
      const a=joint(high),b=joint(sill),c=joint(lintel),d=joint(low);
      if(!a||!b||!c||!d||b.at>=0||c.at<=depth||a.at>=up.t||d.at<=down.b)continue;
      const front=faces.filter(t=>t.t>=roomTop-10&&t.b<=roomBottom+10&&t!==backing);
      if(![up,down].every(o=>front.some(i=>abs(i.b-o.t)<1)&&front.some(i=>abs(i.t-o.b)<1)))continue;
      const replace=new Map<Bar,Bar>(),omit=new Set<Bar>();
      const line=(l:number,t:number,r:number,z:number,g:number)=>({a:p(l,t),b:p(r,z),widthPct:g/20});
      const put=(s:Bar,l:number,t:number,r:number,z:number,g:number)=>replace.set(s,{...s,...line(l,t,r,z,g)});
      const near=(t:typeof up)=>front.filter(i=>abs(i.b-t.t)<1||abs(i.t-t.b)<1);
      const [upper,lower]=[near(up),near(down)].map(arr=>arr.sort((q,r)=>q.t-r.t));
      if(upper.length!==2||lower.length!==2||new Set([...upper,...lower]).size!==4)continue;
      const jambs=aw.filter(t=>vertical(t)&&abs(t.l-left)<4&&t.t>=roomTop-4&&t.b<=roomBottom+4);
      const innerBars=aw.filter(t=>horizontal(t)&&t.t>roomTop+4&&t.b<roomBottom-4&&
        (abs(t.r-ax)<4&&t.l>left+6||abs(t.l-left)<4&&t.r<ax-6&&t.r>left+3));
      const dividers=doors.map(span).filter(t=>horizontal(t)&&t.t>roomTop&&t.b<roomBottom&&t.l>left&&t.r<ax);
      if(access.some(t=>{
        if(t===inner.s||t===door||t===up.s||t===down.s)return false;
        const q=span(t);
        return (q.r>=left-2&&q.l<=left+2&&q.b>roomTop&&q.t<roomBottom&&vertical(q))||
          (horizontal(q)&&q.l<ax&&q.r>left&&[a,b,c,d].some(z=>abs(z.at-q.t)<2)&&q.l>left);
      }))continue;
      if(![up,down].every(o=>jambs.some(t=>t.t<o.t&&t.b<=o.t+5)&&jambs.some(t=>t.b>o.b&&t.t>=o.b-6)))continue;
      const pairs=dividers.map(t=>({t,west:innerBars.find(i=>abs(i.r-t.l)<1&&abs(i.b-t.b)<1),
        east:innerBars.find(i=>abs(i.l-t.r)<1&&abs(i.b-t.b)<1)}));
      if(!pairs.length||pairs.some(i=>!i.west||!i.east)||
        [up,down].some(o=>!pairs.some(i=>o===up?i.t.b<o.t:i.t.t>o.b)))continue;

      put(first.s,ax,start,ax,a.at,gauge);
      put(backing.s,ax,d.at,ax,end,gauge);omit.add(last.s);
      for(const [pair,o,lo,hi] of [[upper,up,a.at,b.at],[lower,down,c.at,d.at]] as const){
        put(pair[0].s,ax,lo,ax,o.t,gauge);put(pair[1].s,ax,o.b,ax,hi,gauge);
        replace.set(o.s,{...o.s,a:p(ax,o.t),b:p(ax,o.b)});
      }
      for(const t of front)if(!replace.has(t.s)&&t.b-t.t<depth*.35&&abs(t.b)<2)omit.add(t.s);
      for(const [t,i] of [[high,a],[sill,b],[lintel,c],[low,d]] as const)
        put(t.s,left-1.6,i.at,external,i.at,i.width);
      for(const {t,west,east} of pairs){
        const at=mid(t.t,t.b),width=(t.s.widthPct??.12)*20;
        put(west!.s,left,at,t.l,at,width);put(east!.s,t.r,at,ax,at,width);put(t.s,t.l,at,t.r,at,width);
      }
      // Preserve the clear intervals between jambs. Merge overlapping
      // stubs only on the same side of each verified opening.
      const sorted=jambs.sort((i,j)=>i.t-j.t);
      const spans:{s:Bar;t:number;b:number}[]=[];
      for(const z of sorted){
        const prev=spans.at(-1);
        if(prev&&prev.b>=z.t-.1){prev.b=max(prev.b,z.b);omit.add(z.s);}
        else spans.push({s:z.s,t:z.t,b:z.b});
      }
      if(spans.length!==4)continue;
      const [j,k,m,r]=spans;
      if(j.b>=k.t||m.b>=r.t||abs(k.b-inner.t)>3||abs(m.t-inner.b)>3)continue;
      put(j.s,left,a.at,left,j.b,3.8);put(k.s,left,k.t,left,inner.t,3.8);
      put(m.s,left,inner.b,left,m.b,3.8);put(r.s,left,r.t,left,d.at,3.8);
      put(inner.s,left,inner.t,left,inner.b,3.8);
      put(door,ax,b.at+b.width/2,ax,c.at-c.width/2,gauge);
      for(const side of doors.map(span).filter(t=>horizontal(t)&&abs(t.r-left)<3&&abs(t.b-b.at)<3)){
        const endBar=aw.find(t=>horizontal(t)&&abs(t.r-side.l)<1&&abs(t.b-side.b)<4);
        if(endBar){put(endBar.s,endBar.l,b.at,side.l,b.at,b.width);put(side.s,side.l,b.at,left-1.6,b.at,b.width);}
      }
      const extras:Bar[]=[];
      const rim=Y(outer.b)-y0,far=-len-x0;
      let capped=false;
      // A rail crossing a terrace is not proof of a side wall. Extend
      // only an existing return with a continuous printed stroke.
      for(const s of aw.filter(t=>vertical(t)&&t.b>end-5&&t.b<rim-3&&t.t>roomBottom+10&&
        (abs(t.l-far)<15||abs(t.l+x0)<4))){
        const at=mid(s.l,s.r);
        if(access.some(q=>{const f=span(q);return f.l<at+2&&f.r>at-2&&f.b>s.b+1&&f.t<rim;}))continue;
        if(![-1.5,-1,-.5,0,.5,1,1.5].some(v=>support(at+v,s.b,at+v,rim)>39))continue;
        const corner=aw.find(q=>horizontal(q)&&q.l<=at+2&&q.r>=at-2&&q.t>s.t&&q.t<s.t+depth*.6);
        const join=corner?mid(corner.t,corner.b):s.t;
        put(s.s,at,join,at,rim,(s.s.widthPct??.16)*20);
        // A recessed slider can have two parallel returns beyond its
        // jamb. Follow the outer stroke only if a printed transverse cap
        // joins it to the inner one. Never span a real lateral opening.
        if(!capped&&at>left&&abs(join-end)<3&&external-at>4&&external-at<depth&&rim-end>8){
          const jamb=aw.find(t=>t.b-t.t<2&&abs(t.t-end)<2&&abs(t.l-base.r)<2&&abs(t.r-ax)<3);
          const clear=!access.some(q=>{
            const h=span(q);
            return h.b>end+2&&h.t<rim+1&&h.r>at-1&&h.l<external+1;
          });
          const parallel=offsets.filter(z=>z>at+2&&z<=external+.1&&support(z,end+3,z,rim-3)>38);
          const cap=[-1,-.5,0,.5,1].some(off=>support(at,rim+off,external,rim+off)>36);
          if(jamb&&clear&&cap&&parallel.length&&max(...parallel)>external-1&&
            min(...parallel)<external-1.6&&!aw.some(t=>vertical(t)&&t.t>end-1&&t.b>=rim-1&&abs(t.r-external)<4)){
            const thickness=min(gauge,max(1.6,external-min(...parallel)));
            const outside=external-thickness/2;
            put(jamb.s,base.r,end,external,end,base.s.widthPct?base.s.widthPct*20:3);
            put(s.s,at,end,at,rim,min(gauge,max(1.6,abs(base.r-at)*2)));
            extras.push(line(outside,end,outside,rim,thickness),line(at,rim,external,rim,2));
            capped=true;
          }
        }
        const innerEdge=at<left?far:-x0;
        if(abs(innerEdge-at)>4&&support(innerEdge-1,s.t+2,innerEdge-1,rim)>30)
          extras.push(line(innerEdge,join,innerEdge,rim,1.8),line(at,rim,innerEdge,rim,2));
      }
      const map=<T extends Bar>(array:T[])=>array.filter(t=>!omit.has(t)).map(t=>(replace.get(t)??t) as T);
      if([...replace.values(),...extras].some(t=>!valid(t.a)||!valid(t.b)||length(t)<.5))continue;
      const patches:FixtureFinish[]=[];
      const patch=(finish:FixtureFinish['finish'],l:number,t:number,r:number,b:number)=>{
        if(l<r&&t<b)patches.push({finish,points:box(l,t,r,b),printed:true,localGrid:true});
      };
      const central=sliders.map(span).find(t=>horizontal(t)&&abs(t.r-base.l)<8&&t.t>d.at&&t.b<end);
      const wing=sliders.map(span).find(t=>horizontal(t)&&t.r<left&&abs(t.l-far)<8&&t.b>d.at&&t.b<rim);
      if(!central||!wing||central.l>=central.r||abs(wing.r-central.l)>12)continue;
      const boundary=mid(central.l,wing.r),split=mid(central.r,base.l);
      patch('living',boundary,start,split,central.b);
      patch('living',split,b.at,ax,c.at);
      const westDoors=doors.map(span).filter(t=>horizontal(t)&&t.l>=far&&t.r<boundary&&t.b<roomTop);
      const lobby=westDoors.filter(t=>abs(t.r-boundary)<depth).sort((a,b)=>b.b-a.b)[0];
      const service=lobby&&westDoors.filter(t=>t.b<lobby.t&&t.b>lobby.t-depth*3).sort((a,b)=>b.b-a.b)[0];
      if(service&&lobby)patch('living',far,service.b,boundary,lobby.t);
      patch('bedroom',split,a.at,left,b.at);
      const bedroomDoor=doors.map(span).find(t=>horizontal(t)&&abs(t.r-left)<2&&t.t>c.at&&t.b<m.b);
      const threshold=bedroomDoor?.b??c.at;
      patch('living',split,c.at,left,threshold);
      patch('bedroom',split,threshold,left,d.at);
      patch('terrace',far,wing.b,boundary,rim);
      patch('terrace',boundary,central.b,split,rim);
      patch('terrace',split,end,-x0,rim);
      patch('bedroom',top.l,start,ax,a.at);
      patch('bedroom',split,d.at,ax,end);
      patch('bath',left,a.at,ax,b.at);
      patch('bath',left,c.at,ax,d.at);
      for(const [kind,zones] of [['bedroom',n.bedroomInsets],['kitchen',n.utilityInsets],['bath',n.bathInsets]] as const){
        for(const q of zones??[]){
          if(q.length!==4)continue;
          const f=bounds(q);
          if(f.r>boundary+2||f.l<far-12||f.b>wing.b+2||f.t<start-depth*1.5)continue;
          let west=f.l-1,east=f.r+1;
          if(kind==='bath'){
            const side=aw.find(t=>vertical(t)&&t.t<f.b&&t.b>f.t&&t.r<f.l&&t.l>f.l-5);
            if(side)west=side.r;
            const eastWall=aw.find(t=>vertical(t)&&t.t<=f.b&&t.b>=f.t&&t.l>f.r&&t.r<f.r+4);
            if(eastWall)east=eastWall.l;
          }
          if(kind==='bedroom'){
            const wall=aw.find(t=>vertical(t)&&t.t<=f.t&&t.b>=f.b-2&&abs(t.l-f.r)<6);
            if(wall)east=max(east,wall.l);
            const hall=aw.find(t=>horizontal(t)&&t.r>f.l&&t.l<f.r&&t.b<=f.t&&t.b>f.t-depth*3);
            if(hall&&f.t<0)patch('bedroom',west,hall.b,east,f.t);
          }
          patch(kind,west,f.t-1,east,f.b+1);
        }
      }
      const outline=box(far-12,start-depth*1.5,external+2,rim+2);
      if(!outline.every(valid)||patches.length>100||patches.some(q=>!q.points.every(valid)))continue;
      const rings=footprints.map(ring=>{
        // Straighten only the short raster excursions outside the
        // supported face, keeping the bridge and all inner rings.
        if(ring.length<12||!ring.some(q=>x(q)>external+10&&y(q)>b.at&&y(q)<c.at)||!ring.some(q=>x(q)<left&&x(q)>far&&y(q)>end))return ring;
        const aligned=ring.map(q=>x(q)>ax&&x(q)<external+5&&y(q)>start&&y(q)<rim+(capped?4:0)&&
          (y(q)<b.at||y(q)>c.at)?p(external,y(q)):q);
        return aligned.filter((q,i)=>[q,aligned[(i+1)%ring.length],aligned[(i+ring.length-1)%ring.length]].some(v=>abs(x(v)-external)>.001));
      });
      const lamps=[...n.bedsideLights??[]],stands=n.nightstands??[],tops=[...n.bedsideShelves??[]];
      // Require a compact dark symbol on each of the two prints, with
      // light paper around it. Extend a shelf only along its visible edge.
      const prints=stands.map((q,i)=>({...bounds(q),i})).filter(t=>t.r<ax&&t.r>ax-8&&t.t>d.at&&t.b<end);
      const bedside=beds.map(bounds).find(t=>t.t>d.at&&t.b<end&&t.r>ax-10);
      if(bedside&&prints.length===2&&prints.some(t=>t.b<bedside.t)&&prints.some(t=>t.t>bedside.b)&&
        !lamps.some(q=>q.some(z=>x(z)>left&&y(z)>d.at&&y(z)<end))&&prints.every(t=>{
          const cx=mid(t.l,t.r),cy=mid(t.t,t.b),radius=min(t.r-t.l,t.b-t.t)*.4;
          if(radius<2||radius>8)return false;
          let dark=0,light=0;
          for(let j=0;j<20;j++){
            const angle=j*Math.PI/10,dx=Math.cos(angle)*radius,dy=Math.sin(angle)*radius;
            if(ink(cx+dx*.7,cy+dy*.7)<125)dark++;
            if(ink(cx+dx,cy+dy*1.6)>140)light++;
          }
          return dark>=8&&light>=8;
        })){
        for(const t of prints){
          lamps.push(box(t.l,t.t,t.r,t.b));
          if(t.t<bedside.b)continue;
          let tip=t.b;
          for(let at=t.b+1;at<min(end-3,t.b+3*(t.b-t.t))&&at-tip<=3;at++)
            if([-1,0,1].some(off=>ink(t.l+off,at)<220)&&ink(t.l-3,at)>175)tip=at;
          if(tip-t.b>4)tops.push(stands[t.i].map(z=>y(z)>mid(t.t,t.b)?p(x(z),tip):z).reverse());
        }
      }
      return {...n,bedsideShelves:tops,bedsideLights:lamps,structuralWalls:[...map(walls),...extras],doors:map(doors),openings:map(openings),footprints:rings,
        measuredFloors:{outline,patches}};
    }
  }
  return n;
}
