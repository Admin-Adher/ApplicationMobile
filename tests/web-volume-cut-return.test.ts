import {describe,it,expect} from 'vitest';
import {cutReturn} from '../vercel-app/app/web/plan-reserve-workspace/volume-cut-return';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(scale=1,shade=true,cap=true){
  const n=420*scale,pixels=new Uint32Array(n*n).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(x+115)/4.2,y:(y+160)/4.2});
  const rect=(x:number,y:number,r:number,b:number)=>[p(x,y),p(r,y),p(r,b),p(x,b)];
  const line=(x:number,y:number,r:number,b:number,thick=1)=>{
    for(let i=0;i<500;i++){
      const a=Math.floor((x+115+(r-x)*i/500)*scale),c=Math.floor((y+160+(b-y)*i/500)*scale);
      for(let j=0;j<thick*scale;j++)for(let k=0;k<thick*scale;k++)pixels[(c+j)*n+a+k]=0xff000000;
    }
  };
  if(shade)for(let y=-50*scale;y<99*scale;y++)for(let x=66*scale;x<104*scale;x++)
    pixels[(y+160*scale)*n+x+115*scale]=0xffe6e6e6;
  line(0,0,15,-46,2);
  if(cap)line(14,-46,70,-38,2);
  line(70,-38,70,14,2);line(36,14,70,14,2);line(36,-16,36,14,2);line(28,9,36,-16,2);
  for(const x of [104,107,114,117])line(x,-100,x,50,2);
  for(const y of [-100,50])line(104,y,118,y,2);
  const level:VolumeLevel={id:'mock',label:'',width:n,height:n,pins:[],rooms:[],
    footprints:[rect(104,-100,280,200)],structuralWalls:[{a:p(111,-100),b:p(111,50),widthPct:14/4.2}],
    sliders:[{a:p(118,-76),b:p(231,-76)}],
    stairs:[rect(-95,100,-77,134),[p(15,49),p(-13,40),p(0,0),p(28,9)]],
    stairRuns:[{steps:18,arrival:true,ascent:-1,exterior:{entry:rect(-91,112,-64,135),
      bridge:[p(-96,104),p(104,164),p(104,98),p(-96,38)]}},
      {steps:7,inferred:true,ascent:1,exterior:{entry:[p(12,70.4),p(-16,62),p(-13,40),p(15,49)],visibleFraction:.3}}]};
  return {sheet:{width:n,height:n,pixels},level,rect,p};
}

describe('Return at a cut flight',()=>{
  for(const size of [1,2])it('fits the shaded edge and the return independently at scale '+size,()=>{
    const {sheet,level,p}=sample(size),before=structuredClone(level);
    const out=cutReturn(sheet,level);
    const turn=out.stairRuns![1].exterior!.turn!;
    expect(turn).toHaveLength(3);
    expect(turn[0].slice(0,2)).toEqual(level.stairs![1].slice(2));
    expect(out.stairRuns![1].steps).toBe(7);
    expect(out.roofPatches![0][2].x).toBeCloseTo(p(104,98).x,8);
    expect(out.roofPatches![0][2].y).toBeCloseTo(p(104,98).y,8);
    expect(out.serviceVoids).toHaveLength(1);
    expect(out.sliders![0].frameCut).toBe(true);
    expect(out.footprints).toBe(level.footprints);
    expect(cutReturn(sheet,out)).toBe(out);
    expect(level).toEqual(before);
  });
  it('leaves the floor and wall alone without shading',()=>{
    const {sheet,level}=sample(1,false);
    const out=cutReturn(sheet,level);
    expect(out.stairRuns![1].exterior!.turn).toHaveLength(3);
    expect(out.roofPatches).toBeUndefined();
    expect(out.structuralWalls).toBe(level.structuralWalls);
  });
  it('does not bridge a missing edge or an existing deck',()=>{
    const empty=sample(1,true,false);
    expect(cutReturn(empty.sheet,empty.level)).toBe(empty.level);
    const {sheet,level,rect}=sample();
    level.decks=[rect(20,-32,45,-15)];
    expect(cutReturn(sheet,level)).toBe(level);
  });
  it('keeps an intervening door and its wall intact',()=>{
    const {sheet,level,p}=sample();
    level.doors=[{a:p(109,2),b:p(109,14)}];
    expect(cutReturn(sheet,level).structuralWalls).toBe(level.structuralWalls);
  });
});
