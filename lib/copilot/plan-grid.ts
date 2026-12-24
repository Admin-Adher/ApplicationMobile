import type { Point } from './plan-intelligence';

type Box={poly:Point[],x:number,y:number,u:number,v:number};

// A row of near-identical guest rooms is plausible. Flag plain cells
// only if two complete rows of three (or the transpose) have matching
// dimensions and consistent spacing, including corner cells.
export function repeatedCell(poly:Point[],pool:Box[]):boolean{
  if(poly.length!==4 || pool.length<6)return false;
  const xs=poly.map(p=>p.x),ys=poly.map(p=>p.y);
  const x=Math.min(...xs),y=Math.min(...ys);
  const w=Math.max(...xs)-x,h=Math.max(...ys)-y;
  if(w<=0||h<=0)return false;
  const near:{dx:number,dy:number}[]=[];
  for(const p of pool){
    if(p.poly.length!==4||Math.abs((p.u-p.x)/w-1)>.09||Math.abs((p.v-p.y)/h-1)>.09)continue;
    const dx=((p.u+p.x)*.5-x)/w-.5,dy=((p.v+p.y)*.5-y)/h-.5;
    if(Math.abs(dx)<=3&&Math.abs(dy)<=3)near.push({dx,dy});
  }
  if(near.length<6)return false;
  const pitch=(d:number)=>Math.abs(d)>.93 && Math.abs(d)<1.45;
  const has=(a:number,b:number)=>near.some(({dx,dy})=>Math.abs(dx-a)<.09&&Math.abs(dy-b)<.09);
  for(const {dx}of near.filter(p=>pitch(p.dx)&&Math.abs(p.dy)<.07)){
    for(const {dy}of near.filter(p=>pitch(p.dy)&&Math.abs(p.dx)<.07)){
      if(!has(dx,dy))continue;
      if([2,-1].some(n=>(has(n*dx,0)&&has(n*dx,dy))||(has(0,n*dy)&&has(dx,n*dy))))return true;
    }
  }
  return false;
}
