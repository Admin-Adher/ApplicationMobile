import {buildMagnet} from '../lib/plan-progress/editor/magnet-geometry.js';
import {test,expect} from 'vitest';
import {canClose,closedShape,guidesFor,isLoop,linkEnds} from '../lib/plan-progress/editor/magnet-tools.js';
import {aimPreview} from '../lib/plan-progress/editor/aim-geometry.js';
import {geometryProblem} from '../lib/plan-progress/editor/geometry.js';

const pts=[{x:1,y:2},{x:81,y:2},{x:81,y:62},{x:1,y:62}];
test('a duct adds the closing segment once while the polygon closes implicitly',()=>{
  const path=closedShape('path',pts),area=closedShape('polygon',pts);
  expect(aimPreview('line','path',pts,.05).total).toBe(11);
  expect(aimPreview('line','path',path,.05)).toMatchObject({total:14,segment:3});
  expect(aimPreview('area','polygon',area,.05).total).toBe(12);
  expect(geometryProblem('area',area)).toBe('');
  expect(path).toHaveLength(5);expect(area).toHaveLength(4);expect(pts).toHaveLength(4);
  expect(closedShape('path',path)).toEqual(path);
  expect(path[0]).not.toBe(path.at(-1));
});
test('only paths and contours with three distinct points can be closed',()=>{
  for(const tool of ['segment','rectangle','rotated','calibrate','mep-portion'])expect(canClose(tool,pts)).toBe(false);
  expect(canClose('path',pts.slice(0,2))).toBe(false);
  expect(canClose('path',[pts[0],pts[1],pts[0]])).toBe(false);
  expect(canClose('polygon',pts.slice(0,3))).toBe(true);
  expect(canClose('path',Array.from({length:1000},(_,i)=>({x:i,y:0})))).toBe(false);
});
test('moving an endpoint keeps the ring closed and leaves the other points untouched',()=>{
  const path=closedShape('path',pts);
  for(const i of [0,path.length-1]){
    path[i]={x:40+i,y:45};linkEnds(path,i);
    expect(isLoop(path)).toBe(true);expect(path[0].x).toBe(40+i);
    expect(path.slice(1,-1)).toEqual(pts.slice(1));
  }
});
test('construction lines use the orientation of the first edge',()=>{
  const p={x:20,y:20},q={x:26,y:28},r={x:18,y:34};
  const guides=guidesFor([p,q,r],{x:12,y:26},.01);
  expect(guides.map(g=>g.a)).toEqual(expect.arrayContaining([p,r]));
  expect(guidesFor([p,q,r],{x:79,y:62},.01)).toEqual([]);
});

test('AI guides stay on observed ink and never invent a line in blank space',()=>{
  const geometry=buildMagnet([{a:{x:50,y:30},b:{x:260,y:30}}],{width:1000,height:700});
  expect(geometry.support({x:58,y:36},{x:240,y:36},'walls',8)).toEqual([{x:58,y:30},{x:240,y:30}]);
  expect(geometry.support({x:58,y:36},{x:240,y:36},'walls',4)).toBeNull();
  expect(geometry.support({x:62,y:0},{x:62,y:100},'walls',8)).toBeNull();
  expect(geometry.support({x:235,y:30},{x:740,y:30},'walls',8)).toBeNull();
});
