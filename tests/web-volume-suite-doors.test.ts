import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {suiteDoors} from '../vercel-app/app/web/plan-reserve-workspace/volume-suite-doors';
import {printedCorners} from '../vercel-app/app/web/plan-reserve-workspace/volume-printed-corners';

function fixture(reverse=false,mode='door'){
  const width=1000,height=800,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const x0=410,y0=425;
  const pt=(x:number,y:number)=>({x:(x0+x+.5)/10,y:(y0+(reverse?-y:y)+.5)/8});
  const line=(x:number,y:number,end:number,z:number)=>({a:pt(x,y),b:pt(end,z)});
  const rect=(x:number,y:number,u:number,v:number)=>[pt(x,y),pt(x,v),pt(u,v),pt(u,y)];
  const level:VolumeLevel={id:'level',label:'',width,height,pins:[],rooms:[],
    footprints:[rect(-150,-150,260,150)],beds:[-80,0,80].map(x=>rect(x,-100,x+43,-67)),
    structuralWalls:[line(-36,0,54,0)]};
  const dot=(x:number,y:number)=>{pixels[(y0+(reverse?-y:y))*width+x0+x]=0xff000000;};
  if(mode==='corner'){
    level.structuralWalls=[line(0,0,0,52),line(31,-31,65,-31)];
    for(let i=0;i<32;i++)for(let d=-2;d<=2;d++){dot(d,-i);dot(i,-31+d);}
  }else{
    for(let i=-36;i<=54;i++)for(let d=-2;d<=2;d++)if(i<0||i>20||mode==='solid')dot(i,d);
    for(let i=0;i<=20;i++)if(mode!=='noLeaf')dot(0,i);
    if(mode!=='noArc')for(let i=0;i<=80;i++)dot(Math.round(20*Math.cos(i*Math.PI/160)),Math.round(20*Math.sin(i*Math.PI/160)));
  }
  return {sheet:{pixels,width,height},level,line,rect};
}

describe('Doors and partition corners on repeated residential plans',()=>{
  for(const reversed of [false,true])it('separates jambs with an isolated leaf and arc, mirrored '+reversed,()=>{
    const {sheet,level}=fixture(reversed);
    const copy=structuredClone(level),next=suiteDoors(sheet,level);
    expect(next.doors).toHaveLength(1);
    expect(next.structuralWalls).toHaveLength(2);
    expect(suiteDoors(sheet,next)).toBe(next);
    expect(level).toEqual(copy);
  });
  it('does not open a solid partition or invent a missing leaf or arc',()=>{
    for(const mode of ['noArc','noLeaf','solid']){
      const {sheet,level}=fixture(false,mode);
      expect(suiteDoors(sheet,level)).toBe(level);
    }
  });
  it('honours protected fixtures, crossings, measured walls, existing access and missing support',()=>{
    const {sheet,level,line,rect}=fixture();
    for(const patch of [{sliders:[line(-2,0,22,0)]},{stairs:[rect(5,-5,15,12)]},{footprints:[rect(-80,-80,80,-1)]},
        {structuralWalls:[line(-36,0,54,0),line(10,0,10,26)]},{structuralWalls:[{...line(-36,0,54,0),widthPct:.2}]}]){
      const input={...level,...patch};
      expect(suiteDoors(sheet,input)).toBe(input);
    }
  });
  it('joins two short legs only where the drawing supports their full length',()=>{
    const {sheet,level,line}=fixture(false,'corner');
    const next=printedCorners(sheet,level);
    expect(next.structuralWalls).toHaveLength(4);
    expect(printedCorners(sheet,next)).toBe(next);
    const protectedLevel={...level,doors:[line(0,-29,0,-13)]};
    expect(printedCorners(sheet,protectedLevel)).toBe(protectedLevel);
    sheet.pixels.fill(0xffffffff,399000,412000);
    expect(printedCorners(sheet,level)).toBe(level);
  });
});