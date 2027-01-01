import {it,expect} from 'vitest';
import {dimensionSpan,shadedApron} from '../vercel-app/app/web/plan-reserve-workspace/volume-glazed-rim';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

it('requires a separate shaded wedge and a ring before drawing a possible drain',()=>{
  const p=(x:number,y:number)=>({x:x/4,y:50+y/4});
  const level={footprints:[[p(0,0),p(300,0),p(300,80)]]} as VolumeLevel;
  const ink=(x:number,y:number)=>Math.abs(y+(x-84)*.2)<.9?190:y<0&&y>-(x-84)*.2?25:0;
  expect(shadedApron({p,ink:()=>0},300,0,level)).toBeUndefined();
  const mark=shadedApron({p,ink},300,0,level);
  expect(mark?.patch).toHaveLength(3);
  expect(mark?.drain).toBeUndefined();
  const result=shadedApron({p,ink:(x,y)=>{
    const d=Math.hypot(x-210,y+14);
    return d<2?0:d>2&&d<5?190:ink(x,y);
  }},300,0,level);
  expect(result?.drain?.x).toBeCloseTo(52.5,0);
  expect(result?.drain?.y).toBeCloseTo(46.5,0);
});
it('checks printed scale, leader position and uniqueness before fitting a width',()=>{
  const level={width:2000,height:1200} as VolumeLevel;
  const fit=(lines:[number,number,string][])=>dimensionSpan(lines,level,q=>q,(x,y)=>({x:x/20,y}));
  const size:[number,number,string]=[90,16,'6.34'];
  expect(fit([size])).toBeUndefined();
  expect(fit([size,[0,0,'1 : 100']])).toBeCloseTo(6.34*72/2.54);
  expect(fit([size,[0,0,'1:100'],[0,0,'1:50']])).toBeUndefined();
  expect(fit([[90,33,'6.34'],[0,0,'1:100']])).toBeUndefined();
  expect(fit([[90,16,'8.34'],[0,0,'1:100']])).toBeUndefined();
});
it('renders staggered tracks with relief and leaves the cutaway clear',()=>{
  function render(sign:1|-1,low:boolean){
    const rgba=new Uint8ClampedArray(128*120*4);
    const mesh=lightBuffer(128,120,rgba,35,Math.PI/3,false,true);
    mesh.slider({x:10,y:74},{x:118,y:74},15,4,sign,low);
    mesh.finish();
    return rgba;
  }
  expect(render(1,false)).not.toEqual(render(-1,false));
  expect(render(1,true).slice(0,128*60*4).some(Boolean)).toBe(false);
  expect(render(1,false).slice(0,128*60*4).some(Boolean)).toBe(true);
});
