import {describe,expect,it} from 'vitest';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {finishEdges} from '../vercel-app/app/web/plan-reserve-workspace/volume-finish-edges';
import {paintFinishes} from '../vercel-app/app/web/plan-reserve-workspace/volume-floor-materials';

const box=(x:number,y:number,u:number,v:number)=>[{x,y},{x:u,y},{x:u,y:v},{x,y:v}];
const wall=(x:number,y:number,u:number,v:number)=>({a:{x,y},b:{x:u,y:v}});
const room=(label:string,y:number,v:number)=>({id:label,kind:'room' as const,label,x:40,y:(y+v)/2,polygon:box(31,y,49,v)});
const level:VolumeLevel={id:'f',label:'L',width:1000,height:1000,footprints:[box(1,1,92,92)],pins:[],
  rooms:[room('WC',31,39.4),room('Bathroom',40.5,49.5),room('Shower',50.7,59)],
  structuralWalls:[wall(30,30,30,60),wall(50,30,50,60),wall(30,30,50,30),wall(30,60,50,60),
    wall(30,40,33,40),wall(47,40,50,40),wall(30,50,33,50),wall(47,50,50,50)],
  doors:[wall(33,40,47,40)],passages:[wall(47,50,33,50)]};

describe('Floor material at wall faces and shared thresholds',()=>{
  it('joins both doorways under one wet finish while preserving the original measured boundaries',()=>{
    const [f]=prepareVolumes([level],level.id);
    for(const [i,r] of level.rooms.entries()){
      const q=f.rooms.find(s=>s.id===r.id)!;
      expect(q.points).toEqual(r.polygon);
      expect(q.finish).toBe('bath');
      expect(q.finishPoints).toEqual(box(30,30+10*i,50,40+10*i));
    }
  });
  it('uses one compound clip and a grid anchored in plan coordinates across rotations',()=>{
    const model=prepareVolumes([level],level.id);
    for(const [yaw,elevation,zoom] of [[0,82,3],[90,30,1.8],[189,51,2.4]]){
      const [f]=projectVolumes(model,{...initialCamera,yaw,elevation,zoom},680,420,level.id,false);
      const groups:number[]=[];
      const ctx={save(){},restore(){},fill(){}} as unknown as CanvasRenderingContext2D;
      paintFinishes(ctx,f,paths=>{groups.push(paths.length);return {} as Path2D;},true,false);
      expect(groups).toEqual([3]);
      expect(f.finishAxis.sin).toBeCloseTo(Math.sin(yaw*Math.PI/180),6);
      expect(f.finishAxis.cos).toBeCloseTo(Math.cos(yaw*Math.PI/180),6);
      const edge=(id:string)=>f.rooms.find(r=>r.id===id)!.finishPoints!;
      expect(edge('WC')[2]).toEqual(edge('Bathroom')[1]);
      expect(edge('Bathroom')[3]).toEqual(edge('Shower')[0]);
    }
  });
  it('follows a stepped wall without filling the service chase behind it',()=>{
    const snap=finishEdges({...level,doors:[],passages:[],structuralWalls:[
      wall(30,29.8,36,29.8),wall(36,28.8,44,28.8),wall(44,29.8,50,29.8)]});
    expect(snap(box(30,30,50,42))).toEqual([{x:30,y:29.8},{x:36,y:29.8},{x:36,y:28.8},
      {x:44,y:28.8},{x:44,y:29.8},{x:50,y:29.8},{x:50,y:42},{x:30,y:42}]);
  });
  it('retains the original clip for unsupported, remote or oblique boundaries',()=>{
    const original=level.rooms[0].polygon!;
    expect(finishEdges({...level,structuralWalls:[]})(original)).toBe(original);
    const remote=box(12,12,25,25);
    expect(finishEdges(level)(remote)).toBe(remote);
    const skew=[{x:32,y:31},...original.slice(1)];
    expect(finishEdges(level)(skew)).toBe(skew);
  });
  it('does not invade a neighbouring room inside the candidate extension',()=>{
    const other={...room('Closet',32,38),x:30.5,polygon:box(27,32,30.9,38)};
    const [f]=prepareVolumes([{...level,rooms:[level.rooms[0],other]}],level.id);
    expect(f.rooms.find(r=>r.id==='WC')!.finishPoints).toBeUndefined();
  });
});
