import {describe,expect,it} from 'vitest';
import { roomEnclosures } from '../lib/copilot/plan-enclosures';
import { inside } from '../lib/copilot/plan-extract-raster';

const width=560,height=360,view={width,height,transform:[1,0,0,1,0,0]};
function scan(){
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function stroke(x:number,y:number,a:number,b:number,level=0){
    for(let j=y;j<=b;j++)for(let i=x;i<=a;i++)pixels[j*width+i]=0xff000000+level*0x010101;
  }
  function box(x:number,y:number,w:number,h:number,level=0){
    for(const d of [0,3]){
      stroke(x+d,y+d,x+w-d,y+d,level);stroke(x+d,y+h-d,x+w-d,y+h-d,level);
      stroke(x+d,y+d,x+d,y+h-d,level);stroke(x+w-d,y+d,x+w-d,y+h-d,level);
    }
  }
  const detect=()=>roomEnclosures({pixels,width,height},view,[],[]);
  return {box,stroke,detect,pixels};
}

describe('Scanned rooms without text or vectors',()=>{
  it('keeps the physical enclosure across pale dimension lines',()=>{
    const r=scan();
    r.box(70,80,120,105);
    for(let i=90;i<180;i+=15)r.stroke(i,72,i,200,189);
    const original=r.pixels.slice(),found=r.detect();
    expect(found).toHaveLength(1);
    expect(inside({x:16,y:31},found[0])).toBe(true);
    expect(inside({x:31,y:45},found[0])).toBe(true);
    expect(r.pixels.every((p,i)=>p===original[i])).toBe(true);
  });
  it('keeps two adjacent rooms once each across passes and drops a small margin stamp',()=>{
    const r=scan();
    r.box(85,130,100,80);r.box(185,130,100,80);
    r.box(450,10,35,25);
    const rooms=r.detect();
    expect(rooms).toHaveLength(2);
    for(const x of [22,42])expect(rooms.filter(p=>inside({x,y:45},p))).toHaveLength(1);
  });
  it('does not turn a single light outline into paired walls',()=>{
    const r=scan();
    r.stroke(130,100,240,100,150);r.stroke(130,200,240,200,150);
    r.stroke(130,100,130,200,150);r.stroke(240,100,240,200,150);
    expect(r.detect()).toEqual([]);
  });
  it('does not inflate a single thick rule into two wall faces',()=>{
    const r=scan();
    r.stroke(130,100,240,101);r.stroke(130,199,240,200);
    r.stroke(130,100,131,200);r.stroke(239,100,240,200);
    expect(r.detect()).toEqual([]);
  });
  it('recovers large faint double partitions without any dark marks',()=>{
    const r=scan();
    r.box(110,90,90,80,188);
    expect(r.detect()).toHaveLength(1);
  });
});
