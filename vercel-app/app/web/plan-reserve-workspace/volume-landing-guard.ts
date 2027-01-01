import type {Point} from '../../../../lib/copilot/plan-intelligence';

// The open side faces the two flights. Keep the guard inside the other
// three edges, in the same depth buffer as the steps and landing.
export function landingGuard(q:Point[],sine:number,z:number,full:number,blue:boolean,
  strip:(a:Point,b:Point,g:number,low:number,high:number,body:[number,number,number],lid:[number,number,number])=>void){
  if(q.length!==4||sine<.01)return;
  const lerp=(a:Point,b:Point,t:number)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
  const center=lerp(lerp(q[0],q[2],.5),lerp(q[1],q[3],.5),.5);
  const pts=q.map(p=>lerp(p,center,.05));
  const len=(a:Point,b:Point)=>Math.hypot(a.x-b.x,(a.y-b.y)/sine);
  const gauge=len(q[2],q[3])*.017;
  if(gauge<.2)return;
  const rail=(a:Point,b:Point,low:number,high:number)=>strip(a,b,gauge,low,high,
    blue?[49,78,125]:[78,75,69],blue?[141,167,197]:[189,169,137]);
  const top=z+.30*Math.min(1,full);
  for(const [i,j] of [[0,3],[3,2],[2,1]]){
    const a=pts[i],b=pts[j],dt=gauge/len(a,b);
    if(!(dt>0&&dt<.5))continue;
    rail(a,b,top-.014,top);
    for(const t of i===3?[.33,.67]:[0,1])rail(lerp(a,b,t-dt*.5),lerp(a,b,t+dt*.5),z,top);
  }
}
