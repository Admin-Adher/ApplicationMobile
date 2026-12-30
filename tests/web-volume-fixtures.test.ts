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

describe('Paired inset bowls on a hatched worktop',()=>{
  function counter(mode='',turn=false){
    const sheet={width:200,height:200,pixels:new Uint32Array(40000).fill(0xffffffff)};
    const at=(u:number,v:number)=>turn?pt(112.5-v,90.5+u):pt(90.5+u,82.5+v);
    const stroke=(u:number,v:number,x:number,y:number)=>({a:at(u,v),b:at(x,y)});
    const mark=(x:number,y:number)=>{
      const p=at(x,y);
      sheet.pixels[Math.floor(2*p.y)*200+Math.floor(2*p.x)]=0xff090909;
    };
    const pieces={baths:[],toilets:[],basins:[0,23].map(d=>
      [at(-4,d-6),at(-4,d+6),at(4,d+6),at(4,d-6)])};
    for(const d of [0,23]){
      for(let j=-6;j<=6;j++){mark(-4,d+j);mark(4,d+j);}
      for(let k=-4;k<=4;k++){mark(k,d-6);mark(k,d+6);}
      if(d===0||mode!=='drain')mark(0,d);
    }
    for(let k=-2;k<=2;k++){
      mark(k-3,12+k);
      if(mode!=='hatch')mark(k+2,12+k);
    }
    for(let v=-48;v<=82;v++){
      if(mode!=='back')for(let x=-14;x<=-12;x++)mark(x,v);
      mark(5,v);
      if(mode==='extended'||v>=-10&&v<=33){mark(6,v);mark(7,v);}
    }
    if(mode==='joined')for(let i=8;i<17;i++)mark(i,-6);
    if(mode==='far')for(let i=-27;i<-18;i++)mark(i,6);
    const back=stroke(-13,-48,-13,82),face=stroke(5,-10,5,33);
    const walls=[back,face,stroke(-17,-6,5,-6),stroke(5,6,-18,6)];
    if(turn)for(const l of walls)[l.a,l.b]=[l.b,l.a];
    return {sheet,walls,pieces,back,stroke};
  }
  it.each([false,true])('preserves the full divider, rotation %s',turn=>{
    const {sheet,walls,pieces,back}=counter('',turn);
    const active={id:'a',label:'L',width:200,height:200,rooms:[],pins:[],structuralWalls:walls,
      footprints:slab,...pieces};
    expect(fixtureWalls(sheet,walls,pieces,slab)).toEqual([back]);
    const audited=auditVolume(sheet,active);
    expect(audited.level.structuralWalls).toEqual([back]);
    expect(audited.level.basins).toEqual(active.basins);
    expect(audited.report.repaired).toBe(3);
    expect(auditVolume(sheet,audited.level).report.repaired).toBe(0);
    expect(auditVolume(sheet,active,{conservative:true}).level.structuralWalls).toBe(walls);
    expect(auditVolume(sheet,active,{watch:['sanitary']}).level.structuralWalls).toBe(walls);
    expect(auditVolume(sheet,active,{watch:['wall']}).level.structuralWalls).toBe(walls);
  });
  it.each(['drain','hatch','back','extended','joined','far'])('keeps every stroke with contradictory raster evidence (%s)',mode=>{
    const {sheet,walls,pieces}=counter(mode);
    expect(fixtureWalls(sheet,walls,pieces,slab)).toEqual(walls);
  });
  it('refuses incomplete pairs, a crossing partition and a narrow slab opening',()=>{
    const {sheet,walls,pieces,stroke}=counter();
    const joined=[...walls,stroke(5,14,39,14)];
    expect(fixtureWalls(sheet,joined,pieces,slab)).toEqual(joined);
    expect(fixtureWalls(sheet,walls,{...pieces,basins:pieces.basins.slice(0,1)},slab)).toEqual(walls);
    for(const copy of [walls.slice(1),walls.slice(0,3),[walls[0],...walls.slice(2)]])
      expect(fixtureWalls(sheet,copy,pieces,slab)).toEqual(copy);
    expect(fixtureWalls(sheet,walls,pieces,[...slab,box(79,75,80,78)])).toEqual(walls);
  });
});
