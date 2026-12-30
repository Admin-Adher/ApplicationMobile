import {describe,expect,it} from 'vitest';
import {
  initialCamera, orbitCamera, prepareVolumes, projectVolumes,
  type Camera, type Inspection, type VolumeLevel,
} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const width=812, height=476;
const rect=(x:number,y:number,w:number,h:number)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
const base:VolumeLevel={
  id:'lower',label:'Lower',width:200,height:125,rooms:[],pins:[],structuralWalls:[],
  footprints:[rect(5,12,70,30),rect(81,22,10,50)],beds:[rect(14,26,6,8)],
};
const upper:VolumeLevel={...base,id:'upper',label:'Upper',offset:{x:-2,y:7}};

function scene(levels:VolumeLevel[],activeId:string,assembled=false,inspect?:Inspection) {
  const floors=prepareVolumes(levels,activeId);
  const calibrated=levels.every(level=>!!level.metersPerWidth);
  const args=[width,height,activeId,calibrated,assembled,inspect] as const;
  const view=(camera:Camera)=>projectVolumes(floors,camera,...args);
  const turn=(from:Camera,yaw:number,elevation:number)=>
    orbitCamera(floors,from,{...from,yaw,elevation},...args);
  const bed=(camera:Camera,index:number)=>{
    const points=view(camera)[index].beds[0];
    return points.reduce((p,q)=>({x:p.x+q.x/4,y:p.y+q.y/4}),{x:0,y:0});
  };
  function centerBed(index:number,zoom:number) {
    const camera={...initialCamera,zoom,yaw:12,elevation:63};
    const p=bed(camera,index);
    return {...camera,dx:width/2-p.x,dy:height/2-p.y};
  }
  function expectCentered(camera:Camera,index:number) {
    const p=bed(camera,index);
    expect(p.x).toBeCloseTo(width/2,7);
    expect(p.y).toBeCloseTo(height/2,7);
  }
  return {turn,centerBed,expectCentered};
}

describe('3D orbit around the centre of the viewport',()=>{
  it.each([.62,1,1.001,2.4,12])('keeps a panned point stable through a full orbit at zoom %s',zoom=>{
    const {turn,centerBed,expectCentered}=scene([base],'lower');
    const start=centerBed(0,zoom);
    let camera=start;
    for (const [yaw,elevation] of [[12.00001,63],[90,14],[162,32],[283,80],[372,63]]) {
      camera=turn(camera,yaw,elevation);
      expect(camera).toMatchObject({yaw,elevation,zoom});
      expectCentered(camera,0);
    }
    expect(camera.dx).toBeCloseTo(start.dx,7);
    expect(camera.dy).toBeCloseTo(start.dy,7);
  });

  it.each([true,false])('follows the active floor with registration and different heights, assembled=%s',assembled=>{
    const levels=[{...base,metersPerWidth:51,ceilingMeters:2.4,floorToFloorMeters:3.3},
      {...upper,metersPerWidth:48,ceilingMeters:3.1}];
    for(const [index,level] of levels.entries()) {
      const {turn,centerBed,expectCentered}=scene(levels,level.id,assembled);
      const camera=centerBed(index,6);
      expectCentered(turn(camera,-118,23),index);
    }
  });

  it('can orbit a different visible storey in an exploded view',()=>{
    const {turn,centerBed,expectCentered}=scene([base,upper],'lower');
    expectCentered(turn(centerBed(1,5),113,43),1);
  });

  it('keeps an inspected fixture centred on the correct level',()=>{
    const {turn,expectCentered}=scene([base,upper],'upper',false,{id:'upper',kind:'beds',index:0});
    const camera=turn({...initialCamera,zoom:8,elevation:89.98},-106,24);
    expect(camera).toMatchObject({dx:0,dy:0});
    expectCentered(camera,1);
  });

  it('preserves auto-fit, a stationary drag, and unavailable or edge-on scenes',()=>{
    const {turn,centerBed}=scene([base],'lower');
    expect(turn(initialCamera,119,14)).toEqual({...initialCamera,yaw:119,elevation:14});
    const from=centerBed(0,1.04);
    expect(turn(from,from.yaw,from.elevation)).toEqual(from);
    const to={...from,yaw:147};
    const floors=prepareVolumes([base],'lower');
    expect(orbitCamera([],from,to,width,height,'lower',false)).toEqual(to);
    expect(orbitCamera(floors,from,to,0,height,'lower',false)).toEqual(to);
    expect(orbitCamera(floors,{...from,elevation:0},to,width,height,'lower',false)).toEqual(to);
  });
});
