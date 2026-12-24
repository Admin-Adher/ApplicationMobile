import { pairedEdges } from './plan-paired';
import { pairedScore } from './plan-paired-weights';
import { scanAgreementScore } from './plan-scan-agreement';
import { partitionContext } from './plan-partition-context';
import { partitionScore } from './plan-partition-weights';
import type { Point } from './plan-intelligence';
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
function pairedProfile(t:Candidate,original:(Candidate & {q?:number})[]){
  const area=(t.u-t.x)*(t.v-t.y);
  let best=0,score=0,votes=0,ratio=0,close=0,related=0,prior=0;
  for(const other of original){
    const dx=Math.min(other.u,t.u)-Math.max(other.x,t.x);
    const dy=Math.min(other.v,t.v)-Math.max(other.y,t.y);
    if(dx<=0||dy<=0)continue;
    const agreement=dx*dy/(area+(other.u-other.x)*(other.v-other.y)-dx*dy);
    if(agreement>.65){close++;prior=Math.max(prior,other.q??0);}
    if(agreement>.25)related++;
    if(agreement<=best)continue;
    best=agreement;
    score=other.score;
    votes=Math.min(5,other.votes);
    ratio=other.area/t.area;
  }
  return {prior,profile:[best,score,votes,ratio,close,related]};
}

// Small symbols and outlines nested in courtyards are particularly
// unstable. Require a second rendering to corroborate a room-sized region.
export function corroborated(t:Candidate,pixels:number,profile:number[]){
  const fraction=t.area/pixels;
  return fraction>.00075 && fraction<.006 && t.score>=.74 &&
    profile[0]>.83 && Math.min(5,t.votes)+profile[2]>=5;
}

// A small enclosure can miss the normal vote threshold when a thin
// partition disappears on a scan. Both renders must still independently
// locate all four sides. A competing subdivision vetoes the recovery.
export function stableScanCell(item:Candidate,pixels:number,profile:number[]){
  const fraction=item.area/pixels;
  return fraction>.00063 && fraction<.008 && item.score>=.8 &&
    profile[0]>.96 && profile[1]>.78 && Math.min(4,item.votes)+Math.min(4,profile[2])>=3;
}

// A thicker line can shift one side by a few pixels. Require a larger
// minimum footprint and independent votes on both scans in this case.
export function votedScanCell(t:Candidate,pixels:number,profile:number[],edges:number[]){
  const fraction=t.area/pixels;
  return fraction>.00075&&fraction<.006&&t.score>=.8&&profile[0]>.90&&profile[1]>.8&&
    Math.min(t.votes,4)+Math.min(profile[2],4)>=5&&Math.min(t.votes,profile[2])>=2&&
    edges[0]>.72&&edges[8]===0&&edges[9]===0;
}

export function scanOutlines(source:SheetPixels,restored:SheetPixels,original:(Candidate & {q:number})[],
  extra?:Point[][]){
  const pool=additionalEnclosures(restored);
  const ranked=[];
  const additional:{item:Candidate,quality:number}[]=[];
  const paired:typeof additional=[];
  const recovered:typeof additional=[];
  function consider(item:Candidate,candidates:Candidate[],values:number[],profile:number[]){
    if(!extra)return;
    const strength=contourScore(values);
    if(strength<.6)return;
    const stable=corroborated(item,source.pixels.length,profile);
    const fraction=item.area/source.pixels.length;
    const checkEdges=strength>=.74&&fraction>.00063&&fraction<.008&&item.score>=.8&&
      profile[0]>.82&&profile[1]>.74&&Math.min(4,item.votes)+Math.min(4,profile[2])>=3;
    const consistent=stableScanCell(item,source.pixels.length,profile);
    if(!stable&&!checkEdges&&!consistent)return;
    const context=[...values,...profile,...partitionContext(item,candidates)];
    if(stable){
      const quality=partitionScore(context);
      if(quality>=.835){additional.push({item,quality});return;}
    }
    // A wall that survives restoration can still divide two different
    // areas. Require support for all four sides before suggesting a shape.
    const edges=pairedEdges(item,candidates===pool?original:pool);
    if(!(edges[0]>.58))return;
    const inputs=[...context,...edges];
    const quality=pairedScore(inputs);
    if(checkEdges&&quality>=.86){paired.push({item,quality});return;}
    if(!(quality>=.78)||edges[8]!==0||edges[9]!==0)return;
    const agreement=scanAgreementScore(inputs);
    if(consistent&&edges[0]>.90&&quality>=.82&&agreement>=.85){
      recovered.push({item,quality:agreement});
    }else if(stable&&agreement>=.78&&votedScanCell(item,source.pixels.length,profile,edges)){
      // Rank this fallback strictly after all stricter matches.
      recovered.push({item,quality:agreement/2});
    }
  }
  for(const item of pool){
    if(item.score<=.62 || repeatedCell(item.poly,pool) || nonRoomSymbol(source,item.poly)
       || nonRoomSymbol(restored,item.poly))continue;
    const values=regionInputs(restored,item,pool,[]);
    if(!values)continue;
    const {prior,profile}=pairedProfile(item,original);
    consider(item,pool,values,profile);
    // Compact outlines may be symbols, large ones may be fragments of
    // courtyards. Require independent support at these two extremes.
    const fraction=item.area/(source.width*source.height);
    if(fraction<.001 && Math.max(prior,contourScore(values))<.65)continue;
    if(fraction>.005 && item.votes<2)continue;
    const quality=scanScore([...values,...profile]);
    if(quality>=.875)ranked.push({item,quality});
  }
  if(extra){
    // A restoration can close a door gap or merge two spaces. Evaluate
    // both directions, retaining whole footprints and the earlier order.
    for(const item of original){
      if(item.q<.6||item.q>=.8)continue;
      const {profile}=pairedProfile(item,pool);
      if((item.q<.74&&!corroborated(item,source.pixels.length,profile)&&
          !stableScanCell(item,source.pixels.length,profile))||repeatedCell(item.poly,original)||
         nonRoomSymbol(source,item.poly)||nonRoomSymbol(restored,item.poly))continue;
      const values=regionInputs(source,item,original,[]);
      if(values)consider(item,original,values,profile);
    }
    const seen=new Set(ranked.map(e=>e.item));
    for(const pass of [additional,paired]){
      for(const {item} of pass.sort((a,b)=>b.quality-a.quality)){
        if(!seen.has(item)&&extra.length<24)extra.push(item.poly);
      }
    }
    // Only append isolated suggestions, never reorder or replace the
    // primary scan results. Avoid proposing the two renderings twice.
    const accepted=[...seen,...additional.map(e=>e.item),...paired.map(e=>e.item),
      ...original.filter(t=>t.q>=.8)];
    for(const {item} of recovered.sort((a,b)=>b.quality-a.quality)){
      if(extra.length>=24)break;
      if(accepted.some(t=>Math.min(t.u,item.u)>Math.max(t.x,item.x)&&
          Math.min(t.v,item.v)>Math.max(t.y,item.y)))continue;
      accepted.push(item);
      extra.push(item.poly);
    }
  }
  return ranked.sort((a,b)=>b.quality-a.quality).slice(0,40).map(r=>r.item.poly);
}
