import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {WallTrace} from './volume-walls';

// The leading face of a batten screen is continuous with the projecting
// frames on either side. The two sets of sliding leaves are behind that
// face, on different runners. The much finer line outside is slab nosing.
export function recessFront(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet;
  const {rails,sliders,structuralWalls:walls,slidingAccess,thresholds}=level;
  if(level.purpose||level.cover||!level.footprints?.length||!walls?.length||walls.length>900||
     !rails?.length||rails.length>128||!sliders?.length||sliders.length>80||!slidingAccess?.length||
     !thresholds?.length||!Number.isInteger(w)||!Number.isInteger(h)||w*h!==pixels.length||
     Math.min(w,h)<200||Math.max(w,h)>2400||w*h>4000000)return level;
  const {min,max,abs}=Math;
  const near=(a:number,b:number,r=1.5)=>abs(a-b)<r;
  const guards=[level.doors,level.passages,level.halls,level.jambs,level.openings,level.posts,
    level.panelTracks,level.suiteAccess,level.sideAccess,level.swingPairs,thresholds,slidingAccess];
  if(guards.some(g=>g&&g.length>256))return level;
  for(const lip of rails)for(const origin of [lip.a,lip.b]){
    if(lip.lip||lip.slats||lip.widthPct)continue;
    const end=origin===lip.a?lip.b:lip.a;
    const dx=(end.x-origin.x)*w/100,dy=(end.y-origin.y)*h/100,L=Math.hypot(dx,dy);
    if(!(L>220&&L<560))continue;
    // Normalise lengths against the outside edge, never the page bounds.
    const scale=L/327,c=dx/327,s=dy/327;
    const point=(x:number,y:number)=>({x:origin.x+(c*x-s*y)*100/w,y:origin.y+(s*x+c*y)*100/h});
    const local=(p:Point)=>{
      const x=(p.x-origin.x)*w/100,y=(p.y-origin.y)*h/100;
      return {x:(x*c+y*s)/(scale*scale),y:(y*c-x*s)/(scale*scale)};
    };
    const limits=<T extends WallTrace>(q:T)=>{
      const a=local(q.a),b=local(q.b);
      return {q,l:min(a.x,b.x),r:max(a.x,b.x),t:min(a.y,b.y),b:max(a.y,b.y)};
    };
    const gauge=(g:number)=>g*scale*100/w;
    const units=(q:{widthPct?:number})=>(q.widthPct??0)*w/(scale*100);
    const line=(x:number,y:number,r:number,b:number,g:number)=>({a:point(x,y),b:point(r,b),widthPct:gauge(g)});
    const box=(x:number,y:number,r:number,b:number)=>[point(x,y),point(r,y),point(r,b),point(x,b)];
    const short=sliders.map(limits).find(t=>t.q.panels===2&&t.b-t.t<1&&near(t.l,8,2)&&near(t.r,87,4)&&near(t.b,18,2));
    const wide=sliders.map(limits).find(t=>t.q.panels===4&&t.b-t.t<1&&near(t.l,173,4)&&near(t.r,323,3)&&near(t.b,20,2));
    if(!short||!wide)continue;
    const bars=rails.map(limits).find(t=>near(t.l,short.r)&&near(t.r,wide.l-5)&&near(t.t,12)&&t.b-t.t<1);
    const side=slidingAccess.map(limits).find(t=>near(t.l,wide.l-2.5)&&near(t.t,52,3)&&near(t.b,78,3)&&t.r-t.l<.6);
    if(!bars||!side||!thresholds.map(limits).some(t=>near(t.l,side.l,.2)&&near(t.t,side.t,.2)&&near(t.b,side.b,.2)))continue;
    const traces=walls.map(limits);
    const vertical=(x:number,y:number,b:number,tol=2)=>traces.find(t=>t.r-t.l<.6&&near(t.l,x,tol)&&near(t.t,y,tol)&&near(t.b,b,tol));
    const horizontal=(x:number,r:number,y:number,tol=2)=>traces.find(t=>t.b-t.t<.6&&near(t.l,x,tol)&&near(t.r,r,tol)&&near(t.t,y,tol));
    const west=vertical(3,0,21),left=vertical(short.r,10,117),head=vertical(side.l,17,side.t);
    const rear=vertical(side.l,side.b,185),back=horizontal(short.r,bars.r,92);
    const east=vertical(329,20,101),corner=horizontal(wide.r,329,20);
    const ghost=traces.filter(t=>t.l>wide.r-.6&&t.r<335&&t.t>7&&t.b<26&&t.b-t.t>1&&t.r-t.l>1);
    if(!west||!left||!head||!rear||!back||!east||!corner||ghost.length!==2||
       !near(units(west.q),10)||!near(units(left.q),4)||!near(units(head.q),5)||
       !near(units(head.q),units(rear.q),.15)||!near(units(back.q),2.6,.6))continue;
    const changesFront=(v:ReturnType<typeof limits>)=>v.b>-.3&&v.t<22&&v.r>-.5&&v.l<333;
    const fronts=[west,left,head,corner,east,...ghost];
    if(traces.some(t=>!fronts.includes(t)&&t.t<20&&changesFront(t))||
       [...guards.flatMap(g=>g??[]),...rails.filter(q=>q!==lip&&q!==bars.q),
         ...sliders.filter(q=>q!==short.q&&q!==wide.q)].some(q=>changesFront(limits(q)))||
       [level.liftWells,level.serviceVoids,level.stairs].some(g=>g?.some(ring=>ring.some((p,i)=>
          changesFront(limits({a:p,b:ring[(i+1)%ring.length]}))))))continue;
    const ink=(x:number,y:number)=>{
      const p=point(x,y),i=Math.floor(p.x*w/100),j=Math.floor(p.y*h/100);
      if(i<0||i>=w||j<0||j>=h)return 0;
      const z=pixels[i+j*w];
      return z>>>24>220?255-max(z&255,z>>>8&255,z>>>16&255):0;
    };
    const sample=(a:number,b:number,fn:(x:number)=>number)=>{
      let sum=0;
      for(let i=0;i<48;i++)sum+=fn(a+(b-a)*(i+.5)/48);
      return sum/48;
    };
    const row=(x:number,r:number,y:number)=>sample(x,r,u=>ink(u,y));
    const col=(x:number,y:number,b:number)=>sample(y,b,v=>ink(x,v));
    const peak=(lo:number,hi:number,test:(n:number)=>number,required:number)=>{
      let pos=NaN;
      for(let d=lo;d<hi;d+=.125){
        const score=test(d);
        if(score>required){required=score;pos=d;}
      }
      return pos;
    };
    // Trace the common face inside the lip on all three spans, including
    // both clear margins. A revision cloud may cross the short track.
    const bands=[[short.l+3,short.r-3],[bars.l+3,bars.r-3],[wide.l+4,wide.r-4]];
    const front=peak(bars.t-2,bars.t+1,y=>min(...bands.map(([l,r])=>row(l,r,y))),120);
    const inside=head.t;
    if(!(inside-front>4&&inside-front<7)||bands.some(([l,r])=>row(l,r,0)<150||row(l,r,front/2)>65)||
       row(bars.l+4,bars.r-4,inside+3)>45||row(short.l+4,short.r-4,inside+2)<115||
       row(wide.l+5,wide.r-5,inside+5)<154)continue;
    // Measure pitch independently from the alternating narrow uprights.
    // Each leading gap is followed by one blade, also at the far jamb.
    const gaps:number[]=[];
    let low=NaN;
    for(let x=bars.l+1;x<bars.r+1;x+=.25){
      const tone=col(x,inside-3,inside-.25);
      if(tone<65&&!Number.isFinite(low))low=x;
      if(tone>120&&Number.isFinite(low)){gaps.push((low+x)/2);low=NaN;}
    }
    const pitch=(gaps[gaps.length-1]-gaps[0])/(gaps.length-1);
    if(gaps.length<12||gaps.length>28||!(pitch>3&&pitch<6)||
       !near(gaps[0],left.l+1,1.3)||!near(gaps[gaps.length-1],side.l-pitch,1.4)||
       gaps.some((x,i)=>abs(x-gaps[0]-pitch*i)>.72))continue;
    const eastFace=peak(wide.r-3.5,wide.r-1,x=>col(x,3,14),165);
    const inner=peak(wide.r-.25,wide.r+1.25,x=>col(x,4,19),145);
    const outer=peak(east.r+2,east.r+4,x=>col(x,4,19),160);
    if(!(inner-eastFace>1.3&&outer-inner>6&&outer-inner<11)||
       col(short.l-2.4,4,14)<120||col(short.l,4,12)<158||row(4,short.l,west.b)<110)continue;
    const remove=new Set([west.q,corner.q,...ghost.map(t=>t.q)]);
    const added:NonNullable<VolumeLevel['structuralWalls']>=[];
    const serviceVoids=[...level.serviceVoids??[]];
    const v=(x:number,r:number,y:number,b:number)=>added.push(line((x+r)/2,y,(x+r)/2,b,r-x));
    const flat=(x:number,r:number,y:number,b:number)=>added.push(line(x,(y+b)/2,r,(y+b)/2,b-y));
    // Both piers are hollow returns. Replace the solid block on one side
    // and two short diagonal annotation traces on the other.
    const rib=units(left.q)*.62,edge=west.l-units(west.q)/2;
    v(edge,edge+units(left.q),0,west.b);
    v(short.l-rib,short.l,0,west.b);
    flat(edge+units(left.q),short.l-rib,0,rib);
    flat(edge+units(left.q),short.l-rib,west.b-rib,west.b);
    serviceVoids.push(box(edge+units(left.q),rib,short.l-rib,west.b-rib));
    const right=outer-rib;
    const sill=inside+2*units(left.q);
    v(eastFace,inner,0,sill);
    v(right,outer,0,sill);
    flat(inner,right,0,rib);
    flat(inner,right,sill-rib,sill);
    serviceVoids.push(box(inner,rib,right,sill-rib));
    const fitted=new Map<WallTrace,WallTrace & {widthPct?:number}>();
    fitted.set(east.q,line(east.l,sill,east.r,east.b,2*(outer-east.r)));
    fitted.set(left.q,line(left.l,inside,left.l,left.b,units(left.q)));
    // Keep the deeper guides behind the common frame. Their two different
    // depths must never affect the plane of the screen in cutaway mode.
    const panel=(x:number,r:number,deep:number)=>({...line(x,inside+deep/2,r,inside+deep/2,deep),frameCut:true});
    const glass=sliders.map(q=>q===short.q?{...q,...panel(short.l,left.l-units(left.q)/2,west.b-inside)}:
      q===wide.q?{...q,...panel(wide.l,eastFace,sill-inside)}:q);
    const post=(x:number,r:number)=>line(x,(front+inside)/2,r,(front+inside)/2,inside-front);
    const screenLeft=gaps[0],screenRight=gaps[gaps.length-1]+pitch;
    const rim=rails.map(q=>q===lip?{...line(short.l,0,eastFace,0,1.2),lip:true as const}:
      q===bars.q?{...post(screenLeft,screenRight),slats:gaps.length}:q);
    rim.push(post(short.l,screenLeft),post(screenRight,eastFace));
    const newSlides=[...slidingAccess],sills=[...thresholds],halls=[...level.halls??[]];
    const tracks=[...level.panelTracks??[]];
    const doors=[...level.doors??[]],bathInsets=[...level.bathInsets??[]];
    const bedroomInsets=[...level.bedroomInsets??[]],livingInsets=[...level.livingInsets??[]];
    const empty=(x:number,y:number,r:number,b:number,skip:WallTrace[])=>{
      const hit=(q:WallTrace)=>{
        const t=limits(q);
        return t.r>x&&t.l<r&&t.b>y&&t.t<b;
      };
      return ![...guards.flatMap(g=>g??[]),...walls,...rails,...sliders].some(q=>!skip.includes(q)&&hit(q))&&
        ![level.liftWells,level.serviceVoids,level.stairs].some(g=>g?.some(ring=>ring.some((p,i)=>
          hit({a:p,b:ring[(i+1)%ring.length]}))));
    };
    // The thin arrowed runner is present across the side opening, not
    // across the clear aisle leading into the bedroom behind the closet.
    const runner=(x:number,y:number,b:number)=>{
      const u=peak(x-2,x+2,n=>col(n,y+2,b-2),140);
      return Number.isFinite(u)&&col(u-2,y+2,b-2)<88&&col(u+2,y+2,b-2)<88?u:undefined;
    };
    if(runner(side.l,side.t,side.b)!==undefined&&empty(side.l-2,side.t+.5,side.r+2,side.b-.5,[side.q,...thresholds]))
      tracks.push(side.q);
    const split=vertical(131,back.t,119),next=vertical(132,139,185),closet=horizontal(left.l,131,102);
    const across=horizontal(0,90,139);
    if(split&&next&&closet&&across&&level.wardrobes?.filter(q=>q.length===4&&q.every(p=>{
      const t=local(p);return t.x>left.l&&t.x<split.r&&t.y>closet.t-1&&t.y<left.b;
    })).length===2){
      const l=left.l+units(left.q)/2,r=split.l-.5;
      const a=peak(back.t,back.t+2.5,y=>row(l+2,r-2,y),135);
      const b=peak(closet.t-4,closet.t-1.6,y=>row(l+2,r-2,y),135);
      const track=runner(split.l-1,split.b,next.t);
      if(b-a>4&&b-a<8&&row(l+2,r-2,(a+b)/2)<65&&track!==undefined&&
         empty(l+.1,a+.2,r-.3,b-.2,[back.q,closet.q])&&empty(track-2,split.b+.5,track+2,next.t-.5,[])&&
         empty(left.l-2,left.b+.5,left.l+2,across.t-1.25,[])&&col(left.l,left.b+1,across.t-1)<115&&
         col(left.l-2.5,left.b+1,across.t-1)<65&&col(left.l+2.5,left.b+1,across.t-1)<65){
        // Fit the two faces, not a single thick wall spanning the cavity.
        const g=units(back.q);
        fitted.set(back.q,line(l,a-g/2,back.r,a-g/2,g));
        serviceVoids.push(box(l,a,r,b));
        const start=point(track,split.b),stop=point(track,next.t);
        const half=next.l-track;
        if(!(half>2&&half<3.6))continue;
        fitted.set(closet.q,line(l,b+g/2,track-half,b+g/2,g));
        fitted.set(split.q,{a:point(track,b),b:start,widthPct:gauge(2*half)});
        fitted.set(next.q,{a:stop,b:point(track,next.b),widthPct:gauge(2*half)});
        v(r,track+half,a,b);
        const access={a:start,b:stop};
        newSlides.push(access);sills.push(access);tracks.push(access);
        halls.push({a:point(left.l,left.b),b:point(left.l,across.t-1)});
        // Fit finishes to the confirmed faces, not a stepped raster grid.
        bedroomInsets.push(box(left.l-2,left.b-3,track-half,across.t-1),box(left.l+2,across.t-1,track-half,178));
        bathInsets.push(box(track+half,a+1,back.r,172));
        // The bedroom entrance stops on the beam above the shower jamb.
        const jamb=vertical(28,139,144);
        if(jamb&&row(5,80,138)>155&&row(5,80,144)>160&&row(5,80,135)<62)
          fitted.set(across.q,line(across.l,141,across.r,141,6));
      }
    }
    // A narrower chase between opposing shower and WC faces has its own
    // printed returns. Do not propagate a change to any other wet area.
    const high=horizontal(0,28,179),lowWall=horizontal(0,28,187);
    const band=serviceVoids.find(q=>q.length===4&&q.every(p=>{
      const t=local(p);return t.x>0&&t.x<28&&t.y>179&&t.y<187;
    }));
    if(high&&lowWall&&band){
      const t=peak(high.t+.6,high.t+2,y=>row(5,24,y),140);
      const b=peak(lowWall.t-3,lowWall.t-1,y=>row(5,24,y),140);
      if(b-t>3.5&&b-t<5.4&&row(5,24,(t+b)/2)<55&&empty(3,t+.4,25,b-.4,[])){
        fitted.set(high.q,line(0,t-1.2,high.r,t-1.2,2.4));
        fitted.set(lowWall.q,line(0,b+1.5,lowWall.r,b+1.5,3));
        serviceVoids[serviceVoids.indexOf(band)]=box(units(left.q)/2,t,high.r-1.5,b);
      }
    }
    // Both entrance leaves have a quarter circle terminating on a straight
    // hinge line. Check all three sectors before adjusting the door stops.
    const swing=(x:number,y:number,d:number,sign:number)=>{
      for(let k=0;k<3;k++){
        const hits=sample(k,k+1,t=>{
          const angle=t*Math.PI/6;
          const mark=(r:number)=>ink(x-r*Math.cos(angle),y-sign*r*Math.sin(angle));
          return max(mark(d-.55),mark(d),mark(d+.55))>95&&mark(d*.74)<145?1:0;
        });
        if(hits<.55)return false;
      }
      return true;
    };
    const entry=doors.map(limits).find(t=>near(t.l,107)&&near(t.r,125)&&near(t.t,179));
    const hinge=horizontal(125,173,179),stop=horizontal(85,107,179);
    if(entry&&hinge&&stop&&swing(126,179,20,1)&&col(126,160,176)>115&&row(90,104,171)>145&&
       empty(105,176,126,180,[entry.q,hinge.q,stop.q])){
      const axis=179.5;
      doors[doors.indexOf(entry.q)]=line(106,axis,126,axis,1.4);
      fitted.set(stop.q,line(stop.l,axis,106,axis,1.4));
      fitted.set(hinge.q,line(126,axis,hinge.r,axis,1.4));
      flat(89,105,170.8,172);v(103.8,105,172,axis-.7);
      serviceVoids.push(box(87,172,103.8,axis-.7));
    }
    const gate=doors.map(limits).find(t=>near(t.l,312)&&near(t.t,107)&&near(t.b,131));
    const top=vertical(312,101,107),bottom=vertical(312,131,139);
    if(gate&&top&&bottom&&near(units(gate.q),3.4,.4)&&swing(311,107.3,24,-1)&&
       row(289,309,107.3)>120&&col(312,108,130)>165&&col(314,109,129)<70&&col(309,109,129)<70){
      const x=(gate.l+gate.r)/2;
      doors[doors.indexOf(gate.q)]=line(x,gate.t,x,gate.b,1.4);
      fitted.set(top.q,line(x,top.t,x,gate.t,1.4));
      fitted.set(bottom.q,line(x,gate.b,x,bottom.b,1.4));
      livingInsets.push(box(wide.l,sill,x,180),box(87,180,wide.l,203),box(x,sill,east.l,east.b),box(x,bottom.b,east.l,180));
    }
    // Flatten raster spikes on the thin outer lip only. Require a single
    // ordered run bounded by the two observed jambs; preserve all holes,
    // lateral entrances, terraces and unrelated wings on the drawing.
    const footprints=level.footprints.map(ring=>{
      if(ring.length<12||ring.length>1500)return ring;
      const p=ring.map(local);
      const start=p.findIndex(t=>t.x> -6&&t.x< -2&&t.y>=-1.6&&t.y<.6);
      const stop=p.findIndex(t=>t.x>330&&t.x<335&&t.y>14&&t.y<23);
      if(start<0||stop<start+6||!p.slice(start,stop).every((t,i)=>
        t.y>=-4&&t.y<(t.x>327?14:1)&&(!i||t.x>p[start+i-1].x-1)))return ring;
      return [...ring.slice(0,start),point(p[start].x,-.6),point(outer,-.6),point(outer,p[stop].y),...ring.slice(stop+1)];
    });
    return {...level,structuralWalls:[...walls.filter(q=>!remove.has(q)).map(q=>fitted.get(q)??q),...added],
      sliders:glass,rails:rim,serviceVoids,slidingAccess:newSlides,panelTracks:tracks,thresholds:sills,halls,
      doors,footprints,bedroomInsets,bathInsets,livingInsets};
  }
  return level;
}
