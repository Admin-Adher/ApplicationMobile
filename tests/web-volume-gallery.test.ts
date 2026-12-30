import { describe, expect, it } from 'vitest';
import { galleryProfile, traceGallery } from '../vercel-app/app/web/plan-reserve-workspace/volume-gallery';

function fixture(reverse=false,vertical=false) {
  const size=480, pixels=new Uint32Array(size*size).fill(0xffffffff);
  function paint(x:number,y:number,width:number,height:number,color=0xff000000){
    for(let i=x;i<x+width;i++)for(let j=y;j<y+height;j++){
      const row=reverse?size-1-j:j;
      pixels[vertical?i*size+row:row*size+i]=color;
    }
  }
  const point=(x:number,y:number)=>{
    const a=100*x/size,b=100*(reverse?size-y:y)/size;
    return vertical?{x:b,y:a}:{x:a,y:b};
  };
  const walls=[{a:point(40,52),b:point(253,52)},{a:point(443,52),b:point(253,52)},
    {a:point(40,98),b:point(443,98)}];
  const footprints=[[point(40,49),point(444,49),point(444,385),point(40,385)]];
  const source={pixels,width:size,height:size};
  const get=()=>traceGallery(source,walls,footprints);
  paint(40,49,404,1);
  for(let x=40;x<444;x+=5)paint(x,50,1,2);
  paint(40,52,404,2);
  paint(40,62,404,1);
  paint(40,98,404,3);
  const position=[42,88,150,263,307,331,425];
  for(const x of position){
    paint(x,54,10,8);
    paint(x+1,55,8,6,0xff828282);
  }
  return {get,paint,point,source,position,footprints,walls};
}

describe('Perimeter detail in a gallery',()=>{
  it('finds a displaced gallery when every missing pixel lands on a sampled column',()=>{
    for(const vertical of [true,false])for(const reverse of [true,false]){
      const {source,paint,point,position}=fixture(reverse,vertical);
      const rings=[[point(40,120),point(444,120),point(444,385),point(40,385)]];
      paint(40,63,1,35);
      paint(443,63,1,35);
      // The inner bands have 20 missing pixels out of 404, just within
      // the allowed 5%. The uninterrupted outside rail is still visible.
      for(let x=48;x<=200;x+=8){
        paint(x,52,1,2,0xffffffff);
        paint(x,62,1,1,0xffffffff);
      }
      const result=galleryProfile(source,rings,true);
      expect(result?.posts).toHaveLength(position.length);
      expect(result?.rails).toHaveLength(1);
    }
  });

  it('uses the printed piers, including a recess, without interpolating the gaps',()=>{
    for(const vertical of [true,false])for(const reverse of [true,false]){
      const {get,paint,point,walls,position}=fixture(reverse,vertical);
      paint(153,59,4,3,0xffffffff);
      const result=get();
      expect(result.posts).toHaveLength(position.length);
      expect(result.rails).toHaveLength(1);
      expect(result.posts[2].a.x).toBeCloseTo(point(150,58).x);
      expect(result.posts[2].a.y).toBeCloseTo(point(150,58).y);
      expect(result.posts[2].b.x).toBeCloseTo(point(160,58).x);
      expect(result.walls).toEqual([walls[2]]);
      expect(walls).toHaveLength(3);
    }
  });
  it('does not turn a solid, outlined or merely dashed wall into posts',()=>{
    for(const kind of ['solid','outline','black']){
      const {get,paint,position,walls}=fixture();
      if(kind==='solid')paint(40,54,404,8,0xff787878);
      else for(const x of position)paint(x+1,55,8,6,kind==='outline'?0xffffffff:0xff000000);
      expect(get()).toEqual({walls,posts:[],rails:[]});
    }
  });
  it('requires an exterior hatch, a clear gallery and an inward facade',()=>{
    for(const omit of ['hatch','open','facade','far']){
      const {get,paint,walls,footprints,point}=fixture();
      if(omit==='hatch')paint(40,50,404,2,0xffffffff);
      if(omit==='open')paint(40,66,404,26,0xff888888);
      if(omit==='facade')paint(40,98,404,3,0xffffffff);
      if(omit==='far')footprints[0][0]=point(10,8);
      expect(get()).toEqual({walls,posts:[],rails:[]});
    }
  });
  it('preserves visible breaks rather than closing missing ink',()=>{
    const {get,paint}=fixture();
    paint(220,49,8,1,0xffffffff);
    expect(get().rails).toHaveLength(2);
  });
  it('preserves input on insufficient coverage or a malformed drawing',()=>{
    const {source,walls,footprints}=fixture();
    expect(traceGallery(source,[walls[1]],footprints).posts).toEqual([]);
    expect(traceGallery({...source,width:100},walls,footprints).walls).toBe(walls);
    expect(traceGallery(source,walls,[]).walls).toBe(walls);
  });
});

