import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Interior, Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom } from './volume-geometry';

type Item={x:number;y:number;w:number;h:number;area:number};
type Outdoor={loungers:Point[][];tables:Point[][]};

// Measure adjacent symbols only on an identified terrace. A nested U frame
// around a clear cushion and a separate circular table must agree in scale,
// orientation and position. Never repeat a neighbour's furniture.
export function traceOutdoor(sheet:SheetPixels,interiors:Interior[]=[]):Outdoor {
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
  for(const zone of interiors){
    const poly=zone.polygon;
    if(!zone.terrace||!poly||poly.length<3||poly.length>256||
      !poly.every(p=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100))continue;
    const xs=poly.map(p=>p.x*w/100),ys=poly.map(p=>p.y*h/100);
    const x0=Math.floor(Math.min(...xs)),y0=Math.floor(Math.min(...ys));
    const cols=Math.ceil(Math.max(...xs))-x0,rows=Math.ceil(Math.max(...ys))-y0;
    const size=cols*rows;
    if(Math.min(cols,rows)<22||size>200000)continue;
    if((budget-=size)<0)return empty();
    const seen=new Uint8Array(size),q=new Int32Array(size),seats:Item[]=[],discs:Item[]=[];
    for(let i=0;i<size;i++)seen[i]=Number(ink(x0+i%cols,y0+Math.floor(i/cols)));
    let n=0;
    function add(i:number){if(!seen[i]){seen[i]=1;q[n++]=i;}}
    for(let k=0;k<size;k++){
      if(seen[k])continue;
      let l=cols,r=0,t=rows,b=0;
      n=0;add(k);
      for(let j=0;j<n;j++){
        const s=q[j],x=s%cols,y=Math.floor(s/cols);
        l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
        if(x)add(s-1);
        if(x+1<cols)add(s+1);
        if(y)add(s-cols);
        if(y+1<rows)add(s+cols);
      }
      if(!l||!t||r+1>=cols||b+1>=rows||n<18)continue;
      const a=r-l+1,d=b-t+1,short=Math.min(a,d),long=Math.max(a,d),fill=n/(a*d);
      const item={x:x0+l,y:y0+t,w:a,h:d,area:n};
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
  return out;
}
