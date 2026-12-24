import { describe, expect, it } from 'vitest';
import { repeatedShapes } from '../lib/copilot/plan-repeat';
import { inside } from '../lib/copilot/plan-extract-raster';

function example(mode:'copy'|'blank'|'mirrored'|'open'){
  const width=600,height=320,pixels=new Uint32Array(width*height).fill(0xffffffff);
  function box(a:number,b:number,w:number,h:number,paint=true,open=false){
    if(paint)for(let y=b;y<=b+h;y++)for(let x=a;x<=a+w;x++){
      if(x-a<3||(!open&&a+w-x<3)||y-b<3||b+h-y<3)pixels[y*width+x]=0xff000000;
    }
    const x=a/width*100,y=b/height*100,u=(a+w)/width*100,v=(b+h)/height*100;
    return {x,y,u,v,area:w*h,poly:[{x,y},{x:u,y},{x:u,y:v},{x,y:v}],score:.92,votes:3,q:.9};
  }
  const pool=[box(60,90,120,110),box(385,90,120,110),box(191,115,48,50)];
  const target=box(mode==='mirrored'?326:516,115,48,50,mode!=='blank',mode==='open');
  return {sheet:{width,height,pixels},pool,target,point:{x:(target.x+target.u)/2,y:(target.y+target.v)/2}};
}
describe('repeat-assisted room proposals',()=>{
  it.each(['copy','mirrored'] as const)('checks both patches before proposing a %s',mode=>{
    const {sheet,pool,point}=example(mode);
    const matches=repeatedShapes(sheet,pool);
    const hits=matches.filter(m=>inside(point,m.poly));
    expect(hits).toHaveLength(1);
    expect(hits[0].score).toBeGreaterThanOrEqual(.8);
  });
  it.each(['blank','open'] as const)('does not close a %s target',mode=>{
    const {sheet,pool}=example(mode);
    expect(repeatedShapes(sheet,pool)).toEqual([]);
  });
  it('prefers a close local boundary if it has more ink',()=>{
    const {sheet,pool,target,point}=example('copy');
    // A one-sided discrepancy affects the shape but not the anchor.
    pool[2].poly[0].x-=3.5/sheet.width*100;
    pool.push(target);
    const matches=repeatedShapes(sheet,pool);
    const hit=matches.find(m=>inside(point,m.poly));
    expect(hit?.poly).toEqual(target.poly);
  });
  it('vetoes a notes block, a low-confidence source, or a truncated page',()=>{
    const {sheet,pool,point}=example('copy');
    expect(repeatedShapes(sheet,pool,[[point.x,point.y,'NOTES']])).toEqual([]);
    expect(repeatedShapes({...sheet,pixels:sheet.pixels.subarray(1)},pool)).toEqual([]);
    pool[2].q=.1;
    expect(repeatedShapes(sheet,pool)).toEqual([]);
  });
});
