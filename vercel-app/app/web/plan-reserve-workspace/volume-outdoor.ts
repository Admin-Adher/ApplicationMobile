import { meetingDining } from './volume-meeting-dining';
import { squareDining } from './volume-square-dining';
import { staffDining } from './volume-staff-dining';
import { pairedCushionSofas } from './volume-paired-sofas';
import { traceKitchens, type Kitchen } from './volume-kitchen';
import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Interior, Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';
import { insideRoom } from './volume-geometry';
import { contours, diningSets } from './volume-seat-dining';
import { rectangularSets } from './volume-seat-rect';
import { longDining } from './volume-long-dining';
import { diningBooths } from './volume-dining-booths';

type Item={x:number;y:number;w:number;h:number;area:number};
type Outdoor={pairedSofas?:Point[][];squareTables?:Point[][];kitchens?:Kitchen[];loungers:Point[][];tables:Point[][];chairs?:Point[][];coffeeTables?:Point[][];boothSofas?:Point[][];boothFronts?:WallTrace[]};

// Measure adjacent symbols only on an identified terrace. A nested U frame
// around a clear cushion and a separate circular table must agree in scale,
// orientation and position. Never repeat a neighbour's furniture.
export function traceOutdoor(sheet:SheetPixels,interiors:Interior[]=[],
  sliders:WallTrace[]=[],footprints:Point[][]=[]):Outdoor {
  const {pixels,width:w,height:h}=sheet;
  const empty=():Outdoor=>({loungers:[],tables:[]});
  if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<32||Math.max(w,h)>2400||
    w*h>4_000_000||w*h!==pixels.length||interiors.length>1500)return empty();
  const out=empty(),centers:Point[]=[];
  const point=(x:number,y:number)=>({x:x*100/w,y:y*100/h});
  const ink=(x:number,y:number)=>{
    if(x<0||x>=w||y<0||y>=h)return false;
    const c=pixels[y*w+x];
    return (c&255)+(c>>>8&255)+(c>>>16&255)<=3*226;
  };
  let budget=w*h*2;
  // Measure connected clear areas in the frame of the glazing. Keep the
  // original pixels for connectivity, including on oblique balconies.
  function patches(x0:number,y0:number,cols:number,rows:number,u=1,v=0){
    const items:Item[]=[];
    const size=cols*rows;
    if(Math.min(cols,rows)<22||size>200000)return [];
    if((budget-=size)<0)return [];
    const seen=new Uint8Array(size),q=new Int32Array(size);
    for(let i=0;i<size;i++)seen[i]=Number(ink(x0+i%cols,y0+Math.floor(i/cols)));
    let n=0;
    function add(i:number){if(!seen[i]){seen[i]=1;q[n++]=i;}}
    for(let k=0;k<size;k++){
      if(seen[k])continue;
      let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity,edge=false;
      n=0;add(k);
      for(let j=0;j<n;j++){
        const s=q[j],x=s%cols,y=Math.floor(s/cols);
        if(!x||!y||x===cols-1||y===rows-1)edge=true;
        const a=(x+x0+.5)*u+(y+y0+.5)*v,d=(y+y0+.5)*u-(x+x0+.5)*v;
        l=Math.min(l,a);r=Math.max(r,a);t=Math.min(t,d);b=Math.max(b,d);
        if(x)add(s-1);
        if(x+1<cols)add(s+1);
        if(y)add(s-cols);
        if(y+1<rows)add(s+cols);
      }
      if(edge||n<18)continue;
      items.push({x:l-.5,y:t-.5,w:r-l+1,h:b-t+1,area:n});
      if(items.length>500)return [];
    }
    return items;
  }

  for(const zone of interiors){
    const poly=zone.polygon;
    if(!zone.terrace||!poly||poly.length<3||poly.length>256||
      !poly.every(p=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100))continue;
    const xs=poly.map(p=>p.x*w/100),ys=poly.map(p=>p.y*h/100);
    const x0=Math.floor(Math.min(...xs)),y0=Math.floor(Math.min(...ys));
    const cols=Math.ceil(Math.max(...xs))-x0,rows=Math.ceil(Math.max(...ys))-y0;
    const seats:Item[]=[],discs:Item[]=[];
    for(const item of patches(x0,y0,cols,rows)){
      const {w:a,h:d,area:n}=item,short=Math.min(a,d),long=Math.max(a,d),fill=n/(a*d);
      if(ink(item.x+(a>>1),item.y+(d>>1)))continue;
      if(short>=8 && short<=40 && long>=short*1.95 && long<=short*2.7 && fill>.84)seats.push(item);
      if(short>=5 && long<=short*1.2 && fill>.65 && fill<.92)discs.push(item);
      if(discs.length+seats.length>100)return empty();
    }
    for(const seat of seats){
      const vertical=seat.h>seat.w;
      const width=Math.min(seat.w,seat.h),length=Math.max(seat.w,seat.h);
      const cx=seat.x+seat.w/2,cy=seat.y+seat.h/2;
      if(centers.some(p=>Math.hypot(p.x-cx,p.y-cy)<width))continue;
      const local=(u:number,v:number)=>point(cx+(vertical?u:v),cy+(vertical?v:u));
      const tables=discs.filter(d=>{
        const x=d.x+d.w/2-cx,y=d.y+d.h/2-cy;
        const across=Math.abs(vertical?x:y),along=Math.abs(vertical?y:x);
        return (d.w+d.h)/2>=width*.38&&(d.w+d.h)/2<=width*.69 &&
          across>=width*.92&&across<=width*1.6&&along>=length*.10&&along<=length*.4;
      });
      if(tables.length!==1)continue;
      const table=tables[0],tx=table.x+table.w/2,ty=table.y+table.h/2;
      const face=Math.sign(vertical?tx-cx:ty-cy),end=Math.sign(vertical?ty-cy:tx-cx);
      function rail(across:boolean,side:number){
        const span=across?width:length,depth=across?length:width;
        for(let gap=2;gap<=Math.ceil(width*.38);gap++){
          const offset=(depth/2+.5+gap)*side;
          let hits=0,clear=0;
          for(let k=0;k<span;k++){
            const along=k+.5-span/2;
            const check=(off:number)=>ink(Math.floor(cx+(vertical===across?along:off)),
              Math.floor(cy+(vertical===across?off:along)));
            if(check(offset))hits++;
            if(!check((depth/2+.5+Math.floor(gap/2))*side))clear++;
          }
          if(hits>=span*.78&&clear>=span*.48)return true;
        }
        return false;
      }
      if(!rail(false,-face)||!rail(true,1)||!rail(true,-1))continue;
      const a=face*width/2,b=end*length/2;
      const cushion=[local(-a,b),local(a,b),local(a,-b),local(-a,-b)];
      const radius=Math.sqrt(table.area/Math.PI)+.5;
      const circle=[point(tx-radius,ty-radius),point(tx+radius,ty-radius),
        point(tx+radius,ty+radius),point(tx-radius,ty+radius)];
      if(![...cushion,...circle].every(p=>insideRoom(p,poly)))continue;
      centers.push({x:cx,y:cy});
      out.loungers.push(cushion);
      out.tables.push(circle);
      if(centers.length>80)return empty();
    }
  }
  // Where no terrace label survived extraction, require a shallow slab
  // outside an observed slider, a framed bench and the separate low table
  // facing it. Dining tables need their own circular outline and chairs.
  if(centers.length||sliders.length>80||!footprints.length||
    footprints.reduce((n,r)=>n+r.length,0)>16000)return out;
  const onSlab=(p:Point)=>footprints.reduce((inside,ring)=>inside!==insideRoom(p,ring),false);
  const midX=(a:Item)=>a.x+a.w/2,midY=(a:Item)=>a.y+a.h/2;
  for(const {a,b} of sliders){
    const x=a.x*w/100,y=a.y*h/100,dx=b.x*w/100-x,dy=b.y*h/100-y;
    const span=Math.hypot(dx,dy);
    if(!(span>=40&&span<=Math.hypot(w,h)))continue;
    const u=dx/span,v=dy/span,origin=x*u+y*v,base=y*u-x*v;
    const local=(s:number,t:number)=>point(s*u-t*v,s*v+t*u);
    const pad=Math.ceil(Math.min(110,span*.95));
    const l=Math.max(0,Math.floor(Math.min(x,x+dx)-pad)),t=Math.max(0,Math.floor(Math.min(y,y+dy)-pad));
    const r=Math.min(w,Math.ceil(Math.max(x,x+dx)+pad)),bottom=Math.min(h,Math.ceil(Math.max(y,y+dy)+pad));
    const items=patches(l,t,r-l,bottom-t,u,v);
    // A printed note can intrude into the clear centre of a low table.
    // For a partly occluded patch require ink along all four straight sides
    // in the glazing frame, independent of the bench and its backrest.
    const tableOutline=(c:Item,requireEdges=false)=>{
      if(!requireEdges&&c.area>.76*c.w*c.h)return true;
      if(c.area<.68*c.w*c.h)return false;
      for(const horizontal of [false,true])for(const side of [-1,1]){
        let hits=0;
        for(let i=1;i<=12;i++){
          const t=i/13-.5;
          for(const k of [-.5,.5,1.5]){
            const a=midX(c)+(horizontal?t*c.w:side*(c.w/2+k));
            const b=midY(c)+(horizontal?side*(c.h/2+k):t*c.h);
            if(ink(Math.floor(a*u-b*v),Math.floor(a*v+b*u))){hits++;break;}
          }
        }
        if(hits<9)return false;
      }
      return true;
    };
    for(const seat of items){
      const {w:d,h:len,area}=seat,s=midX(seat),z=midY(seat),off=z-base;
      if(d<8||d>40||len<1.95*d||len>2.65*d||area<.83*d*len||
        Math.abs(off)<.6*len||Math.abs(off)>1.15*len||s<origin-len||s>origin+span+len)continue;
      const fits=(c:Item)=>c.area>.4*area&&c.area<.8*area&&
        c.w>.65*d&&c.w<1.15*d&&c.h>.54*len&&c.h<.87*len&&
        Math.abs(midY(c)-z)<.18*len&&Math.abs(midX(c)-s)>1.2*d&&Math.abs(midX(c)-s)<1.9*d;
      let front=items.find(c=>fits(c)&&tableOutline(c));
      // An annotation across a low table can divide the paper into two
      // patches. Rejoin only one pair with matching sides, a broken band
      // of text crossing the outline, and all four external edges.
      if(!front){
        const parts=items.filter(c=>c.w>.65*d&&c.w<1.15*d&&c.h>.2*len&&c.h<.6*len&&
          Math.abs(midY(c)-z)<.36*len&&Math.abs(midX(c)-s)>1.2*d&&Math.abs(midX(c)-s)<1.9*d);
        if(parts.length<2||parts.length>8)continue;
        const pairs:Item[]=[];
        for(const a of parts)for(const b of parts){
          const gap=b.y-(a.y+a.h);
          if(midY(a)>=z||midY(b)<=z||gap< -1.5||gap>.13*len||
            Math.abs(a.x-b.x)>.1*d||Math.abs(a.x+a.w-b.x-b.w)>.1*d)continue;
          const c={x:(a.x+b.x)/2,y:a.y,w:(a.w+b.w)/2,h:b.y+b.h-a.y,area:a.area+b.area};
          if(!fits(c)||!tableOutline(c,true))continue;
          const seam=(a.y+a.h+b.y)/2;
          let inner=0,left=0,right=0,solid=false;
          for(let row=-2;row<=2;row++){
            let run=0;
            for(let col=-8;col<24;col++){
              const along=c.x+(col+.5)*c.w/16,across=seam+row;
              const px=Math.floor(along*u-across*v),py=Math.floor(along*v+across*u);
              if(px<0||py<0||px>=w||py>=h)continue;
              if(col>=0&&col<16&&ink(px,py))run++;
              const color=pixels[py*w+px];
              if((color&255)+(color>>>8&255)+(color>>>16&255)>3*150)continue;
              if(col<0)left++;else if(col>=16)right++;else inner++;
            }
            if(run>=15)solid=true;
          }
          if(!solid&&inner>=8&&Math.max(left,right)>=4)pairs.push(c);
        }
        if(pairs.length===1)front=pairs[0];
      }
      if(!front)continue;
      const face=Math.sign(midX(front)-s);
      const frame=items.some(c=>c.area>.1*area&&c.area<.4*area&&Math.abs(midY(c)-z)<.18*len&&
        (c.y<seat.y-1||c.y+c.h>seat.y+len+1)&&c.h>len*.95&&c.h<len*1.35&&
        c.w>d&&c.w<1.45*d&&(s-midX(c))*face>0&&Math.abs(s-midX(c))<.32*d);
      if(!frame)continue;
      const cx=s*u-z*v,cy=s*v+z*u;
      if(centers.some(p=>Math.hypot(p.x-cx,p.y-cy)<d))continue;
      const end=face*d/2,half=len/2;
      const bench=[local(s-end,z-half),local(s+end,z-half),local(s+end,z+half),local(s-end,z+half)];
      if(!bench.every(onSlab)||onSlab(local(s,base+Math.sign(off)*len*2.35)))continue;
      centers.push({x:cx,y:cy});
      if(centers.length>80)return empty();
      out.loungers.push(bench);
      const coffee=[local(front.x,front.y),local(front.x+front.w,front.y),
        local(front.x+front.w,front.y+front.h),local(front.x,front.y+front.h)];
      if(coffee.every(onSlab))(out.coffeeTables??=[]).push(coffee);
      // The opposite end of the balcony may be served by a second slider.
      // Search across the same slab, extending past the first track.
      const extent=Math.ceil(len*6);
      const x0=Math.max(0,Math.floor(Math.min(cx,cx+face*u*extent)-len));
      const y0=Math.max(0,Math.floor(Math.min(cy,cy+face*v*extent)-len));
      const x1=Math.min(w,Math.ceil(Math.max(cx,cx+face*u*extent)+len));
      const y1=Math.min(h,Math.ceil(Math.max(cy,cy+face*v*extent)+len));
      const dining=patches(x0,y0,x1-x0,y1-y0);
      for(const disc of dining){
        const tx=midX(disc),ty=midY(disc),dist=(tx*u+ty*v-s)*face;
        const fill=disc.area/(disc.w*disc.h),radius=Math.sqrt(disc.area/Math.PI)+1;
        if(dist<len*2||dist>extent||Math.abs(ty*u-tx*v-z)>.37*len||
          disc.area<.33*area||disc.area>.85*area||fill<.56||fill>.85||
          Math.abs(disc.w-disc.h)>.21*disc.w)continue;
        const chairs=dining.filter(c=>{
          const gap=Math.hypot(midX(c)-tx,midY(c)-ty);
          return c.area>.1*disc.area&&c.area<.32*disc.area&&gap>radius*1.13&&
            gap<radius*1.85&&Math.max(c.w,c.h)<1.55*Math.min(c.w,c.h);
        });
        if(chairs.length<2||chairs.length>8)continue;
        let hits=0;
        for(let i=0;i<32;i++){
          const theta=i*Math.PI/16;
          if([-1,0,1].some(k=>ink(Math.floor(tx+(radius+k)*Math.cos(theta)),
            Math.floor(ty+(radius+k)*Math.sin(theta)))))hits++;
        }
        if(hits<24)continue;
        const box=[point(tx-radius,ty-radius),point(tx+radius,ty-radius),
          point(tx+radius,ty+radius),point(tx-radius,ty+radius)];
        if(!box.every(onSlab)||out.tables.some(c=>Math.hypot((c[0].x+c[2].x)*w/200-tx,
          (c[0].y+c[2].y)*h/200-ty)<radius))continue;
        if(![.25,.5,.75].every(f=>onSlab(point(cx+(tx-cx)*f,cy+(ty-cy)*f))))continue;
        out.tables.push(box);
        if(out.tables.length>80)return empty();
        for(const chair of chairs){
          const x=midX(chair),y=midY(chair),gap=Math.hypot(tx-x,ty-y);
          const du=(tx-x)/gap,dv=(ty-y)/gap;
          // Back edge 0–3 faces away from the table. Use the clear seat
          // area to avoid inflating tilted chairs to their bounding boxes.
          const side=Math.sqrt(chair.area)/2;
          const corner=(a:number,b:number)=>point(x+a*du-b*dv,y+a*dv+b*du);
          const square=[corner(-side,-side),corner(side,-side),corner(side,side),corner(-side,side)];
          if(square.every(onSlab))(out.chairs??=[]).push(square);
        }
      }
    }
  }
  if(footprints.length){
    const points=footprints.flat(),xs=points.map(p=>p.x*w/100),ys=points.map(p=>p.y*h/100);
    const left=Math.max(0,Math.floor(Math.min(...xs))),top=Math.max(0,Math.floor(Math.min(...ys)));
    const right=Math.min(w,Math.ceil(Math.max(...xs))),bottom=Math.min(h,Math.ceil(Math.max(...ys)));
    const bounds={left,top,right,bottom},shapes=contours(bounds,ink);
    const kitchens=traceKitchens(sheet,bounds,shapes,onSlab);
    if(kitchens.length)out.kitchens=kitchens;
    if(out.tables.length||out.loungers.length)return out;
    const paired=pairedCushionSofas(bounds,ink,point,onSlab,shapes);
    if(paired.length)out.pairedSofas=paired;
    const dining=diningSets(bounds,ink,point,onSlab,shapes);
    const regular=dining.tables.length?dining:rectangularSets(bounds,ink,point,onSlab,shapes);
    const shared=longDining(ink,point,onSlab,shapes);
    const booths=diningBooths(bounds,ink,point,onSlab,shapes);
    const meeting=meetingDining(ink,point,onSlab,shapes);
    const square=squareDining(ink,point,onSlab,shapes);
    const staff=staffDining(ink,point,onSlab,shapes);
    // Keep each independently supported group intact. A round table can
    // also have been detected by the stand-alone table pass.
    for(const group of [regular,shared,booths,square,staff,meeting]){
      if(!group.tables.length||out.tables.length+group.tables.length>80||
        (out.chairs?.length??0)+group.chairs.length>160)continue;
      if(group.tables.some(q=>out.tables.some(r=>insideRoom({
        x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2},r))))continue;
      out.tables.push(...group.tables);
      (out.chairs??=[]).push(...group.chairs);
      if(group===square||group===meeting)(out.squareTables??=[]).push(...group.tables);
      if(group===booths){
        out.boothSofas=booths.sofas;
        out.boothFronts=booths.boothFronts;
      }
    }
  }
  return out;
}
