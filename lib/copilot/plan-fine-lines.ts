import { inside,type SheetPixels } from './plan-extract-raster';
import type { Interior, PlanFeature } from './plan-intelligence';

// In reflected ceiling plans, a thin dimension or finish line across
// a terrace can cut a real space in two. Only withhold the resulting
// anonymous fragment when the side walls visibly continue past one end.
export function isFineLineFragment(sheet:SheetPixels,features:PlanFeature[],area:Interior){
  const p=area.polygon;
  if(area.clue!=='closed'||area.terrace||area.sanitary||area.wet||area.sharedFor||area.outlineFor||
     !p||p.length<4||p.length>20||features.some(f=>f.kind==='room'&&inside(f,p)))return false;
  const {width:w,height:h,pixels}=sheet,m=Math.max(w,h);
  if(!Number.isInteger(w)||!Number.isInteger(h)||w*h!==pixels.length||
     Math.min(w,h)<200||m>8192||w*h>4_000_000)return false;
  const q=p.map(v=>({x:v.x*w/100,y:v.y*h/100}));
  let double=0;
  for(let i=0;i<q.length;i++){
    const a=q[i],b=q[(i+1)%q.length];
    if(!(a.x>0&&a.x<w&&a.y>0&&a.y<h)||a.x!==b.x&&a.y!==b.y)return false;
    double+=a.x*b.y-b.x*a.y;
  }
  const xs=q.map(v=>v.x),ys=q.map(v=>v.y);
  const x=Math.min(...xs),y=Math.min(...ys),dx=Math.max(...xs)-x,dy=Math.max(...ys)-y;
  const width=Math.max(dx,dy),depth=Math.min(dx,dy);
  if(width<m*.06||depth<m*.034||width<depth*1.17||width>depth*2.6||
     Math.abs(double)<width*depth*1.79)return false;
  const step=Math.max(2,Math.round(m*.0025));
  function ink(a:number,b:number){
    const i=Math.round(x+(dx>dy?a:b)),j=Math.round(y+(dx>dy?b:a));
    if(i<0||j<0||i>=w||j>=h)return 255;
    const c=pixels[j*w+i];
    return c>>>24?((c&255)+(c>>>8&255)+(c>>>16&255))/3:255;
  }
  // Opposite thin rules must both be visible, yet have much less
  // supporting ink than the two parallel walls they meet.
  for(const end of [0,depth]){
    let thin=0,visible=0;
    for(let i=0;i<width;i++){
      let weight=0,peak=255;
      for(let j=-step;j<=step;j++){
        const v=ink(i,end+j);
        weight+=Math.max(0,1-v/246);peak=Math.min(peak,v);
      }
      if(weight<1.7)thin++;
      if(peak<198)visible++;
    }
    if(visible<width*.82||thin<width*.58)return false;
  }
  for(const edge of [0,width]){
    let thick=0;
    for(let i=0;i<depth;i++){
      let hits=0;
      for(let j=-step;j<=step;j++)if(ink(edge+j,i)<155)hits++;
      if(hits>=2)thick++;
    }
    if(thick<depth*.76)return false;
  }
  function extendsAt(start:number,sign:number){
    const reach=Math.ceil(depth*.75);
    for(const edge of [0,width]){
      let longest=0;
      for(let i=-step*4;i<=step*4;i++){
        let support=0;
        for(let j=1;j<=reach;j++)if(ink(edge+i,start+j*sign)<155)support++;
        longest=Math.max(longest,support);
      }
      if(longest<reach*.87)return false;
    }
    return true;
  }
  return extendsAt(0,-1)!==extendsAt(depth,1);
}
