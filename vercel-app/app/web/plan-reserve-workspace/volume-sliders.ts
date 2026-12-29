import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
function inside(p:Point,rings:Point[][]) {
  let yes=false;
  for(const path of rings) {
    let a=path[path.length-1];
    for(const b of path){
      if((a.y>p.y)!==(b.y>p.y)&&p.x<a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y))yes=!yes;
      a=b;
    }
  }
  return yes;
}

// A multi-track slider can look like a single thick wall at thumbnail
// resolution. A candidate needs two framing partitions, continuous rails,
// three different overlapping panel profiles AND two travel arrows.
// In particular an empty rectangle or a hatched line is not a window.
function movingPanels(light:(t:number,n:number)=>number,length:number) {
  const size=Math.round(length);
  if(size<58)return false;
  const half=Math.min(14,Math.ceil(size*.096));
  const rows:Uint8Array[]=[];
  for(let n=-half;n<=half;n++){
    const row=new Uint8Array(size);
    for(let i=0;i<size;i++){
      const v=light(i,n);
      if(v<0)return false;
      row[i]=v;
    }
    rows.push(row);
  }
  const rowMean=(r:Uint8Array,start:number,end:number)=>{
    const x=Math.round(size*start),y=Math.round(size*end);
    let sum=0;
    for(let i=x;i<y;i++)sum+=r[i];
    return sum/(y-x);
  };
  const full=rows.map(r=>rowMean(r,.095,.905)<65);
  for(const reverse of [false,true]){
    const mean=(r:Uint8Array,a:number,b:number)=>reverse?rowMean(r,1-b,1-a):rowMean(r,a,b);
    let one=-1,two=-1;
    for(let k=2;k<rows.length-2;k++) {
      const row=rows[k];
      const first=mean(row,.10,.27),middle=mean(row,.405,.595),last=mean(row,.735,.90);
      if(first<166||last>65)continue;
      if(middle<65)one=k;
      if(middle>153)two=k;
    }
    if(one<0||two<0||Math.abs(one-two)>Math.max(3,half*.32))continue;
    const lo=Math.min(one,two),hi=Math.max(one,two);
    if(!full.slice(Math.max(0,lo-4),lo).some(Boolean)||!full.slice(hi+1,hi+5).some(Boolean))continue;
    let previous:{center:number;tip:boolean}[]=[];
    for(let k=0;k<rows.length;k++){
      if(k>=lo-1&&k<=hi+1){previous=[];continue;}
      const row=rows[k];
      if(!(k<lo?full.slice(k+1,lo):full.slice(hi+1,k)).some(Boolean))continue;
      // The short arrows are centred on the two moving leaves and point
      // towards the stacking leaf. Check blank ink on both ends too.
      const motions:typeof previous=[];
      for(let j=0;j<size;){
        if(row[j]>153){j++;continue;}
        const a=j;
        while(j<size && row[j]<=153)j++;
        const width=(j-a)/size;
        if(width<.091||width>.18||a<2||j+2>=size)continue;
        if(row[a-2]<166||row[j+1]<166)continue;
        const center=(a+j)/(2*size);
        const tip=reverse?a:j-1;
        const arrow=[rows[k-1],rows[k+1]].some(edge=>edge&&
          Math.min(edge[tip],edge[tip-1],edge[tip+1])<100 && edge[Math.floor((a+j)/2)]>140);
        motions.push({center:reverse?1-center:center,tip:!!arrow});
      }
      const both=motions.concat(previous);
      if(both.some(p=>p.center>.12&&p.center<.24&&both.some(q=>q.center>.445&&q.center<.56&&
          q.center-p.center>.26&&q.center-p.center<.38&&(p.tip||q.tip))))return true;
      previous=motions;
    }
  }
  return false;
}


