import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom, type VolumeLevel } from './volume-geometry';

type Extras = {benches:Point[][];roundTables:Point[][];seats:Point[][]};
type Local = (forward:number,across:number)=>Point;
type Patch = {x:number;y:number;area:number;width:number;height:number};
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

function box(at:Local,back:number,front:number,low:number,high:number){
  return [at(back,low),at(back,high),at(front,high),at(front,low)];
}

// Compare parallel sections, keeping the middle of the best supported band.
// A line can pass between adjacent sample centres on a rotated drawing.
function stroke(ink:(x:number,y:number)=>boolean,across:boolean,start:number,end:number,
  lo:number,hi:number,minimum:number){
  let best=0,first=0,last=0;
  for(let off=lo;off<=hi;off+=.4){
    let hits=0;
    for(let i=0;i<24;i++){
      const s=start+(end-start)*(i+.5)/24;
      if(across?ink(off,s):ink(s,off))hits++;
    }
    if(hits>best){best=hits;first=last=off;}
    if(hits===best&&off-last<.6)last=off;
  }
  if(best>=minimum)return (first+last)/2;
}

// At the foot of the mattress there must be a separate narrow frame,
// a short inner seam and two clear panels. A rug edge alone cannot qualify.
function bench(ink:(x:number,y:number)=>boolean,at:Local,len:number,width:number){
  const half=width/2;
  const near=stroke(ink,true,-.88*half,.88*half,.05*len,.13*len,19);
  const far=stroke(ink,true,-.88*half,.88*half,.215*len,.35*len,19);
  if(near===undefined||far===undefined||far-near<.16*len||far-near>.29*len)return;
  const cross=(a:number,b:number)=>stroke(ink,false,near+1.4,far-1.4,a*half,b*half,18);
  const low=cross(-1.16,-.90),high=cross(.90,1.16);
  if(low===undefined||high===undefined||Math.abs(low+high)>.16*width)return;
  const seam=cross(-.37,.37);
  if(seam===undefined)return;
  // A grid line can cross one panel. Dense hatching on both is rejected.
  let covered=0;
  for(const end of [low,high]){
    let count=0;
    for(let i=1;i<=5;i++)for(let j=1;j<=6;j++)
      if(ink(near+(far-near)*i/6,seam+(end-seam)*(.09+.82*j/7)))count++;
    covered+=count;
    if(count>11||covered>13)return;
  }
  // 0–1 faces the bed and follows the original headboard direction.
  return box(at,near,far,low,high);
}

// Find small fully enclosed regions of paper. Neither the edge of the
// image nor that of our search window may close a chair or a table.
function patches(bounds:Point[],ink:(x:number,y:number)=>boolean,w:number,h:number,len:number){
  const left=Math.max(0,Math.floor(Math.min(...bounds.map(p=>p.x))));
  const top=Math.max(0,Math.floor(Math.min(...bounds.map(p=>p.y))));
  const cols=Math.min(w,Math.ceil(Math.max(...bounds.map(p=>p.x))))-left;
  const rows=Math.min(h,Math.ceil(Math.max(...bounds.map(p=>p.y))))-top;
  const found:Patch[]=[];
  if(cols<10||rows<10||cols*rows>180000)return found;
  const seen=new Uint8Array(cols*rows),queue=new Int32Array(cols*rows);
  for(let i=0;i<seen.length;i++)seen[i]=Number(ink(left+i%cols,top+Math.floor(i/cols)));
  let n=0;
  function add(i:number){if(!seen[i]){seen[i]=1;queue[n++]=i;}}
  for(let k=0;k<seen.length;k++){
    if(seen[k])continue;
    n=0;add(k);
    let touch=false;
    for(let j=0;j<n;j++){
      const i=queue[j];
      if(i<cols||i>=seen.length-cols||i%cols===0||i%cols===cols-1){touch=true;continue;}
      add(i+1);add(i-1);add(i+cols);add(i-cols);
    }
    if(touch||n<.015*len*len||n>.075*len*len)continue;
    let x=0,y=0,l=cols,r=0,t=rows,b=0;
    for(let i=0;i<n;i++){
      const u=queue[i]%cols,v=Math.floor(queue[i]/cols);
      l=Math.min(l,u);r=Math.max(r,u);t=Math.min(t,v);b=Math.max(b,v);x+=u;y+=v;
    }
    if(Math.max(r-l,b-t)>.39*len)continue;
    found.push({x:left+x/n+.5,y:top+y/n+.5,area:n,width:r-l+1,height:b-t+1});
    if(found.length>96)return [];
  }
  return found;
}

