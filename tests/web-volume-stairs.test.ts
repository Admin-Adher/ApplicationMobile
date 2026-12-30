import { describe, expect, it } from 'vitest';
import { clipStairWalls, traceStairFlights, traceStairs } from '../vercel-app/app/web/plan-reserve-workspace/volume-stairs';
import type { PlanAnalysis, Point } from '../lib/copilot/plan-intelligence';
import type { WallTrace } from '../vercel-app/app/web/plan-reserve-workspace/volume-walls';

function drawing() {
  const width=500,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
  const slab=[point(20,20),point(480,20),point(480,350),point(20,350)];
  const walls:WallTrace[]=[];
  function stroke(x:number,y:number,w:number,h:number) {
    for(let i=y;i<y+h;i++) pixels.fill(0xff000000,i*width+x,i*width+x+w);
  }
  function flight(x:number,pitch=6,landing=0,steps=15) {
    const end=100+pitch*(steps-1);
    stroke(x-2,100,3,end-99+landing);
    stroke(x+25,100,3,end-99+landing);
    walls.push({a:point(x-1,100),b:point(x-1,end+landing)});
    for(let y=100;y<=end;y+=pitch) stroke(x,y,26,1);
  }
  const raster={width,height,pixels};
  const get=()=>traceStairs(raster,walls,[slab]);
  return {raster,walls,slab,stroke,flight,get};
}

