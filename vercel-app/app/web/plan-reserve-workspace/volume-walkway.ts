import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { galleryProfile } from './volume-gallery';

type Profile = NonNullable<ReturnType<typeof galleryProfile>>;

export function printedStep(tone:(t:number,d:number)=>number,left:number,right:number) {
  const gap=right-left,center=(left+right)*.5;
  function dark(d:number,limit:number) {
    let count=0;
    for(let k=0;k<23;k++) if(tone(left+gap*(.11+.78*k/22),d)<limit)count++;
    return count;
  }
  if(Math.max(dark(-1,155),dark(0,155),dark(1,155))<19)return;
  // Ignore isolated thin grid traces. A sustained cross-wall or a
  // cluttered strip is incompatible with a clear passage.
  let solid=0,ink=0,rows=0;
  for(let d=Math.ceil(gap*.18);d<=gap*2.5;d++){
    const n=dark(d,185);ink+=n;rows++;
    solid=n>=17?solid+1:0;
    if(solid>=2)return;
  }
  if(ink>rows*23*.11)return;
  // A second fine stroke bounded by returns just outside the slab and
  // a central stem continuing beyond the main line distinguish a tread
  // from ordinary paired wall edges. Do not infer the rise or direction.
  for(let step=gap<50?4:5;step<=gap*.18;step++){
    if(dark(-step,212)<19||dark(-step-2,185)>8)continue;
    let clear=true;
    for(let d=2;d<=step-2;d++)if(dark(-d,180)>5)clear=false;
    if(!clear)continue;
    function stem(from:number,to:number){
      let n=0,total=0;
      for(let d=2-step;d<=-2;d++){
        let found=false;
        for(let t=from;t<=to;t++)if(tone(t,d)<195){found=true;break;}
        if(found)n++;
        total++;
      }
      return total>0&&n>=total*.75;
    }
    if(!stem(left-gap*.04,left+gap*.1)||!stem(right-gap*.1,right+gap*.04)||
       !stem(center-gap*.045,center+gap*.045))continue;
    let mark=0;
    for(let d=1;d<=Math.floor(gap*.14);d++){
      for(let t=center-gap*.04;t<=center+gap*.04;t++)if(tone(t,d)<130){mark++;break;}
    }
    if(mark<gap*.085)continue;
    return true;
  }
}

// Look for the inner sides of substantial parallel walls. The whole
// corridor must be clear, including the end adjacent to the gallery.
export function throughPassages({left,right,facade,extent,at,span}:Profile) {
  const depth=extent-facade;
  const passages:{start:number;end:number;sill:number}[]=[];
  let previous=-1;
  for(let x=left;x<=right;x++){
    let ink=0;
    for(let y=facade;y<extent;y++)if(at(x,y)<180)ink++;
    if(ink<depth*.75)continue;
    const start=previous,end=x,gap=end-start;
    previous=x;
    if(start<left+span*.045||end>right-span*.045||gap<32||gap>depth/2.6||gap>span*.12)continue;
    let solid=0,dark=0,rows=0;
    for(let y=facade;y<extent-gap*.18;y++){
      let total=0,heavy=0;
      for(let k=0;k<23;k++){
        const value=at(Math.round(start+gap*(.11+.78*k/22)),y);
        if(value<185)total++;
        if(value<115)heavy++;
      }
      solid=heavy>=17?solid+1:0;
      if(solid>=2)break;
      dark+=total;
      rows++;
    }
    if(solid>=2||dark>rows*23*.11)continue;
    for(let sill=extent+1;sill>=extent-Math.ceil(gap*.1);sill--){
      const light=(t:number,d:number)=>at(Math.round(t),sill-d);
      let across=0;
      for(let k=0;k<23;k++)if(light(start+gap*(.11+.78*k/22),0)<155)across++;
      if(across>=19&&printedStep(light,start,end)){
        passages.push({start,end,sill});
        break;
      }
    }
  }
  return passages;
}

// A one-pixel break at either end of a gallery can cause flood fill
// to discard both the gallery and its access. Only restore their marked
// surfaces. Do not extrapolate a floor from the distance between wings.
export function restoreWalkway(raster:SheetPixels,slab:Uint8Array,rings:Point[][]) {
  if(!rings.length)return false;
  const profile=galleryProfile(raster,rings,true);
  if(!profile)return false;
  const {left,right,top,facade,extent,span,vertical,reverse}=profile;
  const {width:w,height:h}=raster;
  const rows=vertical?w:h;
  const index=(x:number,y:number)=>{
    const row=reverse?rows-1-y:y;
    return vertical?x*w+row:row*w+x;
  };
  if(facade-top>span*.16||extent-facade<(facade-top)*1.5)return false;
  const tolerance=Math.max(2,Math.round(span*.004));
  if(!profile.sides)return false;
  // Door gaps can partially erase the inward facade in the flood fill.
  // Allow sparse contact only when all four quarters are independently
  // supported and both an open aisle and its measured entry are visible.
  const passages=throughPassages(profile);
  const contacts=[0,0,0,0];
  const depth=Math.min(extent-facade-1,Math.max(tolerance,Math.round((facade-top)*.34)));
  let supported=0;
  for(let x=left;x<=right;x++){
    for(let y=facade;y<=facade+depth;y++)if(slab[index(x,y)]){
      if(y<=facade+tolerance)supported++;
      contacts[Math.floor((x-left)*4/span)]++;
      break;
    }
  }
  if(supported<span*.72 && (!passages.length || supported<span*.27 ||
     contacts.some(n=>n<span*.03) || contacts.reduce((n,x)=>n+x,0)<span*.46))return false;
  for(let y=top;y<=facade;y++)for(let x=left;x<=right;x++)slab[index(x,y)]=1;
  for(const {start,end,sill} of passages){
    for(let y=facade;y<=sill&&y<rows;y++)for(let x=start;x<=end;x++)slab[index(x,y)]=1;
  }
  return true;
}
