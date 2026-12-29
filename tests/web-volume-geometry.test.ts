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
