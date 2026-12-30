import {describe,expect,it} from 'vitest';
import type {PlanFeature} from '../lib/copilot/plan-intelligence';
import {traceBeds} from '../vercel-app/app/web/plan-reserve-workspace/volume-furniture';

type Variant='fold'|'plain'|'shelf'|'one pillow'|'hatching'|'no foot';

function drawing(variant:Variant='fold',rotated=false){
  const width=768,height=512;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:(rotated?400-y:x)*100/width,y:(rotated?x:y)*100/height});
  const segment=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const box=(x:number,y:number,u:number,v:number)=>[point(x,y),point(u,y),point(u,v),point(x,v)];
  function ink(x:number,y:number,u:number,v:number){
    const n=Math.max(Math.abs(x-u),Math.abs(y-v));
    for(let i=0;i<=n;i++){
      const a=Math.round(x+(u-x)*i/n),b=Math.round(y+(v-y)*i/n);
      pixels[rotated?a*width+400-b:b*width+a]=0xff333333;
    }
  }
  function pillow(x:number){
    ink(x,106,x+28,106);ink(x+28,106,x+28,120);
    ink(x+28,120,x,120);ink(x,120,x,106);
  }
  ink(110,103,182,103);
  ink(110,103,110,182);ink(182,103,182,182);
  if(variant!=='no foot')ink(110,182,182,182);
  ink(65,96,230,96);
  if(variant!=='plain'){
    pillow(114);
    if(variant!=='one pillow')pillow(150);
    ink(110,121,182,variant==='shelf'?121:131);
    if(variant==='hatching')for(let x=112;x<182;x+=3)ink(x,134,x,180);
  }
  const rooms:PlanFeature[]=[{id:'room',kind:'room',label:'',...point(66,140),polygon:box(40,70,97,212)}];
  const back=segment(65,96,230,96);
  const walls=[back,segment(110,103,110,182),segment(182,182,110,182),segment(182,103,182,182)];
  const outer=box(32,40,265,261);
  const rings=[outer,box(111,104,181,181)];
  const context={structuralWalls:walls,footprints:rings,stairs:[],openings:[]};
  return {raster:{width,height,pixels},rooms,context,segment,box,rings,walls,back,outer};
}

describe('thick mattress outlines mistaken for walls and a slab cutout',()=>{
  it.each([false,true])('keeps the continuous backing wall and restores the floor, rotated=%s',rotated=>{
    const {raster,rooms,context,rings,back,outer}=drawing('fold',rotated);
    expect(traceBeds(raster,rooms,rings)).toEqual([]);
    const result=traceBeds(raster,rooms,rings,context);
    expect(result.beds).toHaveLength(1);
    const [head,,,foot]=result.beds[0];
    if(rotated)expect(head.x).toBeGreaterThan(foot.x);
    else expect(head.y).toBeLessThan(foot.y);
    expect(result.structuralWalls).toEqual([back]);
    expect(result.footprints).toEqual([outer]);
    expect(context.structuralWalls).toHaveLength(4);
    expect(rings).toHaveLength(2);
  });
  it.each(['plain','shelf','one pillow','hatching','no foot'] as const)('leaves a %s drawing intact',variant=>{
    const {raster,rooms,context,rings,walls}=drawing(variant);
    const result=traceBeds(raster,rooms,rings,context);
    expect(result.beds).toEqual([]);
    expect(result.structuralWalls).toBe(walls);
    expect(result.footprints).toBe(rings);
  });
  it('retains a real opening, attached walls, stairs and sliding doors even near a convincing symbol',()=>{
    const {raster,rooms,context,rings,walls,segment,box,outer}=drawing();
    for(const input of [
      {...context,footprints:[outer,box(100,100,190,195)]},
      {...context,footprints:[...rings,box(151,159,158,168)]},
      {...context,structuralWalls:walls.slice(1)},
      {...context,structuralWalls:walls.slice(0,3)},
      {...context,structuralWalls:[...walls,segment(110,182,110,216)]},
      {...context,structuralWalls:[...walls,segment(110,146,65,146)]},
      {...context,structuralWalls:[...walls,segment(110,103,182,103)]},
      {...context,stairs:[box(160,150,200,215)]},
      {...context,openings:[segment(182,133,182,173)]},
    ]){
      const result=traceBeds(raster,rooms,rings,input);
      expect(result.beds).toEqual([]);
      expect(result.structuralWalls).toBe(input.structuralWalls);
      expect(result.footprints).toBe(input.footprints);
    }
  });
});
