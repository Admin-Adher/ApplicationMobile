import {describe,expect,it} from 'vitest';
import {codedOutlineScore} from '../lib/copilot/plan-interiors';
import {forQuestion,locateWithPins,suggestZones,withLocalAreas,type PlanAnalysis,type PlanFeature,type PlanMemory} from '../lib/copilot/plan-intelligence';

const point:PlanFeature={kind:'room',label:'Office D-15',id:'anchor',x:25,y:25};
const polygon=[{x:20,y:20},{x:30,y:20},{x:30,y:30},{x:20,y:30}];
const analysis:PlanAnalysis={width:400,height:300,lines:[],features:[point],codedOutlines:[{source:point.id,polygon}]};
const empty:PlanMemory={version:0,revisions:[]};
const pins=[{id:'p',number:1,x:25,y:25,title:'Review',status:'open' as const}];
function check(plan:PlanAnalysis=analysis,memory=empty){
  const {features,pinRooms}=locateWithPins(plan,memory,pins);
  const suggestions=suggestZones(plan,memory,features,pins,'fr');
  expect(withLocalAreas(pinRooms,suggestions)).toEqual(pinRooms);
  return suggestions;
}

describe('Coded room outline review',()=>{
  it('requires supported walls and an inset point even with a strong shape score',()=>{
    const t={x:20,y:20,u:30,v:30,score:.95,votes:3,area:100,poly:polygon};
    const values=Array<number>(68).fill(.9);
    expect(codedOutlineScore(t,values,.85,point)).toBeGreaterThan(1);
    expect(codedOutlineScore(t,values,.85,{x:20.1,y:25})).toBe(0);
    expect(codedOutlineScore({...t,score:.65},values,.85,point)).toBe(0);
    expect(codedOutlineScore(t,values,NaN,point)).toBe(0);
    expect(codedOutlineScore(t,[],.85,point)).toBe(0);
  });
  it('offers one local review, keeping the anchor and questions intact',()=>{
    const proposal=check();
    expect(proposal).toHaveLength(1);
    expect(proposal[0]).toMatchObject({label:'Contour à vérifier · Office D-15',candidate:true,polygon,pins:[]});
    expect(point.polygon).toBeUndefined();
    expect(forQuestion(analysis)?.codedOutlines).toBeUndefined();
    expect(check({...analysis,codedOutlines:[...analysis.codedOutlines!,...analysis.codedOutlines!]})).toEqual(proposal);
  });
  it('respects manual decisions, neighbouring contours and other printed points',()=>{
    const [proposal]=check();
    for(const feature of [point,proposal,{...proposal,id:'old'}]){
      for(const action of ['reject','confirm','correct'] as const){
        expect(check(analysis,{...empty,revisions:[{action,feature}]})).toEqual([]);
      }
    }
    for(const edit of [{polygon},{confirmed:true},{candidate:true as const},{reference:'other'},
      {originalPoint:point},{label:'Office'},{x:40}]){
      expect(check({...analysis,features:[{...point,...edit}]})).toEqual([]);
    }
    expect(check({...analysis,features:[point,{...point,id:'other'}]})).toEqual([]);
    expect(check(analysis,{...empty,references:[{...point,polygon,id:'other',reference:'plan'}]})).toEqual([]);
  });
});
