import {describe,expect,it} from 'vitest';
import {alignBasinPairs} from '../vercel-app/app/web/plan-reserve-workspace/volume-basin-pairs';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function fixture(angle=0,shift=.5){
  const width=210,height=160,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(100+x*c-y*s)*100/width,y:(80+x*s+y*c)*100/height});
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  const sink=(x:number,y:number)=>[point(x-6,y-4),point(x+6,y-4),point(x+6,y+4),point(x-6,y+4)];
  const sources=[sink(-10,shift),sink(10,-shift),sink(49,4)];
  for(let j=0;j<height;j++)for(let i=0;i<width;i++){
    const x=(i+.5-100)*c+(j+.5-80)*s,y=(j+.5-80)*c-(i+.5-100)*s;
    if(Math.abs(x)<26&&(Math.abs(y-5)<.97||Math.abs(y+12)<1.6))pixels[j*width+i]=0xff111111;
  }
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],basins:sources,
    structuralWalls:[line(-26,-12,26,-12)]};
  return {sheet:{width,height,pixels},level,sources,line,point};
}

describe('Measured paired basins',()=>{
  it.each([0,.42,-.33,Math.PI])('preserves the faucet side and moves the two centres symmetrically at %s radians',angle=>{
    const {sheet,level,sources,point}=fixture(angle,.36);
    const result=alignBasinPairs(sheet,level);
    expect(result[2]).toBe(sources[2]);
    expect(alignBasinPairs(sheet,{...level,basins:result})).toBe(result);
    for(let i=0;i<2;i++){
      const [a,b,c,d]=result[i],origin=point(i*20-10,0);
      expect(result[i]).not.toBe(sources[i]);
      expect(Math.hypot(((a.x+c.x)/2-origin.x)*2.1,((a.y+c.y)/2-origin.y)*1.6)).toBeLessThan(.25);
      expect(Math.hypot((b.x-a.x)*2.1,(b.y-a.y)*1.6)).toBeCloseTo(12);
      expect(Math.hypot((d.x-a.x)*2.1,(d.y-a.y)*1.6)).toBeCloseTo(8);
      expect((d.x-a.x)*2.1*(-Math.sin(angle))+(d.y-a.y)*1.6*Math.cos(angle)).toBeGreaterThan(7.98);
    }
  });
  it('does not alter a measured inset, a partition, a door or two independent sinks',()=>{
    const {sheet,level,sources,line,point}=fixture();
    const obstacle=line(0,-8,0,9);
    const top=[point(-22,-7),point(22,-7),point(22,9),point(-22,9)];
    for(const changes of [{insetCounters:[top]},{structuralWalls:[]},{doors:[obstacle]},
      {structuralWalls:[...level.structuralWalls!,obstacle]}]){
      expect(alignBasinPairs(sheet,{...level,...changes})).toBe(sources);
    }
    sheet.pixels.fill(0xffffffff);
    expect(alignBasinPairs(sheet,level)).toBe(sources);
  });
  it('leaves a staggered pair in place when the correction would exceed half a pixel',()=>{
    const {sheet,level,sources}=fixture(0,.69);
    expect(alignBasinPairs(sheet,level)).toBe(sources);
  });
});
