import { describe, expect, it } from 'vitest';
import { moveDraft, onPage, pagePosition, reviewFeature, searchText, type DraftFeature } from '../vercel-app/app/web/copilot/plan-layer';
import { locate, type LocatedFeature, type PlanAnalysis } from '../lib/copilot/plan-intelligence';

const page:PlanAnalysis = {width:800,height:400,features:[],lines:[]};
const initial:DraftFeature = {action:'add',placed:false,tracing:true,feature:{id:'f',kind:'room',label:' Chambre ',x:50,y:50}};
const rectangle = [{x:20,y:10},{x:40,y:10},{x:40,y:40},{x:20,y:40}];

describe('Lecture du plan sur le web', () => {
  it('projette sur la page après zoom et défilement sans rabattre une touche extérieure sur un bord', () => {
    const frame = {width:1200,height:800,left:-210,top:-120};
    expect(pagePosition(frame,90,280)).toEqual({x:25,y:50});
    expect(pagePosition(frame,990,680)).toEqual({x:100,y:100});
    expect(pagePosition(frame,991,680)).toBeUndefined();
    expect(pagePosition({...frame,width:0},0,0)).toBeUndefined();
    expect(onPage({x:NaN,y:35})).toBe(false);
  });

  it('permet le tracé d’une pièce et y rattache uniquement les réserves intérieures', () => {
    const first = rectangle.slice(0,2).reduce(moveDraft,initial);
    expect(first.placed).toBe(false);
    const draft = rectangle.reduce(moveDraft,initial);
    expect(draft.placed).toBe(true);
    expect(draft.feature).toMatchObject({x:30,y:25,polygon:rectangle});
    const pins = [30,60].map((x,i) => ({x,y:25,number:i+1,title:'test',status:'open'}));
    const [item] = locate(page,{version:1,metersPerWidth:20,revisions:[{action:'add',feature:draft.feature}]},pins);
    expect(item.area).toBeCloseTo(12);
    expect(item.length).toBeCloseTo(14);
    expect(item.pins).toEqual([1]);
  });

  it('garde le réseau ouvert et limite le nombre de points transmis', () => {
    const network:DraftFeature = {...initial,feature:{...initial.feature,kind:'network'}};
    expect(rectangle.slice(0,2).reduce(moveDraft,network).placed).toBe(true);
    const draft = rectangle.reduce(moveDraft,network);
    const [item] = locate(page,{version:1,metersPerWidth:20,revisions:[{action:'add',feature:draft.feature}]},[]);
    expect(item.length).toBeCloseTo(11);
    expect(item.area).toBeUndefined();
    const full = Array.from({length:130},(_,i) => rectangle[i%4]).reduce(moveDraft,network);
    expect(full.feature.polygon).toHaveLength(128);
  });

  it('ne transmet ni réserves, ni mesures, ni validation anticipée dans une correction', () => {
    const feature:LocatedFeature = {...initial.feature,polygon:rectangle,pins:[9],confirmed:true,area:14,room:'Locaux'};
    const fixed = moveDraft({...initial,tracing:false,feature},{x:90,y:70});
    expect(reviewFeature(fixed.feature)).toEqual({id:'f',kind:'room',label:'Chambre',x:90,y:70});
    expect(moveDraft(fixed,{x:200,y:90})).toBe(fixed);
  });

  it('recherche un nom sans tenir compte des accents ou de la casse', () => {
    expect(searchText(' ÉQUIPEMENT ')).toBe('equipement');
  });
});
