import {describe,expect,it} from 'vitest';
import {pairedEdges} from '../lib/copilot/plan-paired';
import {pairedScore} from '../lib/copilot/plan-paired-weights';
const box=(x:number,y:number,w=10,h=6)=>({x,y,u:x+w,v:y+h,area:w*h,poly:[],votes:3,score:.9});
describe('Cross-render wall evidence',()=>{
  it('requires an overlapping rendering and detects splits',()=>{
    const a=box(7,3);
    const match=pairedEdges(a,[box(7,3)]);
    expect(match[0]).toBe(1);
    expect(pairedEdges(a,[box(80,40)])[0]).toBe(0);
    const halves=pairedEdges(a,[box(7,3,5),box(12,3,5)]);
    expect(halves[0]).toBeLessThan(1);
    expect(halves[9]).toBe(1);
    expect(halves).toEqual(pairedEdges(box(30,40),[box(30,40,5),box(35,40,5)]));
  });
  it('rejects invalid and incomplete profiles',()=>{
    expect(pairedEdges(box(7,3,0),[])).toEqual([]);
    expect(pairedScore(Array(104).fill(0))).toBe(0);
    expect(pairedScore(Array(105).fill(NaN))).toBe(0);
    const score=pairedScore(Array(105).fill(.25));
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThan(1);
  });
});
