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

// A narrow front crossed by a dimension, with one return against a wall
// and the other free. Draw through the local frame of the bed.
function builtIn(turn=0,pair=false,omit=''){
  const width=500,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const [dx,dy]=[[1,0],[0,1],[-1,0],[0,-1]][turn];
  const xy=(u:number,v:number)=>[250.5+dx*u-dy*v,250.5+dy*u+dx*v];
  const at=(u:number,v:number)=>{
    const [x,y]=xy(u,v);
    return point(x,y);
  };
  const mark=(u:number,v:number,shade:number)=>{
    const [x,y]=xy(u,v);
    pixels[Math.floor(y)*width+Math.floor(x)]=0xff000000+(255-shade)*0x10101;
  };
  const half=pair?62:34;
  for(let u=-85;u<=90;u++){
    if(omit!=='front'){
      mark(u,114,25);
      mark(u,115,74);
    }
    if(omit!=='back'){
      mark(u,134,115);
      mark(u,135,180);
    }
    for(let v=116;v<134;v++){
      if(omit!=='hatch'&&(omit!=='partial'||u>0)&&(u+v*(turn%2?1:-1))%7===0)mark(u,v,38);
      if(omit!=='return'&&u<=-84)mark(u,v,220);
      if(omit!=='stop'&&u>=89)mark(u,v,86);
      if(omit!=='dimension'&&(u===75||u===76))mark(u,v,190);
    }
  }
  return {sheet:{pixels,width,height},bed:[at(-half,0),at(half,0),at(half,80),at(-half,80)],
    expected:[at(90,133),at(-83,133),at(-83,115),at(90,115)]};
}

describe('Long fitted units with measured end caps',()=>{
  it('finds the same limits in front of one bed or a pair in each orientation',()=>{
    for(const turn of [0,1,2,3])for(const pair of [true,false]){
      const {sheet,bed,expected}=builtIn(turn,pair);
      const actual=footCabinet(sheet,bed);
      expect(actual).toHaveLength(4);
      expected.forEach((p,i)=>{
        expect(actual![i].x).toBeCloseTo(p.x,6);
        expect(actual![i].y).toBeCloseTo(p.y,6);
      });
    }
  });
  it('never needs the dimension stroke and never uses it to replace a missing return',()=>{
    const clear=builtIn(0,false,'dimension');
    expect(footCabinet(clear.sheet,clear.bed)).toHaveLength(4);
    for(const omit of ['front','back','hatch','partial','stop','return']){
      const {sheet,bed}=builtIn(1,false,omit);
      expect(footCabinet(sheet,bed)).toBeUndefined();
    }
  });
});
