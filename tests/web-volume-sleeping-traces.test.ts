import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {sleepingTraces} from '../vercel-app/app/web/plan-reserve-workspace/volume-sleeping-traces';

function scene(turn=0,grid=false,broken=false,curtain=true){
  const n=460,pixels=new Uint32Array(n*n).fill(0xffffffff);
  const c=Math.cos(turn),s=Math.sin(turn);
  const point=(x:number,y:number)=>({x:50+(c*x-s*y)*200/n,y:50+(s*x+c*y)*200/n});
  const rect=(x:number,y:number,r:number,t:number)=>[point(x,y),point(x,t),point(r,t),point(r,y)];
  const line=(x:number,y:number,r:number,t:number)=>({a:point(x,y),b:point(r,t)});
  const level:VolumeLevel={id:'model',label:'',width:n,height:n,rooms:[],pins:[],purpose:'furniture',
    footprints:[rect(-26,-100,105,95)],beds:[rect(0,-18,43,18)],
    nightstands:[rect(0,-34,9,-23),rect(0,23,9,34)],consoles:[rect(81,-39,70,42)],
    structuralWalls:[line(-5,-85,-5,69),line(-11,69,87,69),line(83,-85,83,69)]};
  for(let i=0;i<n;i++)for(let j=0;j<n;j++){
    const a=(i+.5-n/2)/2,b=(j+.5-n/2)/2,x=a*c+b*s,y=b*c-a*s;
    const outline=(l:number,h:number)=>((grid||x>10&&x<41)&&(Math.abs(y-l)<.48||Math.abs(y-h)<.48))||
      (y>l&&y<h&&(Math.abs(x-10)<.48||!broken&&Math.abs(x-41)<.48));
    if(outline(-48,-23)||outline(22,39))pixels[j*n+i]=0xff969696;
    if(Math.abs(y-69)<2.1||curtain&&y>60&&y<65&&(x<24||x>57)&&Math.sin(1.7*x)>0)pixels[j*n+i]=0xff151515;
  }
  return {sheet:{pixels,width:n,height:n},level,line,rect};
}

describe('Independent observations for each bedroom',()=>{
  for(const angle of [0,.24,-.47])it('fits two unequal outlines and splits only the glazed span '+angle,()=>{
    const {sheet,level}=scene(angle);
    const result=sleepingTraces(sheet,level);
    expect(result.rugs).toHaveLength(2);
    expect(result.openings).toHaveLength(1);
    expect(result.openings![0].glassPct).toBeGreaterThan(0);
    expect(result.structuralWalls).toHaveLength(4);
    expect(sleepingTraces(sheet,result)).toBe(result);
    expect(result.footprints).toBe(level.footprints);
    expect(level.rugs).toBeUndefined();
  });
  it('rejects extended grid lines and open contours',()=>{
    for(const {level,sheet} of [scene(0,true),scene(0,false,true)])expect(sleepingTraces(sheet,level).rugs).toBeUndefined();
  });
  it('keeps a door, solid wall and existing glazing intact',()=>{
    const {level,sheet,line}=scene();
    for(const key of ['doors','openings','sliders'] as const){
      const input={...level,[key]:[line(13,69,36,69)]};
      expect(sleepingTraces(sheet,input).structuralWalls).toBe(input.structuralWalls);
    }
    const solid=scene(0,false,false,false);
    expect(sleepingTraces(solid.sheet,solid.level).openings).toBeUndefined();
  });
  it('excludes technical sheets and retains an existing rug',()=>{
    const {level,sheet,rect}=scene();
    const ceiling={...level,purpose:'ceiling' as const};
    expect(sleepingTraces(sheet,ceiling)).toBe(ceiling);
    const rugs=[rect(0,-45,60,45)];
    expect(sleepingTraces(sheet,{...level,rugs}).rugs).toBe(rugs);
  });
  it('requires hatch evidence, a rear wall and clear access for a fitted unit',()=>{
    const {level,sheet,line}=scene();
    const input={...level,consoles:[]};
    expect(sleepingTraces(sheet,input).consoles).toHaveLength(0);
    for(let i=0;i<sheet.width;i++)for(let j=0;j<sheet.height;j++){
      const x=(i-230)/2,y=(j-230)/2;
      if(x>=68&&x<81&&Math.abs(y)<37&&(x===68||(x+y)%5===0))sheet.pixels[j*sheet.width+i]=0xffadadad;
    }
    expect(sleepingTraces(sheet,input).consoles).toHaveLength(1);
    expect(sleepingTraces(sheet,{...input,doors:[line(73,-12,73,10)]}).consoles).toHaveLength(0);
  });
});

it('rejoins a broken track without erasing a wider pier',()=>{
  const {level,sheet,line}=scene();
  const build=(gap:number)=>sleepingTraces(sheet,{...level,
    structuralWalls:[line(-3,69,34,69),line(34+gap,69,86,69)]});
  expect(build(2).openings).toHaveLength(1);
  expect(build(5).openings).toBeUndefined();
});
