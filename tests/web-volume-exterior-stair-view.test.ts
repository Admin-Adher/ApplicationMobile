import {describe,expect,it} from 'vitest';
import {prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {stairCamera} from '../vercel-app/app/web/plan-reserve-workspace/volume-stair-view';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';
import {defaultCeiling} from '../vercel-app/app/web/plan-reserve-workspace/volume-heights';

const frame=(x:number,y:number,w:number,h:number)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
const focus={id:'floor',kind:'stairs' as const,index:0};
const partial:VolumeLevel={
  id:focus.id,label:'L',width:600,height:600,rooms:[],pins:[],structuralWalls:[],
  footprints:[frame(1,2,34,90),frame(65,2,34,90)],stairs:[frame(43,54,4,6)],
  stairRuns:[{steps:6,ascent:1,inferred:true,exterior:{entry:frame(43,53,4,1),visibleFraction:6/24}}],
};
function closeUp(input:VolumeLevel,w:number,h:number){
  const floors=prepareVolumes([input],focus.id);
  const c=stairCamera(floors,focus,w,h,false,7,23)!;
  return projectVolumes(floors,{...c,yaw:c.yaw+7,elevation:c.elevation+23},w,h,focus.id,false,false,focus)[0];
}

describe('Exterior stair framing',()=>{
  it('fills the cutaway with the printed segment without changing its extent or slope',()=>{
    const w=780,h=320;
    const view=closeUp(partial,w,h);
    const run=view.stairRuns[0]!;
    expect(run.steps).toBe(6);
    expect(run.exterior?.visibleFraction).toBe(.25);
    expect(run.exterior?.tail).toBeUndefined();
    const [a,b,c,d]=view.stairs[0];
    const top=(c.y+d.y)/2-view.rise*.25,bottom=(a.y+b.y)/2;
    expect((top+bottom)/2).toBeCloseTo(h/2);
    expect(bottom-top).toBeGreaterThan(h*.35);
    const rail=Math.min(.32*(view.nominalRise??view.rise)/defaultCeiling,.36*view.rise);
    expect(Math.min(c.y,d.y)-view.rise*.25-rail).toBeGreaterThan(h*.05);
  });
  it.each([[292,500],[860,305],[520,455]])('leaves room for the rails through a turn in %i × %i',(w,h)=>{
    const floors=prepareVolumes([partial],focus.id);
    const camera=stairCamera(floors,focus,w,h,false,0,0)!;
    for(const yaw of [-158,-90,0,24,90,162])for(const elevation of [25,40,65]){
      const [f]=projectVolumes(floors,{...camera,yaw,elevation},w,h,focus.id,false,false,focus);
      const run=f.stairRuns[0]!;
      const pixels=new Uint8ClampedArray(w*h*4);
      const mesh=lightBuffer(w,h,pixels,f.rise,f.tilt,false,false,f.nominalRise);
      mesh.stair(f.stairs[0],run.steps,1,run.exterior!.visibleFraction,0,1);
      expect(pixels.some(Boolean)).toBe(true);
      let clipped=false;
      for(let x=0;x<w;x++){
        if(pixels[x*4+3]||pixels[((h-1)*w+x)*4+3])clipped=true;
      }
      for(let y=0;y<h;y++){
        if(pixels[y*w*4+3]||pixels[(y*w+w-1)*4+3])clipped=true;
      }
      expect(clipped).toBe(false);
    }
  });
  it.each([[290,500],[860,290]])('keeps the lower turn and handrails in a %i × %i cutaway',(w,h)=>{
    const view=closeUp({...partial,stairs:[frame(42,34,4,10)],
      stairRuns:[{steps:24,arrival:true,ascent:-1,inferred:true,exterior:{
        entry:frame(42,33,4,1),bridge:frame(35,24,30,9),lowerSteps:14,
        tail:[{x:44,y:49},{x:47,y:46},{x:57,y:56},{x:54,y:59}]}}]},w,h);
    const turn=view.stairRuns[0]!.exterior!.tail!;
    const rail=Math.min(.32*(view.nominalRise??view.rise)/defaultCeiling,.36*view.rise);
    for(const p of [...view.stairs[0],...turn]){
      expect(p.x).toBeGreaterThan(0);
      expect(p.x).toBeLessThan(w);
      expect(p.y-rail).toBeGreaterThan(0);
      expect(p.y+view.rise).toBeLessThan(h);
    }
  });
});
