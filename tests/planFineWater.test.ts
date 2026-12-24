import {describe,it,expect} from 'vitest';
import {sheetKey} from '../lib/copilot/trial/plan-pipe-key';
import {fineWater} from '../lib/copilot/trial/plan-fine-water';
import {finePaths,type Path} from '../lib/copilot/trial/plan-fine-vectors';
import {vectorWaterCodes} from '../lib/copilot/trial/plan-vector-codes';
import {neighbours,distinctLegs,type Connection} from '../lib/copilot/plan-connectivity';
import type {PlanAnalysis,PlanFeature} from '../lib/copilot/plan-intelligence';

const view={width:400,height:300,transform:[1,0,0,1,0,0]};
const p=(x:number,y:number)=>({x,y});
const tag=(x:number,y:number,text:string)=>({x,y,text,h:10,w:32,u:1,v:0});
const line=(x:number,y:number,u:number,v:number)=>[20,[[0,x,y,1,u,v]]];
const test=(rows:number[][],tags:ReturnType<typeof tag>[],white=false)=>{
  const sheet={width:400,height:300,pixels:new Uint32Array(400*300).fill(white?0xffffffff:0xff000000)};
  return fineWater(view,{fnArray:[2,...rows.map(()=>91)],argsArray:[[.45],...rows.map(([x,y,u,v])=>line(x,y,u,v))]},sheet,tags,{},sheetKey(tags));
};
const marks=[tag(71,35,'1/2" CW'),tag(71,54,'1/2" HW')];
describe('thin vector supply lines',()=>{
  it('associates the centre of a double line in a drawing without layers',()=>{
    const row=(y:number)=>[[20,y-.5,200,y-.5],[20,y+.5,200,y+.5]];
    const q=test([...row(35),...row(54),...row(94)],marks);
    expect(q?.runs.map(r=>r.a.y)).toEqual([35,54]);
  });
  it('reads an inline size break but does not close an unrelated cut',()=>{
    const ink=[[10,35,52,35],[90,35,165,35],[180,35,245,35],[10,54,170,54]];
    const q=test(ink,marks);
    expect(q?.runs).toHaveLength(2);
    expect(q?.runs[0].b.x).toBe(165);
    expect(test(ink,marks,true)).toBeUndefined();
    expect(test(ink,marks.slice(0,1))).toBeUndefined();
  });
  it('rejects a conflicting tee and leaves an X disconnected',()=>{
    const ink=[[15,35,140,35],[15,54,140,54]];
    expect(test([...ink,[120,35,120,54]],marks)?.runs).toHaveLength(0);
    expect(test([...ink,[120,10,120,80]],marks)?.runs).toHaveLength(2);
  });
  it('discards a hidden path in a visible and hidden layer mixture',()=>{
    const ops={fnArray:[70,91,71,70,91,71],argsArray:[['OC',{id:'yes'}],line(11,20,90,20),[],['OC',{id:'no'}],line(11,26,90,26),[]]};
    expect(finePaths(view,ops,{yes:'drawing'})?.bars.map(b=>b.at)).toEqual([20]);
  });
  it('requires a looped leader next to a vector code, including rotated text',()=>{
    const paths:Path[]=[];
    const push=(pts:number[][],curves=0)=>paths.push({id:paths.length,ink:'#000000',pen:.4,curves,p:pts.map(([x,y])=>p(100-y,20+x))});
    push([[0,0],[0,10]]);push([[6,0],[6,10]]);push([[0,5],[6,5]]);push([[8,0],[10,10],[12,0],[14,10],[16,0]]);
    expect(vectorWaterCodes(paths)).toEqual([]);
    push([[18,5],[22,5],[25,4],[32,5]],1);
    push([[32,5],[33,6],[37,8],[36,9]],1);
    push([[36,9],[35,10],[30,11],[29,7]],1);
    push([[29,7],[28,6],[28,4],[29,2]],1);
    expect(vectorWaterCodes(paths).map(t=>t.code)).toEqual(['HW']);
    paths[2].p[0].y+=5;expect(vectorWaterCodes(paths)).toEqual([]);
  });
  it('preserves destinations beyond the first 24, and paints shared legs once',()=>{
    const node=(id:string,kind:'network'|'equipment',x:number,y:number):PlanFeature=>({id,kind,label:id,x,y});
    const first=node('in','network',5,10),branch={...node('row','network',45,30),polygon:[p(15,30),p(75,30)]};
    const devices=Array.from({length:31},(_,i)=>node('T'+i,'equipment',20+i,30));
    const links:Connection[]=[{type:'branch',from:first.id,to:branch.id,path:[p(15,30)]},
      ...devices.map(d=>({type:'equipment' as const,from:branch.id,to:d.id,path:[p(d.x,d.y)]}))];
    const a:PlanAnalysis={...view,features:[first,branch,...devices],lines:[],connections:links,ink:[{...p(1,1),id:first.id,service:'Eau froide',code:'CW',target:p(5,10)}]};
    const rows=neighbours(a,a.features,first,'fr').filter(t=>t.item.kind==='equipment');
    expect(rows).toHaveLength(31);
    expect(distinctLegs([rows[0],rows[0]])[1].via).toEqual([]);
    expect(rows[0].via).toHaveLength(1);
  });
});

describe('matching a size note outside the pipe',()=>{
  it('accepts distinct parallel notes and rejects a tie',()=>{
    const offsets=[tag(71,27,'1/2" CW'),tag(71,62,'1/2" HW'),tag(71,45,'1/2" HW')];
    const q=test([[20,35,155,35],[20,55,155,55]],offsets);
    expect(q?.runs.map(r=>r.tags?.map(m=>m.code))).toEqual([['CW'],['HW']]);
    expect(q?.runs.map(r=>r.tags?.[0].target?.y)).toEqual([35,55]);
  });
  it('does not use a return annotation to feed an unlabelled fixture branch',()=>{
    const q=test([[20,35,155,35],[20,55,155,55],[100,55,100,100]],
      [tag(71,27,'1/2" CW'),tag(71,62,'1/2" HWR')]);
    expect(q?.runs).toHaveLength(2);
    expect(q?.runs.every(s=>s.a.y===s.b.y)).toBe(true);
  });
});
