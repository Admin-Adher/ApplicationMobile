import {describe,expect,it} from 'vitest';
import {wetJunctions} from '../vercel-app/app/web/plan-reserve-workspace/volume-wet-junctions';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const box=(x:number,y:number,u:number,v:number)=>[{x,y},{x:u,y},{x:u,y:v},{x,y:v}];
const seg=(x:number,y:number,u:number,v:number)=>({a:{x,y},b:{x:u,y:v}});
const wall=seg(46,27,46,60);
const sheet=(c=0xffffffff)=>({width:1000,height:1000,pixels:new Uint32Array(1000000).fill(c)});
const floor:VolumeLevel={id:'f',label:'L',width:1000,height:1000,pins:[],footprints:[box(4,4,94,94)],
  rooms:[{kind:'room',label:'Bathroom',polygon:box(31,35,45,43),id:'r',x:38,y:39}],
  structuralWalls:[wall,seg(30,40,46.6,40)],
  fittings:[{kind:'vanitySingle',ring:box(41,36,44,38),room:'Bathroom'}]};
describe('Wet-room junctions',()=>{
  it('trims an overrun at the wall and keeps the original plan intact',()=>{
    const result=wetJunctions(sheet(),floor);
    expect(result.structuralWalls).toEqual([wall,seg(30,40,46,40)]);
    expect(wetJunctions(sheet(),result)).toBe(result);
    expect(floor.structuralWalls![1].b.x).toBe(46.6);
    expect(result.fittings).toBe(floor.fittings);
    expect(result.footprints).toBe(floor.footprints);
  });
  it('preserves actual continuous ink, long returns, obliques, measured walls and openings',()=>{
    expect(wetJunctions(sheet(0xff000000),floor)).toBe(floor);
    for(const l of [seg(30,40,49,40),seg(30,40,46.4,40.5),{...seg(30,40,46.4,40),widthPct:.2}]){
      const f={...floor,structuralWalls:[wall,l]};
      expect(wetJunctions(sheet(),f)).toBe(f);
    }
    for(const patch of [{fittings:[]},{doors:[seg(46.6,40,51,40)]},{passages:[seg(46,40,50,40)]},
      {slidingAccess:[seg(46,40,46,50)]},{structuralWalls:[wall,...floor.structuralWalls!]}]){
      const f={...floor,...patch};
      expect(wetJunctions(sheet(),f)).toBe(f);
    }
  });
  it('requires a backed intersection and clear slab before joining a short gap',()=>{
    const f={...floor,structuralWalls:[wall,seg(30,40,45.3,40)]},ink=sheet(0xff000000);
    expect(wetJunctions(sheet(),f)).toBe(f);
    expect(wetJunctions(ink,f).structuralWalls).toEqual([wall,seg(30,40,46,40)]);
    for(const patch of [{footprints:[...floor.footprints!,box(45.5,36,45.7,44)]},
      {passages:[seg(45.5,38,45.5,42)]},{basins:[box(45.5,39,45.7,42)]},
      {structuralWalls:[wall,seg(30,40,44,40)]}]){
      const level={...f,...patch};
      expect(wetJunctions(ink,level)).toBe(level);
    }
  });
  it('distinguishes a dimension arrow beyond an elbow from a real wall',()=>{
    const f={...floor,structuralWalls:[seg(46,40,46,60),seg(30,40,48,40)]};
    const raster=sheet();
    for(let i=476;i<=480;i++)for(let y=397;y<=403;y++)raster.pixels[y*1000+i]=0;
    expect(wetJunctions(raster,f).structuralWalls![1].b.x).toBe(46);
    expect(wetJunctions(sheet(0xff000000),f)).toBe(f);
    expect(wetJunctions(sheet(),f)).toBe(f);
  });
});
