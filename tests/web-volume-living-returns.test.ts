import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {livingReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-living-returns';

function fixture(angle:number,skip=''){
  const width=800,height=700,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle)*1.12,s=Math.sin(angle)*1.12;
  const p=(x:number,y:number)=>({x:(456+x*c-y*s)*100/width,y:(241+x*s+y*c)*100/height});
  const rect=(x:number,y:number,r:number,b:number)=>[p(x,y),p(r,y),p(r,b),p(x,b)];
  const line=([x,y,r,b]:number[])=>({a:p(x,y),b:p(r,b)});
  const walls=[[9,227,11,224],[17,78,17,271],[17,-83,17,-7],[0,-7,0,0],[0,24,0,32],[0,32,17,32],
    [17,32,17,78],[0,-7,17,-7],[-150,-40,-150,230]].map(line);
  const level={id:'mock',label:'',width,height,rooms:[],pins:[],stairs:[],stairRuns:[],
    doors:[line([0,0,0,24.18])],structuralWalls:walls,
    tables:[rect(-109,41,-31,68)],footprints:[rect(-177,-102,50,290)],
    sliders:[line([-139,-86,9,-86]),line([-139,227,9,227])],
    kitchens:[{top:rect(-116,-48,-22,-22),sink:rect(-43,-45,-25,-33),hob:rect(-78,-45,-61,-32),
      seats:[-61,-22].flatMap(y=>[-114,-101].map(x=>rect(x,y,x+8,y+7)))}]} as VolumeLevel;
  const bands=[[0,-77,0,-10],[0,-10,14,-10],[11,-63,11,-52],[-3,41,-3,79],[8,42,8,79],[-1,40,10,40],
    [-1,80.2,10,80.2],[-.6,82,-.6,215],[1.7,175,1.7,215],[0,216.8,9,216.8],[10,218,10,223],
    [2,147.8,13,147.8],[2,174.3,13,174.3],[9.8,151,9.8,171],[14,109,14,215],[9,96,19,96]];
  if(skip==='return')bands.splice(9,1);
  if(skip==='blocked')bands.push([-5,113,-5,143]);
  if(skip!=='island')bands.push([-87,-62.2,-26,-62.2],...[-87,-63.4,-47.8,-26.2].map(x=>[x,-62,x,-48.5]));
  for(const [x,y,a,b] of bands)for(let i=0;i<1000;i++){
    const q=p(x+(a-x)*i/1000,y+(b-y)*i/1000);
    pixels[Math.floor(q.y*height/100)*width+Math.floor(q.x*width/100)]=0xff000000;
  }
  return {sheet:{width,height,pixels},level,rect,line};
}

describe('living room returns and fitted cabinets',()=>{
  it.each([0,.27,-.55])('preserves both openings and furniture at %s',angle=>{
    const {sheet,level}=fixture(angle);
    const fixed=livingReturns(sheet,level);
    expect(fixed.doors).toBe(level.doors);
    expect(fixed.sliders).toHaveLength(2);
    expect(fixed.sliders![1].a).toBe(level.sliders![1].a);
    expect(fixed.sliders![1].frameCut).toBe(true);
    expect(fixed.bayCabinets).toHaveLength(5);
    expect(fixed.consoles).toHaveLength(3);
    expect(fixed.tables).toBe(level.tables);
    expect(fixed.kitchens).toBe(level.kitchens);
    expect(fixed.structuralWalls).toContain(level.structuralWalls![8]);
    expect(livingReturns(sheet,fixed)).toBe(fixed);
  });
  it('does not infer an island extension from a hob alone',()=>{
    const {sheet,level}=fixture(.22,'island');
    const fixed=livingReturns(sheet,level);
    expect(fixed.consoles).toHaveLength(0);
    expect(fixed.bayCabinets).toHaveLength(5);
  });
  it.each(['return','blocked','door','existing','sink','short slab'])('rejects conflicts including %s',reason=>{
    const {sheet,level,rect,line}=fixture(-.24,reason);
    if(reason==='door')level.doors!.push(line([-1,90,-1,110]));
    if(reason==='existing')level.bayCabinets=[rect(0,-54,8,-35)];
    if(reason==='sink')level.kitchens![0].sink=[];
    if(reason==='short slab')level.footprints=[rect(-160,-102,10,290)];
    expect(livingReturns(sheet,level)).toBe(level);
  });
});
