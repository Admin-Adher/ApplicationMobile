import { describe,expect,it } from 'vitest';
import type { Candidate } from '../lib/copilot/plan-proposals';
import { partitionContext } from '../lib/copilot/plan-partition-context';
import { corroborated } from '../lib/copilot/plan-scan';
import { partitionScore } from '../lib/copilot/plan-partition-weights';

const room=(x:number,y:number):Candidate=>({
  x,y,u:x+6,v:y+4,area:4200,votes:3,score:.85,
  poly:[{x,y},{x:x+6,y},{x:x+6,y:y+4},{x,y:y+4}],
});

describe('Corroboration of partitions on a raster page',()=>{
  it('requires an agreement in both renderings and several stroke masks',()=>{
    const r=room(20,30),good=[.91,.8,2,1,1,1];
    expect(corroborated(r,2e6,good)).toBe(true);
    expect(corroborated(r,2e6,[.8,.8,5,1,1,1])).toBe(false);
    expect(corroborated(r,2e6,[.98,.9,1,1,1,1])).toBe(false);
    expect(corroborated(r,2e6,[])).toBe(false);
    for(const area of [0,400,20000,Infinity,NaN])expect(corroborated({...r,area},2e6,good)).toBe(false);
  });
  it('depends on relative shared walls, not drawing coordinates',()=>{
    const layout=(x:number,y:number)=>{
      const r=room(x,y);
      return partitionContext(r,[r,room(x,y-4),room(x,y+4),room(x+22,y)]);
    };
    expect(layout(25,25)).toEqual(layout(55,60));
    expect(layout(25,25)[3]).toBe(1);
    const r=room(25,25);
    expect(partitionContext(r,[r,room(31,29),room(19,21)])[0]).toBe(0);
    expect(partitionContext(r,[r,room(25,21)])[3]).toBe(0);
  });
  it('does not score a malformed vector',()=>{
    const tmp=Array(91).fill(0);
    for(const v of [[],[1,2],tmp.slice(1),tmp.concat(0),[NaN,...tmp.slice(1)],[...tmp.slice(1),Infinity]])
      expect(partitionScore(v)).toBe(0);
    expect(partitionScore(tmp)).toBeGreaterThanOrEqual(0);
    expect(partitionScore(tmp)).toBeLessThanOrEqual(1);
  });
});
