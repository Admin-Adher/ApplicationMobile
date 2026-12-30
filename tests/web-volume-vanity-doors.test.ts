import {describe,expect,it} from 'vitest';
import {vanityDoors} from '../vercel-app/app/web/plan-reserve-workspace/volume-vanity-doors';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(mode='',angle=0,mirror=1){
  const width=2000,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(210.5+c*x-s*y*mirror)*100/width,y:(133.5+s*x+c*y*mirror)*100/height});
  const sink=(y:number)=>[point(-4,y-6),point(-4,y+6),point(4,y+6),point(4,y-6)];
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  for(let i=-65;i<=65;i++)for(let j=-65;j<=65;j++){
    const x=i*c+j*s,y=(j*c-i*s)*mirror+16;
    const leaf=mode!=='leaf'&&Math.abs(x-29)<.78&&y>=0&&y<17.5;
    const arc=mode!=='arc'&&y>=0&&x<=29&&Math.abs(Math.hypot(29-x,y)-17)<.76;
    const threshold=mode!=='sill'&&Math.abs(y)<1.1;
    const hatch=mode==='hatch'&&y>=-11&&y<=-2;
    if(leaf||threshold||hatch||arc&&(mode!=='short'||y<9))pixels[(133+j)*width+i+210]=0xff090909;
  }
  const sheet={width,height,pixels},wall=line(38,-16,-7,-16);
  const level:VolumeLevel={id:'a',label:'L',width,height,pins:[],rooms:[],structuralWalls:[wall],
    footprints:[],basins:[sink(0),sink(21)],doors:[]};
  return {sheet,level,point,wall,line,sink};
}

describe('Doors at the ends of a double vanity',()=>{
  it.each([0,.27,-.41,Math.PI/2])('checks each end independently at angle %s',angle=>{
    for(const mirror of [-1,1]){
      const {sheet,level,point}=sample('',angle,mirror);
      const result=vanityDoors(sheet,level,()=>true);
      expect(result.gaps).toHaveLength(1);
      expect(result.walls).toHaveLength(2);
      const near=(p:typeof result.gaps[0]['a'],x:number)=>Math.hypot((p.x-point(x,-16).x)*20,(p.y-point(x,-16).y)*3);
      expect(near(result.gaps[0].a,12)).toBeLessThan(2);
      expect(near(result.gaps[0].b,29)).toBeLessThan(2);
      expect(level.structuralWalls).toHaveLength(1);
      const again=vanityDoors(sheet,{...level,structuralWalls:result.walls,doors:result.gaps},()=>true);
      expect(again.gaps).toEqual([]);
      expect(again.walls).toBe(result.walls);
    }
  });
  it.each(['leaf','arc','short','sill','hatch'])('requires independent swing evidence (%s)',mode=>{
    const {sheet,level}=sample(mode);
    expect(vanityDoors(sheet,level,()=>true).gaps).toEqual([]);
  });
  it('only trims a coincident partial obstruction of an existing door',()=>{
    const {sheet,level,line}=sample();
    const known={...level,doors:[line(12,-16,29,-16)]};
    const face=line(-8,-14,21,-14);
    const result=vanityDoors(sheet,{...known,structuralWalls:[face]},()=>true);
    expect(result.gaps).toEqual([]);
    expect(result.walls).toHaveLength(1);
    expect(result.walls[0].b.x).toBeCloseTo(line(0,0,12,-14).b.x);
    for(const wall of [line(-8,-12.5,21,-12.5),line(20,-19,20,-11),line(13,-15,26,-15)]){
      const other={...known,structuralWalls:[wall]};
      expect(vanityDoors(sheet,other,()=>true).walls).toBe(other.structuralWalls);
    }
  });
  it('rejects ambiguous pairs, intersections and vetoed openings',()=>{
    const {sheet,level,line,wall,sink}=sample();
    expect(vanityDoors(sheet,level,()=>false).walls).toBe(level.structuralWalls);
    for(const patch of [{basins:[sink(0)]},{basins:[sink(0),sink(21),sink(25)]},
      {posts:[line(18,-16,22,-16)]},{passages:[line(12,-16,29,-16)]},
      {structuralWalls:[wall,line(20,-25,20,15)]},{structuralWalls:[wall,wall]},
      {doors:[line(16,-16,33,-16)]},{structuralWalls:[]}]){
      expect(vanityDoors(sheet,{...level,...patch},()=>true).gaps).toEqual([]);
    }
  });
});
