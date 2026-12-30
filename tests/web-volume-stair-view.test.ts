import {describe,expect,it} from 'vitest';
import {prepareVolumes,projectVolumes,initialCamera,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {stairArrow,stairCamera} from '../vercel-app/app/web/plan-reserve-workspace/volume-stair-view';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

const flight=[{x:28,y:25},{x:37,y:25},{x:37,y:69},{x:28,y:69}];
const level:VolumeLevel={id:'a',label:'L',width:200,height:200,rooms:[],pins:[],
  footprints:[[{x:2,y:1},{x:90,y:1},{x:90,y:90},{x:2,y:90}]],structuralWalls:[],stairs:[flight]};
const focus={id:'a',kind:'stairs' as const,index:0};

describe('readable flights',()=>{
  for(const ascent of [1,-1] as const)for(const arrival of [true,false]){
    const floors=prepareVolumes([{...level,stairRuns:[{steps:15,ascent,...(arrival?{arrival:true as const,inferred:true as const}:{})}]}],'a');
    it('points along the run after rotation, sign '+ascent+' arrival '+arrival,()=>{
      for(const yaw of [-165,-90,0,90,178])for(const elevation of [18,43,80,89.98]){
        const [view]=projectVolumes(floors,{...initialCamera,yaw,elevation},600,530,'a',false);
        const arrow=stairArrow(view,0)!;
        const [p,,,q]=view.stairs[0],angle=arrow.angle*Math.PI/180;
        expect(arrow.down).toBe(arrival);
        expect(arrow.estimated).toBe(arrival);
        expect(((q.x-p.x)*Math.cos(angle)+(q.y-p.y)*Math.sin(angle))*ascent*(arrival?-1:1)).toBeGreaterThan(0);
      }
    });
    it('frames both ends and preserves the visible rise in a cutaway, sign '+ascent+' arrival '+arrival,()=>{
      for(const [w,h] of [[292,465],[840,370],[600,550]]){
        const camera=stairCamera(floors,focus,w,h,false,0,0)!;
        expect(camera.elevation).toBeLessThan(55);
        const [view]=projectVolumes(floors,camera,w,h,'a',false,false,focus);
        const arrow=stairArrow(view,0,true)!;
        expect(arrow.x).toBeCloseTo(w/2);
        expect(arrow.y).toBeCloseTo(h/2);
        expect(Math.sign(arrow.angle)).toBe(arrival?1:-1);
        expect(view.rise).toBeGreaterThan(10);
        for(const p of view.stairs[0]){
          expect(p.x).toBeGreaterThan(0);
          expect(p.x).toBeLessThan(w);
          expect(p.y-(arrival?0:view.rise)).toBeGreaterThan(0);
          expect(p.y+(arrival?view.rise:0)).toBeLessThan(h);
        }
      }
    });
  }
  it('does not imply a direction or a landing for ambiguous treads',()=>{
    const floors=prepareVolumes([{...level,stairRuns:[{steps:13}]}],'a');
    expect(stairCamera(floors,focus,500,500,false,0,0)).toBeUndefined();
    const [frame]=projectVolumes(floors,initialCamera,500,500,'a',false);
    expect(stairArrow(frame,0)).toBeUndefined();
    expect(stairArrow(frame,1)).toBeUndefined();
  });
  it('keeps the thin slab open underneath, with handrails above and multiple tread tones',()=>{
    for(const blue of [false,true]){
      const pixels=new Uint8ClampedArray(200*220*4);
      const buffer=lightBuffer(200,220,pixels,60,Math.PI/4,blue,true);
      buffer.stair([{x:20,y:126},{x:20,y:150},{x:180,y:150},{x:180,y:126}],16,1);
      buffer.finish();
      const colors=new Set<number>();
      for(let y=0;y<180;y++)for(let x=0;x<200;x++){
        const i=(y*200+x)*4;
        if(pixels[i+3])colors.add(pixels[i]);
      }
      expect(colors.size).toBeGreaterThan(15);
      expect(pixels[(138*200+165)*4+3]).toBe(0);
      expect(pixels.slice(0,65*200*4).some(Boolean)).toBe(true);
    }
  });
});
