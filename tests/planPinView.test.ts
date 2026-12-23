import { expect, it } from 'vitest';
import { highlightsPin, pinsForPage, pinLabels, pinSize } from '../lib/copilot/planPinView';
import type { PlanPin } from '../lib/copilot/contracts';

function pin(number:number, page?:number, x=36, y=39): PlanPin {
  return { number, page, x, y, status:'open', title:'Example' };
}

it('keeps stable numbers and stacked pins, without assigning legacy pins to other pages', () => {
  const layer = { planPins:[pin(12),pin(8,2),pin(3,1),pin(5)] };
  expect(pinsForPage(layer,1,2).items.map(p => p.number)).toEqual([3,5,12]);
  expect(pinsForPage(layer,2,2).items.map(p => p.number)).toEqual([8]);
  expect(pinsForPage(layer,2,2).unpaged).toBe(true);
  expect(pinsForPage(layer,1,1).unpaged).toBe(false);
  expect(layer.planPins.map(p => p.number)).toEqual([12,8,3,5]);
});

it('preserves boundary coordinates, rejects invalid ones and respects absent or partial data', () => {
  expect(pinsForPage(undefined,1,1)).toEqual({items:[],closed:0,partial:false,unpaged:false});
  const layer = { planPinsPartial:true, planPins:[pin(1,1,0,100),pin(2,1,-1,50),pin(3,1,21,NaN),
    pin(4,1,51,101),pin(5,0),pin(0),pin(6,1,100,0)] };
  expect(pinsForPage(layer,1,1)).toEqual({items:[pin(1,1,0,100),pin(6,1,100,0)],closed:0,partial:true,unpaged:false});
  expect(pinsForPage({planPins:[pin(1),{...pin(2),status:'closed'}]},1,1).closed).toBe(1);
});

it('builds the suggested question only from the stable number, never from untrusted titles', () => {
  for (const lang of ['fr','es','en'] as const) {
    const labels = pinLabels(lang);
    expect(labels.question(137)).toMatch(/137$/);
    expect(labels.label(pin(137))).toContain('137');
    expect(labels.status({...pin(1),status:'constructor'})).toBe('');
    expect(labels.status(pin(1))).not.toBe('');
  }
});

it('distinguishes an orange highlight on an issue from an independent suggestion', () => {
  expect(highlightsPin({x:36,y:39}, [pin(5)])).toBe(true);
  expect(highlightsPin({x:36,y:38}, [pin(5)])).toBe(false);
  expect(highlightsPin({x:36,y:39}, [])).toBe(false);
  expect(pinSize(320,210,false)).toBeLessThan(pinSize(960,630,true));
});
