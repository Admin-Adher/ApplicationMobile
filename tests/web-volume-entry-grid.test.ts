import {describe,expect,it} from 'vitest';
import {entryGrid} from '../vercel-app/app/web/plan-reserve-workspace/volume-entry-grid';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

type Options={angle?:number;mirror?:boolean;reverse?:boolean;solid?:'main'|'cross';noTail?:boolean;noCap?:boolean};
function entry({angle=0,mirror,reverse,solid,noTail,noCap}:Options={}){
  const width=320,height=240,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const cos=Math.cos(angle),sin=Math.sin(angle),flip=mirror?-1:1;
  const at=(x:number,y:number)=>({x:100*(160+cos*x-sin*y*flip)/width,y:100*(120+sin*x+cos*y*flip)/height});
  const line=(x:number,y:number,u:number,v:number)=>({a:at(x,y),b:at(u,v)});
  const jambs=[line(-15,0,0,0),line(24,0,39,0)];
  const returns=[line(27,-35,27,27),line(39,27,39,-35)];
  const main=line(-15,0,39,27),cross=line(-4.5,0,-15,21);
  const cap=line(27,27,39,27);
  const known=[...jambs,...returns,line(47,-20,61,-13)];
  const walls=[main,...known,cross];
  const level:VolumeLevel={id:'a',label:'1',width,height,pins:[],rooms:[],structuralWalls:walls,
    doors:[reverse?line(24,0,0,0):line(0,0,24,0)]};
  for(let j=0;j<height;j++)for(let i=0;i<width;i++){
    const dx=i+.5-160,dy=j+.5-120;
    const x=dx*cos+dy*sin,y=flip*(dy*cos-dx*sin);
    const long=Math.abs(y-(x+15)/2),short=Math.abs(x+4.5+y/2);
    const along=long<.85&&(x<=39||!noTail);
    const across=short<.85&&(y>=0||!noTail);
    if(along||across)pixels[j*width+i]=0xff777777;
    if((solid==='main'&&long<2&&x<=39)||(solid==='cross'&&short<2&&y>=0)||
      (!noCap&&x>=26&&x<=40&&y>=23&&y<=28))pixels[j*width+i]=0xff000000;
  }
  return {sheet:{width,height,pixels},level,known,cap,walls};
}

describe('Construction axes crossing a returned entry',()=>{
  it('only removes the paired axes and closes the printed return, independently of sheet orientation',()=>{
    for(const angle of [0,.45,1.67,-2.9])for(const mirror of [false,true]){
      const {level,sheet,known,cap,walls}=entry({angle,mirror,reverse:mirror});
      const result=entryGrid(sheet,level,()=>true);
      expect(result).toEqual([...known,cap]);
      expect(walls).toHaveLength(known.length+2);
      expect(entryGrid(sheet,{...level,structuralWalls:result},()=>true)).toBe(result);
    }
  });
  it('keeps real angled partitions even with a fine extension along the same axis',()=>{
    for(const solid of ['main','cross'] as const){
      const {level,sheet,walls}=entry({solid});
      expect(entryGrid(sheet,level,()=>true)).toBe(walls);
    }
  });
  it('requires the pair, a door, both extensions, the end stroke and clearance',()=>{
    for(const options of [{noTail:true},{noCap:true}]){
      const {level,sheet,walls}=entry(options);
      expect(entryGrid(sheet,level,()=>true)).toBe(walls);
    }
    const {level,sheet,walls,cap}=entry();
    expect(entryGrid(sheet,level,()=>false)).toBe(walls);
    expect(entryGrid(sheet,{...level,doors:[]},()=>true)).toBe(walls);
    for(const structuralWalls of [walls.slice(1),walls.slice(0,-1),[...walls,cap]])
      expect(entryGrid(sheet,{...level,structuralWalls},()=>true)).toBe(structuralWalls);
  });
});
