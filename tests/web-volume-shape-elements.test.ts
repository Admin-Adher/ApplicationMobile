import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {shapeExamples,shapeSignature} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-signatures';
import {shapeKinds} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-store';

function sample(){
  const width=400,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const box=(x:number,y:number,w:number,h:number)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
  const line=(y:number)=>({a:{x:10,y},b:{x:90,y}});
  for(let i=40;i<360;i++){
    for(let j=46;j<52;j++)pixels[j*width+i]=0xff000000;
    pixels[100*width+i]=0xff000000;
    for(let j=157;j<166;j++)if(j!==161)pixels[j*width+i]=0xff000000;
    for(let j=196;j<205;j++)if(j%3)pixels[j*width+i]=0xff000000;
    for(let j=240;j<330;j++)if((i+j)%7<2)pixels[j*width+i]=0xff000000;
  }
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],footprints:[box(2,2,96,96)],
    structuralWalls:[line(12),line(25)],sliders:[line(40)],doors:[line(50)],
    kitchens:[{top:box(20,60,55,14),sink:box(61,62,12,8),hob:box(38,62,12,8),seats:[box(22,75,6,6)]}]};
  return {sheet:{width,height,pixels},level,box};
}

describe('Measured architectural details and grouped furniture',()=>{
  it('measures separate elements without sending the extraction window',()=>{
    const {sheet,level}=sample();
    const examples=shapeExamples(sheet,level);
    for(const kind of ['wallFaces','partitionFaces','glazingFaces','doorFrames','islands','cooktops','doubleSinks','counterSeats']){
      const found=examples.filter(x=>x.sample.kind===kind);
      expect(found).toHaveLength(1);
      const {sample:s,quad}=found[0];
      expect(Object.keys(s).sort().join(',')).toBe('kind,values');
      expect(s.values).toHaveLength(24);
      expect(JSON.stringify(s.values)).toBe(JSON.stringify(shapeSignature(sheet,quad)));
    }
    expect(new Set(shapeKinds).size).toBe(shapeKinds.length);
  });
  it('cannot turn blank lines or cutouts into training examples',()=>{
    const {sheet,level}=sample();
    sheet.pixels.fill(0xffffffff);
    expect(shapeExamples(sheet,level)).toHaveLength(0);
  });
  it('keeps every seat within the viewer limit and a single bowl separate',()=>{
    const {sheet,level,box}=sample();
    level.kitchens![0].single=true;
    level.chairs=Array.from({length:146},(_,i)=>box(10+(i%25)*3,60+Math.floor(i/25)*3,3,3));
    const tags=shapeExamples(sheet,level).map(e=>e.sample.kind);
    expect(tags.filter(k=>k==='chairs')).toHaveLength(146);
    expect(tags.filter(k=>k==='singleSinks')).toHaveLength(1);
    expect(tags.filter(k=>k==='doubleSinks')).toHaveLength(0);
  });
});
