import {describe,expect,it} from 'vitest';
import {bathSurrounds} from '../vercel-app/app/web/plan-reserve-workspace/volume-bath-surrounds';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(turn=0,mirror=false,fault=''){
  const width=2000,height=320,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const u=[1,0,-1,0][turn],v=[0,1,0,-1][turn],sign=mirror?-1:1;
  const x=(s:number,t:number)=>200+u*s-v*t*sign;
  const y=(s:number,t:number)=>150+v*s+u*t*sign;
  const p=(s:number,t:number)=>({x:(x(s,t)+.5)*100/width,y:(y(s,t)+.5)*100/height});
  const line=(s:number,t:number,l:number,r:number)=>({a:p(s,t),b:p(l,r)});
  const box=(s:number,t:number,l:number,r:number)=>[p(s,t),p(l,t),p(l,r),p(s,r)];
  const ink=(s:number,t:number)=>{pixels[y(s,t)*width+x(s,t)]=0xff171717;};
  for(let t=0;t<=52;t++){
    ink(0,t);
    if(fault!=='broken'||t<11||t>23)ink(24,t);
    if(fault==='solid')ink(25,t);
    if(t>=6&&t<=46){ink(4,t);ink(20,t);}
    for(let s=1;s<24;s++){
      if(!t||t===52)ink(s,t);
      if(s>=4&&s<=20){
        if(t===6||t===46)ink(s,t);
        if(t>=6&&t<=46)continue;
      }
      if(fault!=='bare'&&(t+(fault==='parallel'?0:s))%6===0)ink(s,t);
    }
  }
  const level:VolumeLevel={id:'a',label:'A',width,height,pins:[],rooms:[],
    footprints:[box(-20,-20,90,90)],baths:[box(4,6,20,46)],
    structuralWalls:[line(0,0,0,52),line(-4,0,25,0),line(0,52,75,52)],
    slidingAccess:[line(25,0,48,0)]};
  return {sheet:{width,height,pixels},level,box,line,p};
}

describe('Separate bath surround in a recess',()=>{
  it.each([0,1,2,3])('fits the printed edge without an adjacent vanity, quarter turn %i',turn=>{
    for(const mirror of [true,false]){
      const {sheet,level,p}=drawing(turn,mirror);
      const original=JSON.stringify(level);
      const {walls,surrounds}=bathSurrounds(sheet,level);
      expect(surrounds).toHaveLength(1);
      expect(walls).toBe(level.structuralWalls);
      expect(surrounds[0][0]).toEqual(p(0,0));
      expect(surrounds[0][2].x).toBeCloseTo(p(24,52).x,1);
      expect(surrounds[0][2].y).toBeCloseTo(p(24,52).y,1);
      expect(JSON.stringify(level)).toBe(original);
      expect(bathSurrounds(sheet,{...level,bathSurrounds:surrounds}).surrounds).toHaveLength(0);
    }
  });

  it.each(['bare','parallel','broken','solid'])('rejects an unsupported apron (%s)',fault=>{
    const {sheet,level}=drawing(0,false,fault);
    expect(bathSurrounds(sheet,level).surrounds).toHaveLength(0);
  });

  it('respects openings, walls, nearby fixtures and holes in the floor',()=>{
    const {sheet,level,line,box}=drawing();
    const walls=level.structuralWalls!,cut=line(17,0,37,8),edge=box(22,16,36,23);
    for(const change of [{slidingAccess:[cut]},{doors:[cut]},{structuralWalls:walls.slice(0,2)},
      {structuralWalls:[...walls,cut]},{insetCounters:[edge]},{footprints:[...level.footprints!,edge]}]){
      expect(bathSurrounds(sheet,{...level,...change}).surrounds).toHaveLength(0);
    }
  });
});
