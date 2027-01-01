import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {linkedWashrooms} from '../vercel-app/app/web/plan-reserve-workspace/volume-linked-washrooms';

// Synthetic drawing, with a different scale and independent page axes.
function sample(angle=0,omit=''){
  const width=810,height=790,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle)*1.32,s=Math.sin(angle)*1.32;
  const p=(x:number,y:number)=>({x:(427+x*c-y*s)*100/width,y:(363+x*s+y*c)*100/height});
  const line=([x,y,r,b]:number[])=>({a:p(x,y),b:p(r,b)});
  const rect=(x:number,y:number,u=5,v=4)=>[p(x-u,y-v),p(x+u,y-v),p(x+u,y+v),p(x-u,y+v)];
  const mark=(x:number,y:number)=>{
    const a=p(x,y);pixels[Math.floor(a.x*width/100)+width*Math.floor(a.y*height/100)]=0xff000000;
  };
  const walls=[
    [42,-76,42,52],[-1,-61,-1,-21],[-1,-5,-1,14],[2,-5,2,31],[0,26,0,32],[0,50,0,83],
    [-1,0,42,0],[5,-34,42,-34],[-4,1,19,1],[0,83,41,83],[40,51,43,55],[41,52,41,178],
    [0,56,7,56],[22,56,41,56],[0,23,7,23],[22,23,41,23],
    [-57,-56,-57,-28],[-57,-28,-30,-28],[-57,-56,-30,-56],[-30,-56,-30,-53],
    [-30,-35,-30,-28],[-30,-6,-30,0],[-24,1,-23,1],[-44,5,-44,149],[-41,92,-40,156],
    [-45,-142,-45,-56],[-42,133,-42,193],[-1,-141,-1,-95],[-133,163,-133,211],
    [-130,-18,-130,134],[35,193,43,193],[-125,135,-123,135],[-45,135,-42,135],
  ].map(([x,y,u,v])=>line([u+.16,v,x-.18,y]));
  const doors=[[-23,1,-4,1],[-1,-21,-1,-5],[7,23,22,23],[7,56,22,56],[-30,-53,-30,-35],[-30,-28,-30,-6]].map(line);
  const slide=line([0,32,0,50]);
  const level={structuralWalls:walls,doors,slidingAccess:[slide],thresholds:[slide],footprints:[rect(0,0,150,217)],
    serviceVoids:[rect(36,67)],fittings:[{kind:'washer',ring:rect(29,-23)}],beds:[rect(-103,44),rect(12,132)],
    consoles:[rect(-51,41),rect(-35,124)],nightstands:[rect(-120,15),rect(-121,74),rect(32,104),rect(33,163)],
    rugs:[rect(-99,95),rect(10,167)],openings:[line([-123,135,-45,135]),line([-39,193,35,193])]} as unknown as VolumeLevel;
  const paths=[[4,-69,4,-56],[21,-68,37,-68],[-1,-66,-1,-36],[1,-35,35,-35],[1,-24,18,-24],
    [18,-33,18,-24],[3,0,37,0],[23,22,36,22],[25,56,37,56],[30,58,30,79],[0,32,0,47],
    [-33,-29,-54,-29],[-57,-53,-57,-32],[-37,-1,-30,-1],[-55,-1,-48,-1],[-41,85,-26,85],
    [-121,134,-48,134],[-130,130,-130,198],[-124,138,-124,192],[-45,150,-45,177],[39,179,39,190],
    [-57,5,-57,124],[-30,92,-30,179],[-51,80,-51,89],[-35,155,-35,164],[-121,9,-121,17],
    [-121,69,-121,77],[29,100,29,108],[31,158,31,167],[-69,105,-62,100],[-58,101,-58,111],
    [-28,163,-28,173],[-18,163,-16,173],[-111,113,-99,95],[4,157,23,168],[1,166,20,177]];
  if(omit!=='bay')paths.push([-41,190,36,190]);
  if(omit==='closed')paths.push([-20,85,-5,85]);
  for(let i=0;i<720;i++){
    const t=i/720,a=t*Math.PI/2;
    for(const [x,y,r,b] of paths)mark(x+t*(r-x),y+t*(b-y));
    if(omit!=='arc')mark(4+15*Math.cos(a),-70+15*Math.sin(a));
    mark(-.8+18.3*Math.cos(a),-5.2-18.3*Math.sin(a));
    mark(-3.7-20*Math.cos(a),1.3+20*Math.sin(a));
  }
  return {sheet:{width,height,pixels},level,line,rect};
}

