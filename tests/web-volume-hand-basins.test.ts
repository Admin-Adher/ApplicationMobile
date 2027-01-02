import {describe,expect,it} from 'vitest';
import type { VolumeLevel } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {handBasins} from '../vercel-app/app/web/plan-reserve-workspace/volume-hand-basins';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

function example(mode='',quarter=false){
  const width=2000,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(s:number,t:number)=>({x:(400.5+(quarter?-t:s))*100/width,y:(150.5+(quarter?s:t))*100/height});
  const rect=(x:number,y:number,d:number,r:number)=>[p(x,y),p(x,r),p(d,r),p(d,y)];
  const line=(x:number,y:number,d:number,r:number)=>({a:p(x,y),b:p(d,r)});
  const skew=(x:number,y:number)=>p(x-y*.031,y+x*.031);
  const basin=[skew(-4,-6),skew(-4,6),skew(4,6),skew(4,-6)];
  for(let i=-12;i<=6;i++)for(let j=-16;j<=16;j++){
    const ink=(i<=-4&&mode!=='bare')||Math.abs(j)<=5&&i>=-4&&i<=4&&
      (Math.abs(j)>=5||i>=3||i<=-3||!j&&i<1&&mode!=='no-tap'||mode==='solid');
    if(ink){
      const a=p(i,j);
      pixels[Math.floor(a.x*width/100)+Math.floor(a.y*height/100)*width]=0xff060606;
    }
  }
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    footprints:[rect(-40,-60,70,60)],basins:mode==='pair'?[basin,rect(-4,12,4,24)]:[basin],
    structuralWalls:[line(-10,-19,-10,19),line(-10,-16,34,-16),line(-10,16,36,16)],
    doors:mode==='door'?[line(-9,6,-9,12)]:[],
    insetCounters:mode==='top'?[rect(-6,-12,6,12)]:[],
    toilets:mode==='empty'?[]:[mode==='reversed'?rect(23,-4,36,4):rect(36,4,23,-4)]};
  return {sheet:{width,height,pixels},level,basin,p};
}

describe('Individual hand basin opposite an observed WC',()=>{
  it.each([false,true])('registers the ceramic back on the inner face and retains the tap side, rotated=%s',quarter=>{
    const {sheet,level,p}=example('',quarter);
    const {basins,basinFaces}=handBasins(sheet,level);
    const [a,b,,d]=basins[0],face=basinFaces[0]!;
    expect(face).toHaveLength(4);
    const side=quarter?'y':'x',along=quarter?'x':'y';
    expect(a[side]).toBeCloseTo(b[side],8);
    expect(a[side]).toBeCloseTo(face[0][side],8);
    expect(face[0][side]).toBeCloseTo(face[1][side],8);
    expect(d[side]).toBeGreaterThan(a[side]);
    const units=quarter?20:4;
    expect(Math.abs(a[along]-p(0,-5.5)[along])*units).toBeLessThan(.25);
    expect(Math.abs(b[along]-p(0,5.5)[along])*units).toBeLessThan(.25);
    expect(face[2][side]).toBeCloseTo(p(-10,16)[side],8);
  });
  it.each(['bare','no-tap','solid','empty','pair','reversed','door','top'])('skips ambiguous or protected geometry (%s)',mode=>{
    const {sheet,level,basin}=example(mode);
    const r=handBasins(sheet,level);
    expect(r.basins[0]).toBe(basin);
    expect(r.basinFaces.some(Boolean)).toBe(false);
  });
  it('lowers the basin lining with the partition without losing its base',()=>{
    const draw=(low?:boolean)=>{
      const pixels=new Uint8ClampedArray(80*100*4);
      const mesh=lightBuffer(80,100,pixels,40,Math.PI/3,false,true);
      mesh.lining([{x:45,y:52},{x:45,y:90},{x:25,y:90},{x:25,y:52}],8,low);
      return (y:number)=>pixels[4*(y*80+36)+3];
    };
    expect(draw()(20)).toBe(255);
    const low=draw(true);
    expect(low(20)).toBe(0);
    expect(low(60)).toBe(255);
  });
  it('fills only the distance to the wall face and draws the tap towards the centre',()=>{
    const pixels=new Uint8ClampedArray(120*140*4);
    const mesh=lightBuffer(120,140,pixels,.01,Math.PI/2,false,true);
    const p=(x:number,y:number)=>({x,y});
    mesh.lining([p(29,6),p(29,127),p(10,127),p(10,6)],10);
    mesh.fixture([p(29,16),p(29,116),p(109,116),p(109,16)],'basins',undefined,true,true);
    const pixel=(x:number,y:number)=>[...pixels.slice(4*(y*120+x),4*(y*120+x)+4)];
    expect(pixel(14,68)[3]).toBe(0);
    for(let i=15;i<29;i++)expect(pixel(i,66)[3]).toBe(255);
    expect(pixel(55,66)[0]).toBeLessThan(pixel(55,53)[0]);
    expect(pixel(111,66)[3]).toBe(0);
  });
});
