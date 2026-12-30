import {describe,expect,it} from 'vitest';
import {wcDoors} from '../vercel-app/app/web/plan-reserve-workspace/volume-wc-doors';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function enclosure(mode='',angle=0,sign=1){
  const width=2000,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(200.5+c*x-s*y*sign)*100/width,y:(125.5+s*x+c*y*sign)*100/height});
  const rect=(x:number,y:number,u:number,v:number)=>[point(x,y),point(x,v),point(u,v),point(u,y)];
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  for(let i=-65;i<=65;i++)for(let j=-65;j<=65;j++){
    const x=i*c+j*s,y=(j*c-i*s)*sign;
    const leaf=mode!=='leaf'&&Math.abs(x-20)<.87&&y>=-2&&y<=16;
    const arc=mode!=='arc'&&Math.abs(Math.hypot(x-20,y-16)-18)<.84&&x<12&&y<9;
    const jamb=mode!=='jamb'&&(x<=2||x>=20)&&y>=12&&y<=19;
    const sill=mode!=='sill'&&(Math.abs(y-13.5)<1||Math.abs(y-17.5)<1);
    if(leaf||arc||jamb||sill||mode==='wall'&&y>=12&&y<=19)pixels[(125+j)*width+i+200]=0xff333333;
  }
  const sheet={width,height,pixels};
  const wall=line(-12,16,39,16);
  const level:VolumeLevel={id:'a',label:'L',width,height,pins:[],rooms:[],structuralWalls:[wall],
    footprints:[rect(-55,-55,62,62)],basins:[rect(-4,-6,4,6)],toilets:[rect(36,4,24,-4)]};
  return {sheet,level,point,wall,line,rect};
}

describe('Opposite hand basin and WC',()=>{
  it.each([0,.31,-.42,Math.PI/2])('locates the swing without moving either fixture at angle %s',angle=>{
    for(const mirror of [-1,1]){
      const {sheet,wall,level,point}=enclosure('',angle,mirror);
      const result=wcDoors(sheet,level,()=>true);
      expect(result.gaps).toHaveLength(1);
      const {a,b}=result.gaps[0];
      expect(result.walls).toEqual([{a:wall.a,b:a},{a:b,b:wall.b}]);
      const near=(p:typeof a,x:number)=>Math.hypot((p.x-point(x,16).x)*20,(p.y-point(x,16).y)*3);
      expect(near(a,2)).toBeLessThan(3);
      expect(near(b,20)).toBeLessThan(2);
      expect(level.structuralWalls).toEqual([wall]);
      const out=auditVolume(sheet,level).level;
      expect(out.doors).toHaveLength(1);
      expect(out.basins).toEqual(level.basins);
      expect(out.toilets).toEqual(level.toilets);
      expect(auditVolume(sheet,out).level.doors).toEqual(out.doors);
    }
  });
  it.each(['wall','sill','leaf','arc','jamb'])('keeps the partition without sufficient evidence (%s)',mode=>{
    const {sheet,level}=enclosure(mode);
    expect(wcDoors(sheet,level,()=>true).gaps).toEqual([]);
  });
  it('never applies the rule through another wall, a floor gap or a vetoed opening',()=>{
    const {sheet,level,line,wall,rect}=enclosure();
    expect(wcDoors(sheet,level,()=>false).gaps).toEqual([]);
    for(const patch of [{basins:[]},{toilets:[]},{basins:[...level.basins!,...level.basins!]},
      {basins:[level.basins![0].slice().reverse()]},{structuralWalls:[wall,line(11,10,11,26)]},
      {structuralWalls:[wall,wall]},{passages:[line(1,16,21,16)]}]){
      expect(wcDoors(sheet,{...level,...patch},()=>true).gaps).toEqual([]);
    }
    for(const patch of [{footprints:[...level.footprints!,rect(10,15,12,17)]},{stairs:[rect(6,11,13,22)]}])
      expect(auditVolume(sheet,{...level,...patch}).level.doors?.length??0).toBe(0);
    for(const options of [{conservative:true},{watch:['door'] as const},{watch:['sanitary'] as const}])
      expect(auditVolume(sheet,level,options).level.structuralWalls).toEqual([wall]);
  });
});
