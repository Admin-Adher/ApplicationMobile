import {describe,expect,it} from 'vitest';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

function cabinet(long:boolean,mirror:boolean,overhead=false,blue=false){
  const width=540,height=340;
  const pixels=new Uint8ClampedArray(width*height*4);
  const x=long?20:175,span=width-x*2,depth=overhead?60:14;
  const point=(u:number,v:number)=>({x:x+(mirror?1-u:u)*span,y:280-v*depth});
  const ring=[point(0,0),point(1,0),point(1,1),point(0,1)];
  const mesh=lightBuffer(width,height,pixels,overhead?.001:630,overhead?Math.PI/2:.23,blue,true);
  mesh.wardrobe(ring,'consoles');
  const read=(u:number,y:number)=>{
    const i=4*(y*width+Math.floor(point(u,0).x));
    return Array.from(pixels.subarray(i,i+4));
  };
  return read;
}

describe('Bedroom sideboards',()=>{
  it('distinguishes the recessed shelf from the drawer fronts in both orientations',()=>{
    for(const mirror of [true,false]){
      const shelf=cabinet(true,mirror),chest=cabinet(false,mirror);
      expect(shelf(.5,216)[0]).toBeLessThan(shelf(.5,195)[0]);
      expect(shelf(.5,216)[0]).toBeLessThan(chest(.31,216)[0]);
      expect(chest(.31,216)[3]).toBe(255);
      expect(chest(.31,140)[3]).toBe(255);
    }
  });
  it('retains the drawing boundary in the overhead material and assembly views',()=>{
    for(const blue of [false,true])for(const long of [false,true]){
      const read=cabinet(long,false,true,blue);
      for(const [x,y] of [[-.01,250],[1.01,250],[.5,219],[.5,281]])expect(read(x,y)[3]).toBe(0);
      expect(read(.5,250)[3]).toBe(255);
      if(blue)expect(read(.5,250)[2]).toBeGreaterThan(read(.5,250)[0]);
    }
  });
});
