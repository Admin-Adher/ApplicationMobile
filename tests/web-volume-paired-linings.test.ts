import {expect,it} from 'vitest';
import {pairedLinings} from '../vercel-app/app/web/plan-reserve-workspace/volume-paired-linings';
import {interiorDeskSeat} from '../vercel-app/app/web/plan-reserve-workspace/volume-desk-returns';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(hand=1){
  const u=.04,v=.03;
  const p=(x:number,y:number)=>({x:30+x*u-hand*y*v,y:44+x*v+hand*y*u});
  const local=(q:{x:number;y:number})=>({x:400*((q.x-30)*u+(q.y-44)*v),y:400*hand*((q.y-44)*u-(q.x-30)*v)});
  const line=(x:number,y:number,r:number,b:number)=>({a:p(r,b),b:p(x,y)});
  const ring=(x:number,y:number)=>[p(x-4,y-4),p(x+4,y-4),p(x+4,y+4),p(x-4,y+4)];
  const frame={local,p,ink:(x:number,y:number)=>x===193&&y===453?150:0,unit:.05};
  const level:VolumeLevel={id:'a',label:'',pins:[],width:1450,height:1450,rooms:[],
    structuralWalls:[line(167,133,202,133),line(182,44,182,133),line(182,133,187,223),
      line(182,189,182,207),line(178,207,168,207),line(168,207,168,189),line(168,189,178,189),
      line(202,203,202,209),line(167,259,204,259),line(167,259,167,361),line(167,361,184,361),
      line(184,260,184,361),line(184,343,203,343),line(203,343,203,355),line(203,355,184,355),
      line(186,358,184,476),line(182,386,183,425),line(181,444,182,486),line(182,486,185,486)],
    consoles:[ring(168,159),ring(193,416)],serviceVoids:[ring(173,198),ring(175,310)],
    wardrobes:[146,170,192].map(y=>ring(195,y)),chairs:[ring(208,436)],
    sliders:[{...line(185,486,281,485),panels:2},{...line(-1,374,182,374),panels:4}],
    doors:[line(204,210,229,210),line(204,257,231,257)]};
  return {level,line,frame};
}
const yes=()=>true;
it.each([1,-1])('registers both returns without changing doors or sliders, hand %d',hand=>{
  const {level,frame}=sample(hand);
  const out=pairedLinings(level,frame,yes,yes,yes);
  expect(out.wallHatches).toHaveLength(1);
  expect(out.liningInserts).toHaveLength(1);
  expect(out.deskLights).toHaveLength(1);
  expect(out.doors).toBe(level.doors);
  expect(out.sliders).toBe(level.sliders);
  expect(out.chairs).toBe(level.chairs);
  expect(out.wardrobes).toBe(level.wardrobes);
  const [a,b,c,d]=out.consoles![1].map(frame.local);
  expect(b.y-a.y).toBeCloseTo(119);
  expect(c.x-b.x).toBeCloseTo(14.4);
  expect(d.x-a.x).toBeCloseTo(14.4);
  const cores=out.structuralWalls!.filter(s=>Math.abs(frame.local(s.b).y-frame.local(s.a).y)>120);
  expect(cores).toHaveLength(2);
  for(const s of cores)expect(frame.local(s.a).x).toBeCloseTo(frame.local(s.b).x);
  expect(pairedLinings(out,frame,yes,yes,yes)).toBe(out);
  expect(level.structuralWalls).toHaveLength(19);
});
it('does not close a passage or overwrite additional partitions',()=>{
  const {level,frame,line}=sample();
  const changed={...level,openings:[line(180,401,185,401)],passages:[line(180,156,183,156)]};
  expect(pairedLinings(changed,frame,yes,yes,yes)).toBe(changed);
  const extra={...level,structuralWalls:[...level.structuralWalls!,line(180,161,188,161),line(183,448,180,444)]};
  expect(pairedLinings(extra,frame,yes,yes,yes)).toBe(extra);
});
it('keeps the original if the strokes are absent and checks each small symbol separately',()=>{
  const {level,frame}=sample();
  expect(pairedLinings(level,frame,()=>false,yes,yes)).toBe(level);
  const out=pairedLinings(level,frame,yes,(x)=>x===166,()=>false);
  expect(out.wallHatches).toBeUndefined();
  expect(out.liningInserts).toBeUndefined();
  expect(out.deskLights).toBeUndefined();
});
it('isolates a missing fragment to one return',()=>{
  const {level,frame}=sample();
  const out=pairedLinings({...level,structuralWalls:level.structuralWalls!.slice(1)},frame,yes,yes,yes);
  expect(out.wallHatches).toBeUndefined();
  expect(out.deskLights).toHaveLength(1);
});
it('centres knee space on the single projected chair and rejects ambiguous seating',()=>{
  const q=[{x:0,y:0},{x:119,y:0},{x:119,y:7.2},{x:0,y:7.2}];
  const seat=[{x:74,y:-6},{x:86,y:-6},{x:86,y:-2},{x:74,y:-2}];
  expect(interiorDeskSeat(q,[seat],.5)).toBeCloseTo(80/119);
  expect(interiorDeskSeat(q,[seat,seat],.5)).toBeUndefined();
  expect(interiorDeskSeat(q,[seat],0)).toBeUndefined();
  expect(interiorDeskSeat(q,[seat],1)).toBeUndefined();
});
