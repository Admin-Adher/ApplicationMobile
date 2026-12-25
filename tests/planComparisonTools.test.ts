import { describe, expect, it, vi } from 'vitest';
import { comparisonFeatures, comparePlans, locateWithPins, type PlanAnalysis, type PlanFeature,
  type PlanMemory, type PlanScope } from '../lib/copilot/plan-intelligence';
import { initialReviews, withInitialReviews } from '../lib/copilot/plan-initial-reviews';
import { usePlanTools } from '../lib/copilot/usePlanTools';

const polygon=[{x:1,y:1},{x:8,y:1},{x:8,y:8},{x:1,y:8}];
const room:PlanFeature={id:'a',kind:'room',label:'Hall',x:4,y:4,polygon};
const axis:PlanFeature={id:'b',kind:'symbol',label:'1',x:1,y:8,axis:true};
const device:PlanFeature={id:'c',kind:'equipment',label:'Lamp',x:5,y:5};
const removed:PlanFeature={...device,id:'d',label:'Fan'};
const base:PlanAnalysis={width:100,height:100,features:[room,axis,device,removed],lines:[]};
const fixed=polygon.map(p=>({...p,x:p.x+.1}));
const memory:PlanMemory={
  version:4,metersPerWidth:120,
  references:[
    {...room,originalPolygon:polygon,polygon:fixed},
    {...device,id:'ref',label:'Switch',reference:'detail'},
    {...room,id:'unapproved',candidate:true},
  ],
  revisions:[
    {action:'correct',feature:{...device,x:12}},
    {action:'reject',feature:removed},
    {action:'correct',feature:{id:'b',kind:'symbol',label:'2',x:1,y:8}},
  ],
};
const pins=[{id:'p',number:1,x:4,y:4,status:'open',title:'Inspection'}];

describe('Comparison sheet geometry',()=>{
  it('keeps the same approved shapes, moves and grid exclusions as the full reader',()=>{
    const full=locateWithPins(base,memory,pins).features;
    const fast=comparisonFeatures(base,memory);
    expect(full[0].pins).toEqual([1]);
    expect(fast[0].pins).toEqual([]);
    expect(fast[0].polygon).toEqual(fixed);
    expect(fast[1]).toMatchObject({label:'2',axis:true});
    expect(fast.map(f=>f.id)).toEqual(['a','b','c','ref']);
    const changes=(items:PlanFeature[])=>{
      const {added,removed,moved,common}=comparePlans(base.features,items);
      return {added:added.map(f=>f.id),removed:removed.map(f=>f.id),
        moved:moved.map(({from,to})=>[from.id,to.id,to.x]),common};
    };
    expect(changes(fast)).toEqual(changes(full));
    expect(changes(fast)).toEqual({added:['ref'],removed:['d'],moved:[['c','c',12]],common:1});
  });

  it('uses the single authorized review response without reading local zones or pin coordinates',async()=>{
    const scope:PlanScope={projectId:'s',planId:'b',assetId:'asset',page:1,lang:'fr'};
    const initial=initialReviews('owner',scope,{...scope,owner:'owner',memory});
    const later=vi.fn(async()=>({version:0,revisions:[]}));
    const request=withInitialReviews('owner',initial,later);
    // Render once to trigger the initial request, then read the settled state.
    let value:unknown,started=false;
    const hooks:Parameters<typeof usePlanTools>[4]={
      useState<T>(first:T):[T,(next:T|((prev:T)=>T))=>void]{
        const previous=()=>(value??first) as T;
        const set=(next:T|((prev:T)=>T))=>{
          value=typeof next==='function'?(next as (prev:T)=>T)(previous()):next;
        };
        return [previous(),set];
      },
      useRef:current=>({current}),useMemo:create=>create(),useCallback:callback=>callback,
      useEffect(setup){if(!started){started=true;setup();}},
    };
    const sheet:PlanAnalysis={...base,get interiors():never{throw Error('unused zones');}};
    const unavailable=[{...pins[0],get page():never{throw Error('unused pins');}}];
    const render=()=>usePlanTools(scope,sheet,unavailable,request,hooks,'comparison');
    render();
    await Promise.resolve();
    const ready=render();
    expect(ready.ready).toBe(true);
    expect(ready.features).toEqual(comparisonFeatures(base,memory));
    expect(ready.suggestions).toEqual([]);
    expect(ready.pinRooms).toEqual([]);
    expect(later).not.toHaveBeenCalled();
  });
});
