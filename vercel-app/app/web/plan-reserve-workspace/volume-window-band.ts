import type {Point} from '../../../../lib/copilot/plan-intelligence';

// Resolve both jambs on the unforeshortened plan, including wall linings.
// Where the wall changes thickness, keep the frame within both reveals.
export function windowBand(a:Point,b:Point,walls:readonly {a:Point;b:Point;gauge?:number}[],tilt:number,gauge:number){
  const sin=Math.sin(tilt),dx=b.x-a.x,dy=(b.y-a.y)/sin,L=Math.hypot(dx,dy);
  const fallback={a,b,depth:gauge};
  if(!(sin>.001&&L>.1))return fallback;
  const local=(p:Point)=>{
    const x=p.x-a.x,y=(p.y-a.y)/sin;
    return {u:(x*dx+y*dy)/L,v:(y*dx-x*dy)/L};
  };
  const bounds=[0,L].map((t,i)=>{
    let low=Infinity,high=-Infinity;
    for(const w of walls){
      const [p,q]=[local(w.a),local(w.b)].sort((p,q)=>p.u-q.u);
      const end=i?p:q;
      if(Math.abs(end.u-t)>.12*L||Math.abs(end.v)>.48*L||q.u-p.u<.1*L||
         Math.abs(p.v-q.v)>.1*(q.u-p.u))continue;
      const half=(w.gauge??gauge)/2;
      low=Math.min(low,end.v-half); high=Math.max(high,end.v+half);
    }
    return {low,high};
  }).filter(r=>r.low<r.high);
  const low=Math.max(...bounds.map(r=>r.low)),high=Math.min(...bounds.map(r=>r.high));
  if(!bounds.length||low>=high)return fallback;
  const offset=(low+high)/(2*L);
  const move=(p:Point)=>({x:p.x-offset*dy,y:p.y+offset*dx*sin});
  return {a:move(a),b:move(b),depth:high-low};
}
