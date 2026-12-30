import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'vitest';
import type { MemoryRequest, PlanAnalysis, PlanFeature, PlanScope } from '../lib/copilot/plan-intelligence';
import { initialReviews, withInitialReviews } from '../lib/copilot/plan-initial-reviews';
import { usePlanTools } from '../lib/copilot/usePlanTools';

const scope: PlanScope = {projectId:'project', planId:'sheet', assetId:'asset', page:1, lang:'fr'};
const printed: PlanFeature = {id:'item', label:'Printed', kind:'note', x:10, y:20};
const corrected = {...printed, label:'Edited'};
const memory = {version:1, revisions:[{action:'correct' as const, feature:corrected}]};

// Run the hook with manual reloads and explicit render boundaries. Count
// accesses to the actual geometry, including the first frame before the read.
function mount(request: MemoryRequest) {
  let stored: unknown;
  let reads = 0;
  const analysis: PlanAnalysis = {
    width:100, height:50, lines:[],
    get features() { reads++; return [printed]; },
  };
  const hooks: Parameters<typeof usePlanTools>[4] = {
    useState<T>(initial:T): [T,(next:T|((prev:T)=>T))=>void] {
      const current = () => (stored ?? initial) as T;
      return [current(), next => {
        stored = typeof next === 'function' ? (next as (prev:T)=>T)(current()) : next;
      }];
    },
    useRef: current => ({current}),
    useMemo: create => create(),
    useCallback: fn => fn,
    useEffect: () => {},
  };
  return {
    reads: () => reads,
    render: (target = scope) => usePlanTools(target, analysis, [], request, hooks, 'comparison'),
  };
}

it('indexes the second drawing once with its own reviews and drops them on a scope change', async () => {
  const first = initialReviews('owner',scope,{...scope,owner:'owner',memory});
  let extra = 0;
  const sheet = mount(withInitialReviews('owner',first,async () => { extra++; return memory; }));
  const initial = sheet.render();
  assert.equal(initial.ready,false);
  initial.reload();
  assert.equal(sheet.render().busy,true);
  assert.equal(sheet.reads(),0);
  await Promise.resolve();
  const reviewed = sheet.render();
  assert.equal(reviewed.ready,true);
  assert.deepEqual(reviewed.features,[{...corrected,confirmed:true,pins:[]}]);
  assert.equal(sheet.reads(),1);
  assert.equal(extra,0);
  const next = sheet.render({...scope,assetId:'other'});
  assert.equal(next.ready,false);
  assert.deepEqual(next.features,[]);
});

it('preserves the error and raw drawing hints until a successful review retry', async () => {
  let n = 0;
  const sheet = mount(async () => { if (!n++) throw Error('NETWORK'); return memory; });
  sheet.render().reload();
  await Promise.resolve();
  const failed = sheet.render();
  assert.equal(failed.ready,false);
  assert.equal(failed.error,'NETWORK');
  assert.deepEqual(failed.features,[{...printed,pins:[]}]);
  failed.reload();
  assert.equal(sheet.render().ready,false);
  await Promise.resolve();
  const retried = sheet.render();
  assert.equal(retried.ready,true);
  assert.equal(retried.error,undefined);
  assert.deepEqual(retried.features,[{...corrected,confirmed:true,pins:[]}]);
});

it('shows only a spinner before B and waits for both reviewed pages before a difference', () => {
  const tools = readFileSync(resolve(import.meta.dirname,'../components/copilot/MobilePlanTools.tsx'),'utf8');
  assert.ok(tools.includes('ListHeaderComponent={!second ? <ActivityIndicator'));
  assert.ok(tools.includes("{view('A', preview)}{view('B', second)}"));
  assert.ok(tools.includes('second && tools.ready && right.ready'));
  assert.ok(tools.includes('if (!controller.signal.aborted) setSecond(result);'));
});
