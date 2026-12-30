import {describe,expect,it} from 'vitest';
import {traceVolumeWalls} from '../vercel-app/app/web/plan-reserve-workspace/volume-walls';
import {volumeFootprint} from '../vercel-app/app/web/plan-reserve-workspace/volume-footprint';
import {insideRoom} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

describe('Raster reconstruction in both scan directions',()=>{
  it.each([0,18,22,66,90,106,158])('preserves both jambs of the rotated partition at %i degrees',degree=>{
    const width=501,height=389,pixels=new Uint32Array(width*height).fill(0xffffffff);
    const a=degree*Math.PI/180,u=Math.cos(a),v=Math.sin(a);
    const point=(x:number,y:number)=>({x:(250+u*x-v*y)*100/width,y:(194+v*x+u*y)*100/height});
    const ring=[point(-121,-76),point(121,-76),point(121,76),point(-121,76)];
    for(let y=-190;y<=190;y++)for(let x=-245;x<=245;x++){
      const t=x*u+y*v,z=y*u-x*v;
      if(Math.abs(Math.abs(t)-112)<2&&Math.abs(z)<71||
         Math.abs(Math.abs(z)-69)<2&&Math.abs(t)<114||
         Math.abs(t-12)<2&&z>=-69&&z<69&&(z< -23||z>10)){
        pixels[(194+y)*width+x+250]=0xff090909;
      }
    }
    const original=pixels.slice();
    const lines=traceVolumeWalls({pixels,width,height},[ring]);
    const local=(p:typeof ring[number])=>{
      const dx=p.x*width/100-250.5,dy=p.y*height/100-194.5;
      return {x:dx*u+dy*v,y:dy*u-dx*v};
    };
    const middle=lines.map(l=>[local(l.a),local(l.b)]).filter(ends=>ends.every(p=>Math.abs(p.x-12)<2));
    expect(lines).toHaveLength(6);
    expect(middle).toHaveLength(2);
    const ends=middle.flat().map(p=>p.y).sort((a,b)=>a-b);
    [-70,-24,11,70].forEach((value,i)=>expect(Math.abs(ends[i]-value)).toBeLessThan(2));
    expect(pixels.every((value,i)=>value===original[i])).toBe(true);
    pixels.fill(0xffffffff);
    expect(traceVolumeWalls({pixels,width,height},[ring])).toEqual([]);
  });

  it.each([400,401])('keeps courtyards and disconnected rooms on a %i pixel sheet',width=>{
    const height=277,pixels=new Uint32Array(width*height).fill(0xffffffff);
    const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
    const outline=(x:number,y:number,X:number,Y:number)=>{
      for(let j=y;j<=Y;j++)for(let i=x;i<=X;i++){
        if(j-y<4||Y-j<4||i-x<4||X-i<4)pixels[j*width+i]=0xff000000;
      }
      return [point(x,y),point(X,y),point(X,Y),point(x,Y)];
    };
    outline(20,33,197,245);
    const right=outline(226,33,378,245);
    outline(70,80,143,190);
    const west=[point(24,37),point(69,37),point(69,241),point(24,241)];
    const east=[point(145,37),point(192,37),point(192,241),point(145,241)];
    const rooms=[west,east,right].map((polygon,i)=>({kind:'room' as const,id:String(i),label:'',...polygon[0],polygon}));
    const rings=volumeFootprint({width,height,pixels},{width,height,features:[],lines:[]},rooms);
    const floor=(x:number,y:number)=>rings.filter(r=>insideRoom(point(x,y),r)).length%2===1;
    expect(rings).toHaveLength(3);
    expect([5,45,103,170,210,270,391].map(x=>floor(x,130))).toEqual([false,true,false,true,false,true,false]);
  });
});