// In an oblique view a one-pixel rail can jump between scan lines.
// Sample in the frame of the wall and integrate the light between two
// dark rails. The panel overlaps have a different depth at each leaf.
function angled(light:(t:number,n:number)=>number,len:number){
  const n=Math.floor(len);
  const rows=Array.from({length:25},(_,j)=>{
    const row=new Float32Array(n+1);
    for(let i=0;i<n;i++)row[i+1]=row[i]+light(i,j-12);
    return row;
  });
  const avg=(j:number,t:number,rad:number)=>{
    const a=Math.round((t-rad)*n),b=Math.round((t+rad)*n);
    return (rows[j][b]-rows[j][a])/(b-a);
  };
  const full=(j:number)=>avg(j,.5,.427)<65;
  for(let lo=4;lo<=14;lo++)for(let hi=lo+3;hi<=Math.min(lo+8,20);hi++){
    if(!full(lo)||!full(hi))continue;
    const channel=(t:number,r:number)=>{
      let sum=0;
      for(let j=lo+1;j<hi;j++)sum+=avg(j,t,r);
      return sum/255;
    };
    const depths=Array.from({length:6},(_,k)=>channel((k+.5)/6,.046));
    const steps=Array.from({length:3},(_,k)=>channel((k+.5)/3,.08));
    if(Math.max(...depths)<1.52||Math.min(...depths)>.37)continue;
    if(lo>4&&full(lo-1)||hi<20&&full(hi+1))continue;
    const arrow=(count:number,t:number)=>{
      const r=1/count;
      let best=-100;
      for(const row of [lo-1,lo-2,lo-3,lo-4,hi+1,hi+2,hi+3,hi+4]) {
        const center=avg(row,t,r*.15);
        const outer=Math.min(avg(row,t-r*.36,r*.06),avg(row,t+r*.36,r*.06));
        best=Math.max(best,outer-center);
      }
      return best
    };
    const [a,b,c,d,e,f]=depths;
    const graded=(x:number,y:number,z:number)=>x<.43&&y>x+.32&&y<1.38&&z>Math.max(1.48,y+.46);
    if(graded(a,b,c)&&graded(f,e,d)&&Math.abs(b-e)<.42 &&
      [1,2,3,4].filter(k=>arrow(6,(k+.5)/6)>54).length>=2)return 6;
    if((graded(steps[0],steps[1],steps[2])||graded(steps[2],steps[1],steps[0]))&&
       arrow(3,.5)>76&&Math.max(arrow(3,1/6),arrow(3,5/6))>76)return 3;
    const five=Array.from({length:5},(_,k)=>channel((k+.5)/5,.058));
    for(const [x,y,z,j,k] of [five,[...five].reverse()]){
      if(graded(k,j,z)&&y>1.45&&x>.45&&x<1.25&&Math.abs(z-y)<.54&&arrow(5,.5)>98)return 5;
    }
  }
}

