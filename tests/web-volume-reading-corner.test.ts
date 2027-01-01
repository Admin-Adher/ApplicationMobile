import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {readingCorner} from '../vercel-app/app/web/plan-reserve-workspace/volume-reading-corner';

function example(){
  const width=600,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(300.5-x)/6,y:(250.5+y)/5});
  const box=(x:number,y:number,r:number,s:number)=>[p(x,y),p(x,s),p(r,s),p(r,y)];
  const level:VolumeLevel={id:'a',label:'',pins:[],rooms:[],width,height,beds:[box(0,0,47.4,38.27)],
    nightstands:[box(0,-16,10,-6),box(0,43.3,10,53.3)],rugs:[box(10.6,72.6,44,44)],
    consoles:[box(95.2,-28,83,41)],sliders:[{a:p(97,86),b:p(-2,86)}]};
  const dot=(x:number,y:number)=>{pixels[Math.floor(250.5+y)*width+Math.floor(300.5-x)]=0xff000000;};
  const line=(x:number,y:number,r:number,s:number)=>{
    for(let i=0;i<=400;i++)dot(x+(r-x)*i/400,y+(s-y)*i/400);
  };
  const disc=(x:number,y:number)=>{
    for(let i=-4;i<=4;i++)for(let j=-4;j<=4;j++)if(Math.hypot(i,j)<=4)dot(x+i,y+j);
  };
  const read=(l=level)=>readingCorner({width,height,pixels},l);
  return {read,level,line,disc,p};
}
describe('bedroom joinery',()=>{
  it('requires independent lamp evidence and places the lamp toward the bed',()=>{
    const {read,line,disc,p,level}=example();
    for(const [a,b] of [[-25,-3.4],[41.4,73.6]]){
      line(10,a,10,b);line(0,a,10,a);line(0,b,10,b);
    }
    expect(read()).toBe(level);
    disc(5.3,49.1);
    expect(read().bedsideLights).toHaveLength(1);
    disc(5.3,-12.4);
    const l=read();
    expect(l.bedsideShelves).toHaveLength(2);
    expect(l.bedsideLights?.[1][0].y).toBeCloseTo(p(1.3,45.1).y);
    expect(l.bedsideShelves?.[1][2].y).toBeCloseTo(p(10,73.6).y);
    expect(read(l)).toBe(l);
  });
  it('requires the return and only adds chairs with their own contours',()=>{
    const {read,line,disc,level}=example();
    disc(88.5,46.2);line(83,-27,83,64);line(94,-27,94,64);
    expect(read()).toBe(level);
    line(80,64.3,95,64.3);line(79.4,65,79.4,75);line(80,75,95,75);
    expect(read().consoles).toHaveLength(2);
    expect(read().chairs).toHaveLength(0);
    line(82.5,52.4,75,53.1);line(75,61,82.5,61.8);line(73.1,54.2,73.1,60);
    line(34.2,56.4,21.8,72.5);line(24.9,49.2,12.6,65.3);
    line(34.2,56.4,24.9,49.2);line(21.8,72.5,12.6,65.3);
    const l=read();
    expect(l.chairs).toHaveLength(1);
    expect(l.deskLights).toHaveLength(1);
    expect(l.fittings?.map(t=>t.kind)).toEqual(['paddedSeat']);
    expect(read(l)).toBe(l);
    expect(read({...level,sliders:[]})).not.toHaveProperty('fittings');
  });
});

it('separates the end units only where both internal joints are drawn',()=>{
  const {read,line,disc,level,p}=example();
  level.structuralWalls=[{a:p(98.2,-29),b:p(98.2,87),widthPct:1}];
  disc(88.5,46.2);line(83,-27,83,64);line(94,-27,94,64);
  line(80,64.3,95,64.3);line(79.4,65,79.4,75);line(80,75,95,75);
  line(84,66,84,74);
  expect(read().consoles).toHaveLength(2);
  line(89.5,66,89.5,74);
  const out=read();
  expect(out.consoles).toHaveLength(4);
  expect(out.consoles![0][0].x).toBeCloseTo(p(93.9,-29).x);
  expect(out.structuralWalls![0].a.x-out.structuralWalls![0].widthPct!/2).toBeCloseTo(p(101.2,0).x);
  expect(read(out)).toBe(out);
});
