import {expect, it} from 'vitest';
import type {PlanAnalysis,PlanFeature} from '../lib/copilot/plan-intelligence';
import {networkView} from '../lib/copilot/plan-trial-view';
import {neighbours} from '../lib/copilot/plan-connectivity';

it('keeps printed links but does not transfer rooms, excerpts or raster evidence to the trial',()=>{
  const pt={x:22,y:63};
  const item=(kind:PlanFeature['kind'],id:string):PlanFeature=>({...pt,id,label:id,kind});
  const sheet:PlanAnalysis={width:400,height:500,features:[item('network','cw'),item('equipment','f'),item('room','room')],
    lines:[[1,1,'ordinary page text']],zones:[[pt]],ink:[{...pt,id:'cw',code:'CW',service:'CW',target:pt}],
    connections:[{from:'cw',to:'f',path:[pt],type:'equipment'},{from:'cw',to:'other',type:'junction',path:[pt]}]};
  const copy=JSON.stringify(sheet);
  const review=networkView(sheet);
  expect(review.features.map(f=>f.id)).toEqual(['cw','f']);
  expect(review.lines).toEqual([]);
  expect(review.zones).toBeUndefined();
  expect(review.ink).toEqual(sheet.ink);
  expect(review.connections).toHaveLength(1);
  expect(neighbours(review,review.features,review.features[0],'fr')[0]?.item.id).toBe('f');
  expect(JSON.stringify(sheet)).toEqual(copy);
});
it('does not invent codes when a sheet has no known connection',()=>{
  const view=networkView({width:1,height:1,features:[],lines:[]});
  expect(view.ink).toBeUndefined();
  expect(view.connections).toBeUndefined();
});
