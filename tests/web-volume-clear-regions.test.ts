import {describe,expect,it} from 'vitest';
import {clearRegions} from '../vercel-app/app/web/plan-reserve-workspace/volume-clear-regions';

// A direct pixel walk is intentionally independent of the run-based scan.
function walk(input:Uint8Array,width:number,min:number,max:number){
  const found=[];
  const mask=input.slice();
  for(let i=0;i<mask.length;i++){
    if(mask[i])continue;
    const pending=[i];
    let border=false,x=0,y=0,xx=0,yy=0,xy=0;
    mask[i]=1;
    for(const k of pending){
      const u=k%width,v=Math.floor(k/width);
      x+=u;y+=v;xx+=u*u;yy+=v*v;xy+=u*v;
      for(const p of [k-1,k+1,k-width,k+width]){
        if(mask[p]===2)border=true;
        if(!mask[p]){pending.push(p);mask[p]=1;}
      }
    }
    const area=pending.length;
    if(border||area<min||area>max)continue;
    x/=area;y/=area;
    found.push({x:x+.5,y:y+.5,xx:xx/area-x*x,xy:xy/area-x*y,yy:yy/area-y*y,area});
  }
  return found;
}

function measured(mask:Uint8Array,w:number,min:number,max:number){
  return Array.from(clearRegions(mask.slice(),w,new Int32Array(mask.length),min,max));
}

describe('Closed white regions measured in page order',()=>{
  it.each([31,32,93,128])('matches all integer moments and cutoffs for width %i',w=>{
    const h=65;
    let seed=87315;
    for(const threshold of [5,28,47,63,75,92]){
      const mask=new Uint8Array(w*h).fill(2);
      for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        mask[y*w+x]=seed%100<threshold?0:seed%47===0?2:1;
      }
      for(const [min,max] of [[1,5000],[8,250],[24,80]]){
        expect(measured(mask,w,min,max)).toEqual(walk(mask,w,min,max));
      }
    }
  });
  it('distinguishes a one-pixel open cut, a printed border and a diagonal neighbour',()=>{
    const mask=new Uint8Array(20*17).fill(1);
    for(let i=2;i<7;i++)mask.fill(0,i*20+1,i*20+9);
    mask[7*20+9]=0;
    expect(measured(mask,20,40,40)).toEqual(walk(mask,20,40,40));
    expect(measured(mask,20,1,100).map(p=>p.area)).toEqual([40,1]);
    mask[4*20]=2;
    expect(measured(mask,20,1,100).map(p=>p.area)).toEqual([1]);
    mask[4*20]=1;mask[20+3]=2;
    expect(measured(mask,20,1,100).map(p=>p.area)).toEqual([1]);
  });
});
