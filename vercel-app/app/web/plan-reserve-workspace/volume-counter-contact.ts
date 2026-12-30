import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import { insideRoom, type VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const ends=(l:WallTrace)=>[l.a,l.b];
const mid=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const span=(q:Point[],axis:(p:Point)=>number)=>[Math.min(...q.map(axis)),Math.max(...q.map(axis))];
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

// Infer only the stone and its cabinet. Keep the printed bowls, taps,
// handedness and access widths. The wall axes bound the hidden edges,
// so the support still meets a skew wall at both ends at every zoom.
export function counterContact(sheet:SheetPixels,level:VolumeLevel){
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],sinks=level.basins??[],rings=level.footprints??[];
  const fixed=[level.doors,level.passages,level.halls,level.slidingAccess,level.suiteAccess,level.sideAccess,
    level.rails,level.openings,level.sliders,level.thresholds,level.jambs,level.posts,level.panelTracks,
    level.swingPairs].flatMap(a=>a??[]);
  const occupied=[level.baths,level.toilets,level.bidets,level.stairs,level.beds,level.wardrobes,
    level.tables,level.chairs,level.consoles,level.insetCounters,level.serviceCounters,level.bayCabinets,
    level.benches,level.sofas,level.nightstands,level.armchairs].flatMap(a=>a??[]);
  if(!(scale>=.75&&scale<=1.2&&w>0&&h>0&&w*h===pixels.length)||!rings.length||
     !walls.length||walls.length>512||!sinks.length||sinks.length>96||fixed.length>768||
     occupied.length>512||rings.reduce((n,r)=>n+r.length,0)>4096||
     [...occupied,...sinks].some(q=>q.length!==4||!q.every(valid))||
     [...walls,...fixed].some(k=>!valid(k.a)||!valid(k.b)))return {tops:[] as Point[][],walls};
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const bowls=sinks.map((q,i)=>{
    const [a,b,c,d]=q.map(px),depth=Math.hypot(d.x-a.x,d.y-a.y),width=Math.hypot(b.x-a.x,b.y-a.y);
    if(depth<6||depth>11||width<9||width>16||level.basinFaces?.[i]||
       level.insetCounters?.some(top=>insideRoom(mid(q[0],q[2]),top)))return;
    return {q,center:mid(a,c),u:(d.x-a.x)/depth,v:(d.y-a.y)/depth};
  }).filter(b=>!!b);
  const added:Point[][]=[];
  const trimmed=new Map<WallTrace,WallTrace>();
  for(const [index,bowl] of bowls.entries()){
    const {u,v}=bowl;
    const mates=bowls.filter(b=>{
      const dx=b.center.x-bowl.center.x,dy=b.center.y-bowl.center.y,gap=Math.abs(dx*v-dy*u);
      return u*b.u+v*b.v>.997&&gap>16&&gap<27&&Math.abs(dx*u+dy*v)<2;
    });
    if(mates.length>1||mates.length&&bowls.indexOf(mates[0])<index)continue;
    const pair=mates[0],center=pair?mid(bowl.center,pair.center):bowl.center;
    const X=(p:Point)=>(px(p).x-center.x)*u+(px(p).y-center.y)*v;
    const Y=(p:Point)=>(px(p).y-center.y)*u-(px(p).x-center.x)*v;
    const at=(x:number,y:number)=>({x:(center.x+x*u-y*v)*scale*100/w,y:(center.y+x*v+y*u)*scale*100/h});
    const tone=(x:number,y:number)=>{
      const i=Math.floor((center.x+x*u-y*v)*scale),j=Math.floor((center.y+x*v+y*u)*scale);
      if(i<0||j<0||i>=w||j>=h)return 255;
      const k=pixels[j*w+i];
      return ((k&255)+(k>>>8&255)+(k>>>16&255))/3;
    };
    const wells=pair?[bowl.q,pair.q]:[bowl.q];
    const [lo,hi]=span(wells.flat(),Y),[rear,rim]=span(wells.flat(),X);
    const supports=walls.filter(l=>{
      const [x,z]=span(ends(l),X),[a,b]=span(ends(l),Y);
      return a<lo-2&&b>hi+2&&z-x<(b-a)*.06&&z<rear-1&&x>-20;
    });
    if(supports.length!==1)continue;
    const spine=supports[0];
    const back=(y:number)=>X(spine.a)+(X(spine.b)-X(spine.a))*(y-Y(spine.a))/(Y(spine.b)-Y(spine.a));
    const transverse=walls.filter(l=>{
      const [x,z]=span(ends(l),X),[a,b]=span(ends(l),Y);
      return b-a<.08*(z-x)&&x<=back(a)+1.5&&z>=rim-.75;
    });
    const flank=(sign:number)=>transverse.map(line=>{
      const slope=(Y(line.b)-Y(line.a))/(X(line.b)-X(line.a));
      return {line,y:Y(line.a)-slope*X(line.a),slope};
    }).filter(({y})=>y*sign>(sign>0?hi:-lo)+2&&y*sign<(pair?50:28)).sort((a,b)=>(a.y-b.y)*sign)[0];
    const first=flank(-1),last=flank(1);
    if(!first||!last)continue;
    const min=first.y,max=last.y;
    if(min<Math.min(Y(spine.a),Y(spine.b))-2||max>Math.max(Y(spine.a),Y(spine.b))+2)continue;
    // The lip must continue well beyond both ceramic rims, including
    // the space between them, with a clear strip on the aisle side.
    let front=0,best=0;
    for(let x=rim+.15;x<=rim+4;x+=.25){
      let lip=0,clear=0,edge=0;
      for(let j=0;j<48;j++){
        const y=min+2+(max-min-4)*(j+.5)/48;
        if(tone(x,y)<170)lip++;
        if(tone(x+2,y)>178)clear++;
        if(Math.min(tone(back(y),y),tone(back(y)-1,y),tone(back(y)+1,y))<155)edge++;
      }
      const score=lip+clear*.45;
      if(lip>=39&&clear>=27&&edge>=40&&score>=best){best=score;front=x;}
    }
    if(!front)continue;
    // Check both returns over the depth of the counter. Blank space
    // behind a freestanding pedestal must not become fitted casework.
    const corners=[first,last].map(({line,y,slope})=>{
      const x=back(y)/(1-slope*(back(1)-back(0)));
      const limit=Math.min(front,Math.max(X(line.a),X(line.b)));
      let hits=0;
      for(let j=0;j<20;j++){
        const t=x+(limit-x)*(j+.5)/20;
        if([-1.5,-.75,0,.75,1.5].some(d=>tone(t,y+t*slope+d)<160))hits++;
      }
      return {back:at(x,y+x*slope),lip:at(limit,y+limit*slope),hits,limit};
    });
    if(corners.some(c=>c.hits<16||c.limit<rim-.4))continue;
    const top=[corners[0].back,corners[1].back,corners[1].lip,corners[0].lip];
    const inside=(p:Point)=>rings.reduce((ok,r)=>ok!==insideRoom(p,r),false);
    if(!top.every(p=>valid(p)&&inside(mid(p,at(0,0))))||!inside(at(0,0))||
       !wells.every(q=>q.every(p=>insideRoom(mid(p,mid(q[0],q[2])),top))))continue;
    const crosses=(ring:Point[])=>{
      const [x]=span(ring,X),[a,b]=span(ring,Y);
      return x<front-.6&&ring.some(p=>X(p)>back(Y(p))+.7)&&a<max-.8&&b>min+.8;
    };
    if(fixed.some(l=>crosses(ends(l)))||rings.some(r=>r.some((p,i)=>crosses([p,r[(i+1)%r.length]])))||
       [...sinks,...occupied,...added].some(q=>!wells.includes(q)&&crosses(q)))continue;
    const through=walls.filter(l=>l!==spine&&l!==first.line&&l!==last.line&&crosses(ends(l)));
    if(through.length){
      // A shared hatch edge between the tub and the worktop can be
      // mistaken for a wall. It must end freely just beyond the bowls
      // and run back through the same transverse wall as the tub.
      if(through.length!==1||!pair)continue;
      const trace=through[0],x=X(trace.a);
      if(trimmed.has(trace)||Math.abs(x-X(trace.b))>.6||Math.abs(x-rim)>1)continue;
      const [tip,tail]=ends(trace).sort((a,b)=>Math.abs(Y(a))-Math.abs(Y(b)));
      const sign=Math.sign(Y(tip)),flange=sign>0?last:first;
      const stop=flange.y+x*flange.slope;
      const end=Y(tip)*sign,extent=stop*sign;
      if(end<Math.max(-lo,hi)+1||end>Math.max(-lo,hi)+6||Y(tail)*sign<extent+3||
        extent-end<14||extent-end>30||!level.baths?.some(q=>{
          const [a,b]=span(q,p=>sign*Y(p)),[l,r]=span(q,X);
          return l>x+2&&l<x+7&&r-l>25&&a>end+1&&a<end+8&&b<extent&&b>extent-7;
        }))continue;
      const crossesTip=(l:WallTrace)=>{
        const [left,right]=span(ends(l),X),[low,high]=span(ends(l),p=>sign*Y(p));
        return left<x+1&&right>x-1&&low<extent-1&&high>end-1;
      };
      if([...walls,...fixed].some(l=>l!==trace&&l!==flange.line&&crossesTip(l)))continue;
      let edge=0,light=0,stripes=0,wasDark=false;
      for(let j=0;j<40;j++){
        const d=sign*(end+(extent-end)*(j+.5)/40);
        if(tone(x,d)<165)edge++;
        const dark=tone(x-2,d)<158;
        if(!dark&&tone(x-2,d)>195)light++;
        if(dark&&!wasDark)stripes++;
        wasDark=dark;
      }
      if(edge<34||light<18||stripes<3)continue;
      trimmed.set(trace,{a:tail,b:at(x,stop)});
    }
    added.push(top);
  }
  return {tops:added,walls:trimmed.size?walls.map(l=>trimmed.get(l)??l):walls};
}
