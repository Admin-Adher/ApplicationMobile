import {describe,expect,it} from 'vitest';
import {prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {bedsideCamera} from '../vercel-app/app/web/plan-reserve-workspace/volume-bedside-view';
import {bedsideRise,bedsideUnits} from '../vercel-app/app/web/plan-reserve-workspace/volume-bedside-mesh';

const rect=(x:number,y:number,r:number,b:number)=>[{x,y},{x:r,y},{x:r,y:b},{x,y:b}];
const level:VolumeLevel={id:'a',label:'L',width:1000,height:1000,pins:[],footprints:[rect(5,5,85,85)],
  rooms:[{kind:'room',id:'s',x:25,y:23,label:'Bedroom',polygon:rect(20,20,60,55)}],
  structuralWalls:[{a:{x:20,y:20},b:{x:60,y:20}}]};
const target={id:'a',kind:'nightstands' as const,index:0};
describe('Bedside inspection',()=>{
  it('frames the opening side on narrow and wide displays, including rotated and free-standing pieces',()=>{
    for(const angle of [0,.48,Math.PI/2,Math.PI,4.71])for(const fitted of [false,true]){
      const rotate=(q:ReturnType<typeof rect>)=>q.map(({x,y})=>({
        x:40+(x-40)*Math.cos(angle)-(y-40)*Math.sin(angle),
        y:40+(x-40)*Math.sin(angle)+(y-40)*Math.cos(angle)}));
      const floors=prepareVolumes([{...level,nightstands:[rotate(rect(31,35,36,39))],
        bedsideShelves:fitted?[rotate(rect(30,35,51,39.6)).reverse()]:[]}],level.id);
      for(const [w,h,yo,to] of [[340,580,15,26],[940,720,5,31],[760,364,0,-9]]){
        const c=bedsideCamera(floors,target,w,h,false,yo,to)!;
        const camera={...c,yaw:c.yaw+yo,elevation:c.elevation+to};
        const f=projectVolumes(floors,camera,w,h,level.id,false,false,target)[0];
        const {ring:q}=bedsideUnits(f.nightstands,f.bedsideShelves)[0];
        expect(q[0].y).toBeGreaterThan(q[3].y);
        expect(q.every(p=>p.x>0&&p.x<w&&p.y-bedsideRise(f)>0&&p.y<h)).toBe(true);
        expect(camera.elevation).toBeLessThan(50);
        expect(camera.zoom).toBeLessThanOrEqual(16);
      }
    }
  });
  it('falls back cleanly without a selected cabinet or a usable viewport',()=>{
    const floors=prepareVolumes([level],level.id);
    expect(bedsideCamera(floors,target,960,720,false,0,0)).toBeUndefined();
    expect(bedsideCamera(floors,target,0,0,false,0,0)).toBeUndefined();
    expect(bedsideCamera(floors,{...target,kind:'beds'},960,720,false,0,0)).toBeUndefined();
  });
});
