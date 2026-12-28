import {describe,expect,it} from 'vitest';
import {roomAlignment,type DrawingEvidence,type FloorEvidence} from '../vercel-app/lib/copilot-bedroom-audit';
import type {Grid} from '../vercel-app/lib/copilot-grid';

const known=['51','53','54','55'];
const complete=[...known,'52'];
const level='L';
const floor=(building:string,labels=complete):FloorEvidence=>({building,level,labels,estimated:0});
const floors=[floor('A',known),floor('B'),floor('C')];
const grid=(offset=0):Grid=>({
  vertical:[['8',12],['9',28],['10',79+offset],['11',101],['12',143],['13',166]],
  horizontal:[['R',10],['S',26],['T',44],['U',59]],
});
const sheet=(building:string,labels=complete,id=building,offset=0):DrawingEvidence=>{
  const label=labels.length?'Layout':'Slab';
  return {building,level,label,labels,grid:grid(offset),source:{kind:'plan',label,id}};
};
const drawings=[sheet('A',[]),sheet('B'),sheet('C')];

describe('Evidence required for a conditional bedroom on a slab drawing',()=>{
  it('accepts a single gap with identical plans assigned to distinct buildings, counting each page once',()=>{
    const duplicate=sheet('B',[...complete].reverse());
    duplicate.source.page=1;
    const result=roomAlignment(floors,[...drawings,duplicate]);
    expect(result).toMatchObject({candidate:'52',building:'A',referenceBuildings:['B','C']});
    expect(result?.sources.map(s=>s.id)).toEqual(['A','B','C']);
    expect(roomAlignment(floors,[drawings[0],drawings[1],duplicate])).toBeUndefined();
  });

  it('does not cherry-pick agreeing plans when another full floor on that grid contradicts them',()=>{
    for(const labels of [known,[...complete,'56'],['71','72','73','74','75']]){
      const evidence=[...floors,floor('D',labels)];
      const plans=[...drawings,sheet('D',labels)];
      expect(roomAlignment(evidence,plans)).toBeUndefined();
      expect(roomAlignment(evidence,plans.reverse())).toBeUndefined();
    }
    expect(roomAlignment(floors,[...drawings,sheet('A',known,'own-layout')])).toBeUndefined();
    expect(roomAlignment(floors,[...drawings,sheet('B',[...known,'57'],'revision')])).toBeUndefined();
  });

  it('rejects conflicting grids for a participating floor, even when both fit the slab separately',()=>{
    for(const building of ['A','B']){
      const conflicting=sheet(building,building==='A'?[]:complete,'revision',5);
      expect(roomAlignment(floors,[conflicting,...drawings])).toBeUndefined();
      expect(roomAlignment(floors,[...drawings,conflicting])).toBeUndefined();
    }
    expect(roomAlignment(floors,[drawings[0],sheet('B',complete,'B',.24),sheet('C',complete,'C',-.24)])).toBeUndefined();
  });

  it('rejects a page reused as two assignments or with conflicting evidence',()=>{
    expect(roomAlignment(floors,[drawings[0],drawings[1],sheet('C',complete,'B')])).toBeUndefined();
    const otherPage=sheet('C',complete,'B');
    otherPage.source.page=2;
    expect(roomAlignment(floors,[drawings[0],drawings[1],otherPage])).toBeUndefined();
    expect(roomAlignment(floors,[drawings[0],drawings[1],sheet('C',complete,'A')])).toBeUndefined();
    expect(roomAlignment(floors,[...drawings,sheet('B',known)])).toBeUndefined();
    expect(roomAlignment(floors,[...drawings,sheet('B',complete,'B',.1)])).toBeUndefined();
  });

  it('does not let unrelated levels, unrelated grids or a single numbered detail veto the comparison',()=>{
    const other={...sheet('E',known),level:'Z'};
    const result=roomAlignment([...floors,floor('D',known),{...floor('E',known),level:'Z'}],
      [...drawings,other,sheet('D',known,'D',10),sheet('A',['51'],'detail')]);
    expect(result?.candidate).toBe('52');
  });
});