describe('connected washrooms',()=>{
  it.each([0,.44,-.69])('keeps clear spans at angle %s',angle=>{
    const {sheet,level,line}=sample(angle),original=JSON.stringify(level);
    const fixed=linkedWashrooms(sheet,level);
    expect(fixed).not.toBe(level);
    expect(JSON.stringify(level)).toBe(original);
    expect(fixed.fittings?.map(t=>t.kind)).toEqual(['washer','wcBowl','wcBowl','vanityRight','vanitySingle','shower']);
    expect(fixed.serviceVoids).toHaveLength(2);
    expect(fixed.slidingAccess).toEqual(fixed.panelTracks);
    expect(fixed.thresholds).toEqual(fixed.slidingAccess);
    expect(fixed.doors).toHaveLength(7);
    for(const span of [[4.2,-70.7,19.2,-70.7],[-.8,-23.4,-.8,-5],[-23.6,.7,-3.7,.7]]){
      const a=line(span).a;
      expect(fixed.doors?.some(q=>Math.hypot(q.a.x-a.x,q.a.y-a.y)<.001)).toBe(true);
    }
    expect(fixed.openings).toHaveLength(0);
    expect(fixed.sliders?.map(t=>t.panels)).toEqual([2,2]);
    expect(fixed.beds).toBe(level.beds);
    expect(fixed.bedsideLights).toHaveLength(4);
    expect(fixed.deskLights).toHaveLength(2);
    expect(fixed.chairs).toHaveLength(2);
    expect(fixed.armchairs).toHaveLength(2);
    expect(linkedWashrooms(sheet,fixed)).toBe(fixed);
  });
  it.each(['arc','closed','door','fixture','wall','washer','blank'])('vetoes conflicting evidence %s',reason=>{
    const {sheet,level,line,rect}=sample(.22,reason);
    if(reason==='door')level.doors!.push(line([-8,-10,5,-10]));
    if(reason==='fixture')level.fittings!.push({kind:'wcBowl',room:'',ring:rect(28,11)});
    if(reason==='wall')level.structuralWalls!.push(line([6,-12,28,-12]));
    if(reason==='washer')level.fittings=[];if(reason==='blank')sheet.pixels.fill(0xffffffff);
    expect(linkedWashrooms(sheet,level)).toBe(level);
  });
  it.each(['bay','occupied'])('leaves other bays alone when %s',reason=>{
    const {sheet,level,line}=sample(.31,reason);
    if(reason==='occupied')level.doors!.push(line([-70,130,-60,130]));
    const out=linkedWashrooms(sheet,level);
    expect(out).not.toBe(level);
    expect(out.openings).toBe(level.openings);
    expect(out.nightstands).toBe(level.nightstands);
  });
});

it('accepts a projecting exterior rail but preserves a crossing rail or opening',()=>{
  const {level,sheet,line}=sample(.24);
  const rail=line([43.5,193.5,85,193.2]);
  const out=linkedWashrooms(sheet,{...level,rails:[rail]});
  expect(out.rails).toEqual([rail]);
  expect(out.sliders).toHaveLength(2);
  expect(out.deskLights).toHaveLength(2);
  expect(out.armchairs).toHaveLength(2);
  expect(out.chairs).toHaveLength(2);
  expect(linkedWashrooms(sheet,{...level,rails:[line([20,190,85,193])] }).sliders).toBeUndefined();
  expect(linkedWashrooms(sheet,{...level,doors:[...level.doors!,rail]}).sliders).toBeUndefined();
});
