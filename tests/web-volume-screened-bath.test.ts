import {describe,expect,it} from 'vitest';
import {traceSanitary} from '../vercel-app/app/web/plan-reserve-workspace/volume-sanitary';

const slab=[{x:1,y:1},{x:99,y:1},{x:99,y:99},{x:1,y:99}];
function drawing(angle:number,change=''){
  const width=100,height=100,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  for(let y=-49;y<50;y++)for(let x=-49;x<50;x++){
    const a=Math.abs(x*c+y*s),b=Math.abs(y*c-x*s);
    const capsule=(len:number)=>Math.hypot(Math.max(0,a-len),b);
    const well=change!=='inner'&&Math.abs(capsule(7)-5)<.72;
    const lip=change!=='outer'&&Math.abs(capsule(11)-9)<.94;
    const tap=change!=='drain'&&Math.hypot(a,b)<=1.4;
    const line=change==='line'&&b<.8;
    const hatch=change==='band'&&capsule(7)>5&&capsule(11)<9;
    if(well||lip||tap||line||hatch)pixels[(y+50)*width+x+50]=well?0xffcacaca:0xff666666;
  }
  return {pixels,width,height};
}

describe('Screened bath wells',()=>{
  it.each([0,.12,Math.PI/2])('measures a faint double rim and an isolated drain at %f radians',angle=>{
    const fittings=traceSanitary(drawing(angle),[slab]);
    expect(fittings.baths).toHaveLength(1);
    const [a,b,,d]=fittings.baths[0];
    expect(Math.hypot(a.x-d.x,a.y-d.y)).toBeCloseTo(40,-1);
    expect(Math.hypot(a.x-b.x,a.y-b.y)).toBeCloseTo(18,-1);
    expect(fittings.basins).toHaveLength(0);
  });
  it.each(['inner','outer','drain','line','band'])('rejects insufficient evidence (%s)',change=>{
    expect(traceSanitary(drawing(0,change),[slab]).baths).toEqual([]);
  });
  it('does not place a screened bath in a void',()=>{
    expect(traceSanitary(drawing(0),[slab,slab]).baths).toEqual([]);
  });
});
