import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {serviceStair} from '../vercel-app/app/web/plan-reserve-workspace/volume-service-stair';

function utility({flip=false,blank=false,filled=false,bridge=false,noTap=false,solid=false}={}){
  const width=flip?550:2000,height=flip?2000:550;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:(flip?80.5+y:500.5-x)*100/width,y:(flip?500.5-x:80.5+y)*100/height});
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  function ink(x:number,y:number,X:number,Y:number,color=0xff040404){
    for(let i=x;i<=X;i++)for(let j=y;j<=Y;j++){
      const p=point(i,j);
      pixels[Math.floor(p.y*height/100)*width+Math.floor(p.x*width/100)]=color;
    }
  }
  const head=line(-13,0,50,0),spine=line(0,0,0,91),end=line(-11,6,-11,107);
  const top=line(0,22,23,22),leg=line(18,22,18,53);
  const main=line(-12,104,30,104),echo=line(-11,107,5,107);
  const notch=line(1,214,7,214),side=line(50,140,50,307);
  const walls=[head,spine,end,top,leg,main,echo,notch,side,line(1,104,1,307),
    line(50,0,50,44),line(50,64,50,121),line(50,296,1,296)];
  ink(0,0,7,91);
  ink(46,0,50,44);
  ink(0,0,50,1);
  ink(0,5,50,7);
  if(bridge)ink(0,2,50,4);
  ink(-11,90,7,91);
  ink(25,7,25,22);
  ink(7,22,25,24);
  ink(18,24,21,49);
  ink(7,36,21,37);
  ink(7,49,21,51);
  ink(19,51,19,84);
  ink(7,84,19,84);
  if(!blank)for(let y=67;y<=79;y+=5)for(let k=0;k<=9;k++)ink(8+k,y+k,8+k,y+k);
  for(const z of [55,65])ink(8,z,18,z);
  for(const z of [9,16])ink(z,55,z,65);
  if(!noTap)ink(7,60,13,60);
  if(filled)ink(8,55,18,65);
  ink(-12,104,30,107);
  ink(1,211,7,217);ink(7,214,21,214);
  ink(41,237,50,249);ink(49,249,50,296);
  if(solid)ink(40,249,50,296);
  const level:VolumeLevel={id:'a',label:'',rooms:[],pins:[],width,height,structuralWalls:walls,
    footprints:[[point(-45,-20),point(95,-20),point(95,332),point(-45,332)]],
    stairs:[[point(39,107),point(7,107),point(7,220),point(39,220)]],
    stairRuns:[{steps:18,ascent:-1}],doors:[line(50,44,50,64),line(50,121,50,140)]};
  return {sheet:{width,height,pixels},level,head,spine,top,leg,main,echo,notch,side,walls,line,ink};
}

describe('Service room beside a numbered flight',()=>{
  it.each([true,false])('joins a masked landing stroke to a square pier without blocking an entrance, flipped %s',flip=>{
    const {sheet,level,main,ink,line}=utility({flip});
    ink(41,97,51,107);
    ink(42,98,50,106,0xff808080);
    ink(36,104,41,107);
    const run=()=>serviceStair(sheet,level,()=>true)!.updated;
    expect(run().posts).toBeUndefined();
    ink(32,104,33,106,0xffdcdcdc);
    const result=run();
    expect(result.posts).toHaveLength(1);
    expect(result.posts![0].square).toBe(true);
    expect(result.posts![0].a.x).toBeCloseTo(line(41,102,51,102).a.x,7);
    expect(result.structuralWalls).not.toContain(main);
    expect(result.doors).toBe(level.doors);
    expect(result.stairs).toBe(level.stairs);
    expect(serviceStair(sheet,{...level,passages:[line(30,104,44,104)]},()=>true)!.updated.posts).toBeUndefined();
    ink(41,97,51,107,0xffffffff);
    expect(run().posts).toBeUndefined();
  });
  it('distinguishes the counter and three furniture outlines from walls without moving the stairs or the doors',()=>{
    for(const flip of [true,false]){
      const {sheet,level,head,spine,top,leg,main,echo,notch,side}=utility({flip});
      const result=serviceStair(sheet,level,()=>true)!;
      const {updated}=result;
      expect(updated.serviceSinks).toHaveLength(1);
      expect(updated.serviceCounters).toHaveLength(1);
      expect(updated.serviceCabinets).toHaveLength(3);
      expect(updated.basins).toBeUndefined();
      expect(updated.openings).toHaveLength(1);
      expect(updated.thresholds).toHaveLength(1);
      expect(updated.structuralWalls).toEqual(expect.arrayContaining([main,spine]));
      for(const line of [top,leg,echo,head,side,notch])expect(updated.structuralWalls).not.toContain(line);
      expect(updated.doors).toBe(level.doors);
      expect(updated.stairs).toBe(level.stairs);
      expect(updated.stairRuns).toBe(level.stairRuns);
      expect(serviceStair(sheet,updated,()=>true)).toBeUndefined();
    }
  });
  it('keeps a filled header or a solid footing when the line evidence changes',()=>{
    const {sheet,level,head,side}=utility({bridge:true,solid:true});
    const result=serviceStair(sheet,level,()=>true)!;
    expect(result.opening).toBeUndefined();
    expect(result.updated.thresholds).toBeUndefined();
    expect(result.updated.structuralWalls).toEqual(expect.arrayContaining([head,side]));
  });
  it('recognises a clipped tread after recovering two lower treads, only at the same pitch',()=>{
    const {sheet,level,notch,line}=utility();
    const run=(foot:number)=>{
      const {a,b}=line(7,foot,39,foot);
      return serviceStair(sheet,{...level,stairs:[[...level.stairs![0].slice(0,2),a,b]],
        stairRuns:[{steps:20,ascent:-1}]},()=>true)!.updated.structuralWalls;
    };
    expect(run(232)).not.toContain(notch);
    expect(run(230)).toContain(notch);
    expect(serviceStair(sheet,{...level,stairRuns:[{steps:18,ascent:-1,arrival:true}]},()=>true)).toBeUndefined();
  });
  it('requires a hatched worktop and a distinct empty bowl with tap',()=>{
    for(const option of [{blank:true},{filled:true},{noTap:true}]){
      const {sheet,level}=utility(option);
      expect(serviceStair(sheet,level,()=>true)).toBeUndefined();
    }
  });
  it('does not alter incomplete, conflicting or vetoed geometry',()=>{
    const {sheet,level,walls,line}=utility();
    for(const patch of [{stairRuns:[{steps:18}]},{doors:level.doors!.slice(0,1)},
      {structuralWalls:[...walls,line(0,72,48,72)]},{openings:[line(17,35,17,42)]}]){
      expect(serviceStair(sheet,{...level,...patch},()=>true)).toBeUndefined();
    }
    expect(serviceStair(sheet,level,()=>false)).toBeUndefined();
  });
});
