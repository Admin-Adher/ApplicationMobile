import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Ink=(x:number,y:number)=>number;

const sweep=Array.from({length:24},(_,i)=>{
  const t=.09+1.39*i/23;
  return {x:Math.cos(t),y:Math.sin(t)};
});

// Swing arcs are sometimes interrupted in the middle. Require both ends
// of the curve and a separate leaf, with room on either side of the sill.
function swing(ink:Ink){
  let best:{lo:number;hi:number;y:number;score:number}|undefined;
  for(let hi=21;hi<=33;hi+=.5){
    const stroke=(y:number)=>Math.max(ink(hi-.72,y),ink(hi,y),ink(hi+.72,y));
    let leaf=0,isolated=0,center=0;
    for(let i=-12;i<=-2;i++){
      if(stroke(i)>76)leaf++;
      if(ink(hi,i)>76)center++;
      if(ink(hi-2,i)<85&&ink(hi+2,i)<85)isolated++;
    }
    if(leaf<10||isolated<6||center<5)continue;
    for(let y=-19;y<=-13;y++)for(let r=14;r<=19;r++){
      const lo=hi-r;
      if(lo<7||lo>16)continue;
      let sill=0,room=0,back=0;
      for(let i=1;i<=13;i++){
        const x=lo+r*i/14;
        if(Math.max(ink(x,y),ink(x,y-1),ink(x,y+1))>112)sill++;
        if(ink(x,y+5)<76&&ink(x,y+8)<76)room++;
        if(ink(x,y-4)<90&&ink(x,y-8)<90)back++;
      }
      if(sill<12||room<9||back<7)continue;
      if(stroke(y+r-1)<78||stroke(y+r-2)<78)continue;
      let solid=0,narrow=0;
      const bins=[0,0,0,0];
      for(const [i,p] of sweep.entries()){
        const at=(d:number)=>ink(hi-(r+d)*p.x,y+(r+d)*p.y);
        const peak=Math.max(at(-.8),at(0),at(.8));
        if(peak<75)continue;
        bins[Math.floor(i/6)]++;
        if(peak>121)solid++;
        if(at(-2)<95&&at(2)<95)narrow++;
      }
      const hits=bins.reduce((a,b)=>a+b,0);
      if(hits<15||bins[0]<5||bins[3]<5||solid<9||narrow<9)continue;
      const score=hits+solid*.4+narrow*.55+leaf+center+isolated*.6+sill+room*.3+back*.25;
      if(!best||score>best.score)best={lo,hi,y,score};
    }
  }
  return best;
}

// Use the peak of the printed arc at the latch, the centre of the open
// leaf at the hinge and the cross-section of the sill between them.
// These checks only refine a confirmed swing, never create a new one.
function refine(ink:Ink,mark:{lo:number;hi:number;y:number}){
  let sum=0,moment=0,rows=0,last=-1;
  for(let i=0;i<=24;i++){
    const y=mark.y-3+i*.25;
    let dark=0,total=0;
    for(let j=0;j<=10;j++){
      const tone=ink(mark.lo+(mark.hi-mark.lo)*(.23+.054*j),y);
      if(tone>90)dark++;
      total+=tone;
    }
    if(dark<8)continue;
    if(last>=0&&i!==last+1)return;
    rows++;last=i;sum+=total;moment+=total*y;
  }
  if(rows<5||rows>19)return;
  const y=moment/sum;
  sum=0;moment=0;
  let peak=0;
  for(let i=-6;i<=6;i++){
    const x=mark.hi+i*.25;
    let stroke=0;
    for(let j=4;j<=12;j++)stroke+=ink(x,y+j);
    peak=Math.max(peak,stroke);
    moment+=x*stroke;sum+=stroke;
  }
  if(peak<9*110||sum>10*peak)return;
  const hi=moment/sum;
  let lo=mark.lo,strong=0,weak=Infinity,hits=0;
  for(let i=-12;i<=12;i++){
    const x=mark.lo+i*.125,r=hi-x;
    let arc=0,dark=0;
    for(let j=0;j<=10;j++){
      const angle=.14+.04*j;
      const tone=ink(hi-r*Math.cos(angle),y+r*Math.sin(angle));
      arc+=tone;
      if(tone>91)dark++;
    }
    weak=Math.min(weak,arc);
    if(arc>strong){strong=arc;lo=x;hits=dark;}
  }
  if(hits<9||strong-weak<11*60||strong<11*120||hi-lo<13||hi-lo>20||
     Math.abs(lo-mark.lo)>=1.5||Math.abs(y-mark.y)>2)return;
  return {lo,hi,y};
}

