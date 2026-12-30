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

export function vanityDoors(sheet:SheetPixels,level:VolumeLevel,gate:(gap:WallTrace)=>boolean){
  const walls=level.structuralWalls??[],sinks=level.basins??[],doors=level.doors??[];
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const keep={walls,gaps:[] as WallTrace[]};
  if(scale<.75||scale>1.2||w*h!==pixels.length||walls.length>512||doors.length>64||
     sinks.length>100||!walls.length||sinks.length<2)return keep;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const basins=sinks.filter(s=>s.length===4).map(s=>{
    const a=px(s[0]),b=px(s[3]),c=px(s[2]),d=Math.hypot(b.x-a.x,b.y-a.y);
    return {x:(a.x+c.x)/2,y:(a.y+c.y)/2,u:(b.x-a.x)/d,v:(b.y-a.y)/d};
  });
  const changes=new Map<WallTrace,WallTrace[]>();
  const gaps:WallTrace[]=[];
  for(const {x,y,u,v} of basins){
    const mates=basins.filter(b=>{
      const dx=b.x-x,dy=b.y-y,along=Math.abs(dy*u-dx*v);
      return u*b.u+v*b.v>.995&&Math.abs(dx*u+dy*v)<2.5&&along>=18&&along<=26;
    });
    if(mates.length!==1)continue;
    const sign=Math.sign((mates[0].y-y)*u-(mates[0].x-x)*v);
    const X=(p:Point)=>(px(p).x-x)*u+(px(p).y-y)*v;
    const Y=(p:Point)=>((px(p).y-y)*u-(px(p).x-x)*v)*sign;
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
    if(faces.length!==1||known.length>1)continue;
    const wall=faces[0],source=known[0];
    const fixed=[level.passages,level.halls,level.sideAccess,level.suiteAccess,level.slidingAccess,
      level.sliders,level.rails,level.posts,level.thresholds,level.openings].flatMap(a=>a??[]);
    if(changes.has(wall)||fixed.some(blocks)||gaps.some(blocks))continue;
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
    if(!source)gaps.push(gap);
    changes.set(wall,rest);
  }
  if(!changes.size||walls.length+changes.size>512||doors.length+gaps.length>64)return keep;
  return {walls:walls.flatMap(l=>changes.get(l)??[l]),gaps};
}
