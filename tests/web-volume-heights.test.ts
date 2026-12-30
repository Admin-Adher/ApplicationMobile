import {describe,expect,it} from 'vitest';
import {heightChoice,heightUnits,metersAtScale,parseCeilingMeters,parseScale,printedHeights,printedScale}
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

describe('Separate vertical dimensions',()=>{
  it('keeps negative and zero floor datums separate from either distance',()=>{
    for(const text of ['N.P.T. -1,20','FFL −1.20 m','Niveau du sol fini -120 cm','Nivel de piso terminado -1200 mm'])
      expect(printedHeights(sheet([30,34,text]))).toEqual({finishedFloorMeters:-1.2});
    expect(printedHeights(sheet([45,50,'N.P.T. ±0.00']))).toEqual({finishedFloorMeters:0});
    expect(printedHeights(sheet([45,50,'FFL +3.30'],[50,52,'FFL +3.60']))).toEqual({});
    expect(printedHeights(sheet([45,50,'FFL +3.30'],[50,52,'N.P.T. 3,30']))).toEqual({finishedFloorMeters:3.3});
  });
  it('requires an explicit whole-level ceiling note and rejects conflicting or incomplete evidence',()=>{
    for(const label of ['H.S.P. générale 2,85 m','Altura libre general 285cm','Typical ceiling height 2850 mm']){
      const general:Line=[30,34,label];
      expect(printedHeights(sheet(general,[36,22,'HSP 2,85 m']))).toEqual({ceilingMeters:2.85});
      for(const text of ['HSP 2.45','HSP 260','HSP 3.40 ± 0.1','HSP variable'])
        expect(printedHeights(sheet(general,[50,56,text]))).toEqual({});
      expect(printedHeights({...sheet(general),partial:true})).toEqual({});
      expect(printedHeights(sheet(general,[50,101,'x']))).toEqual({});
    }
    for(const text of ['Escala 1:50','HSP 3.2','2.8 m','Porte H 2.05','NPT 300','Typical clear height 42','HSP générale 2.8 salon'])
      expect(printedHeights(sheet([20,20,text],[52,42,text]))).toEqual({});
  });
  it('separates floor spacing from wall height, and vetoes a contradictory pair',()=>{
    const ceiling:Line=[30,40,'Hauteur sous plafond générale 2.80 m'];
    for(const text of ['Hauteur sol à sol type 3.20 m','Typical floor-to-floor height 320 cm','Altura de piso a piso general 3,20'])
      expect(printedHeights(sheet(ceiling,[50,60,text]))).toEqual({ceilingMeters:2.8,floorToFloorMeters:3.2});
    expect(printedHeights(sheet(ceiling,[50,60,'Hauteur sol à sol type 2.6 m']))).toEqual({});
  });
});