export function vanityDoors(sheet:SheetPixels,level:VolumeLevel,gate:(gap:WallTrace)=>boolean,
  generated:readonly WallTrace[]=[]){
  const walls=level.structuralWalls??[],sinks=level.basins??[],doors=level.doors??[];
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const keep={walls,gaps:[] as WallTrace[],doors};
  if(scale<.75||scale>1.2||w*h!==pixels.length||walls.length>512||doors.length>64||
     sinks.length>100||!walls.length||sinks.length<2)return keep;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const basins=sinks.filter(s=>s.length===4).map(s=>{
    const a=px(s[0]),b=px(s[3]),c=px(s[2]),d=Math.hypot(b.x-a.x,b.y-a.y);
    return {x:(a.x+c.x)/2,y:(a.y+c.y)/2,u:(b.x-a.x)/d,v:(b.y-a.y)/d};
  });
  const changes=new Map<WallTrace,WallTrace[]>();
  const gaps:WallTrace[]=[];
  const pending:{gap:WallTrace;X:(p:Point)=>number;Y:(p:Point)=>number;
    point:(t:number,s:number)=>Point;fit:{lo:number;hi:number;y:number}}[]=[];
  const fixed=[level.passages,level.halls,level.sideAccess,level.suiteAccess,level.slidingAccess,
    level.sliders,level.rails,level.posts,level.thresholds,level.openings,level.jambs].flatMap(a=>a??[]);
  const updated=doors.slice();
  for(const {x,y,u,v} of basins){
    const mates=basins.filter(b=>{
      const dx=b.x-x,dy=b.y-y,along=Math.abs(dy*u-dx*v);
      return u*b.u+v*b.v>.995&&Math.abs(dx*u+dy*v)<2.5&&along>=18&&along<=26;
    });
    if(mates.length!==1)continue;
    const sign=Math.sign((mates[0].y-y)*u-(mates[0].x-x)*v);
    const X=(p:Point)=>(px(p).x-x)*u+(px(p).y-y)*v;
    const Y=(p:Point)=>((px(p).y-y)*u-(px(p).x-x)*v)*sign;
    const point=(t:number,z:number)=>({x:(x+u*t-v*z*sign)*scale*100/w,y:(y+v*t+u*z*sign)*scale*100/h});
    const mark=swing((t,z)=>{
      const i=Math.floor((x+u*t-v*z*sign)*scale),j=Math.floor((y+v*t+u*z*sign)*scale);
      if(i<0||i>=w||j<0||j>=h)return 0;
      const p=pixels[j*w+i];
      return 255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
    });
    if(!mark)continue;
    const {lo,hi,y:base}=mark;
    const blocks=(l:WallTrace)=>Math.min(X(l.a),X(l.b))<hi-2&&Math.max(X(l.a),X(l.b))>lo+2&&
      Math.min(Y(l.a),Y(l.b))<base+4&&Math.max(Y(l.a),Y(l.b))>base-4;
    const faces=walls.filter(blocks),known=doors.filter(blocks);
    if(faces.length>1||known.length>1||fixed.some(blocks)||gaps.some(blocks))continue;
    const queue=(gap:WallTrace)=>{
      // Bilinear sampling uses pixel centres, including on rotated pages.
      const fit=refine((t,z)=>{
        const i=(x+u*t-v*z*sign)*scale-.5,j=(y+v*t+u*z*sign)*scale-.5;
        const a=Math.floor(i),b=Math.floor(j);
        if(a<0||b<0||a>=w-1||b>=h-1)return 0;
        const at=(k:number)=>{const c=pixels[k];return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;};
        const row=(k:number)=>at(k)*(1-i+a)+at(k+1)*(i-a);
        return row(b*w+a)*(1-j+b)+row((b+1)*w+a)*(j-b);
      },mark);
      if(fit&&pending.length<16&&!pending.some(item=>item.gap===gap))pending.push({gap,X,Y,point,fit});
    };
    const wall=faces[0],source=known[0];
    if(!wall){
      if(source&&generated.includes(source)&&gate(source)&&Math.abs(Y(source.a)-Y(source.b))<2&&
         [source.a,source.b].every(p=>Math.abs(Y(p)-base)<2))queue(source);
      continue;
    }
    if(changes.has(wall))continue;
    const [a,b]=X(wall.a)<X(wall.b)?[wall.a,wall.b]:[wall.b,wall.a];
    const length=X(b)-X(a);
    if(!(length>0)||Math.abs(Y(a)-Y(b))>length*.14)continue;
    const at=(t:number)=>{
      const k=(t-X(a))/length;
      return {x:a.x+(b.x-a.x)*k,y:a.y+(b.y-a.y)*k};
    };
    let start=lo,end=hi;
    if(source){
      // A return on the second face can still cover part of an opening.
      // Keep both jambs of the existing door and never add another leaf.
      start=Math.min(X(source.a),X(source.b));
      end=Math.max(X(source.a),X(source.b));
      if(Math.max(Math.abs(start-lo),Math.abs(end-hi))>2||Math.abs(Y(source.a)-Y(source.b))>1||
         [source.a,source.b].some(p=>Math.abs(Y(p)-Y(at(X(p))))>2.5)||
         Math.min(X(b),end)-Math.max(X(a),start)<5||!gate(source))continue;
    }else if(X(a)>start-2||X(b)<end+2)continue;
    const gap={a:at(start),b:at(end)};
    if([gap.a,gap.b].some(p=>Math.abs(Y(p)-base)>2.5)||!gate(gap))continue;
    const rest:WallTrace[]=[];
    if(X(a)<start-.5)rest.push({a,b:gap.a});
    if(X(b)>end+.5)rest.push({a:gap.b,b});
    if(!rest.length||changes.size>=16)continue;
    if(!source){gaps.push(gap);queue(gap);}
    else if(generated.includes(source))queue(source);
    changes.set(wall,rest);
  }
  if(!changes.size&&!pending.length)return keep;
  // Only the two isolated returns directly bounding this opening move.
  // Leave their outside corners fixed, or slide on the inside of a long
  // cross wall where a shorter return would otherwise become skewed.
  let result=changes.size?walls.flatMap(l=>changes.get(l)??[l]):walls;
  if(result.length>512||doors.length+gaps.length>64)return keep;
  for(const {gap,X,Y,point,fit} of pending){
    const start=X(gap.a)<X(gap.b)?gap.a:gap.b,end=start===gap.a?gap.b:gap.a;
    const a=point(fit.lo,fit.y),b=point(fit.hi,fit.y);
    const next=start===gap.a?{a,b}:{a:b,b:a};
    if(Math.max(Math.abs(fit.lo-X(start)),Math.abs(fit.hi-X(end)))>3||
       Math.max(Math.abs(fit.y-Y(start)),Math.abs(fit.y-Y(end)))>2||!gate(next))continue;
    const edit=new Map<WallTrace,WallTrace>();
    const locked=[...fixed,...updated,...gaps].filter(l=>l!==gap);
    const near=(p:Point,l:WallTrace)=>{
      const x=X(p)-X(l.a),y=Y(p)-Y(l.a),dx=X(l.b)-X(l.a),dy=Y(l.b)-Y(l.a);
      const t=Math.max(0,Math.min(1,(x*dx+y*dy)/(dx*dx+dy*dy||1)));
      return Math.hypot(x-dx*t,y-dy*t)<1;
    };
    const move=(old:Point,p:Point,side:number)=>{
      const same=(q:Point)=>Math.hypot(X(q)-X(old),Y(q)-Y(old))<.001;
      const joins=result.filter(l=>same(l.a)||same(l.b));
      if(joins.length!==1||locked.some(l=>near(old,l)||near(p,l)))return false;
      const line=joins[0],far=same(line.a)?line.b:line.a;
      if((X(far)-X(p))*side<2||Math.abs(Y(old)-Y(far))>.15*Math.abs(X(old)-X(far)))return false;
      let corner=far;
      if(Math.abs(Y(p)-Y(far))>.24*Math.abs(X(p)-X(far))){
        const crossing=result.filter(l=>Math.abs(X(l.b)-X(l.a))<.12*Math.abs(Y(l.b)-Y(l.a))&&
          Math.min(Y(l.a),Y(l.b))<Math.min(Y(p),Y(far))-3&&Math.max(Y(l.a),Y(l.b))>Math.max(Y(p),Y(far))+3&&
          Math.max(X(l.a),X(l.b))>X(far)-1&&Math.min(X(l.a),X(l.b))<X(far)+1);
        if(crossing.length!==1||Math.abs(Y(p)-Y(far))>2.5)return false;
        const l=crossing[0];
        const at=(d:number)=>X(l.a)+(X(l.b)-X(l.a))*(d-Y(l.a))/(Y(l.b)-Y(l.a));
        if(Math.abs(at(Y(far))-X(far))>.2)return false;
        corner=point(at(Y(p)),Y(p));
        if(locked.some(l=>near(far,l)||near(corner,l))||
           result.some(k=>k!==line&&k!==l&&(near(far,k)||near(corner,k))))return false;
      }
      edit.set(line,far===line.a?{a:corner,b:p}:{a:p,b:corner});
      return true;
    };
    if(!move(start,a,-1)||!move(end,b,1))continue;
    const cuts=(l:WallTrace)=>Math.min(X(l.a),X(l.b))<fit.hi-.5&&Math.max(X(l.a),X(l.b))>fit.lo+.5&&
      Math.min(Y(l.a),Y(l.b))<fit.y+3&&Math.max(Y(l.a),Y(l.b))>fit.y-3;
    if(result.some(l=>!edit.has(l)&&cuts(l))||locked.some(cuts))continue;
    const group=gaps.includes(gap)?gaps:updated,index=group.indexOf(gap);
    if(index<0)continue;
    group[index]=next;
    result=result.map(l=>edit.get(l)??l);
  }
  return result===walls?keep:{walls:result,gaps,doors:updated};
}
