import {describe,expect,it} from 'vitest';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

function sample(mirror:boolean,tilt:number,yaw:number,equipped:boolean,blue=false,detail=true,ceiling=2.7,single?:true,hobStyle?:'outlined'){
  const width=620,height=466,scale=120;
  const point=(x:number,y:number,z=0)=>{
    x=(x-2)*(mirror?-1:1);
    y-=.6;
    return {
      x:width/2+scale*(x*Math.cos(yaw)-y*Math.sin(yaw)),
      y:height/2+scale*((x*Math.sin(yaw)+y*Math.cos(yaw))*Math.sin(tilt)+(.5-z)*Math.cos(tilt)),
    };
  };
  const rect=(a:number,b:number,c:number,d:number)=>[point(a,b),point(c,b),point(c,d),point(a,d)];
  const seats=[];
  if(equipped)for(const x of [.15,.78])for(const y of [-.08,1.28]){
    const back=y<0?-.5:1.7;
    seats.push([point(x,back),point(x,y),point(x+.4,y),point(x+.4,back)]);
  }
  const pixels=new Uint8ClampedArray(width*height*4);
  const unit=scale*Math.cos(tilt);
  const mesh=lightBuffer(width,height,pixels,ceiling*unit,tilt,blue,detail,2.7*unit);
  mesh.kitchen({single,hobStyle,top:rect(0,0,4,1.2),sink:rect(3,.1,3.9,.63),seats,
    hob:equipped?rect(1.55,.1,2.45,.64):undefined});
  return (x:number,y:number,z:number,channel=3)=>{
    const p=point(x,y,z);
    return pixels[(Math.floor(p.x)+width*Math.floor(p.y))*4+channel];
  };
}

describe('Kitchen island cutaway',()=>{
  it('renders one central drain in a single bowl and two drains in a double bowl',()=>{
    // Look past the spout so that it cannot hide the central drain.
    for(const mirror of [false,true]){
      const single=sample(mirror,1.32,-Math.PI/3,false,false,true,2.7,true);
      const double=sample(mirror,1.32,-Math.PI/3,false,false,true);
      for(const x of [3.234,3.666]){
        expect(single(x,.36,.87,0)).toBeLessThan(160);
        expect(double(x,.36,.87,0)).toBeGreaterThan(190);
      }
      expect(single(3.45,.36,.87,0)).toBeGreaterThan(190);
    }
  });
  for(const mirror of [false,true]){
    it('keeps the dining end open and the slab at counter height, mirrored '+mirror,()=>{
      for(const ceiling of [2.4,3.3]){
        const read=sample(mirror,.16,0,true,false,true,ceiling);
        const cabinet=sample(mirror,.16,0,false,false,true,ceiling);
        expect(cabinet(.66,.6,.35)).toBe(255);
        expect(read(.66,.6,.35)).toBe(0);
        expect(read(.66,0,.89)).toBe(255);
        expect(read(.66,0,.93)).toBe(0);
        expect(read(3,.6,.35)).toBe(255);
        // The double bowl has an offset post and a spout over the first well.
        expect(read(3.351,.598,1.12)).toBe(255);
        expect(read(3.261,.36,1.17)).toBe(255);
        expect(read(3.45,.598,1.12)).toBe(0);
        const single=sample(mirror,.16,0,true,false,true,ceiling,true);
        expect(single(3.45,.598,1.12)).toBe(255);
        expect(single(3.45,.36,1.17)).toBe(255);
        expect(single(3.351,.598,1.12)).toBe(0);
      }
    });
    it('shows two wells and only the supplied hob and stools, mirrored '+mirror,()=>{
      for(const blue of [false,true]){
        const read=sample(mirror,1.36,-.18,true,blue,!blue);
        const bare=sample(mirror,1.36,-.18,false,blue,!blue);
        for(const x of [.35,.98])for(const y of [-.29,1.49]){
          expect(read(x,y,.65)).toBe(255);
          expect(bare(x,y,.65)).toBe(0);
        }
        for(const x of [3.18,3.72]){
          expect(read(x,.28,.865,0)).toBeLessThan(160);
          expect(bare(x,.28,.865,0)).toBeLessThan(160);
        }
        for(const [x,y] of [[1.71,.25],[1.71,.49],[2,.37],[2.29,.25],[2.29,.49]]){
          expect(read(x,y,.94,0)).toBeLessThan(175);
          expect(bare(x,y,.9,0)).toBeGreaterThan(200);
          expect(read(x+(x===2 ? .07 : .05),y,.94,0)).toBeLessThan(90);
        }
      }
    });
  }
});

describe('Cooktop with no printed burner count',()=>{
  it('keeps the outline panel dark without projecting burner discs, including mirrored views',()=>{
    for(const mirror of [false,true])for(const detail of [false,true]){
      const read=sample(mirror,1.36,-.18,true,false,detail,2.7,undefined,'outlined');
      const bare=sample(mirror,1.36,-.18,false,false,detail);
      for(const x of [1.73,2,2.27]){
        expect(read(x,.37,.93,0)).toBeLessThan(95);
        expect(bare(x,.37,.9,0)).toBeGreaterThan(200);
      }
      expect(read(.35,-.29,.65)).toBe(255);
      expect(read(3.18,.28,.865,0)).toBeLessThan(160);
    }
  });
});
