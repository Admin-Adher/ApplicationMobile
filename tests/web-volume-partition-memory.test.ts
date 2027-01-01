import {describe,it,expect} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {partitionMemory} from '../vercel-app/app/web/plan-reserve-workspace/volume-partition-memory';

function scene(angle=0,withCore=true){
  const n=220,pixels=new Uint32Array(n*n).fill(0xffffffff),c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:50+100*((x-110)*c-(y-110)*s)/n,y:50+100*((x-110)*s+(y-110)*c)/n});
  const rect=(x:number,y:number,a:number,b:number)=>[point(x,y),point(a,y),point(a,b),point(x,b)];
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    const x=Math.floor(110+(i+.5-110)*c+(j+.5-110)*s),y=Math.floor(110-(i+.5-110)*s+(j+.5-110)*c);
    const at=(l:number,t:number,r:number,b:number)=>x>=l&&x<r&&y>=t&&y<b;
    if(at(55,60,74,100)&&!at(59,62,72,79)&&!at(59,81,72,98))pixels[j*n+i]=0xff000000;
    if(at(92,60,103,81)&&!at(94,62,101,79))pixels[j*n+i]=0xff000000;
    if(withCore&&at(92,81,103,91))pixels[j*n+i]=0xff808080;
  }
  const level={beds:[rect(72,113,102,157)],structuralWalls:[{a:point(57,60),b:point(57,100)}],
    footprints:[rect(40,40,170,170),rect(61,63,70,78),rect(121,85,128,100)]} as VolumeLevel;
  return {sheet:{width:n,height:n,pixels},level,point,rect};
}

describe('closed millwork and short partitions',()=>{
  it('connects a recess to an inked pier and preserves a clear gap',()=>{
    for(const filled of [true,false]){
      const {sheet,level,point}=scene();
      level.structuralWalls!.push({a:point(107,35),b:point(107,105)});
      if(filled)for(let y=60;y<81;y++)sheet.pixels.fill(0xff777777,220*y+103,220*y+107);
      const out=partitionMemory(sheet,level);
      expect(out.serviceVoids).toHaveLength(1);
      expect(out.structuralWalls!.some(w=>(w.widthPct??0)*sheet.width/100>4)).toBe(filled);
      expect(partitionMemory(sheet,out)).toBe(out);
    }
  });
  it.each([0,.27,-.19])('uses local axes and preserves unrelated holes at %s radians',angle=>{
    const {sheet,level}=scene(angle);
    const out=partitionMemory(sheet,level);
    expect(out.wardrobes).toHaveLength(2);
    expect(out.footprints).toEqual([level.footprints![0],level.footprints![2]]);
    expect(out.serviceVoids).toHaveLength(1);
    expect(partitionMemory(sheet,out)).toBe(out);
    expect(level.footprints).toHaveLength(3);
  });
  it('keeps door spans, isolated pale slots and an unverified hole',()=>{
    const {sheet,level,point}=scene(0,false);
    level.doors=[{a:point(54,73),b:point(78,73)}];
    expect(partitionMemory(sheet,level)).toBe(level);
  });
  it('preserves a reviewed bank, an existing shaft and a crossing flight',()=>{
    const {sheet,level,rect}=scene();
    level.serviceVoids=[rect(94,62,101,79)];
    level.wardrobes=[rect(55,60,74,100)];
    expect(partitionMemory(sheet,level)).toBe(level);
    level.wardrobes=[];level.stairs=[rect(55,63,78,95)];
    expect(partitionMemory(sheet,level)).toBe(level);
  });
  it('rejects a broken row or a partial raster',()=>{
    const {sheet,level}=scene(0,false);
    sheet.pixels.fill(0xffffffff,69*220+70,69*220+76);
    expect(partitionMemory(sheet,level)).toBe(level);
    expect(partitionMemory({...sheet,width:420},level)).toBe(level);
  });
  it('trims only the cabinet span of an overlong false front',()=>{
    const {sheet,level,point}=scene();
    level.structuralWalls!.push({a:point(73,45),b:point(73,122)});
    const out=partitionMemory(sheet,level);
    const ends=out.structuralWalls!.filter(t=>Math.abs(t.a.x-point(73,0).x)<.01);
    expect(ends).toHaveLength(2);
    expect(ends[0].a.y).toBeCloseTo(point(73,45).y);
    expect(ends[1].b.y).toBeCloseTo(point(73,122).y);
  });
});
