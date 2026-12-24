import type { SheetPixels } from './plan-extract-raster';
import type { Fixture } from './plan-fixtures';
import type { Candidate } from './plan-proposals';
import {enclosureProfile} from './plan-profile';

export function regionInputs(sheet:SheetPixels,t:Candidate,pool:Candidate[],fixtures:Fixture[]){
  const values=enclosureProfile(sheet,t.poly,fixtures);
  if(!values)return;
  const w=t.u-t.x,h=t.v-t.y;
  let twins=0,grid=0,neighbours=0,variants=0,within=0,around=0;
  for(const p of pool){
    if(p===t)continue;
    const dx=Math.abs((p.x+p.u-t.x-t.u)/2)/w,dy=Math.abs((p.y+p.v-t.y-t.v)/2)/h;
    if(dx<2&&dy<2)neighbours++;
    if(Math.abs((p.u-p.x)/w-1)<.09&&Math.abs((p.v-p.y)/h-1)<.09){
      twins++;
      if(dx<.08&&dy<2.4||dx<2.4&&dy<.08)grid++;
    }
    const overlap=Math.max(0,Math.min(p.u,t.u)-Math.max(p.x,t.x))*Math.max(0,Math.min(p.v,t.v)-Math.max(p.y,t.y));
    if(overlap>w*h*.5)variants++;
    if(overlap>w*h*.9)around++;
    if(overlap>(p.u-p.x)*(p.v-p.y)*.9)within++;
  }
  values.push(Math.round(t.score*1000)/1000,Math.min(5,t.votes),Math.min(5,twins),Math.min(4,grid),
    Math.min(20,neighbours),Math.min(6,variants),Math.min(5,within),Math.min(4,around));
  const size=Math.sqrt(t.area);
  const sizes=pool.map(p=>Math.sqrt(p.area)).sort((a,b)=>a-b);
  const poolScore=pool.reduce((a,p)=>a+p.score,0)/pool.length;
  const relative=(v:number)=>Math.round(v*1000)/1000;
  values.push(...[.5,.75,.9].map(q=>relative(size/sizes[Math.floor(sizes.length*q)])),
    relative(sizes.filter(n=>n<size).length/sizes.length),relative(t.score-poolScore),
    relative(pool.filter(p=>p.score<t.score).length/pool.length));
  return values;
}
