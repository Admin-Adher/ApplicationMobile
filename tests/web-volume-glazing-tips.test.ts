import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {glazingTips} from '../vercel-app/app/web/plan-reserve-workspace/volume-glazing-tips';

function scene(vertical=false,mode='clear'){
  const width=400,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const x=(t:number,d:number)=>200+(vertical?d:t),y=(t:number,d:number)=>200+(vertical?t:d);
  const at=(t:number,d:number)=>({x:(x(t,d)+.5)*100/width,y:(y(t,d)+.5)*100/height});
  const line=(t:number,d:number,u:number,v:number)=>({a:at(t,d),b:at(u,v)});
  for(let t=-90;t<=90;t++)for(let d=-55;d<=28;d++){
    if((Math.abs(t)<2&&(d<=0||mode==='through'||mode==='solid'&&d<=7))||
       (mode!=='missing'&&[-1,0,4,5].includes(d)))pixels[y(t,d)*width+x(t,d)]=0xff000000;
  }
  const level:VolumeLevel={width,height,id:'one',label:'',pins:[],rooms:[],
    structuralWalls:[line(0,-50,0,7)],sliders:[{...line(-90,0,90,0),panels:4}]};
  return {sheet:{width,height,pixels},level,at,line};
}
describe('Free wall tip at a printed glazing joint',()=>{
  it('stops at the rail and leaves the original wall and glazing intact',()=>{
    for(const vertical of [true,false]){
      const {sheet,level,at}=scene(vertical);
      const next=glazingTips(sheet,level);
      expect(next.structuralWalls![0].b).toEqual(at(0,0));
      expect(level.structuralWalls![0].b).toEqual(at(0,7));
      expect(next.sliders).toBe(level.sliders);
      expect(glazingTips(sheet,next)).toBe(next);
    }
  });
  it('keeps printed continuations, solid walls, joins, doors and non-central crossings',()=>{
    for(const mode of ['through','solid','missing']){
      const {sheet,level}=scene(false,mode);
      expect(glazingTips(sheet,level)).toBe(level);
    }
    const {sheet,level,line}=scene();
    for(const extra of [{structuralWalls:[...level.structuralWalls!,line(0,7,30,7)]},
      {doors:[line(0,7,20,7)]},{structuralWalls:[line(7,-50,7,7)]},{structuralWalls:[line(0,-50,0,20)]}]){
      const other={...level,...extra};
      expect(glazingTips(sheet,other)).toBe(other);
    }
  });
});
