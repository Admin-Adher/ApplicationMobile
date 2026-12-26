import { describe, it } from 'vitest';
import { strict as assert } from 'node:assert';
import { comparisonRows, featureCounts, featureGroup, planListWindow } from '../lib/copilot/planListWindow';
import type { PlanFeature } from '../lib/copilot/plan-intelligence';

const point = (id: string, extra?: Partial<PlanFeature>): PlanFeature => ({
  id, x:1, y:2, kind:'room', label:'office', ...extra,
});
const labels = { moved: 'Position', removed: 'A', added: 'B' };

describe('Plan lists during a live read', () => {
  it('counts every item once and keeps zone and grid precedence', () => {
    const rows = [
      point('a'), point('b'), point('c', {axis:true,kind:'symbol'}),
      point('d', {axis:true,kind:'symbol',candidate:true}), point('e',{candidate:true}),
      point('f',{kind:'note'}),
    ];
    assert.deepEqual(rows.map(featureGroup), ['room','room','axis','zone','zone','note']);
    assert.deepEqual([...featureCounts(rows)], [['room',2],['axis',1],['zone',2],['note',1]]);
    assert.equal(featureCounts([]).size, 0);
  });

  it('keeps the order, labels and exact objects for both drawings', () => {
    const from = point('move');
    const to = point('move',{x:3});
    const left = point('same');
    const right = point('same',{kind:'note'});
    const diff = {moved:[{from,to}], removed:[left], added:[right], common:4};
    assert.deepEqual(comparisonRows(undefined,false,labels), []);
    assert.deepEqual(comparisonRows(diff,true,labels), []);
    const rows = comparisonRows(diff,false,labels);
    assert.deepEqual(rows, [
      {key:'moved', title:'Position · 1'}, {key:'m:move', from,to},
      {key:'removed',title:'A · 1'}, {key:'a:same',side:'A',item:left},
      {key:'added',title:'B · 1'}, {key:'b:same',side:'B',item:right},
    ]);
    const pair = rows[1]!;
    assert('from' in pair && pair.from===from && pair.to===to);
  });

  it('limits only the native window, keeping the very last difference reachable', () => {
    const added = Array.from({length:500}, (_,i) => point(String(i)));
    const full = comparisonRows({common:0,moved:[],removed:[],added},false,labels);
    assert.equal(full.length, 503);
    assert.equal(full[502]?.key,'b:499');
    assert.equal(planListWindow.windowSize,3);
    assert.equal(planListWindow.maxToRenderPerBatch,4);
    assert.equal(planListWindow.initialNumToRender,4);
  });
});
