import {describe,expect,it} from 'vitest';
import {dressingPassages} from '../vercel-app/app/web/plan-reserve-workspace/volume-dressing';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(mode='',angle=0,mirror=1){
  const width=2000,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(210.5+c*x-s*y*mirror)*100/width,y:(133.5+s*x+c*y*mirror)*100/height});
  const rect=(x:number,y:number,u:number,v:number)=>[point(x,y),point(x,v),point(u,v),point(u,y)];
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  for(let i=-85;i<=85;i++)for(let j=-85;j<=85;j++){
    const x=i*c+j*s+10,y=(j*c-i*s)*mirror;
    const edge=Math.abs(Math.abs(x)-3)<.8&&mode!=='edge';
    const middle=Math.abs(x)<.79&&mode!=='middle';
    const stop=Math.min(Math.abs(y-6),Math.abs(y-28))<=1&&mode!=='stop';
    const continuation=(y>30||y<3)&&mode!=='pocket';
    if((Math.abs(x)<4&&(edge||middle||stop||continuation||mode==='solid'))||
       (mode==='obstacle'&&x>=4&&x<=9))pixels[(133+j)*width+i+210]=0xff090909;
  }
  const sheet={width,height,pixels},entry=line(0,0,18,0);
  const wall=line(-10,-40,-10,66),other=line(-8.5,50,-8.5,0);
  const level:VolumeLevel={id:'a',label:'L',width,height,pins:[],rooms:[],structuralWalls:[wall,other],
    footprints:[rect(-55,-55,62,70)],basins:[rect(-6,-23,2,-11)],toilets:[rect(34,-13,22,-21)],doors:[entry]};
  return {sheet,level,point,wall,line,entry};
}

describe('Passage beside a small washroom',()=>{
  it.each([0,.27,-.41,Math.PI/2])('opens all coincident faces only between printed stops at angle %s',angle=>{
    for(const mirror of [-1,1]){
      const {sheet,level,point,entry}=sample('',angle,mirror);
      const result=dressingPassages(sheet,level,[entry],()=>true);
      expect(result.gaps).toHaveLength(1);
      expect(result.walls).toHaveLength(4);
      const near=(p:typeof entry.a,y:number)=>Math.hypot((p.x-point(-10,y).x)*20,(p.y-point(-10,y).y)*3);
      expect(near(result.gaps[0].a,6)).toBeLessThan(2);
      expect(near(result.gaps[0].b,28)).toBeLessThan(2);
      expect(level.structuralWalls).toHaveLength(2);
      expect(level.doors).toEqual([entry]);
      expect(dressingPassages(sheet,{...level,structuralWalls:result.walls},[entry],()=>true).gaps).toEqual([]);
    }
  });
  it.each(['edge','middle','stop','pocket','solid','obstacle'])('requires complete evidence (%s)',mode=>{
    const {sheet,level,entry}=sample(mode);
    expect(dressingPassages(sheet,level,[entry],()=>true).gaps).toEqual([]);
  });
  it('respects fixtures, separate entrances and floor vetoes',()=>{
    const {sheet,level,entry,line,wall}=sample();
    expect(dressingPassages(sheet,level,[entry],()=>false).gaps).toEqual([]);
    for(const patch of [{basins:[]},{toilets:[]},{basins:level.basins!.concat(level.basins!)},
      {structuralWalls:[wall,line(-15,12,10,12)]},{structuralWalls:[]},{posts:[line(-10,14,-10,16)]}]){
      expect(dressingPassages(sheet,{...level,...patch},[entry],()=>true).gaps).toEqual([]);
    }
  });
});
