import {describe,it,expect} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {fitBedroomWalls} from '../vercel-app/app/web/plan-reserve-workspace/volume-fit-bedroom-walls';

function bedroom(sign=1){
  const width=1000,height=800,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(400+sign*x)/10,y:(320+y)/8});
  const rect=(l:number,t:number,r:number,b:number)=>[p(l,t),p(l,b),p(r,b),p(r,t)];
  const wall={a:p(0,-15),b:p(0,98),widthPct:.2};
  for(let i=304;i<420;i++)for(let j=399;j<=401;j++)pixels[i*width+j]=0xff333333;
  const level:VolumeLevel={id:'a',label:'',width,height,rooms:[],pins:[],footprints:[rect(-50,-40,170,155)],
    beds:[rect(2,5,45,38)],nightstands:[rect(1.2,45,10,59)],structuralWalls:[wall],
    consoles:[rect(2,64,15,90)]};
  return {sheet:{width,height,pixels},level,p};
}

describe('Fitting from a confirmed wall face',()=>{
  for(const direction of [1,-1])it('matches both ends in a mirrored suite '+direction,()=>{
    const {sheet,level,p}=bedroom(direction);
    const out=fitBedroomWalls(sheet,level);
    for(const [q,margin] of [[out.beds![0],.001],[out.nightstands![0],.002],[out.consoles![0],0]] as const){
      for(const i of [0,1])expect(q[i].x*(1-margin)+q[3-i].x*margin).toBeCloseTo(p(1,0).x,8);
    }
    expect(out.beds![0][2]).toEqual(level.beds![0][2]);
    expect(out.structuralWalls).toEqual(level.structuralWalls);
    expect(fitBedroomWalls(sheet,out)).toBe(out);
    expect(level.beds![0][0]).toEqual(p(2,5));
  });
  it('does not cross a door or a service void',()=>{
    const {sheet,level,p}=bedroom();
    level.doors=[{a:p(1,4),b:p(1,40)}];
    level.serviceVoids=[[p(1,60),p(1,100),p(2,100),p(2,60)]];
    const out=fitBedroomWalls(sheet,level);
    expect(out.beds).toBe(level.beds);
    expect(out.consoles).toBe(level.consoles);
    expect(out.doors).toBe(level.doors);
  });
  it('rejects a blank sheet even with geometry, a stray box or a ceiling plan',()=>{
    const {sheet,level}=bedroom();
    const ceiling={...level,purpose:'ceiling' as const};
    expect(fitBedroomWalls(sheet,ceiling)).toBe(ceiling);
    sheet.pixels.fill(0xffffffff);
    expect(fitBedroomWalls(sheet,level)).toBe(level);
  });
});
