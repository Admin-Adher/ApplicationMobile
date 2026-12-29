import {describe,expect,it} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(){
  const width=400,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const mark=(x:number,y:number,n:number,m:number)=>{
    for(let i=y;i<y+m;i++)pixels.fill(0xff000000,i*width+x,i*width+x+n);
  };
  const p=(x:number,y:number)=>({x:x/4,y:y/3});
  const rect=(a:number,b:number,c:number,d:number)=>[p(a,b),p(c,b),p(c,d),p(a,d)];
  const line=(a:number,b:number,y=150.5)=>({a:p(a,y),b:p(b,y)});
  const sheet={width,height,pixels};
  const level:VolumeLevel={id:'a',label:'L',width,height,rooms:[],pins:[],structuralWalls:[],
    footprints:[rect(30,40,360,260)]};
  const rails=()=>{
    mark(120,147,120,2);
    mark(120,152,120,2);
    mark(165,149,75,1);
    mark(200,150,40,1);
  };
  return {sheet,mark,p,rect,line,level,rails};
}

describe('Measured local volume repairs',()=>{
  it('cuts a verified double wall only at the two glazing jambs and is idempotent',()=>{
    const {sheet,level,line,rails,p}=drawing();
    rails();
    const normal={a:p(150,90),b:p(150,220)};
    level.sliders=[{...line(120,240),panels:3}];
    level.structuralWalls=[line(80,290),line(290,80),normal,line(120,240,165)];
    const original=JSON.stringify(level);
    const out=auditVolume(sheet,level);
    expect(out.report.repaired).toBe(2);
    expect(out.report.remaining).toBe(0);
    expect(out.level.structuralWalls).toEqual([line(80,120),line(240,290),normal,line(120,240,165)]);
    expect(out.level.pins).toBe(level.pins);
    expect(out.level.rooms).toBe(level.rooms);
    expect(out.level.footprints).toBe(level.footprints);
    expect(JSON.stringify(level)).toBe(original);
    const again=auditVolume(sheet,out.level);
    expect(again.level).toBe(out.level);
    expect(again.report.repaired).toBe(0);
  });
  it.each(['blank','solid','two lines','missing panels'])('does not open a wall based on %s',missing=>{
    const {sheet,level,line,mark,rails}=drawing();
    level.structuralWalls=[line(120,240)];
    level.sliders=[missing==='missing panels'?line(120,240):{...line(120,240),panels:3}];
    if(missing==='solid')mark(110,145,140,12);
    if(missing==='two lines'){mark(120,147,120,1);mark(120,152,120,1);}
    if(missing==='missing panels')rails();
    const out=auditVolume(sheet,level);
    expect(out.level).toBe(level);
    expect(out.report.issues).toContainEqual({kind:'glazing',status:'review',count:1});
  });
  it('allows a close skew only in the default mode and with printed support',()=>{
    const {sheet,level,line,rails}=drawing();
    rails();
    level.sliders=[{...line(120,240),panels:3}];
    level.structuralWalls=[line(120,240,151.5)];
    expect(auditVolume(sheet,level,{conservative:true}).level).toBe(level);
    expect(auditVolume(sheet,level).level.structuralWalls).toEqual([]);
  });
  it('keeps partially supported objects, islands, decks and stairs aligned with their metadata',()=>{
    const {sheet,level,rect}=drawing();
    const hole=rect(100,80,200,170),island=rect(125,110,135,120);
    level.footprints!.push(hole,island);
    const spanning=rect(110,90,145,130),partial=rect(80,105,145,135),outside=rect(155,100,170,130);
    level.beds=[spanning,partial,outside];
    level.decks=[rect(365,120,395,195)];
    level.chairs=[rect(370,130,380,150)];
    level.stairs=[outside];
    level.stairRuns=[{steps:12}];
    const out=auditVolume(sheet,level);
    expect(out.level.beds).toEqual([spanning,partial]);
    expect(out.level.chairs).toEqual(level.chairs);
    expect(out.level.stairs).toBe(level.stairs);
    expect(out.level.stairRuns).toBe(level.stairRuns);
    expect(out.report.issues).toContainEqual({kind:'stairs',status:'review',count:1});
    expect(auditVolume(sheet,level,{conservative:true}).level).toBe(level);
  });
  it('flags a possible missing perimeter stroke without erecting a new wall across it',()=>{
    const {sheet,level,mark}=drawing();
    mark(30,39,330,3);
    const out=auditVolume(sheet,level);
    expect(out.level).toBe(level);
    expect(out.report.issues).toContainEqual({kind:'wall',status:'review',count:1});
  });
  it('rolls the whole batch back if a cut would create a duplicate jamb',()=>{
    const {sheet,level,line,rails,rect}=drawing();
    rails();
    level.structuralWalls=[line(80,290),line(80,120)];
    level.sliders=[{...line(120,240),panels:3}];
    level.beds=[rect(362,80,378,95)];
    const out=auditVolume(sheet,level);
    expect(out.level).toBe(level);
    expect(out.report.repaired).toBe(0);
    expect(out.report.remaining).toBe(2);
  });
  it('fails closed on invalid geometry, mismatched images and excessive scene size',()=>{
    const {sheet,level,line,p}=drawing();
    expect(auditVolume({...sheet,height:299},level).report.issues[0].kind).toBe('evidence');
    expect(auditVolume(sheet,{...level,footprints:[]}).report.issues[0].kind).toBe('slab');
    expect(auditVolume(sheet,{...level,footprints:[[p(50,50),p(80,100),p(50,90),p(90,60)]]}).report.issues[0].kind).toBe('slab');
    expect(auditVolume(sheet,{...level,structuralWalls:Array(513).fill(line(10,20))}).report.issues[0].kind).toBe('evidence');
  });
});

