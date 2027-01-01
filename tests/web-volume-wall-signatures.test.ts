import {describe,it,expect} from 'vitest';
import {wallSignaturesFor} from '../vercel-app/app/web/plan-reserve-workspace/volume-wall-signatures';
import {revealWindow} from '../vercel-app/app/web/plan-reserve-workspace/volume-reveal-window';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(turn=false,jamb=true,blocked=false){
  const width=2000,height=800,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const x=(u:number,v:number)=>600+(turn?v:u),y=(u:number,v:number)=>300+(turn?u:v);
  const p=(u:number,v:number)=>({x:(x(u,v)+.5)/20,y:(y(u,v)+.5)/8});
  const wall=(u:number,v:number,t:number)=>({a:p(u,v),b:p(u,t)});
  for(let t=-42;t<=42;t++)for(let u=-4;u<=4;u++){
    if(Math.abs(u)===4||u===0||(jamb&&Math.abs(t)===6))pixels[y(u,t)*width+x(u,t)]=0xff040404;
  }
  const base:VolumeLevel={id:'fixture',label:'',width,height,pins:[],rooms:[],
    footprints:[[p(-10,-50),p(-10,50),p(45,50),p(45,-50)]],
    structuralWalls:[wall(-3,-42,42),wall(3,-42,42)],doors:blocked?[wall(0,-6,6)]:[],
    baths:[[p(8,0),p(10,0),p(10,10),p(8,10)]]};
  return {sheet:{pixels,width,height},base};
}
describe('Common wall signatures',()=>{
  for(const rotated of [false,true])it('cuts all wall leaves once '+rotated,()=>{
    const {sheet,base}=sample(rotated);
    const out=wallSignaturesFor(sheet,base);
    expect(out.openings).toHaveLength(1);
    expect(out.openings?.[0].casement).toBe(true);
    expect(out.structuralWalls).toHaveLength(4);
    expect(base.structuralWalls).toHaveLength(2);
    expect(wallSignaturesFor(sheet,out)).toBe(out);
  });
  it('does not open a parallel service lining without stops',()=>{
    const {sheet,base}=sample(false,false);
    expect(wallSignaturesFor(sheet,base)).toBe(base);
  });
  it('protects conflicting doors',()=>{
    const {sheet,base}=sample(false,true,true);
    expect(wallSignaturesFor(sheet,base)).toBe(base);
  });
  it('does not infer stairs from a note alone',()=>{
    const {sheet,base}=sample(false,false);
    expect(wallSignaturesFor(sheet,base,[[31,38,'ESCALERA TIPO E3']])).toBe(base);
  });
  it('preserves the cut plane and shows a sill and frame in elevation',()=>{
    for(const cut of [false,true]){
      const spans:number[]=[];
      revealWindow({x:0,y:0},{x:70,y:20},5,.6,cut,false,false,(_a,_b,_g,from,to)=>{
        expect(to).toBeGreaterThan(from);spans.push(to);
      });
      expect(Math.max(...spans)).toBe(cut?.12:1);
      expect(spans.length).toBeGreaterThan(cut?3:12);
    }
  });
});
