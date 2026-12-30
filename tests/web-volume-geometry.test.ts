import { describe, expect, it } from 'vitest';
import type { PlanFeature, Point } from '../lib/copilot/plan-intelligence';
import type { PlanPin } from '../lib/copilot/contracts';
import { initialCamera, insideRoom, prepareVolumes, projectVolumes, type VolumeLevel } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const path = (...points:number[][]) => points.map(([x,y])=>({x,y}));
function room(id:string,polygon:Point[]):PlanFeature {
  return {id,label:id,kind:'room',polygon,x:5,y:5};
}
function pin(id:string,x:number,y:number):PlanPin {
  return {id,x,y,number:4,title:'Door',status:'open'};
}
const a=path([0,0],[10,0],[10,10],[0,10]);
const b=path([10,0],[20,0],[20,10],[10,10]);
const level:VolumeLevel={id:'a',label:'1',width:200,height:100,rooms:[room('1',a),room('2',b)],pins:[pin('p',7,5)]};
const prepare=(rooms:PlanFeature[])=>prepareVolumes([{...level,rooms}],'a');

describe('Web 3D geometry from authorized room outlines',()=>{
  it('only extrudes valid room paths and keeps shared walls unique',()=>{
    const [floor]=prepare([room('1',[...a,a[0]]),room('2',b.slice().reverse()),room('same',a),
      {...room('net',b),kind:'network'}, {...room('ax',a),axis:true}]);
    expect(floor.rooms).toHaveLength(2);
    expect(floor.walls).toHaveLength(7);
    expect(floor.walls.filter(w=>w.rooms.length===2)).toHaveLength(1);
    expect(floor.rooms[0].points[2]).toEqual({x:10,y:5});
    expect(floor.markers[0].room).toBeUndefined(); // duplicated source contour is ambiguous
    expect(prepare([room('1',a),room('2',b)])[0].markers[0].room).toBe('1');
  });
  it('keeps the inside corner of an L-shaped space and leaves its recess empty',()=>{
    const shape=path([0,0],[10,0],[10,5],[5,5],[5,10],[0,10]);
    const [floor]=prepare([room('1',shape)]);
    expect(floor.walls).toHaveLength(6);
    expect(insideRoom({x:8,y:4},floor.rooms[0].points)).toBe(false);
    expect(insideRoom({x:1,y:4},floor.rooms[0].points)).toBe(true);
    expect(floor.markers[0].room).toBeUndefined();
  });
  it('never draws an alternative floor if the active floor is missing, invalid or revoked',()=>{
    expect(prepareVolumes([level],'b')).toEqual([]);
    expect(prepareVolumes([level,{...level,id:'b',width:0}],'b')).toEqual([]);
    expect(prepareVolumes([level,{...level,id:'b',rooms:[]}],'b')).toEqual([]);
    expect(prepareVolumes([],'a')).toEqual([]);
  });
  it('rejects malformed, crossed and unbounded contours',()=>{
    const shapes=[[],path([2,4],[2,4],[2,4]),path([0,0],[0,1],[0,2]),
      path([0,0],[1,1],[0,1],[2,0]),path([0,0],[1,0],[NaN,1]),path([0,0],[1,0],[200,1])];
    for(const shape of shapes) expect(prepare([room('1',shape)])).toEqual([]);
  });
  it('deduplicates alternative outlines, keeping confirmed contours first',()=>{
    const [floor]=prepare([{...room('original',a),confirmed:true},room('inner',path([2,1],[5,1],[4,2])),
      room('other',path([5,0],[15,0],[15,10],[5,10]))]);
    expect(floor.rooms.map(r=>r.id)).toEqual(['original']);
    expect(floor.partial).toBe(true);
  });
  it('does not assign a marker on a shared edge to a room, invent an id or move an off-sheet pin',()=>{
    const [floor]=prepareVolumes([{...level,pins:[pin('p',10,5),pin('outside',101,0),pin('',2,1)]}],'a');
    expect(floor.markers).toHaveLength(1);
    expect(floor.markers[0].room).toBeUndefined();
  });
  it('applies registration and metric scale to pins and rooms and keeps adjacent levels separate',()=>{
    const floors=prepareVolumes([{...level,metersPerWidth:30},
      {...level,id:'b',width:400,height:200,metersPerWidth:30,offset:{x:1,y:2}}],'b');
    expect(floors[1].rooms[0].points[0]).toEqual({x:.3,y:.3});
    expect(floors[1].markers[0].at).toEqual({x:2.4,y:1.05});
    for (const yaw of [0,90,170,213,322]){
      const [lower,upper]=projectVolumes(floors,{...initialCamera,yaw},625,380,'b',true);
      expect(upper.edge.bottom).toBeLessThan(lower.edge.top-lower.rise);
      expect(lower.markers).toHaveLength(0);
      expect(upper.markers[0].pin.id).toBe('p');
      expect(insideRoom(upper.markers[0].at,upper.rooms[0].points)).toBe(true);
      for(const f of [upper,lower]) {
        expect(f.edge.left).toBeGreaterThan(-1e-6);
        expect(f.edge.right).toBeLessThan(625.001);
        expect(f.edge.top-f.rise).toBeGreaterThan(-1e-6);
        expect(f.edge.bottom).toBeLessThan(380.001);
      }
    }
  });
  it('keeps the source intact, projects one level without fabricated floors, and responds to the camera',()=>{
    const before=JSON.stringify(level);
    const floors=prepareVolumes([level],'a');
    const [initial]=projectVolumes(floors,initialCamera,600,400,'a',false);
    const [moved]=projectVolumes(floors,{...initialCamera,dx:30,dy:-10,zoom:2},600,400,'a',false);
    expect(moved.rise).toBeCloseTo(initial.rise*2);
    expect(moved.markers[0].at.x).toBeCloseTo((initial.markers[0].at.x-300)*2+330);
    expect(moved.markers[0].at.y).toBeCloseTo((initial.markers[0].at.y-200)*2+190);
    expect(JSON.stringify(level)).toBe(before);
  });
});

