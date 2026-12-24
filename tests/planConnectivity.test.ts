import {describe,it,expect} from 'vitest';
import {layerConnections,neighbours,retainConnections,type Connection} from '../lib/copilot/plan-connectivity';
import {technicalRuns,addTechnicalFeatures,type Detection} from '../lib/copilot/plan-technical-network';
import {forQuestion,type PlanAnalysis,type PlanFeature} from '../lib/copilot/plan-intelligence';
import type {Junction,Port} from '../lib/copilot/plan-technical-contacts';

const view={width:1000,height:500};
const line=(x:number,y:number,u:number,v:number,layer='cold')=>({a:{x,y},b:{x:u,y:v},layer,label:'cold water'});
const head={x:20,y:20,layer:'cold',label:'cold water',radius:.22};
function build(strokes:ReturnType<typeof line>[],dots:Junction[]=[],ports:Port[]=[]){
  const features:PlanFeature[]=[],ids=new Map<Detection,string>();
  const runs=technicalRuns(view,strokes);
  addTechnicalFeatures(features,[...runs,...ports.map(t=>t.equipment)],50000,ids);
  return {features,links:layerConnections(view,runs,ids,dots,ports)};
}
const across=line(10,20,30,20),down=line(20,10,20,30);
describe('Local network continuity',()=>{
  it('keeps projected crossings distinct even if midpoints coincide',()=>{
    const empty=build([across,down]);
    expect(empty.features).toHaveLength(2);
    expect(empty.links).toEqual([]);
    const dot=build([across,down],[head]);
    expect(dot.links).toHaveLength(1);
    expect(dot.links[0]).toMatchObject({type:'junction',path:[{x:20,y:20}]});
    expect(dot.links[0].from).not.toBe(dot.links[0].to);
    for(const override of [{x:20.04},{radius:0},{layer:'hot'},{label:'drain'}])
      expect(build([across,down],[{...head,...override}]).links).toEqual([]);
    expect(build([across,{...down,layer:'hot'}],[head]).links).toEqual([]);
    expect(build([across,line(20,19,20,19.94)],[head]).links).toEqual([]);
  });
  it('requires a common end on every leg of an unmarked tee',()=>{
    const halves=[line(10,20,20,20),line(20,20,30,20)];
    const tap=line(20,20,20,40);
    expect(build([...halves,tap]).links.map(l=>l.type)).toEqual(['branch','branch','branch']);
    expect(build([across,tap]).links).toEqual([]);
    expect(build([...halves,{...tap,layer:'hot'}]).links).toEqual([]);
    expect(build([...halves,line(20,20.003,20,40)]).links).toEqual([]);
    expect(build([...halves,tap,line(20,10,20,20)]).links).toEqual([]);
    expect(build([...halves,tap],[head]).links.map(t=>t.type)).toEqual(['junction','junction','junction']);
  });
  it('keeps every port separate when a unit has several connections',()=>{
    const equipment={kind:'equipment' as const,label:'valve',x:32,y:20};
    const port={layer:'cold',label:'cold water',equipment,y:20};
    const {links,features}=build([across,line(34,20,45,20)],[],[{...port,x:30},{...port,x:34}]);
    expect(links).toHaveLength(2);
    expect(links.every(t=>t.to===features[2].id)).toBe(true);
    expect(links[0].from).not.toBe(links[1].from);
  });
  it('never sends inferred links to the model or retains dangling paths',()=>{
    const {features,links}=build([across,down],[head]);
    const a:PlanAnalysis={...view,features,lines:[]};
    const invalid:Connection[]=[{...links[0],to:'missing'},{...links[0],path:[{x:NaN,y:4}]},{...links[0],path:[]}];
    retainConnections(a,invalid,1000);
    retainConnections(a,links,30);
    expect(a.connections).toBeUndefined();
    retainConnections(a,links,1000);
    expect(a.connections).toEqual(links);
    expect(forQuestion(a)).not.toHaveProperty('connections');
    expect(forQuestion(a)).not.toHaveProperty('zones');
    expect(neighbours(a,features,features[1],'fr')[0].item).toBe(features[0]);
    expect(neighbours(a,features,features[0],'es')[0].caption).toContain('Unión marcada');
    expect(neighbours(a,features.slice(0,1),features[0],'en')).toEqual([]);
    for(const edit of [{x:12},{label:'other'},{kind:'room' as const},{polygon:[{x:10,y:15}]}]){
      expect(neighbours(a,[features[0],{...features[1],...edit}],features[0],'en')).toEqual([]);
    }
  });
});
