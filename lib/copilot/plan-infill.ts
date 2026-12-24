import { contour,crosses,inside,type SheetPixels } from './plan-extract-raster';
import { fillSpans } from './plan-enclosures';
import type { Interior, PlanFeature, Point } from './plan-intelligence';

// Look for a missing room between already traced, labelled rooms. A shared
// partition face must run alongside a wall, not just touch at a corner.
function along(a:Point[],b:Point[],aspect:number){
  for(let i=0;i<a.length;i++){
    const p=a[i],q=a[(i+1)%a.length],horizontal=p.y===q.y;
    const axis=horizontal?'x':'y',normal=horizontal?'y':'x';
    const min=.7/(horizontal?1:aspect),reach=.55/(horizontal?aspect:1);
    if(Math.abs(p[axis]-q[axis])<min)continue;
    for(let j=0;j<b.length;j++){
      const u=b[j],v=b[(j+1)%b.length];
      if(Math.abs(u[normal]-p[normal])>reach||Math.abs(v[normal]-p[normal])>reach)continue;
      const from=Math.max(Math.min(p[axis],q[axis]),Math.min(u[axis],v[axis]));
      const to=Math.min(Math.max(p[axis],q[axis]),Math.max(u[axis],v[axis]));
      if(to-from>=min)return true;
    }
  }
  return false;
}

