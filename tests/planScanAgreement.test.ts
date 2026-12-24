import {describe,expect,it} from 'vitest';
import {scanAgreementScore} from '../lib/copilot/plan-scan-agreement';
import {stableScanCell} from '../lib/copilot/plan-scan';

describe('Scan agreement across two renderings',()=>{
  const cell={x:1,y:1,u:41,v:19,poly:[],area:720,score:.91,votes:2};
  it('requires two well aligned candidates of credible size and at least three votes',()=>{
    expect(stableScanCell(cell,1e6,[.98,.85,1])).toBe(true);
    for(const input of [[.85,.85,1],[1,.68,2],[1,1,0],[1],[NaN,1,1]])
      expect(stableScanCell(cell,1e6,input)).toBe(false);
    for(const area of [0,20,600,8600,Infinity])
      expect(stableScanCell({...cell,area},1e6,[1,1,1])).toBe(false);
  });
  it('rejects invalid feature vectors and returns a finite score for a full profile',()=>{
    for(const profile of [[],Array(104).fill(1),Array(106).fill(1),Array(105).fill(NaN),Array(105).fill(Infinity)])
      expect(scanAgreementScore(profile)).toBe(0);
    const profile=Array(105).fill(.25);
    expect(scanAgreementScore(profile)).toBeGreaterThan(0);
    expect(scanAgreementScore(profile)).toBeLessThan(1);
  });
});