describe('Observed storey slab',()=>{
  const shell=path([2,4],[84,4],[84,74],[50,74],[50,83],[2,83]);
  const yard=path([40,40],[50,40],[50,50],[40,50]);
  const wing=path([90,20],[98,20],[98,40],[90,40]);
  const data={...level,footprints:[shell,yard,wing]};
  it('projects nonconvex boundaries, a courtyard and disjoint rings without adding walls',()=>{
    const [floor]=prepareVolumes([data],'a');
    expect(floor.walls).toHaveLength(7);
    expect(floor.footprints.map(r=>r.length)).toEqual([6,4,4]);
    const [view]=projectVolumes([floor],initialCamera,700,400,'a',false);
    expect(view.footprints).toHaveLength(3);
    const [outer,hole,remote]=view.footprints;
    expect(insideRoom(hole[0],outer)).toBe(true);
    expect(insideRoom(remote[0],outer)).toBe(false);
    for(const point of view.footprints.flat()) {
      expect(point.x).toBeGreaterThan(-1e-6);
      expect(point.y).toBeGreaterThan(-1e-6);
      expect(point.x).toBeLessThan(700.001);
      expect(point.y).toBeLessThan(400.001);
    }
  });
  it('uses the same shift and scale as the rooms and pins',()=>{
    const [floor]=prepareVolumes([{...level,footprints:[a],metersPerWidth:30,offset:{x:1,y:2}}],'a');
    expect(floor.footprints[0]).toEqual(floor.rooms[0].points);
    const [view]=projectVolumes([floor],{...initialCamera,yaw:110},700,400,'a',true);
    expect(view.footprints[0]).toEqual(view.rooms[0].points);
    expect(insideRoom(view.markers[0].at,view.footprints[0])).toBe(true);
  });
  it('never draws a guessed slab and never silently discards an invalid hole',()=>{
    expect(prepareVolumes([level],'a')[0].footprints).toEqual([]);
    const [floor]=prepareVolumes([{...level,footprints:[shell,path([1,1],[1,1])]}],'a');
    expect(floor.footprints).toEqual([]);
    expect(floor.partial).toBe(true);
  });
  it('can show an observed outline alone as partial without inventing rooms or walls',()=>{
    const [floor]=prepareVolumes([{...data,rooms:[]}],'a');
    expect(floor.partial).toBe(true);
    expect(floor.walls).toHaveLength(0);
    expect(floor.rooms).toHaveLength(0);
    expect(projectVolumes([floor],initialCamera,900,700,'a',false)[0].footprints).toHaveLength(3);
    expect(prepareVolumes([{...level,rooms:[]}],'a')).toEqual([]);
  });
});

