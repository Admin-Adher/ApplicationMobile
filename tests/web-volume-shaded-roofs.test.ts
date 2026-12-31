import {describe,expect,it} from 'vitest';
import {traceShadedRoofs} from '../vercel-app/app/web/plan-reserve-workspace/volume-shaded-roofs';
import {inside} from '../lib/copilot/plan-extract-raster';
import type {PlanAnalysis} from '../lib/copilot/plan-intelligence';

function sheet(mirror=false,paint=0xffdddddd){
  const width=800,height=600,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const x=(u:number)=>mirror?width-u:u;
  const point=(u:number,v:number)=>({x:x(u)/8,y:v/6});
  const rect=(u:number,v:number,w:number,h:number)=>[point(u,v),point(u+w,v),point(u+w,v+h),point(u,v+h)];
  const slab=[rect(104,80,330,420)];
  const lines:PlanAnalysis['lines']=[];
  for(const start of [90,300]){
    for(let j=0;j<170;j++)for(let i=438;i<580-j*.34;i++)
      pixels[(start+j)*width+x(i)]=j===60||i===485?0xff000000:paint;
    for(const [u,v] of [[450,60],[485,30],[516,60],[485,110]])
      lines.push([x(u)/8,(start+v)/6,v===110?'1,5 %':'2.0%']);
  }
  return {raster:{width,height,pixels},point,slab,lines,rect};
}

describe('Shaded sloping surfaces beyond a storey',()=>{
  for(const mirror of [false,true])it('retains the slant and the opening between roofs, mirror '+mirror,()=>{
    const {raster,slab,lines,point}=sheet(mirror);
    const before=structuredClone(slab);
    const rings=traceShadedRoofs(raster,lines,slab);
    expect(slab).toEqual(before);
    expect(rings).toHaveLength(2);
    const covered=(x:number,y:number)=>rings.some(poly=>inside(point(x,y),poly));
    expect(covered(555,110)).toBe(true);
    expect(covered(555,235)).toBe(false);
    expect(covered(480,280)).toBe(false);
    expect(covered(480,360)).toBe(true);
    expect(covered(420,360)).toBe(false);
  });

  it('rejects duplicated notes, revisions and slopes outside the shaded component',()=>{
    const {raster,lines,slab}=sheet();
    expect(traceShadedRoofs(raster,[...lines.slice(0,2),...lines.slice(0,2)],slab)).toEqual([]);
    expect(traceShadedRoofs(raster,lines.map(([x,y])=>[x,y,'100% CD']),slab)).toEqual([]);
    expect(traceShadedRoofs(raster,lines.map(([x,y,t])=>[x-30,y,t]),slab)).toEqual([]);
  });

  it('rejects unshaded, coloured, isolated or interior shapes',()=>{
    for(const colour of [0xffffffff,0xffd0eed0,0x00dddddd]){
      const {raster,slab,lines}=sheet(false,colour);
      expect(traceShadedRoofs(raster,lines,slab)).toEqual([]);
    }
    const {raster,lines,rect}=sheet();
    expect(traceShadedRoofs(raster,lines,[rect(80,40,630,510)])).toEqual([]);
    expect(traceShadedRoofs(raster,lines,[rect(80,40,200,510)])).toEqual([]);
  });

  it('leaves a courtyard open instead of extruding a solid out of a ring',()=>{
    const {raster,lines,slab}=sheet();
    for(let y=115;y<242;y++)raster.pixels.fill(0xffffffff,y*800+460,y*800+520);
    expect(traceShadedRoofs(raster,lines,slab)).toHaveLength(1);
    expect(traceShadedRoofs({...raster,height:200},lines,slab)).toEqual([]);
  });
});
