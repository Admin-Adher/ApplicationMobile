import {describe,expect,it} from 'vitest';
import {galleryLanding} from '../vercel-app/app/web/plan-reserve-workspace/volume-gallery-landing';
import {traceGallery} from '../vercel-app/app/web/plan-reserve-workspace/volume-gallery';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample({transpose=false,noSwing=false,thick=false,barrier=false,strong=false,solid=false,
  noDashes=false,omitTread=false}={}){
  const width=transpose?480:2000,height=transpose?2000:480;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function paint(x:number,y:number,n:number,m:number,color=0xff000000){
    for(let i=x;i<x+n;i++)for(let j=y;j<y+m;j++)pixels[transpose?i*width+j:j*width+i]=color;
  }
  const point=(x:number,y:number)=>({x:(transpose?y:x)*100/width,y:(transpose?x:y)*100/height});
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  const sheet={width,height,pixels};
  const footprints=[[point(60,60),point(1280,60),point(1280,425),point(60,425)]];
  paint(60,60,1220,1);
  for(let i=60;i<1280;i+=5)paint(i,61,1,2);
  paint(60,63,1220,2);
  paint(60,75,1220,1);
  for(const x of [65,195,234,460,565,755,968,1262]){
    paint(x,65,10,10);
    paint(x+1,66,8,8,0xff828282);
  }
  for(const x of [60,1279])paint(x,76,1,54);
  paint(60,130,320,3);
  paint(411,130,869,3);
  const lip=line(381,121,407,121),tread=line(386,210,410,210);
  const jamb=line(358,135,388,135),spine=line(378,130,378,370),other=line(410,130,410,370);
  paint(378,130,3,240);
  paint(406,130,5,240);
  paint(380,121,28,thick?5:1);
  paint(380,136,28,1);
  paint(380,138,28,1);
  paint(383,114,1,23);
  if(!noSwing)for(let i=0;i<200;i++){
    const a=i*Math.PI/400;
    paint(Math.floor(383+22*Math.cos(a)),Math.floor(136-22*Math.sin(a)),1,1);
  }
  for(let i=0;i<17;i++)if(i!==2||!omitTread)paint(382,210+7*i,24,i===0&&solid?5:1);
  const axis=line(220,60,220,97),rim=line(199,75,237,75);
  const grey=strong?0xff000000:0xff7d7d7d;
  paint(220,76,1,22,grey);
  if(!noDashes)paint(220,26,1,21,grey);
  const walls=[spine,other,jamb,lip,tread,rim,axis];
  if(barrier)walls.push(line(380,146,410,146));
  const {posts,rails}=traceGallery(sheet,walls,footprints);
  const level:VolumeLevel={id:'a',label:'',rooms:[],pins:[],width,height,footprints,
    posts,rails,structuralWalls:walls,stairRuns:[{steps:17,ascent:1}],
    stairs:[[point(382,210),point(406,210),point(406,329),point(382,329)]]};
  return {sheet,level,axis,rim,walls,lip,tread,jamb,spine,other,paint,point,line};
}

