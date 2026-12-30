import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';
import { insideRoom } from './volume-geometry';

type Fixtures={baths:Point[][];basins:Point[][];toilets:Point[][]};

// Resolve only short strokes belonging to a measured symbol. Never split,
// move or extend any segment, including the divider between back-to-back sinks.
export function fixtureWalls(sheet:SheetPixels,walls:WallTrace[],fixtures:Fixtures,footprints:Point[][]):WallTrace[]{
  const {pixels,width:w,height:h}=sheet;
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const symbols=[...fixtures.baths,...fixtures.basins];
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<32||Math.max(w,h)>2400||
    w*h>4_000_000||w*h!==pixels.length||walls.length>512||!footprints.length||
    footprints.length>128||footprints.reduce((n,r)=>n+r.length,0)>4096||
    footprints.some(r=>r.length<3||!r.every(valid))||!symbols.length||symbols.length>200||
    symbols.some(q=>q.length!==4||!q.every(valid))||walls.some(l=>!valid(l.a)||!valid(l.b)))return walls;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const tone=(x:number,y:number)=>{
    if(x<0||x>=w||y<0||y>=h)return 255;
    const c=pixels[Math.floor(y)*w+Math.floor(x)];
    return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  const supported=(x:number,y:number)=>{
    const point={x:x*100/w,y:y*100/h};
    return footprints.reduce((hit,r)=>hit!==insideRoom(point,r),false);
  };
  function frame(a:Point,b:Point){
    const len=Math.hypot(b.x-a.x,b.y-a.y),u=(b.x-a.x)/(len||1),v=(b.y-a.y)/(len||1);
    const along=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const across=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    const at=(t:number,d:number)=>tone(a.x+t*u-d*v,a.y+t*v+d*u);
    return {a,b,len,u,v,along,across,at};
  }
  const lines=walls.map(l=>frame(px(l.a),px(l.b)));
  const fixture=(q:Point[])=>{
    const [a,b,c,d]=q.map(px);
    const mid={x:(a.x+c.x)/2,y:(a.y+c.y)/2};
    const axis=frame(a,d),width=Math.hypot(a.x-b.x,a.y-b.y);
    return {...axis,mid,width,ink:(t:number,n:number)=>axis.at(t+axis.along(mid),n+axis.across(mid))};
  };
  const baths=fixtures.baths.map(fixture),basins=fixtures.basins.map(fixture);
  type Trace=ReturnType<typeof frame>;
  function tub(line:Trace){
    return baths.some(({mid,width,len,u,v,ink})=>{
      const t=line.along(mid),d=Math.abs(line.across(mid));
      if(len<24||len>56||width<10||width>24||Math.abs(line.u*v-line.v*u)>.07||
        line.len<.58*len||line.len>1.2*len||Math.abs(t-line.len/2)>.12*len||
        d<.32*width||d>.505*width)return false;
      // The centre must still be a clear well interrupted by a drain.
      // Both shoulders must be drawn independently of the wall candidate.
      let clear=0,left=0,right=0,transitions=0,light=false;
      for(let j=-10;j<=10;j++){
        const s=j*len*.024;
        const bright=ink(s,0)>185;
        if(bright)clear++;
        if(light!==bright)transitions++;
        light=bright;
        if([.4,.45,.5,.55].some(k=>ink(s,k*width)<155))left++;
        if([.4,.45,.5,.55].some(k=>ink(s,-k*width)<155))right++;
      }
      if(left<17||right<17||clear<9||![-1,0,1].some(t=>ink(t,0)<150))return false;
      // Only a hatched surround can justify a line extending past both ends.
      return line.len<=len*.9||transitions>=6;
    });
  }
  function vanity(line:Trace){
    const adjacent=basins.filter(({mid,width,len,u,v,ink})=>{
      const t=line.along(mid);
      if(len<6||len>12||width<9||width>16||Math.abs(line.u*v-line.v*u)>.08||
        Math.abs(line.across(mid))>width*.54||Math.min(Math.abs(t),Math.abs(t-line.len))>len*.82)return false;
      // The drain separates two clear pockets in the original bowl.
      return ink(0,0)<135&&[-1,1].every(sign=>[.17,.25].some(k=>ink(0,k*width*sign)>150));
    });
    if(adjacent.length!==2)return false;
    const [a,b]=adjacent;
    const gap=line.along(a.mid)-line.along(b.mid);
    if(a.u*b.u+a.v*b.v>-.98||Math.abs(gap)<line.len*.55||gap*(a.u*line.u+a.v*line.v)<=0)return false;
    // A bridge inferred across blank paper does not prove a counter.
    let inked=0;
    for(let i=0;i<20;i++)if([-1,0,1].some(k=>line.at((i+.5)*line.len/20,k)<145))inked++;
    if(inked<17)return false;
    // The opposing basins must be backed by the same, longer divider.
    return lines.some(other=>other.len>line.len*1.6&&Math.abs(line.u*other.u+line.v*other.v)<.1&&
      other.across(a.mid)*other.across(b.mid)<0&&[a,b].every(p=>
        Math.abs(other.across(p.mid))>p.len*.6&&other.along(p.mid)>p.width&&other.along(p.mid)<other.len-p.width));
  }
  // Two inset bowls can contribute a front edge and a pair of short
  // cross strokes. Require both wells, a hatched worktop and a separate
  // continuous backing wall. An isolated outline is not enough.
  const counter=new Set<Trace>();
  const wells=basins.filter(({len,width,ink})=>{
    if(len<7||len>10||width<10||width>14||ink(0,0)>135)return false;
    return [-1,1].every(s=>[-1,0,1].every(k=>
      ink(k*len*.2,s*width*.24)>175&&ink(k*len*.2,s*width*.5)<145&&
      ink(s*len*.5,k*width*.23)<145));
  });
  let budget=100;
  for(let i=0;i<wells.length;i++)for(const b of wells.slice(i+1)){
    const a=wells[i],{len,width}=a;
    if(a.u*b.u+a.v*b.v<.998||Math.abs(width-b.width)>1||Math.abs(len-b.len)>1)continue;
    const x=(p:Point)=>a.along(p)-a.along(a.mid);
    const sign=Math.sign(a.across(b.mid)-a.across(a.mid));
    const y=(p:Point)=>sign*(a.across(p)-a.across(a.mid));
    const gap=y(b.mid),mid=gap/2;
    if(Math.abs(x(b.mid))>1||gap<width*1.5||gap>width*2.15||gap-width<8)continue;
    if(--budget<0)return walls;
    const ink=(t:number,d:number)=>a.ink(t,sign*d);
    // Two short, parallel diagonal strokes, with light between them.
    const hatched=[-1,1].some(slope=>{
      const positions:number[]=[];
      for(let t=-4;t<=4;t++){
        let hits=0,light=0;
        for(let j=-2;j<=2;j++){
          const v=t+j*slope;
          if(ink(v,mid+j)<155)hits++;
          if(ink(v-2,mid+j)>175&&ink(v+2,mid+j)>175)light++;
        }
        if(hits>=4&&light>=3)positions.push(t);
      }
      return positions.some(t=>positions.some(z=>z-t>=4&&z-t<=7));
    });
    if(!hatched)continue;
    const back=lines.filter(l=>Math.abs(x(l.a)-x(l.b))<2&&x(l.a)<-len&&x(l.a)>-len*2.4&&
      Math.min(y(l.a),y(l.b))< -width&&Math.max(y(l.a),y(l.b))>gap+width&&l.len>gap*3);
    if(back.length!==1)continue;
    const axis=x(back[0].a);
    let solid=0;
    for(let k=0;k<32;k++){
      const d=(gap+2*width)*k/31-width;
      if([-1,0,1].every(j=>ink(axis+j,d)<155))solid++;
    }
    if(solid<29)continue;
    const fronts=lines.filter(l=>Math.abs(x(l.a)-x(l.b))<1&&x(l.a)>len*.48&&x(l.a)<len*.8&&
      Math.abs((y(l.a)+y(l.b))/2-mid)<1.5&&l.len>gap+width*1.5&&l.len<gap+width*2);
    if(fronts.length!==1)continue;
    const front=fronts[0],lip=x(front.a);
    // The thin printed edge may continue. Both heavier front strokes must
    // stop on each side before the surrounding partitions.
    let face=0;
    for(let k=1;k<24;k++){
      const d=mid+front.len*(k/24-.5);
      if([0,1,2].every(j=>ink(lip+j,d)<150))face++;
    }
    if(face<20||![-1,1].every(s=>[2,3,4,5].filter(k=>{
      const d=mid+s*(front.len/2+k);
      return ink(lip,d)<155&&ink(lip+1,d)>155&&ink(lip+2,d)>155;
    }).length>=3))continue;
    for(const center of [0,gap]){
      const pair=[-1,1].map(s=>lines.filter(l=>{
        const near=Math.max(x(l.a),x(l.b)),far=Math.min(x(l.a),x(l.b));
        if(Math.abs(near-lip)>2.5||far>axis||far<axis-len||Math.abs(y(l.a)-y(l.b))>.9||
           Math.abs(y(l.a)-center-s*width/2)>1.2)return false;
        let blank=0,beyond=0;
        for(let j=1;j<=9;j++){
          if(ink(Math.max(near,lip+2)+j,y(l.a))>165)blank++;
          if(ink(far-j,y(l.a))>165)beyond++;
        }
        return blank>=7&&beyond>=4;
      }));
      if(pair.some(group=>group.length!==1))continue;
      const group=[front,...pair.flat()];
      // Protect any joined axis, narrow floor void or incoming return.
      if(group.some(line=>{
        const overlaps=(p:Point,q:Point)=>Math.min(line.along(p),line.along(q))<line.len+2&&
          Math.max(line.along(p),line.along(q))> -2&&Math.min(line.across(p),line.across(q))<2&&
          Math.max(line.across(p),line.across(q))> -2;
        return footprints.some(r=>r.some((p,k)=>overlaps(px(p),px(r[(k+1)%r.length]))))||
          lines.some(l=>l!==back[0]&&!group.includes(l)&&overlaps(l.a,l.b)&&
            !(line===front&&Math.abs(y(l.a)-y(l.b))<1&&
              Math.abs(Math.abs(y(l.a)-(gap-center))-width/2)<1.2&&vanity(l)));
      }))continue;
      for(const line of group)counter.add(line);
    }
  }
  return walls.filter((_,i)=>{
    const line=lines[i],{len,a,u,v,at}=line;
    if(len<14||len>48||(!counter.has(line)&&!tub(line)&&!vanity(line)))return true;
    // Keep perimeter and courtyard edges, joined axes and any stroke
    // continuing in the raster beyond the short symbol on either side.
    for(const t of [0,len*.25,len/2,len*.75,len])for(const d of [-3,3])
      if(!supported(a.x+u*t-v*d,a.y+v*t+u*d))return true;
    if(counter.has(line))return false;
    for(const side of [-1,1]){
      let dark=0,dense=0;
      for(let j=1;j<=9;j++){
        const t=side===1?len+j:-j;
        if(at(t,0)<135){
          dark++;
          if(Math.min(at(t,1),at(t,-1))<135)dense++;
        }
      }
      if(dark>=8||dense>=7)return true;
    }
    return lines.some(other=>other!==line&&Math.abs(other.u*v-other.v*u)<.07&&
      Math.abs(line.across(other.a))<2&&Math.abs(line.across(other.b))<2&&
      Math.min(line.along(other.a),line.along(other.b))<=len+4&&
      Math.max(line.along(other.a),line.along(other.b))>=-4);
  });
}

