import {describe,expect,it} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(sign=1,defect=''){
  const width=400,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const x=(t:number)=>200+(t-120)*sign;
  const point=(t:number,y:number)=>({x:x(t)*100/width,y:y*100/height});
  const line=(t:number,y:number,u:number,v:number)=>({a:point(t,y),b:point(u,v)});
  const box=(t:number,y:number,u:number,v:number)=>[point(t,y),point(u,y),point(u,v),point(t,v)];
  const mark=(t:number,y:number)=>pixels[y*width+x(t)]=0xff888888;
  for(let t=0;t<240;t++){
    if(defect==='interrupted'&&t>=130&&t<=145)continue;
    mark(t,defect==='flat'?150:152-2*Math.floor(t/80));
  }
  for(const middle of [40,120]){
    if(defect==='single'&&middle===120)continue;
    for(let i=-12;i<=12;i++)mark(middle+i,140);
    if(defect!=='dash')for(const s of [-1,1])mark(middle+10,140+s*2);
  }
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    footprints:[box(-60,10,300,290)],structuralWalls:[
      line(0,20,0,280),line(240,20,240,143),line(240,157,240,280)]};
  return {sheet:{width,height,pixels},level,box,line};
}

describe('Faint three-leaf sliders between measured jambs',()=>{
  for(const sign of [-1,1]){
    it('recovers the stepped track and preserves every wall, orientation '+sign,()=>{
      const {sheet,level}=drawing(sign);
      const before=structuredClone(level),result=auditVolume(sheet,level);
      expect(level).toEqual(before);
      expect(result.level.structuralWalls).toEqual(level.structuralWalls);
      expect(result.level.sliders).toHaveLength(1);
      expect(result.level.sliders![0].panels).toBe(3);
      expect(result.level.sliders![0].a.y*sheet.height/100).toBeCloseTo(150.5);
      expect(auditVolume(sheet,result.level).level.sliders).toEqual(result.level.sliders);
    });
  }
  it('requires all leaves, two arrows and independently measured jambs',()=>{
    for(const mode of ['interrupted','flat','dash','single']){
      const {sheet,level}=drawing(1,mode);
      expect(auditVolume(sheet,level).level.sliders).toBeUndefined();
    }
    const {sheet,level}=drawing();
    level.structuralWalls!.pop();
    expect(auditVolume(sheet,level).level.sliders).toBeUndefined();
  });
  it('does not cross doors, furniture, slabs or manual review constraints',()=>{
    const {sheet,level,line,box}=drawing();
    const barrier=line(54,130,54,170),item=box(46,125,62,185);
    for(const extra of [{doors:[barrier]},{openings:[barrier]},{tables:[item]},
      {footprints:[...level.footprints!,item]}]){
      expect(auditVolume(sheet,{...level,...extra}).level.sliders).toBeUndefined();
    }
    expect(auditVolume(sheet,level,{watch:['glazing']}).level.sliders).toBeUndefined();
    expect(auditVolume(sheet,level,{conservative:true}).level.sliders).toBeUndefined();
  });
});
