import type { Fixture } from './plan-fixtures';
import type { Point } from './plan-intelligence';
import { inside,type SheetPixels } from './plan-extract-raster';

type Segment={a:Point;b:Point;length:number};
type Ring=Point & {radius:number};

// Optional collector for visible, solid strokes in displayed page-width
// units. PDF exporters can flatten each arc into a series of short chords,
// either as a single path or as several strokes in drawing order.
export class WaterSymbols {
  private recent:Segment[]=[];
  private rings:Ring[]=[];
  private remaining=120000;

  stroke(a:Point,b:Point,length:number){
    if(!(length>=.006&&length<=.8)||this.rings.length>=128||--this.remaining<0)return;
    const run=this.recent;
    if(run.length===38)run.shift();
    run.push({a,b,length});
    const n=run.length;
    if(length>.25||n<11)return;
    // Look for a small closed faceted loop, then check for a separate,
    // interrupted outer rim. A polygon, a circle or a cross alone is
    // insufficient. Do not retain coordinates beyond the current page.
    for(let count=6;count<=8;count++){
      const start=n-count;
      if(start<5)return;
      let x=0,y=0;
      for(let j=start;j<n;j++){
        const s=run[j];
        if(Math.abs(s.length-length)>.3*length)return;
        x+=s.a.x+s.b.x;y+=s.a.y+s.b.y;
      }
      x/=2*count;y/=2*count;
      const r=length/(2*Math.sin(Math.PI/count));
      let ok=true,coverage=0;
      for(let j=start;j<n;j++){
        const s=run[j];
        const ax=s.a.x-x,ay=s.a.y-y,bx=s.b.x-x,by=s.b.y-y;
        if(Math.abs(Math.hypot(ax,ay)-r)>.20*r||Math.abs(Math.hypot(bx,by)-r)>.20*r){ok=false;break;}
        coverage|=1<<(Math.round(Math.atan2(ay+by,ax+bx)*8/Math.PI)&15);
      }
      if(!ok||bits(coverage)!==count)continue;
      let bands=0,outer=0;
      for(let j=start-1;j>=0;j--){
        const s=run[j];
        if(s.length<r||s.length>3.2*r)continue;
        const ax=s.a.x-x,ay=s.a.y-y,bx=s.b.x-x,by=s.b.y-y;
        const a=Math.hypot(ax,ay),b=Math.hypot(bx,by),radius=(a+b)/2;
        if(radius<2.8*r||radius>6.7*r||Math.abs(a-b)>.35*r)continue;
        if(!outer)outer=radius;
        if(Math.abs(radius-outer)>.4*r)continue;
        bands|=1<<(Math.round(Math.atan2(ay+by,ax+bx)*8/Math.PI)&15);
      }
      if(bits(bands)<5||bits(bands)>14)continue;
      // Reject complete rings, including concentric light fittings.
      if(((~bands)&~((bands<<1)|(bands>>>15))&65535)===0)continue;
      if(!this.rings.some(c=>Math.hypot(c.x-x,c.y-y)<2*r))this.rings.push({x,y,radius:r});
      return;
    }
  }

  // This is a weak clue for a wet compartment, not a confirmed use.
  // Never apply it to a patio, bare outline, or a room with furniture.
  wetCompartment(polygon:Point[],entry:Fixture,fixtures:Fixture[],aspect:number,sheet:SheetPixels){
    if(!this.rings.length||entry.kind!=='door'||!(entry.size>0)||!(aspect>0)||polygon.length<3||polygon.length>32)return false;
    const area=Math.abs(polygon.reduce((s,p,i)=>{
      const q=polygon[(i+1)%polygon.length];
      return s+p.x*q.y-q.x*p.y;
    },0))*aspect/2;
    const side=Math.sqrt(area);
    // Median prototype fitted to 13 compartments with a matching symbol
    // and one threshold. Require every relative length to agree.
    const similar=(ratio:number,median:number)=>ratio>=median/1.4&&ratio<=median*1.4;
    if(!similar(side/entry.size,1.5618))return false;
    if(polygon.some(p=>Math.hypot(p.x-entry.x,(p.y-entry.y)*aspect)>entry.size*3.1))return false;
    if(fixtures.some(f=>f.kind!=='door'&&inside(f,polygon)))return false;
    const matches=this.rings.filter(c=>inside({x:c.x,y:c.y/aspect},polygon));
    if(matches.length!==1)return false;
    const {x,y,radius}=matches[0];
    if(!similar(side/radius,39.1451)||!similar(entry.size/radius,24.6332))return false;
    if(!fixtures.some(f=>f.kind==='wc'&&Math.hypot(f.x-x,f.y*aspect-y)<5*entry.size))return false;
    // Operator streams can include clipped or hidden objects. Require
    // visible ink at the symbol in the rendered page, too.
    const {width:w,height:h,pixels}=sheet;
    const px=x*w/100,py=y*h/(aspect*100),d=Math.ceil(radius*w/100*6);
    if(d<2||d>64||pixels.length!==w*h)return false;
    let hits=0;
    for(let j=Math.max(0,Math.floor(py)-d);j<=Math.min(h-1,Math.floor(py)+d);j++){
      for(let i=Math.max(0,Math.floor(px)-d);i<=Math.min(w-1,Math.floor(px)+d);i++){
        const p=pixels[j*w+i];
        if(p>>>24&&(p&255)+(p>>>8&255)+(p>>>16&255)<650&&++hits>=3)return true;
      }
    }
    return false;
  }
}
function bits(v:number){
  let n=0;
  while(v){v&=v-1;n++;}
  return n;
}
