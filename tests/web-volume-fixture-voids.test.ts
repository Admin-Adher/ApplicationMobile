import {describe,it,expect} from 'vitest';
import {fixtureVoids} from '../vercel-app/app/web/plan-reserve-workspace/volume-fixture-voids';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(mode='',rotate=false,flip=false){
  const width=2000,height=480,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const local=(u:number,v:number)=>({x:280+(rotate?-v:u)*(flip?-1:1),y:200+(rotate?u:v)});
  function at(u:number,v:number){
    const p=local(u,v);
    return {x:p.x*100/width,y:p.y*100/height};
  }
  const line=(u:number,v:number,x:number,y:number)=>({a:at(u,v),b:at(x,y)});
  const box=(u:number,v:number,x:number,y:number)=>[at(u,v),at(x,v),at(x,y),at(u,y)];
  const slab=box(-100,-94,116,100);
  const hole=[at(0,0),at(0,36),at(31,36),at(31,29),at(37,29),at(37,0)];
  if(flip){slab.reverse();hole.reverse();}
  const wall=line(-24,-4,52,-4);
  const level:VolumeLevel={id:'a',label:'L',width,height,pins:[],rooms:[],structuralWalls:[wall],
    footprints:[slab,hole],baths:[box(-20,1,-4,37)],basins:[box(20,-26,28,-14),box(20,-46,28,-34)]};
  for(let u=-8;u<45;u++)for(let v=-12;v<40;v++){
    const rim=mode!=='rim'&&u===-1&&v>=0;
    const solid=v>=-8&&v<0&&(u<0||u>=19&&mode!=='jamb'||mode==='wall');
    const pencil=mode!=='track'&&(v===-4||v===-2);
    const arrow=mode!=='mark'&&v===-7&&u>6&&u<12;
    const cross=mode==='diagonal'&&v>=0&&Math.abs(u-v)<2||
      mode==='partial'&&v>9&&v<14&&u+v===20||
      mode==='corner'&&v>22&&v<27&&u===v+6;
    const p=local(u+.5,v+.5);
    if(rim||solid||pencil||arrow||cross)pixels[Math.floor(p.y)*width+Math.floor(p.x)]=0xff090909;
  }
  return {sheet:{width,height,pixels},level,wall,hole,slab,at,box,line};
}

describe('Fixture transfer space traced as a negative floor ring',()=>{
  it.each([[false,false],[true,false],[false,true],[true,true]])('retains the outer slab and projects the jambs (rotation %s, mirrored %s)',(rotation,flip)=>{
    const {sheet,level,hole,slab,wall,at}=sample('',rotation,flip);
    const result=fixtureVoids(sheet,level);
    expect([...result.holes]).toEqual([hole]);
    expect(result.holes.has(hole)).toBe(true);
    expect(result.holes.has(slab)).toBe(false);
    expect(result.sliding).toHaveLength(1);
    expect(result.sliding[0].a.x).toBeCloseTo(at(0,-4).x,5);
    expect(result.sliding[0].a.y).toBeCloseTo(at(0,-4).y,5);
    expect(result.sliding[0].b.x).toBeCloseTo(at(19,-4).x,5);
    expect(result.sliding[0].b.y).toBeCloseTo(at(19,-4).y,5);
    expect(level.structuralWalls).toEqual([wall]);
    expect(level.footprints).toEqual([slab,hole]);
    expect(fixtureVoids(sheet,{...level,footprints:[slab]}).holes.size).toBe(0);
  });
  it('audits a single sliding threshold, keeps both returns and respects a conservative review',()=>{
    const {sheet,level,slab,wall}=sample();
    const result=auditVolume(sheet,level);
    expect(result.level.footprints).toEqual([slab]);
    expect(result.level.slidingAccess).toHaveLength(1);
    const {a,b}=result.level.slidingAccess![0];
    expect(result.level.structuralWalls).toEqual([{a:wall.a,b:a},{a:b,b:wall.b}]);
    expect(result.level.doors?.length??0).toBe(0);
    expect(result.level.passages?.length??0).toBe(0);
    expect(result.report.issues).toContainEqual({kind:'slab',status:'corrected',count:1});
    expect(auditVolume(sheet,result.level).level.slidingAccess).toHaveLength(1);
    for(const options of [{conservative:true},{watch:['sanitary'] as const},{watch:['wall'] as const}]){
      const {level:out}=auditVolume(sheet,level,options);
      expect(out.footprints).toBe(level.footprints);
      expect(out.structuralWalls).toBe(level.structuralWalls);
      expect(out.slidingAccess).toBeUndefined();
    }
  });
  it('does not sample the bottom wall when normalized coordinates round just above an integer',()=>{
    const {sheet,level,hole}=sample();
    for(const p of hole.slice(1,3))p.y+=1e-12;
    sheet.pixels.fill(0xff000000,235*sheet.width+280,235*sheet.width+317);
    expect(fixtureVoids(sheet,level).sliding).toHaveLength(1);
    sheet.pixels.fill(0xff000000,234*sheet.width+280,234*sheet.width+317);
    expect(fixtureVoids(sheet,level).holes.size).toBe(0);
  });
  it.each(['rim','mark','track','wall','jamb','diagonal','partial','corner'])('rejects missing or contradictory raster evidence (%s)',mode=>{
    const {sheet,level}=sample(mode);
    expect(fixtureVoids(sheet,level)).toEqual({holes:new Set(),sliding:[]});
  });
  it('protects rectangular shafts, nested islands, obstructions and gaps lacking context',()=>{
    const {sheet,level,hole,slab,wall,box,line}=sample();
    for(const patch of [
      {footprints:[slab,box(0,0,37,36).reverse()]},{footprints:[slab,hole,box(6,7,9,10)]},
      {footprints:[slab,hole.slice().reverse()]},{footprints:[hole]},
      {basins:level.basins!.slice(0,1)},{baths:[]},{baths:[box(-42,2,-25,38)]},
      {structuralWalls:[]},{structuralWalls:[wall,line(-2,16,42,16)]},
      {structuralWalls:[wall,line(-12,-3,31,-3)]},{stairs:[box(5,-9,20,45)]},
      {rails:[line(6,0,6,36)]},{posts:[line(29,12,30,12)]},{decks:[box(2,0,13,31)]},
    ])expect(fixtureVoids(sheet,{...level,...patch})).toEqual({holes:new Set(),sliding:[]});
  });
});
