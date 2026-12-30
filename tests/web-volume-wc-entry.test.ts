import {describe,expect,it} from 'vitest';
import {wcEntry} from '../vercel-app/app/web/plan-reserve-workspace/volume-wc-entry';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function entry(mode='',angle=0,sign=1){
  const width=2000,height=320,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(210.5+c*x-s*y*sign)*100/width,y:(142.5+s*x+c*y*sign)*100/height});
  const rect=(x:number,y:number,u:number,v:number)=>[point(x,y),point(x,v),point(u,v),point(u,y)];
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  for(let i=-74;i<=74;i++)for(let j=-74;j<=74;j++){
    const x=i*c+j*s,y=(j*c-i*s)*sign;
    const leaf=mode!=='leaf'&&Math.abs(x+17)<.94&&y>=-7&&y<=18;
    const arc=mode!=='arc'&&Math.abs(Math.hypot(x+17,y+6)-24)<.88&&x<=-17&&y>=-6;
    const sill=mode!=='sill'&&Math.abs(y+7)<1.76;
    const barrier=mode==='wall'&&Math.abs(y+7)<6;
    if(leaf||arc||sill||barrier)pixels[(142+j)*width+i+210]=0xff131313;
  }
  const sheet={width,height,pixels};
  const wall=line(-69,-7,4,-7);
  const level:VolumeLevel={id:'a',label:'L',width,height,pins:[],rooms:[],structuralWalls:[wall],
    footprints:[rect(-76,-52,65,56)],basins:[rect(-4,-6,4,6)],toilets:[rect(37,4,25,-4)]};
  const gap=line(-41,-7,-17,-7);
  const supports=[line(-69,-7,-41,-7),line(-17,-7,4,-7)];
  const secondary=line(-54,-8.5,-4,-5.5);
  const known={...level,doors:[gap],structuralWalls:[...supports,secondary]};
  return {sheet,level,point,wall,line,gap,supports,secondary,known};
}

describe('Entry swing beside an enclosed washroom',()=>{
  it.each([0,.27,-.49,Math.PI/2])('opens only the printed span under rotation %s',angle=>{
    for(const mirror of [-1,1]){
      const {sheet,wall,level,gap}=entry('',angle,mirror);
      const result=wcEntry(sheet,level,()=>true);
      expect(result.gaps).toHaveLength(1);
      const {a,b}=result.gaps[0];
      expect(result.walls).toEqual([{a:wall.a,b:a},{a:b,b:wall.b}]);
      const distance=(p:typeof a,q:typeof a)=>Math.hypot((p.x-q.x)*20,(p.y-q.y)*3.2);
      expect(distance(a,gap.a)).toBeLessThan(2);
      expect(distance(b,gap.b)).toBeLessThan(2);
      expect(level.structuralWalls).toEqual([wall]);
      const updated={...level,structuralWalls:result.walls,doors:result.gaps};
      expect(wcEntry(sheet,updated,()=>true)).toEqual({walls:result.walls,gaps:[]});
    }
  });

  it.each([0,.3,Math.PI/2])('cuts a confirmed duplicate without counting another door at %s',angle=>{
    const {sheet,known,secondary,supports}=entry('',angle);
    const out=wcEntry(sheet,known,()=>true);
    expect(out.gaps).toEqual([]);
    expect(out.walls).toHaveLength(4);
    expect(out.walls.slice(0,2)).toEqual(supports);
    expect(out.walls[2].a).toEqual(secondary.a);
    expect(out.walls[3].b).toEqual(secondary.b);
    expect(wcEntry(sheet,{...known,structuralWalls:out.walls},()=>true).walls).toBe(out.walls);
  });

  it.each(['leaf','arc','sill','wall'])('requires the complete drawing (%s)',mode=>{
    const {sheet,level,known}=entry(mode);
    for(const input of [level,known]){
      expect(wcEntry(sheet,input,()=>true)).toEqual({walls:input.structuralWalls,gaps:[]});
    }
  });

  it('respects vetoes, competing openings and missing or ambiguous fixtures',()=>{
    const {sheet,line,level,known,gap}=entry();
    for(const input of [level,known]){
      expect(wcEntry(sheet,input,()=>false).walls).toBe(input.structuralWalls);
      for(const patch of [{basins:[]},{toilets:[]},{basins:[...level.basins!,...level.basins!]},
        {basins:[level.basins![0].slice().reverse()]},{passages:[gap]},
        {structuralWalls:[...input.structuralWalls!,line(-25,-20,-25,19)]}]){
        const blocked={...input,...patch};
        expect(wcEntry(sheet,blocked,()=>true)).toEqual({walls:blocked.structuralWalls,gaps:[]});
      }
    }
  });

  it('never transfers a known opening to a parallel partition or an unsupported span',()=>{
    const {sheet,known,supports,line,secondary}=entry();
    for(const walls of [[...supports,line(-56,-10,-1,-10)], [...supports,secondary,secondary],
      [supports[0],secondary],[...supports,line(-30,-7,-14,-7)]]){
      expect(wcEntry(sheet,{...known,structuralWalls:walls},()=>true).walls).toBe(walls);
    }
  });
});
