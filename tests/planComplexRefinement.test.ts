import {describe,expect,it} from 'vitest';
import {accessScore} from '../lib/copilot/plan-interiors';
import {suggestZones,locateWithPins,forQuestion,withLocalAreas,type Interior,type PlanAnalysis,type PlanMemory} from '../lib/copilot/plan-intelligence';

const box=(x:number,y:number,w:number,h:number)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
const partial:Interior={x:22,y:22,clue:'wc',polygon:box(20,20,4,4)};
const complete:Interior={x:23,y:22,clue:'wc',polygon:box(20,20,7,4),supplement:true};
const empty:PlanMemory={version:0,revisions:[]};
const sheet=(...interiors:Interior[]):PlanAnalysis=>({width:200,height:160,features:[],lines:[],interiors});
function review(a:PlanAnalysis,memory=empty){
  const {features}=locateWithPins(a,memory,[]);
  return suggestZones(a,memory,features,[],'fr');
}

describe('Dense plan review',()=>{
  it('requires a door, wall support, independent passes and agreement of both scores',()=>{
    const v=Array<number>(68).fill(0);
    v[51]=1;v[54]=.98;v[55]=3;
    expect(accessScore(v,.7)).toBeGreaterThan(0);
    for(const [index,value] of [[51,0],[52,1],[54,.6],[55,1],[4,Number.NaN],[3,5]]){
      const changed=v.slice();changed[index]=value;
      expect(accessScore(changed,.7)).toBe(0);
    }
    expect(accessScore(v,.6)).toBe(0);
    expect(accessScore(v,.81)).toBe(0);
    expect(accessScore(v.slice(0,66),.7)).toBe(0);
  });

  it('prefers a unique corroborating envelope without changing raw observations or pin assignments',()=>{
    for(const clue of ['wc','lobby','beds'] as const){
      const a=sheet({...partial,clue},{...complete,clue});
      const before=JSON.stringify(a);
      const pins=[{number:8,x:26.3,y:21.5,title:'Check',status:'open' as const}];
      const {features,pinRooms}=locateWithPins(a,empty,pins);
      const zones=suggestZones(a,empty,features,pins,'fr');
      expect(zones).toHaveLength(1);
      expect(zones[0]).toMatchObject({candidate:true,polygon:complete.polygon});
      expect(withLocalAreas(pinRooms,zones)[0].room).toBeUndefined();
      expect(forQuestion(a)).not.toHaveProperty('interiors');
      expect(JSON.stringify(a)).toBe(before);
    }
  });

  it('keeps neighbouring evidence and does not expand ambiguous, unrelated or scan-only areas',()=>{
    const neighbor:Interior={x:26,y:22,clue:'door',polygon:box(25,21,2,2)};
    for(const a of [
      sheet(partial,complete,neighbor),sheet(partial,complete,{...complete,x:22.5}),
      sheet(partial,{...complete,clue:'lobby'}),sheet(partial,{...complete,polygon:box(18,16,10,9)}),
      sheet({...partial,clue:'closed'},{...complete,clue:'closed'}),
      sheet(partial,{...complete,polygon:box(22,20,7,4)}),
    ])expect(review(a)[0].polygon).toEqual(partial.polygon);
    expect(review(sheet(partial,complete,neighbor))).toHaveLength(2);
  });

  it('respects approval or dismissal of either the old fragment or the complete proposal',()=>{
    for(const feature of [review(sheet(partial))[0],review(sheet(complete))[0]]){
      for(const action of ['reject','confirm'] as const){
        const memory:PlanMemory={version:1,revisions:[{action,feature:{...feature,candidate:undefined}}]};
        expect(review(sheet(partial,complete),memory)).toEqual([]);
      }
    }
  });
});
