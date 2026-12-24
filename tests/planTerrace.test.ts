import { describe,expect,it } from 'vitest';
import { isTerrace } from '../lib/copilot/plan-terrace';
import type { Fixture } from '../lib/copilot/plan-fixtures';

const shape=[{x:27,y:16},{x:33,y:16},{x:33,y:20},{x:27,y:20}];
const marks:Fixture[]=Array.from({length:10},(_,i)=>({
  x:(i%5-2)*3+30,y:i<5?33:34,size:1,kind:i<5?'door':'wc',
}));

describe('Facade context for tentative terraces',()=>{
  it('uses neighborhood and wall orientation under rotation',()=>{
    expect(isTerrace(shape,marks,1)).toBe(true);
    const rotate=<T extends {x:number;y:number}>(p:T)=>({...p,x:80-p.y,y:p.x/2});
    expect(isTerrace(shape.map(rotate),marks.map(rotate),2)).toBe(true);
  });
  it('requires both anchors and abstains if they surround the room',()=>{
    for(const kind of ['door','wc'])expect(isTerrace(shape,marks.filter(f=>f.kind===kind),1)).toBe(false);
    expect(isTerrace(shape,marks.map((f,i)=>({...f,y:i%2?34:3})),1)).toBe(false);
  });
  it('refuses to override a fixture in the space',()=>{
    for(const kind of ['door','wc','bed','basin','bath'] as const)
      expect(isTerrace(shape,[...marks,{kind,x:30,y:18,size:1}],1)).toBe(false);
  });
});
