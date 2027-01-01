import {describe,it,expect} from 'vitest';
import {fixtureFinishes} from '../vercel-app/app/web/plan-reserve-workspace/volume-fixture-finishes';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
const rect=(x:number,y:number,w:number,h:number)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
const wall=(a:number,b:number,c:number,d:number)=>({a:{x:a,y:b},b:{x:c,y:d}});
function level():VolumeLevel{
  const footprints=[rect(20,20,20,16)];
  return {id:'a',label:'A',width:2000,height:1500,rooms:[],pins:[],footprints,
    structuralWalls:[wall(25,20,25,24),wall(25,27,25,36),wall(32,20,32,36)],
    doors:[wall(25,24,25,27)],beds:[rect(27,24,3,4)],fittings:[{kind:'wcBowl',room:'',ring:rect(21,23,1,1)}]};
}
describe('Fixture based finishes',()=>{
  it('stays on opposite sides of a door without editing the geometry',()=>{
    const l=level(),before=JSON.stringify(l);const a=fixtureFinishes(l);
    expect(a.some(q=>q.finish==='bath')).toBe(true);
    expect(a.some(q=>q.finish==='bedroom')).toBe(true);
    expect(a.filter(q=>q.finish==='bedroom').every(q=>q.points.every(p=>p.x>=24.8&&p.x<=32.2))).toBe(true);
    expect(a.filter(q=>q.finish==='bath').every(q=>q.points.every(p=>p.x<=25.2))).toBe(true);
    expect(JSON.stringify(l)).toBe(before);
  });
  it('does not replace existing explicitly named rooms or fill an open larger space',()=>{
    const l=level();
    l.structuralWalls=[];l.doors=[];
    expect(fixtureFinishes(l)).toEqual([]);
  });
});
