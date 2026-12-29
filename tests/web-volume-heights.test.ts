import {describe,expect,it} from 'vitest';
import {heightUnits,metersAtScale,parseCeilingMeters,parseScale,printedScale}
  from '../vercel-app/app/web/plan-reserve-workspace/volume-heights';

type Line=[number,number,string];
const sheet=(...lines:Line[])=>({width:1440,height:960,lines});
const caption:Line=[31,67,'Floor plan'];
const legend:Line=[23,68.5,'Scale 1:50'];

describe('Scale on a vector plan',()=>{
  it('associates split labels geometrically, independently of reading order',()=>{
    for(const [name,title] of [['Échelle','Plan du rez-de-chaussée'],['ESCALA:','Planta baja'],['Scale','Ground floor plan']]){
      const source=sheet([87,94,'1:50'],[84,94,name],[25,68.55,'1 : 50'],[31,67,title],
        [23,68.5,name],[18,30,'01/01/2025 1:10:30 PM']);
      expect(printedScale(source)).toBe(50);
    }
    expect(printedScale(sheet(caption,legend))).toBe(50);
  });
  it('does not trust an isolated cartouche, unrelated numbers, missing labels or competing scales',()=>{
    for(const page of [
      sheet([90,92,'Plan général'],[90,93,'Échelle 1:50']),
      sheet(caption,[25,68.5,'1:50']),
      sheet(caption,[25,68.5,'SCALE'],[27,70,'1:50']),
      sheet(caption,[25,68.5,'SCALE'],[23,68.5,'1:50']),
      sheet(caption,[25,68.5,'Scale 50']),
      sheet(caption,legend,[91,95,'Escala 1 : 25']),
      sheet(caption,legend,[40,35,'1:20']),
      sheet(caption,legend,[40,35,'Detail A 1:20']),
      sheet(caption,legend,[40,35,'NOT TO SCALE']),
      sheet(caption,legend,[86,91,'Scale: as indicated']),
      sheet(caption,legend,[40,20,'SCALE']),
      sheet([30,50,'SECTION'],[30,51,'Scale 1:50']),
      sheet([30,50,'Level 2'],[31,51,'+3.50'],[22,51,'Scale 1:50']),
    ])expect(printedScale(page)).toBeUndefined();
  });
  it('fails closed on incomplete or invalid evidence',()=>{
    const page=sheet(caption,legend);
    expect(printedScale(undefined)).toBeUndefined();
    expect(printedScale({...page,partial:true})).toBeUndefined();
    expect(printedScale({...page,width:0})).toBeUndefined();
    expect(printedScale(sheet(caption,legend,[NaN,5,'1:50']))).toBeUndefined();
    expect(printedScale(sheet(caption,legend,...Array(3500).fill(caption)))).toBeUndefined();
  });
});

describe('Manual calibration and projection',()=>{
  it('converts displayed PDF points, using the whole page width and a reduction denominator',()=>{
    expect(metersAtScale(1440,'1 : 50')).toBeCloseTo(25.4);
    expect(metersAtScale(720,'1/25')).toBeCloseTo(6.35);
    expect(metersAtScale(72,1)).toBeCloseTo(.0254);
    expect(parseScale('1:12,5')).toBe(12.5);
    expect(parseScale(' 25 ')).toBe(25);
    for(const invalid of [0,-5,Infinity,NaN])expect(metersAtScale(invalid,50)).toBeUndefined();
    for(const invalid of [undefined,0,.1,'0','2:25','1:0','2 cm','1:10:45','NTS',Infinity,'25e1',1e7])
      expect(metersAtScale(1440,invalid)).toBeUndefined();
  });
  it('parses ceiling measurements explicitly without confusing cm, mm and metres',()=>{
    for(const h of [2.85,'2,85',' 2.85 m ','285cm','2850 MM'])expect(parseCeilingMeters(h)).toBe(2.85);
    for(const invalid of [undefined,null,true,'','2.8m above floor','Level 2','+2,85','2e1',-1,0,285,Infinity,NaN])
      expect(parseCeilingMeters(invalid)).toBeUndefined();
  });
  it('requires both measurements, including for mixed calibrated and uncalibrated scenes',()=>{
    const meters=metersAtScale(1440,50);
    expect(heightUnits(2.54,meters,true)).toBe(2.54);
    expect(heightUnits(2.54,meters,false)).toBeCloseTo(10);
    for(const calibrated of [true,false]){
      expect(heightUnits(undefined,meters,calibrated)).toBeUndefined();
      expect(heightUnits(2.54,undefined,calibrated)).toBeUndefined();
      expect(heightUnits(2.54,0,calibrated)).toBeUndefined();
      expect(heightUnits(2.54,NaN,calibrated)).toBeUndefined();
    }
  });
});
