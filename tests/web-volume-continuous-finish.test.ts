import {describe,it,expect} from 'vitest';
import {continuousFinish} from '../vercel-app/app/web/plan-reserve-workspace/volume-continuous-finish';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const box=(x:number,y:number,r:number,b:number)=>[{x,y},{x:r,y},{x:r,y:b},{x,y:b}];
function suite(){
  const span=(y:number)=>({a:{x:10,y},b:{x:50,y},panels:5});
  const level:VolumeLevel={
    id:'unit',label:'Unit',width:1200,height:950,pins:[],structuralWalls:[],
    footprints:[box(8,3,54,93)],terracePools:[box(13,78,45,88)],
    sliders:[span(5),span(66)],rails:[span(89)],
    kitchens:[{top:box(20,21,38,28),seats:[],sink:box(31,22,35,25)}],
    rooms:['COCINA','SALA PRINCIPAL','TERRAZA / PATIO'].map((label,i)=>({
      label,id:'zone'+i,kind:'room' as const,x:27,y:[13,35,70][i],polygon:box(11,10+i*20,42,18+i*20)
    }))
  };
  return level;
}
const marks:[number,number,string][]=[[28,14,'FL12'],[28,37,'FL12'],[28,71,'FL80']];
describe('finishes between opposing tracks',()=>{
  it('keeps the finish when a registered pool outline also carries a floor code',()=>{
    const l=suite();
    l.rooms.push({label:'PISCINA C214',kind:'room',x:29,y:81,id:'water',
      polygon:box(13.1,77.3,44.9,88.1).reverse()});
    const v=continuousFinish(l,[...marks,[24,82,'FL12']]);
    expect(v.measuredFloors?.patches.map(p=>p.finish)).toEqual(['living','terrace']);
    expect(v.terracePools).toBe(l.terracePools);
    expect(v.rooms).toBe(l.rooms);
    expect(v.rooms).toHaveLength(4);
  });
  it.each(['other','shifted','overlap','duplicate','reviewed'] as const)('does not mask another deck label (%s)',kind=>{
    const l=suite();
    l.rooms.push({label:kind==='other'?'COCINA':'PISCINA',kind:'room',x:29,
      y:kind==='overlap'?76:81,id:'water',polygon:box(13,kind==='shifted'?75:78,45,88)});
    if(kind==='duplicate')l.rooms.push({...l.rooms[3],id:'copy'});
    if(kind==='reviewed')l.rooms[3].confirmed=true;
    expect(continuousFinish(l,marks)).toBe(l);
  });
  it('unifies the field and starts the outside finish at the track without moving any label or pin',()=>{
    const l=suite(),v=continuousFinish(l,marks);
    expect(v.measuredFloors?.patches.map(p=>p.points)).toEqual([box(10,5,50,66),box(10,66,50,89)]);
    expect(v.rooms).toBe(l.rooms);expect(v.pins).toBe(l.pins);expect(v.footprints).toBe(l.footprints);
    expect(continuousFinish(v,marks)).toBe(v);
  });
  it('requires matching interior keys, a distinct deck and no ambiguity',()=>{
    const l=suite();
    expect(continuousFinish(l,marks.slice(0,2))).toBe(l);
    expect(continuousFinish(l,[...marks,marks[0]])).toBe(l);
    expect(continuousFinish(l,[marks[0],[28,37,'FL20'],marks[2]])).toBe(l);
    expect(continuousFinish(l,[marks[0],marks[1],[28,71,'FL12']])).toBe(l);
  });
  it('respects signed-off rooms and a real partition',()=>{
    const a=suite(),b=suite();
    a.rooms[1].confirmed=true;
    b.structuralWalls=[{a:{x:15,y:32},b:{x:48,y:32}}];
    expect(continuousFinish(a,marks)).toBe(a);expect(continuousFinish(b,marks)).toBe(b);
  });
});
