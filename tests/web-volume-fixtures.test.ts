import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import {describe,expect,it} from 'vitest';
import {bathroomReturns,fixtureWalls} from '../vercel-app/app/web/plan-reserve-workspace/volume-fixtures';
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

describe('Short bathroom dividers',()=>{
  const back=line(25,35,170,35);
  const mark=(x:number,width:number,length:number)=>[
    pt(x+width/2,46-length/2),pt(x-width/2,46-length/2),
    pt(x-width/2,46+length/2),pt(x+width/2,46+length/2),
  ];
  const pieces={toilets:[mark(50,8,12)],basins:[mark(98,12,8),mark(120,12,8)],baths:[]};
  function symbol(mode='normal'){
    const pixels=new Uint32Array(40000).fill(0xffffffff);
    pixels.fill(0xff000000,35*200+25,35*200+171);
    for(let y=36;y<=62;y++){
      pixels[y*200+72]=0xff000000;
      if(mode!=='single')pixels[y*200+76]=0xff000000;
      if(mode==='filled'||(mode!=='uncapped'&&y===62))pixels.fill(0xff000000,y*200+72,y*200+77);
    }
    for(let y=63;y<85;y++){
      pixels[y*200+73]=0xff000000;
      if(mode==='continuing')pixels[y*200+76]=0xff000000;
    }
    return {pixels,width:200,height:200};
  }
  it('ends the divider at the cap and leaves the door leaf free in both directions',()=>{
    for(const wall of [back,{a:back.b,b:back.a}]){
      const walls=[wall],sheet=symbol();
      const out=bathroomReturns(sheet,walls,pieces,slab);
      expect(out).toEqual([wall,line(74,35,74,61)]);
      expect(walls).toEqual([wall]);
      expect(bathroomReturns(sheet,out,pieces,slab)).toEqual(out);
    }
  });
  it('audits a divider anchored on the perimeter without crossing fixtures or an opening',()=>{
    const sheet=symbol();
    const level={id:'a',label:'L',width:200,height:200,rooms:[],pins:[],structuralWalls:[back],
      footprints:[box(10,35,185,175)],...pieces};
    const verified=auditVolume(sheet,level);
    expect(verified.level.structuralWalls).toEqual([back,line(74,35,74,61)]);
    expect(verified.report.repaired).toBe(1);
    expect(auditVolume(sheet,verified.level).report.repaired).toBe(0);
    expect(auditVolume(sheet,level,{watch:['wall']}).report.remaining).toBeGreaterThan(0);
    expect(auditVolume(sheet,level,{conservative:true}).level.structuralWalls).toEqual([back]);
    expect(auditVolume(sheet,{...level,bidets:[mark(74,7,10)]}).level.structuralWalls).toEqual([back]);
    expect(auditVolume(sheet,{...level,doors:[line(62,55,80,55)]}).level.structuralWalls).toEqual([back]);
  });
  it.each(['single','filled','uncapped','continuing'])('does not turn a %s stroke into a partition',mode=>{
    expect(bathroomReturns(symbol(mode),[back],pieces,slab)).toEqual([back]);
  });
  it('requires the shared wall, toilet, aligned pair of basins and supported passage',()=>{
    const sheet=symbol();
    expect(bathroomReturns(sheet,[],pieces,slab)).toEqual([]);
    expect(bathroomReturns(sheet,[back],{...pieces,toilets:[]},slab)).toEqual([back]);
    expect(bathroomReturns(sheet,[back],{...pieces,basins:pieces.basins.slice(1)},slab)).toEqual([back]);
    expect(bathroomReturns(sheet,[back],{...pieces,basins:pieces.basins.map(q=>q.slice().reverse())},slab)).toEqual([back]);
    expect(bathroomReturns(sheet,[back],pieces,[...slab,box(69,60,78,79)])).toEqual([back]);
    expect(bathroomReturns(sheet,[back],pieces,[...slab,box(70,43,78,46)])).toEqual([back]);
    const walls=[back,line(50,56,113,56)];
    expect(bathroomReturns(sheet,walls,pieces,slab)).toEqual(walls);
  });
});
