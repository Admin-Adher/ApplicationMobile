import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {fitServiceSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';

const box=(x:number,y:number,w=6,h=4)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
const polygon=(p:number[][])=>p.map(([x,y])=>({x,y}));
function sheet(label='Laundry'):VolumeLevel{
  const outline=polygon(box(2,2,96,96));
  return {id:'test',label:'level',pins:[],width:1000,height:1000,
    rooms:[{kind:'room',label,id:'room',polygon:outline,x:50,y:50}],
    footprints:[outline],structuralWalls:[{a:outline[0],b:outline[1]}]};
}
const packet=(...items:unknown[])=>({version:1,width:1000,height:1000,items});
const cart=['cart',box(10,10)];
const bend=['conveyor',[[10,10],[40,10],[40,14],[14,14],[14,30],[10,30]]];
describe('Context and footprint checks for optional service drawings',()=>{
  it('requires both a real symbol and an unambiguous printed room',()=>{
    const l=sheet();
    expect(fitServiceSymbols(l,packet())).toBe(l);
    for(const label of ['Corridor','Hallway laundry','Circulación lavandería','Storage']){
      const other=sheet(label);
      expect(fitServiceSymbols(other,packet(cart))).toBe(other);
    }
    for(const room of [{learned:true},{inferred:true},{candidate:true}] as const){
      const other={...l,rooms:[{...l.rooms[0],...room}]};
      expect(fitServiceSymbols(other,packet(cart))).toBe(other);
    }
    const both={...l,rooms:[...l.rooms,...l.rooms]};
    expect(fitServiceSymbols(both,packet(cart))).toBe(both);
    expect(fitServiceSymbols(sheet('Blanchisserie'),packet(cart)).fittings).toHaveLength(1);
  });
  it('rejects malformed, excessively large, mismatched and ceiling packets',()=>{
    const l=sheet();
    for(const raw of [null,packet(['desk',[[10,10]]]),packet(['unknown',box(10,10)]),
      packet(['cart',box(NaN,10)]),packet(...Array(321).fill(cart)),
      {...packet(cart),height:999},{...packet(cart),version:2}]){
      expect(fitServiceSymbols(l,raw)).toBe(l);
    }
    const ceiling:VolumeLevel={...l,purpose:'ceiling'};
    expect(fitServiceSymbols(ceiling,packet(cart))).toBe(ceiling);
  });
  it('retains the empty corner of a conveyor and replaces only intersecting fragments',()=>{
    const spare=polygon(box(21,21));
    const l={...sheet(),equipment:[polygon(box(10,10)),spare]};
    const first=fitServiceSymbols(l,packet(bend,bend));
    expect(first.fittings).toHaveLength(1);
    expect(first.fittings?.[0].ring).toHaveLength(6);
    expect(first.equipment).toEqual([spare]);
    expect(fitServiceSymbols(first,packet(bend,bend))).toEqual(first);
  });
  it('reports an obstructed object without cutting a wall, passage or hole',()=>{
    const l=sheet(),obstacle={a:{x:12,y:6},b:{x:12,y:32}};
    for(const variant of [{structuralWalls:[obstacle]},{passages:[obstacle]},
      {footprints:[...l.footprints!,polygon(box(12,11,1,1))]},{beds:[polygon(box(10,10))]}]){
      const other={...l,...variant},after=fitServiceSymbols(other,packet(cart));
      expect(after.fittings).toBeUndefined();
      expect(after.pendingFittings).toEqual([{kind:'cart',room:'Laundry'}]);
      expect(after.structuralWalls).toBe(other.structuralWalls);
    }
  });
  it('accepts a screen on a work surface and rejects an unsupported screen',()=>{
    const l=sheet('Achats');
    const v=fitServiceSymbols(l,packet(['monitor',box(12,11,2,1)],['monitor',box(30,30,2,1)],
      ['worktop',box(10,10,12,4)],['worktop',box(10,14,4,12)],['chair',box(16,16,2,2)]));
    expect(v.fittings?.map(f=>f.kind)).toEqual(['worktop','worktop','chair','monitor']);
    expect(v.fittings?.[0].ring[2].y).toBeCloseTo(v.fittings![1].ring[0].y,4);
  });
});
