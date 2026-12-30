import {describe,expect,it} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {isolatedWC} from '../vercel-app/app/web/plan-reserve-workspace/volume-wc-isolated';

function fixture({angle=0,broken=false,short=false,access=false,covered=false,noSpine=false}={}){
  const width=2000,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(400+c*x-s*y)*100/width,y:(200+s*x+c*y)*100/height});
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  for(let i=-85;i<85;i++)for(let j=-85;j<85;j++){
    const x=(i+.5)*c+(j+.5)*s,y=-(i+.5)*s+(j+.5)*c;
    const face=Math.abs(y)<1.1&&x>=-16&&x<=16&&(!broken||x<6||access);
    const spine=!noSpine&&Math.abs(y+6)<1;
    const corner=access?Math.abs(Math.abs(x+13)-2.5)<.8&&y>0&&(!broken||y>4):
      Math.abs(x+14)<1.1&&y>=-6&&y<=20;
    if(face||spine||corner||covered&&Math.abs(x)<20&&y>0)pixels[(200+j)*width+400+i]=0xff090909;
  }
  const back=line(-60,-6,60,-6),left=line(-14,short?-.5:-6,-14,38),right=line(15,-6,15,12);
  const walls=access?[back,line(-18,0,55,0),line(-13,4,-13,30)]:[back,left,right];
  const level:VolumeLevel={id:'a',label:'',rooms:[],pins:[],width,height,
    footprints:[[point(-100,-100),point(100,-100),point(100,100),point(-100,100)]],
    structuralWalls:walls,toilets:[[point(-4,0),point(4,0),point(4,13),point(-4,13)]],
    doors:access?[]:[line(15,12,15,27)],sideAccess:access?[line(-13,30,-13,52)]:[]};
  return {sheet:{width,height,pixels},level,point,line,walls};
}

describe('Lining and short return at isolated toilets',()=>{
  it('uses the printed face on rotated sheets and connects only an ink-supported corner',()=>{
    for(const angle of [0,.38,-1.2])for(const short of [false,true]){
      const {level,sheet,walls,point}=fixture({angle,short});
      const result=isolatedWC(sheet,level,()=>true)!;
      expect(result.repairs).toHaveLength(1);
      expect(result.updated.structuralWalls).toHaveLength(4);
      const [spine,returnWall,opposite]=result.updated.structuralWalls;
      expect(spine).toBe(walls[0]);
      expect(opposite).toBe(walls[2]);
      expect(returnWall.a.x).toBeCloseTo(point(-14,-6).x);
      expect(returnWall.a.y).toBeCloseTo(point(-14,-6).y);
      expect(result.updated.doors).toBe(level.doors);
      expect(result.updated.toilets).toBe(level.toilets);
      expect(isolatedWC(sheet,result.updated,()=>true)).toBeUndefined();
    }
  });
  it('keeps an existing backing and ends the double-lined return at the measured side entrance',()=>{
    const {sheet,level,walls,point}=fixture({access:true});
    const result=isolatedWC(sheet,level,()=>true)!;
    expect(result.updated.structuralWalls).toHaveLength(3);
    expect(result.updated.structuralWalls[1]).toBe(walls[1]);
    expect(result.updated.structuralWalls[2]).toEqual({a:point(-13,0),b:point(-13,30)});
    expect(result.updated.sideAccess).toBe(level.sideAccess);
    expect(isolatedWC(sheet,result.updated,()=>true)).toBeUndefined();
    expect(isolatedWC(sheet,{...level,sideAccess:[]},()=>true)).toBeUndefined();
  });
  it('rejects gaps, opposing pans, crossings, filled ink, missing evidence and vetoed repairs',()=>{
    for(const opt of [{broken:true},{access:true,broken:true},{noSpine:true},{covered:true}]){
      const {level,sheet}=fixture(opt);
      expect(isolatedWC(sheet,level,()=>true)).toBeUndefined();
    }
    const {sheet,level,line,walls,point}=fixture();
    const other=[point(4,-11),point(-4,-11),point(-4,-24),point(4,-24)];
    for(const patch of [
      {doors:[]},{toilets:[...level.toilets!,other]},{structuralWalls:[...walls,line(8,-6,8,2)]},
      {slidingAccess:[line(-6,-2,8,-2)]},{openings:[line(-3,-8,-3,8)]},
    ])expect(isolatedWC(sheet,{...level,...patch},()=>true)).toBeUndefined();
    expect(isolatedWC(sheet,level,()=>false)).toBeUndefined();
  });
  it('keeps the normal slab and fixture collision gate, watch list and conservative mode',()=>{
    const {sheet,level,point}=fixture();
    expect(auditVolume(sheet,level).level.structuralWalls).toHaveLength(4);
    const basin=[point(-6,-3),point(-2,-3),point(-2,1),point(-6,1)];
    expect(auditVolume(sheet,{...level,basins:[basin]}).level.structuralWalls).toHaveLength(3);
    expect(auditVolume(sheet,level,{watch:['wall']}).level.structuralWalls).toHaveLength(3);
    expect(auditVolume(sheet,level,{conservative:true}).level.structuralWalls).toHaveLength(3);
  });
});
