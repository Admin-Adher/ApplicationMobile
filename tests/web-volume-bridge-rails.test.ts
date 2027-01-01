import {describe,it,expect} from 'vitest';
import {bridgeRails} from '../vercel-app/app/web/plan-reserve-workspace/volume-bridge-rails';

describe('Handrail depth across two storeys',()=>{
  it('uses the same device coordinates at a clipped floor edge',()=>{
    const depth=new Float32Array([0,105,0,0]),rgba=new Uint8ClampedArray(16);
    rgba[4]=199;
    const top=bridgeRails([],{depth,railPixels:[1]},rgba,2,52,10,100,6,()=>false);
    const upper=new Uint8ClampedArray(16);
    bridgeRails(top,{depth:new Float32Array(4),railPixels:[]},upper,2,53,9,100,6,()=>false);
    expect(upper[8]).toBe(199);
    expect(upper[4]).toBe(0);
  });
  it('respects nearer walls, the slab surface and the lower face of the slab',()=>{
    const depth=new Float32Array([9,0,0,0]),rgba=new Uint8ClampedArray(16);
    bridgeRails([0,0,5,255,1,0,-2,255,2,0,-1,255,3,0,-9,255],{depth,railPixels:[]},rgba,4,0,0,100,6,x=>x<2);
    expect(Array.from(new Uint32Array(rgba.buffer))).toEqual([0,0,255,0]);
  });
});
