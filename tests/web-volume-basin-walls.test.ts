import {describe,expect,it} from 'vitest';
import {basinWalls} from '../vercel-app/app/web/plan-reserve-workspace/volume-basin-walls';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function cubicle(partial=false,angle=0,mode=''){
  const width=2000,height=320,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(310.5+c*x-s*y)*100/width,y:(138.5+s*x+c*y)*100/height});
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const box=(x:number,y:number,u:number,v:number)=>[point(x,y),point(x,v),point(u,v),point(u,y)];
  const back=line(-11,-42,-11,partial?5:31),top=line(-11,-14,36,-14);
  const bottom=line(partial?-4:-11,16,36,16),spur=line(-16,4,3,4),extra=line(-4,-6,-6,57);
  const access=line(9,16,25,16);
  const walls=[back,top,bottom,...(partial?[]:[spur,extra])];
  const basin=box(-4,-6,4,6),pan=box(37,-4,24,4);
  const level:VolumeLevel={id:'x',label:'L',width,height,pins:[],rooms:[],structuralWalls:walls,
    footprints:[box(-60,-65,60,65)],basins:[basin],toilets:[pan],passages:[access]};
  for(let i=-65;i<=65;i++)for(let j=-65;j<=65;j++){
    const x=i*c+j*s,y=j*c-i*s;
    const rail=Math.abs(x+8)<=1.4&&y>=-15&&y<=17&&(mode!=='break'||Math.abs(y-9)>3);
    const ends=(Math.abs(y+14)<=1.3||Math.abs(y-16)<=1.3)&&(x>=-4||mode!=='no-corner');
    const lip=Math.abs(x-4)<1.1&&Math.abs(y)<6;
    const tap=x>=-3&&x<=.8&&Math.abs(y)<.84;
    if(rail||ends||(mode!=='no-basin'&&(lip||tap))||mode==='solid')pixels[(138+j)*width+i+310]=0xff101010;
  }
  return {sheet:{width,height,pixels},level,point,line,box,back,top,bottom,access,walls,pan};
}

describe('Printed hand basin backings',()=>{
  it.each([0,.31,-.42,Math.PI/2])('clips only intrusions inside a supported cubicle at angle %s',angle=>{
    const {sheet,level,walls,point,access}=cubicle(false,angle);
    const result=basinWalls(sheet,level);
    expect(result).toHaveLength(walls.length);
    expect(result.slice(0,3)).toEqual(walls.slice(0,3));
    expect(result[3].a).toEqual(walls[3].a);
    expect(result[3].b.x).toBeCloseTo(point(-11,4).x,6);
    expect(result[3].b.y).toBeCloseTo(point(-11,4).y,6);
    expect(result[4].a).toEqual(walls[4].b);
    expect(result[4].b.x).toBeCloseTo(point(-4-44/63,16).x,6);
    expect(result[4].b.y).toBeCloseTo(point(-4-44/63,16).y,6);
    expect(level.passages).toEqual([access]);
    expect(basinWalls(sheet,{...level,structuralWalls:result})).toBe(result);
  });
  it.each([0,.31,Math.PI/2])('joins a short corner on the printed stroke at angle %s',angle=>{
    const {sheet,level,walls,top,bottom,point}=cubicle(true,angle);
    const result=basinWalls(sheet,level);
    expect(result).toHaveLength(walls.length+1);
    expect(result[0]).toEqual({a:walls[0].a,b:top.a});
    expect(result[2]).toBe(top);
    expect(result[3].a).toEqual(result[1].b);
    expect(result[3].b).toEqual(bottom.b);
    for(const [p,q] of [[result[1].a,point(-8,-14)],[result[1].b,point(-8,16)]])
      expect(Math.hypot((p.x-q.x)*20,(p.y-q.y)*3.2)).toBeLessThan(1.1);
    expect(basinWalls(sheet,{...level,structuralWalls:result})).toBe(result);
  });
  it.each(['break','no-corner','no-basin','solid'])('keeps an ambiguous drawing intact with %s',mode=>{
    const {sheet,level,walls}=cubicle(true,0,mode);
    expect(basinWalls(sheet,level)).toBe(walls);
  });
  it.each([false,true])('preserves openings, holes and unrelated fixtures, partial=%s',partial=>{
    const {sheet,level,walls,box,line,pan}=cubicle(partial);
    const gap=[line(-9,0,-9,12)];
    for(const patch of [{doors:gap},{suiteAccess:gap},{halls:gap},{slidingAccess:gap},{sideAccess:gap},
      {sliders:gap},{passages:gap},{stairs:[box(-10,1,-7,7)]},{footprints:[]},
      {footprints:[...level.footprints!,box(-9,-7,-7,3)]},{toilets:[]},{toilets:[pan,pan]},
      {toilets:[pan.slice().reverse()]},{basins:[...level.basins!,box(-4,15,4,27)]}]){
      expect(basinWalls(sheet,{...level,...patch})).toBe(walls);
    }
    expect(basinWalls(sheet,{...level,structuralWalls:walls.slice(1)})).toEqual(walls.slice(1));
  });
});
