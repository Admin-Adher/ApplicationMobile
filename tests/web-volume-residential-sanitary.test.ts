import {describe,expect,it} from 'vitest';
import {residentialSanitary} from '../vercel-app/app/web/plan-reserve-workspace/volume-residential-sanitary';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function layout(rotated=false,drains=true,wide=false,side=false){
  const width=400,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>rotated?{x:(400-y)/4,y:x/4}:{x:x/4,y:y/4};
  const rect=(x:number,y:number,w:number,h:number)=>[point(x,y),point(x+w,y),point(x+w,y+h),point(x,y+h)];
  const walls:NonNullable<VolumeLevel['structuralWalls']>=[];
  for(const [x,y,dir] of [[85,140,1],[190,260,-1]]){
    const fill=(a:number,b:number,w:number,h:number,t=10)=>{
      for(let u=x+a;u<x+a+w;u++)for(let j=b;j<b+h;j++){
        const v=y+dir*j;
        pixels[rotated?399-v+400*u:u+400*v]=0xff000000+t*0x10101;
      }
    };
    walls.push({a:point(x-10,y-20),b:point(x-10,y+20)});
    const end=wide?56:44;
    fill(-11,-15,2,end+44);fill(32,-15,2,end+44);
    fill(-10,-12,43,2);fill(-10,11,43,2);fill(-10,end,43,2);fill(-10,end+24,43,2);
    fill(-9,13,12,end-13,211);
    fill(-5,-4,10,9);fill(-4,-3,8,7,255);
    fill(4,-3,1,7);fill(3,-2,1,5,255);
    if(side){fill(-15,-12,2,26);fill(-40,-12,2,26);fill(-40,-12,30,2);fill(-40,11,30,2);fill(-24,-1,3,3,60);}
    if(drains)fill(-1,end+11,3,3,90);
    if(wide){
      fill(-7,end+28,37,2,188);fill(-7,end+40,37,2,188);fill(-10,end+45,43,2);
    }
  }
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],structuralWalls:walls,
    beds:[rect(280,300,45,43)],footprints:[rect(30,40,330,330)]};
  return {sheet:{width,height,pixels},level,rect};
}

describe('Small residential sanitary symbols',()=>{
  for(const rotated of [false,true])it('reads two mirrored sets with rotation '+rotated,()=>{
    const {sheet,level}=layout(rotated);
    const copy=structuredClone(level);
    const result=residentialSanitary(sheet,level);
    expect(result.fittings?.map(f=>f.kind)).toEqual(['wcBowl','vanitySingle','shower','wcBowl','vanitySingle','shower']);
    expect(result.fittings?.filter(f=>f.showerFloor?.length===4)).toHaveLength(2);
    expect(level).toEqual(copy);
    expect(residentialSanitary(sheet,result)).toBe(result);
  });
  it('keeps reversed shower controls inside their own compartment',()=>{
    const {sheet,level}=layout(false,false,false,true);
    const showers=residentialSanitary(sheet,level).fittings?.filter(f=>f.kind==='shower')??[];
    expect(showers).toHaveLength(2);
    for(const f of showers)for(const axis of ['x','y'] as const){
      const extents=f.showerFloor!.map(p=>p[axis]);
      expect(f.ring.every(p=>p[axis]>=Math.min(...extents)-1e-8&&p[axis]<=Math.max(...extents)+1e-8)).toBe(true);
    }
  });
  it('distinguishes a pair of nested tub rims behind the shower',()=>{
    const {sheet,level}=layout(true,true,true);
    const result=residentialSanitary(sheet,level);
    expect(result.fittings?.filter(f=>f.kind==='bathTub')).toHaveLength(2);
    expect(result.fittings?.filter(f=>f.kind==='vanityDouble')).toHaveLength(2);
  });
  it('rejects empty compartments and respects cutouts',()=>{
    const empty=layout(false,false);
    expect(residentialSanitary(empty.sheet,empty.level)).toBe(empty.level);
    const {sheet,level,rect}=layout();
    level.footprints!.push(rect(60,80,70,160));
    expect(residentialSanitary(sheet,level)).toBe(level);
  });
  it('respects existing equipment and invalid input',()=>{
    const {sheet,level,rect}=layout();
    expect(residentialSanitary({...sheet,width:10},level)).toBe(level);
    level.toilets=[rect(76,136,14,9)];
    expect(residentialSanitary(sheet,level)).toBe(level);
  });
});
