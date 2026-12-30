import {describe,expect,it} from 'vitest';
import {initialCamera,prepareVolumes,projectVolumes} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {wallEnds} from '../vercel-app/app/web/plan-reserve-workspace/volume-jamb-ends';
import {lightBuffer,wallGauge} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';
import type {WallTrace} from '../vercel-app/app/web/plan-reserve-workspace/volume-walls';

const p=(x:number,y:number)=>({x,y});
const line=(x:number,y:number,u:number,v:number)=>({a:p(x,y),b:p(u,v)});
const overhead=89.98*Math.PI/180;

function render(walls:WallTrace[],gauge:number,gaps:WallTrace[]=[]) {
  const pixels=new Uint8ClampedArray(160*160*4);
  const mesh=lightBuffer(160,160,pixels,gauge/.065*Math.cos(overhead),overhead,false,true);
  const cap=wallEnds(gaps,overhead,gauge,walls);
  for(const {a,b} of walls)mesh.strip(a,b,gauge,0,1,undefined,undefined,cap(a,b),cap(b,a));
  mesh.finish();
  return (x:number,y:number)=>pixels[4*(y*160+x)+3]===255;
}

describe('Wall thickness and corner returns at close range',()=>{
  it.each([8,16,40])('fills the complete square corner at a thickness of %s px',gauge=>{
    const walls=[line(12,80,80,80),line(80,80,80,148)];
    for(const input of [walls,walls.map(({a,b})=>({a:b,b:a})).reverse()]) {
      const solid=render(input,gauge);
      let missing=0;
      for(let x=80-gauge/2;x<80+gauge/2;x++)
        for(let y=80-gauge/2;y<80+gauge/2;y++)if(!solid(x,y))missing++;
      expect(missing).toBe(0);
      expect(solid(80+gauge/2,80-gauge/2)).toBe(false);
      expect(solid(80+gauge/2-1,79-gauge/2)).toBe(false);
    }
  });

  it('resolves bearings before foreshortening and never joins across a gap',()=>{
    for(const angle of [14,37,77,89.98])for(const yaw of [-1.4,0,.79,2.4]) {
      const tilt=angle*Math.PI/180;
      const xy=(x:number,y:number)=>p(x*Math.cos(yaw)-y*Math.sin(yaw),
        (x*Math.sin(yaw)+y*Math.cos(yaw))*Math.sin(tilt));
      const wall={a:xy(-50,0),b:xy(0,0)};
      const turn={a:xy(0,0),b:xy(0,40)};
      const cap=wallEnds([],tilt,30,[wall,turn]);
      expect(cap(wall.b,wall.a)).toBe(15);
      expect(cap(turn.a,turn.b)).toBe(15);
      for(const other of [{...turn,a:xy(0,1)}, {a:xy(0,0),b:xy(15,35)}]) {
        expect(wallEnds([],tilt,30,[wall,other])(wall.b,wall.a)).toBeLessThan(15);
      }
    }
  });

  it('prioritises a doorway at a return and leaves the threshold clear at high zoom',()=>{
    const gap=line(48,80,112,80);
    const sides=[line(8,80,48,80),line(112,80,152,80)];
    const corner=line(48,80,48,140);
    const cap=wallEnds([gap],overhead,32,[...sides,corner]);
    expect(cap(sides[0].b,sides[0].a)).toBe(0);
    expect(cap(sides[1].a,sides[1].b)).toBe(0);
    const solid=render(sides,32,[gap]);
    for(let x=48;x<112;x++)expect(solid(x,80)).toBe(false);
    expect(solid(47,80)).toBe(true);
    expect(solid(112,80)).toBe(true);
  });

  it.each([2.4,2.7,3.8,12])('keeps the wall footprint through tilt and zoom at a ceiling of %s m',ceilingMeters=>{
    const levels=prepareVolumes([{id:'s',label:'S',width:200,height:100,rooms:[],pins:[],
      metersPerWidth:40,ceilingMeters,structuralWalls:[line(20,40,70,40)],
      footprints:[[p(5,5),p(95,5),p(95,95),p(5,95)]]}],'s');
    for(const elevation of [14,45,80,89.98]) {
      for(const zoom of [1,4,8,16]) {
        const [floor]=projectVolumes(levels,{...initialCamera,yaw:0,elevation,zoom},900,600,'s',true);
        const {a,b}=floor.walls[0];
        const gauge=wallGauge(floor.nominalRise,floor.tilt);
        const metres=gauge*20/(b.x-a.x);
        expect(metres).toBeGreaterThan(.15);
        expect(metres).toBeLessThan(.20);
        expect(metres).toBeCloseTo(.1755,6);
      }
    }
  });
});
