import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {loggiaSeating} from '../vercel-app/app/web/plan-reserve-workspace/volume-loggia-seating';

function fixture(reverse=1,angle=.21){
  const width=400,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const u=Math.cos(angle),v=Math.sin(angle);
  const p=(x:number,y:number)=>({x:(200.5+x*u*reverse-y*v)/4,y:(114.5+x*v*reverse+y*u)/3});
  const edge=(x:number,y:number,r:number,s:number)=>({a:p(x,y),b:p(r,s)});
  const slab=[p(-140,-45),p(140,-45),p(140,106),p(-140,106)];
  const level:VolumeLevel={width,height,id:'s',label:'',pins:[],rooms:[],footprints:[slab],
    openings:[edge(-40,0,40,0)],rails:[edge(-42,73,42,73)],
    sliders:[edge(-124,0,-40.5,0),edge(40.5,0,124,0)]};
  function plot(x:number,y:number){
    const t=p(x,y);
    pixels[Math.floor(t.y*3)*width+Math.floor(t.x*4)]=0xffbbbbbb;
  }
  function disc(x:number,y:number,r:number){
    for(let i=0;i<300;i++)plot(x+r*Math.cos(i*.021),y+r*Math.sin(i*.021));
  }
  function dining(count=4){
    disc(0,37,13);
    for(let k=0;k<count;k++){
      const a=k*Math.PI/2+.63;
      const mark=(x:number,y:number)=>plot(x*Math.cos(a)-y*Math.sin(a),37+x*Math.sin(a)+y*Math.cos(a));
      for(let i=0;i<=100;i++){
        mark(21,i/10-5);mark(10+i*.11,-5);mark(10+i*.11,5);
      }
    }
  }
  function seating(pair=true,table=true){
    if(table)disc(-12.5,13,3.3);
    for(const [x,y,a] of [[-23.5,24,-.64],[2.5,13,-.09]].slice(0,pair?2:1)){
      const mark=(r:number,s:number)=>plot(x+r*Math.cos(a)-s*Math.sin(a),y+r*Math.sin(a)+s*Math.cos(a));
      for(let i=0;i<=120;i++){
        for(const z of [-12,0,12])mark(i/10-6,z);
        mark(-6,i/5-12);mark(6,i/5-12);
      }
    }
  }
  const read=(l=level)=>loggiaSeating({width,height,pixels},l);
  return {read,level,dining,seating,edge,p};
}

describe('seating in a sheltered opening',()=>{
  it('finds four inward-facing chairs and one round table on an angled plan',()=>{
    for(const sign of [-1,1]){
      const {read,dining}=fixture(sign);
      dining();
      const out=read();
      expect(out.tables).toHaveLength(1);
      expect(out.chairs).toHaveLength(4);
      expect(out.sideTables).toBeUndefined();
      expect(read(out)).toBe(out);
    }
  });
  it('does not complete a partial table group or guess a missing bay',()=>{
    const {read,level,dining}=fixture();
    dining(3);
    expect(read()).toBe(level);
    dining();
    const cut={...level,sliders:level.sliders?.slice(0,1)};
    expect(read(cut)).toBe(cut);
  });
  it('keeps both individual backs and the round side table without duplicating them',()=>{
    for(const sign of [-1,1]){
      const {read,seating}=fixture(sign,-.39);
      seating();
      const out=read();
      expect(out.sideTables).toHaveLength(1);
      expect(out.armchairs).toHaveLength(2);
      expect(out.sittingPieces?.map(t=>t.ring)).toEqual(out.armchairs);
      expect(out.chairs).toBeUndefined();
      expect(read(out)).toBe(out);
    }
  });
  it('requires both chairs, the small table and the parallel rail',()=>{
    for(const [pair,disc] of [[true,false],[false,true]]){
      const {seating,read,level}=fixture();
      seating(pair,disc);
      expect(read()).toBe(level);
    }
    const {seating,read,level}=fixture();
    seating();
    const unguarded={...level,rails:[]};
    expect(read(unguarded)).toBe(unguarded);
  });
  it('rejects a wall, an existing table, a hole, and invalid pixels',()=>{
    const {read,level,dining,edge,p}=fixture();
    dining();
    const table=[p(-10,30),p(10,30),p(10,45),p(-10,45)];
    for(const blocked of [{...level,structuralWalls:[edge(-50,37,50,37)]},
      {...level,tables:[table]},{...level,footprints:[...level.footprints!,table]}]){
      expect(read(blocked)).toBe(blocked);
    }
    expect(loggiaSeating({width:200,height:200,pixels:new Uint32Array(2)},level)).toBe(level);
  });
});