type Slider=WallTrace & {panels?:number};
export function traceSliders(raster:SheetPixels,walls:WallTrace[],footprints:Point[][]):{walls:WallTrace[];sliders:Slider[]} {
  const empty={walls,sliders:[] as WallTrace[]};
  const {width:w,height:h,pixels}=raster,extent=Math.max(w,h);
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<50||extent>2400||
     w*h>4_000_000||w*h!==pixels.length||!walls.length||walls.length>480||
     !footprints.length||footprints.reduce((n,r)=>n+r.length,0)>4096||
     footprints.some(r=>r.length<3||!r.every(valid))||walls.some(l=>!valid(l.a)||!valid(l.b)))return empty;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const traces=walls.map(l=>{
    const a=px(l.a),b=px(l.b),len=Math.hypot(b.x-a.x,b.y-a.y);
    return {a,b,len,u:(b.x-a.x)/len,v:(b.y-a.y)/len};
  });
  const result:WallTrace[]=[],sliders:Slider[]=[];
  let budget=0;
  for(let i=0;i<traces.length;i++){
    const {a,len,u,v}=traces[i];
    if(len<58){result.push(walls[i]);continue;}
    const cuts:number[]=[];
    for(const other of traces){
      if(other.len<extent*.018||Math.abs(u*other.u+v*other.v)>.045)continue;
      const n=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
      const a0=n(other.a),b0=n(other.b);
      if(Math.min(a0,b0)>10||Math.max(a0,b0)<-10)continue;
      const t=(other.a.x-a.x)*u+(other.a.y-a.y)*v-a0*(u*other.u+v*other.v)/(u*other.v-v*other.u);
      if(t>=-4&&t<=len+4)cuts.push(Math.max(0,Math.min(len,t)));
    }
    const at=(t:number,n=0)=>({x:(a.x+u*t-v*n)*100/w,y:(a.y+v*t+u*n)*100/h});
    // At an angle the joined wall may stop at the edge of a jamb. The
    // profile is measured on its exact run, never extended to a neighbour.
    if(Math.min(Math.abs(u),Math.abs(v))>.01 && len>=75 && len<=extent*.16){
      if(++budget>640)return empty;
      const panels=angled((t,n)=>{
        const x=Math.floor(a.x+u*t-v*n),y=Math.floor(a.y+v*t+u*n);
        if(x<0||x>=w||y<0||y>=h)return 255;
        const p=pixels[y*w+x];return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
      },len);
      if(panels && [.15,.5,.85].every(t=>inside(at(len*t),footprints))){
        const inset=Math.min(5,len*.032);
        result.push({a:walls[i].a,b:at(inset)},{a:at(len-inset),b:walls[i].b});
        const p=at(inset),q=at(len-inset);
        const near=(a:Point,b:Point)=>Math.hypot((a.x-b.x)*w/100,(a.y-b.y)*h/100)<=Math.min(7,len*.043);
        if(!sliders.some(s=>near(p,s.a)&&near(q,s.b)||near(p,s.b)&&near(q,s.a)))
          sliders.push({a:p,b:q,panels});
        if(sliders.length>80)return empty;
        continue;
      }
    }
    cuts.sort((x,y)=>x-y);
    let last=0;
    for(let j=1;j<cuts.length;j++){
      const from=cuts[j-1],to=cuts[j],length=to-from;
      if(length<58||length>extent*.16)continue;
      if(++budget>640)return empty;
      const light=(t:number,n:number)=>{
        const x=Math.floor(a.x+u*(from+t)-v*n),y=Math.floor(a.y+v*(from+t)+u*n);
        if(x<0||x>=w||y<0||y>=h)return -1;
        const p=pixels[y*w+x];return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
      };
      if(!movingPanels(light,length))continue;
      if(![.15,.5,.85].every(t=>inside(at(from+t*length),footprints)))continue;
      // Keep the measured jambs at both ends.
      const inset=Math.max(2,Math.min(5,length*.032));
      const start=from+inset,end=to-inset;
      result.push({a:at(last),b:at(start)});
      sliders.push({a:at(start),b:at(end),panels:3});
      if(sliders.length>80)return empty;
      last=end;
    }
    result.push(last?{a:at(last),b:walls[i].b}:walls[i]);
  }
  if(!sliders.length)return empty;
  // An oblique frame can also vote for a second, almost horizontal trace.
  // Remove only its coincident interval inside the detected glass. Preserve
  // ends, perpendicular returns and any wall further than the track width.
  let visible=result;
  for(const slider of sliders){
    const a=px(slider.a),b=px(slider.b),len=Math.hypot(b.x-a.x,b.y-a.y);
    const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
    if(Math.min(Math.abs(u),Math.abs(v))<.01)continue;
    const project=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const offset=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    visible=visible.flatMap(wall=>{
      const x=px(wall.a),y=px(wall.b),start=project(x),end=project(y);
      const run=Math.abs(end-start);
      if(run<len*.25)return [wall];
      const first=offset(x),last=offset(y),distance=Math.max(Math.abs(first),Math.abs(last));
      const drift=Math.abs(last-first);
      const parallel=distance<=Math.min(7,len*.043)&&drift<=.047*run;
      // A neighbouring orientation can vote for short pieces of the same
      // oblique rails. A steeper piece must cross the actual glazing axis
      // inside the panel, and remain within a narrow band at BOTH ends.
      const crossing=first*last<0&&distance<=Math.min(6,len*.06)&&drift<=.125*run&&
        Math.abs(first+last)<=drift*.68;
      if(!parallel&&!crossing)return [wall];
      const low=Math.min(start,end),high=Math.max(start,end);
      if(Math.min(len,high)-Math.max(0,low)<.85*(high-low))return [wall];
      const at=(t:number)=>{
        const k=(t-start)/(end-start);
        return {x:(x.x+(y.x-x.x)*k)*100/w,y:(x.y+(y.y-x.y)*k)*100/h};
      };
      const ends:WallTrace[]=[];
      if(low<0)ends.push({a:at(low),b:at(0)});
      if(high>len)ends.push({a:at(len),b:at(high)});
      return ends;
    });
  }
  return {walls:visible,sliders};
}
