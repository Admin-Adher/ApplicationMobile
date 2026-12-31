import {describe,expect,it} from 'vitest';
import {dimensionFurniture} from '../vercel-app/app/web/plan-reserve-workspace/volume-dimension-furniture';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(sign=1){
  const width=580,height=480,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const cx=290,cy=240;
  const point=(x:number,y:number)=>({x:(cx+x*sign)*100/width,y:(cy+y)*100/height});
  const box=(x:number,y:number,u:number,v:number)=>[point(x,y),point(u,y),point(u,v),point(x,v)];
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const paint=(x:number,y:number,u=x,v=y,ink=0xff000000)=>{
    for(let i=x;i<=u;i++)for(let j=y;j<=v;j++)pixels[(cy+j)*width+cx+i*sign]=ink;
  };
  const rect=(x:number,y:number,u:number,v:number)=>{
    paint(x,y,x,v);paint(u,y,u,v);paint(x,y,u,y);paint(x,v,u,v);
  };
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    footprints:[box(-230,-200,230,200)],structuralWalls:[line(142,-160,142,160)]};
  return {sheet:{width,height,pixels},level,box,line,paint,rect};
}

function bedroom(sign=1){
  const data=drawing(sign),{paint,rect}=data;
  for(const y of [-90,-24,24,90]){
    for(let x=48;x<=132;x+=14)paint(x,y,x+7,y);
  }
  for(const x of [49,138]){
    paint(x,-90,x,-24);paint(x,24,x,90);
  }
  paint(142,-160,142,160);
  rect(120,-15,138,15);
  rect(-108,-100,-88,20);
  for(let y=-90;y<=10;y+=8)for(let j=-8;j<=8;j++)paint(-98+j,y+j);
  return data;
}

const lines:[number,number,string][]=[[50,50,'DORMITORIO']];
describe('Furniture drawn in thin, dashed lines on dimension sheets',()=>{
  for(const sign of [-1,1]){
    it('places and orients paired beds, their nightstand and opposite cabinet for sign '+sign,()=>{
      const {sheet,level}=bedroom(sign);
      const before=structuredClone(level),result=auditVolume(sheet,level,{lines});
      expect(level).toEqual(before);
      const {beds,nightstands,consoles}=result.level;
      expect(beds).toHaveLength(2);
      expect(nightstands).toHaveLength(1);
      expect(consoles).toHaveLength(1);
      expect((beds![0][0].x-beds![0][2].x)*sign*sheet.width/100).toBeCloseTo(89);
      expect((consoles![0][0].x-50)*sign).toBeLessThan(0);
      expect(result.report.remaining).toBe(0);
      const again=auditVolume(sheet,result.level,{lines});
      expect(again.level.beds).toEqual(beds);
      expect(again.level.nightstands).toEqual(nightstands);
      expect(again.level.consoles).toEqual(consoles);
    });
  }
  it('requires local dashed outlines, both returns, a backing and a marked table',()=>{
    for(const mode of ['ordinary','missing','unbacked','table','end']){
      const {sheet,level,paint}=bedroom();
      if(mode==='ordinary')for(const y of [-90,-24,24,90])paint(48,y,139,y);
      if(mode==='missing')paint(48,-24,139,-24,0xffffffff);
      if(mode==='unbacked')paint(142,-160,142,160,0xffffffff);
      if(mode==='table')paint(120,-15,138,15,0xffffffff);
      if(mode==='end')paint(49,25,49,89,0xffffffff);
      expect(dimensionFurniture(sheet,level,lines)).toEqual([]);
    }
    const {sheet,level,paint}=bedroom();
    paint(-107,-99,-89,19,0xffffffff);
    expect(dimensionFurniture(sheet,level,lines).map(p=>p.kind)).toEqual(['beds','beds','nightstands']);
    expect(dimensionFurniture(sheet,level,[[50,50,'TERRACE']])).toEqual([]);
    expect(dimensionFurniture({...sheet,height:200},level,lines)).toEqual([]);
    expect(dimensionFurniture(sheet,level,Array(25).fill(lines[0]))).toEqual([]);
    expect(dimensionFurniture(sheet,level,[[50,50,null as unknown as string]])).toEqual([]);
  });
  it('skips occupied and unsupported areas and respects manual review',()=>{
    const {sheet,level,line,box}=bedroom();
    const crossing=line(80,-100,80,100),obstacle=box(67,-80,80,80);
    for(const extra of [{doors:[crossing]},{passages:[crossing]},{halls:[crossing]},
      {consoles:[obstacle]},{footprints:[...level.footprints!,obstacle]}]){
      expect(auditVolume(sheet,{...level,...extra},{lines}).level.beds??[]).toEqual([]);
    }
    expect(auditVolume(sheet,level,{lines,watch:['furniture']}).level.beds).toBeUndefined();
    expect(auditVolume(sheet,level,{lines,conservative:true}).level.beds).toBeUndefined();
  });
  it('needs porcelain edges, tank, backing and adjacent paired basins to recover a labelled WC',()=>{
    const {sheet,level,box,paint}=drawing();
    const label:[number,number,string][]=[[50,50,'INODORO']];
    paint(-8,12,-8,36);paint(9,12,9,36);paint(-8,36,9,36);
    paint(-8,30,9,30,0xffaaaaaa);
    expect(dimensionFurniture(sheet,level,label)).toEqual([]);
    level.basins=[box(32,20,56,35),box(70,20,94,35)];
    expect(dimensionFurniture(sheet,level,label).map(p=>p.kind)).toEqual(['toilets']);
    expect(auditVolume(sheet,level,{lines:label}).level.toilets).toHaveLength(1);
    paint(-7,30,8,30,0xffffffff);
    expect(dimensionFurniture(sheet,level,label)).toEqual([]);
  });
});
