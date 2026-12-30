import {describe,expect,it} from 'vitest';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

function render(rise=80,blue=false){
  const width=220,height=170,pixels=new Uint8ClampedArray(width*height*4);
  const mesh=lightBuffer(width,height,pixels,rise,rise<1?Math.PI/2:Math.PI/4,blue,true);
  const color=(x:number,y:number)=>[...pixels.slice((y*width+x)*4,(y*width+x)*4+4)];
  return {pixels,mesh,color};
}

describe('Built-in wardrobe cutaway',()=>{
  const shape=[{x:20,y:132},{x:200,y:132},{x:200,y:100},{x:20,y:100}];
  it.each([false,true])('keeps the pulls on the long aisle face, mirrored=%s',reverse=>{
    const front=render(),back=render();
    front.mesh.wardrobe(reverse?[shape[1],shape[0],shape[3],shape[2]]:shape);
    back.mesh.wardrobe([...shape].reverse());
    const strip=(view:ReturnType<typeof render>)=>Array.from({length:170},(_,x)=>view.color(25+x,100)[0]);
    expect(Math.max(...strip(front))-Math.min(...strip(front))).toBeGreaterThan(45);
    expect(new Set(strip(back)).size).toBe(1);
    expect(front.color(110,32)[3]).toBe(0);
    expect(front.color(110,35)[3]).toBe(255);
    expect(front.color(110,134)[3]).toBe(0);
  });
  it('respects a tapered footprint from overhead and keeps the wall above the case',()=>{
    const {mesh,color}=render(.01);
    mesh.wardrobe([shape[0],shape[1],{x:180,y:100},{x:39,y:100}]);
    expect(color(26,104)[3]).toBe(0);
    expect(color(196,104)[3]).toBe(0);
    const [r,,b]=color(70,113);
    expect(r-b).toBeGreaterThan(45);
    mesh.strip({x:20,y:112},{x:200,y:112},4);
    expect(color(70,113)[2]).toBeGreaterThan(235);
  });
  it('retains the assembled blue palette and ignores degenerate outlines',()=>{
    const {mesh,color,pixels}=render(80,true);
    mesh.wardrobe([]);
    mesh.wardrobe(shape.map(()=>shape[0]));
    expect(pixels.some(Boolean)).toBe(false);
    mesh.wardrobe(shape);
    const [r,,b]=color(73,50);
    expect(b).toBeGreaterThan(r);
  });
});
