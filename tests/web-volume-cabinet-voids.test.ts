import {describe,it,expect} from 'vitest';
import {fixtureVoids} from '../vercel-app/app/web/plan-reserve-workspace/volume-fixture-voids';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(mode='',rotate=false,flip=false){
  const width=2000,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const local=(u:number,v:number)=>({x:390+(rotate?-v:u)*(flip?-1:1),y:180+(rotate?u:v)});
  function at(u:number,v:number){
    const p=local(u,v);
    return {x:p.x*100/width,y:p.y*100/height};
  }
  const line=(u:number,v:number,x:number,y:number)=>({a:at(u,v),b:at(x,y)});
  const box=(u:number,v:number,x:number,y:number)=>[at(u,v),at(x,v),at(x,y),at(u,y)];
  const slab=box(-92,-75,94,105);
  const hole=[at(0,0),at(0,32),at(13,32),at(13,25),at(15,25),at(15,6),at(13,6),at(13,0)];
  if(flip){slab.reverse();hole.reverse();}
  const walls=[line(-1,-5,-1,37),line(21,-26,21,62),line(-8,-5,21,-5)];
  const level:VolumeLevel={id:'a',label:'L',width,height,pins:[],rooms:[],structuralWalls:walls,
    footprints:[slab,hole]};
  for(let u=-7;u<20;u++)for(let v=-3;v<=36;v++){
    const edge=u>=-4&&u<0&&mode!=='front'||u>=13&&mode!=='back';
    const bar=mode==='missing'?false:mode==='offset'?v===11||v===12:
      mode==='line'?v===15:v===15||v===16;
    const cross=mode==='cross'&&u===v||mode==='mark'&&u===6&&v===23;
    const panel=u>=0&&u<13&&(bar||v===-1||v===32&&mode!=='rim'||cross);
    const p=local(u+.5,v+.5);
    if(edge||panel)pixels[Math.floor(p.y)*width+Math.floor(p.x)]=
      u===-3&&mode!=='solid'?0xff888888:0xff0a0a0a;
  }
  return {sheet:{width,height,pixels},level,slab,hole,box,line,walls};
}

describe('Casework traced as a small slab void',()=>{
  it.each([[false,false],[false,true],[true,false],[true,true]])('retains the slab and all walls (rotated %s, mirrored %s)',(rotation,flip)=>{
    const {sheet,level,hole,slab,walls}=sample('',rotation,flip);
    const observed=fixtureVoids(sheet,level);
    expect([...observed.holes]).toEqual([hole]);
    expect(observed.holes.has(hole)).toBe(true);
    expect(observed.sliding).toEqual([]);
    const out=auditVolume(sheet,level);
    expect(out.level.footprints).toEqual([slab]);
    expect(out.level.structuralWalls).toEqual(walls);
    expect(out.level.slidingAccess).toBeUndefined();
    expect(out.report.issues).toContainEqual({kind:'slab',status:'corrected',count:1});
    expect(level.footprints).toEqual([slab,hole]);
    expect(auditVolume(sheet,out.level).report.repaired).toBe(0);
  });

  it.each(['missing','offset','line','cross','mark','front','back','rim','solid'])('keeps the void if the paired symbol is uncertain (%s)',mode=>{
    const {sheet,level}=sample(mode);
    expect(fixtureVoids(sheet,level).holes.size).toBe(0);
  });

  it('preserves shafts, islands, obstructions and incomplete returns',()=>{
    const {sheet,level,slab,hole,line,box,walls}=sample();
    for(const patch of [
      {footprints:[slab,box(0,0,15,32).reverse()]},{footprints:[slab,hole.slice().reverse()]},
      {footprints:[slab,hole,box(3,3,7,10)]},{footprints:[slab,hole,box(-8,10,-4,20).reverse()]},
      {footprints:[box(48,50,80,86),hole]},{footprints:[slab,hole,box(-12,-12,48,48)]},
      {structuralWalls:walls.slice(1)},{structuralWalls:walls.slice(0,2)},
      {structuralWalls:[...walls,line(-2,15,32,15)]},{structuralWalls:[...walls,walls[0]]},
      {stairs:[box(-12,39,23,60)]},{rails:[line(1,-6,9,-6)]},{doors:[line(0,15,15,15)]},
      {halls:[line(0,36,22,36)]},{posts:[line(1,1,1,3)]},{sliders:[line(-6,8,-6,32)]},
      {basins:[box(0,20,11,30)]},{decks:[box(-11,-9,41,53)]},
    ])expect(fixtureVoids(sheet,{...level,...patch}).holes.size).toBe(0);
  });

  it('never retries a conservative or watched repair',()=>{
    const {sheet,level}=sample();
    for(const options of [{conservative:true},{watch:['sanitary'] as const},{watch:['wall'] as const},
      {watch:['slab'] as const},{watch:['stairs'] as const},{watch:['door'] as const}]){
      expect(auditVolume(sheet,level,options).level.footprints).toBe(level.footprints);
    }
  });
});
