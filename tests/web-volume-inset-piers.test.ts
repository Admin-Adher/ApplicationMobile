import {describe,expect,it} from 'vitest';
import {insetPiers} from '../vercel-app/app/web/plan-reserve-workspace/volume-inset-piers';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(dir:number){
  const width=1800,height=420;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
  const p=(u:number,v:number)=>point(600+.8*u-.6*v*dir,142+.6*u*dir+.8*v);
  const perimeter={a:p(-96,0),b:p(96,0)},inset={a:p(-45,13),b:p(70,13)};
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    footprints:[[perimeter.a,perimeter.b,p(96,170),p(-96,170)]],structuralWalls:[perimeter,inset]};
  const x=600-4*dir,y=147;
  const paint=(fill=0xff818181,rim=0xff000000)=>{
    for(let i=-5;i<=5;i++)for(let j=-5;j<=5;j++)
      pixels[(y+j)*width+x+i]=(Math.max(Math.abs(i),Math.abs(j))===5?rim:fill);
  };
  paint();
  return {sheet:{width,height,pixels},level,paint,x,y,point,perimeter,inset};
}

describe('Square piers in an oblique facade',()=>{
  it('keeps the printed page direction, including mirrored forms and grid strokes',()=>{
    for(const dir of [-1,1]){
      const {sheet,level,x,y}=sample(dir);
      for(let d=-14;d<=14;d++)sheet.pixels[(y+d)*sheet.width+x]=0xff000000;
      const result=insetPiers(sheet,level);
      expect(result).toHaveLength(1);
      const [{a,b,square}]=result;
      expect(square).toBe(true);
      expect(a.y).toBe(b.y);
      expect(Math.abs((a.x+b.x)*sheet.width/200-x)).toBeLessThan(1.1);
      expect(Math.abs(a.y*sheet.height/100-y)).toBeLessThan(1.1);
      expect((b.x-a.x)*sheet.width/100).toBeCloseTo(10);
      expect(insetPiers(sheet,{...level,posts:result})).toEqual([]);
    }
  });
  it('requires both supporting walls, the rim and the fill, without touching openings',()=>{
    for(const kind of ['no-inner','no-outer','blank','solid','no-rim','door','far','bad-sheet']){
      const {sheet,level,x,y,point,paint,perimeter,inset}=sample(1);
      if(kind==='no-inner')level.structuralWalls=[perimeter];
      if(kind==='no-outer')level.structuralWalls=[inset];
      if(kind==='blank')paint(0xffffffff);
      if(kind==='solid')paint(0xff000000);
      if(kind==='no-rim')paint(0xff828282,0xff828282);
      if(kind==='door')level.doors=[{a:point(x-12,y),b:point(x+12,y)}];
      if(kind==='far')level.structuralWalls=[perimeter,{a:point(x-30,y+22),b:point(x+10,y+52)}];
      if(kind==='bad-sheet')sheet.height++;
      expect(insetPiers(sheet,level),kind).toEqual([]);
    }
  });
});
