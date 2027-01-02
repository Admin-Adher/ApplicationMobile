import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';

// A slanted backing can miss a rigid pixel grid. Require a second
// bowl and a continuous band of ink extending behind both fixtures.
export function sharedBacking(at:(t:number,d:number)=>number,length:number,offset:number){
  if(!offset||Math.abs(offset)<length||Math.abs(offset)>3*length)return false;
  for(let i=0;i<5;i++){
    const t=-length*(.92+i*.055);
    let joined=0;
    for(let j=-4;j<=20;j++){
      const d=offset*j/16;
      if(at(t,d)<145&&(at(t-1,d)<145||at(t+1,d)<145))joined++;
    }
    if(joined>=23)return true;
  }
  return false;
}

// A thin dashed annotation can be mistaken for the edge of a room.
// Repair only a shallow notch within one outer ring. A heavy wall
// must span its entire base with perpendicular returns at both ends.
// Never close a separate hole, join floors, or span a blank strip.
export function restoreNotches(sheet:SheetPixels,slab:Uint8Array,rings:Point[][]){
  const {width:w,height:h,pixels}=sheet;
  if(!rings.length||rings.length>128||pixels.length!==w*h||slab.length!==w*h||
    rings.reduce((n,r)=>n+r.length,0)>4096)return false;
  const dark=(k:number)=>{
    const p=pixels[k];
    return (p&255)+(p>>>8&255)+(p>>>16&255)<3*145;
  };
  let repaired=false,budget=160;
  for(const ring of rings){
    const area=ring.reduce((sum,a,i)=>{
      const b=ring[(i+1)%ring.length];return sum+a.x*b.y-b.x*a.y;
    },0);
    if(!(area>0))continue;
    for(let i=0;i<ring.length;i++){
      const a=ring[i],b=ring[(i+1)%ring.length];
      const dx=Math.round((b.x-a.x)*w/100),dy=Math.round((b.y-a.y)*h/100);
      const n=Math.abs(dx)+Math.abs(dy);
      if(dx&&dy||n<60||n>160)continue;
      if(--budget<0)return repaired;
      const u=Math.sign(dx),v=Math.sign(dy),along=u+w*v,out=v-w*u;
      const x=Math.round(a.x*w/100)-(u<0||v>0?1:0),y=Math.round(a.y*h/100)-(v<0||u<0?1:0);
      if(Math.min(x,x+dx,y,y+dy,w-x,w-x-dx,h-y,h-y-dy)<30)continue;
      const at=(j:number,t:number)=>x+y*w+j*along+t*out;
      let base=0;
      for(let j=0;j<n;j++){
        const k=at(j,0);
        if(slab[k]&&!slab[k+out]&&dark(k)&&dark(k-out)&&dark(k-2*out))base++;
      }
      if(base<n*.95)continue;
      const distances:number[]=[];
      for(let j=0;j<n;j++){
        let t=1;
        while(t<=24&&!slab[at(j,t)])t++;
        distances.push(t);
      }
      const depth=distances.slice().sort((x,y)=>x-y)[Math.floor(n/2)]-1;
      if(depth<7||depth>20||depth*4>n||depth*10<n)continue;
      let facing=0,line=0,thin=0,ends=0,trace=0;
      for(let j=0;j<n;j++){
        const t=distances[j];
        if(Math.abs(t-depth-1)>2||!slab[at(j,t+4)])continue;
        facing++;
        if(dark(at(j,depth))){
          line++;
          if(!dark(at(j,depth-1))&&!dark(at(j,depth+1)))thin++;
        }
        // Independent ink must cross the erroneous edge into the gap.
        if(dark(at(j,depth-2))&&dark(at(j,depth-3)))trace++;
      }
      if(facing<n*.82||line<n*.55||line>facing*.94||thin<line*.6||trace<2)continue;
      // The mouth of the notch can be open at either end. Require a
      // continuous strip up to the existing return at the other end.
      const first=distances.findIndex(t=>t<=depth+3);
      let last=n-1;
      while(last>=0&&distances[last]>depth+3)last--;
      if(first<0||last-first<n*.8||distances.slice(first,last+1).some(t=>t>depth+3))continue;
      for(const end of [0,n-1]){
        for(let j=-3;j<=3;j++){
          let side=0;
          for(let t=1;t<=depth;t++)if(dark(at(end+j,t)))side++;
          if(side>=depth*.78){ends++;break;}
        }
      }
      if(ends!==2)continue;
      for(let j=first;j<=last;j++){
        for(let t=1;t<Math.max(depth+1,distances[j]);t++)slab[at(j,t)]=1;
      }
      repaired=true;
    }
  }
  return repaired;
}
