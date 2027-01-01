import {describe,it,expect} from 'vitest';
import {washerSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-washer-symbols';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function symbol(lip=true,wall=true,rotate=false){
  const width=2000,height=100,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:x/20,y});
  const index=(x:number,y:number)=>rotate?(101-x)*width+y:y*width+x;
  const black=(x:number,y:number)=>{pixels[index(x,y)]=0xff000000;};
  const base:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    footprints:[[p(0,0),p(99,0),p(99,99),p(0,99)]],
    structuralWalls:[rotate?{a:p(40,0),b:p(40,99)}:{a:p(0,40),b:p(99,40)}]};
  if(wall)for(let x=2;x<100;x++)black(x,40);
  for(let k=43;k<=58;k++){black(43,k);black(58,k);black(k,43);black(k,58);}
  if(lip)for(let k=45;k<57;k++){black(k,59);pixels[index(k,58)]=0xff777777;}
  const sheet={pixels,width,height};
  return {sheet,base,out:washerSymbols(sheet,base)};
}
describe('Laundry symbols',()=>{
  it('places a single front loader against a backing, facing the bowed stroke',()=>{
    for(const rotate of [true,false]){
      const {out,sheet}=symbol(true,true,rotate);
      expect(out.fittings).toHaveLength(1);
      const machine=out.fittings![0], [a,,c,d]=machine.ring;
      expect(machine.kind).toBe('washer');
      expect(rotate?(d.x-a.x)*20:d.y-a.y).toBeCloseTo(15,4);
      expect(rotate?c.x:d.y).toBeCloseTo(rotate?58.3/20:58.3,3);
      expect(washerSymbols(sheet,out)).toBe(out);
    }
  });
  it('rejects plain squares and symbols missing the backing',()=>{
    for(const [lip,wall] of [[false,true],[false,false],[true,false]]){
      const {out,base}=symbol(lip,wall);
      expect(out).toBe(base);
    }
  });
});
