import {describe,expect,it} from 'vitest';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

function target(angle:number,tilt:number,length=100,depth=34){
  const pixels=new Uint8ClampedArray(200*200*4);
  const buffer=lightBuffer(200,200,pixels,54,tilt,false,false);
  const c=Math.cos(angle),s=Math.sin(angle);
  const at=(u:number,v:number)=>({x:100+c*u-s*v,y:120+(s*u+c*v)*Math.sin(tilt)});
  const outline=[at(-length/2,-depth/2),at(length/2,-depth/2),at(length/2,depth/2),at(-length/2,depth/2)];
  const alpha=(u:number,v:number,z:number)=>{
    const p=at(u,v);
    return pixels[(Math.floor(p.y-z)*200+Math.floor(p.x))*4+3];
  };
  return {buffer,pixels,outline,alpha};
}

describe('Dining tops in the local floor plane',()=>{
  it.each([[0,.55],[.43,.34],[-.65,1.14],[Math.PI/2,.8]])('keeps the long edges and the four corners at yaw %f tilt %f',(angle,tilt)=>{
    const {buffer,outline,pixels,alpha}=target(angle,tilt);
    buffer.diningTable(outline);
    for(const s of [-1,1])for(const t of [-1,1])expect(alpha(46*s,13*t,15)).toBe(255);
    expect(alpha(0,40,15)).toBe(0);
    expect(alpha(0,-40,15)).toBe(0);
    const reverse=target(angle,tilt);
    reverse.buffer.diningTable(reverse.outline.slice().reverse());
    expect(Buffer.from(reverse.pixels).equals(Buffer.from(pixels))).toBe(true);
  });
  it('leaves square bounds circular after foreshortening',()=>{
    const a=target(.37,.28,66,66),b=target(.37,.28,66,66);
    a.buffer.diningTable(a.outline);
    b.buffer.roundTable(b.outline);
    expect(Buffer.from(a.pixels).equals(Buffer.from(b.pixels))).toBe(true);
    expect(a.pixels.some(Boolean)).toBe(true);
  });
});
