import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {VolumeLevel} from './volume-geometry';

const axes=[[1,0],[0,1],[-1,0],[0,-1]];
type Tub=['bathTub',number[][]];

// A freestanding obround has two nested rims, a central drain and an
// independently legible diagonal mixer. No inference from available space.
export function liveTubSymbols(s:SheetPixels,level:VolumeLevel):Tub[]{
  const {width:w,height:h,pixels}=s;
  if(level.purpose==='ceiling'||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||
     Math.max(w,h)>2400||Math.min(w,h)<200||pixels.length!==w*h||level.rooms.length>500)return [];
  const light=(x:number,y:number)=>{
    x=Math.round(x);y=Math.round(y);
    if(x<0||y<0||x>=w||y>=h)return 255;
    const c=pixels[y*w+x];
    return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  const out:Tub[]=[];
  let budget=500000,centers=128;
  for(const room of level.rooms){
    if(room.kind!=='room'||!room.polygon?.length||room.polygon.length>256||room.candidate||
       room.inferred||room.learned||room.reference||room.axis||
       !/^(?:S\.?\s*S\b|BA[NÑ]O\b|BATHROOM\b|SALLE DE BAIN)/i.test(room.label))continue;
    const xs=room.polygon.map(p=>p.x*w/100),ys=room.polygon.map(p=>p.y*h/100);
    const l=Math.max(9,Math.ceil(Math.min(...xs))),r=Math.min(w-9,Math.floor(Math.max(...xs)));
    const t=Math.max(9,Math.ceil(Math.min(...ys))),b=Math.min(h-9,Math.floor(Math.max(...ys)));
    if(Math.min(r-l,b-t)<30||!Number.isFinite(l+r+t+b))continue;
    budget-=(r-l+1)*(b-t+1);
    if(budget<0)return [];
    const matches:Tub[]=[];
    for(let y=t;y<=b;y++)for(let x=l;x<=r;x++){
      const ink=light(x,y);
      if(ink>227||ink<130||light(x-5,y)<=227||light(x+5,y)<=227||
        light(x,y-5)<=227||light(x,y+5)<=227)continue;
      // Use the centroid of an isolated mark rather than the top row.
      // JPEG antialiasing can split that row after a quarter turn.
      let sum=0,cx=0,cy=0,outer=0;
      for(let j=-5;j<=5;j++)for(let i=-5;i<=5;i++){
        const c=light(x+i,y+j);
        if(c>227)continue;
        if(Math.abs(i)>4||Math.abs(j)>4||c<115)outer++;
        sum++;cx+=x+i;cy+=y+j;
      }
      if(outer||sum<7||sum>27)continue;
      const u=cx/sum,v=cy/sum;
      if(Math.round(u)!==x||Math.round(v)!==y)continue;
      if(--centers<0)return [];
      let best=0,hit:Tub|undefined;
      for(const [a,d] of axes)for(let size=27;size<=56;size++){
        const point=(i:number,j:number)=>[u+size*(i*a-j*d),v+size*(i*d+j*a)];
        const at=(i:number,j:number)=>{
          const [x,y]=point(i,j);
          return light(x,y);
        };
        // Require two dark ends and the short diagonal between them.
        const end=(p:number,q:number)=>Math.min(...[-1,0,1].flatMap(i=>[-1,0,1].map(j=>at(p+i/size,q+j/size))));
        if(end(.84,.206)>120||end(1.03,.41)>120||end(.937,.31)>205)continue;
        const rim=(flat:number,radius:number,wide:number)=>{
          let n=0,clear=0;
          function sample(x:number,y:number,dx:number,dy:number){
            const value=(k:number)=>at(x+k*dx/size,y+k*dy/size);
            if(Math.min(value(-1),value(0),value(1))<231)n++;
            if(value(-wide)>233)clear++;
          }
          for(const sign of [-1,1]){
            for(let i=-4;i<=4;i++)sample(flat*i/5,radius*sign,0,sign);
            for(let i=-4;i<=4;i++){
              const dx=sign*Math.cos(i*.32),dy=Math.sin(i*.32);
              sample(flat*sign+radius*dx,radius*dy,dx,dy);
            }
          }
          return n>=30&&clear>=28?n+clear:0;
        };
        const bowl=rim(.378,.246,3);
        if(!bowl)continue;
        const rail=rim(.594,.456,4);
        if(!rail||rail+bowl<=best)continue;
        best=rail+bowl;
        hit=['bathTub',[[-1.09,-.5],[1.09,-.5],[1.09,.5],[-1.09,.5]].map(([i,j])=>{
          const [x,y]=point(i,j);
          return [100*(x+.5)/w,100*(y+.5)/h];
        })];
      }
      if(hit&&!matches.some(([,q])=>Math.hypot((q[0][0]-hit![1][0][0])*w,(q[0][1]-hit![1][0][1])*h)<400))matches.push(hit);
    }
    if(matches.length===1)out.push(matches[0]);
  }
  return out;
}