it('retains neighbours despite rounding at a common PDF partition',()=>{
  const x=7+10.6*3;
  const edge=x+10.6, next=7+10.6*4;
  const first=room('left',path([x,1],[edge,1],[edge,30],[x,30]));
  const second=room('right',path([next,1],[70,1],[70,30],[next,30]));
  const [floor]=prepare([first,second]);
  expect(floor.rooms).toHaveLength(2);
  expect(floor.walls).toHaveLength(7);
  expect(floor.partial).toBe(false);
});

describe('Structural walls and registered drawing',()=>{
  const walls=[{a:{x:1,y:3},b:{x:15,y:3}},{a:{x:17,y:3},b:{x:95,y:3}}];
  const slab=path([1,1],[94,1],[94,80],[1,80]);
  const jpeg='data:image/jpeg;base64,/9j/2Q==';
  it('only extrudes observed segments, preserves gaps and includes remote walls in the viewport',()=>{
    const [floor]=prepareVolumes([{...level,structuralWalls:[...walls,{a:walls[0].b,b:walls[0].a},
      {a:walls[0].b,b:walls[0].b},{a:walls[0].a,b:{x:101,y:2}}]}],'a');
    expect(floor.rooms).toHaveLength(2);
    expect(floor.walls).toHaveLength(2);
    expect(floor.walls[0].b.x).toBe(15);
    expect(floor.walls[1].a.x).toBe(17);
    expect(floor.markers[0].room).toBe('1');
    const [view]=projectVolumes([floor],initialCamera,600,300,'a',false);
    expect(view.walls.every(w=>w.a.x>=-1e-6 && w.b.x<=600.00001)).toBe(true);
    expect(prepareVolumes([{...level,structuralWalls:[]}],'a')[0].walls).toEqual([]);
  });
  it('projects the JPEG with the exact transform used for rooms, pins and structural walls',()=>{
    const floors=prepareVolumes([{...level,footprints:[slab],texture:jpeg,
      structuralWalls:walls,metersPerWidth:49.17,offset:{x:-7.9,y:11}}],'a');
    for (const yaw of [-15,42,96,142]) {
      const [view]=projectVolumes(floors,{...initialCamera,yaw,zoom:1.75,dx:22,dy:39},680,380,'a',true);
      const [a,b,c,d,e,f]=view.texture!.matrix;
      const match=(sheet:Point,shown:Point)=>{
        expect(a*sheet.x+c*sheet.y+e).toBeCloseTo(shown.x);
        expect(b*sheet.x+d*sheet.y+f).toBeCloseTo(shown.y);
      };
      match(level.pins[0],view.markers[0].at);
      match(walls[0].a,view.walls.find(w=>w.a.x.toFixed(5)===(a*walls[0].a.x+c*walls[0].a.y+e).toFixed(5))!.a);
      match(slab[1],view.footprints[0][1]);
    }
  });
  it('stacks identical plates one wall height apart without superimposing the two backgrounds',()=>{
    const source={...level,footprints:[slab],texture:jpeg,structuralWalls:walls};
    const floors=prepareVolumes([source,{...source,id:'b',label:'2',pins:[]}],'a');
    const [ground,upper]=projectVolumes(floors,initialCamera,700,400,'a',false,true);
    const [low,high]=projectVolumes(floors,initialCamera,700,400,'a',false,false);
    expect(ground.footprints[0][0].x).toBeCloseTo(upper.footprints[0][0].x);
    expect(ground.footprints[0][0].y-upper.footprints[0][0].y).toBeCloseTo(ground.rise);
    expect(low.footprints[0][0].y-high.footprints[0][0].y).toBeGreaterThan(low.rise);
    for(const view of [ground,upper]){
      expect(view.reference).toBeUndefined();
      expect(view.texture).toBeDefined();
    }
    for(const view of [low,high]) expect(view.reference).toHaveLength(4);
  });
  it('never draws an unmasked, external or non-JPEG texture',()=>{
    for(const texture of ['https://example.invalid/sheet.jpg','blob:sample','data:image/svg+xml;base64,/9j/','data:image/jpeg;base64,abc']){
      expect(prepareVolumes([{...level,texture,footprints:[slab]}],'a')[0].surface).toBeUndefined();
    }
    expect(prepareVolumes([{...level,texture:jpeg}],'a')[0].surface).toBeUndefined();
  });
});

