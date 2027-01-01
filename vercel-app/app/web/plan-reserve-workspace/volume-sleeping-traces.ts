import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Span={a:Point;b:Point;widthPct?:number};
const {abs,min,max,hypot,floor}=Math;

// Work from the actual revision, in mattress coordinates. A label, a
// neighbouring room and a mirrored floor are never sources of dimensions.
export function sleepingTraces(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet;
  if(level.purpose&&level.purpose!=='furniture'||!level.beds?.length||level.beds.length>80||
    !level.structuralWalls?.length||level.structuralWalls.length>900||!level.footprints?.length||
    min(w,h)<200||max(w,h)>4200||pixels.length!==w*h)return level;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const limit=[level.doors,level.passages,level.halls,level.slidingAccess,level.suiteAccess,level.sideAccess,
    level.panelTracks,level.swingPairs,level.rails,level.thresholds,level.posts].flatMap(a=>a??[]);
  if(limit.length>700||[...limit,...level.structuralWalls,...level.openings??[],...level.sliders??[]]
    .some(t=>!valid(t.a)||!valid(t.b)))return level;
  let out=level;
  for(const bed of level.beds){
    if(bed.length!==4||!bed.every(valid))continue;
    const [a,b,c,d]=bed.map(px),ox=(a.x+b.x)/2,oy=(a.y+b.y)/2;
    const u=((c.x+d.x)/2-ox)/43,v=((c.y+d.y)/2-oy)/43,scale=hypot(u,v);
    const half=hypot(a.x-b.x,a.y-b.y)/(2*scale);
    if(!(scale>.68&&scale<3.2&&half>11&&half<24)||abs((b.x-a.x)*u+(b.y-a.y)*v)>scale*scale*2||
      hypot(c.x-b.x-d.x+a.x,c.y-b.y-d.y+a.y)>2*scale)continue;
    const point=(x:number,y:number)=>({x:(ox+x*u-y*v)*100/w,y:(oy+x*v+y*u)*100/h});
    const local=(p:Point)=>{
      const x=p.x*w/100-ox,y=p.y*h/100-oy;
      return {x:(x*u+y*v)/(scale*scale),y:(y*u-x*v)/(scale*scale)};
    };
    const rect=(x:number,y:number,r:number,s:number)=>[point(x,y),point(x,s),point(r,s),point(r,y)];
    const range=(q:Point[])=>{
      const t=q.map(local),X=t.map(p=>p.x),Y=t.map(p=>p.y);
      return {x:min(...X),r:max(...X),y:min(...Y),s:max(...Y)};
    };
    const span=(t:Span)=>({...range([t.a,t.b]),t});
    const hits=(x:number,y:number,r:number,s:number)=>(t:ReturnType<typeof range>)=>
      t.x<r&&t.r>x&&t.y<s&&t.s>y;
    const walls=out.structuralWalls!.map(span);
    const protectedLines=[...limit,...out.sliders??[],...out.openings??[]].map(span);
    const ink=(x:number,y:number)=>{
      const i=floor(ox+x*u-y*v),j=floor(oy+x*v+y*u);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const p=pixels[j*w+i],r=p&255,g=p>>>8&255,b=p>>>16&255;
      return max(r,g,b)-min(r,g,b)>36?0:255-max(r,g,b);
    };
    const best=(l:number,r:number,score:(a:number)=>number,step=.5)=>{
      let at=l,n=-1;
      for(let t=l;t<=r;t+=step){const q=score(t);if(q>n){at=t;n=q}}
      return {at,n};
    };
    // A chair can hide a part of an outline. Sample along all four edges
    // and require a light field on both sides of the actual printed line.
    const edge=(x:number,y:number,r:number,s:number)=>{
      let n=0;
      const dx=x===r?1:0,dy=y===s?1:0;
      for(let i=1;i<=29;i++){
        const a=x+(r-x)*i/30,b=y+(s-y)*i/30;
        const tone=max(ink(a,b),ink(a+.55*dx,b+.55*dy),ink(a-.55*dx,b-.55*dy));
        if(tone>=14&&tone<225&&min(ink(a+dx*2,b+dy*2),ink(a-dx*2,b-dy*2))<20)n++;
      }
      return n;
    };
    const piece=(sign:number)=>{
      const row=(y:number)=>edge(14,sign*y,34,sign*y);
      const near=best(max(19,half+1),half+8,y=>row(y)+.1*(y-half));
      if(near.n<18)return;
      const far=best(near.at+10,84,y=>{
        const n=row(y);
        if(n<16||walls.some(t=>t.x<16&&t.r>32&&t.s-t.y<7&&
          abs((t.s+t.y)/2-sign*y)<(t.r-t.x>150?7:3)))return 0;
        const end=best(32,55,x=>edge(x,sign*(near.at+1),x,sign*(y-1)));
        if(end.n<17)return 0;
        const side=best(7,14,x=>edge(x,sign*(near.at+1),x,sign*(y-1)));
        return side.n>=17?n+end.n+side.n-.06*y:0;
      });
      if(!far.n)return;
      const col=(x:number)=>edge(x,sign*(near.at+1),x,sign*(far.at-1));
      const first=best(7,14,col),last=best(32,55,col);
      const y=min(sign*near.at,sign*far.at),s=max(sign*near.at,sign*far.at);
      if(first.n<18||last.n<17||last.at-first.at<24||edge(first.at+1,sign*far.at,last.at-1,sign*far.at)<15||
         walls.some(hits(first.at+1,y+1,last.at-1,s-1))||protectedLines.some(hits(first.at,y,last.at,s)))return;
      let clean=0;
      for(let i=1;i<=8;i++)for(let j=1;j<=8;j++)if(ink(first.at+(last.at-first.at)*i/9,y+(s-y)*j/9)<30)clean++;
      // Dimension strings and tile grids run through the corners.
      const extended=[y,s].filter(k=>edge(last.at+3,k,last.at+17,k)>20);
      if(extended.length===2||clean<36)return;
      return {x:first.at,r:last.at,y,s};
    };
    const stands=(out.nightstands??[]).map(range);
    const anchored=stands.some(hits(-5,-52,14,-16))&&stands.some(hits(-5,16,14,52));
    if(half>15&&anchored&&!(out.rugs??[]).map(range).some(hits(5,-40,48,40))){
      const p=piece(-1),q=piece(1);
      if(p&&q&&abs(p.x-q.x)<4&&abs(p.r-q.r)<16){
        const mats=[p,q].map(t=>rect(t.x,t.y,t.r,t.s));
        if(mats.every(m=>m.every(valid)))out={...out,rugs:[...out.rugs??[],...mats]};
      }
    }
    // A single large outline may continue beneath the bed and bench.
    // Require the far edge on both sides, beyond the foot of the bed.
    if(anchored&&half>17&&level.purpose==='furniture'&&!(out.rugs??[]).map(range).some(hits(5,-40,48,40))){
      const top=best(-68,-33,y=>edge(10,y,58,y)),bottom=best(34,68,y=>edge(10,y,58,y));
      const end=best(56,68,x=>edge(x,top.at,x,bottom.at));
      const x=best(-1,11,x=>edge(x,top.at,x,-23)+edge(x,23,x,bottom.at));
      const body=rect(x.at,top.at,end.at,bottom.at);
      if(min(top.n,bottom.n,end.n)>=23&&x.n>=36&&body.every(valid)&&
         ![...walls,...protectedLines].some(hits(x.at+1,top.at+1,end.at-1,bottom.at-1))){
        out={...out,rugs:[...out.rugs??[],body]};
      }
    }
    // A fitted bank ends at a backing wall and needs a continuous front
    // and repeating diagonal strokes. A second bed can share this bank.
    const consoles=(out.consoles??[]).map(range);
    if(![...out.wardrobes??[],...out.bayCabinets??[]].map(range).some(hits(62,-10,102,10))&&!consoles.some(hits(52,-12,105,12))&&scale>1.17){
      for(const wall of walls){
        if(wall.x<69||wall.r>110||wall.r-wall.x>2||wall.y> -8||wall.s<8)continue;
        const back=wall.x-(wall.t.widthPct?wall.t.widthPct*w/(200*scale):2);
        const line=(x:number,y:number)=>max(ink(x,y),ink(x-.55,y),ink(x+.55,y));
        const start=best(back-18,back-6,x=>edge(x,-9,x,9));
        if(start.n<24)continue;
        const front=start.at;
        const follow=(sign:number)=>{
          let end=0;
          for(let y=1;y<113&&y-end<4;y++){
            const t=line(front,sign*y);
            if(t>=13&&t<190&&ink(front-2,sign*y)<45)end=y;
          }
          return end;
        };
        let lo=max(-follow(-1),wall.y+1),hi=min(follow(1),wall.s-1);
        for(const t of walls)if(t.x<front+1&&t.r>back-2&&t.s-t.y<2){
          if(t.y>0)hi=min(hi,t.y-1.6);else lo=max(lo,t.s+1.6);
        }
        if(hi-lo<21||[...out.beds??[],...out.bayCabinets??[],...out.wardrobes??[],...out.stairs??[],...out.serviceVoids??[]].map(range).some(hits(front+1,lo+1,back-1,hi-1))||walls.some(t=>t.t!==wall.t&&t.x>front+1&&t.r<back-1&&t.y<hi&&t.s>lo)||protectedLines.some(hits(front,lo,back,hi))||consoles.some(hits(front-1,lo,back+1,hi)))continue;
        let light=0,strokes=0,all=0;
        for(let x=front+1.5;x<back-1.5;x++)for(let y=lo+1;y<hi-1;y++){
          const t=ink(x,y);all++;
          if(t<18)light++;
          if(t>25&&t<155&&max(ink(x+1,y+1),ink(x+1,y-1))>23&&ink(x,y+1.6)<24)strokes++;
        }
        const body=rect(back,lo,front,hi);
        if(strokes<.036*all||light<.5*all||!all||!body.every(valid))continue;
        const owners=out.bedroomOwners;
        out={...out,consoles:[...out.consoles??[],body],...(owners?{bedroomOwners:{...owners,
          consoles:[...owners.consoles,owners.beds[level.beds.indexOf(bed)]??'']}}:{})};
        break;
      }
    }
    // Close only a portion with a multi-line track AND a repeating curtain
    // symbol on the room side. Retain the original jambs on a shared wall.
    const desk=consoles.filter(t=>t.x>50&&t.r<105&&t.s> -5&&t.y<5)
      .sort((a,b)=>a.x-b.x)[0];
    if(!desk||!stands.length)continue;
    const across=walls.filter(t=>t.s-t.y<6&&t.r-t.x>14&&abs(t.y)<=99);
    for(const segment of across){
      let wall=segment;
      const join=segment.r<desk.r-8&&segment.x<=8?across.find(q=>q!==segment&&
        abs(q.x-segment.r)<3&&abs(q.y-segment.y)<3&&abs(q.s-segment.s)<3&&q.r>=desk.r-8):undefined;
      if(join)wall={...segment,r:join.r};
      if(wall.s-wall.y>6||wall.x>8||wall.r<desk.r-8||abs(wall.y)<24||abs(wall.y)>99)continue;
      const sign=Math.sign(wall.y),left=max(0,wall.x+2),right=min(desk.r,wall.r-2);
      if(right-left<54||protectedLines.some(hits(left,wall.y-9,right,wall.s+9)))continue;
      const A=local(wall.t.a),B=local(wall.t.b);
      const yAt=(x:number)=>A.y+(B.y-A.y)*(x-A.x)/(B.x-A.x);
      const tone=(x:number,t:number)=>ink(x,yAt(x)-sign*t);
      const density=(t:number)=>{
        let n=0;
        for(let i=1;i<=38;i++)if(tone(left+(right-left)*i/39,t)>127)n++;
        return n;
      };
      const rail=best(-4,4,density);
      const bands:number[]=[];
      for(let z=-7;z<=8;z+=.5)if(density(z)>=30)bands.push(z);
      if(rail.n<33||bands.length<6)continue;
      const folds=(start:number)=>{
        const score=(t:number)=>{
          let state=0,transitions=0,light=0,dark=0;
          for(let x=start;x<start+20;x+=.5){
            const k=tone(x,t);
            if(k>106){dark++;if(state===1)transitions++;state=-1}
            if(k<54){light++;if(state===-1)transitions++;state=1}
          }
          return min(transitions,light,dark);
        };
        return best(bands[bands.length-1]+1,bands[bands.length-1]+8,score);
      };
      const one=folds(left+2),two=folds(right-22);
      const clear=best(bands[bands.length-1]+1,bands[bands.length-1]+8,t=>{
        let count=0;
        for(let x=left+25;x<right-25;x++)if(tone(x,t)<55)count++;
        return count;
      }).n;
      const depth=bands[bands.length-1]-bands[0];
      if(max(one.n,two.n)<6||min(one.n,two.n)<3&&max(one.n,two.n)<9||clear<(right-left-50)*.56||depth<2.5||depth>13)continue;
      const at=(x:number)=>point(x,yAt(x));
      const strip=[at(left),at(right)];
      if(!strip.every(valid)||[...out.wardrobes??[],...out.bayCabinets??[],...out.beds??[],...out.stairs??[],
        ...out.serviceVoids??[]].map(range).some(hits(left+2,wall.y-1,right-2,wall.s+1)))continue;
      const adjacent=walls.filter(t=>t!==segment&&t!==join&&t.r-t.x>20&&hits(left+3,wall.y-(join?6:4),right-3,wall.s+(join?6:4))(t));
      if(adjacent.length&&adjacent.some(t=>t.s-t.y>14||abs(t.y-wall.y)>12||abs(t.s-wall.s)>12))continue;
      if(walls.some(t=>t.x<left+20&&t.r>right-20&&t.s-t.y<7&&abs(t.y)>half&&abs(t.y)<abs(wall.y)-14&&Math.sign(t.y)===sign))continue;
      const pieces:Span[]=[];
      if(left>wall.x+.1)pieces.push({...wall.t,a:at(wall.x),b:strip[0]});
      if(wall.r>right+.1)pieces.push({...wall.t,a:strip[1],b:at(wall.r)});
      const cuts=new Map<Span,Span[]>([[wall.t,pieces]]);
      if(join)cuts.set(join.t,[]);
      for(const q of adjacent){
        const p=local(q.t.a),z=local(q.t.b);
        const pos=(x:number)=>point(x,p.y+(z.y-p.y)*(x-p.x)/(z.x-p.x));
        const remain:Span[]=[];
        if(q.x<left-1)remain.push({...q.t,a:pos(q.x),b:pos(left)});
        if(q.r>right+1)remain.push({...q.t,a:pos(right),b:pos(q.r)});
        cuts.set(q.t,remain);
      }
      out={...out,structuralWalls:out.structuralWalls!.flatMap(t=>cuts.get(t)??[t]),
        openings:[...out.openings??[],{a:strip[0],b:strip[1],glassPct:min(.94,max(3,depth)*100*scale/w)}]};
      break;
    }

  }
  return out;
}
