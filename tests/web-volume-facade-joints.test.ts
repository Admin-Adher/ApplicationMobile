import {describe,it,expect} from 'vitest';
import {facadeJoints} from '../vercel-app/app/web/plan-reserve-workspace/volume-facade-joints';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(){
  const n=1600, pixels=new Uint32Array(n*n).fill(0xffffffff);
  const x=(a:number)=>a*100/n;
  const p=(a:number,b:number)=>({x:x(a),y:x(b)});
  const line=(a:number,b:number,c:number,d:number)=>({a:p(a,b),b:p(c,d)});
  const box=(a:number,b:number,c:number,d:number)=>[p(a,d),p(a,b),p(c,b),p(c,d)];
  const stroke=(a:number,b:number,c:number,d:number)=>{
    for(let i=a;i<=c;i++)for(let j=b;j<=d;j++)pixels[j*n+i]=0xff000000;
  };
  const sheet={width:n,height:n,pixels};
  const empty:VolumeLevel={width:n,height:n,id:'x',label:'',rooms:[],pins:[]};
  const top=()=>{
    stroke(85,39,85,198);stroke(95,39,95,170);stroke(85,39,95,39);stroke(85,170,155,170);stroke(191,61,191,230);
    return {...empty,beds:[box(99,81,142,111),box(98,125,141,155)],consoles:[box(180,74,190,154)],
      footprints:[[p(84,206),p(95,170),p(98,57),p(182,57),p(242,59),p(242,240),p(84,240)]],
      sliders:[line(95,61,191,61)],structuralWalls:[line(95,61,95,170),line(191,52,191,229),line(85,170,155,170),line(86,170,86,200)]};
  };
  const lower=()=>{
    stroke(105,185,105,327);stroke(115,307,115,327);stroke(105,327,420,327);stroke(115,309,420,309);
    stroke(206,294,206,369);stroke(209,191,209,309);
    return {...empty,beds:[box(120,226,163,266)],consoles:[box(197,218,206,271)],
      footprints:[[p(105,99),p(420,99),p(420,287),p(420,328),p(206,328),p(206,369),p(76,369),p(84,326),p(105,326),p(105,194)]],
      structuralWalls:[line(99,327,420,327),line(206,309,420,309),line(206,294,206,369),line(212,154,212,313),line(105,185,105,328),line(420,195,420,327),line(105,207,167,207)],
      openings:[line(116,309,206,309)]};
  };
  return {sheet,top,lower,line,x,box};
}

describe('exterior datum and track returns',()=>{
  it('uses the outside of the wet-room wall without displacing either bed',()=>{
    const {sheet,top,x}=sample(),input=top(),out=facadeJoints(sheet,input);
    expect(out.beds).toBe(input.beds);
    const [head,,bath]=out.structuralWalls!;
    expect(head.a.x-head.widthPct!/2).toBeCloseTo(x(85));
    expect(bath.a.x-bath.widthPct!/2).toBeCloseTo(x(85));
    expect(out.structuralWalls![3].a.y).toBe(out.sliders![0].a.y);
    expect(facadeJoints(sheet,out)).toBe(out);
  });
  it('straightens a stepped projection only between two supported tracks',()=>{
    const {sheet,top,line,x}=sample(),v=top();
    const p=(a:number,b:number)=>({x:x(a),y:x(b)});
    v.sliders.push(line(191,61,299,61));
    v.footprints[0].splice(4,2,p(187,39),...Array.from({length:15},(_,i)=>p(193+i*6,39+i%2)),p(326,39),p(326,240));
    for(let i=95;i<=299;i++)sheet.pixels[56*1600+i]=0xff000000;
    const before=facadeJoints(sheet,v);
    expect(before.footprints![0].length).toBeGreaterThan(15);
    for(let j=39;j<=60;j++)sheet.pixels[j*1600+296]=0xff000000;
    for(let i=296;i<=308;i++)sheet.pixels[39*1600+i]=0xff000000;
    const out=facadeJoints(sheet,v);
    expect(out.footprints![0].length).toBeLessThan(12);
    expect(out.footprints![0].some(q=>q.x===x(296.5)&&q.y===x(56.5))).toBe(true);
    expect(out.sliders).toHaveLength(2);
  });
  it('retains a real setback where the outer stroke is missing',()=>{
    const {sheet,top}=sample(),v=top();
    sheet.pixels.fill(0xffffffff,0,1600*100);
    expect(facadeJoints(sheet,v)).toBe(v);
  });
  it('never closes a side access',()=>{
    const {sheet,top,line}=sample(),v={...top(),passages:[line(95,110,95,131)]};
    expect(facadeJoints(sheet,v)).toBe(v);
  });
  it('stops at the fascia and keeps an unrelated detached outline',()=>{
    const {sheet,lower,box,x}=sample(),v=lower(),other=box(808,230,912,360);
    v.footprints.push(other);
    const t=facadeJoints(sheet,v);
    expect(t.footprints![1]).toBe(other);
    expect(Math.max(...t.footprints![0].map(p=>p.y))).toBeCloseTo(x(328));
    expect(t.structuralWalls!.every(q=>q.b.y<=x(328))).toBe(true);
    expect(t.sliders).toHaveLength(1);
    expect(facadeJoints(sheet,t)).toBe(t);
  });
  it('keeps an existing side pane and the front frame',()=>{
    const {sheet,lower,line}=sample(),v=lower(),side={...line(209,247,209,307),glassPct:.4};
    const m={...v,openings:[side],sliders:[{...v.openings[0],frameCut:true}]};
    const t=facadeJoints(sheet,m);
    expect(t).not.toBe(m);
    expect(t.openings).toEqual([side]);
    expect(t.sliders).toHaveLength(1);
    expect(t.sliders![0]).toMatchObject({frameCut:true});
  });
  it('does not cut through a stair, a service shaft or a doorway',()=>{
    const {sheet,lower,box,line}=sample();
    for(const extra of [{stairs:[box(120,318,160,358)]},{serviceVoids:[box(110,329,128,349)]},{doors:[line(162,309,180,309)]}]){
      const v={...lower(),...extra};
      expect(facadeJoints(sheet,v)).toBe(v);
    }
  });
  it('requires evidence of the section mark beyond the edge',()=>{
    const {sheet,lower}=sample(),v=lower();
    sheet.pixels.fill(0xffffffff,1600*329);
    expect(facadeJoints(sheet,v)).toBe(v);
  });
});