// A conservative supplementary pass for dense plans where a short jamb
// and several doors break a partition into short runs. It cannot supply
// a room name or an assignment. The normal overlap and review rules apply.
export function adjacentInteriors(sheet:SheetPixels,features:PlanFeature[],primary:Interior[]=[]):Interior[]{
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  const known=features.filter(f=>f.kind==='room'&&!f.candidate&&!f.reference);
  if(known.length>200||known.some(f=>f.polygon?.length&&
     (f.polygon.length<3||f.polygon.length>128)))return [];
  if(known.length<8||!Number.isInteger(w)||!Number.isInteger(h)||w*h>4_000_000||
     w*h!==pixels.length||Math.min(w,h)<200||extent>8192)return [];
  const code=(f:PlanFeature)=>/(?:^|\s)([A-Z]{1,3}[-.]?\d{1,4})$/i.exec(f.label.trim())?.[1].toUpperCase();
  // Only run on a coded room plan. An isolated run of neighbouring
  // rectangles can equally be a schedule or equipment inside one room.
  const coded=known.filter(code);
  if(new Set(coded.map(code)).size<8)return [];
  const xs=coded.map(f=>f.x*w/100),ys=coded.map(f=>f.y*h/100);
  if(![...xs,...ys].every(Number.isFinite))return [];
  // A leader can stop inside a real room even when a dimension line
  // prevented the text-driven pass from returning a polygon. A separate
  // first-pass enclosure must surround just that label and share a wall.
  const corroborated=new Map<string,Point[][]>();
  for(const area of primary.slice(0,100)){
    const p=area.polygon;
    if(area.supplement||!p||p.length<4||p.length>32||
       (area.clue!=='door'&&area.clue!=='closed'))continue;
    const anchors=known.filter(f=>inside(f,p));
    if(anchors.length!==1||anchors[0].polygon?.length||!code(anchors[0]))continue;
    const id=anchors[0].id;
    corroborated.set(id,[...(corroborated.get(id)??[]),p]);
  }
  const mask=new Uint8Array(w*h),gray=new Uint8Array(w*h),runs=new Int32Array(65536);
  for(let i=0;i<gray.length;i++){
    const p=pixels[i];
    gray[i]=(p>>>24)?((p&255)+(p>>>8&255)+(p>>>16&255))/3:255;
  }
  const thick=Math.max(2,Math.round(extent*.0015)),gap=Math.round(extent*.011);
  function stripe(rows:number,cols:number,dy:number,dx:number) {
    for(let j=0;j<rows;j++){
      const origin=j*dy;
      let start=0,last=-1;
      for(let i=0;i<=cols;i++){
        if(i<cols&&gray[origin+i*dx]<160)continue;
        if(i-start>=thick){
          const from=last>=0&&start-last<=gap?last:start;
          for(let t=from;t<i;t++)mask[origin+t*dx]=1;
          last=i;
        }
        start=i+1;
      }
    }
  }
  stripe(h,w,w,1);stripe(w,h,1,w);
  const step=Math.max(6,Math.round(extent*.007)),out:Interior[]=[];
  function candidate(first:number,n:number,area:number){
    const poly=contour(sheet,mask,first);
    if(!poly||poly.length>32||crosses(poly,poly))return;
    let medium=0,black=0,support=0,count=0,pairs=0,opening=0;
    let tx=0,ty=0;
    const margin=Math.max(2,Math.round(extent*.002));
    for(let i=0;i<n;i+=2){
      const left=runs[i],right=runs[i+1];
      tx+=(left%w+(right-left)/2)*(right-left);
      ty+=(Math.floor(left/w)+.5)*(right-left);
      for(let j=left+margin;j<right-margin;j++){
        if(mask[j-w*margin]!==2||mask[j+w*margin]!==2)continue;
        const v=gray[j];
        if(v<125)black++;
        if(v>=145&&v<=225)medium++;
      }
    }
    // Require secondary linework inside, without heavy partitions cutting
    // through the supposed space. Reject blank boxes and subdivision grids.
    if(medium<area*.05||black>area*.02)return;
    for(let i=0;i<poly.length;i++){
      const a=poly[i],b=poly[(i+1)%poly.length];
      const x=Math.round(a.x*w/100),y=Math.round(a.y*h/100);
      const dx=Math.round(b.x*w/100)-x,dy=Math.round(b.y*h/100)-y;
      const sx=Math.sign(dx),sy=Math.sign(dy),z=sy-sx*w;
      let run=0;
      for(let t=0;t<Math.abs(dx)+Math.abs(dy);t++){
        const offset=x+(sx<0||sy<0?-1:0)+t*sx+(y+(sy<0||sx>0?-1:0)+t*sy)*w;
        let dark=0;
        for(let u=0;u<=margin+1;u++)if(gray[offset+z*u]<165)dark++;
        if(dark>=1){support++;run=0}else opening=Math.max(opening,++run);
        if(dark>=2)pairs++;
        count++;
      }
    }
    if(!count||support<count*.78||pairs<count*.68||opening<gap*.28||opening>gap*1.25)return;
    const center={x:Math.round(tx*1e5/(area*w))/1000,y:Math.round(ty*1e5/(area*h))/1000};
    if(!inside(center,poly))return;
    if(center.x*w/100<Math.min(...xs)-gap||center.x*w/100>Math.max(...xs)+gap||
       center.y*h/100<Math.min(...ys)-gap||center.y*h/100>Math.max(...ys)+gap)return;
    const labels=new Set<string>(),near=new Set<string>();
    let within:PlanFeature|undefined,adjacent=false,bounded=false;
    for(const f of known){
      if(f.polygon?.length){
        if(inside(f,poly)||inside(center,f.polygon)||inside(poly[0],f.polygon)||inside(f.polygon[0],poly)||crosses(poly,f.polygon))return;
        if(along(poly,f.polygon,h/w))labels.add(f.id);
      }
      if(inside(f,poly)){
        if(f.polygon?.length||f.confirmed||f.originalPoint||/\d/.test(f.label)||within)return;
        within=f;
        continue;
      }
      // Leader points are sometimes the only usable room locations on
      // partition-heavy plans. Require independent room codes, at least
      // one very close to the outline, and preserve the visible boundary.
      const key=code(f);
      if(!key)continue;
      let dist=Infinity;
      for(let i=0;i<poly.length;i++){
        const p=poly[i];
        const q=poly[(i+1)%poly.length];
        const dx=(f.x-Math.max(Math.min(p.x,q.x),Math.min(f.x,Math.max(p.x,q.x))))*w/100;
        const dy=(f.y-Math.max(Math.min(p.y,q.y),Math.min(f.y,Math.max(p.y,q.y))))*h/100;
        dist=Math.min(dist,Math.hypot(dx,dy));
      }
      // A callout on the boundary can be a misplaced label of this
      // very room. Do not generate a competing proposal for it.
      if(dist<gap*.2)return;
      if(dist<=gap)adjacent=true;
      if(dist<=gap*3.5){
        near.add(key);
        if(f.polygon?.length||corroborated.get(f.id)?.some(p=>
          !inside(center,p)&&!inside(p[0],poly)&&!crosses(poly,p)&&along(poly,p,h/w)))bounded=true;
      }
    }
    if(labels.size>=3||adjacent&&near.size>=(bounded?2:3)){
      out.push({...center,polygon:poly,clue:'closed',supplement:true,
        ...(within?{outlineFor:within.id}:{})});
    }
  }
  for(let y=step;y<h;y+=step)for(let x=step;x<w;x+=step){
    const seed=y*w+x;
    if(mask[seed])continue;
    const {first,n,closed,a,b,area}=fillSpans(mask,w,seed,runs);
    if(closed&&area>=10*gap*gap&&area>=w*h*.0008&&area<w*h*.035&&area>=a*b*.47 &&
       Math.min(a,b)>Math.max(extent*.017,Math.max(a,b)*.4)){
      candidate(first,n,area);
      if(out.length>=12)return out;
    }
    for(let j=0;j<n;j+=2)mask.fill(3,runs[j],runs[j+1]);
  }
  return out;
}
