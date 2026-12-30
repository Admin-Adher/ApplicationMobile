import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom, type VolumeLevel } from './volume-geometry';

type Ink=(x:number,y:number)=>number;
type Disc=Point & {r:number};
type Pair={seat:Point[];table:Point[];score:number;angle:number};
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const dot=(a:Point,b:Point)=>a.x*b.x+a.y*b.y;
const minus=(p:Point,q:Point)=>({x:p.x-q.x,y:p.y-q.y});
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);

// A table must enclose a clear patch on the original sheet. The edge
// of the search window cannot complete a broken or partial outline.
function circles(ink:Ink,l:number,t:number,w:number,h:number,span:number){
  const marks=new Uint8Array(w*h),queue=new Int32Array(w*h),discs:Disc[]=[];
  for(let i=0;i<marks.length;i++)marks[i]=Number(ink(l+i%w,t+Math.floor(i/w))>=30);
  let count=0;
  function add(i:number){
    if(!marks[i]){marks[i]=1;queue[count++]=i;}
  }
  for(let k=0;k<marks.length;k++){
    if(marks[k])continue;
    count=0;add(k);
    let touch=false;
    for(let i=0;i<count;i++){
      const n=queue[i];
      if(n<w||n>=w*(h-1)||n%w===0||n%w===w-1){touch=true;continue;}
      add(n+1);add(n-1);add(n+w);add(n-w);
    }
    const r=Math.sqrt(count/Math.PI)+.65;
    if(touch||count<26||r<span*.033||r>span*.074)continue;
    let x=0,y=0;
    for(let i=0;i<count;i++){x+=queue[i]%w;y+=Math.floor(queue[i]/w);}
    x=l+x/count+.5;y=t+y/count+.5;
    let outer=0,hits=0,clear=0;
    for(let i=0;i<count;i++)outer=Math.max(outer,
      Math.hypot(l+queue[i]%w+.5-x,t+Math.floor(queue[i]/w)+.5-y));
    if(outer>r*1.03)continue;
    for(let i=0;i<32;i++){
      const angle=Math.PI*i/16,c=Math.cos(angle),s=Math.sin(angle);
      const mark=(d:number)=>ink(x+d*c,y+d*s);
      if(Math.max(mark(r-.65),mark(r),mark(r+.65))>32)hits++;
      if(mark(r*.64)<27&&mark(r*1.35)<30)clear++;
    }
    if(hits>=27&&clear>=23)discs.push({x,y,r});
    if(discs.length>16)return [];
  }
  return discs;
}

// Test the five slats and their four intervening gaps independently.
// The back is the heavier rim across the ends of the slats. A chair
// sits beside the table and does not necessarily face its centre.
function chair(ink:Ink,r:number){
  const fits:Pair[]=[];
  const pitch=r*.385;
  for(let angle=25;angle<=49;angle+=3){
    let best:Pair|undefined;
    const c=Math.cos(angle*Math.PI/180),s=Math.sin(angle*Math.PI/180);
    for(const delta of [0,-.45,.45]){
      const x=r*1.92+delta*s,y=r*1.92+delta*c;
      const at=(u:number,v:number)=>({x:x+c*u+s*v,y:y-s*u+c*v});
      const mark=(u:number,v:number)=>Math.min(126,ink(x+c*u+s*v,y-s*u+c*v));
      let stripes=0,gaps=0,printed=0;
      for(let j=-4;j<=4;j++){
        let sum=0;
        for(let k=-6;k<=6;k++)sum+=mark(k*r*.16,j*pitch/2);
        if(j%2)gaps+=sum/13;
        else{stripes+=sum/13;if(sum/13>=43)printed++;}
      }
      const contrast=stripes/5-gaps/4;
      if(printed<4||contrast<20||gaps/4>48)continue;
      let front=0,back=0,edges=0,blank=0;
      for(let k=-5;k<=5;k++){
        const d=k*r*.19;
        front+=Math.max(mark(-r*1.32,d),mark(-r*1.22,d));
        back+=Math.max(mark(r*1.33,d),mark(r*1.48,d));
        for(const side of [-1,1])edges+=Math.max(mark(d,side*r*1.26),mark(d,side*r*1.46));
        if(mark(-r*1.83,d)<27)blank++;
      }
      if(front<11*44||back<11*52||edges<22*43||blank<8)continue;
      const score=contrast+(front+back+edges)/100;
      if(best&&score<=best.score)continue;
      const half=r*1.32;
      const corners=[[1,-1],[-1,-1],[-1,1],[1,1]];
      best={angle,score,seat:corners.map(([u,v])=>at(u*half,v*half)),
        table:corners.map(([u,v])=>({x:r*(c*u+s*v),y:r*(c*v-s*u)}))};
    }
    if(best)fits.push(best);
  }
  return fits.sort((a,b)=>b.score-a.score);
}

