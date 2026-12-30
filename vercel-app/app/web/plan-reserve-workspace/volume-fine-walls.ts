import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';

// A pale filled partition or two parallel hairlines can lose the entire
// two-pixel core when resampled. Keep uninterrupted straight runs separate
// by direction. A lone run can bound a measured floor but never add a wall.
export function finePartitions({width:w,height:h,pixels}:SheetPixels) {
  const size=Math.max(w,h), count=w*h;
  const gray=new Uint8Array(count), straight=new Uint8Array(count), paired=new Uint8Array(count);
  const cores=new Uint8Array(count),long=new Uint8Array(count);
  const minimum=Math.max(24,Math.round(size*.02));
  const minDepth=Math.max(3,Math.round(size*.002)),maxDepth=Math.round(size*.008);
  for(let i=0;i<count;i++){
    const p=pixels[i];
    const r=p&255,g=p>>>8&255,b=p>>>16&255;
    gray[i]=Math.max(r,g,b)-Math.min(r,g,b)>102?255:(r+g+b)/3;
  }
  for(const vertical of [false,true]){
    const stride=vertical?w:1,normal=vertical?1:w;
    const cols=vertical?h:w,rows=vertical?w:h;
    const mask=new Uint8Array(count);
    for(let i=0;i<rows;i++){
      const offset=i*normal;
      // Long boundaries may pass under a leader or a coloured review
      // mark. Allow a short dropout only for verifying a floor contour.
      for(let j=0;j<cols;){
        if(gray[offset+j*stride]>194){j++;continue;}
        const start=j;
        let end=j,gaps=0;
        while(j<cols && j-end<=size*.003){
          if(gray[offset+j*stride]<=194)end=j+1;
          else gaps++;
          j++;
        }
        if(end-start>=size*.136 && gaps<=(end-start)*.06)
          for(let t=start;t<end;t++)long[offset+t*stride]=1;
      }
      for(let j=0;j<cols;){
        if(gray[offset+j*stride]>194){j++;continue;}
        const start=j;
        let dark=0;
        while(j<cols && gray[offset+j*stride]<=194){
          if(gray[offset+j*stride]<169)dark++;
          j++;
        }
        if(j-start<minimum)continue;
        for(let t=start;t<j;t++){
          const k=offset+t*stride;
          straight[k]=1;
          mask[k]=dark>=(j-start)*.62?2:1;
        }
      }
    }
    // Require a second sustained face. A filled strip may have a much
    // lighter centre than its borders. Never extend either end past ink.
    for(let j=0;j<cols;j++){
      let first=-1;
      for(let i=0;i<rows;i++){
        const k=i*normal+j*stride;
        if(!mask[k])continue;
        if(first>=0 && i-first>maxDepth)first=-1;
        if(first<0){if(mask[k]===2)first=i;continue;}
        if(i-first<minDepth || mask[k]!==2)continue;
        for(let r=first;r<=i;r++)paired[r*normal+j*stride]=1;
        const mid=Math.floor((first+i)/2)*normal+j*stride;
        cores[mid]=cores[mid+normal]=1;
        first=i;
      }
    }
  }
  return {straight,paired,cores,long};
}

// Scoped to a single render. The mask is never stored in plan memory.
// 0 keeps the ordinary stroke test, 1 denotes a paired core, 2 a verified
// interior where faint leader lines need to be suppressed.
export type FineDetail = {
  anchors?:{x:number;y:number}[];
  ink?:Uint8Array;
};
