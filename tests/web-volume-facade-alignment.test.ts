import {describe,expect,it} from 'vitest';
import {wallSignaturesFor} from '../vercel-app/app/web/plan-reserve-workspace/volume-wall-signatures';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function facade(total='16.00',withStop=true){
  const width=2000,height=1000,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(400.5+x)/20,y:(350.5+y)/10});
  const line=(x:number,y:number,u:number,v:number)=>({a:p(x,y),b:p(u,v)});
  const ink=(x:number,y:number)=>{pixels[(350+y)*width+400+x]=0xff000000;};
  for(let x=14;x<=224;x++)ink(x,10);
  for(let y=0;y<=20;y++){
    if(withStop)ink(224,y);
    ink(242,y);
  }
  const label=(x:number,y:number,s:string):[number,number,string]=>[p(x,y).x,p(x,y).y,s];
  const labels=[label(0,-100,'1A-1'),label(90,-100,'1A-2'),label(320,-100,'1A-3'),
    label(45,-75,'4.50'),label(205,-75,'11.50'),label(160,-87,total)];
  const base:VolumeLevel={id:'facade',label:'',width,height,pins:[],rooms:[],
    footprints:[[p(-10,-5),p(330,-5),p(330,320),p(-10,320)]],
    structuralWalls:[line(0,0,0,300),line(14,10,93,10),line(90,16,224,16),line(242,0,242,50)],
    sliders:[line(91,13,220,13)]};
  return {base,out:wallSignaturesFor({width,height,pixels},base,labels),p};
}

describe('Measured facade and end shaft',()=>{
  it('aligns the glazed tracks, both shaft faces and the kitchen finish without a second projecting wall',()=>{
    const {out,p}=facade();
    expect(out.sliders).toHaveLength(2);
    expect(out.serviceVoids).toHaveLength(2);
    const [left,right]=out.sliders!,[long,end]=out.serviceVoids!;
    const axis=p(0,12.5).y;
    for(const point of [left.a,left.b,right.a,right.b,long[1],long[2],end[1],end[2]])
      expect(point.y).toBeCloseTo(axis,8);
    expect(left.b).toEqual(right.a);
    expect(right.b).toEqual(long[2]);
    expect(right.b).toEqual(end[1]);
    expect(end[2].x).toBeCloseTo(p(242,0).x,8);
    expect(out.kitchenInsets![0][0]).toEqual(right.a);
    expect(out.kitchenInsets![0][3]).toEqual(end[2]);
    const projecting=out.structuralWalls!.filter(({a,b})=>
      Math.max(a.x,b.x)>end[1].x && Math.min(a.y,b.y)>axis+1e-8 && Math.abs(a.y-b.y)<1e-8);
    expect(projecting).toHaveLength(0);
  });
  it('keeps the same face thickness on the projected rails and the wall at different zooms',()=>{
    const {out}=facade();
    const floors=prepareVolumes([out],out.id);
    for(const camera of [initialCamera,{...initialCamera,yaw:25,elevation:45,zoom:8}]){
      const [scene]=projectVolumes(floors,camera,960,600,out.id,false);
      const end=scene.serviceVoids![1];
      const caps=scene.walls.filter(({a,b})=>a.x===end[1].x&&a.y===end[1].y&&b.x===end[2].x&&b.y===end[2].y);
      expect(caps).toHaveLength(1);
      expect(caps[0].gauge).toBeGreaterThan(0);
      expect(scene.sliders).toHaveLength(2);
      expect(scene.sliders[1].b).toEqual(caps[0].a);
      for(const rail of scene.sliders)expect(rail.gauge).toBe(caps[0].gauge);
    }
  });
  it('retains the original geometry for inconsistent dimensions or a missing shaft stop',()=>{
    for(const {base,out} of [facade('15.20'),facade('16.00',false)])expect(out).toBe(base);
  });
});
