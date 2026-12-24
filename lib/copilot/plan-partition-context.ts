import type { Candidate } from './plan-proposals';

// Measure neighbouring partitions in screen-independent proportions. Use
// one contribution per side so dense title blocks do not dominate.
export function partitionContext(t:Candidate,pool:Candidate[]) {
  const w=t.u-t.x,h=t.v-t.y;
  const shared=[0,0,0,0],quality=[0,0,0,0],size=[0,0,0,0];
  let larger=0,split=0,nearest=10,opposed=0,parallel=0;
  for (const p of pool) {
    if(p===t)continue;
    const a=p.u-p.x,b=p.v-p.y;
    const x=Math.min(t.u,p.u)-Math.max(t.x,p.x),y=Math.min(t.v,p.v)-Math.max(t.y,p.y);
    const overlap=Math.max(x,0)*Math.max(y,0);
    if(overlap>.8*w*h)larger=Math.max(larger,p.area/t.area);
    if(overlap>.8*a*b)split=Math.max(split,p.area/t.area);
    if(overlap>.15*Math.min(w*h,a*b))continue;
    const dx=Math.abs((p.x+p.u-t.x-t.u)/2)/w,dy=Math.abs((p.y+p.v-t.y-t.v)/2)/h;
    const similar=Math.max(Math.abs(a/w-1),Math.abs(b/h-1))<.13;
    if(similar)nearest=Math.min(nearest,Math.max(dx,dy));
    const vertical=x>0 && y<.1*h;
    const gap=vertical?-y/h:-x/w;
    if(gap>.24||gap<-.08)continue;
    const same=vertical?x/w:y/h;
    if(same<.2)continue;
    const side=vertical?(p.y<t.y?0:1):(p.x<t.x?2:3);
    const support=same/(1+Math.abs(gap)*2);
    if(support>shared[side]){
      shared[side]=support;
      quality[side]=p.score;
      size[side]=Math.min(1,p.area/t.area,t.area/p.area);
    }
    if(similar)parallel++;
    if(same>.8 && p.votes>1)opposed++;
  }
  const summarize=(v:number[])=>[Math.max(...v),Math.min(...v),v.reduce((a,b)=>a+b)/4,
    Math.max(Math.min(v[0],v[1]),Math.min(v[2],v[3]))];
  return [...summarize(shared),...summarize(quality),...summarize(size),Math.min(5,larger),split,
    nearest,Math.min(opposed,4),Math.min(parallel,4)];
}
