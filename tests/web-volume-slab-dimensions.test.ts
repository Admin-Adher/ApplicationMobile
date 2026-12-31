import {describe,expect,it} from 'vitest';
import {slabDimensions} from '../vercel-app/app/web/plan-reserve-workspace/volume-slab-dimensions';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function layout(rotate=false,double=true,grey=true){
  const width=1000,height=1000,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const index=(x:number,y:number)=>rotate?(999-x)*1000+y:y*1000+x;
  const point=(x:number,y:number)=>rotate?{x:y/10,y:(1000-x)/10}:{x:x/10,y:y/10};
  const line=(a:number,b:number,c:number,d:number)=>({a:point(a,b),b:point(c,d)});
  const rect=(a:number,b:number,c:number,d:number)=>[point(a,b),point(c,b),point(c,d),point(a,d)];
  for(let x=100;x<=280;x++){
    pixels[index(x,300)]=0xff111111;
    if(double)pixels[index(x,303)]=0xff111111;
    if(grey)for(let y=305;y<350;y++)pixels[index(x,y)]=0xffe6e6e6;
  }
  const outline=[[100,304],[150,304],[151,316],[153,333],[180,334],[220,334],
    [241,334],[268,335],[280,334],[280,300],[280,100],[100,100]].map(([x,y])=>point(x,y));
  const level:VolumeLevel={id:'a',label:'a',width,height,pins:[],rooms:[],
    structuralWalls:[line(100,300,220,300),line(280,297,280,100)],
    footprints:[outline],roofPatches:[rect(80,100,100,300)]};
  return {sheet:{width,height,pixels},level,rect,line,point};
}

describe('Dimension along an exposed facade',()=>{
  for(const rotated of [false,true])it('trims just the unsupported step, rotated '+rotated,()=>{
    const {sheet,level,point}=layout(rotated);
    const copy=structuredClone(level);
    const result=slabDimensions(sheet,level);
    expect(result.footprints![0]).toHaveLength(6);
    expect(result.footprints![0]).toContainEqual(point(280,304));
    expect(result.structuralWalls).toBe(level.structuralWalls);
    expect(result.roofPatches).toBe(level.roofPatches);
    expect(level).toEqual(copy);
    expect(slabDimensions(sheet,result)).toBe(result);
  });

  it('requires both tracks, a return and a grey surface',()=>{
    for(const {sheet,level} of [layout(false,false),layout(false,true,false)]){
      expect(slabDimensions(sheet,level)).toBe(level);
    }
    const {sheet,level}=layout();
    const missing={...level,structuralWalls:level.structuralWalls!.slice(0,1)};
    expect(slabDimensions(sheet,missing)).toBe(missing);
  });

  it('preserves stairs, doors, walls, furniture and real terrace slabs',()=>{
    const {sheet,level,rect,line}=layout();
    const q=rect(190,309,220,321);
    for(const add of [{decks:[q]},{beds:[q]},{stairs:[q]},{doors:[line(190,307,224,317)]},
      {structuralWalls:[...level.structuralWalls!,line(180,333,268,333)]}]){
      const changed={...level,...add};
      expect(slabDimensions(sheet,changed)).toBe(changed);
    }
  });
});