export function deckSeats(sheet:SheetPixels,level:VolumeLevel){
  const out={chairs:[] as Point[][],tables:[] as Point[][]};
  const {width:w,height:h,pixels}=sheet;
  const {sliders=[],rails=[],footprints=[]}=level;
  const occupied=[level.tables,level.chairs,level.loungers,level.coffeeTables,level.armchairs,level.stairs];
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||Math.max(w,h)>2400||
    w*h>4e6||pixels?.length!==w*h||!sliders.length||!rails.length||sliders.length>80||rails.length>160||
    !footprints.length||footprints.length>100||footprints.reduce((n,r)=>n+r.length,0)>16000||
    footprints.some(r=>r.length<3||!r.every(valid))||occupied.some(g=>g&&g.length>100))return out;
  const barriers=[sliders,rails,level.structuralWalls,level.doors,level.passages,level.slidingAccess];
  if(barriers.some(g=>g&&g.length>512))return out;
  const spans=barriers.flatMap(g=>g??[]);
  const pieces=occupied.flatMap(g=>g??[]);
  if(spans.some(l=>!valid(l?.a)||!valid(l?.b))||pieces.some(q=>q?.length!==4||!q.every(valid)))return out;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const percent=(p:Point)=>({x:p.x*100/w,y:p.y*100/h});
  const supported=(p:Point)=>valid(p)&&footprints.reduce((ok,q)=>ok!==insideRoom(p,q),false);
  const ink=(x:number,y:number)=>{
    const i=Math.floor(x),j=Math.floor(y);
    if(i<0||j<0||i>=w||j>=h)return 0;
    const c=pixels[j*w+i];
    return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  let budget=w*h*2;
  const candidates:Pair[][]=[];
  for(const slider of sliders){
    const a=px(slider.a),b=px(slider.b),span=dist(a,b);
    if(span<55||span>230)continue;
    const u={x:(b.x-a.x)/span,y:(b.y-a.y)/span},v={x:-u.y,y:u.x};
    const along=(p:Point)=>dot(minus(p,a),u),depth=(p:Point)=>dot(minus(p,a),v);
    // Only the shallow strip between this sliding window and a distinct
    // observed parallel guardrail can be considered an outdoor seating area.
    const sides=new Set<number>();
    for(const rail of rails){
      const p=px(rail.a),q=px(rail.b),d=depth(p);
      if(Math.abs(d)<span*.38||Math.abs(d)>span*1.1||Math.abs(depth(q)-d)>dist(p,q)*.05)continue;
      if(Math.min(along(p),along(q))>span*.18||Math.max(along(p),along(q))<span*.82)continue;
      sides.add(Math.sign(d));
    }
    if(sides.size!==1)continue;
    const [sign]=sides;
    const far=[a,b].map(p=>({x:p.x+sign*v.x*span*.4,y:p.y+sign*v.y*span*.4}));
    const xs=[a.x,b.x,...far.map(p=>p.x)],ys=[a.y,b.y,...far.map(p=>p.y)];
    const l=Math.max(0,Math.floor(Math.min(...xs))),t=Math.max(0,Math.floor(Math.min(...ys)));
    const width=Math.min(w,Math.ceil(Math.max(...xs)))-l,height=Math.min(h,Math.ceil(Math.max(...ys)))-t;
    if(width<12||height<12)continue;
    if((budget-=width*height)<0)return out;
    const pairs:Pair[][]=[];
    for(const disc of circles(ink,l,t,width,height,span)){
      const s=along(disc),d=depth(disc)*sign;
      if(d<disc.r*1.8||d>disc.r*4.5||Math.min(s,span-s)<disc.r*3||Math.min(s,span-s)>span*.38)continue;
      const side=s<span/2?-1:1;
      const at=(x:number,y:number)=>({x:disc.x+side*u.x*x+sign*v.x*y,y:disc.y+side*u.y*x+sign*v.y*y});
      const options=chair((x,y)=>ink(disc.x+side*u.x*x+sign*v.x*y,disc.y+side*u.y*x+sign*v.y*y),disc.r);
      if(!options.length)continue;
      const map=({x,y}:Point)=>percent(at(x,y));
      const fits=options.filter(p=>p.score>=.94*options[0].score).map(p=>({...p,seat:p.seat.map(map),table:p.table.map(map)}));
      if(fits.length)pairs.push(fits);
    }
    if(pairs.length===1)candidates.push(pairs[0]);
  }
  // Raster aliasing can shift the strongest direction by one angular
  // sample. Only use the repeated direction if the local slats and rim
  // supported it too, within 6% of the best independent match.
  const angles=candidates.map(([p])=>p.angle).sort((a,b)=>a-b);
  const median=angles[Math.floor(angles.length/2)];
  const repeated=angles.length>=3&&angles.filter(a=>a===median).length>angles.length/2;
  for(const options of candidates){
    const first=options[0];
    const aligned=repeated&&Math.abs(first.angle-median)<=3?options.find(p=>p.angle===median):undefined;
    const {seat,table}=aligned??first;
    if(![...seat,...table].every(supported))continue;
    const blocked=[seat,table].some(q=>{
      const mid={x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2};
      if(pieces.some(item=>insideRoom(mid,item)||item.some(p=>insideRoom(p,q))||q.some(p=>insideRoom(p,item))))return true;
      const cross=(a:Point,b:Point,p:Point)=>(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
      return spans.some(({a,b})=>insideRoom(a,q)||insideRoom(b,q)||q.some((p,i)=>{
        const r=q[(i+1)%4];
        return cross(a,b,p)*cross(a,b,r)<0&&cross(p,r,a)*cross(p,r,b)<0;
      }));
    });
    if(blocked)continue;
    out.chairs.push(seat);out.tables.push(table);pieces.push(seat,table);
  }
  return out;
}
