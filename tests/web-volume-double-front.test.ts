import {expect,it} from 'vitest';
import {doubleFront} from '../vercel-app/app/web/plan-reserve-workspace/volume-recessed-wing';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(angle=0,hand=1,scale=1,missing=false) {
  const width=1100,height=1000,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle)*scale,s=Math.sin(angle)*scale;
  const pos=(x:number,y:number)=>[550+x*c-hand*y*s,500+x*s+hand*y*c];
  const p=(x:number,y:number)=>{const [i,j]=pos(x,y);return {x:i*100/width,y:j*100/height};};
  const line=([x,y,r,b]:number[])=>({a:p(r,b),b:p(x,y)});
  const rect=(x:number,y:number)=>[p(x-5,y-3),p(x+5,y-3),p(x+5,y+3),p(x-5,y+3)];
  const walls=[[62,-21,291,-21],[179,46,186,225],[185,0,183,130],[287,35,287,149],
    [288,-4,288,33],[287,10,286,83],[-2,-21,-2,10],[167,135,202,135],[287,137,231,136]].map(line);
  const level={structuralWalls:walls,beds:[rect(255,46),rect(255,97)],consoles:[rect(192,71)],
    kitchens:[{top:rect(82,63),seats:[1,2,3,4].map(x=>rect(100+x*12,42))}],
    sliders:[[0,0,180,0],[185,0,288,0]].map(row=>({...line(row),panels:4}))} as unknown as VolumeLevel;
  const strokes=[[167,15,167,134],[184,4,184,132],[286,10,286,130],[0,-22,62,-22],[188,0,278,0],[0,20,180,20]];
  if(!missing)strokes.push([167,14,181,14]);
  for(const [x,y,r,b] of strokes)for(let i=0;i<=500;i++){
    const [u,v]=pos(x+i*(r-x)/500,y+i*(b-y)/500);
    pixels[Math.floor(u)+width*Math.floor(v)]=0xff000000;
  }
  return {sheet:{width,height,pixels},level,line};
}
for(const [angle,hand,scale] of [[0,1,1],[.3,-1,1.22],[-1.2,1,.85]])it('splits the short bay at '+angle,()=>{
  const {sheet,level}=sample(angle,hand,scale);
  const fixed=doubleFront(sheet,level);
  expect(fixed.sliders?.map(x=>x.panels)).toEqual([4,2]);
  expect(fixed.serviceVoids).toHaveLength(2);
  expect(fixed.kitchens).toBe(level.kitchens);
  expect(fixed.beds).toBe(level.beds);
  expect(doubleFront(sheet,fixed)).toBe(fixed);
  expect(level.structuralWalls).toHaveLength(9);
});
it('does not close a door or follow a dimension instead of a return',()=>{
  const {sheet,level,line}=sample();
  const open={...level,doors:[line([167,55,167,75])]};
  expect(doubleFront(sheet,open)).toBe(open);
  expect(doubleFront(sample(0,1,1,true).sheet,level)).toBe(level);
  const single={...level,beds:level.beds?.slice(0,1)};
  expect(doubleFront(sheet,single)).toBe(single);
});