describe('Gallery annotations by a stair entrance',()=>{
  it('distinguishes a stair landing, a tread, grid dashes and the original piers in both sheet orientations',()=>{
    for(const transpose of [true,false]){
      const {sheet,level,axis,rim,walls,lip,tread,jamb,spine,other}=sample({transpose});
      expect(level.posts).toHaveLength(8);
      const result=galleryLanding(sheet,level,()=>true)!;
      expect(result.repairs).toEqual(expect.arrayContaining([lip,tread,jamb,axis,rim]));
      expect(result.gaps).toHaveLength(1);
      expect(result.updated.passages).toEqual(result.gaps);
      expect(result.updated.structuralWalls).toEqual(expect.arrayContaining([spine,other]));
      for(const field of ['posts','rails','stairs','stairRuns'] as const)expect(result.updated[field]).toBe(level[field]);
      expect(walls).toHaveLength(7);
      expect(galleryLanding(sheet,result.updated,()=>true)).toBeUndefined();
    }
  });
  it('preserves substantial walls, incomplete symbols and a protected opening',()=>{
    for(const options of [{noSwing:true},{thick:true},{barrier:true},{solid:true},{omitTread:true},{}]){
      const {sheet,level,lip,tread,jamb}=sample(options);
      const result=galleryLanding(sheet,level,()=>Object.keys(options).length!==0)!;
      expect(result.gaps).toHaveLength(0);
      expect(result.updated.structuralWalls).toEqual(expect.arrayContaining([lip,tread,jamb]));
    }
  });
  it('preserves solid axes and isolated fine strokes without an off-slab continuation',()=>{
    for(const options of [{strong:true},{noDashes:true}]){
      const {sheet,level,axis,rim}=sample(options);
      const result=galleryLanding(sheet,level,()=>true)!;
      expect(result.updated.structuralWalls).toEqual(expect.arrayContaining([axis,rim]));
    }
  });
});

it('stops only a verified double counter at the bath edge and keeps its backing and returns',()=>{
  for(const kind of ['pair','single','return','filled','missing-lip','no-bath','no-bowl','solid-bowl']){
    const {sheet,level,paint,point,line}=sample();
    const backing=line(575,130,575,255),rim=line(592,130,592,204);
    const walls=[backing,rim];
    if(kind==='return')walls.push(line(575,179,595,179));
    const bow=(y:number)=>[point(584,y),point(584,y+12),point(592,y+12),point(592,y)];
    const basins=kind==='single'?[bow(165)]:[bow(165),bow(184)];
    const baths=kind==='no-bath'?[]:[[point(596,141),point(596,157),point(628,157),point(628,141)]];
    paint(592,130,1,74);
    for(const y of [165,184]){
      if(kind==='no-bowl'&&y===184)continue;
      paint(584,y,8,1);
      paint(584,y+12,8,1);
      if(kind==='solid-bowl'&&y===165)paint(584,y,8,12);
    }
    if(kind!=='missing-lip')paint(592,161,36,1);
    if(kind==='filled')paint(588,162,5,39);
    const model={...level,basins,baths,structuralWalls:walls};
    const result=galleryLanding(sheet,model,()=>true);
    if(kind!=='pair'){
      expect(result).toBeUndefined();
      continue;
    }
    expect(result?.updated.structuralWalls?.[0]).toBe(backing);
    expect(result?.updated.basins).toBe(basins);
    expect(result?.updated.baths).toBe(baths);
    expect(result?.updated.structuralWalls?.[1].b.y).toBeCloseTo(point(592,161.5).y);
  }
});

it('matches a landing after a faint extra riser changes the stair clipping',()=>{
  const base=sample();
  const original=galleryLanding(base.sheet,base.level,()=>true)!;
  for(const kind of ['embedded','blank','no-edge','barrier','off-pitch','wrong-end']){
    const {sheet,paint,level,walls,tread,line}=sample();
    const row=kind==='off-pitch'?220:217;
    const remnant=line(kind==='wrong-end'?402:406,row,410,row);
    const crop=walls.filter(w=>w!==tread).concat(remnant);
    if(kind==='barrier')crop.push(line(380,213,408,213));
    paint(382,210,24,1,kind==='no-edge'?0xffffffff:0xff9f9f9f);
    if(kind==='blank')paint(406,211,5,14,0xffffffff);
    const next=galleryLanding(sheet,{...level,structuralWalls:crop},()=>true)!;
    if(kind==='embedded'){
      expect(next.gaps).toEqual(original.gaps);
      expect(next.repairs).toContain(remnant);
      expect(next.updated.structuralWalls).toEqual(original.updated.structuralWalls);
    }else{
      expect(next.gaps,kind).toHaveLength(0);
      expect(next.updated.structuralWalls).toContain(remnant);
    }
  }
});