function intersects(p:Point,q:Point,a:Point,b:Point){
  if(Math.max(p.x,q.x)<Math.min(a.x,b.x)||Math.max(a.x,b.x)<Math.min(p.x,q.x)||
     Math.max(p.y,q.y)<Math.min(a.y,b.y)||Math.max(a.y,b.y)<Math.min(p.y,q.y))return false;
  const side=(s:Point,t:Point,v:Point)=>(v.x-s.x)*(t.y-s.y)-(v.y-s.y)*(t.x-s.x);
  return side(p,q,a)*side(p,q,b)<0&&side(a,b,p)*side(a,b,q)<0;
}

function bounds(q:Point[]){
  let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity;
  for(const p of q){l=Math.min(l,p.x);r=Math.max(r,p.x);t=Math.min(t,p.y);b=Math.max(b,p.y);}
  return {q,l,r,t,b};
}

export function bedroomExtras(sheet:SheetPixels,level:VolumeLevel):Extras {
  const out:Extras={benches:[],roundTables:[],seats:[]};
  const {pixels,width:w,height:h}=sheet;
  const beds=level.beds??[],rings=level.footprints??[];
  const walls=[...level.structuralWalls??[],...level.sliders??[]];
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<32||Math.max(w,h)>2400||
     w*h!==pixels.length||w*h>4_000_000||!beds.length||beds.length>80||walls.length>2000||
     !rings.length||rings.length>128||rings.some(r=>r.length<3||!r.every(valid))||
     rings.reduce((n,r)=>n+r.length,0)>4096)return out;
  const onSlab=(p:Point)=>valid(p)&&rings.reduce((odd,r)=>odd!==insideRoom(p,r),false);
  const items=[...beds,...level.sofas??[],...level.baths??[],...level.wardrobes??[],...level.stairs??[],
    ...level.loungers??[],...level.chairs??[],...level.armchairs??[],...level.tables??[],...level.decks??[],
    ...level.sideTables??[],...level.lowTables??[],...level.coffeeTables??[],...level.basins??[],
    ...level.toilets??[],...level.bidets??[],...level.serviceCounters??[],...level.insetCounters??[]];
  if(items.length>800||items.reduce((n,q)=>n+q.length,0)>6000)return out;
  const occupied=items.map(bounds);
  const percent=(p:Point)=>({x:p.x*100/w,y:p.y*100/h});
  const ink=(x:number,y:number,limit=232)=>{
    if(x<0||y<0||x>=w||y>=h)return false;
    const c=pixels[Math.floor(y)*w+Math.floor(x)];
    return (c&255)+(c>>>8&255)+(c>>>16&255)<=3*limit;
  };
  let budget=2*w*h;
  for(const bed of beds){
    if(bed.length!==4||!bed.every(valid))continue;
    const [a,b,c,d]=bed.map(p=>({x:p.x*w/100,y:p.y*h/100}));
    const len=distance(a,d),width=distance(d,c);
    if(len<29||len>86||width<.62*len||width>1.18*len||Math.abs(distance(b,c)-len)>1)continue;
    const ux=(d.x-a.x)/len,uy=(d.y-a.y)/len,vx=(c.x-d.x)/width,vy=(c.y-d.y)/width;
    if(Math.abs(ux*vx+uy*vy)>.035)continue;
    const foot={x:(c.x+d.x)/2,y:(c.y+d.y)/2};
    const at:Local=(s,z)=>({x:foot.x+ux*s+vx*z,y:foot.y+uy*s+vy*z});
    const origin=percent(foot);
    const clear=(q:Point[])=>{
      const center={x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2};
      const {l,r,t,b}=bounds(q);
      const crosses=(a:Point,b:Point)=>intersects(q[0],q[1],a,b)||intersects(q[1],q[2],a,b)||
        intersects(q[2],q[3],a,b)||intersects(q[3],q[0],a,b);
      return q.every(onSlab)&&onSlab(center)&&!occupied.some(o=>o.l<=r&&o.r>=l&&o.t<=b&&o.b>=t&&
        (insideRoom(center,o.q)||q.some(p=>insideRoom(p,o.q))||
         o.q.some((p,i)=>insideRoom(p,q)||crosses(p,o.q[(i+1)%o.q.length]))))&&
        !walls.some(({a,b})=>intersects(origin,center,a,b)||crosses(a,b));
    };
    const seat=bench((x,y)=>{const p=at(x,y);return ink(p.x,p.y,236);},at,len,width)?.map(percent);
    if(seat&&clear(seat)){out.benches.push(seat);occupied.push(bounds(seat));}

    // A round inset in a wider, rounded outline, flanked by two separate
    // seats. Detect the backs and preserve their individual printed angles.
    if((budget-=12*len*len)<0)continue;
    const parts=patches(box(at,.15*len,1.63*len,-2.14*len,2.14*len),ink,w,h,len);
    const groups:{table:Point[];chairs:Point[][]}[]=[];
    for(const disc of parts){
      const radius=Math.sqrt(disc.area/Math.PI)+.65;
      const forward=(disc.x-foot.x)*ux+(disc.y-foot.y)*uy;
      if(radius<.10*len||radius>.15*len||Math.abs(disc.width-disc.height)>2||
         disc.area<.64*disc.width*disc.height||disc.area>.92*disc.width*disc.height||
         forward<.48*len||forward>1.43*len)continue;
      const local:Local=(s,z)=>({x:disc.x+ux*s+vx*z,y:disc.y+uy*s+vy*z});
      const line=(s:number,z:number)=>{const p=local(s,z);return ink(p.x,p.y);};
      let ring=0;
      for(let i=0;i<32;i++){
        const angle=i*Math.PI/16;
        if([0,-.7,.7].some(k=>line((radius+k)*Math.cos(angle),(radius+k)*Math.sin(angle))))ring++;
      }
      if(ring<29)continue;
      const wallEdge=stroke(line,true,-.74*radius,.74*radius,1.94*radius,2.72*radius,19);
      const roomEdge=stroke(line,true,-.50*radius,.50*radius,-2.77*radius,-1.96*radius,16);
      if(wallEdge===undefined||roomEdge===undefined)continue;
      const chairs:Point[][]=[];
      let balance=0;
      for(const p of parts){
        const x=p.x-disc.x,y=p.y-disc.y,r=Math.hypot(x,y);
        const along=-(x*ux+y*uy)/radius,across=Math.abs(x*vx+y*vy)/radius;
        if(along<.53||along>1.55||across<2.08||across>3.1||p.area<.52*disc.area||p.area>1.1*disc.area)continue;
        const chair:Local=(s,z)=>({x:disc.x+(x*s-y*z)/r,y:disc.y+(y*s+x*z)/r});
        const mark=(s:number,z:number)=>{const q=chair(s,z);return ink(q.x,q.y);};
        const back=stroke(mark,true,-.7*radius,.7*radius,3.54*radius,4.35*radius,16);
        const low=stroke(mark,false,2.28*radius,3.40*radius,-1.38*radius,-.74*radius,15);
        const high=stroke(mark,false,2.28*radius,3.40*radius,.74*radius,1.38*radius,15);
        if(back===undefined||low===undefined||high===undefined)continue;
        // Match the armchair renderer: vertices 0–1 trace the back.
        chairs.push(box(chair,back,2.31*radius,low,high).map(percent));
        balance+=Math.sign(x*vx+y*vy);
      }
      if(chairs.length!==2||balance!==0)continue;
      // The first edge faces the wall, opposite the mattress.
      const half=(wallEdge-roomEdge)/2;
      const table=box(local,wallEdge,roomEdge,-half,half).map(percent);
      if(clear(table)&&chairs.every(clear))groups.push({table,chairs});
    }
    if(groups.length===1){
      const {table,chairs}=groups[0];
      out.roundTables.push(table);out.seats.push(...chairs);
      occupied.push(bounds(table),...chairs.map(bounds));
    }
  }
  return out;
}
