import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

const {abs,min,max,hypot,floor}=Math;
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const quad=(q:Point[])=>q.length===4&&q.every(valid);

// Resolve the lining after the final bedside layout. Intermediate pads
// describe gaps, not separate pieces of furniture. Only combine them
// where a fine printed edge continues behind the bed AND the stands.
export function sharedBack(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet;
  const {beds,nightstands,bedsideLights,fittedBacks}=level;
  if(level.purpose||level.cover||!beds?.length||!nightstands?.length||!bedsideLights?.length||
    !fittedBacks?.length||!level.structuralWalls?.length||min(w,h)<400||max(w,h)>4200||w*h!==pixels.length||
    [beds,nightstands,bedsideLights,level.bedsideShelves??[],level.headboardBackings??[]].some(g=>g.length>100||!g.every(quad))||
    fittedBacks.length>100||fittedBacks.some(t=>!quad(t.panel))||level.structuralWalls.length>900)return level;
  const bars=[level.doors,level.sliders,level.openings,level.passages,level.halls,level.slidingAccess,
    level.sideAccess,level.suiteAccess,level.panelTracks,level.swingPairs,level.thresholds,level.rails].flatMap(a=>a??[]);
  if(bars.length>650||[...level.structuralWalls,...bars].some(t=>!valid(t.a)||!valid(t.b)))return level;
  const out=beds.slice(),stands=nightstands.slice(),tops=level.bedsideShelves?.slice();
  const drop=new Set<typeof fittedBacks[number]>(),add:typeof fittedBacks=[];
  const sy=2000*h/w;
  for(const pad of fittedBacks){
    if(drop.has(pad))continue;
    const [a,b]=pad.panel,dx=(b.x-a.x)*20,dy=(b.y-a.y)*sy/100,len=hypot(dx,dy);
    if(len<24||len>90)continue;
    const u=dx/len,v=dy/len,cx=(a.x+b.x)*10,cy=(a.y+b.y)*sy/200;
    const side=Math.sign((pad.panel[3].x*20-cx)*v-(pad.panel[3].y*sy/100-cy)*u);
    if(!side)continue;
    const X=(p:Point)=>((p.x*20-cx)*v-(p.y*sy/100-cy)*u)*side;
    const Y=(p:Point)=>(p.x*20-cx)*u+(p.y*sy/100-cy)*v;
    const point=(x:number,y:number)=>({x:(cx+v*x*side+u*y)/20,y:(cy-u*x*side+v*y)*100/sy});
    const range=(q:Point[],i:number)=>{
      const x=q.map(X),y=q.map(Y);
      return {i,l:min(...x),r:max(...x),lo:min(...y),hi:max(...y)};
    };
    const close=(t:ReturnType<typeof range>)=>t.l>=-2&&t.l<7&&t.r>6&&t.hi> -85&&t.lo<85;
    const group=beds.map(range).filter(t=>close(t)&&t.r>32&&t.r<65&&abs(X(beds[t.i][0])-X(beds[t.i][1]))<1.6&&X(beds[t.i][0])<7);
    if(group.length<1||group.length>2||!group.some(t=>abs(t.hi+t.lo)<2&&abs(t.hi-t.lo-len)<2))continue;
    const lamps=bedsideLights.map(range);
    const pair=nightstands.map(range).filter(t=>close(t)&&t.r<23&&t.hi-t.lo<44);
    if(pair.length<2||pair.length>group.length+1||pair.some(t=>!lamps.some(s=>
      s.l>=-2&&s.r<23&&(s.lo+s.hi)/2>t.lo&&(s.lo+s.hi)/2<t.hi)))continue;
    const run=[...pair,...group].sort((a,b)=>a.lo-b.lo);
    if(run.some(t=>t.hi-t.lo<6)||run.some((t,i)=>i&&(t.lo-run[i-1].hi>9||t.lo-run[i-1].hi< -3)))continue;
    const shelves=(tops??[]).map(range).filter(t=>close(t)&&t.r<23&&t.lo<run[run.length-1].hi&&t.hi>run[0].lo);
    const all=[...run,...shelves];
    let lo=min(...all.map(t=>t.lo)),hi=max(...all.map(t=>t.hi));
    if(hi-lo<54||hi-lo>150)continue;
    const pieces=fittedBacks.filter(t=>{const s=range(t.panel,0);
      return !drop.has(t)&&abs(s.l)<1.6&&s.r<8&&s.lo>=lo-4&&s.hi<=hi+4;});
    if(pieces.length<2||!pieces.includes(pad))continue;
    const crosses=({a,b}:{a:Point;b:Point})=>min(Y(a),Y(b))<hi&&max(Y(a),Y(b))>lo&&min(X(a),X(b))<6&&max(X(a),X(b))>-1.6;
    if(bars.some(crosses)||level.structuralWalls.some(t=>crosses(t)&&abs(X(t.a)-X(t.b))>2)||
      level.headboardBackings?.some(q=>{const t=range(q,0);return t.l<6&&t.r>-2&&t.hi>lo&&t.lo<hi;}))continue;
    // Prefer the final wall face when a later partition pass refined it.
    let rear=0;
    for(const t of level.structuralWalls){
      if(!t.widthPct||min(Y(t.a),Y(t.b))>lo+1||max(Y(t.a),Y(t.b))<hi-1||abs(X(t.a)-X(t.b))>1.3)continue;
      const x=(X(t.a)+X(t.b))/2+t.widthPct*10;
      if(abs(x)<1.5){rear=x;break;}
    }
    const ink=(x:number,y:number)=>{
      const p=point(x,y),i=floor(p.x*w/100),j=floor(p.y*h/100);
      if(i<0||j<0||i>=w||j>=h)return 255;
      const c=pixels[j*w+i],r=c&255,g=c>>>8&255,b=c>>>16&255;
      return max(r,g,b)-min(r,g,b)>36?255:max(r,g,b);
    };
    // A subpixel double stroke cannot resolve the thickness exactly.
    // Estimate a narrow strip relative to the measured bed lengths.
    const depth=min(1.35,max(.9,group.reduce((n,t)=>n+t.r-t.l,0)*.025/group.length));
    const front=rear+depth;
    const outlined=(y:number)=>[-.65,0,.65].some(d=>{const z=ink(front+d,y);return z>=65&&z<236;});
    let hits=0,clear=0;
    for(let i=0;i<80;i++){
      const y=lo+(hi-lo)*(i+.5)/80;
      if(outlined(y))hits++;
      if(ink(front+6,y)>198)clear++;
    }
    if(hits<60||clear<32)continue;
    const extend=(y:number,sign:number)=>{
      let last=0;
      for(let j=1;j<=13&&j-last<=2;j++){
        const s=y+j*sign;
        if(ink(front+3,s)<120||bars.some(t=>min(Y(t.a),Y(t.b))<=s&&max(Y(t.a),Y(t.b))>=s&&
          min(X(t.a),X(t.b))<5&&max(X(t.a),X(t.b))>-2))break;
        if(outlined(s)&&ink(front+3,s)>192)last=j;
      }
      return y+sign*last;
    };
    if(pair.length===2||run[0].hi-run[0].lo>18)lo=extend(lo,-1);
    if(pair.length===2||run[run.length-1].hi-run[run.length-1].lo>18)hi=extend(hi,1);
    const panel=[point(rear,lo),point(rear,hi),point(front,hi),point(front,lo)];
    if(!quad(panel)||bars.some(crosses)||level.structuralWalls.some(t=>crosses(t)&&abs(X(t.a)-X(t.b))>2))continue;
    const fit=(q:Point[])=>q.map(p=>X(p)<6?point(front,Y(p)):p);
    const items=[...group.map(t=>beds[t.i]),...pair.map(t=>nightstands[t.i]),...shelves.map(t=>tops![t.i])];
    if(items.some(q=>q.filter(p=>X(p)<6).length!==2||!quad(fit(q)))||
      group.some(t=>X(beds[t.i][1])>=6))continue;
    for(const t of group)out[t.i]=fit(beds[t.i]);
    for(const t of pair){
      // A subpixel overrun at the shared corner must not put a
      // nightstand inside the mattress. Leave the lamp in place.
      const left=max(t.lo,...group.filter(b=>b.lo<t.lo).map(b=>b.hi));
      const right=min(t.hi,...group.filter(b=>b.hi>t.hi).map(b=>b.lo));
      stands[t.i]=fit(nightstands[t.i]).map(p=>point(X(p),max(left,min(right,Y(p)))));
    }
    for(const t of shelves)tops![t.i]=fit(tops![t.i]);
    pieces.forEach(t=>drop.add(t));
    add.push({panel,body:out[group[0].i]});
  }
  return add.length?{...level,beds:out,nightstands:stands,...(tops?{bedsideShelves:tops}:{}),
    fittedBacks:[...fittedBacks.filter(t=>!drop.has(t)),...add]}:level;
}
