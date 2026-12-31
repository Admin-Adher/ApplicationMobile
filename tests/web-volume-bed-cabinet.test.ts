import {describe,expect,it} from 'vitest';
import {footCabinet} from '../vercel-app/app/web/plan-reserve-workspace/volume-bed-cabinet';

const point=(x:number,y:number)=>({x:x/5,y:y/5});
const bed=[point(170,100),point(250,100),point(250,190),point(170,190)];
function sheet(omit='',slope=1){
  const width=500,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const mark=(x:number,y:number,shade:number)=>{pixels[y*width+x]=0xff000000+(255-shade)*0x10101;};
  if(omit!=='all')for(let x=170;x<=310;x++){
    mark(x,235,70);
    if(omit!=='edge')mark(x,236,70);
    if(omit!=='back')mark(x,260,200);
    for(let y=237;y<260;y++){
      if(omit!=='hatch'&&((x+y*slope)%8===0||omit==='clear'))mark(x,y,42);
      if(omit!=='ends'&&(x===170||x===310))mark(x,y,70);
    }
  }
  return {width,height,pixels};
}

describe('Low cabinet opposite the bed',()=>{
  it('finds both stops and the measured depth for either hatch direction',()=>{
    for(const sign of [-1,1]){
      expect(footCabinet(sheet('',sign),bed)).toEqual([
        point(310,259),point(170,259),point(170,235),point(310,235)]);
    }
  });
  it('rejects blank paper, incomplete edges, solid fills and plain wall lines',()=>{
    for(const omit of ['all','edge','back','ends','hatch','clear']){
      expect(footCabinet(sheet(omit),bed)).toBeUndefined();
    }
  });
  it('does not place a unit behind the head or beside a degenerate bed',()=>{
    expect(footCabinet(sheet(),[bed[2],bed[3],bed[0],bed[1]])).toBeUndefined();
    expect(footCabinet(sheet(),[bed[0],bed[0],bed[2],bed[3]])).toBeUndefined();
  });
});