// A short divider may fall below the structural wall length threshold.
// Look only between a toilet and two aligned basins backed by one wall.
// Require two dark faces, a light core and a printed end cap. The single
// line of a swinging door beyond this cap must never extend the divider.
export function bathroomReturns(sheet:SheetPixels,walls:WallTrace[],fixtures:Fixtures,footprints:Point[][]):WallTrace[]{
  const {pixels,width:w,height:h}=sheet;
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const all=[...fixtures.toilets,...fixtures.basins,...fixtures.baths];
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<32||Math.max(w,h)>2400||
    w*h>4_000_000||w*h!==pixels.length||walls.length>=512||!footprints.length||
    footprints.length>128||footprints.reduce((n,r)=>n+r.length,0)>4096||
    footprints.some(r=>r.length<3||!r.every(valid))||!fixtures.toilets.length||fixtures.basins.length<2||
    all.length>300||all.some(q=>q.length!==4||!q.every(valid))||walls.some(l=>!valid(l.a)||!valid(l.b)))return walls;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const pct=(p:Point)=>({x:p.x*100/w,y:p.y*100/h});
  const marks=all.map(q=>{
    const [a,,,d]=q.map(px),mid=px({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2});
    const len=Math.hypot(d.x-a.x,d.y-a.y);
    return {mid,len,u:(d.x-a.x)/len,v:(d.y-a.y)/len,quad:q.map(px)};
  });
  const result=walls.slice();
  let budget=180;
  for(const wall of walls){
    const a=px(wall.a),b=px(wall.b),length=Math.hypot(b.x-a.x,b.y-a.y);
    if(length<60)continue;
    const u=(b.x-a.x)/length,v=(b.y-a.y)/length;
    const along=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const across=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    const at=(t:number,d:number)=>({x:a.x+t*u-d*v,y:a.y+t*v+d*u});
    function tone(t:number,d:number){
      const {x,y}=at(t,d);
      if(x<0||y<0||x>=w||y>=h)return 255;
      const c=pixels[Math.floor(y)*w+Math.floor(x)];
      return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    }
    const aligned=marks.map(({mid,len,u:x,v:y})=>({t:along(mid),d:across(mid),len,dot:u*y-v*x}));
    const basins=aligned.slice(fixtures.toilets.length,fixtures.toilets.length+fixtures.basins.length);
    for(const wc of aligned.slice(0,fixtures.toilets.length)){
      const sign=Math.sign(wc.d);
      if(wc.len<8||wc.len>18||Math.abs(wc.d)<6||Math.abs(wc.d)>18||wc.dot*sign<.97||wc.t<5||wc.t>length-5)continue;
      const sinks=basins.filter(p=>p.len>=6&&p.len<=12&&p.dot*sign>.97&&Math.abs(p.d-wc.d)<5&&p.t>=6&&p.t<=length-6);
      for(const sink of sinks){
        const span=Math.abs(sink.t-wc.t),dir=Math.sign(sink.t-wc.t);
        if(span<34||span>70||!sinks.some(p=>(p.t-sink.t)*dir>=15&&(p.t-sink.t)*dir<=30&&Math.abs(p.d-sink.d)<3))continue;
        if(--budget<0)return walls;
        const mid=(wc.t+sink.t)/2;
        let best:{t:number;end:number;score:number}|undefined;
        for(let t=Math.ceil(mid-7);t<=mid+7;t++){
          const ink=(off:number,d:number)=>tone(t+off,d*sign);
          const pair=(d:number)=>Math.min(ink(-2,d),ink(-1,d))<125&&Math.min(ink(2,d),ink(1,d))<125;
          if(![0,1,2,3].some(d=>pair(d)))continue;
          let light=0,end=0,miss=0,solid=0;
          for(let d=5;d<=42;d++){
            if(!pair(d)){if(++miss>1)break;continue;}
            if(ink(0,d)>155)light++;
            solid++;end=d;miss=0;
          }
          if(end<19||end>38||solid<(end-4)*.88||light<solid*.48||
             ![end,end-1,end-2].some(d=>pair(d)&&ink(0,d)<100))continue;
          let clear=0;
          for(let d=end+2;d<=end+10;d++){
            const profile=[-2,-1,0,1,2].map(n=>ink(n,d));
            if(profile.filter(c=>c<150).length<=2&&!pair(d))clear++;
          }
          if(clear<8)continue;
          const score=light+solid-Math.abs(t-mid)*.2;
          if(!best||score>best.score)best={t,end,score};
        }
        if(!best)continue;
        const {t,end}=best;
        const overlaps=(ps:Point[])=>{
          const ts=ps.map(along),ds=ps.map(p=>across(p)*sign);
          return Math.min(...ts)<t+3&&Math.max(...ts)>t-3&&Math.min(...ds)<end+3&&Math.max(...ds)>3;
        };
        if(result.some(l=>overlaps([px(l.a),px(l.b)]))||marks.some(m=>overlaps(m.quad)))continue;
        // The backing wall itself may coincide with the outer slab edge.
        // Check both sides from just inside it through the clear passage.
        const inside=Array.from({length:end+7},(_,i)=>i+2).every(d=>[-3,0,3].every(off=>{
          const p=pct(at(t+off,sign*d));
          return footprints.reduce((hit,r)=>hit!==insideRoom(p,r),false);
        }));
        if(!inside)continue;
        result.push({a:pct(at(t,0)),b:pct(at(t,(end-1)*sign))});
        if(result.length>=512||result.length-walls.length>=32)return result;
      }
    }
  }
  return result.length===walls.length?walls:result;
}
