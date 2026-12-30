import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { WallTrace } from './volume-walls';
import { entranceSpans } from './volume-entrance';
import { pairedSwings } from './volume-door-pairs';

const arc=Array.from({length:24},(_,j)=>{
  const angle=.13+1.31*j/23;
  return {sin:Math.sin(angle),cos:Math.cos(angle)};
});

// Normalize the scan to the PDF reader's longest side. Only short swing
// symbols with a return, a leaf and a solid or dashed arc qualify.
// These are image-relative bounds, never a physical width measurement.
function findSwing(sheet:SheetPixels,wall:WallTrace,gap:boolean,corner=false,paired=true):{lo:number;hi:number}[]{
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const x=wall.a.x*w/100,y=wall.a.y*h/100;
  const dx=wall.b.x*w/100-x,dy=wall.b.y*h/100-y,L=Math.hypot(dx,dy)/scale;
  if(scale<.75||scale>1.2||pixels.length!==w*h||!Number.isFinite(L)||L<16||L>2900)return [];
  const u=dx/L,v=dy/L;
  function ink(t:number,d:number){
    const p=Math.floor(x+t*u-d*v),q=Math.floor(y+t*v+d*u);
    if(p<0||p>=w||q<0||q>=h)return 0;
    const c=pixels[q*w+p];
    return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  }
  const pairs=corner||!paired?[]:pairedSwings(L,ink,gap);
  const spans=pairs.slice();
  for(const s of [-1,1]){
    // Sample to either side of the stroke to tolerate a subpixel shift
    // in the PDF raster or a slightly different JPEG decoder.
    const marks:number[]=[];
    // The smaller endpoint in a gap is at most 11, and the longest
    // opening has 30 samples. Keep one neighbour for the run test.
    const stop=gap?Math.min(L,43):L;
    for(let i=1;i<stop;i++){
      if(gap&&i>11&&!marks.length)break;
      let hits=0;
      // A corner candidate uses only the first and last three pixels.
      // Keep one neighbour for the run boundary test.
      if(corner&&Math.min(i,L-i)>4)continue;
      for(let j=3;j<=10;j++){
        const d=s*j;
        if(ink(i,d)>100||ink(i-.55,d)>100||ink(i+.55,d)>100)hits++;
        if(hits>=6||hits+10-j<6)break;
      }
      if(hits>=6)marks.push(i);
    }
    const jambs=marks.filter((t,i)=>marks[i+1]!==t+1||marks[i-1]!==t-1);
    // A leaf parked against a return can hide its own tip. Restrict
    // this case to an end of the trace with a return on the other side.
    const tips=corner?jambs.filter(t=>Math.min(t,L-t)<=3):jambs;
    if(!tips.length)continue;
    const stops=corner?[]:jambs;
    if(corner)for(let i=1;i<L;i++){
      if(Math.min(i,L-i)>33)continue;
      let hits=0;
      for(let j=3;j<=16;j++){
        if(ink(i,-s*j)>115)hits++;
        if(hits>=12||hits+16-j<12)break;
      }
      if(hits>=12)stops.push(i);
    }
    let trials=0;
    for(let i=0;i<tips.length;i++)for(let j=corner?0:Math.max(0,i-32);j<(corner?stops.length:Math.min(i+33,stops.length));j++){
      const a=tips[i],b=stops[j];
      const size=Math.abs(b-a),dir=Math.sign(b-a);
      if(size<16||size>30||(gap&&Math.abs(Math.min(a,b)-6)>5))continue;
      if(++trials>256)return select(pairs);
      if(corner&&(Math.min(b,L-b)<5||!stops.includes(b+dir)||stops.includes(b-dir)))continue;
      // Check contrast inside the sweep, plus continuity of the closed leaf.
      // Stop only after more failures than the original acceptance
      // thresholds allow. A gap requires no extra sill evidence.
      const minClear=corner?34:29,minSill=corner?9:gap?0:7;
      let clear=0,threshold=0;
      for(let i=1;i<=9;i++){
        const t=a+dir*size*i/10;
        if(minSill){
          if(ink(t,0)>135||ink(t,1.3)>135||ink(t,-1.3)>135)threshold++;
          if(threshold+9-i<minSill)break;
        }
        for(let j=1;j<=4;j++)if(ink(t,s*(2+j*size*.115))<55)clear++;
        if(clear+4*(9-i)<minClear)break;
      }
      if(clear<minClear||threshold<minSill)continue;
      // A leaf parked at a jamb can reflect a swing into the solid
      // partition behind its hinge. Veto only the filled side, where
      // one thick core continues beyond the span and the other side
      // of the jamb is an actual clear opening.
      if(!gap&&Math.min(a,b,L-a,L-b)<=3){
        const left=Math.min(a,b)<L-Math.max(a,b);
        const start=left?Math.min(a,b):Math.max(a,b);
        const step=left?1:-1;
        let solid=false;
        for(let d=-5;d<=1&&!solid;d++){
          let clear=0,heavy=0;
          for(let j=1;j<=9;j++){
            const t=step*size*j/10;
            if(ink(start-t,d+2)<70)clear++;
            if([0,1,3,4].every(k=>ink(start+t,d+k)>95))heavy++;
          }
          solid=heavy===9&&clear>=8&&[0,1,3,4].every(k=>ink(start+step*(size+5),d+k)>95);
        }
        if(solid)continue;
      }
      // Dense hatching on the reverse side suggests a cupboard or stair
      // annotation against a solid partition rather than a passage.
      let back=0;
      for(let d=3;d<=15&&back<=14;d+=2)for(let k=1;k<=11;k++)
        if(ink(a+dir*size*k/12,-s*d)>100)back++;
      if(back>14)continue;
      // The end of an arc can itself look like a short return. Require
      // an independent straight segment on a fixed perpendicular line.
      let supported=false;
      if(!corner)for(const dt of [-1,0,1,2*dir,3*dir,4*dir]){
        let marks=0;
        for(let j=3;j<=11;j++)if(ink(b+dt,j*s)>112)marks++;
        if(marks>=6){supported=true;break;}
      }
      // The opposite end of the opening may meet a straight, filled
      // partition instead of a transverse return. Check for additional
      // thickness outside the symbol, independent of the thin sill.
      if(!corner&&!supported){
        let jamb=0;
        for(let i=2;i<=5;i++){
          let dark=0;
          for(let d=-5;d<=5;d++)if(ink(b+dir*i,d)>130)dark++;
          if(dark>=5)jamb++;
        }
        if(jamb<3)continue;
      }
      for(const dt of [-1,0,1]){
        const hinge=a+dt,opening=Math.abs(b-hinge);
        let leaf=0,tip=0,contrast=0;
        for(let j=3;j<opening-1;j++){
          const d=s*j;
          if(ink(hinge,d)<95&&ink(hinge+.8,d)<95&&ink(hinge-.8,d)<95)continue;
          leaf++;
          if(ink(hinge+dir*3,d)<60)contrast++;
          if(j>=opening*.7)tip++;
        }
        if(leaf<(opening-4)*.8||tip<2||contrast<opening*(corner ? .7 : .43))continue;
        // Check a thin quarter-circle in angular sectors. A leaf touching
        // the adjacent wall needs stronger evidence from a continuous arc.
        for(const z of [-2,-1,0,1,2])for(const correction of [-1,0,1]){
          const radius=opening+correction;
          let end=0,isolated=0;
          for(let j=0;j<5;j++){
            if(ink(hinge,s*(z+radius+2+j))<72)end++;
            const d=s*(z+radius-2-j);
            if(ink(hinge-3*dir,d)<74&&ink(hinge+3*dir,d)<74)isolated++;
          }
          if(corner?end>1:end<4)continue;

          let hits=0,dark=0,gaps=0,groups=0,active=false;
          const bins=[0,0,0];
          for(let j=0;j<24;j++){
            const c=dir*arc[j].sin,d=s*arc[j].cos;
            const at=(dr:number)=>ink(hinge+c*(radius+dr),s*z+d*(radius+dr));
            const peak=Math.max(at(-.67),at(0),at(.67));
            const hit=peak>90&&at(-2.25)<80&&at(2.25)<80;
            if(peak<60)gaps++;
            if(hit){hits++;bins[Math.floor(j/8)]++;if(!active)groups++;if(peak>127)dark++;}
            active=hit;
            // Each admissible swing needs evidence in both initial
            // sectors. Do not sample the tail of an impossible arc.
            if(j===7&&bins[0]<(corner?3:2)||j===15&&bins[1]<3)break;
          }
          const continuous=hits>=16&&bins[0]>=5&&bins[1]>=5&&bins[2]>=3;
          const dashed=hits>=9&&gaps>=3&&groups>=2&&bins[0]>=2&&bins[1]>=3;
          if(corner){
            if(hits<12||dark<10||groups<3||gaps<6||Math.min(...bins)<3)continue;
          }else if(dark<4||(!continuous&&!dashed)||isolated<4&&(!continuous||hits<18))continue;
          const score=hits+dark+leaf*.3+contrast*.2-Math.abs(correction);
          spans.push({lo:Math.min(a,b)/L,hi:Math.max(a,b)/L,score});
        }
      }
    }
  }
  return select(spans);
}

