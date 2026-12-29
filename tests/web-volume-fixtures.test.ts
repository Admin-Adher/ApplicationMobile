import {describe,expect,it} from 'vitest';
import {fixtureWalls} from '../vercel-app/app/web/plan-reserve-workspace/volume-fixtures';
const pt=(x:number,y:number)=>({x:x/2,y:y/2});
const line=(x:number,y:number,u:number,v:number)=>({a:pt(x,y),b:pt(u,v)});
const box=(x:number,y:number,u:number,v:number)=>[pt(x,y),pt(x,v),pt(u,v),pt(u,y)];
const slab=[box(10,10,190,190)];
const fixtures={baths:[box(60,40,92,54)],basins:[box(77,83,69,95),box(98,83,106,95)],toilets:[]};
function drawing(){
  const pixels=new Uint32Array(40000).fill(0xffffffff);
  pixels.fill(0xff000000,89*200+69,89*200+107);
  for(const y of [41,53])pixels.fill(0xff000000,200*y+64,200*y+89);
  for(const [x,y] of [[76,47],[73,89],[102,89]])pixels[200*y+x]=0xff000000;
  return {pixels,width:200,height:200};
}
describe('Distinguish sanitary outlines from partitions',()=>{
  const lip=line(64,53,88,53),divider=line(87,25,87,154),vanity=line(69,89,106,89);
  it('removes only short rim and cross-counter duplicates, preserving the continuous divider',()=>{
    const walls=[lip,divider,vanity];
    expect(fixtureWalls(drawing(),walls,fixtures,slab)).toEqual([divider]);
    expect(walls).toHaveLength(3);
  });
  it('keeps long, joined, continuing and perimeter strokes',()=>{
    const long=line(30,53,142,53),joint=line(88,53,115,53);
    const walls=[long,lip,joint];
    expect(fixtureWalls(drawing(),walls,fixtures,slab)).toEqual(walls);
    const sheet=drawing();
    sheet.pixels.fill(0xff000000,53*200+89,53*200+105);
    expect(fixtureWalls(sheet,[lip],fixtures,slab)).toEqual([lip]);
    expect(fixtureWalls(drawing(),[lip],fixtures,[box(10,10,190,54)])).toEqual([lip]);
  });
  it('retains an unsupported candidate, isolated sink and incomplete inputs',()=>{
    const sheet=drawing();
    sheet.pixels[47*200+76]=0xffffffff;
    expect(fixtureWalls(sheet,[lip,vanity],fixtures,slab)).toEqual([lip,vanity]);
    const walls=[divider,vanity];
    expect(fixtureWalls(sheet,walls,{...fixtures,basins:fixtures.basins.slice(1)},slab)).toEqual(walls);
    expect(fixtureWalls({...sheet,width:40},walls,fixtures,slab)).toEqual(walls);
    expect(fixtureWalls(sheet,walls,fixtures,[])).toEqual(walls);
  });
  it('requires a printed counter and two basins facing away from their shared wall',()=>{
    const walls=[divider,vanity],sheet=drawing();
    const inward=fixtures.basins.map(q=>q.slice().reverse());
    expect(fixtureWalls(sheet,walls,{...fixtures,basins:inward},slab)).toEqual(walls);
    sheet.pixels.fill(0xffffffff,89*200+75,89*200+101);
    expect(fixtureWalls(sheet,walls,fixtures,slab)).toEqual(walls);
  });
});
