import {describe,expect,it} from 'vitest';
import {wallEnds} from '../vercel-app/app/web/plan-reserve-workspace/volume-jamb-ends';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

describe('Wall returns at an opening',()=>{
  it.each([18,37,75,89.98])('keeps only the remote return at an elevation of %s',angle=>{
    const tilt=angle*Math.PI/180;
    for(const yaw of [-2.7,-.7,0,1.3,Math.PI]){
      const p=(u:number,v=0)=>({x:u*Math.cos(yaw)-v*Math.sin(yaw),
        y:(u*Math.sin(yaw)+v*Math.cos(yaw))*Math.sin(tilt)});
      const cap=wallEnds([{a:p(0),b:p(17)}],tilt,10);
      expect(cap(p(0),p(-12))).toBe(0);
      expect(cap(p(17),p(22))).toBe(0);
      expect(cap(p(0),p(-10,2.3))).toBe(0);
      expect(cap(p(0),p(-10,3))).toBe(3.2);
      expect(cap(p(-12),p(0))).toBe(3.2);
      expect(cap(p(0),p(0,6))).toBe(3.2);
      expect(cap(p(0,1),p(-12,1))).toBe(3.2);
      expect(cap(p(17),p(2))).toBe(3.2);
    }
  });
  it('leaves both ends of a narrow sill visible on the actual depth buffer',()=>{
    const pixels=new Uint8ClampedArray(100*100*4);
    const tilt=89.98*Math.PI/180;
    const buffer=lightBuffer(100,100,pixels,100*Math.cos(tilt),tilt,false,true);
    const p=(x:number)=>({x,y:50});
    const cap=wallEnds([{a:p(37),b:p(63)}],tilt,12);
    for(const [a,b] of [[p(8),p(37)],[p(63),p(92)]]){
      buffer.strip(a,b,12,0,1,undefined,undefined,cap(a,b),cap(b,a));
    }
    const alpha=(x:number)=>pixels[4*(100*50+x)+3];
    for(let i=37;i<63;i++)expect(alpha(i)).toBe(0);
    for(const x of [6,36,63,94])expect(alpha(x)).toBe(255);
    buffer.doorway(p(37),p(63),12);
    for(const x of [37,62])expect(pixels[4*(100*50+x)]).toBe(179);
  });
});
