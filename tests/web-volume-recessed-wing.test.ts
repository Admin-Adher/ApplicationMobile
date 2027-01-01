import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {recessedWing} from '../vercel-app/app/web/plan-reserve-workspace/volume-recessed-wing';

// Construct strokes on a blank synthetic sheet. Vary bearing, handedness,
// direction, scale and the segmentation of the two longest faces.
function drawing(angle:number,mirror=1,omit='',scale=1.28){
  const width=982,height=936,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle)*scale,s=Math.sin(angle)*scale;
  const point=(x:number,y:number)=>({x:483+x*c-mirror*(y+210)*s,y:461+x*s+mirror*(y+210)*c});
  const p=(x:number,y:number)=>{const a=point(x,y);return {x:a.x*100/width,y:a.y*100/height};};
  const line=([x,y,r,b]:number[])=>({a:p(r,b),b:p(x,y)});
  const box=(x:number,y:number,u:number,v:number)=>[p(x-u,y-v),p(x+u,y-v),p(x+u,y+v),p(x-u,y+v)];
  const walls=[
    [76,-271,76,-90],[76,-90,76,5],[-7,-168,-7,15],[66,-406,66,-319],
    [-2,0,0,0],[74,0,82,0],[-8,-261,-8,-181],[45,-282,47,-212],[38,-187,34,-187],
    [20,-186,-10,-185],[-10,-162,38,-164],[43,-366,43,-319],[38,-209,38,-164],
    [-10,-9,-10,37],[4,-365,43,-366],[-8,-405,66,-405],[-8,-282,53,-282],
    [83,-410,83,-381],[76,-71,81,-73],[-8,-405,-8,-319],[-8,-282,-8,-274],
    [115,-100,130,-100],
  ].map(line);
  const level={structuralWalls:walls,openings:[[0,0,74,0],[-5,-181,-5,-168],[-5,-274,-5,-261]].map(line),
    doors:[[20,-186,34,-187],[51,-282,72,-282]].map(line),
    beds:[box(21,-76,20,19)],nightstands:[box(3,-107,5,5),box(1,-47,5,5)],
    consoles:[box(69,-78,5,22)],footprints:[box(35,-193,60,242)],
    stairs:[box(-60,-200,12,24)]} as unknown as VolumeLevel;
  const mark=(x:number,y:number)=>{
    const a=point(x,y);pixels[Math.floor(a.x)+Math.floor(a.y)*width]=0xff000000;
  };
  const lines=[
    [3,-365,41,-365],[40,-361,40,-322],[3,-330,18,-330],[66,-399,66,-323],
    [16,-283,49,-283],[47,-278,47,-234],[-1,-232,18,-232],[36,-232,45,-232],
    [39,-207,39,-188],[-2,-163,35,-163],[-4,-122,48,-122],[71,-122,75,-122],
    [75,-235,75,-135],[68,-20,68,-11],[69,-11,80,-11],[1,0,73,0],
    [5,-353,37,-353],[23,-360,34,-360],[23,-355,34,-355],[10,-228,10,-189],
    [2,-221,2,-211],[2,-201,2,-191],[-2,-145,46,-145],[21,-160,21,-146],
    [64.5,-96,64.5,-21],[65,-20,74,-20],[7,-117,7,-100],[7,-53,7,-13],
    [54,-42,54,-37],[58,-44,64,-44],[58,-33,64,-33],
    [11,-32,28,-45],[28,-45,35,-36],[35,-36,18,-23],[18,-23,11,-32],
  ];
  if(omit!=='track')lines.push([11,-5.5,26,-5.5],[58,-5.5,72,-5.5]);
  if(omit!=='tub')lines.push([3,-276,35,-276],[3,-261,35,-261],[1,-256,44,-256],[9,-273,32,-273]);
  for(let i=0;i<600;i++){
    const t=i/600,a=t*Math.PI/2;
    for(const [x,y,r,b] of lines)mark(x+t*(r-x),y+t*(b-y));
    if(omit==='closed')for(let j=-4;j<=4;j+=.25)mark(46+t*18,-319.5+j);
    for(const [x,y,d] of [[37.4,-319,-18],[46,-319,18],[15,-289.5,24.5],[34.3,-232.7,-14.5]]){
      mark(x+t*d,y);mark(x,y-t*Math.abs(d));
      if(x!==46||omit!=='arc')mark(x+d*Math.cos(a),y-Math.abs(d)*Math.sin(a));
    }
    for(const [x,y] of [[3.9,-341],[-2.8,-174]]){
      mark(x+t*8,y-4);mark(x+t*8,y+4);mark(x+8+4*Math.sin(2*a),y+4*Math.cos(2*a));
    }
    for(const [x,y] of [[2,-107],[2,-47],[69,-50]])mark(x+4*Math.cos(4*a),y+4*Math.sin(4*a));
  }
  return {sheet:{width,height,pixels},level,box,line};
}

describe('recessed through-suite',()=>{
  it.each([[0,1,1.4],[.44,-1,1.2],[-1.25,1,1.65],[2.43,-1,1.05]])('recovers separate leaves and furniture at %s / %s',(angle,sign,scale)=>{
    const {sheet,level}=drawing(angle,sign,'',scale),original=JSON.stringify(level);
    const out=recessedWing(sheet,level);
    expect(out).not.toBe(level);
    expect(out.doors).toHaveLength(6);
    expect(out.doors![0].b).not.toEqual(out.doors![1].a);
    expect(out.openings).toHaveLength(2);
    expect(out.sliders?.map(t=>t.panels)).toEqual([2]);
    expect(out.fittings?.map(t=>t.kind)).toEqual(['wcBowl','wcBowl','vanityRight','vanityDouble','bathTub','paddedSeat']);
    expect(out.bedsideLights).toHaveLength(2);
    expect(out.deskLights).toHaveLength(1);
    expect(out.chairs).toHaveLength(1);
    expect(out.wardrobes).toHaveLength(2);
    expect(out.serviceVoids).toHaveLength(4);
    expect(out.structuralWalls).toContain(level.structuralWalls!.at(-1));
    expect(out.stairs).toBe(level.stairs);
    expect(out.beds).toBe(level.beds);
    expect(out.footprints).toBe(level.footprints);
    expect(JSON.stringify(level)).toBe(original);
    expect(recessedWing(sheet,out)).toBe(out);
  });
  it.each(['arc','closed','track','wall','void','door','occupied','gap','exterior','blank'])('vetoes %s',reason=>{
    const {sheet,level,line,box}=drawing(.2,1,reason);
    if(reason==='void')level.serviceVoids=[box(25,-105,4,8)];
    if(reason==='gap')level.structuralWalls!.shift();
    if(reason==='door')level.doors!.push(line([2,-312,40,-312]));
    if(reason==='wall')level.structuralWalls!.push(line([15,-201,13,-315]));
    if(reason==='occupied')level.fittings=[{kind:'bathTub',room:'',ring:box(28,-268,15,6)}];
    if(reason==='exterior')level.footprints!.push(box(35,-340,5,5));
    if(reason==='blank')sheet.pixels.fill(0xffffffff);
    expect(recessedWing(sheet,level)).toBe(level);
  });
  it('does not infer a tub from the surrounding walls',()=>{
    const {sheet,level}=drawing(.36,1,'tub');
    const out=recessedWing(sheet,level);
    expect(out.doors).toHaveLength(6);
    expect(out.fittings?.some(f=>f.kind==='bathTub')).toBe(false);
  });
});
