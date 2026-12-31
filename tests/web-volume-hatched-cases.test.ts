import {describe,expect,it} from 'vitest';
import {hatchedCases} from '../vercel-app/app/web/plan-reserve-workspace/volume-hatched-cases';
import {caseworkContact} from '../vercel-app/app/web/plan-reserve-workspace/volume-casework-contact';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {shapeExamples} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-signatures';

function drawing(bay=false,mirror=false,pattern='diagonal'){
  const width=2000,height=320,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const x=(s:number)=>400+(mirror?-s:s),y=(t:number)=>100+t;
  const point=(s:number,t:number)=>({x:x(s)*100/width,y:y(t)*100/height});
  const line=(u:number,v:number,s:number,t:number)=>({a:point(u,v),b:point(s,t)});
  const box=(a:number,b:number,c:number,d:number)=>[point(a,b),point(a,d),point(c,d),point(c,b)];
  const mark=(s:number,t:number)=>{pixels[y(t)*width+x(s)]=0xff000000;};
  const span=bay?90:34,first=bay?8:0,last=bay?39:span;
  for(let t=0;t<=span;t++){
    mark(0,t);mark(15,t);
    if(t<first||t>last)continue;
    for(let s=0;s<=15;s++){
      if(t===first||t===last||bay&&(s===6||s===12)||
        (pattern==='solid'||pattern==='diagonal'&&(t+s)%5===0||pattern==='grid'&&t%5===0))mark(s,t);
    }
  }
  const front=line(0,0,0,span),back=line(15,-9,15,span+1);
  const walls=[front,back,...bay?[]:[line(-5,0,15,0),line(-5,span,15,span)]];
  const level:VolumeLevel={id:'mock',label:'',width,height,pins:[],rooms:[],metersPerWidth:90,
    structuralWalls:walls,footprints:[box(-60,-62,61,150)],beds:[box(-52,10,-16,48)],
    doors:[line(-5,0,-23,0)],slidingAccess:[line(-5,span,-26,span)],
    sliders:bay?[line(-7,span,-52,span)]:[]};
  return {sheet:{width,height,pixels},level,box,line,mark};
}

describe('Fitted fronts in wall traces',()=>{
  for(const mirror of [false,true])for(const bay of [false,true]){
    it('measures a hatch, preserves the backing and exposes a memory sample '+[mirror,bay],()=>{
      const {sheet,level}=drawing(bay,mirror);
      const copy=structuredClone(level);
      const cases=hatchedCases(sheet,level);
      expect(level).toEqual(copy);
      expect(cases).toHaveLength(1);
      const [m]=cases;
      expect(m.kind).toBe(bay?'bayCabinets':'wardrobes');
      expect(m.replace).toBe(level.structuralWalls![0]);
      expect(m.with).toHaveLength(bay?4:0);
      if(bay){
        expect(m.with[0].a).toBe(m.replace.a);
        expect(m.with[3].b).toBe(m.replace.b);
      }
      const updated={...level,[m.kind]:[m.piece],structuralWalls:[...m.with,...level.structuralWalls!.slice(1)]};
      expect(hatchedCases(sheet,updated)).toHaveLength(0);
      expect(shapeExamples(sheet,updated).filter(e=>e.sample.kind===m.kind)).toHaveLength(1);
    });
  }
  it('rejects empty panels, solid walls and transverse bars',()=>{
    for(const pattern of ['blank','solid','grid'])for(const bay of [false,true]){
      const {sheet,level}=drawing(bay,false,pattern);
      expect(hatchedCases(sheet,level)).toHaveLength(0);
    }
  });
  it('requires both end conditions and a known scale',()=>{
    for(const bay of [true,false]){
      const {sheet,level}=drawing(bay);
      expect(hatchedCases(sheet,{...level,metersPerWidth:undefined})).toHaveLength(0);
      expect(hatchedCases(sheet,{...level,slidingAccess:[],sliders:[]})).toHaveLength(0);
      expect(hatchedCases(sheet,{...level,structuralWalls:level.structuralWalls!.slice(0,1)})).toHaveLength(0);
    }
  });
  it('does not reclassify occupied surfaces or close a crossing access',()=>{
    for(const bay of [true,false]){
      const {sheet,level,box,line}=drawing(bay);
      expect(hatchedCases(sheet,{...level,insetCounters:[box(2,12,13,31)]})).toHaveLength(0);
      expect(hatchedCases(sheet,{...level,bayCabinets:[box(0,12,15,32)]})).toHaveLength(0);
      expect(hatchedCases(sheet,{...level,passages:[line(-8,22,10,22)]})).toHaveLength(0);
      expect(hatchedCases(sheet,{...level,structuralWalls:[...level.structuralWalls!,line(0,24,16,24)]})).toHaveLength(0);
    }
  });
});

describe('Console against an interrupted inner lining',()=>{
  function interrupted(caps:boolean){
    const {sheet,level,mark,box,line}=drawing();
    sheet.pixels.fill(0xffffffff);
    for(let t=-3;t<=70;t++){
      for(let s=-8;s<=14;s++){
        if((s>=1&&s<=4)||s===14||s<0&&(t+s)%4===0||caps&&(t===0||t===66)&&s>0)mark(s,t);
      }
    }
    const source={...level,doors:[],slidingAccess:[],consoles:[box(0,0,-8,66)],
      structuralWalls:[line(2,0,2,22),line(14,-3,14,70)]};
    return {sheet,source,line};
  }
  it('recovers the rear of one unit with two measured caps, keeping its aisle face',()=>{
    const {sheet,source}=interrupted(true);
    const result=caseworkContact(sheet,source);
    expect(result.consoles).toHaveLength(1);
    expect(result.consoles![0].slice(2)).toEqual(source.consoles[0].slice(2));
    expect(result.consoles![0][0].x).toBeGreaterThan(source.consoles[0][0].x);
    expect(result.structuralWalls).toHaveLength(4);
    expect(result.structuralWalls![3]).toBe(source.structuralWalls[1]);
  });
  it('preserves the original depth when a cap is missing or an opening crosses',()=>{
    for(const caps of [false,true]){
      const {sheet,source,line}=interrupted(caps);
      const result=caseworkContact(sheet,{...source,openings:caps?[line(3,28,14,28)]:[]});
      expect(result.structuralWalls).toEqual(source.structuralWalls);
      expect(result.consoles).toEqual(source.consoles);
    }
  });
});
