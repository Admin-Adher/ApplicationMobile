import {describe,it,expect} from 'vitest';
import {addTechnicalFeatures,technicalRuns} from '../lib/copilot/plan-technical-network';
import type { PlanFeature } from '../lib/copilot/plan-intelligence';

const page={width:1400,height:950};
function line(x:number,y:number,u:number,v:number,layer='water'){
  return {a:{x,y},b:{x:u,y:v},layer,label:layer};
}
describe('Layered network geometry',()=>{
  it('joins same-service bends while leaving projected crossings and branches separate',()=>{
    const s=line(10,30,30,30);
    expect(technicalRuns(page,[s,line(30,40,30,30),line(30,30,10,30)])[0].polygon)
      .toEqual([s.a,s.b,{x:30,y:40}]);
    expect(technicalRuns(page,[s,line(20,25,20,35)])).toHaveLength(2);
    expect(technicalRuns(page,[s,line(30,30,40,30,'power')])).toHaveLength(2);
    expect(technicalRuns(page,[s,line(30,30,30,60),line(30,30,50,30)])).toHaveLength(3);
  });
  it('rejects breaks, symbols, closed frames and out-of-page coordinates',()=>{
    const s=line(10,30,30,30);
    expect(technicalRuns(page,[s,line(30.0002,30,40,30)])).toHaveLength(1);
    expect(technicalRuns(page,[s,line(30.002,30,40,30)])).toHaveLength(2);
    expect(technicalRuns(page,[s,line(30,30,30,60),line(30,60,10,60),line(10,60,10,30)])).toEqual([]);
    expect(technicalRuns(page,[line(1,1,1,1.05),line(-1,20,0,20),line(NaN,1,2,2)])).toEqual([]);
  });
  it('keeps links unique, finite and within the feature budget',()=>{
    const f:PlanFeature[]=[];
    const data=technicalRuns(page,[line(10,10,30,10),line(20,5,20,15,'power')]);
    expect(addTechnicalFeatures(f,data,30)).toBe(true);
    expect(f).toHaveLength(0);
    expect(addTechnicalFeatures(f,[...data,...data],4096)).toBe(false);
    expect(new Set(f.map(t=>t.id)).size).toBe(2);
    const long=technicalRuns(page,Array.from({length:220},(_,i)=>line(i*.25,1,(i+1)*.25,1)));
    expect(long).toHaveLength(2);
    expect(long.every(t=>t.polygon.length<=128)).toBe(true);
    expect(long[0].polygon.at(-1)).toEqual(long[1].polygon[0]);
  });
});