function select(spans:{lo:number;hi:number;score:number}[]){
  const selected:{lo:number;hi:number}[]=[];
  for(const {lo,hi} of spans.sort((a,b)=>b.score-a.score)){
    if(!selected.some(r=>lo<r.hi&&r.lo<hi))selected.push({lo,hi});
  }
  return selected.sort((a,b)=>a.lo-b.lo);
}

export function doorSpans(sheet:SheetPixels,wall:WallTrace){
  const spans=findSwing(sheet,wall,false);
  return entranceSpans(sheet,wall,spans.length?spans:findSwing(sheet,wall,false,true));
}

// Search outwards from wall ends. These symbols label existing gaps only.
// They never authorize a wall cut, even if a nearby line obscures a gap.
export function openDoors(sheet:SheetPixels,walls:WallTrace[]):WallTrace[]{
  const {width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  if(walls.length>512||!scale)return [];
  const out:(WallTrace & {score:number})[]=[];
  const recesses:typeof out=[];
  const sameGap=(a:WallTrace,b:WallTrace)=>Math.hypot((a.a.x+a.b.x-b.a.x-b.b.x)*w/200,
    (a.a.y+a.b.y-b.a.y-b.b.y)*h/200)<8.5*scale;
  const px=(p:WallTrace['a'])=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const visible=(p:WallTrace['a'])=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const lines=walls.map(({a,b})=>({a:px(a),b:px(b)}));
  const ends=lines.flatMap(({a,b})=>[a,b]);
  let budget=120,wideBudget=48;
  for(const {a,b} of lines)for(const rev of [false,true]){
    const length=Math.hypot(a.x-b.x,a.y-b.y);
    if(!(length>7))continue;
    const origin=rev?a:b;
    const u=(rev?-1:1)*(b.x-a.x)/length,v=(rev?-1:1)*(b.y-a.y)/length;
    const at=(t:number,d=0)=>({x:(origin.x+u*t-d*v)*100*scale/w,y:(origin.y+v*t+d*u)*100*scale/h});
    const along=(p:typeof a)=>(p.x-origin.x)*u+(p.y-origin.y)*v;
    const across=(p:typeof a)=>(p.y-origin.y)*u-(p.x-origin.x)*v;
    const samples=findSwing(sheet,{a:at(-6),b:at(39)},true);
    let recessed=false;
    // Opposite faces of thick walls can place both ends off the sill.
    // Probe only a real gap with a second traced end. Two parallel
    // readings must agree and the final threshold stripe must be visible.
    const offset=!samples.length;
    const stops=!offset||budget>0?ends.filter(p=>Math.abs(across(p))<=12&&along(p)>=12&&along(p)<=36):[];
    if(offset&&stops.length){
      budget--;
      const refs:{lo:number;hi:number;hits:number}[]=[];
      for(const z of [-3,3,-4,4,-5,5,-6,6]){
        const matches=findSwing(sheet,{a:at(-6,z),b:at(39,z)},true,false,false);
        for(const {lo,hi} of matches){
          if(!stops.some(p=>Math.abs(along(p)-(hi*45-6))<5))continue;
          const ref=refs.find(r=>Math.max(Math.abs(r.lo-lo),Math.abs(r.hi-hi))*45<=2);
          if(ref)ref.hits++;
          else refs.push({lo,hi,hits:1});
        }
      }
      const winner=refs.sort((a,b)=>b.hits-a.hits)[0];
      if(winner&&winner.hits>=2)samples.push(winner);
      // A recessed entry can be narrower than the distance between its
      // flanking walls. Inspect only clear gaps with two long returns.
      // This labels an existing opening and never subtracts a wall.
      if(!samples.length&&wideBudget>0){
        const offsets=stops.filter(p=>along(p)>=26&&Math.abs(across(p))<=5);
        const flanked=(side:number,t:number)=>lines.some(({a,b})=>
          Math.max(Math.abs(along(a)-t),Math.abs(along(b)-t))<3&&
          Math.abs(Math.min(side*across(a),side*across(b)))<7&&
          Math.max(side*across(a),side*across(b))>=28);
        for(const side of [-1,1]){
          if(!offsets.some(p=>flanked(side,along(p)))||!flanked(side,0))continue;
          wideBudget--;
          const readings:{lo:number;hi:number}[]=[];
          for(const d of [4,5,6]){
            const cuts=entranceSpans(sheet,{a:at(-6,d*side),b:at(39,d*side)},[]);
            if(cuts.length!==1)continue;
            const {lo,hi}=cuts[0],start=lo*45-6,end=hi*45-6;
            if(start<1||start>7||!offsets.some(p=>along(p)-end>=1&&along(p)-end<=7&&flanked(side,along(p))))continue;
            readings.push({lo,hi});
          }
          const first=readings[0];
          if(readings.length>=2&&readings.every(r=>Math.max(Math.abs(r.lo-first.lo),Math.abs(r.hi-first.hi))*45<=1.5))
            samples.push(first);
        }
        if(samples.length>1)continue;
        recessed=samples.length===1;
      }
    }
    for(const {lo,hi} of samples){
      const start=lo*45-6,end=hi*45-6;
      // The return may be traced along either face of a thick partition.
      // Prefer a distinct threshold stripe if it crosses the whole gap.
      let shift=0,best=0;
      for(let d=-8;d<=8;d++){
        let n=0;
        for(let i=1;i<=11;i++){
          const p=at(start+(end-start)*i/12,d);
          if(!visible(p))continue;
          const c=sheet.pixels[Math.floor(p.y*h/100)*w+Math.floor(p.x*w/100)];
          if(((c&255)+(c>>>8&255)+(c>>>16&255))<3*145)n++;
        }
        const score=n-Math.abs(d)*.12;
        if(n>=9&&score>best){best=score;shift=d;}
      }
      const facing=stops.filter(p=>Math.abs(along(p)-end)<5);
      if(recessed&&lines.some(({a,b})=>Math.max(along(a),along(b))>start+1&&Math.min(along(a),along(b))<end-1&&
        Math.min(across(a),across(b))<shift+4&&Math.max(across(a),across(b))>shift-4))continue;
      if(offset&&(!best||!facing.some(p=>Math.abs(across(p)-shift)<=7)))continue;
      // Two displaced ends and no common sill leave competing positions.
      if(!best&&facing.length&&facing.every(p=>Math.abs(across(p))>6))continue;
      const door={a:at(start,shift),b:at(end,shift)};
      if(!visible(door.a)||!visible(door.b))continue;
      if(lines.some(({a,b})=>{
        const x=along(a),y=along(b);
        return Math.max(Math.abs(across(a)-shift),Math.abs(across(b)-shift))<4&&
          Math.min(end,Math.max(x,y))-Math.max(start,Math.min(x,y))>(end-start)*.25;
      }))continue;
      const score=best+(end-start)*.1;
      const target=recessed?recesses:out;
      const duplicate=target.findIndex(d=>sameGap(d,door));
      if(duplicate<0)target.push({...door,score});
      else if(target[duplicate].score<score)target[duplicate]={...door,score};
      if(out.length===64)return out.map(({a,b})=>({a,b}));
    }
  }
  // Keep the normal detector's order and coordinates on repeated readings.
  for(const gap of recesses){
    if(out.length>=64)break;
    if(!out.some(d=>sameGap(d,gap)))out.push(gap);
  }
  return out.map(({a,b})=>({a,b}));
}

// The clear span of a swing may stop short of the wall axes. Join its
// frame to existing returns only where the drawing supports the short
// reveal. These are display details, never walls or wider thresholds.
export function passageJambs(sheet:SheetPixels,passages:WallTrace[],walls:WallTrace[]):WallTrace[]{
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const result:WallTrace[]=[];
  if(!passages.length||passages.length>64||walls.length>512||scale<.75||scale>1.2||pixels.length!==w*h)return result;
  const px=(p:WallTrace['a'])=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const lines=walls.map(({a,b})=>({a:px(a),b:px(b)}));
  for(const [index,gap] of passages.entries()){
    const a=px(gap.a),b=px(gap.b),length=Math.hypot(a.x-b.x,a.y-b.y);
    if(!(length>=16&&length<=29))continue;
    const u=(b.x-a.x)/length,v=(b.y-a.y)/length;
    const along=(p:typeof a)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const across=(p:typeof a)=>(p.y-a.y)*u-(p.x-a.x)*v;
    const limit=Math.min(7.5,length*.35);
    const left:number[]=[],right:number[]=[];
    let blocked=false;
    for(const line of lines){
      const y=across(line.a),z=across(line.b);
      if(Math.min(y,z)>.01||Math.max(y,z)<-.01)continue;
      const x=along(line.a),X=along(line.b);
      if(Math.max(x,X)<-limit||Math.min(x,X)>length+limit)continue;
      // Do not extend through a short stub, a divider or an oblique line.
      if(Math.abs(y-z)<length*.8||Math.abs(x-X)>Math.abs(y-z)*.08){blocked=true;break;}
      const t=x+(X-x)*y/(y-z);
      if(t>=-limit&&t<=.5)left.push(-t);
      else if(t>=length-.5&&t<=length+limit)right.push(t-length);
      else if(t>.5&&t<length-.5){blocked=true;break;}
    }
    if(blocked||left.length!==1||right.length!==1)continue;
    // Reject overlapping annotations, even when they share an endpoint.
    if(passages.some((other,i)=>{
      if(i===index)return false;
      const p=px(other.a),q=px(other.b);
      return Math.max(along(p),along(q))>=-left[0]&&Math.min(along(p),along(q))<=length+right[0]&&
        Math.min(across(p),across(q))<=1&&Math.max(across(p),across(q))>=-1;
    }))continue;
    const dark=(t:number,d:number)=>{
      const x=Math.floor((a.x+u*t-v*d)*scale),y=Math.floor((a.y+v*t+u*d)*scale);
      if(x<0||x>=w||y<0||y>=h)return false;
      const c=pixels[y*w+x];
      return (c&255)+(c>>>8&255)+(c>>>16&255)<3*145;
    };
    for(const dir of [-1,1]){
      const end=dir<0?0:length,reach=dir<0?left[0]:right[0];
      if(reach<=1.75||!dark(end,0))continue;
      // Require continuous ink across the tie and a second edge on
      // the same side throughout. A lone dimension line is insufficient.
      const n=Math.ceil(reach*1.5);
      if(![-1,1].some(side=>{
        for(let i=1;i<=n;i++){
          const t=end+dir*reach*i/n;
          if(!dark(t,0)||!dark(t,side)||!dark(t,2*side))return false;
        }
        return true;
      }))continue;
      const t=end+dir*reach;
      result.push({a:dir<0?gap.a:gap.b,b:{x:(a.x+u*t)*scale*100/w,y:(a.y+v*t)*scale*100/h}});
    }
  }
  return result;
}

// Some wall tracers follow the opposite face of a thick partition.
// Probe a narrow parallel strip only when the entire initial pass found
// no symbol. Two independent sample positions must agree on both jambs.
// Project the opening back onto the original wall, never shift the wall.
export function parallelSpans(sheet:SheetPixels,wall:WallTrace){
  const {width:w,height:h}=sheet;
  const dx=(wall.b.x-wall.a.x)*w/100,dy=(wall.b.y-wall.a.y)*h/100;
  const len=Math.hypot(dx,dy),scale=Math.max(w,h)/2000;
  if(!(len>=22*scale&&scale>=.75&&scale<=1.2))return [];
  const shifts=[-1,1,-2,2,-3,3,-4,4];
  const refs:{lo:number;hi:number;hits:number}[]=[];
  for(const offset of shifts){
    const shift=(p:WallTrace['a'])=>({x:p.x-100*dy*offset*scale/(len*w),y:p.y+100*dx*offset*scale/(len*h)});
    const matches=findSwing(sheet,{a:shift(wall.a),b:shift(wall.b)},false,false,false);
    for(const {lo,hi} of matches){
      const ref=refs.find(r=>Math.max(Math.abs(r.lo-lo),Math.abs(r.hi-hi))*len<=2*scale);
      if(ref)ref.hits++;
      else refs.push({lo,hi,hits:1});
    }
  }
  const spans:{lo:number;hi:number}[]=[];
  for(const {lo,hi,hits} of refs.sort((a,b)=>b.hits-a.hits)){
    if(hits>=2&&!spans.some(r=>lo<r.hi&&r.lo<hi))spans.push({lo,hi});
  }
  return spans.sort((a,b)=>a.lo-b.lo);
}
