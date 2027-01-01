import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {curtainedBays} from '../vercel-app/app/web/plan-reserve-workspace/volume-curtained-bays';

function fixture(missing=''){
  const width=1000,height=1000,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:(400.5+x)/10,y:(510.5+y)/10});
  const rect=(x:number,y:number,X:number,Y:number)=>[point(x,y),point(X,y),point(X,Y),point(x,Y)];
  const wall={a:point(0,0),b:point(110,0)};
  const level:VolumeLevel={width,height,id:'floor',label:'',pins:[],rooms:[],footprints:[rect(-40,-140,150,60)],
    structuralWalls:[wall],beds:[rect(12,-70,59,-40)]};
  for(let x=0;x<=110;x++)for(let y=-13;y<8;y++){
    const rail=y===0||y===-4&&missing!=='rail';
    const panels=y===-2&&(x<=7||x>=36)||y===-3&&x>=70&&missing!=='overlap';
    const folds=(x<31||x>71&&missing!=='folds')&&(y===-10||y===-7)&&x%4<2;
    const arrow=missing!=='arrow'&&(x>10&&x<26&&y===4||x===23&&(y===3||y===5));
    const jamb=x>=102;
    if(rail||panels||folds||arrow||jamb)pixels[(y+510)*width+x+400]=0xff111111;
  }
  return {sheet:{width,height,pixels},level,wall};
}
describe('Curtained bedroom glazing',()=>{
  it('keeps the jambs and models three offset leaves without duplicating them',()=>{
    const {sheet,level,wall}=fixture(),q=curtainedBays(sheet,level);
    expect(q.sliders).toHaveLength(1);
    expect(q.sliders![0].panels).toBe(3);
    expect(q.structuralWalls).toHaveLength(2);
    expect(q.structuralWalls![0].a).toBe(wall.a);
    expect(q.structuralWalls![1].b).toBe(wall.b);
    expect(q.structuralWalls![0].b).toBe(q.sliders![0].a);
    expect(q.structuralWalls![1].a).toBe(q.sliders![0].b);
    expect(curtainedBays(sheet,q)).toBe(q);
  });
  it('requires both curtains, the arrow, the rails and the overlap',()=>{
    for(const missing of ['arrow','folds','rail','overlap']){
      const {sheet,level}=fixture(missing);
      expect(curtainedBays(sheet,level)).toBe(level);
    }
  });
  it('preserves existing openings and rejects an unverified room or footprint',()=>{
    const {sheet,level,wall}=fixture();
    for(const patch of [{openings:[wall]},{doors:[wall]},{beds:[]},{footprints:[]}]){
      const updated={...level,...patch};
      expect(curtainedBays(sheet,updated)).toBe(updated);
    }
  });
});
