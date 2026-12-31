import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];

// Two leaves give just one travel mark. Require two continuous rails
// extending from a measured slider, a change of overlap at half span
// and a short arrow pointing from the clear leaf to the stacked leaf.
function twoLeaves(start:number,length:number,ink:(t:number,d:number)=>number){
  const mean=(d:number,left:number,right:number)=>{
    const lo=Math.round(start+length*left),hi=Math.round(start+length*right);
    let sum=0;
    for(let i=lo;i<hi;i++)sum+=ink(i,d);
    return sum/(hi-lo);
  };
  const rail=(d:number)=>mean(d,.05,.46)<65&&mean(d,.54,.95)<65&&
    [-1,0,1].some(shift=>mean(d+shift,-.42,-.16)<65);
  const arrow=(d:number)=>mean(d,.12,.37)<135&&mean(d,.035,.085)>185&&
    mean(d,.42,.48)>185&&mean(d,.55,.92)>185&&
    mean(d+1,.34,.395)<100&&mean(d+1,.2,.29)>145&&mean(d+1,.1,.15)>145;
  for(let low=-6;low<=0;low++){
    if(!rail(low))continue;
    for(let high=low+3;high<=Math.min(low+6,3);high++){
      if(!rail(high))continue;
      const channel=(a:number,b:number)=>{
        let value=0;
        for(let d=low+1;d<high;d++)value+=mean(d,a,b);
        return value/255;
      };
      if(channel(.08,.26)<.43||channel(.28,.44)<.43||channel(.55,.93)>.21)continue;
      for(let d=high+1;d<=high+5;d++)if(arrow(d))return true;
    }
  }
  return false;
}

// The wall tracer can split a long bay where a partition ends on its
// track. Test only short, aligned neighbours between two actual returns.
// The caller checks the resulting spans against slab edges and furniture.
export function adjacentGlazing(sheet:SheetPixels,level:VolumeLevel,supported:(p:Point)=>boolean){
  const {width:w,height:h,pixels}=sheet,original=level.structuralWalls??[];
  const seeds=(level.sliders??[]).filter(s=>s.panels===3);
  const blocked=[level.jambs,level.doors,level.passages,level.openings,level.sliders,level.thresholds,level.rails,level.posts,
    level.halls,level.slidingAccess,level.suiteAccess,level.sideAccess,level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  if(!seeds.length||seeds.length>80||!original.length||original.length>512||blocked.length>512||
     !Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<100||Math.max(w,h)>2400||
     w*h>4e6||pixels.length!==w*h)return;
  const valid=(p:Point)=>p&&p.x>=0&&p.x<100&&p.y>=0&&p.y<100;
  if([...original,...blocked].some(e=>!valid(e.a)||!valid(e.b)))return;
  const sliders:(WallTrace & {panels:number})[]=[];
  let walls=original,budget=64;
  for(const seed of seeds)for(const end of [seed.a,seed.b]){
    const base=end===seed.a?seed.b:seed.a;
    const x=end.x*w/100,y=end.y*h/100,dx=x-base.x*w/100,dy=y-base.y*h/100;
    const width=Math.hypot(dx,dy);
    if(width<54||width>210)continue;
    const u=dx/width,v=dy/width;
    const project=(p:Point)=>{
      const i=p.x*w/100-x,j=p.y*h/100-y;
      return {t:u*i+v*j,d:u*j-v*i};
    };
    const frame=(wall:WallTrace)=>({wall,a:project(wall.a),b:project(wall.b)});
    const traces=walls.map(frame);
    for(const {wall,a,b} of traces){
      const [first,last]=a.t<b.t?[a,b]:[b,a];
      if(Math.abs(first.t)>5||last.t<width*.44||last.t>width*.85||
         Math.max(Math.abs(first.d),Math.abs(last.d))>2||Math.abs(first.d-last.d)>1.5)continue;
      if(--budget<0)return;
      const returns=traces.flatMap(({a,b})=>{
        const [tip,back]=Math.abs(a.d)<Math.abs(b.d)?[a,b]:[b,a];
        if(Math.abs(tip.d)>2||Math.abs(back.d)<7||Math.abs(tip.t-back.t)>.05*Math.abs(back.d-tip.d))return [];
        return [{...tip,side:Math.sign(back.d)}];
      });
      const near=returns.filter(r=>r.t>=0&&r.t<=6&&r.t>=first.t);
      const far=returns.filter(r=>r.t<=last.t&&r.t>=last.t-4);
      if(near.length!==1||far.length!==1||near[0].side!==far[0].side)continue;
      const left=near[0],right=far[0],length=right.t-left.t;
      if(length<36||length>100||length<width*.4||length>width*.8)continue;
      const crosses=({a,b}:ReturnType<typeof frame>)=>Math.max(a.t,b.t)>left.t+1&&
        Math.min(a.t,b.t)<right.t-1&&Math.min(a.d,b.d)<=2&&Math.max(a.d,b.d)>=-2;
      if(traces.some(f=>f.wall!==wall&&crosses(f))||[...blocked,...sliders].some(s=>crosses(frame(s))))continue;
      const ink=(t:number,d:number)=>{
        const i=Math.floor(x+u*t+v*d*left.side),j=Math.floor(y+v*t-u*d*left.side);
        if(i<0||i>=w||j<0||j>=h)return NaN;
        const c=pixels[j*w+i];
        return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      if(!twoLeaves(left.t,length,ink))continue;
      // The returns measure the ends, but their independently rounded
      // tips must not introduce a kink in the continuous rail.
      const at=(t:number)=>({x:(x+u*t)*100/w,y:(y+v*t)*100/h});
      if(![0,.25,.5,.75,1].every(t=>supported(at(left.t+t*length))))continue;
      const start=at(left.t),stop=at(right.t);
      const next=walls.filter(l=>l!==wall);
      if(left.t>Math.max(0,first.t)+.5)next.push({a:first.t<=0?end:at(first.t),b:start});
      if(last.t>right.t+.5)next.push({a:stop,b:at(last.t)});
      if(next.length>512||sliders.length>=12)return;
      walls=next;
      sliders.push({a:start,b:stop,panels:2});
      break;
    }
  }
  if(sliders.length)return {walls,sliders};
}
