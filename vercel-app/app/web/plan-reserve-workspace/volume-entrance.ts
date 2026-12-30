import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { WallTrace } from './volume-walls';

type Interval={lo:number;hi:number};
export type DoorCut=Interval & {threshold?:Interval};
const arc=Array.from({length:24},(_,j)=>{
  const angle=.13+1.31*j/23;
  return {s:Math.sin(angle),c:Math.cos(angle)};
});

// A thick double sill may survive as a short wall stub. Look for its
// parallel strokes and a light channel, then require a continuous swing
// centred on a straight leaf. Do not mistake the adjacent return for the
// sill. All distances are in pixels normalized to a 2000 px sheet.
export function entranceSpans(sheet:SheetPixels,wall:WallTrace,known:Interval[]):DoorCut[]{
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const x=wall.a.x*w/100,y=wall.a.y*h/100;
  const dx=wall.b.x*w/100-x,dy=wall.b.y*h/100-y,L=Math.hypot(dx,dy)/scale;
  if(scale<.75||scale>1.2||pixels.length!==w*h||!Number.isFinite(L)||L<20||L>2900)return known;
  const u=dx/L,v=dy/L;
  function ink(t:number,d:number){
    const p=Math.floor(x+t*u-d*v),q=Math.floor(y+t*v+d*u);
    if(p<0||p>=w||q<0||q>=h)return 0;
    const c=pixels[q*w+p];
    return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  }
  type Match={lo:number;hi:number;score:number};
  const matches:Match[]=[];
  let budget=24;
  for(const side of [-1,1])for(let hinge=-13;hinge<=L+13;hinge++){
    const ray=(d:number)=>Math.max(ink(hinge,d*side),ink(hinge-.64,d*side),ink(hinge+.64,d*side));
    if(ray(7)<87||ray(15)<87)continue;
    let leaf=0;
    for(let d=6;d<=19;d++){
      if(ray(d)>94)leaf++;
      if(leaf+19-d<12)break;
    }
    if(leaf<12)continue;
    for(const dir of [-1,1]){
      const read=(t:number,d:number)=>ink(hinge+dir*t,side*d);
      // The sweep must lie in open floor. A grid line can cross it.
      let clear=0;
      for(let d=6;d<=17;d++){
        for(let t=3;t<=12;t+=3)if(read(t,d)<70)clear++;
        if(clear+4*(17-d)<35)break;
      }
      if(clear<35)continue;
      let reverse=0;
      for(let d=8;d<=15;d+=2)for(let t=3;t<=16;t+=2)if(read(t,-d)<85)reverse++;
      if(reverse<20)continue;
      const bands:number[]=[];
      for(let d=-5;d<=5;d++){
        let marks=0;
        for(let t=3;t<=16;t++)if(read(t,d)>113)marks++;
        bands.push(marks);
      }
      let twin=false;
      for(let j=0;j<bands.length;j++){
        if(bands[j]<10)continue;
        for(let k=j+2;k<=j+5&&k<bands.length;k++){
          if(bands[k]>=10&&Math.min(...bands.slice(j+1,k))<=5)twin=true;
        }
      }
      // Two heavy wall faces and the parked leaf create three tracks.
      // Never use that wall as the opening, even with a clear swing.
      const heavy=bands.filter(n=>n>=10).length;
      if(heavy>4)continue;
      if(!twin){
        // A narrow threshold may be printed as one compact stripe.
        // Accept it only when the perpendicular leaf is isolated ahead
        // of both faces of a wall. Its wall must stay closed.
        if(heavy<2||Math.max(...bands.slice(4,7))<12)continue;
        const arm:number[]=[];
        for(let x=0;x<=11;x++){
          let dark=0;
          for(let d=5;d<=18;d++)if(read(-x,d)>113)dark++;
          arm.push(dark);
        }
        if(arm[0]<10||arm[1]>5)continue;
        let parked=false;
        for(let a=2;a<=5;a++){
          if(arm[a]<10)continue;
          for(let b=a+2;b<=a+6;b++){
            if(arm[b]>=10&&Math.min(...arm.slice(a+1,b))<=5)parked=true;
          }
        }
        if(!parked)continue;
      }
      // Independent jamb evidence beyond both ends of the symbol.
      let jamb=0;
      for(let d=-5;d<=5;d++)if(Math.max(read(-2,d),read(-3,d),read(-4,d))>112)jamb++;
      if(jamb<5)continue;
      if(--budget<0)return known;
      for(let r=19;r<=27;r++){
        const end=hinge+dir*r;
        const lo=Math.min(hinge,end),hi=Math.max(hinge,end);
        if(Math.min(L,hi)-Math.max(0,lo)<.36*r||lo< -13||hi>L+13)continue;
        let support=0;
        for(let t=1;t<=6;t++){
          let dark=0,behind=0;
          for(let d=-5;d<=6;d++)if(read(r+t,d)>125){dark++;if(d<=-1)behind++;}
          // The end of the arc alone can resemble a vertical jamb.
          if(dark>=6&&behind>=2)support++;
        }
        if(!support)continue;
        let outside=0;
        for(let t=3;t<r-2;t+=2)for(let d=7;d<=15;d+=2)if(read(t,-d)<85)outside++;
        if(outside<Math.ceil((r-5)/2)*5*.76)continue;
        let inner=0;
        for(let j=1;j<=10;j++){
          const t=r*j/11;
          if(Math.max(read(t,0),read(t,-1),read(t,1))>112)inner++;
        }
        if(inner<8)continue;
        for(let z=-2;z<=5;z++){
          let sill=0,tip=0;
          for(let j=1;j<=10;j++){
            const t=r*j/11;
            if(Math.max(read(t,z-.7),read(t,z),read(t,z+.7))>112)sill++;
          }
          if(sill<8)continue;
          for(let d=r+z-4;d<=r+z;d++)if(ray(d)>88)tip++;
          if(tip<4)continue;
          let hits=0,thin=0,dark=0;
          for(const {s,c} of arc){
            const at=(dr:number)=>read(c*(r+dr),z+s*(r+dr));
            const peak=Math.max(at(-.8),at(0),at(.8));
            if(peak>85){
              hits++;
              if(peak>145)dark++;
              if(at(-2.2)<90&&at(2.2)<90)thin++;
            }
          }
          // No more than two missed samples over the full quarter circle.
          if(hits<22||thin<16||dark<15)continue;
          matches.push({lo:lo/L,hi:hi/L,score:hits+thin+dark*.4+support*.15+clear*.1});
        }
      }
    }
  }
  const cuts:DoorCut[]=known.slice();
  for(const threshold of matches.sort((a,b)=>b.score-a.score)){
    const {lo,hi}=threshold;
    if(cuts.some(c=>lo<(c.threshold??c).hi&&(c.threshold??c).lo<hi))continue;
    // Clip only the subtraction. The full opening must pass the same
    // floor checks and supplies both jambs, even beyond a short stub.
    cuts.push({lo:Math.max(0,lo),hi:Math.min(1,hi),threshold:{lo,hi}});
  }
  return cuts.sort((a,b)=>a.lo-b.lo);
}
