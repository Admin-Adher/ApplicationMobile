import { describe, expect, it } from 'vitest';
import { refineWallJoints } from '../vercel-app/app/web/plan-reserve-workspace/volume-joins';
import type { WallTrace } from '../vercel-app/app/web/plan-reserve-workspace/volume-walls';

// Synthetic 1,600 × 900 sheet. Values in the fixtures are raster pixels.
const at=(x:number,y:number)=>({x:x/16,y:y/9});
const wall=(x:number,y:number,u:number,v:number):WallTrace=>({a:at(x,y),b:at(u,v)});
const clean=(walls:WallTrace[])=>refineWallJoints(walls,1600,900);
describe('Architectural wall joints',()=>{
  it('joins a reciprocal corner and trims backward-facing overshoot without changing input',()=>{
    const walls=[wall(80,100,198,100),wall(200,340,200,102)];
    const copy=JSON.stringify(walls);
    const result=clean(walls);
    expect(result[0].b).toEqual(at(200,100));
    expect(result[1].b).toEqual(result[0].b);
    expect(JSON.stringify(walls)).toBe(copy);
    expect(clean(result)).toEqual(result);
    expect(clean([wall(202,100,80,100),walls[1]])[0].a).toEqual(at(200,100));
  });
  it('finishes a short T joint on its own axis while retaining the crossbar',()=>{
    const crossbar=wall(200,180,750,180);
    const result=clean([crossbar,wall(425,177,425,40)]);
    expect(result).toEqual([crossbar,wall(425,180,425,40)]);
  });
  it('aligns a rotated pair using actual raster dimensions',()=>{
    const corner=[wall(240,307,398.4,425.8),wall(398.8,428.6,340,507)];
    const result=clean(corner);
    expect(result[0].b.x).toBeCloseTo(400/16);
    expect(result[0].b.y).toBeCloseTo(427/9);
    expect(result[0].b).toEqual(result[1].a);
  });
  it('preserves doors, small facing gaps, staggered walls and nonperpendicular near misses',()=>{
    const openings=[
      [wall(40,100,304,100),wall(325,100,450,100)],
      [wall(40,100,304,100),wall(305,100,450,100)],
      [wall(40,100,304,100),wall(309,102,309,288)],
      [wall(40,100,304,100),wall(305,101,428,134)],
      [wall(40,100,304,100),wall(280,102,430,102)],
    ];
    for (const lines of openings) expect(clean(lines)).toEqual(lines);
  });
  it('never closes two opposite tips onto the same crossing wall',()=>{
    const runs=[wall(75,200,199,200),wall(201,200,310,200),wall(200,155,200,244)];
    expect(clean(runs)).toEqual(runs);
    expect(clean([runs[0],{a:runs[1].b,b:runs[1].a},runs[2]])[0]).toEqual(runs[0]);
  });
  it('keeps ambiguity unresolved near two plausible target walls',()=>{
    const runs=[wall(80,250,198,250),wall(197,100,197,380),wall(201,132,201,420)];
    expect(clean(runs)).toEqual(runs);
  });
  it('removes a reversed near-duplicate while preserving both sides of a service duct',()=>{
    const main=wall(105,225,918,225),other=wall(105,233,918,233);
    expect(clean([wall(912,226.5,121,226),main,other])).toEqual([main,other]);
    expect(clean([main,{a:main.b,b:main.a}])).toEqual([main]);
  });
  it('checks page bounds and avoids bridging tiny traces',()=>{
    const runs=[wall(150,0,150,3),wall(140,5,220,5)];
    expect(clean(runs)).toEqual(runs);
    expect(clean([wall(-1,20,45,20),wall(31,35,31,35),wall(25,11,NaN,21)])).toEqual([]);
    expect(clean([])).toEqual([]);
  });
});
