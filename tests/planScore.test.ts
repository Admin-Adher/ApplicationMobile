import {describe,it,expect} from 'vitest';
import {contourScore} from '../lib/copilot/plan-region-weights';
import {regionInputs} from '../lib/copilot/plan-region';
import {suggestZones,forQuestion,locateWithPins,type PlanAnalysis,type Interior,type PlanMemory} from '../lib/copilot/plan-intelligence';

const poly=[{x:10,y:15},{x:20,y:15},{x:20,y:25},{x:10,y:25}];
const mark:Interior={x:15,y:20,clue:'bed'};
const scored:Interior={...mark,polygon:poly,supplement:true};
const empty:PlanMemory={version:0,revisions:[]};
const doc:PlanAnalysis={width:500,height:500,features:[],lines:[],zones:[],interiors:[mark,scored]};
const suggest=(a:PlanAnalysis,mem=empty)=>suggestZones(a,mem,[],[],'fr');

describe('Local outline scoring and review',()=>{
  it('rejects invalid measurements and uses no text or page identifiers',()=>{
    const sheet={width:500,height:500,pixels:new Uint32Array(500*500).fill(0xffffffff)};
    const t={poly,area:2500,x:10,y:15,u:20,v:25,score:.8,votes:2};
    const x=regionInputs(sheet,t,[t],[])!;
    expect(x.length).toBe(68);
    expect(contourScore(x)).toBeLessThan(.8);
    expect(contourScore(x.slice(1))).toBe(0);
    expect(contourScore([NaN,...x.slice(1)])).toBe(0);
  });
  it('upgrades only its own matching marker and keeps manual rejections',()=>{
    const [area]=suggest(doc);
    expect(suggest(doc)).toEqual([expect.objectContaining({polygon:poly,candidate:true,inferred:true})]);
    const rejected:PlanMemory={version:1,revisions:[{action:'reject',feature:area}]};
    expect(suggest(doc,rejected)).toEqual(suggest({...doc,interiors:[mark]},rejected));
    expect(suggest({...doc,interiors:[mark,{...scored,clue:'bath'}]})).toEqual(suggest({...doc,interiors:[mark]}));
    expect(suggest({...doc,interiors:[mark,scored,scored]})).toHaveLength(1);
    expect(suggestZones(doc,empty,[{...area,id:'printed',candidate:undefined}],[],'fr')).toHaveLength(0);
  });
  it('treats a proposed terrace as local inference and never assigns a pin',()=>{
    const a:PlanAnalysis={...doc,interiors:[{...scored,clue:'closed',terrace:true}]};
    const pin={number:1,status:'open',title:'QA',x:15,y:20};
    const placed=locateWithPins(a,empty,[pin]);
    expect(placed.pinRooms[0].room).toBeUndefined();
    const ids=new Set<string>();
    for(const lang of ['fr','es','en'] as const){
      const [area]=suggestZones(a,empty,placed.features,[pin],lang);
      expect(area).toMatchObject({inferred:true,candidate:true,pins:[1]});
      expect(area.label).toMatch(/Terra[szc]/);
      ids.add(area.id);
    }
    expect(ids.size).toBe(1);
    expect(forQuestion(a)).not.toHaveProperty('interiors');
  });
});
