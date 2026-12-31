import {describe,expect,it} from 'vitest';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';
import type {FittingKind} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';

type Item=FittingKind|'recycling';
function sample(kind:Item,angle=0,tilt=Math.PI/2,detail=true,mirror=false){
  const size=262,scale=101,width=1.28*scale,depth=.82*scale;
  const rise=Math.max(.001,2.7*scale*Math.cos(tilt));
  const pixels=new Uint8ClampedArray(size*size*4);
  const c=Math.cos(angle),s=Math.sin(angle),sign=mirror?-1:1;
  const point=(u:number,v:number,z=0)=>{
    const x=(u-.5)*width*sign,y=(v-.5)*depth;
    return {x:size/2+c*x-s*y,y:size/2+(s*x+c*y)*Math.sin(tilt)+(0.3-z/2.7)*rise};
  };
  const ring=[point(0,0),point(1,0),point(1,1),point(0,1)];
  const before=structuredClone(ring);
  const mesh=lightBuffer(size,size,pixels,rise,tilt,!detail,detail);
  if(kind==='recycling')mesh.recyclingUnit(ring);
  else mesh.fitting(kind,ring);
  expect(ring).toEqual(before);
  const read=(x:number,y:number,z=0,channel=3)=>{
    const p=point(x,y,z);
    return pixels[(Math.floor(p.x)+size*Math.floor(p.y))*4+channel];
  };
  function footprint(){
    let count=0,outside=0;
    for(let i=3;i<pixels.length;i+=4){
      if(!pixels[i])continue;
      const x=(i>>2)%size+.5-size/2,y=Math.floor((i>>2)/size)+.5-size/2;
      count++;
      if(Math.abs(x*c+y*s)>width/2+.01||Math.abs(-x*s+y*c)>depth/2+.01)outside++;
    }
    return {count,outside};
  }
  return {read,footprint};
}

describe('Measured service furniture',()=>{
  it('keeps the hardware, lids and trim inside mirrored and rotated symbols',()=>{
    for(const kind of ['recycling','rack','stand','cart','frontUnit','machine','sink','worktop','drain',
       'chair','desk','press','formFinisher','shirtPress','collarPress','trouserFinisher'] as const){
      for(const mirror of [false,true]){
        const {count,outside}=sample(kind,mirror?2.16:.42,Math.PI/2,true,mirror).footprint();
        expect(count).toBeGreaterThan(200);
        expect(outside).toBe(0);
      }
    }
  });
  it('retains the two distinct recycling openings in detailed and moving views',()=>{
    for(const detail of [false,true])for(const angle of [0,.9,2.7]){
      const {read}=sample('recycling',angle,Math.PI/2,detail);
      const bridge=read(.48,.44,0,0);
      expect(bridge).toBeGreaterThan(145);
      for(const u of [.28,.68]){
        expect(read(u,.44)).toBe(255);
        expect(read(u,.44,0,0)).toBeLessThan(bridge-60);
        expect(read(u,.12,0,0)).toBeGreaterThan(145);
      }
    }
  });
  it('shows separate open shelves with no back panel and keeps the mobile rail open',()=>{
    for(const detail of [false,true]){
      const rack=sample('rack',0,.025,detail).read;
      for(const z of [.16,.65,1.15,1.65])expect(rack(.5,.5,z)).toBe(255);
      for(const z of [.34,.88,1.37])expect(rack(.5,.5,z)).toBe(0);
      const rail=sample('stand',Math.PI/2,.025,detail).read;
      expect(rail(.5,.5,.75)).toBe(0);
      expect(rail(.5,.5,1.66)).toBe(255);
    }
  });
  it('preserves the sink well, drain and lip at rest and the open space below the bowl',()=>{
    const top=sample('sink').read;
    expect(top(.3,.57,0,0)).toBeLessThan(top(.03,.57,0,0));
    expect(top(.522,.55,0,0)).toBeLessThan(top(.3,.57,0,0));
    const side=sample('sink',0,.025).read;
    expect(side(.5,.5,.24)).toBe(0);
    expect(side(.5,.5,.65)).toBe(255);
    expect(side(.5,.5,1.12)).toBe(255);
  });
  it('does not infer an appliance door from an unidentified low module',()=>{
    const cabinet=sample('machine',0,.05).read,unit=sample('frontUnit',0,.05).read;
    expect(cabinet(.5,.5,1.08)).toBe(0);
    expect(unit(.5,.5,1.08)).toBe(255);
    expect(unit(.813,.995,.54,0)).toBeLessThan(unit(.5,.98,.54,0));
  });
});
