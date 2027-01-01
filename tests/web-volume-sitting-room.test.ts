import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {sittingRoom} from '../vercel-app/app/web/plan-reserve-workspace/volume-sitting-room';

function fixture(sign:number){
  const width=400,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(200.5+x*sign)/4,y:(114.5+y)/3});
  const rect=(x:number,y:number,r:number,s:number)=>[p(x,y),p(r,y),p(r,s),p(x,s)];
  const chairs=[23.35,54.7].map(x=>rect(x,79.8,x+16.3,61.3));
  const level:VolumeLevel={width,height,id:'s',label:'',pins:[],rooms:[],armchairs:chairs,
    sofas:[rect(0,0,76.2,19.5),[p(0,19.5),p(0,56),p(19,56),p(19,19.5)]],lowTables:[rect(34,33,70,49)]};
  function plot(x:number,y:number,ink=0xffdddddd){
    pixels[Math.floor(114.5+y)*width+Math.floor(200.5+x*sign)]=ink;
  }
  function draw(x:number,y:number,r:number,s:number){
    for(let i=0;i<420;i++){
      const a=x+(r-x)*i/420,b=y+(s-y)*i/420;
      plot(a,y);plot(a,s);plot(x,b);plot(r,b);
    }
  }
  function disc(x:number,y:number,r:number){
    for(let i=0;i<120;i++)plot(x+r*Math.cos(i*.053),y+r*Math.sin(i*.053),0xff000000);
  }
  const read=(l=level)=>sittingRoom({width,height,pixels},l);
  return {read,level,disc,draw};
}

describe('sectional seating group',()=>{
  it('does not replace a single or unprinted chair and ignores an unsupported lamp',()=>{
    const {read,draw,disc,level}=fixture(1);
    disc(9.7,68.55,4);
    expect(read()).toBe(level);
    draw(23.35,61.3,39.65,79.8);
    expect(read()).toBe(level);
    draw(54.7,61.3,71,79.8);
    expect(read().sittingPieces?.map(p=>p.kind)).toEqual(['seat','seat']);
    expect(read({...level,sofas:level.sofas?.slice(0,1)}).sittingPieces).toBeUndefined();
  });
  it('registers reflected symbols separately without duplicating seats or tables',()=>{
    for(const sign of [-1,1]){
      const {read,draw,disc,level}=fixture(sign);
      draw(23.35,61.3,39.65,79.8);draw(54.7,61.3,71,79.8);
      draw(-5.7,-2.7,105.5,85.2);draw(78.4,3.3,87.65,17.1);draw(91.6,34.3,101.5,58.4);
      disc(9.7,68.55,9.76);disc(9.7,68.55,4);disc(47.62,77.25,4.55);
      const l=read();
      expect(l.sittingPieces?.map(p=>p.kind)).toEqual(['seat','seat','end','bench','standingLamp','round','tableLamp']);
      expect(l.rugs).toHaveLength(1);
      expect(l.armchairs).toBe(level.armchairs);
      expect(read(l)).toBe(l);
      expect(read({...level,sideTables:[l.sittingPieces![5].ring]}).sittingPieces?.some(p=>p.kind==='round')).toBe(false);
    }
  });
});
