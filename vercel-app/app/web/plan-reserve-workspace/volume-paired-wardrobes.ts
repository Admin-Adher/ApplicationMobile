import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const samples=Array.from({length:32},(_,i)=>(i+.5)/32);
const hits=(test:(k:number)=>boolean)=>samples.filter(test).length;
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

// Walk-through dressing between a double vanity and a bedroom. Require
// two independently outlined, hatched fronts with a clear aisle and
// evidence of sliding openings at BOTH ends. Never infer a cupboard from
// just one hatch, nor transfer a measured depth to the opposite side.
export function pairedWardrobes(sheet:SheetPixels,level:VolumeLevel,gate:(l:WallTrace)=>boolean){
  const walls=level.structuralWalls??[],sinks=level.basins??[],beds=level.beds??[];
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  if(!(scale>=.75&&scale<=1.2&&w>0&&h>0&&w*h===pixels.length)||
      walls.length>510||!walls.length||sinks.length<2||!beds.length||level.wardrobes?.length)return;
  const fixed=[level.doors,level.passages,level.halls,level.slidingAccess,level.suiteAccess,level.sideAccess,
    level.posts,level.openings,level.rails,level.thresholds,level.sliders,level.panelTracks].flatMap(a=>a??[]);
  const objects=[beds,sinks,level.baths,level.toilets,level.bidets,level.stairs,level.serviceCounters,
    level.sofas,level.chairs,level.tables,level.insetCounters].flatMap(a=>a??[]);
  if(objects.length>512||fixed.length>512||sinks.length>100||beds.length>100||
    objects.some(r=>r.length!==4||!r.every(valid))||[...fixed,...walls].some(l=>!valid(l?.a)||!valid(l.b)))return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const mid=(q:Point[])=>({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2});
  const vanities=sinks.map(mid),bedCenters=beds.map(mid);
  let probes=0;
  for(const back of walls)for(const start of [back.a,back.b]){
    const a=px(start),b=px(start===back.a?back.b:back.a),len=dist(a,b);
    if(!(len>50&&len<84))continue;
    const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
    const x=(p:Point)=>(px(p).x-a.x)*v-(px(p).y-a.y)*u;
    const y=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
    const point=(s:number,t:number)=>({x:(a.x+s*v+t*u)*100*scale/w,y:(a.y-s*u+t*v)*100*scale/h});
    const near=vanities.filter(p=>x(p)>5&&x(p)<69&&y(p)<-19&&y(p)>-55);
    if(near.length!==2||Math.abs(y(near[0])-y(near[1]))>2)continue;
    const pitch=Math.abs(x(near[0])-x(near[1]));
    if(pitch<16||pitch>27||!bedCenters.some(p=>y(p)>len+25&&y(p)<len+108&&Math.abs(x(p))<85))continue;
    const frame=(line:WallTrace)=>({line,x:Math.min(x(line.a),x(line.b)),X:Math.max(x(line.a),x(line.b)),
      y:Math.min(y(line.a),y(line.b)),Y:Math.max(y(line.a),y(line.b))});
    const all=walls.map(frame),opposite=all.filter(l=>l.x>49&&l.X<72&&l.X-l.x<1.6&&
      Math.abs(l.y)<5&&Math.abs(l.Y-len)<5);
    if(opposite.length!==1)continue;
    const width=opposite[0].x;
    if(near.some(p=>x(p)>width-6)||Math.abs((x(near[0])+x(near[1])-width)/2)>6)continue;
    const cross=all.filter(l=>l.x<=2&&l.X>=width-2&&l.Y-l.y<4);
    const top=cross.filter(l=>Math.abs(l.y)<5),bottom=cross.filter(l=>Math.abs(l.Y-len)<5);
    if(top.length!==1||bottom.length!==1||++probes>24)continue;
    const on=(r:typeof top[number],s:number)=>{
      const {a,b}=r.line,t=(s-x(a))/(x(b)-x(a));
      return {x:a.x+t*(b.x-a.x),y:a.y+t*(b.y-a.y)};
    };
    const t0=y(on(top[0],width/2)),t1=y(on(bottom[0],width/2));
    const first=t0+2.5,last=t1-3.5;
    if(last-first<45||last-first>72)continue;
    const overlaps=(r:typeof top[number])=>r.x<width-1.6&&r.X>1.6&&r.y<t1-3&&r.Y>t0+3;
    if(fixed.map(frame).some(overlaps)||objects.some(q=>q.some(p=>x(p)>1&&x(p)<width-1&&
      y(p)>t0+1&&y(p)<t1-1)))continue;
    const tone=(s:number,t:number)=>{
      const p=point(s,t),i=Math.floor(p.x*w/100),j=Math.floor(p.y*h/100);
      if(i<0||j<0||i>=w||j>=h)return 255;
      const z=pixels[j*w+i];
      return ((z&255)+(z>>>8&255)+(z>>>16&255))/3;
    };
    const row=(k:number)=>first+k*(last-first);
    function front(dir:number){
      let best=0,offset=0;
      for(let d=9;d<=19;d+=.25){
        const s=dir===1?d:width-d;
        const score=hits(k=>tone(s,row(k))<138&&tone(s+dir*2.7,row(k))>188);
        if(score>best){best=score;offset=s;}
      }
      return best>=23?offset:NaN;
    }
    const left=front(1),right=front(-1);
    if(!(right-left>=25&&right-left<=39))continue;
    // The finer front may be a separate run. Keep both backing walls.
    const facing=all.filter(overlaps);
    if(facing.length>2||facing.some(l=>l.X-l.x>1.5||l.y<t0-1||l.Y>t1+1||
      l.Y-l.y<(last-first)*.67||Math.min(Math.abs(l.x-left),Math.abs(l.x-right))>1.4))continue;
    const center=(left+right)/2;
    if(hits(k=>[center-5,center,center+5].every(s=>tone(s,row(k))>190))<23)continue;
    // Find the inner edge of the backing, allowing a recessed track.
    function lining(dir:number){
      const offset=dir>0?0:width;
      for(let i=5;i>=0;i-=.25)
        if(hits(k=>tone(offset+dir*i,row(k))<148)>=25)return offset+dir*i;
      return offset;
    }
    // Sampled at the last dark pixel. Include half of the rear stroke.
    const lo=Math.max(0,lining(1)-.65),hi=Math.min(width,lining(-1)+.65);
    if(left-lo<8||hi-right<8)continue;
    const stripes=(s:number,e:number)=>{
      let best=0;
      for(const slope of [-1.6,1.6,-1,1]){
        let n=0,prev=-10;
        for(let z=first+4;z<last-4;z+=.5){
          if(z-prev<4)continue;
          const ridge=(d:number)=>tone((s+e)/2+d,z+d*slope);
          if([-2,-1,0,1,2].filter(d=>ridge(d)<169).length>=4&&
            [s,e].every(i=>tone((i+(s+e)/2)/2,z+slope*(i-(s+e)/2)/2+2.7)>168)){
            prev=z;n++;
          }
        }
        best=Math.max(best,n);
      }
      return best;
    };
    if(stripes(lo,left)<3||stripes(right,hi)<3)continue;
    // Recover both stops of the track printed with a narrow centre rail,
    // a white channel on either side, and dense surrounding jambs.
    const density=(s:number)=>hits(k=>tone(s,t1-4+6*k)<155);
    const stop=(dir:number)=>{
      for(let d=8;d<15;d+=.25){
        const s=center+dir*d;
        if(density(s)>=29&&density(s-dir*2)<26&&density(s+dir*2)>=24)return s;
      }
      return NaN;
    };
    const l=stop(-1)-.5,r=stop(1)+.5;
    if(!(l>left+1&&r<right-1&&r-l>=18&&r-l<=26))continue;
    if(hits(k=>{
      const s=l+1+(r-l-2)*k;
      return tone(s,t0+.5)<145&&[0,.5,1,1.5].some(z=>tone(s,t0+z)>24);
    })<17)continue;
    if(hits(k=>{
      const s=l+1+(r-l-2)*k;
      return tone(s,t1-1)<125&&Math.max(tone(s,t1-2.5),tone(s,t1+.6))>164&&
        tone(s,t0+.5)<145&&Math.max(tone(s,t0-4),tone(s,t0+4))>185;
    })<17)continue;
    const cuts=new Map<WallTrace,WallTrace[]>();
    const gaps:WallTrace[]=[];
    for(const [j,end] of [top[0],bottom[0]].entries()){
      const shift=j?0:(y(on(bottom[0],width))-y(on(bottom[0],0)))*(last-first)/width;
      const offset=Math.max(-1,Math.min(1,shift));
      const p=on(end,l+offset),q=on(end,r+offset);
      if(!gate({a:p,b:q})||fixed.map(frame).some(f=>f.x<r+2&&f.X>l-2&&
        f.y<y(p)+3&&f.Y>y(p)-3))break;
      const [a,b]=x(end.line.a)<x(end.line.b)?[p,q]:[q,p];
      gaps.push({a,b});
      cuts.set(end.line,[{a:end.line.a,b:a},{a:b,b:end.line.b}]);
    }
    if(gaps.length!==2)continue;
    for(const l of facing)cuts.set(l.line,[]);
    // The strongest vertical stroke can be the inner edge of the
    // backing, not its axis. Look for an independent outer stroke with
    // a light channel between them. Adjust only a through-junction:
    // leave free ends, side branches, openings and shared axes alone.
    const side=opposite[0];
    if(width-hi<1.6&&side.X-width<.6&&[top[0],bottom[0]].every(l=>l.X>width+5)&&
      Math.abs(side.y-t0)<1&&Math.abs(side.Y-t1)<1&&
      ![...all,...fixed.map(frame)].some(l=>l.line!==side.line&&l.line!==top[0].line&&l.line!==bottom[0].line&&
        l.X>width-1&&l.x<width+6&&l.Y>t0-2&&l.y<t1+2)){
      const ink=(d:number)=>hits(k=>tone(width+d,row(k))<160);
      const outer:number[]=[];
      for(let d=3;d<=5;d+=.25)if(ink(d)>=25)outer.push(d);
      const offset=(outer[0]+outer[outer.length-1])/2;
      if(offset>=3.5&&offset<=4.75&&ink(0)>=27&&ink(offset/2)<12&&ink(offset+2)<12){
        const axis=width+Math.round(2*offset)/4;
        const p=on(top[0],axis),q=on(bottom[0],axis);
        cuts.set(side.line,[y(side.line.a)<y(side.line.b)?{a:p,b:q}:{a:q,b:p}]);
      }
    }
    const slope=(y(on(bottom[0],width))-y(on(bottom[0],0)))/width;
    const corner=(s:number,t:number)=>point(s-(t-(first+last)/2)*slope,t+(s-width/2)*slope);
    const panel=(s:number,e:number)=>[corner(s,first),corner(s,last),corner(e,last),corner(e,first)];
    const wardrobes=[panel(left,lo),panel(right,hi)];
    if(wardrobes.some(q=>!q.every(valid)))continue;
    return {walls:walls.flatMap(l=>cuts.get(l)??[l]),wardrobes,gaps};
  }
}