describe('Printed stair flights',()=>{
  function numbers(reverse=false) {
    const lines:PlanAnalysis['lines']=[[22,reverse?47:24,'SUBE']];
    for(let i=0;i<14;i++)lines.push([21,(103+(reverse?13-i:i)*6)/4,String(i+1)]);
    return lines;
  }
  it('uses the numbered order and a direction label even when the raster is faint and broken',()=>{
    const {flight,raster,slab,walls}=drawing();
    flight(100);
    for(let i=0;i<15;i++){
      const k=(100+6*i)*raster.width;
      raster.pixels.fill(0xffffffff,k+101,k+125);
      if(i!==5&&i!==6)raster.pixels.fill(0xffdedede,k+108,k+125);
    }
    const check=(lines:PlanAnalysis['lines'])=>traceStairFlights(raster,walls,[slab],lines);
    expect(check(numbers())).toEqual([{
      poly:[{x:20,y:25},{x:25,y:25},{x:25,y:46},{x:20,y:46}],steps:14,ascent:1,
    }]);
    expect(check(numbers(true))[0]).toMatchObject({steps:14,ascent:-1});
    expect(check(numbers().slice(1))).toEqual([]);
    expect(check([...numbers(),[22,24,'UP']])).toEqual([]);
    const shuffled=numbers();
    shuffled[6][2]='9';
    expect(check(shuffled)).toEqual([]);
    raster.pixels.fill(0xffffffff);
    expect(check(numbers())).toEqual([]);
  });
  it('does not assign direction to an unnumbered flight, an isolated cue or detached labels',()=>{
    const {flight,raster,slab,walls}=drawing();
    flight(100,6,25);
    const check=(lines:PlanAnalysis['lines'])=>traceStairFlights(raster,walls,[slab],lines);
    for(const lines of [[],numbers().slice(0,1),numbers().slice(1),numbers().map(([x,y,n])=>[x+20,y,n] as [number,number,string])]){
      const flights=check(lines);
      expect(flights).toHaveLength(1);
      expect(flights[0].ascent).toBeUndefined();
    }
  });
  it('only recovers numbered end edges when both rails and a clear tread reach a printed line',()=>{
    const {flight,raster,slab,walls,stroke}=drawing();
    flight(100,6,16);
    const read=()=>traceStairFlights(raster,walls,[slab],numbers())[0];
    expect(read().poly[3].y).toBe(46);
    stroke(100,190,26,1);
    expect(read()).toMatchObject({steps:14,ascent:1});
    expect(read().poly[3].y).toBe(47.5);
    stroke(100,185,26,5);
    expect(read().poly[3].y).toBe(46);
    const detached=drawing();
    detached.flight(100);
    detached.stroke(100,190,26,1);
    expect(traceStairFlights(detached.raster,detached.walls,[detached.slab],numbers())[0].poly[3].y).toBe(46);
  });
  function opposed(){
    const {flight,raster,stroke,walls}=drawing();
    const point=(x:number,y:number)=>({x:x/5,y:y/4});
    flight(100,6,20,17);
    stroke(91,100,2,97);
    flight(240,6,11,16);
    stroke(231,100,2,91);
    stroke(238,80,3,20);
    stroke(265,80,3,20);
    stroke(240,196,26,4);
    walls.push({a:point(238,198),b:point(267,198)});
    const rings=[[point(20,116),point(180,116),point(180,300),point(20,300)],
      [point(200,40),point(350,40),point(350,199),point(200,199)]];
    return {read:(lines:PlanAnalysis['lines']=[])=>traceStairFlights(raster,walls,rings,lines),
      walls,raster,stroke,rings};
  }
  it('pairs opposed arrivals only with independent low ends and bounded, clear landings',()=>{
    const {read,walls,raster,rings}=opposed();
    const flights=read();
    expect(flights).toMatchObject([{steps:16,ascent:1,arrival:true,inferred:true},
      {steps:16,ascent:-1,arrival:true,inferred:true}]);
    expect(flights.map(f=>[f.poly[0].y,f.poly[3].y])).toEqual([[25,49],[25,49]]);
    const {width:w,height:h}=raster,pixels=new Uint32Array(w*h);
    for(let i=0;i<w;i++)for(let j=0;j<h;j++)pixels[i*h+j]=raster.pixels[j*w+i];
    const flip=(p:Point)=>({x:p.y,y:p.x});
    const rotated=traceStairFlights({width:h,height:w,pixels},walls.map(l=>({a:flip(l.a),b:flip(l.b)})),
      rings.map(r=>r.map(flip)));
    expect(rotated).toEqual(flights.map(f=>({...f,poly:f.poly.map(flip)})));
  });
  it('does not infer an arrival from conflicting labels, missing returns or a blocked landing',()=>{
    for(const mode of ['cue','return','blocked','single','ink']){
      const {read,stroke,walls,raster}=opposed();
      if(mode==='blocked')stroke(100,198,26,14);
      if(mode==='return')walls.pop();
      if(mode==='single')walls.shift();
      if(mode==='ink')for(let j=196;j<200;j++)raster.pixels.fill(0xffffffff,j*500+242,j*500+264);
      const flights=read(mode==='cue'?[[21,24,'UP']]:[]);
      expect(flights.length).toBeGreaterThan(0);
      expect(flights.every(f=>!f.arrival&&!f.ascent&&!f.inferred),mode).toBe(true);
    }
  });
  it('removes only transverse wall strokes inside stair treads, preserving registration',()=>{
    const {flight,raster,slab,walls}=drawing();
    flight(100,6,25);
    const flights=traceStairFlights(raster,walls,[slab]);
    const line=(x:number,y:number,u:number,v:number)=>({a:{x,y},b:{x:u,y:v}});
    const retained=[line(18,25,26,25),line(20,25,20,46),line(15,35,21,35),line(16,30,31,34)];
    const strokes=[...retained,line(18,32,28,32),line(27,38,19,38),line(20,34,25,34)];
    const before=JSON.stringify(strokes);
    const clipped=clipStairWalls(strokes,flights);
    expect(clipped).toEqual([...retained,line(18,32,20,32),line(25,32,28,32),line(27,38,25,38),line(20,38,19,38)]);
    expect(JSON.stringify(strokes)).toEqual(before);
    expect(clipStairWalls(clipped,flights)).toEqual(clipped);
    const flip=(p:Point)=>({x:p.y,y:p.x});
    const rotate=({a,b}:WallTrace)=>({a:flip(a),b:flip(b)});
    expect(clipStairWalls(strokes.map(rotate),flights.map(f=>({...f,poly:f.poly.map(flip)})))).toEqual(clipped.map(rotate));
  });
  it('uses the printed pitch even if one interior tread is occluded',()=>{
    const {flight,raster,slab,walls,get}=drawing();
    flight(100,7,25,17);
    const row=(100+7*8)*raster.width;
    raster.pixels.fill(0xffffffff,row+101,row+125);
    const flights=traceStairFlights(raster,walls,[slab]);
    expect(flights).toHaveLength(1);
    expect(flights[0].steps).toBe(16);
    expect(flights[0].poly).toEqual(get()[0]);
    // The undrawn edge at either end must not be extrapolated.
    raster.pixels.fill(0xffffffff,100*raster.width+101,100*raster.width+125);
    const clipped=traceStairFlights(raster,walls,[slab]);
    expect(clipped[0].steps).toBe(15);
    expect(clipped[0].poly[0].y).toBe(107*100/raster.height);
    expect(clipped[0].poly[3].y).toBe(212*100/raster.height);
  });
  it('requires evidence of a landing or corroboration by another flight on this sheet',()=>{
    const {get,flight}=drawing();
    flight(100);
    expect(get()).toEqual([]);
    flight(240);
    const result=get();
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual([{x:20,y:25},{x:25,y:25},{x:25,y:46},{x:20,y:46}]);
  });
  it('only accepts thin flanks via an adjoining wall when another flight has structural backing',()=>{
    const {get,flight,walls,raster,slab}=drawing();
    flight(100);
    const junction={a:{x:12,y:36},b:{x:19.8,y:36}};
    walls[0]=junction;
    expect(get()).toEqual([]);
    flight(240);
    expect(get()).toHaveLength(2);
    const gap=[{x:15,y:40},{x:30,y:40},{x:30,y:44},{x:15,y:44}];
    const trimmed=traceStairFlights(raster,walls,[slab,gap]);
    expect(trimmed).toHaveLength(2);
    expect(trimmed[0].steps).toBe(9);
    expect(trimmed[0].poly[3].y).toBeLessThan(40);
    walls[1]={a:{x:40,y:36},b:{x:47.8,y:36}};
    expect(get()).toEqual([]);
  });
  it('retains a bounded landing and transforms the full flight when the sheet rotates',()=>{
    const {get,flight,raster,slab,walls}=drawing();
    flight(100,6,25);
    const result=get();
    expect(result).toHaveLength(1);
    const {width:w,height:h}=raster,pixels=new Uint32Array(w*h);
    for(let x=0;x<w;x++) for(let y=0;y<h;y++) pixels[x*h+y]=raster.pixels[y*w+x];
    const flip=(p:Point)=>({x:p.y,y:p.x});
    const rotated=traceStairs({width:h,height:w,pixels},walls.map(l=>({a:flip(l.a),b:flip(l.b)})),[slab.map(flip)]);
    expect(rotated).toEqual(result.map(r=>r.map(flip)));
  });
  it('does not interpret dense hatching, a square mesh or a handful of partitions as stairs',()=>{
    const {get,flight,stroke}=drawing();
    flight(60,3,20,20);
    flight(130,6,20,5);
    flight(230,6,20,15);
    for(let i=236;i<255;i+=6) stroke(i,100,1,86);
    expect(get()).toEqual([]);
  });
  it('corroborates two independently printed frames beside missing room walls',()=>{
    const {flight,raster,slab,stroke}=drawing();
    const check=(rings:Point[][]=[slab])=>traceStairFlights(raster,[],rings);
    flight(100);
    stroke(91,100,2,85);
    expect(check()).toEqual([]);
    flight(240);
    // A thickened left edge on the second flight is still a single line.
    stroke(234,100,5,85);
    expect(check()).toEqual([]);
    stroke(230,100,2,85);
    // A fracture in one room outline interrupts the floor mask beside
    // the stair. Its independent jamb and measured treads remain present.
    const hole=[{x:14,y:31},{x:33,y:31},{x:33,y:37},{x:14,y:37}];
    const flights=check([slab,hole]);
    expect(flights).toHaveLength(2);
    expect(flights.map(f=>f.steps)).toEqual([14,14]);
    expect(flights.every(f=>f.ascent===undefined)).toBe(true);
    expect(check([slab.map(p=>({x:p.x*.36,y:p.y}))])).toEqual([]);
    expect(check([])).toEqual([]);
    // Perpendicular mesh lines disqualify an otherwise plausible pair.
    stroke(110,100,1,85);
    expect(check()).toEqual([]);
    expect(traceStairFlights(raster,[{a:{x:19.8,y:25},b:{x:19.8,y:46}}],[slab])).toEqual([]);
  });
  it('rejects independent frames when their pitches are incompatible',()=>{
    const {flight,raster,slab,stroke}=drawing();
    flight(100);
    stroke(91,100,2,85);
    flight(240,8);
    stroke(231,100,2,113);
    expect(traceStairFlights(raster,[],[slab])).toEqual([]);
  });
  it('rejects unsupported, detached, invalid or anonymous linework',()=>{
    const {raster,walls,slab,flight}=drawing();
    flight(100,6,25);
    expect(traceStairs(raster,[],[slab])).toEqual([]);
    expect(traceStairs(raster,walls,[])).toEqual([]);
    expect(traceStairs(raster,walls,[slab.map(p=>({x:p.x/10,y:p.y}))])).toEqual([]);
    expect(traceStairs({...raster,width:450},walls,[slab])).toEqual([]);
  });
});
