import {describe,expect,it} from 'vitest';
import {finishFrame,finishes} from '../vercel-app/app/web/plan-reserve-workspace/volume-floor-materials';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const box=(x:number,y:number,u:number,v:number)=>[{x,y},{x:u,y},{x:u,y:v},{x,y:v}];
const outline=box(10,20,60,55);
const room={id:'room',kind:'room' as const,label:'Kitchen',x:32,y:36,polygon:outline};
const level:VolumeLevel={id:'f',label:'L',width:1000,height:1000,rooms:[room],
  footprints:[box(2,2,98,98)],pins:[],structuralWalls:[]};
function view(l:VolumeLevel,yaw=0,elevation=56,zoom=1){
  return projectVolumes(prepareVolumes([l],l.id),{...initialCamera,yaw,elevation,zoom},640,420,l.id,false)[0];
}
describe('Illustrative room finishes',()=>{
  it('distinguishes uses but does not colour unknown or untrusted rooms or ceiling sheets',()=>{
    expect(new Set(Object.values(finishes).map(q=>q.color)).size).toBe(7);
    expect(view(level).rooms[0].finish).toBe('kitchen');
    for(const patch of [{reference:'overlay'},{candidate:true},{inferred:true},{learned:true},{label:'Lab'}] as const){
      expect(view({...level,rooms:[{...room,...patch}]}).rooms[0].finish).toBeUndefined();
    }
    for(const l of [{...level,footprints:[]},{...level,purpose:'ceiling' as const}]){
      expect(view(l).rooms[0].finish).toBeUndefined();
    }
  });
  it('anchors joints to the room on orbit, zoom and tilt',()=>{
    for(const [yaw,elevation,zoom] of [[0,60,1],[90,30,1.8],[189,82,3],[223,16,.7]]){
      const f=view(level,yaw,elevation,zoom),angle=yaw*Math.PI/180;
      const frame=finishFrame(f.rooms[0].points,Math.sin(f.tilt))!;
      expect(frame.a).toEqual(f.rooms[0].points[0]);
      expect(frame.sin).toBeCloseTo(Math.sin(angle),5);
      expect(frame.cos).toBeCloseTo(Math.cos(angle),5);
      expect((frame.right-frame.left)/(frame.bottom-frame.top)).toBeCloseTo(50/35,5);
    }
  });
  it('does not apply parquet over a bath enclosed by a combined hotel room',()=>{
    const l={...level,rooms:[{...room,label:'Bedroom'}]};
    expect(view(l).rooms[0].finish).toBe('bedroom');
    expect(view({...l,baths:[box(20,25,30,28)]}).rooms[0].finish).toBeUndefined();
  });
  it('limits a label-only bedroom finish to supported walls, without changing room geometry',()=>{
    const walls=outline.map((a,i)=>({a,b:outline[(i+1)%4]}));
    const l={...level,structuralWalls:walls,rooms:[{...room,label:'Bedroom',polygon:box(25,30,44,45)}]};
    const scene=view(l),actual=scene.rooms[0];
    const corners=scene.walls.flatMap(w=>[w.a,w.b]);
    expect(actual.finishPoints).toHaveLength(4);
    for(const corner of actual.finishPoints!)expect(corners).toContainEqual(corner);
    expect(actual.points).toHaveLength(4);
    expect(actual.points[0].x).toBeGreaterThan(actual.finishPoints![0].x);
    for(const patch of [{structuralWalls:walls.slice(1)},{doors:[{a:{x:15,y:25},b:{x:15,y:43}}]},
      {footprints:[...level.footprints!,box(15,26,18,40)]},
      {rooms:[...l.rooms,{...room,id:'other',polygon:box(12,21,15,24)}]}]){
      expect(view({...l,...patch}).rooms.find(r=>r.id===room.id)!.finish).toBeUndefined();
    }
  });
});
