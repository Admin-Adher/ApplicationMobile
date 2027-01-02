import {describe,expect,it} from 'vitest';
import {entryPair,entryFaces} from '../vercel-app/app/web/plan-reserve-workspace/volume-entry-steps';

const P=(x:number,y:number)=>({x:40+y/20,y:60-x/20});
const strokes=(x:number,y:number)=>y>=29&&y<=71&&(Math.abs(x+8)<.2||Math.abs(x+16)<.2);
const ink=(x:number,y:number)=>strokes(x,y)||
  (x>=-16&&x<=0&&(Math.abs(y-29)<.2||Math.abs(y-71)<.2));
const q=[{x:2,y:3},{x:52,y:3},{x:52,y:23},{x:2,y:23}];
describe('short side approach',()=>{
  it('fits a capped pair in the local orientation',()=>{
    expect(entryPair({P,ink},29,71)).toEqual([P(0,29),P(0,71),P(-16,71),P(-16,29)]);
  });
  it('requires both end returns and both strokes',()=>{
    expect(entryPair({P,ink:strokes},29,71)).toBe(undefined);
    expect(entryPair({P,ink:(x,y)=>y<70&&ink(x,y)},29,71)).toBe(undefined);
    expect(entryPair({P,ink:(x,y)=>x>-15&&ink(x,y)},29,71)).toBe(undefined);
  });
  it('rejects fills, grid lines, off-sheet shapes and unsupported spans',()=>{
    expect(entryPair({P,ink:()=>true},29,71)).toBe(undefined);
    expect(entryPair({P,ink:(x,y)=>ink(x,y)||strokes(x,40)},29,71)).toBe(undefined);
    expect(entryPair({P:(x,y)=>({x:x+2,y}),ink},29,71)).toBe(undefined);
    expect(entryPair({P,ink},29,130)).toBe(undefined);
  });
  it('keeps the first top at the threshold and projects two equal drops',()=>{
    const faces=entryFaces(q,100,Math.PI/3);
    const tops=faces.filter(f=>f.kind==='tread'),fronts=faces.filter(f=>f.kind==='riser');
    expect(tops.length).toBe(2);
    expect(fronts.length).toBe(2);
    expect(tops[0].points[0]).toEqual(q[0]);
    expect(tops[1].points[0].y).toBeCloseTo(21.5);
    expect(fronts[0].points[2]).toEqual(tops[1].points[0]);
    expect(fronts[1].points[2].y).toBeCloseTo(40);
  });
  it('hides rear faces when the entrance faces away and skips invalid inputs',()=>{
    const away=entryFaces(q.map(p=>({x:p.x,y:-p.y})),100,.5);
    expect(away.filter(f=>f.kind==='riser').length).toBe(0);
    expect(away.filter(f=>f.kind==='tread').length).toBe(2);
    expect(entryFaces([],100,.5)).toEqual([]);
    expect(entryFaces(q,0,.5)).toEqual([]);
  });
});
