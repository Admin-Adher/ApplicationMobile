import {describe,expect,it} from 'vitest';
import {insetSuite} from '../vercel-app/app/web/plan-reserve-workspace/volume-inset-suite';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing({flip=false,broken=false,arrow=true,steps=true,grid=false}={}){
  const width=2000,height=600,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const xy=(x:number,y:number)=>flip?[550.5-y,380.5-x]:[400.5+x,80.5+y];
  const point=(x:number,y:number)=>{
    const [u,v]=xy(x,y);
    return {x:u*100/width,y:v*100/height};
  };
  const line=(x:number,y:number,s:number,d:number)=>({a:point(x,y),b:point(s,d)});
  const rect=(x:number,y:number,w:number,h:number)=>[point(x,y),point(x+w,y),point(x+w,y+h),point(x,y+h)];
  const mark=(x:number,y:number)=>{
    const [u,v]=xy(x,y);
    pixels[Math.floor(v)*width+Math.floor(u)]=0xff000000;
  };
  const row=(x:number,y:number,s:number)=>{for(let i=x;i<=s;i++)mark(i,y);};
  const col=(x:number,y:number,d:number)=>{for(let i=y;i<=d;i++)mark(x,i);};
  for(const s of [-1,1]){
    row(10,12+2*s,154);
    row(110,60+2*s,154);
    col(11+2*s,12,60);
    col(154+2*s,12,broken?28:60);
    col(110+2*s,12,60);
  }
  if(arrow){
    col(116,18,31);
    row(115,30,117);
  }
  col(0,144,196);
  if(steps){
    for(const x of [-6,-12])col(x,grid?120:151,grid?218:187);
    for(const y of [151,187])row(-12,y,0);
  }
  const rim=line(0,0,168,0),face=line(0,0,0,244),side=line(168,0,168,244);
  const split=line(63,0,63,38),divider=line(110,12,110,60);
  const structuralWalls=[rim,face,side,split,divider,line(63,52,63,60),line(48,60,110,60),
    line(4,60,26,60),line(4,144,56,144),line(44,144,44,220)];
  const level:VolumeLevel={id:'a',label:'1',width,height,pins:[],rooms:[],
    footprints:[rect(0,0,168,300)],structuralWalls,
    basins:[rect(20,19,12,8),rect(41,19,12,8)],baths:[rect(73,18,31,16)],
    doors:[line(63,38,63,52),line(14,195,39,195)]};
  return {sheet:{width,height,pixels},level,structuralWalls,face,rim,side,divider,split,line};
}

describe('Measured offset bathroom and lateral landing',()=>{
  it('joins the inset, preserves the slab and cuts only verified panels and steps',()=>{
    for(const flip of [true,false]){
      const {sheet,level,face,rim,side,divider,split,structuralWalls}=drawing({flip});
      const result=insetSuite(sheet,level,()=>true)!;
      expect(result.add).toHaveLength(4);
      expect(result.sliding).toBeDefined();
      expect(result.access).toBeDefined();
      const {updated}=result;
      expect(updated.footprints).toBe(level.footprints);
      expect(updated.doors).toBe(level.doors);
      expect(updated.baths).toBe(level.baths);
      expect(updated.structuralWalls).toEqual(expect.arrayContaining([side,rim]));
      for(const l of [face,divider,split])expect(updated.structuralWalls).not.toContain(l);
      expect(structuralWalls).toHaveLength(10);
      expect(insetSuite(sheet,updated,()=>true)).toBeUndefined();
    }
  });
  it('retains the facade and divider for a lone stroke or an unbounded grid',()=>{
    for(const options of [{steps:false},{grid:true}]){
      const {sheet,level,face,divider}=drawing({...options,arrow:false});
      const result=insetSuite(sheet,level,()=>true)!;
      expect(result.access).toBeUndefined();
      expect(result.sliding).toBeUndefined();
      expect(result.updated.structuralWalls).toEqual(expect.arrayContaining([face,divider]));
    }
  });
  it('aligns the dressing return only when the two wall faces continue past the WC',()=>{
    for(const paired of [true,false]){
      const {sheet,level,structuralWalls,line}=drawing();
      const slope=line(56,88,54,112),leg=line(54,112,54,144),jamb=line(36,112,54,112);
      for(let y=88;y<=144;y++)for(const x of paired?[54,58]:[54])
        sheet.pixels[(80+y)*sheet.width+400+x]=0xff000000;
      const plan={...level,doors:[...level.doors!,line(19,112,36,112)],slidingAccess:[line(56,66,56,88)],
        structuralWalls:[...structuralWalls,slope,leg,jamb,line(4,144,61,144)]};
      const walls=insetSuite(sheet,plan,()=>true)!.updated.structuralWalls;
      expect(walls.includes(slope)).toBe(!paired);
      expect(walls.includes(leg)).toBe(!paired);
      expect(walls.includes(jamb)).toBe(!paired);
    }
  });
  it('declines missing faces, existing openings, blocked floors and absent evidence',()=>{
    const d=drawing({broken:true});
    expect(insetSuite(d.sheet,d.level,()=>true)).toBeUndefined();
    const {sheet,level,line}=drawing();
    expect(insetSuite(sheet,level,()=>false)).toBeUndefined();
    for(const extra of [{basins:[]},{doors:[]},{baths:[]},{passages:[line(84,12,103,12)]}])
      expect(insetSuite(sheet,{...level,...extra},()=>true)).toBeUndefined();
  });
});
