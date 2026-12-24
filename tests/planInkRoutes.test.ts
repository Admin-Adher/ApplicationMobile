import {it,expect,describe} from 'vitest';
import {sheetKey} from '../lib/copilot/trial/plan-pipe-key';
import {waterInk} from '../lib/copilot/trial/plan-ink-water';
import {attachInk,findCode} from '../lib/copilot/trial/plan-ink-links';
import {type PlanAnalysis,forQuestion} from '../lib/copilot/plan-intelligence';
import {type Connection,neighbours,retainConnections} from '../lib/copilot/plan-connectivity';
import type {InkRun,InkEvidence} from '../lib/copilot/plan-ink-types';

const view={width:500,height:300,transform:[1,0,0,1,0,0]};
const p=(x:number,y:number)=>({x,y});
function read(e:InkEvidence,remaining=100000){
  const sheet:PlanAnalysis={...view,lines:[],features:[]};
  const links:Connection[]=[];
  attachInk(sheet,e,links,remaining);
  retainConnections(sheet,links,remaining);
  return sheet;
}
const run=(x:number,y:number,u:number,v:number,group='C'):InkRun=>({a:p(x,y),b:p(u,v),group,
  service:group==='C'?'Eau froide':'Eau chaude',tag:p((x+u)/2,(y+v)/2),code:group==='C'?'EFD':'ECD'});
const network=()=>({runs:[run(10,20,180,20),run(75,20,75,95),run(75,95,160,95),
  run(10,35,180,35,'H'),run(80,35,80,85,'H'),run(80,85,160,85,'H')],
  devices:[{group:'C',label:'Évier',at:p(160,95),fixture:'sink'},{group:'H',label:'Évier',at:p(160,85),fixture:'sink'}]});
describe('flat plan continuity',()=>{
  it('associates two supplies with one fixture without connecting the two fluids',()=>{
    const a=read(network());
    expect(a.features.filter(f=>f.kind==='equipment')).toHaveLength(1);
    expect(a.connections?.filter(c=>c.type==='equipment')).toHaveLength(2);
    const cold=findCode(a,a.features,'E.F.D.')!;
    expect(cold).toHaveLength(3);
    const next=neighbours(a,a.features,cold[0],'fr');
    expect(next.find(n=>n.item.label==='Évier')?.via).toHaveLength(2);
    expect(next.some(n=>n.item.label==='Eau chaude')).toBe(false);
    expect(forQuestion(a)?.ink).toBeUndefined();
    expect(forQuestion(a)?.connections).toBeUndefined();
  });
  it('drops a terminal when an intermediate stroke was removed or manually moved',()=>{
    const a=read(network()),b=a.features[1];
    for(const f of [a.features.filter(t=>t!==b),a.features.map(t=>t===b?{...b,x:b.x+1}:t)]){
      expect(neighbours(a,f,a.features[0],'fr')).toEqual([]);
    }
  });
  it('does not close a cut, an X crossing, four coincident endpoints or a change of fluid',()=>{
    for(const runs of [[run(10,10,90,10),run(92,10,120,10)],[run(10,10,90,10),run(50,5,50,45)],
      [run(10,10,90,10),run(90,10,120,10,'H')],[run(10,10,50,10),run(50,10,90,10),run(50,5,50,10),run(50,10,50,60)]]){
      const a=read({runs,devices:[]});expect(a.connections).toBeUndefined();
    }
  });
  it('does not add partial geometry when the page budget is exhausted',()=>{
    expect(read(network(),200).features).toEqual([]);
  });
  const samples=[['EFD',20],['ECD',30],['ECR',40]] as const;
  const tags=samples.map(([text,y])=>({text,x:80,y,h:8,w:18,u:1,v:0}));
  const sheet={width:500,height:300,pixels:new Uint32Array(150000).fill(0xff000000)};
  function ops(gap=0,hidden=false){
    const fnArray=[2],argsArray:unknown[][]=[[1.2]];
    if(hidden){fnArray.push(70);argsArray.push(['OC',{id:'off'}]);}
    for(const [,y] of samples)for(const [a,b]of gap?[[10,80-gap],[80+gap,250]]:[[10,250]]){
      fnArray.push(91);argsArray.push([20,[[0,a,y,1,b,y]]]);
    }
    return {fnArray,argsArray};
  }
  it('follows separate parallel lines even when each label masks its own line',()=>{
    for(const space of [0,11]){
      const r=waterInk(view,ops(space),sheet,tags,{},sheetKey(tags));
      expect(r?.runs.map(t=>t.code)).toEqual(['EFD','ECD','ECR']);
      expect(r?.runs.every(t=>t.a.x===10&&t.b.x===250)).toBe(true);
    }
    expect(waterInk(view,ops(20),sheet,tags,{},sheetKey(tags))).toBeUndefined();
  });
  it('abstains on an ambiguous duplicate line, a hidden layer or a blank raster',()=>{
    const o=ops();o.fnArray.push(91);o.argsArray.push([20,[[0,10,20.2,1,250,20.2]]]);
    expect(waterInk(view,o,sheet,tags,{},sheetKey(tags))?.runs.some(s=>s.code==='EFD')).toBe(false);
    expect(waterInk(view,ops(0,true),sheet,tags,{},sheetKey(tags))).toBeUndefined();
    expect(waterInk(view,ops(),{...sheet,pixels:sheet.pixels.map(()=>0xffffffff)},tags,{},sheetKey(tags))?.runs.length??0).toBe(0);
  });
  it('respects conflicting local conventions',()=>{
    const key=sheetKey(tags);
    key.codes.set('ECR','');
    expect(waterInk(view,ops(),sheet,tags,{},key)?.runs.some(s=>s.code==='ECR')??false).toBe(false);
  });
});
