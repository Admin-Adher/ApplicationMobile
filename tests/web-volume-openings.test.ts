import { describe, expect, it } from 'vitest';
import type { Point } from '../lib/copilot/plan-intelligence';
import { traceVolumeOpenings } from '../vercel-app/app/web/plan-reserve-workspace/volume-openings';
import { traceVolumeWalls, type WallTrace } from '../vercel-app/app/web/plan-reserve-workspace/volume-walls';

function drawing() {
  const width=800, height=500, pixels=new Uint32Array(width*height).fill(0xffffffff);
  function stroke(x:number,y:number,length:number,depth:number) {
    for(let row=y;row<y+depth;row++) pixels.fill(0xff000000,row*width+x,row*width+x+length);
  }
  const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
  const rect=(l:number,t:number,r:number,b:number)=>[point(l,t),point(r,t),point(r,b),point(l,b)];
  const wall=(l:number,r:number,y=60)=>({a:point(l+.5,y+.5),b:point(r+.5,y+.5)});
  const walls=[wall(70,299),wall(350,740)];
  const footprints=[rect(70,57,741,420)];
  const raster={width,height,pixels};
  const get=(traces:WallTrace[]=walls,rings:Point[][]=footprints)=>traceVolumeOpenings(raster,traces,rings);
  function supports() {
    stroke(70,57,230,7);
    stroke(350,57,391,7);
  }
  function frame() {
    stroke(300,58,50,1);
    stroke(300,62,50,1);
    stroke(324,58,2,5);
  }
  return {point,rect,wall,walls,stroke,frame,supports,get,footprints,raster};
}

describe('Evidence for facade openings',()=>{
  it('uses the existing wall endpoints on a non-square sheet and does not duplicate reversed traces',()=>{
    const {supports,frame,walls,get}=drawing();
    supports();
    frame();
    const result=get([...walls,...walls.map(({a,b})=>({a:b,b:a}))]);
    expect(result).toHaveLength(1);
    expect(result[0].a).toEqual(walls[0].b);
    expect(result[0].b).toEqual(walls[1].a);
  });
  it('needs both heavy jambs and parallel frame strokes with a clear channel',()=>{
    const {stroke,supports,get}=drawing();
    supports();
    expect(get()).toEqual([]);
    stroke(300,58,50,1);
    expect(get()).toEqual([]);
    stroke(300,62,18,1);
    expect(get()).toEqual([]);
    stroke(300,57,50,7);
    expect(get()).toEqual([]);
    const unsupported=drawing();
    unsupported.frame();
    expect(unsupported.get()).toEqual([]);
  });
  it('rejects interiors, detached symbols, non-collinear walls and intervening wall segments',()=>{
    const {rect,frame,supports,get,walls,wall}=drawing();
    supports();
    frame();
    expect(get(walls,[rect(10,10,750,450)])).toEqual([]);
    expect(get(walls,[rect(10,110,750,450)])).toEqual([]);
    expect(get([walls[0],wall(350,740,64)])).toEqual([]);
    expect(get([...walls,wall(318,335)])).toEqual([]);
  });
  it('can recognize framing along the boundary of an inner courtyard',()=>{
    const {rect,frame,supports,get,walls}=drawing();
    supports();
    frame();
    expect(get(walls,[rect(10,10,750,450),rect(70,64,741,420)])).toHaveLength(1);
  });
  it('keeps projected positions when the sheet and its walls rotate together',()=>{
    const {raster,walls,supports,frame,footprints}=drawing();
    supports();
    frame();
    const pixels=new Uint32Array(raster.pixels.length);
    for(let y=0;y<raster.height;y++) for(let x=0;x<raster.width;x++)
      pixels[x*raster.height+y]=raster.pixels[y*raster.width+x];
    const transpose=({x,y}:Point)=>({x:y,y:x});
    const result=traceVolumeOpenings({width:raster.height,height:raster.width,pixels},
      walls.map(({a,b})=>({a:transpose(a),b:transpose(b)})),footprints.map(r=>r.map(transpose)));
    expect(result).toEqual([{a:transpose(walls[0].b),b:transpose(walls[1].a)}]);
  });
  it('checks sloping runs in raster pixels even when page percentages stretch one axis',()=>{
    const {raster,point,get}=drawing();
    const c=Math.cos(.31), s=Math.sin(.31);
    const at=(u:number,v:number)=>point(250+u*c-v*s,120+u*s+v*c);
    for(let y=0;y<raster.height;y++) for(let x=0;x<raster.width;x++) {
      const px=x+.5-250, py=y+.5-120;
      const t=px*c+py*s, n=Math.abs(py*c-px*s);
      if (t<-110 || t>260) continue;
      if ((t<=0||t>=50) ? n<3.6 : n>1.3&&n<2.8) raster.pixels[y*raster.width+x]=0xff000000;
    }
    const rings=[[at(-110,-3),at(260,-3),at(260,160),at(-110,160)]];
    const traces=[{a:at(-110,0),b:at(0,0)},{a:at(50,0),b:at(260,0)}];
    const result=get(traces,rings);
    expect(result).toHaveLength(1);
    expect(result[0].a.x).toBeCloseTo(traces[0].b.x);
    expect(result[0].b.y).toBeCloseTo(traces[1].a.y);
  });
  it('works on wall traces from the production pipeline',()=>{
    const {frame,supports,footprints,raster,get}=drawing();
    supports();
    frame();
    const traces=traceVolumeWalls(raster,footprints);
    expect(get(traces)).toHaveLength(1);
  });
  it('refuses invalid, oversized and missing evidence',()=>{
    const {raster,frame,supports,footprints,walls,get}=drawing();
    supports();
    frame();
    expect(get(walls,[])).toEqual([]);
    expect(get(new Array(481).fill(walls[0]))).toEqual([]);
    expect(get(walls,[[{x:101,y:0},...footprints[0]]])).toEqual([]);
    expect(traceVolumeOpenings({...raster,width:799},walls,footprints)).toEqual([]);
    expect(traceVolumeOpenings(raster,[],footprints)).toEqual([]);
  });
});

describe('Separate facade joints from annotation strokes',()=>{
  it('rejects a pair of dimension lines even when one has a grey antialiased edge',()=>{
    const {stroke,raster,get,walls,footprints}=drawing();
    stroke(70,60,671,1);
    stroke(70,57,280,1);
    raster.pixels.fill(0xff939393,61*raster.width+70,61*raster.width+741);
    expect(traceVolumeOpenings(raster,walls,footprints,'protect')).toHaveLength(1);
    expect(get()).toEqual([]);
  });
  it('does not pair a tag edge or a parallel guide with an unrelated wall face',()=>{
    const {stroke,supports,get}=drawing();
    supports();
    stroke(300,61,50,1);
    stroke(300,66,50,1);
    expect(get()).toEqual([]);
  });
  it('keeps an off-centre frame with clear jambs and ink on the wall axis',()=>{
    const {stroke,supports,get}=drawing();
    supports();
    stroke(300,60,50,1);
    stroke(300,64,50,1);
    expect(get()).toHaveLength(1);
  });
});
