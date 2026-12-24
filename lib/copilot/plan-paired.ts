import type { Candidate } from './plan-proposals';

// A restored wall can move slightly. Measure corroboration for each
// side independently and penalize mergers with adjacent rooms.
export function pairedEdges(a:Candidate,other:Candidate[]) {
  const w=a.u-a.x,h=a.v-a.y,area=w*h;
  if(!(area>0))return [];
  let iou=0,match:Candidate|undefined,competing=0,split=0;
  const support=[0,0,0,0],evidence=[0,0,0,0];
  for(const b of other) {
    const x=Math.min(a.u,b.u)-Math.max(a.x,b.x),y=Math.min(a.v,b.v)-Math.max(a.y,b.y);
    if(!(x>0&&y>0))continue;
    const overlap=x*y,footprint=(b.u-b.x)*(b.v-b.y);
    const agreement=overlap/(area+footprint-overlap);
    if(agreement>iou){iou=agreement;match=b;}
    if(overlap>.8*footprint&&footprint<.68*area)split+=overlap/area;
    if(overlap>.6*area&&agreement<.75)competing++;
    const offsets=[Math.abs(a.x-b.x)/w,Math.abs(a.u-b.u)/w,Math.abs(a.y-b.y)/h,Math.abs(a.v-b.v)/h];
    for(let i=0;i<4;i++){
      const length=i<2?y/h:x/w;
      const weight=length/(1+offsets[i]*8);
      support[i]=Math.max(support[i],weight);
      evidence[i]=Math.max(evidence[i],weight*b.score*Math.min(3,b.votes));
    }
  }
  const summary=(v:number[])=>[Math.min(...v),Math.max(...v),v.reduce((s,n)=>s+n)/4,
    Math.min(Math.max(v[0],v[1]),Math.max(v[2],v[3]))];
  const b=match;
  return [...summary(support),...summary(evidence),Math.min(3,competing),Math.min(2,split),
    b?Math.min(10,b.poly.length)-Math.min(10,a.poly.length):0,
    b?Math.abs(b.score-a.score):1,
    b?Math.max(Math.abs(a.x-b.x)/w,Math.abs(a.u-b.u)/w,Math.abs(a.y-b.y)/h,Math.abs(a.v-b.v)/h):1,
    b?Math.min(4,b.votes)+Math.min(4,a.votes):0];
}
