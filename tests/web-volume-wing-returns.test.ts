import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {wingReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-wing-returns';

function fixture(breakInk=false){
  const width=1000,height=1000,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(.18),s=Math.sin(.18);
  const pt=(x:number,y:number)=>({x:(400.5+c*x-s*y)/10,y:(360.5+s*x+c*y)/10});
  const line=(x:number,y:number,X:number,Y:number)=>({a:pt(x,y),b:pt(X,Y)});
  const ring=[pt(-40,-4),pt(80,-4),pt(80,230),pt(-40,230),pt(-40,120)];
  for(let y=78;y>0;y-=6)ring.push(pt(-40,y));
  const level:VolumeLevel={width,height,id:'floor',label:'',pins:[],rooms:[],footprints:[ring],
    structuralWalls:[line(0,0,35,0),line(39,0,39,80),line(15,35,15,80),
      line(-40,120,23,120),line(-40,140,-40,220)]};
  for(let i=0;i<width;i++)for(let j=0;j<height;j++){
    const x=(i-400)*c+(j-360)*s,y=(j-360)*c-(i-400)*s;
    if((x>=-42&&x<=2&&y>=-5&&y<=1)||(x>=-41&&x<=-35&&y<=142&&
      (y<=81||y>118)&&(!breakInk||Math.abs(y-21)>3)))pixels[j*width+i]=0xff000000;
  }
  return {sheet:{width,height,pixels},level,line};
}
describe('Rotated wing around a recessed entrance',()=>{
  it('connects the supported corner and leaves the entry free',()=>{
    const {sheet,level}=fixture(),q=wingReturns(sheet,level);
    expect(q.structuralWalls).toHaveLength(8);
    expect(q.footprints).toBe(level.footprints);
    expect(q.structuralWalls![6].b.y).toBeLessThan(q.structuralWalls![7].a.y);
    expect(wingReturns(sheet,q)).toBe(q);
  });
  it('rejects a broken stroke, missing slab, competing return and protected opening',()=>{
    const {sheet,level,line}=fixture();
    expect(wingReturns(fixture(true).sheet,level)).toBe(level);
    for(const patch of [{footprints:[]},{structuralWalls:level.structuralWalls!.slice(0,4)},
      {doors:[line(-40,45,-40,70)]},{openings:[line(-40,120,-40,140)]}]){
      const updated={...level,...patch};
      expect(wingReturns(sheet,updated)).toBe(updated);
    }
  });
});