describe('segmented terrace edges',()=>{
  function segmented(){
    const {sheet,lower,line,x}=sample(),v=lower();
    const ends=v.structuralWalls.slice(2);
    const left=line(110,237,110,307),right=line(209,245,209,307);
    const walls=[...ends,line(99,327,211,327),line(211,327,323,327),line(323,327,420,327),
      line(212,310,323,310),line(323,309,420,309),line(211,309,211,313)];
    const input={...v,openings:[left,right],sliders:[v.openings[0]],structuralWalls:walls};
    return {sheet,input,left,right,x,line};
  }
  it('joins the printed edges across two breaks and retains side glazing',()=>{
    const {sheet,input,left,right,x}=segmented();
    const t=facadeJoints(sheet,input);
    expect(t).not.toBe(input);
    expect(t.openings).toEqual([left,right]);
    expect(t.sliders).toHaveLength(1);
    expect(Math.max(...t.footprints![0].map(p=>p.y))).toBeCloseTo(x(328));
    expect(t.structuralWalls!.every(q=>q.b.y<=x(328))).toBe(true);
    expect(facadeJoints(sheet,t)).toBe(t);
  });
  it('requires both side panes and uninterrupted evidence across the join',()=>{
    const {sheet,input}=segmented();
    const one={...input,openings:input.openings.slice(0,1)};
    expect(facadeJoints(sheet,one)).toBe(one);
    sheet.pixels.fill(0xffffffff,327*1600+279,327*1600+353);
    expect(facadeJoints(sheet,input)).toBe(input);
  });
  it('retains the open central span even when only the ends are structural',()=>{
    const {sheet,input,line,x}=segmented();
    const walls=input.structuralWalls.filter(t=>t.a.x!==x(211)&&t.a.x!==x(212));
    const pool={...input,structuralWalls:[...walls,line(211,309,211,313)]};
    const t=facadeJoints(sheet,pool);
    expect(t).not.toBe(pool);
    expect(t.structuralWalls!.every(q=>q.b.y<=x(328))).toBe(true);
    expect(t.structuralWalls!.some(q=>q.a.x<x(260)&&q.b.x>x(260)&&q.a.y>=x(309))).toBe(false);
    sheet.pixels.fill(0xffffffff,327*1600+279,327*1600+316);
    expect(facadeJoints(sheet,pool)).toBe(pool);
  });
  it('preserves a real threshold in an otherwise continuous pair of edges',()=>{
    const {sheet,input,line}=segmented();
    const access={...input,thresholds:[line(249,309,287,309)]};
    expect(facadeJoints(sheet,access)).toBe(access);
  });
});

it('counts two distinct rail transitions and joins a capped desk to its return',()=>{
  const {sheet,top,line,box,x}=sample(),level=top();
  const mark=(a:number,b:number,y:number,c=0xff000000)=>sheet.pixels.fill(c,y*1600+a,y*1600+b);
  Object.assign(level.sliders[0],{panels:4});
  level.consoles=[box(178,79,189,154)];
  level.structuralWalls.push(line(173,160,191,160));
  for(let j=71;j<154;j++){mark(178,179,j);mark(189,190,j)}
  mark(179,189,71,0xff999999);mark(174,191,155);
  const original=facadeJoints(sheet,level);
  expect(original.sliders![0].panels).toBe(4);
  expect(original.consoles![0][1].y).toBeCloseTo(x(71.25),5);
  expect(original.structuralWalls!.some(q=>q.widthPct&&Math.abs(q.a.y-q.widthPct/2-x(155.5))<1e-6)).toBe(true);
  for(const y of [60,61]){
    mark(96,128,y);mark(128,159,y,0xff555555);mark(159,190,y,0xffaaaaaa);
  }
  const out=facadeJoints(sheet,level);
  expect(out.sliders![0].panels).toBe(3);
  expect((level as VolumeLevel).sliders![0].panels).toBe(4);
  expect(facadeJoints(sheet,out)).toBe(out);
});

it('follows two end strokes of a pool-side desk and keeps the side glass clear',()=>{
  const {sheet,lower,box,x}=sample(),level=lower();
  level.consoles=[box(197,211,206,290)];
  const mark=(y:number)=>sheet.pixels.fill(0xff111111,1600*y+197,1600*y+206);
  mark(288);
  expect(facadeJoints(sheet,level).consoles![0]).toEqual(level.consoles[0]);
  mark(212);
  const moved=facadeJoints(sheet,level).consoles![0];
  expect(moved[0].y).toBeCloseTo(x(288.5),6);
  expect(moved[1].y).toBeCloseTo(x(213),6);
});
