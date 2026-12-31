import {describe,expect,it} from 'vitest';
import {adjacentGlazing} from '../vercel-app/app/web/plan-reserve-workspace/volume-adjacent-glazing';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

function drawing(mirrored=false){
  const width=400,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:(mirrored?width-x:x)/4,y:y/4});
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const mark=(x:number,y:number,w:number,h=1,color=0xff000000)=>{
    for(let i=x;i<x+w;i++)for(let j=y;j<y+h;j++)pixels[j*width+(mirrored?width-i:i)]=color;
  };
  mark(40,197,185);mark(40,201,185);
  mark(194,198,30,3);
  mark(171,204,16);mark(184,205,3);mark(183,206,2);
  mark(164,130,1,71);mark(224,175,1,26);
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    footprints:[[point(8,8),point(392,8),point(392,392),point(8,392)]],
    // The far return is rounded one pixel short of the continuous rail.
    structuralWalls:[line(158,200,227,200),line(164,130,164,200),line(224,175,224,199)],
    sliders:[{...line(40,200,160,200),panels:3}]};
  return {sheet:{width,height,pixels},level,mark,line};
}

describe('A short sliding bay beside a longer track',()=>{
  for(const mirror of [false,true]){
    it('keeps the measured returns and opens only the two leaves, reflected '+mirror,()=>{
      const {sheet,level,line}=drawing(mirror);
      const before=structuredClone(level);
      const result=auditVolume(sheet,level);
      expect(level).toEqual(before);
      expect(result.level.sliders).toEqual([...level.sliders!,{...line(164,200,224,200),panels:2}]);
      expect(result.level.structuralWalls).toEqual([...level.structuralWalls!.slice(1),
        line(160,200,164,200),line(224,200,227,200)]);
      expect(result.report.remaining).toBe(0);
      expect(adjacentGlazing(sheet,result.level,()=>true)).toBeUndefined();
    });
  }

  it('rejects a solid wall, an unbroken channel, a missing rail or an unconfirmed travel mark',()=>{
    for(const [x,y,w,h,ink] of [
      [164,198,60,3,0xff000000],[194,198,30,3,0xffffffff],[164,197,60,1,0xffffffff],
      [171,204,16,3,0xffffffff],[171,205,16,2,0xffffffff],
    ]){
      const {sheet,level,mark}=drawing();
      mark(x,y,w,h,ink);
      expect(adjacentGlazing(sheet,level,()=>true)).toBeUndefined();
    }
  });

  it('respects manual checks, unsupported spans, intervening access and missing jambs',()=>{
    const {sheet,level,line}=drawing();
    expect(auditVolume(sheet,level,{watch:['glazing']}).level.sliders).toEqual(level.sliders);
    expect(auditVolume(sheet,level,{conservative:true}).level.sliders).toEqual(level.sliders);
    expect(adjacentGlazing(sheet,level,p=>p.x<48||p.x>49)).toBeUndefined();
    expect(adjacentGlazing(sheet,{...level,doors:[line(170,200,210,200)]},()=>true)).toBeUndefined();
    expect(adjacentGlazing(sheet,{...level,structuralWalls:level.structuralWalls!.slice(0,2)},()=>true)).toBeUndefined();
  });

  it('renders a single middle post for two leaves and keeps the three-leaf fallback',()=>{
    function profile(panels?:number){
      const rgba=new Uint8ClampedArray(200*100*4);
      const mesh=lightBuffer(200,100,rgba,60,.75,false,false);
      mesh.slider({x:10,y:80},{x:190,y:80},14,panels);
      return [70,100,130].map(x=>rgba[(200*50+x)*4]<150);
    }
    expect(profile(2)).toEqual([false,true,false]);
    expect(profile()).toEqual([true,false,true]);
  });
});