describe('Vertical notes from the drawing and explicit edits',()=>{
  it.each(['2m75','2 m 75','2 m 750','2,75 mètres','2,75mètres','275 centímetros','275 centimetres',
    '2 750 MM','2\u202f750 milímetros','2750 millimeters'])('converts %s without guessing bare centimetres',text=>{
    expect(parseCeilingMeters(text)).toBe(2.75);
    expect(printedHeights(sheet([35,40,'Hauteur libre sous plafond générale '+text]))).toEqual({ceilingMeters:2.75});
  });

  it('associates split labels, dimensions and units in any reading order',()=>{
    const source=sheet([12,40,'275'],[13,40,'cm'],[10,40,'H.S.P. générale :'],
      [10,41,'Altura piso a piso tipo 3 200'],[12,41,'mm'],[34,55,'N.P.T.'],[36,55,'−'],[38,55,'1,20m']);
    const expected={ceilingMeters:2.75,floorToFloorMeters:3.2,finishedFloorMeters:-1.2};
    expect(printedHeights(source,true)).toEqual(expected);
    expect(printedHeights({...source,lines:source.lines.slice().reverse()},true)).toEqual(expected);
  });

  it('rejects ties, off-row labels, ranges, tolerances and local notes',()=>{
    const label:Line=[10,20,'Typical ceiling height'];
    for(const lines of [
      [[11,20,'275 cm'],[13,20,'295 cm']],[[11,20.28,'275 cm']],[[23,20,'2.90 m']],
      [[11,20,'2.85'],[12,20,'m'],[13,20,'2.55']],[[11,20,'2.5–3.2 m']],
      [[11,20,'2.8 ± 0.1 m']],[[11,20,'2,75 m²']],[[11,20,'2,75'],[12,20,'m²']],[[11,20,'275']],
    ] as Line[][])expect(printedHeights(sheet(label,...lines))).toEqual({});
    expect(printedHeights(sheet([10,20,'HSP 2.60 m']),true)).toEqual({heightWarnings:{ceiling:'local'}});
    expect(printedHeights(sheet([10,20,'Hauteur de sol fini à sol fini type 3.2 m'],
      [10,22,'HSP type 2.80 m'],[10,24,'Salle d’eau HSP 2.40 m']),true))
      .toEqual({floorToFloorMeters:3.2,heightWarnings:{ceiling:'ambiguous'}});
  });

  it('keeps the datum separate and explains rejections without returning sheet text',()=>{
    const accepted:Line=[13,26,'FFL +4.50 m'];
    const h:Line=[12,10,'Typical clear ceiling height 2m80'];
    expect(printedHeights(sheet(h,accepted,[11,12,'HSP 265 cm']),true))
      .toEqual({finishedFloorMeters:4.5,heightWarnings:{ceiling:'conflict'}});
    expect(printedHeights(sheet(h,[11,12,'Floor to floor height 2600mm']))).toEqual({});
    expect(printedHeights(sheet([11,12,'HSP 3.25'],[11,14,'Typical floor-to-floor height 3,10']))).toEqual({});
    expect(printedHeights(sheet([11,12,'HSP générale 2.80 m'],[13,12,'± 0.1 m']))).toEqual({});
    expect(printedHeights(sheet(h,accepted,[11,12,'General floor to floor height 2700mm']),true))
      .toEqual({finishedFloorMeters:4.5,heightWarnings:{pitch:'incompatible'}});
    expect(printedHeights(sheet(h,accepted,[20,24,'NPT +6.20 m']),true))
      .toEqual({ceilingMeters:2.8,heightWarnings:{datum:'conflict'}});
    expect(printedHeights(sheet(h,[11,12,'Nivel piso terminado ±2.80 m']),true))
      .toEqual({ceilingMeters:2.8,heightWarnings:{datum:'ambiguous'}});
    expect(printedHeights({...sheet(accepted,h),partial:true},true)).toEqual({heightWarnings:{ceiling:'partial'}});
  });

  it('does not replace a low floor spacing by a default clearance',()=>{
    expect(printedHeights(sheet([10,20,'Hauteur de sol à sol type 2,55 m']),true))
      .toEqual({floorToFloorMeters:2.55});
    expect(heightChoice({},'','2.55','100')).toBe('order');
    expect(heightChoice({},'2.30','2.55','100')).toMatchObject({ceilingMeters:2.3,floorToFloorMeters:2.55});
  });

  it('validates edits atomically and round-trips measured precision',()=>{
    const plan={metersPerWidth:18,ceilingMeters:2.8,finishedFloorMeters:7.6};
    expect(heightChoice(plan,'2,80','325cm','')).toEqual({floorToFloorMeters:3.25});
    expect(heightChoice(plan,'','2.75','')).toBe('order');
    expect(heightChoice(plan,'NPT +7.60','3,25','')).toBe('ceiling');
    expect(heightChoice(plan,'2.1','+710 cm','')).toBe('pitch');
    expect(heightChoice({},'2.6','3.2','')).toBe('scale');
    expect(heightChoice({metersPerWidth:NaN},'2.6','3.2','')).toBe('scale');
    expect(heightChoice({},'2700.5 mm','3205 mm','1:25')).toEqual({scale:25,ceilingMeters:2.7005,floorToFloorMeters:3.205});
    expect(parseCeilingMeters('2,7005')).toEqual(2.7005);
    expect(plan).toEqual({metersPerWidth:18,ceilingMeters:2.8,finishedFloorMeters:7.6});
  });
});
