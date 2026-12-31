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
  it('does not use a room name to invent a machine or place one next door',()=>{
    for(const kind of ['frontUnit','shirtPress','collarPress','formFinisher','trouserFinisher']){
      const v=packet([kind,box(20,25)]);
      expect(fitServiceSymbols(sheet('Uniforms'),v).fittings?.[0].kind).toBe(kind);
      expect(fitServiceSymbols(sheet('Office'),v).fittings).toBeUndefined();
      expect(fitServiceSymbols({...sheet(),purpose:'ceiling'},v).fittings).toBeUndefined();
    }
  });
  it('admits only a shallow overlap between a seat and its table',()=>{
    const top=['diningSquare',box(20,20,7,7)];
    const chair=(y:number)=>['diningChair',box(21,y,4,4)];
    const l=sheet('Dining');
    expect(fitServiceSymbols(l,packet(chair(26),top)).fittings).toHaveLength(2);
    expect(fitServiceSymbols(l,packet(chair(24),top)).fittings).toHaveLength(1);
    expect(fitServiceSymbols(l,packet(['diningSquare',[[40,50],[50,40],[60,50],[50,60]]])).fittings).toHaveLength(1);
    expect(fitServiceSymbols(l,packet(['diningSquare',[[40,50],[50,40],[60,50],[52,60]]])).fittings).toBeUndefined();
  });
  it('keeps printed sanitary fixtures in wet rooms and suppresses duplicates',()=>{
    const l=sheet('Baño accesible');
    const v=packet(['wcBowl',box(16,25)],['washBasin',box(61,62)]);
    expect(fitServiceSymbols(l,v).fittings).toHaveLength(2);
    expect(fitServiceSymbols({...l,toilets:[polygon(box(16,25))]},v).fittings).toHaveLength(1);
    expect(fitServiceSymbols(sheet('Lobby'),v).fittings).toBeUndefined();
  });
  it('tests a terrace and a bedroom independently',()=>{
    const v=packet(['bedStand',box(14,15)],['deckSeat',box(30,40)],['roundStand',box(10,30)]);
    expect(fitServiceSymbols(sheet('Dormitorio'),v).fittings?.map(x=>x.kind)).toEqual(['bedStand','roundStand']);
    expect(fitServiceSymbols(sheet('Terraza'),v).fittings?.map(x=>x.kind)).toEqual(['deckSeat','roundStand']);
    expect(fitServiceSymbols(sheet('Chambre froide'),v).fittings).toBeUndefined();
  });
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
  it('requires paired carts, actual stroke evidence, clear floor and a supporting wall',()=>{
    const l=sheet();
    const host={a:{x:5,y:30},b:{x:95,y:30}};
    l.structuralWalls=[host];
    const left=['cart',box(13.7,10)],right=['cart',box(20.3,10)];
    const items=packet(left,right),full={...items,dividers:[[200,100,297,3]]};
    const fitted=fitServiceSymbols(l,full);
    expect(fitted.fittings).toHaveLength(2);
    expect(fitted.structuralWalls).toHaveLength(2);
    expect(fitted.structuralWalls?.[1].widthPct).toBeCloseTo(.3);
    expect(fitted.structuralWalls?.[1].b.y).toBe(30);
    expect(fitServiceSymbols(fitted,full).structuralWalls).toHaveLength(2);
    expect(fitServiceSymbols(l,items).structuralWalls).toHaveLength(1);
    expect(fitServiceSymbols(l,{...full,items:[left]}).structuralWalls).toHaveLength(1);
    expect(fitServiceSymbols(l,{...items,dividers:[[200,100,280,3]]}).structuralWalls).toHaveLength(1);
    for(const variant of [{structuralWalls:sheet().structuralWalls},
      {openings:[{a:{x:19,y:22},b:{x:21,y:22}}]},
      {footprints:[...l.footprints!,polygon(box(19,22,2,2))]}]){
      expect(fitServiceSymbols({...l,...variant},full).structuralWalls).toHaveLength(1);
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
