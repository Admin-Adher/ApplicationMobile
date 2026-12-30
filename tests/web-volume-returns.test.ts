import {describe,expect,it} from 'vitest';
import {lateralReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-returns';

function fixture(gap=false,outer=true,overlap=false) {
  const size=1200,pixels=new Uint32Array(size*size).fill(0xffffffff);
  const at=(t:number,d:number)=>({x:(400+t*.8-d*.6)*100/size,y:(300+t*.6+d*.8)*100/size});
  const sheet={width:size,height:size,pixels};
  const slider={a:at(0,0),b:at(150,0)};
  const wall={a:at(7,162),b:at(97,162)};
  const slab=[at(overlap?-25:4,-10),at(175,-10),at(175,175),at(overlap?-25:4,175)];
  for(let y=285;y<460;y++)for(let x=282;x<420;x++){
    const t=(x+.5-400)*.8+(y+.5-300)*.6,d=(y+.5-300)*.8-(x+.5-400)*.6;
    if(d<0||d>162||(gap&&d>=66&&d<=77))continue;
    if(Math.abs(t-4)<1.55||(outer&&Math.abs(t+6)<1.55))pixels[y*size+x]=0xff000000;
  }
  const get=()=>lateralReturns(sheet,[wall],[slider],[slab]);
  return {sheet,wall,slider,slab,get,at};
}

describe('Printed wall at an oblique glazed edge',()=>{
  it('recovers the supported side once and retains the two original anchors',()=>{
    const {sheet,wall,slider,slab,get,at}=fixture();
    const snapshot=JSON.stringify([wall,slider,slab]);
    const walls=get();
    expect(walls).toHaveLength(2);
    expect(walls[0]).toBe(wall);
    expect(walls[1].a.x).toBeCloseTo(at(4,0).x,0);
    expect(walls[1].b.y).toBeCloseTo(at(4,162).y,0);
    expect(lateralReturns(sheet,walls,[slider],[slab])).toBe(walls);
    expect(lateralReturns(sheet,[wall],[{a:slider.b,b:slider.a}],[slab])).toEqual(walls);
    expect(JSON.stringify([wall,slider,slab])).toBe(snapshot);
  });
  it('keeps a door open even when the remaining strokes are dense',()=>{
    expect(fixture(true).get()).toHaveLength(1);
  });
  it('does not use a single line, filled band, interior parallel strokes or an unanchored edge',()=>{
    expect(fixture(false,false).get()).toHaveLength(1);
    expect(fixture(false,true,true).get()).toHaveLength(1);
    const {sheet,wall,slider,slab,at}=fixture();
    const other={a:at(52,162),b:wall.b};
    expect(lateralReturns(sheet,[other],[slider],[slab])).toEqual([other]);
    sheet.pixels.fill(0xff000000);
    expect(lateralReturns(sheet,[wall],[slider],[slab])).toEqual([wall]);
    expect(lateralReturns({...sheet,width:40},[wall],[slider],[slab])).toEqual([wall]);
  });
});
