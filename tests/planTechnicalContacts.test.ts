import {describe,expect,it} from 'vitest';
import {technicalLayerData} from '../lib/copilot/plan-technical-layers';
import type {Operators} from '../lib/copilot/plan-extract-vector';

const view={width:1000,height:500,transform:[1,0,0,1,0,0]};
type Instruction=[number,...unknown[]];
const stream=(...items:Instruction[]):Operators=>({fnArray:items.map(x=>x[0]),argsArray:items.map(x=>x.slice(1))});
const layer=(id:string):Instruction=>[70,'OC',{type:'OCG',id}];
const path=(...p:number[]):Instruction=>[91,20,[new Float32Array(p)]];
const circle=(x:number,y:number,r:number)=>{
  const d=.552285*r;
  return new Float32Array([0,x-r,y,2,x-r,y-d,x-d,y-r,x,y-r,2,x+d,y-r,x+r,y-d,x+r,y,
    2,x+r,y+d,x+d,y+r,x,y+r,2,x-d,y+r,x-r,y+d,x-r,y,4]);
};
const disk=(op=22,x=100,r=2):Instruction=>[91,op,[circle(x,100,r)]];
const w={w:'E-POWR-WIRE',p:'P-CWTR-PIPE',v:'P-CWTR-VALV',b:'E-POWR-PANL',q:'E-POWR-RECP'};
const run=(...items:Instruction[])=>technicalLayerData(view,stream(...items),w);
const h=path(0,20,100,1,170,100),v=path(0,100,40,1,100,200);
const cross=(...items:Instruction[])=>run(layer('w'),h,v,...items);
const box=path(0,100,94,1,116,94,1,116,106,1,100,106,4,4);
const lead=path(0,20,100,1,100,100);

describe('Connection evidence on visible technical PDF layers',()=>{
  it('accepts a solid dot only over three or more independent rays in its own network',()=>{
    for(const paint of [22,23,24,25,26,27]){
      const graph=cross(disk(paint),disk(paint));
      expect(graph.junctions).toEqual([{x:10,y:20,layer:'w',label:'Circuit électrique',radius:.2}]);
      expect(graph.strokes).toHaveLength(2);
      expect(graph.equipment).toEqual([]);
      expect(graph.ports).toEqual([]);
    }
    expect(run(layer('w'),h,path(0,100,100,1,100,170),disk()).junctions).toHaveLength(1);
    expect(run(layer('w'),h,h,disk()).junctions).toEqual([]);
    expect(cross([71],layer('p'),disk()).junctions).toEqual([]);
    expect(cross(disk(22,101)).junctions).toEqual([]);
    expect(cross(disk(22,100,20)).junctions).toEqual([]);
  });
  it('rejects hollow, white, punched, transparent, erased and clipped markers',()=>{
    for(const items of [
      [disk(20)], [[59,'#ffffff'],disk(24)], [[93],disk()], [[9,[['ca',.3]]],disk()],
      [disk(),[59,'#fffFFF'],disk(22,100,1)],
      [[91,23,[circle(100,100,2),circle(100,100,1)]]],
      [[91,24,[new Float32Array([...circle(100,100,2),...circle(100,100,1)])]]],
      [[29],[91,28,[],[110,110,160,160]],disk()],
    ] as Instruction[][])expect(cross(...items).junctions).toEqual([]);
    const pixels=new Uint32Array(500000).fill(0xffffffff);
    expect(technicalLayerData(view,stream(layer('w'),h,v,disk()),w,{width:1000,height:500,pixels}).junctions).toEqual([]);
    const filled=cross([10],[59,'#ffffff'],[11],disk());
    expect(filled.junctions).toHaveLength(1);
    const polygon=cross([91,24,[[0,99,99,1,101,99,1,101,101,1,99,101,4]]]);
    expect(polygon.strokes).toHaveLength(2);
    expect(polygon.junctions).toEqual([]);
  });
  it('does not emit the sides of hollow polygons, isolated solid dots or closed markers',()=>{
    for(const border of [[4],[1,99,99]]){
      const shape=path(0,99,99,1,101,99,1,101,101,1,99,101,...border);
      expect(cross(shape).strokes).toHaveLength(2);
    }
    expect(run(layer('q'),disk(24)).equipment).toEqual([]);
    expect(run(layer('w'),[91,24,[[0,10,20,1,150,20]]]).strokes).toHaveLength(1);
  });
  it('reports the transformed centre and isotropic radius on rotated sheets',()=>{
    const page={...view,width:500,height:1000,transform:[0,1,-1,0,500,0]};
    const graph=technicalLayerData(page,stream(layer('w'),h,v,disk()),w);
    expect(graph.junctions).toEqual([{x:80,y:10,layer:'w',label:'Circuit électrique',radius:.2}]);
  });
  it('binds only the endpoint at the centre of a real face or normal to a circular rim',()=>{
    const graph=run(layer('w'),lead,[71],layer('b'),box);
    expect(graph.ports).toEqual([{x:10,y:20,layer:'w',label:'Circuit électrique',equipment:graph.equipment[0]}]);
    expect(graph.ports[0].equipment).toBe(graph.equipment[0]);
    expect(graph.equipment[0]).toEqual({x:10.8,y:20,label:'Tableau électrique',kind:'equipment'});
    expect(run(layer('w'),lead,[71],layer('q'),disk(20,105,5)).ports).toHaveLength(1);
    expect(run(layer('p'),lead,[71],layer('v'),box).ports).toHaveLength(1);
    expect(run(layer('p'),lead,[71],layer('b'),box).ports).toEqual([]);
    expect(technicalLayerData(view,stream(layer('p'),lead,[71],layer('v'),box),
      {...w,p:'P-HWTR-PIPE'}).ports).toEqual([]);
  });
  it('rejects a gap, corner, through line, ambiguous endpoint, angled approach and open symbol',()=>{
    for(const line of [
      path(0,20,100,1,99.9,100),path(0,20,94,1,100,94),h,path(0,20,60,1,100,100),
    ])expect(run(layer('w'),line,[71],layer('b'),box).ports).toEqual([]);
    expect(run(layer('w'),lead,v,[71],layer('b'),box).ports).toEqual([]);
    expect(run(layer('w'),lead,[71],layer('b'),path(0,100,94,1,116,94,1,116,106,1,100,106)).ports).toEqual([]);
    expect(run(layer('w'),lead,[71],layer('b'),box,[71],layer('q'),box).ports).toEqual([]);
  });
  it('always supplies both arrays, even if layers are missing or an operator budget is exceeded',()=>{
    const empty={strokes:[],equipment:[],junctions:[],ports:[]};
    expect(technicalLayerData(view)).toEqual(empty);
    expect(cross(disk(),[91,20,[new Float32Array(150001)]])).toEqual(empty);
  });
});
