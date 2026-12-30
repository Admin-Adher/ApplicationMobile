import { describe, expect, it } from 'vitest';
import { traceStairFlights } from '../vercel-app/app/web/plan-reserve-workspace/volume-stairs';

function drawing(mode:'match'|'blank'|'solid'|'shift'|'short'){
  const width=500,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:x/5,y:y/4});
  const slab=[point(30,30),point(470,30),point(470,340),point(30,340)];
  const walls=[{a:point(99,100),b:point(99,238)}];
  const stroke=(x:number,y:number,w:number,h=1)=>{
    for(let i=y;i<y+h;i++)pixels.fill(0xff111111,i*width+x,i*width+x+w);
  };
  stroke(98,100,3,139);stroke(136,100,3,139);
  for(let i=0;i<=16;i++){
    const y=100+7*i;
    if(i>10&&mode==='blank'||i>13&&mode==='short')continue;
    if(i>10&&mode==='solid')stroke(101,y,35);
    const shift=i>10&&mode==='shift'?3:0;
    for(let j=0;j<4;j++)stroke(101+j*9+shift,y,7);
    // A transverse annotation prevents clear contrast on two rows.
    if(i===11||i===12)stroke(101,y+2,35);
  }
  return traceStairFlights({width,height,pixels},walls,[slab]);
}

describe('Projected stair with repeated dashes',()=>{
  it('continues to the last printed edge past dimension strokes',()=>{
    const flights=drawing('match');
    expect(flights).toHaveLength(1);
    expect(flights[0].steps).toBe(16);
    expect(flights[0].poly[3].y).toBe(53);
    expect(flights[0].ascent).toBeUndefined();
  });
  it('does not extrapolate into paper, a landing or a changed pattern',()=>{
    for(const mode of ['blank','solid','shift','short'] as const){
      const flights=drawing(mode);
      expect(flights).toHaveLength(1);
      expect(flights[0].steps,mode).toBe(10);
    }
  });
});
