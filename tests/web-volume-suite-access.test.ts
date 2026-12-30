import {describe,it,expect} from 'vitest';
import {suiteAccess} from '../vercel-app/app/web/plan-reserve-workspace/volume-suite-access';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(mode='',angle=0,flipped=false){
  const width=2000,height=420,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle),sign=flipped?-1:1;
  const point=(t:number,d:number)=>({x:(340.5+t*c-sign*d*s)*100/width,y:(198.5+t*s+sign*d*c)*100/height});
  const line=(t:number,d:number,v:number,z:number)=>({a:point(t,d),b:point(v,z)});
  const box=(t:number,d:number,v:number,z:number)=>[point(t,d),point(v,d),point(v,z),point(t,z)];
  const face=line(-77,-21,77,-21),back=line(-18,-21,-18,30);
  const wall=line(20,-21,20,61),duplicate=line(21,27,21,91);
  const door=line(-12,0,12,0);
  const walls=[face,back,wall,duplicate,line(-18,0,-12,0),line(12,0,20,0)];
  if(flipped)for(const l of [...walls,door])[l.a,l.b]=[l.b,l.a];
  const level:VolumeLevel={id:'a',label:'L',width,height,pins:[],rooms:[],structuralWalls:walls,
    doors:[door],footprints:[box(-100,-21,100,100)]};
  for(let i=-96;i<=96;i++)for(let j=-96;j<=96;j++){
    const t=i*c+j*s,d=sign*(j*c-i*s),interior=t>=-18&&t<=20;
    const edge=(Math.abs(d+22)<.65||Math.abs(d+20)<.65||mode==='solid'&&Math.abs(d+21)<1)&&Math.abs(t)<=77;
    const steps=(interior||mode==='grid')&&(Math.abs(d+29)<.65||mode!=='ledge'&&Math.abs(d+36)<.65);
    const cap=(Math.abs(t+18)<.7||mode!=='open end'&&Math.abs(t-20)<.7)&&d>=-36&&d<=-21;
    const panel=d>=11.5&&d<39.5&&mode!=='wall';
    const mark=mode!=='blank'&&Math.abs(d-26)<=3&&Math.abs(t-22)<.7;
    const bands=mode!=='empty'&&(Math.abs(t-21)<.65||Math.abs(t-24)<.65||mark);
    const track=d>=-21&&d<=61&&(panel?bands:Math.abs(t-20)<3.5);
    const block=mode==='obscured'&&Math.abs(d-26)<10&&t>25&&t<37;
    if(edge||steps||cap||track||block)pixels[(j+198)*width+i+340]=0xff090909;
  }
  return {sheet:{width,height,pixels},level,point,box,line,walls,back};
}

describe('Recessed entrance with a stepped sill and a sliding panel',()=>{
  it.each([[0,false],[.31,true],[Math.PI/2,true],[Math.PI,true]] as const)('trims both overlapping traces, angle %s, mirrored %s',(angle,flip)=>{
    const {sheet,level,point,back}=sample('',angle,flip);
    const {walls,gaps,sliding}=suiteAccess(sheet,level);
    expect(gaps).toHaveLength(1);
    expect(sliding).toHaveLength(1);
    const near=(a:typeof back.a,b:typeof back.a)=>Math.hypot((a.x-b.x)*20,(a.y-b.y)*4.2);
    expect(near(gaps[0].a,point(-18,-21))).toBeLessThan(.1);
    expect(near(gaps[0].b,point(20,-21))).toBeLessThan(.1);
    // Rotation can move the sampled edge by one raster pixel.
    expect(near(sliding[0].a,point(20,12))).toBeLessThan(1.01);
    expect(near(sliding[0].b,point(20,40))).toBeLessThan(1.01);
    expect(walls).toContain(back);
    expect(walls).toHaveLength(8);
    expect(walls.some(l=>near(l.a,point(21,40))<1.01&&near(l.b,point(21,91))<.1)).toBe(true);
    expect(suiteAccess(sheet,{...level,structuralWalls:walls}).gaps).toEqual([]);
  });
  it.each(['grid','ledge','solid','open end','wall','blank','empty','obscured'])('keeps both walls intact for %s',mode=>{
    const {sheet,level,walls}=sample(mode);
    expect(suiteAccess(sheet,level)).toEqual({walls,gaps:[],sliding:[]});
  });
  it('refuses another slab, a missing swing, crossings, an occupied approach or a hole',()=>{
    const {sheet,level,box,line,walls}=sample();
    for(const patch of [{footprints:[box(-120,-71,120,110)]},{doors:[]},
      {footprints:[box(-130,-100,130,110),box(-100,-80,100,-21)]},
      {footprints:[...level.footprints!,box(12,20,13,22)]},{stairs:[box(-11,-17,-3,-9)]},
      {decks:[box(-20,-40,24,-14)]},{beds:[box(21,24,24,31)]},
      {sliders:[line(-18,-21,20,-21)]},{rails:[line(3,-21,3,7)]},{posts:[line(15,35,27,35)]},
      {structuralWalls:[...walls,line(8,28,21,28)]},{structuralWalls:walls.slice(1)}]){
      const result=suiteAccess(sheet,{...level,...patch});
      expect(result.gaps).toHaveLength(0);
      expect(result.sliding).toHaveLength(0);
      expect(result.walls).toBe(patch.structuralWalls??walls);
    }
  });
  it('reports the two accesses separately without counting another swing or modifying the slab',()=>{
    const {sheet,level}=sample();
    const result=auditVolume(sheet,level);
    expect(result.level.suiteAccess).toHaveLength(1);
    expect(result.level.slidingAccess).toHaveLength(1);
    expect(result.level.doors).toEqual(level.doors);
    expect(result.level.footprints).toBe(level.footprints);
    expect(auditVolume(sheet,result.level).level).toBe(result.level);
    for(const kind of ['door','wall','glazing','stairs','slab'] as const){
      expect(auditVolume(sheet,level,{watch:[kind]}).level.suiteAccess).toBeUndefined();
    }
    expect(auditVolume(sheet,level,{conservative:true}).level.suiteAccess).toBeUndefined();
  });
});
