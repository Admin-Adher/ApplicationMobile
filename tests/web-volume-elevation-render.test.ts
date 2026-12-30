import {describe,expect,it} from 'vitest';
import type {FloorElevation} from '../vercel-app/app/web/plan-reserve-workspace/volume-elevation';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {dressingSpan,lightBuffer,renderElevation} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

const profile:FloorElevation={ceiling:3,opening:2.1,wardrobe:2.2,nightstand:.66,headboard:1.4,
  headboardBase:.16,tubRim:.62,counter:.78,basinRim:.92};
const p=(x:number,y:number)=>({x,y});
const rect=(x:number,y:number,w:number,h:number)=>[p(x,y),p(x+w,y),p(x+w,y+h),p(x,y+h)];
const footprint=rect(20,180,160,50);
const a=p(20,180),b=p(180,180);

// 50 pixels per vertical metre, even when the ceiling changes.
function view(elevation?:FloorElevation,rise=150){
  const width=210,height=250,pixels=new Uint8ClampedArray(width*height*4);
  const mesh=lightBuffer(width,height,pixels,rise,Math.PI/6,false,true,135,undefined,elevation);
  const pixel=(x:number,y:number)=>Array.from(pixels.subarray((y*width+x)*4,(y*width+x+1)*4));
  const solid=(x:number,y:number)=>pixels[(y*width+x)*4+3]>0;
  const first=(x:number)=>Array.from({length:height},(_,y)=>y).find(y=>solid(x,y));
  return {mesh,pixels,pixel,solid,first};
}

