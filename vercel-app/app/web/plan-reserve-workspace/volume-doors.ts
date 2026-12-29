import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { WallTrace } from './volume-walls';

// Normalize the scan to the PDF reader's longest side. Only short swing
// symbols with a solid return, isolated leaf and interrupted arc qualify.
// These are image-relative bounds, never a physical width measurement.
export function doorSpans(sheet:SheetPixels,wall:WallTrace):{lo:number;hi:number}[]{
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const x=wall.a.x*w/100,y=wall.a.y*h/100;
  const dx=wall.b.x*w/100-x,dy=wall.b.y*h/100-y,L=Math.hypot(dx,dy)/scale;
  if(scale<.75||scale>1.2||pixels.length!==w*h||!Number.isFinite(L)||L<16||L>2900)return [];
  const u=dx/L,v=dy/L;
  function ink(t:number,d:number){
    const p=Math.floor(x+t*u-d*v),q=Math.floor(y+t*v+d*u);
    if(p<0||p>=w||q<0||q>=h)return 0;
    const c=pixels[q*w+p];
    return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  }
  const spans:{lo:number;hi:number;score:number}[]=[];
  for(const s of [-1,1]){
    // Find perpendicular jambs on the same side of the trace.
    const marks:number[]=[];
    for(let i=1;i<L;i++){
      let hits=0;
      for(let j=3;j<=10;j++)if(ink(i,s*j)>125)hits++;
      if(hits>=6)marks.push(i);
    }
    const jambs=marks.filter((t,i)=>marks[i+1]!==t+1||marks[i-1]!==t-1);
    let trials=0;
    for(let i=0;i<jambs.length;i++)for(let j=Math.max(0,i-32);j<=i+32&&j<jambs.length;j++){
      const a=jambs[i],b=jambs[j];
      const size=Math.abs(b-a),dir=Math.sign(b-a);
      if(size<15||size>32)continue;
      if(++trials>256)return [];
      // Check contrast inside the sweep, plus continuity of the closed leaf.
      let clear=0,threshold=0;
      for(let i=1;i<=9;i++){
        const t=a+dir*size*i/10;
        if(Math.max(ink(t,0),ink(t,1.3),ink(t,-1.3))>135)threshold++;
        for(let j=1;j<=4;j++)if(ink(t,s*(2+j*size*.115))<55)clear++;
      }
      if(clear<32||threshold<8)continue;
      for(const dt of [-1,0,1]){
        const hinge=a+dt,opening=Math.abs(b-hinge);
        let leaf=0,tip=0,contrast=0;
        for(let j=3;j<opening-1;j++){
          const d=s*j;
          if(Math.max(ink(hinge,d),ink(hinge+.8,d),ink(hinge-.8,d))<95)continue;
          leaf++;
          if(ink(hinge+dir*3,d)<60)contrast++;
          if(j>=opening*.7)tip++;
        }
        if(leaf<(opening-4)*.85||tip<2||contrast<opening*.45)continue;
        // A thin quarter-circle must be supported independently on both
        // sides of its middle. Reject broad fills and isolated crossings.
        for(const z of [-2,-1,0,1,2])for(const correction of [-1,0,1]){
          const radius=opening+correction;
          let end=0,isolated=0;
          for(let j=0;j<5;j++){
            if(ink(hinge,s*(z+radius+2+j))<55)end++;
            const d=s*(z+radius-2-j);
            if(ink(hinge-3*dir,d)<55&&ink(hinge+3*dir,d)<55)isolated++;
          }
          if(isolated<4||end<4)continue;

          let hits=0,dark=0,gaps=0,groups=0,active=false;
          const bins=[0,0,0];
          for(let j=0;j<24;j++){
            const angle=.13+1.31*j/23;
            const c=dir*Math.sin(angle),d=s*Math.cos(angle);
            const at=(dr:number)=>ink(hinge+c*(radius+dr),s*z+d*(radius+dr));
            const peak=Math.max(at(-.67),at(0),at(.67));
            const hit=peak>94&&at(-2.2)<65&&at(2.2)<65;
            if(peak<60)gaps++;
            if(hit){hits++;bins[Math.floor(j/8)]++;if(!active)groups++;if(peak>140)dark++;}
            active=hit;
          }
          if(hits<9||dark<5||gaps<4||groups<2||bins[0]<2||bins[1]<3)continue;
          const score=hits+dark+leaf*.3+contrast*.2-Math.abs(correction);
          spans.push({lo:Math.min(a,b)/L,hi:Math.max(a,b)/L,score});
        }
      }
    }
  }
  const selected:{lo:number;hi:number}[]=[];
  for(const {lo,hi} of spans.sort((a,b)=>b.score-a.score)){
    if(!selected.some(r=>lo<r.hi&&r.lo<hi))selected.push({lo,hi});
  }
  return selected.sort((a,b)=>a.lo-b.lo);
}