it('projects only fixtures supported by the slab, centering the selected item',()=>{
  const slab=path([1,1],[90,1],[90,90],[1,90]), hole=path([30,30],[30,42],[42,42],[42,30]);
  const bath=path([5,12],[12,12],[12,27],[5,27]),voidItem=path([32,32],[35,32],[35,36],[32,36]);
  const input={...level,footprints:[slab,hole],structuralWalls:[],baths:[bath,voidItem],basins:[voidItem],toilets:[bath]};
  const floors=prepareVolumes([input],'a');
  const [v]=projectVolumes(floors,{...initialCamera,yaw:110,zoom:6},600,440,'a',false,false,{id:'a',kind:'baths',index:0});
  expect(v.baths).toHaveLength(1);
  expect(v.basins).toHaveLength(0);
  expect(v.toilets).toHaveLength(1);
  expect(v.baths[0].reduce((n,p)=>n+p.x/4,0)).toBeCloseTo(300);
  expect(v.baths[0].reduce((n,p)=>n+p.y/4,0)).toBeCloseTo(220);
});

it('respects distinct manual heights, aligns storeys and keeps the horizontal scale unchanged',()=>{
  const base={...level,footprints:[a],structuralWalls:[],printScale:100,width:2592,height:1728};
  const next={...base,id:'c',pins:[],ceilingMeters:3.6};
  const [one,two]=projectVolumes(prepareVolumes([{...base,ceilingMeters:2.4},next],'a'),initialCamera,640,420,'a',false,true);
  expect(two.rise/one.rise).toBeCloseTo(1.5);
  expect(one.footprints[0][0].y-two.footprints[0][0].y).toBeCloseTo(one.rise);
  expect(one.footprints[0][0].x).toBeCloseTo(two.footprints[0][0].x);
  const [cal]=prepareVolumes([{...base,metersPerWidth:50}],'a');
  expect(cal.displayHeight).toBe(2.7);
  const [printed]=prepareVolumes([base],'a');
  expect(printed.displayHeight).toBeCloseTo(100*2.7/91.44);
  expect(printed.footprints[0][1].x).toBe(10);
});

it('uses floor spacing for stacked floors and flights, never for the wall extrusion',()=>{
  const base={...level,footprints:[a],structuralWalls:[],printScale:50,ceilingMeters:2.5,width:1440,height:960};
  const go=(floorToFloorMeters:number,assembled=true)=>projectVolumes(prepareVolumes([
    {...base,floorToFloorMeters,finishedFloorMeters:-2.3},{...base,id:'c',pins:[],finishedFloorMeters:9}
  ],'a'),initialCamera,640,420,'a',false,assembled);
  const [one,two]=go(3.2);
  expect(two.rise).toBeCloseTo(one.rise);
  expect(one.stairFactor).toBeCloseTo(3.2/2.5);
  expect(one.footprints[0][0].y-two.footprints[0][0].y).toBeCloseTo(one.rise*3.2/2.5);
  expect(go(3.2,false)).toEqual(go(4.5,false));
  for(const bad of [2.4,-5,Infinity,NaN])expect(go(bad)).toEqual(go(2.5));
});

it('centres both kinds of inferred access without adding a swing or changing the PDF endpoints',()=>{
  const edge={a:{x:22,y:26},b:{x:24,y:30}};
  for(const kind of ['suiteAccess','slidingAccess'] as const){
    const sheet={...level,footprints:[a],structuralWalls:[],[kind]:[edge]};
    const floors=prepareVolumes([sheet],'a');
    const [view]=projectVolumes(floors,{...initialCamera,yaw:25,zoom:5},600,440,'a',false,false,
      {id:'a',kind,index:0});
    const line=view[kind][0];
    expect((line.a.x+line.b.x)/2).toBeCloseTo(300);
    expect((line.a.y+line.b.y)/2).toBeCloseTo(220);
    expect(view.doors).toHaveLength(0);
    expect(edge).toEqual({a:{x:22,y:26},b:{x:24,y:30}});
  }
});
