import {describe,it,expect} from 'vitest';
import {repeatedCell} from '../lib/copilot/plan-grid';

function grid(cols:number,rows:number){
  return Array.from({length:cols*rows},(_,i)=>{
    const x=16+(i%cols)*6,y=30+Math.floor(i/cols)*5;
    const u=x+5,v=y+4;
    return {x,y,u,v,poly:[{x,y},{x:u,y},{x:u,y:v},{x,y:v}]};
  });
}

describe('Repeated schedule cells',()=>{
  it('catches horizontal and vertical schedules, including the corners',()=>{
    for(const pool of [grid(3,2),grid(2,3),grid(4,4)]){
      expect(pool.every(t=>repeatedCell(t.poly,pool))).toBe(true);
    }
  });
  it('keeps a row of identical rooms and ignores duplicate passes over a small cluster',()=>{
    for(const pool of [grid(8,1),grid(1,8),[...grid(2,2),...grid(2,2)]]){
      expect(pool.some(t=>repeatedCell(t.poly,pool))).toBe(false);
    }
  });
});
