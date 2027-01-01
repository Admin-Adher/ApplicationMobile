import {describe,expect,it} from 'vitest';
import {poolTerrace} from '../vercel-app/app/web/plan-reserve-workspace/volume-pool-terrace';
import {prepareVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(skip='',mirror=1){
  const width=2000,height=1200,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(400.5+x*mirror)/20,y:(450.5+y)/12});
  const rect=(x:number,y:number,w:number,h:number)=>[p(x,y),p(x+w,y),p(x+w,y+h),p(x,y+h)];
  const line=(x:number,y:number,w:number,h:number)=>({a:p(x,y),b:p(x+w,y+h)});
  const ink=(x:number,y:number,w:number,h:number)=>{
    for(let i=0;i<=640;i++){
      const q=p(x+w*i/640,y+h*i/640);
      pixels[Math.floor(q.y*12)*width+Math.floor(q.x*20)]=0xff000000;
    }
  };
  const border=(x:number,y:number,w:number,h:number)=>{
    ink(x,y,w,0);ink(x,y+h,w,0);ink(x,y,0,h);ink(x+w,y,0,h);
  };
  for(const x of [74,109.2]){
    border(x,-65,21.8,43.6);
    ink(x,-53,21.8,0);
    if(skip!=='seam'||x===74)ink(x,-47.55,21.8,0);
  }
  if(skip!=='table')border(97,-60.6,11,11);
  if(skip!=='dimension')ink(-6,-93.4,140,0);
  if(skip!=='track')ink(-6,-83,140,0);
  for(const x of [-6,134])ink(x,-95,0,3.2);
  if(skip!=='pier')ink(134,-123,0,116);
  ink(140,-123,0,116);
  const hole=[p(20,-93.4),p(20,-85),p(40,-85),p(40,-86),p(70,-86),p(70,-85),p(110,-85),p(110,-93.4)];
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    footprints:[rect(-40,-140,240,240),hole,rect(18,-110,8,7)],
    structuralWalls:[line(134,-80,4,3),{...line(138,-123,0,116),widthPct:.2}],
    sliders:[{...line(-6,-80,140,0),panels:4}],
    poolFittings:[rect(0,-14,13,14)],terracePools:[rect(0,0,128,50)]};
  if(skip==='wall')level.structuralWalls!.push(line(33,-89,0,14));
  if(skip==='occupied')level.loungers=[rect(74,-65,21,43)];
  const q=p(64,-97.5);
  const run=()=>poolTerrace({width,height,pixels},level,[[q.x,q.y,skip==='number'?'3.500':'6.420']]);
  return {level,run,p,pixels};
}
describe('Pool terrace marks and seats',()=>{
  for(const mirror of [1,-1])it('keeps rails, closes only the dimension void and faces the pool '+mirror,()=>{
    const {level,run,p,pixels}=sample('',mirror),original=JSON.stringify(level),out=run();
    expect(out.footprints).toEqual([level.footprints![0],level.footprints![2]]);
    expect(out.structuralWalls).toHaveLength(1);
    expect(out.structuralWalls![0].a.x).toBeCloseTo(p(137,-123).x,6);
    expect(out.sliders).toBe(level.sliders);
    expect(out.poolFittings).toBe(level.poolFittings);
    expect(out.fittings?.map(t=>t.kind)).toEqual(['deckChair','deckChair']);
    expect(out.fittings![0].ring[2].y).toBeLessThan(out.fittings![0].ring[0].y);
    expect(out.coffeeTables).toHaveLength(1);
    expect(prepareVolumes([out],out.id)[0].fittings).toHaveLength(2);
    expect(poolTerrace({width:2000,height:1200,pixels},out,[])).toBe(out);
    expect(JSON.stringify(level)).toBe(original);
  });
  for(const reason of ['number','dimension','track','wall'])it('preserves actual boundaries without '+reason,()=>{
    const {run,level}=sample(reason);
    expect(run().footprints).toBe(level.footprints);
  });
  it('only expands a pier with a confirmed face',()=>{
    const {run,level}=sample('pier');
    expect(run().structuralWalls).toBe(level.structuralWalls);
  });
  it('checks both seams, occupancy and the independent table outline',()=>{
    for(const reason of ['seam','occupied'])expect(sample(reason).run().fittings).toBeUndefined();
    const out=sample('table').run();
    expect(out.coffeeTables).toBeUndefined();
    expect(out.fittings).toHaveLength(2);
  });
});