describe('Category-specific review',()=>{
  it.each(['glazing','furniture'] as const)('freezes only the %s adjustment and still removes duplicates',kind=>{
    const {sheet,level,line,rails,rect}=drawing();
    rails();
    level.structuralWalls=[line(120,240),line(240,120)];
    level.sliders=[{...line(120,240),panels:3}];
    level.beds=[rect(368,120,389,162)];
    const {level:out,report}=auditVolume(sheet,level,{watch:[kind]});
    expect(out.beds).toHaveLength(kind==='furniture'?1:0);
    expect(out.structuralWalls).toHaveLength(kind==='glazing'?1:0);
    expect(report.repaired).toBe(2);
    expect(report.remaining).toBe(1);
    expect(report.issues).toContainEqual({kind,status:'review',count:1});
  });
  it('audits missing perimeter support and room edges without moving or closing them',()=>{
    const {sheet,level,p,rect}=drawing();
    level.rooms=[{id:'room',kind:'room',label:'',...p(150,90),polygon:rect(80,10,220,170)}];
    const out=auditVolume(sheet,level,{watch:['outline','slab']});
    expect(out.level).toBe(level);
    expect(out.report.checked).toBeGreaterThan(auditVolume(sheet,level).report.checked);
    expect(out.report.issues.map(i=>i.kind).sort()).toEqual(['outline','slab']);
  });
  it('distinguishes drawn steps from solid fill and flags near walls without deleting them',()=>{
    const {sheet,level,line,rect,mark}=drawing();
    level.structuralWalls=[line(80,290),line(290,80,151.2)];
    level.stairs=[rect(70,80,100,200),rect(185,80,215,200)];
    level.stairRuns=[{steps:10},{steps:10}];
    mark(70,80,30,120);
    for(let i=0;i<10;i++)mark(185,84+i*12,30,2);
    const out=auditVolume(sheet,level,{watch:['wall','stairs']});
    expect(out.level).toBe(level);
    expect(out.report.issues).toContainEqual({kind:'wall',status:'review',count:1});
    expect(out.report.issues).toContainEqual({kind:'stairs',status:'review',count:1});
  });
  it('still removes strict duplicates if a separate adjustment fails its second check',()=>{
    const {sheet,level,line,rails}=drawing();
    rails();
    level.structuralWalls=[line(80,290),line(80,120),line(70,250,185),line(250,70,185)];
    level.sliders=[{...line(120,240),panels:3}];
    const out=auditVolume(sheet,level);
    expect(out.level.structuralWalls).toEqual(level.structuralWalls.slice(0,3));
    expect(out.report.repaired).toBe(1);
    expect(out.report.remaining).toBe(1);
  });
});

describe('Review sites in original drawing coordinates',()=>{
  it('returns unresolved anchors first, independent of world offsets and physical scale',()=>{
    const {sheet,level,line,rails,rect}=drawing();
    rails();
    level.offset={x:40,y:20};
    level.metersPerWidth=350;
    level.beds=[rect(368,120,392,150)];
    level.structuralWalls=[line(80,305)];
    level.sliders=[{...line(120,240),panels:3}];
    const {report}=auditVolume(sheet,level,{watch:['glazing']});
    expect(report.sites).toHaveLength(2);
    expect(report.sites![0]).toMatchObject({kind:'glazing',status:'review'});
    expect(report.sites![0].x).toBeCloseTo(45);
    expect(report.sites![0].y).toBeCloseTo(150.5/3);
    expect(report.sites![1]).toEqual({kind:'furniture',status:'corrected',x:95,y:45});
  });
  it('caps the number of anchors and never includes arbitrary room fields',()=>{
    const {sheet,level,p}=drawing();
    level.rooms=Array.from({length:45},(_,i)=>({id:String(i),label:'private',kind:'room' as const,...p(40+i,80)}));
    const {report}=auditVolume(sheet,level);
    expect(report.remaining).toBe(45);
    expect(report.sites).toHaveLength(32);
    for(const site of report.sites!){
      expect(Object.keys(site).sort()).toEqual(['kind','status','x','y']);
      expect(site.status).toBe('review');
      expect([site.x,site.y].every(n=>Number.isFinite(n)&&n>=0&&n<=100)).toBe(true);
    }
    expect(auditVolume({...sheet,width:40},level).report.sites??[]).toEqual([]);
  });
});

describe('Rendered parapets and rear walls',()=>{
  it.each([false,true])('excludes just the three printed sides of a retained deck (reversed %s)',reverse=>{
    const {sheet,level,mark,rect}=drawing();
    const deck=rect(30,40,360,260);
    level.decks=[deck];
    level.footprints=[reverse?[...deck].reverse():deck];
    mark(29,39,332,3);
    mark(29,259,332,3);
    mark(29,39,3,222);
    mark(359,39,3,222);
    const out=auditVolume(sheet,level);
    expect(out.report.remaining).toBe(1);
    expect(out.report.sites).toEqual([{kind:'wall',status:'review',x:7.5,y:expect.closeTo(50,8)}]);
  });
  it.each(['offset','center in hole','corner in hole','no structural layer'])('does not mask a wall with an unrendered or mismatched parapet (%s)',reason=>{
    const {sheet,level,mark,rect}=drawing();
    mark(29,39,332,3);
    level.decks=[rect(30,reason==='offset'?41:40,360,260)];
    if(reason==='center in hole')level.footprints!.push(rect(191,147,199,153));
    if(reason==='corner in hole')level.footprints!.push(rect(50,53,60,61));
    if(reason==='no structural layer')level.structuralWalls=undefined;
    expect(auditVolume(sheet,level).report.issues).toContainEqual({kind:'wall',status:'review',count:1});
  });
});
