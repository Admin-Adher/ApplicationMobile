import {describe,expect,it} from 'vitest';
import {offsetEntry,twinReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-offset-entry';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(angle=0,omit=''){
  const width=880,height=800,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle)*2,s=Math.sin(angle)*2;
  const x=(a:number,b:number)=>380+a*c-b*s,y=(a:number,b:number)=>245+a*s+b*c;
  const p=(a:number,b:number)=>({x:x(a,b)*100/width,y:y(a,b)*100/height});
  const rect=(a:number,b:number,r:number,d:number)=>[p(a,b),p(r,b),p(r,d),p(a,d)];
  const line=(a:number,b:number,r:number,d:number)=>({a:p(a,b),b:p(r,d)});
  const level:VolumeLevel={id:'level',label:'Floor',width,height,pins:[],rooms:[],
    footprints:[rect(-50,-45,110,210)],sliders:[{...line(0,0,100,0),panels:4}],
    kitchens:[{top:rect(23,20,73,28),hob:rect(32,22,40,26),sink:rect(61,22,69,26),seats:[]}],
    terracePools:[rect(5,45,95,78)],structuralWalls:[line(104,101,104,197),
      line(-4,-12,-1,9),line(-11,1,-7,21),line(-29,21,-1,15),line(-29,-20,-29,21),
      line(-1,15,-1,83),line(-10,1,-1,1),line(-13,-22,-1,-22)]};
  function dark(a:number,b:number){pixels[Math.floor(y(a,b))*width+Math.floor(x(a,b))]=0xff000000;}
  const solid=(a:number,b:number,r:number,d:number)=>{
    for(let i=a;i<=r;i+=.17)for(let j=b;j<=d;j+=.17)dark(i,j);
  };
  solid(103,0,105,51);solid(103,77,105,102);solid(91.8,50,92.4,78);
  solid(92,49,105,51);solid(92,77,105,79);
  solid(77,56.9,92,57.2);
  if(omit==='filled')solid(92,50,105,79);
  solid(-30,-25,-28.9,20);solid(-2,-24,-.5,20);
  solid(-31,-17,-27,-16);solid(-31,-4,-27,-3);
  if(omit!=='base')solid(-29,17,-1,21);
  for(const [b,d] of [[1,1],[-22,-1]]){
    solid(-29,b-.3,-1,b+.3);
    solid(-24.4,Math.min(b,b+d*10),-23.6,Math.max(b,b+d*10));
  }
  for(let i=0;i<500;i++){
    const t=i*Math.PI/1000;
    if(omit!=='arc')dark(92-15*Math.cos(t),57+15*Math.sin(t));
    for(const [b,d] of [[1,1],[-22,-1]])if(omit!=='second'||d>0)dark(-24+10*Math.sin(t),b+d*10*Math.cos(t));
  }
  return {sheet:{width,height,pixels},level,line};
}
describe('recessed access between a cooking island and a walkway',()=>{
  it.each([0,.31,-.42])('joins the side returns and leaves the door clear at %s radians',angle=>{
    const {sheet,level}=sample(angle);
    const fixed=offsetEntry(sheet,level);
    expect(fixed.doors).toHaveLength(1);
    expect(fixed.structuralWalls?.at(-1)?.b).toEqual(level.structuralWalls![0].a);
    expect(fixed.structuralWalls?.at(-4)?.b).toEqual(fixed.doors![0].a);
    expect(fixed.structuralWalls?.at(-3)?.a).toEqual(fixed.doors![0].b);
    expect(offsetEntry(sheet,fixed)).toBe(fixed);
  });
  it.each(['filled','arc'])('refuses incomplete evidence %s',missing=>{
    const {level,sheet}=sample(.25,missing);
    expect(offsetEntry(sheet,level)).toBe(level);
  });
  it('keeps current openings and rejects an ambiguous island',()=>{
    const {level,sheet,line}=sample();
    level.openings=[line(102,10,102,25)];
    expect(offsetEntry(sheet,level)).toBe(level);
    level.openings=[];level.kitchens![0].hob=undefined;
    expect(offsetEntry(sheet,level)).toBe(level);
  });
});
describe('paired cabin returns beside an exterior track',()=>{
  it.each([0,.25])('fits both arcs and protects the sliding gap at %s radians',angle=>{
    const {sheet,level}=sample(angle);
    const result=twinReturns(sheet,level);
    expect(result.doors).toHaveLength(2);
    expect(result.slidingAccess).toHaveLength(1);
    expect(result.slidingAccess).toEqual(result.thresholds);
    expect(result.structuralWalls?.[0]).toBe(level.structuralWalls![0]);
    expect(result.sliders).toBe(level.sliders);
    expect(twinReturns(sheet,result)).toBe(result);
  });
  it.each(['second','base'])('keeps the original chain without %s',missing=>{
    const {level,sheet}=sample(.2,missing);
    expect(twinReturns(sheet,level)).toBe(level);
  });
  it('preserves a door already traced across the recess',()=>{
    const {level,sheet,line}=sample();
    level.doors=[line(-26,1,-16,1)];
    expect(twinReturns(sheet,level)).toBe(level);
  });
});
