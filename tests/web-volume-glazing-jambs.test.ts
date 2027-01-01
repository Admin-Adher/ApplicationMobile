import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {loungeGlazing} from '../vercel-app/app/web/plan-reserve-workspace/volume-lounge-glazing';

function drawing(){
  const width=800,height=640,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const at=(x:number,y:number)=>({x:(400.5+x)*100/width,y:(300.5+y)*100/height});
  const rect=(x:number,y:number,u:number,v:number)=>[at(x,y),at(u,y),at(u,v),at(x,v)];
  const line=(x:number,y:number,u:number,v:number)=>({a:at(x,y),b:at(u,v)});
  const ink=(x:number,y:number)=>{pixels[(300+y)*width+400+x]=0xff000000;};
  for(let x=-90;x<=90;x++){
    ink(x,64);ink(x,71);
    for(let y=65;y<=70-[0,1,2,2,1][Math.min(4,Math.floor((x+90)/36))];y++)ink(x,y);
  }
  for(const x of [-90,90])for(let y=51;y<=84;y++)ink(x,y);
  for(const x of [-36,0,36])for(let i=-5;i<=5;i++)ink(x+i,61);
  const level:VolumeLevel={width,height,id:'one',label:'',pins:[],rooms:[],
    footprints:[rect(-150,-250,150,150)],structuralWalls:[line(-95,67,95,67)],
    sofas:[rect(-49,-42,49,-25)],lowTables:[rect(-21,-10,21,10)]};
  return {sheet:{width,height,pixels},level,at,line};
}

describe('Printed continuation at a sliding jamb',()=>{
  it('respects a shallow continuation without suppressing the printed leaves',()=>{
    for(const dir of [-1,1]){
      const {sheet,level,at,line}=drawing();
      const wall=line(dir*84,64,dir*128,64);
      level.structuralWalls!.push(wall);
      const next=loungeGlazing(sheet,level,()=>true);
      expect(next?.sliders).toHaveLength(1);
      expect(next?.sliders[0].panels).toBe(5);
      expect(next?.walls).toContainEqual(wall);
      expect(next?.sliders[0][dir===1?'b':'a'].x).toBeCloseTo(at(dir*84,0).x);
    }
  });
  it('rejects a deeper overlap, a crossing wall, a blocked threshold or missing support',()=>{
    const {sheet,level,line}=drawing();
    for(const wall of [line(81,64,128,64),line(84,39,84,86),line(84,64,128,65)]){
      const other={...level,structuralWalls:[...level.structuralWalls!,wall]};
      expect(loungeGlazing(sheet,other,()=>true)).toBeUndefined();
    }
    expect(loungeGlazing(sheet,{...level,doors:[line(84,64,90,64)]},()=>true)).toBeUndefined();
    expect(loungeGlazing(sheet,level,()=>false)).toBeUndefined();
  });
});
