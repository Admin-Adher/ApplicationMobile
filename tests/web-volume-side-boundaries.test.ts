import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {sideBoundaries} from '../vercel-app/app/web/plan-reserve-workspace/volume-side-boundaries';

function sample(angle=0,mode='door'){
  const width=800,height=700,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const at=(x:number,y:number)=>({x:(400.5+x*c-y*s)*100/width,y:(285.5+y*c+x*s)*100/height});
  const line=(x:number,y:number,u:number,v:number)=>({a:at(x,y),b:at(u,v)});
  const rect=(x:number,y:number,u:number,v:number)=>[at(x,y),at(u,y),at(u,v),at(x,v)];
  const walls=[line(-200,197,99,197),line(-160,0,-80,0),line(-160,-50,-160,80)];
  const level:VolumeLevel={width,height,id:'level',label:'',pins:[],rooms:[],
    footprints:[rect(-200,-102,100,198)],structuralWalls:walls,
    sliders:[line(-20,-100,100,-100),line(-20,100,100,100)]};
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const u=(x-400)*c+(y-285)*s,v=(y-285)*c-(x-400)*s;
    if(v< -103||v>200)continue;
    const solid=Math.abs(u-110)<.85;
    const inner=Math.abs(u-100)<.85,outer=Math.abs(u-107)<.85;
    const gap=mode==='door'&&Math.abs(v)<8;
    if(mode==='filled'||solid||mode!=='single'&&(inner||outer&&!gap))pixels[y*width+x]=0xff000000;
  }
  return {sheet:{width,height,pixels},level,at,line,rect};
}

describe('Printed sides of a skewed wing',()=>{
  for(const angle of [0,.13,-.25,Math.PI/2]){
    it('keeps a door open between solid portions and ends the wall at the terrace, angle '+angle,()=>{
      const {sheet,level,at}=sample(angle);
      const next=sideBoundaries(sheet,level);
      const extra=next.structuralWalls!.slice(level.structuralWalls!.length);
      expect(extra).toHaveLength(2);
      expect(next.rails).toHaveLength(1);
      const localY=(p:{x:number;y:number})=>(p.y*7-285.5)*Math.cos(angle)-(p.x*8-400.5)*Math.sin(angle);
      expect(extra[0].a.x).toBeCloseTo(at(100,-100).x);
      expect(localY(extra[0].b)).toBeLessThan(-5);
      expect(localY(extra[1].a)).toBeGreaterThan(5);
      expect(localY(extra[1].b)).toBeCloseTo(100);
      expect(localY(next.rails![0].a)).toBeCloseTo(100);
      expect(next.footprints).toBe(level.footprints);
      expect(next.sliders).toBe(level.sliders);
      expect(sideBoundaries(sheet,next)).toBe(next);
    });
  }
  it('does not close a verified passage or cross a void or a stair',()=>{
    for(const kind of ['passage','stair','void']){
      const {sheet,level,line,rect}=sample(0,'intact');
      if(kind==='passage')level.passages=[line(105,-19,105,19)];
      if(kind==='stair')level.stairs=[rect(81,-19,101,19)];
      if(kind==='void')level.footprints!.push(rect(82,-19,99,19).reverse());
      const extra=sideBoundaries(sheet,level).structuralWalls!.slice(3);
      expect(extra).toHaveLength(2);
      expect(extra[0].b.y*7).toBeLessThan(285-19);
      expect(extra[1].a.y*7).toBeGreaterThan(285+19);
    }
  });
  it('ignores a lone stroke, a solid hatch, a duplicate facade or an unpaired bay',()=>{
    for(const mode of ['single','filled','duplicate','unpaired','ceiling','missing']){
      const {sheet,level,line}=sample(0,mode);
      if(mode==='duplicate')level.structuralWalls!.push(line(100,-102,100,197));
      if(mode==='unpaired')level.sliders!.pop();
      if(mode==='ceiling')level.purpose='ceiling';
      if(mode==='missing')level.footprints=[];
      expect(sideBoundaries(sheet,level)).toBe(level);
    }
  });
  it('requires an independent slab and crossing wall for an outer edge',()=>{
    const {sheet,level,rect}=sample(0,'intact');
    level.structuralWalls!.shift();
    expect(sideBoundaries(sheet,level).rails).toEqual([]);
    level.footprints=[rect(-200,-102,100,101)];
    expect(sideBoundaries(sheet,level)).toBe(level);
    expect(sideBoundaries({...sheet,pixels:new Uint32Array(2)},level)).toBe(level);
  });
});
