import { contourScore } from './plan-region-weights';
import { additionalEnclosures, type Candidate } from './plan-proposals';
import { regionInputs } from './plan-region';
import { repeatedCell } from './plan-grid';
import { nonRoomSymbol } from './plan-symbols';
import { scanScore } from './plan-scan-weights';
import type {SheetPixels} from './plan-extract-raster';
export function scanImage(sheet:SheetPixels){
 const strength=1.6,gain=1.15;
 const {width:w,height:h,pixels}=sheet, n=w*h;
 if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<200||n>4e6||Math.max(w,h)>8192||pixels.length!==n)return;
 const hist=new Uint32Array(256),gray=new Uint8Array(n);
 for(let i=0;i<n;i++){
   const p=pixels[i], g=p>>>24?((p&255)+(p>>>8&255)+(p>>>16&255))/3|0:255;
   gray[i]=g;hist[g]++;
 }
 let bg=255,fg=0,total=0;
 for(let i=0;i<256;i++){
   total+=hist[i]; if(total<n*.001)fg=i+1;
   if(total>=n*.76){bg=i;break}
 }
 if(bg<165||bg-fg<55)return;
 const contrast=Math.min(1.7,255/Math.max(1,bg-fg))*gain, out=new Uint32Array(n);
 // Smooth horizontally then vertically. One clipped high-pass recovers thin strokes.
 const rows=new Uint16Array(n);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const i=y*w+x;rows[i]=gray[x?i-1:i]+gray[i]*2+gray[x+1<w?i+1:i];
 }
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const i=y*w+x;
   const local=(rows[y?i-w:i]+rows[i]*2+rows[y+1<h?i+w:i])/16;
   const v=Math.max(0,Math.min(255,Math.round(255-contrast*(bg-gray[i]+(local-gray[i])*strength))));
   out[i]=0xff000000|v*0x10101;
 }
 return {width:w,height:h,pixels:out};
}

// Check the recovered contour against the unmodified drawing. Candidate
// windows can split or merge under sharpening, so use both the best match
// and the number of comparable subdivisions.
function pairedProfile(t:Candidate,original:(Candidate & {q:number})[]){
  const area=(t.u-t.x)*(t.v-t.y);
  let best=0,score=0,votes=0,ratio=0,close=0,related=0,prior=0;
  for(const other of original){
    const dx=Math.min(other.u,t.u)-Math.max(other.x,t.x);
    const dy=Math.min(other.v,t.v)-Math.max(other.y,t.y);
    if(dx<=0||dy<=0)continue;
    const agreement=dx*dy/(area+(other.u-other.x)*(other.v-other.y)-dx*dy);
    if(agreement>.65){close++;prior=Math.max(prior,other.q);}
    if(agreement>.25)related++;
    if(agreement<=best)continue;
    best=agreement;
    score=other.score;
    votes=Math.min(5,other.votes);
    ratio=other.area/t.area;
  }
  return {prior,profile:[best,score,votes,ratio,close,related]};
}

export function scanOutlines(source:SheetPixels,restored:SheetPixels,original:(Candidate & {q:number})[]){
  const pool=additionalEnclosures(restored);
  const ranked=[];
  for(const item of pool){
    if(item.score<=.62 || repeatedCell(item.poly,pool) || nonRoomSymbol(source,item.poly)
       || nonRoomSymbol(restored,item.poly))continue;
    const values=regionInputs(restored,item,pool,[]);
    if(!values)continue;
    const {prior,profile}=pairedProfile(item,original);
    // Compact outlines may be symbols, large ones may be fragments of
    // courtyards. Require independent support at these two extremes.
    const fraction=item.area/(source.width*source.height);
    if(fraction<.001 && Math.max(prior,contourScore(values))<.65)continue;
    if(fraction>.005 && item.votes<2)continue;
    const quality=scanScore([...values,...profile]);
    if(quality>=.875)ranked.push({item,quality});
  }
  return ranked.sort((a,b)=>b.quality-a.quality).slice(0,40).map(r=>r.item.poly);
}
