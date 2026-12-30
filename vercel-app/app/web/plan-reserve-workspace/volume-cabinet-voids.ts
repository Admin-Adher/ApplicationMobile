import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

type Frame=(p:Point)=>{u:number;v:number};
type Ink=(u:number,v:number)=>number;

// A pair of adjacent casework symbols can merge into one negative ring.
// Require a single front, a stepped back, two separately closed empty
// cells and a shared crossbar. A plain rectangular shaft never qualifies.
// The caller checks containment, clearance and winding independently.
export function cabinetVoid(ink:Ink,frame:Frame,ring:Point[],walls:WallTrace[],w:number,h:number){
  if(ring.length!==8||w<9||w>18||h<21||h>36||h/w<1.75||h/w>2.65)return false;
  const corners=ring.map(frame);
  const rows=(u:number)=>corners.filter(p=>Math.abs(p.u-u)<.15).map(p=>p.v).sort((a,b)=>a-b);
  const face=rows(0),back=rows(w);
  if(face.length!==2||face[0]>.15||face[1]<h-.15||back.length!==2||
     back[0]<2||back[0]>h*.3||h-back[1]<2||h-back[1]>h*.3)return false;
  const inner=corners.filter(p=>p.u>.15&&p.u<w-.15);
  if(inner.length!==4)return false;
  const depth=inner[0].u,recess=rows(depth);
  if(depth<8||w-depth<.8||w-depth>3.5||recess.length!==4||
     [0,...back,h].some((v,i)=>Math.abs(v-recess[i])>.15))return false;

  // A short front against a much longer backing wall, joined by a
  // transverse return at one end. Reject any additional nearby divider.
  const lines=walls.map(l=>{
    const a=frame(l.a),b=frame(l.b);
    return {x:Math.min(a.u,b.u),X:Math.max(a.u,b.u),y:Math.min(a.v,b.v),Y:Math.max(a.v,b.v)};
  }).filter(l=>l.X> -6&&l.x<w+11&&l.Y> -7&&l.y<h+7);
  if(lines.length!==3)return false;
  const front=lines.find(l=>l.X-l.x<.6&&l.x>=-2&&l.X<0&&l.y< -1&&l.y> -7&&l.Y>h+1&&l.Y<h+9);
  const wall=lines.find(l=>l.X-l.x<.6&&l.x>w+2&&l.y< -h*.35&&l.Y>h*1.35);
  if(!front||!wall||!lines.some(l=>l.Y-l.y<.6&&Math.abs(l.y-front.y)<.8&&l.x< -2&&
    Math.abs(l.X-wall.x)<.8))return false;

  // The case fronts project beyond both cells, with a lighter parallel
  // stroke between two dark edges and clear floor immediately in front.
  const n=Math.round(depth),length=Math.round(h);
  for(let i=0;i<n;i++)if(ink(i,-1)<.6||ink(i,length)<.6)return false;
  const divider:number[]=[],edges=[0,0];
  for(let j=0;j<length;j++){
    if(ink(-5,j)>.2||ink(-4,j)<.57||ink(-2,j)<.6||ink(-1,j)<.6||
       ink(n,j)<.6||ink(n+1,j)<.6)return false;
    if(Math.min(ink(-4,j),ink(-2,j))-ink(-3,j)>.08)edges[j<length/2?0:1]++;
    let light=0,dark=0;
    for(let i=0;i<n;i++){
      const weight=ink(i,j);
      if(weight<.2)light++;
      if(weight>.48)dark++;
    }
    if(light===n)continue;
    if(dark!==n||Math.abs(j+.5-h/2)>2.5)return false;
    divider.push(j);
  }
  const last=divider[divider.length-1];
  return Math.min(...edges)>=length*.3&&divider.length>=2&&divider.length<=4&&
    last-divider[0]===divider.length-1&&Math.abs(divider[0]+last+1-length)<=2;
}