describe('Physical heights in the cutaway',()=>{
  it('uses the projected metre at every tilt and zoom, independently of the floor pitch',()=>{
    const level:VolumeLevel={id:'a',label:'A',width:1000,height:1000,rooms:[],pins:[],structuralWalls:[],
      footprints:[rect(5,5,90,90)],metersPerWidth:20,ceilingMeters:3.2,floorToFloorMeters:3.9,elevation:profile};
    const floors=prepareVolumes([level,{...level,id:'b'}],'a');
    for(const elevation of [25,56,89.98])for(const zoom of [1,4]){
      const [f]=projectVolumes(floors,{...initialCamera,elevation,zoom},640,480,'a',true,true);
      expect(f.stairFactor).toBeCloseTo(3.9/3.2);
      const z=renderElevation(f.elevation,f.rise,f.nominalRise)!;
      for(const k of ['opening','wardrobe','nightstand','headboard','headboardBase','tubRim','counter','basinRim'] as const)
        expect(z[k]*3.2).toBeCloseTo(profile[k]);
      expect(f.beds).toEqual([]);
      expect(f.wardrobes).toEqual([]);
    }
    expect(renderElevation(undefined,150,135)).toBeUndefined();
  });

  it('caps the assemblies under a low manual ceiling without reversing their surfaces',()=>{
    const z=renderElevation(profile,30,135)!;
    expect(z.opening).toBe(1);
    expect(z.wardrobe).toBe(1);
    expect(z.headboard).toBe(1);
    expect(z.headboardBase).toBeLessThan(z.nightstand);
    expect(z.deck).toBeLessThan(z.tubRim);
    expect(z.tubRim).toBeLessThan(z.counter);
    expect(z.counter).toBeLessThan(z.basinRim);
    expect(z.basinRim).toBe(1);
    const v=view(profile,30);
    v.mesh.doorway(a,b,12);
    expect(v.solid(100,152)).toBe(false);
    expect(v.solid(24,152)).toBe(true);
  });

  it('places the finished case and nightstand tops at the specified heights including the cap',()=>{
    for(const rise of [125,150,170])for(const [kind,y] of [['wardrobes',70],['nightstands',147]] as const){
      const v=view(profile,rise);
      v.mesh.wardrobe([...footprint].reverse(),kind);
      expect(v.first(95)).toBe(y);
      expect(v.solid(95,210)).toBe(true);
    }
  });

  it('aligns the continuous backing with the raised headboard and keeps the bed base on the floor',()=>{
    const bed=view(profile),rear=view(profile);
    bed.mesh.bed(footprint);
    rear.mesh.backing(rect(20,180,160,4));
    for(const v of [bed,rear]){
      expect(v.first(21)).toBe(110);
      expect(v.solid(21,171)).toBe(true);
      expect(v.solid(21,177)).toBe(false);
    }
    expect(bed.solid(100,228)).toBe(true);
    expect(bed.solid(100,231)).toBe(false);
  });

  it('keeps the deck and counter below the visible ceramic wells, including flush basins',()=>{
    const bath=view(profile);
    bath.mesh.bathDeck(footprint);
    expect(bath.first(60)).toBe(151);
    bath.mesh.fixture(rect(40,180,120,50),'baths',undefined,false,false,true);
    expect(bath.pixel(100,174)).toEqual([175,196,202,255]);
    for(const basinRim of [.92,.78])for(const fitted of [true,false]){
      const v=view({...profile,basinRim});
      v.mesh.vanity(footprint,false,fitted);
      expect(v.first(60)).toBe(141);
      v.mesh.fixture(rect(40,180,120,50),'basins',undefined,true,false,fitted);
      expect(v.pixel(100,164)).toEqual([175,196,202,255]);
      // Away from the tap the rounded lip starts one pixel inside the
      // rectangle. At a flush rim the counter itself is the first pixel.
      expect(v.first(75)).toBe(Math.min(141,181-basinRim*50));
    }
  });

  it('leaves the opening empty below its head and raises just the jambs',()=>{
    const v=view(profile);
    v.mesh.doorway(a,b,12);
    expect(v.first(100)).toBe(27);
    expect(v.solid(100,77)).toBe(true);
    expect(v.solid(100,78)).toBe(false);
    expect(v.solid(100,162)).toBe(false);
    expect(v.solid(24,162)).toBe(true);
    for(const kind of ['track','swing'] as const){
      const closed=view(profile);
      closed.mesh[kind](a,b,12);
      expect(closed.pixel(100,40)).toEqual(v.pixel(100,40));
      expect(closed.solid(100,90)).toBe(true);
    }
  });

  it('requires opposing aisle fronts even when the track is oblique and foreshortened',()=>{
    for(const angle of [0,.83,2.1]){
      const sine=.35,c=Math.cos(angle),s=Math.sin(angle);
      const at=(u:number,v:number)=>p(c*u-s*v,sine*(s*u+c*v));
      const front=(x:number,d:number)=>[at(x,1),at(x,16),at(x+d,16),at(x+d,1)];
      const left=front(-2,-4),right=front(12,4),start=at(0,0),end=at(10,0);
      expect(dressingSpan(start,end,left,right,sine)).toBe(true);
      expect(dressingSpan(end,start,right,left,sine)).toBe(true);
      expect(dressingSpan(start,end,left,front(12,-4),sine)).toBe(false);
      expect(dressingSpan(start,end,left,[...right.slice(1),right[0]],sine)).toBe(false);
    }
  });

  it('keeps the old cutaway without a profile and leaves glazing and utility fixtures unchanged',()=>{
    const cut=view();
    cut.mesh.doorway(a,b,12);
    expect(cut.first(24)).toBe(63);
    expect(cut.solid(100,40)).toBe(false);
    const legacy=view(),updated=view(profile);
    for(const v of [legacy,updated]){
      v.mesh.slider(p(10,165),p(90,165),10);
      v.mesh.opening(p(115,165),p(190,165),10);
      v.mesh.vanity(rect(20,210,120,30),false,false,undefined,true);
      v.mesh.fixture(rect(30,215,100,24),'serviceSinks');
    }
    expect(updated.pixels.every((value,i)=>value===legacy.pixels[i])).toBe(true);
  });
});
