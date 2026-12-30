import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { comparisonRead } from '../lib/copilot/comparison-read';

it('starts on selection, joins the commit, and cancels displaced comparison reads',()=>{
  const runs:{signal:AbortSignal;live:()=>boolean}[]=[];
  const job=comparisonRead((choice:{id:string},c,live)=>runs.push({signal:c.signal,live}));
  const selected={id:'a'};
  job.begin(selected);
  assert.equal(runs.length,1);
  job.begin(selected);
  assert.equal(runs.length,1);
  job.begin({id:'b'});
  assert.equal(runs[0].live(),false);
  assert.equal(runs[0].signal.aborted,true);
  assert.equal(runs[1].live(),true);
  job.cancel();
  assert.equal(runs[1].signal.aborted,true);
  assert.equal(runs[1].live(),false);
});

it('does not swallow the reader deadline and creates a fresh request on retry or reconnect',()=>{
  const runs:{controller:AbortController;live:()=>boolean}[]=[];
  const job=comparisonRead((choice:{page:number},controller,live)=>runs.push({controller,live}));
  const first={page:1};
  job.begin(first);
  runs[0].controller.abort();
  assert.equal(runs[0].live(),true);
  const retry={...first};
  job.begin(retry);
  assert.equal(runs[0].live(),false);
  assert.equal(runs[1].live(),true);
  job.cancel();
  job.begin(retry);
  assert.equal(runs.length,3);
  assert.equal(runs[2].controller.signal.aborted,false);
});
