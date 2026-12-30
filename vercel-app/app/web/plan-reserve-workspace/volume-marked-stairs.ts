import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point, PlanAnalysis } from '../../../../lib/copilot/plan-intelligence';
import type { StairFlight } from './volume-stairs';
import type { WallTrace } from './volume-walls';

// The letter beside a line can just as easily label an axis. Use it to
// locate a search window only. Require a central stroke with a terminal
// dot, two continuing rails, individual treads and an independent mate.
export function markedArrivals(sheet:SheetPixels,lines:PlanAnalysis['lines'],walls:WallTrace[]){
  if(!Array.isArray(lines)||lines.length>12000||!walls.length||walls.length>512)return;
  const labels=lines.filter(l=>Array.isArray(l)&&Number.isFinite(l[0])&&Number.isFinite(l[1])&&
    l[0]>0&&l[0]<100&&l[1]>0&&l[1]<100&&typeof l[2]==='string'&&l[2].length<12&&
    /^(B|BAJA|DOWN|DESCENTE)$/i.test(l[2].trim()));
  if(labels.length<2||labels.length>12)return;
  const {width:w,height:h,pixels}=sheet;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<50||
    Math.max(w,h)>2400||w*h!==pixels.length)return;
  const tone=(x:number,y:number)=>{
    if(x<0||y<0||x>=w||y>=h)return 255;
    const c=pixels[Math.floor(y)*w+Math.floor(x)];
    return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  function scan(x:number,y:number,vertical:boolean,dir:number){
    const read=vertical?(d:number,t:number)=>tone(x+d,y+dir*t):(d:number,t:number)=>tone(x+dir*t,y+d);
    // Fit the printed centre line first, then sample the steps normal to
    // it. Keep the two axes in pixels until the four corners are known.
    let slope=0,offset=0,best=0;
    for(let i=-6;i<=6;i++)for(let j=-4;j<=4;j+=.5){
      let weight=0;
      for(let t=13;t<=65;t+=2)weight+=Math.max(0,200-read(j+i*t/50,t));
      if(weight>best||(weight===best&&Math.abs(j)<Math.abs(offset))){best=weight;slope=i/50;offset=j;}
    }
    if(best<27*90)return;
    const k=1/Math.hypot(1,slope);
    const at=(d:number,t:number)=>read(offset+(d+t*slope)*k,(t-d*slope)*k);
    const point=(d:number,t:number)=>{
      const u=offset+(d+t*slope)*k,v=dir*(t-d*slope)*k;
      return {x:(x+(vertical?u:v))*100/w,y:(y+(vertical?v:u))*100/h};
    };
    const flank=(sign:number)=>{
      for(let i=7;i<=24;i++){
        let ink=0;
        for(let t=14;t<64;t++)if(at(sign*i,t)<170)ink++;
        if(ink>=44)return i;
      }
      return 0;
    };
    const a=flank(-1),b=flank(1);
    if(!a||!b||Math.abs(a-b)>3)return;
    const half=(a+b)/2;
    const contrast=(t:number)=>{
      let sum=0,n=0;
      for(let d=-a+2;d<=b-2;d++)if(Math.abs(d)>1){
        sum+=at(d,t);n++;
      }
      return sum/n;
    };
    const rows:number[]=[];
    for(let t=3;t<=240;t++){
      const ink=contrast(t);
      if(ink>(t<15?185:155)||ink>contrast(t-1)||ink>=contrast(t+1)||
          Math.max(contrast(t-2),contrast(t+2))<185)continue;
      if(rows.length&&t-rows[rows.length-1]<4)continue;
      if(rows.length&&t-rows[rows.length-1]>half*.8)break;
      rows.push(t);
    }
    if(rows.length<12||rows[0]>15)return;
    const start=rows[0];
    // Stop at the first missing rung. A partial flight, the start of
    // another flight or a landing line cannot complete the pattern.
    let end=0,steps=0;
    for(let i=rows.length-1;i>=11;i--){
      const pitch=(rows[i]-start)/i;
      if(i>32||pitch<4||pitch<half*.31||pitch>half*.78||
        rows.slice(0,i+1).some((r,n)=>Math.abs(start+n*pitch-r)>1.35))continue;
      end=rows[i];steps=i;break;
    }
    if(!steps||contrast(start-2)<200||contrast(end+3)<190)return;
    const pitch=(end-start)/steps;
    let rail=0,center=0,spaces=0,dot=0;
    for(let t=start;t<=end;t++){
      if([-a,b].every(d=>Math.min(at(d-1,t),at(d,t),at(d+1,t))<175))rail++;
      if(Math.min(at(-1,t),at(0,t),at(1,t))<175)center++;
    }
    for(let i=0;i<steps;i++)if(contrast(start+(i+.5)*pitch)>185)spaces++;
    for(let t=start-1;t<=start+1;t++){
      let width=0;
      for(let d=-2;d<=2;d++)if(at(d,t)<95)width++;
      if(width>=3&&at(-4,t)>85&&at(4,t)>85&&contrast(t)>85)dot++;
    }
    if(!dot||rail<(end-start)*.93||center<(end-start)*.88||spaces<steps*.85)return;
    // The central stroke must stop at both ends. Reject a continuing
    // grid or a truncated flight with a broken transverse line.
    for(const t of [start-3,end+4]){
      if(Math.max(at(0,t),at(0,t+1))<155||[-a,b].every(d=>at(d,t)<120)&&contrast(t)<195)return;
    }
    if(contrast(end+pitch)<160)return;
    const mid=point(0,(end+start)/2);
    const cut=new Set<WallTrace>();
    let attached=false;
    const local=(p:Point)=>{
      const dx=p.x*w/100-x,dy=p.y*h/100-y;
      const d=(vertical?dx:dy)-offset,t=(vertical?dy:dx)*dir;
      return {d:(d-t*slope)*k,t:(t+d*slope)*k};
    };
    for(const line of walls){
      const p=local(line.a),q=local(line.b);
      const l=Math.min(p.d,q.d),r=Math.max(p.d,q.d),low=Math.min(p.t,q.t),high=Math.max(p.t,q.t);
      const overlap=Math.min(high,end)-Math.max(low,start);
      if(overlap>(end-start)*.42&&l*r>0&&Math.abs(l-r)<half*.45&&
        Math.abs(Math.abs((l+r)/2)-half)<half*.55)attached=true;
      if(r<-a+2||l>b-2||high<=start+1.5||low>=end-1.5)continue;
      // Only a short stroke spanning the rails at a measured tread may
      // be discarded. An interior partition or a long crossing vetoes it.
      if(high-low>1.5||Math.min(contrast(low-2),contrast(high+2))<180||l>2-a||r<b-2||l< -a-7||r>b+7||
         !rows.slice(1,steps).some(t=>Math.abs(t-low)<1.5))return;
      cut.add(line);
    }
    if(!attached)return;
    const first=dir>0?start:end,last=dir>0?end:start;
    const run:StairFlight={poly:[point(-a,first),point(b,first),point(b,last),point(-a,last)],
      steps,arrival:true,ascent:dir>0?-1:1,inferred:true};
    const pad=[point(-a,start-pitch),point(b,start-pitch),point(b,end+pitch),point(-a,end+pitch)];
    return {run,cut,mid,pad,vertical,dir,pitch,half};
  }
  const matches=[];
  for(const [u,v] of labels){
    const hits=[];
    for(const vertical of [true,false])for(const dir of [-1,1]){
      const hit=scan(u*w/100,v*h/100,vertical,dir);
      if(hit)hits.push(hit);
    }
    if(hits.length>1)return;
    if(hits.length)matches.push(hits[0]);
  }
  if(matches.length!==2)return;
  const [a,b]=matches;
  if(a.vertical!==b.vertical||a.dir===b.dir||a.run.steps!==b.run.steps||
    Math.abs(a.pitch-b.pitch)>.08*a.pitch||Math.abs(a.half-b.half)>.2*a.half||
    Math.abs(a.vertical?(a.mid.x-b.mid.x)*w:(a.mid.y-b.mid.y)*h)/100<5*a.half)return;
  return {runs:matches.map(m=>m.run),pads:matches.map(m=>m.pad),
    walls:walls.filter(w=>!a.cut.has(w)&&!b.cut.has(w))};
}
