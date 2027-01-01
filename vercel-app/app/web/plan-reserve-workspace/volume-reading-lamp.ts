import type {Point} from '../../../../lib/copilot/plan-intelligence';
type Color=[number,number,number];
// The shade is centred on the actual tabletop, in its projected basis.
// The printed circle specifies a lamp, not an exact product or height.
export function readingLamp(q:Point[],panel:(q:Point[],z:number,h:number,c:Color,lid:Color)=>void,
  top:number,blue:boolean,detail:boolean){
  if(q.length!==4||!q.every(p=>Number.isFinite(p.x+p.y))||!(top>0&&top<1))return;
  const [a,b,,d]=q,ux=b.x-a.x,uy=b.y-a.y,vx=d.x-a.x,vy=d.y-a.y;
  if(Math.abs(ux*vy-uy*vx)<1)return;
  const gold:Color=blue?[126,159,198]:[174,125,65],rim:Color=blue?[189,213,241]:[228,194,139];
  const linen:Color=blue?[196,214,238]:[232,217,186],light:Color=blue?[228,238,253]:[255,247,221];
  const n=detail?20:10;
  const disc=(r:number,z:number,h:number,body:Color,lid:Color)=>panel(Array.from({length:n},(_,i)=>{
    const angle=i*2*Math.PI/n,u=.5+r*Math.cos(angle),v=.5+r*Math.sin(angle);
    return {x:a.x+ux*u+vx*v,y:a.y+uy*u+vy*v};
  }),top*(1+z),top*(1+h),body,lid);
  disc(.19,0,.048,gold,rim);
  disc(.135,.048,.083,linen,light);
  disc(.037,.083,.50,gold,rim);
  disc(.34,.48,.50,gold,rim);
  const steps=detail?10:3;
  for(let i=0;i<steps;i++)disc(.339-.084*i/steps,.5+.36*i/steps,.5+.36*(i+1)/steps,linen,light);
  disc(.256,.86,.88,rim,rim);
  disc(.228,.88,.882,linen,light);
  disc(.048,.882,.917,gold,rim);
}
