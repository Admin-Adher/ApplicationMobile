import { describe, expect, it } from 'vitest';
import { crosses, traceFeatures, wallMask, type Anchor } from '../lib/copilot/plan-extract-raster';
import { locate } from '../lib/copilot/plan-intelligence';

const width=400,height=300;
const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
function room(id:string,x:number,y:number,leaderY?:number):Anchor {
  const feature={id,label:id,kind:'room' as const,...point(x,y)};
  return {feature,u:1,v:0,w:leaderY===undefined?22:4,h:6,
    leader:leaderY===undefined?undefined:{from:point(x,leaderY),to:point(x,y)}};
}
function drawing() {
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function stroke(x0:number,y0:number,x1:number,y1:number,gray=0) {
    for(let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++) pixels[y*width+x]=0xff000000+gray*0x10101;
  }
  function box(x0:number,y0:number,x1:number,y1:number,gray=0) {
    stroke(x0,y0,x1,y0,gray); stroke(x0,y1,x1,y1,gray);
    stroke(x0,y0,x0,y1,gray); stroke(x1,y0,x1,y1,gray);
  }
  return {width,height,pixels,stroke,box};
}

describe('room boundaries on the rendered plan',()=>{
  it('removes both legs of a connector without erasing crossing walls',()=>{
    const r=drawing(),anchor=room('office',90,110);
    r.stroke(90,40,90,110);
    r.stroke(90,40,180,40);
    r.stroke(140,12,140,110);
    r.stroke(20,65,215,65);
    anchor.leader={from:point(180,40),to:point(90,110),elbow:point(90,40)};
    const mask=wallMask(r,155,10,0,[anchor]);
    expect(mask[50*width+90]).toBe(0);
    expect(mask[40*width+120]).toBe(0);
    expect(mask[40*width+140]).toBeTruthy();
    expect(mask[65*width+90]).toBeTruthy();
  });
  it('uses a bounded gap in an otherwise continuous partition to isolate two rooms',()=>{
    const r=drawing(),rooms=[room('A',75,80),room('B',178,80)];
    r.box(40,40,220,140);
    r.stroke(130,40,130,90); r.stroke(130,103,130,140);
    traceFeatures(r,rooms);
    const features=rooms.map(a=>a.feature);
    const pins=[[100,100],[130.5,96],[158,96],[15,15]].map(([x,y],i)=>({number:i+1,title:'Pin',status:'open',...point(x,y)}));
    const result=locate({width,height,features,lines:[]},{version:0,revisions:[]},pins);
    expect(result.map(f=>f.pins)).toEqual([[1],[3]]);
    expect(crosses(features[0].polygon!,features[1].polygon!)).toBe(false);
  });

  it('requires two aligned faces for a wider door and leaves an unsupported opening alone',()=>{
    const r=drawing(),tag=room('Hall',100,100);
    r.stroke(40,40,180,40); r.stroke(40,40,40,150); r.stroke(180,40,180,150);
    r.stroke(40,150,95,150); r.stroke(119,150,180,150);
    traceFeatures(r,[tag]);
    expect(tag.feature.polygon).toBeUndefined();
    r.stroke(40,154,95,154); r.stroke(119,154,180,154);
    traceFeatures(r,[tag]);
    expect(tag.feature.polygon).toHaveLength(4);
  });

  it('recovers light, one-pixel wall strokes without joining dashed grid lines',()=>{
    const r=drawing(),tag=room('Studio',100,100);
    r.box(40,40,175,155,210);
    for(let i=40;i<155;i+=10) r.stroke(125,i,125,i+5);
    traceFeatures(r,[tag]);
    expect(tag.feature.polygon).toHaveLength(4);
    expect(Math.max(...tag.feature.polygon!.map(p=>p.x))).toBeCloseTo(point(175,0).x);
  });

  it('removes only the leader stroke, keeping perpendicular walls and the original pixels',()=>{
    const r=drawing(),tag=room('Office',100,112,12);
    r.box(40,55,170,155); r.stroke(100,12,100,112);
    const copy=r.pixels.slice();
    const mask=wallMask(r,155,10,0,[tag]);
    expect(mask[55*width+100]).toBe(1);
    expect(mask[75*width+100]).toBe(0);
    traceFeatures(r,[tag]);
    expect(tag.feature.polygon).toHaveLength(4);
    expect(r.pixels.every((p,i)=>p===copy[i])).toBe(true);
  });

  it('closes a capped double jamb against the facing wall only with two distinct callouts',()=>{
    const r=drawing(),tags=[room('Bath',90,110,15),room('Laundry',170,110,15)];
    r.box(45,50,215,130);
    r.stroke(126,50,126,118); r.stroke(133,50,133,118); r.stroke(126,118,133,118);
    const ambiguous=[room('Bath',90,110),room('Laundry',170,110)];
    traceFeatures(r,ambiguous);
    expect(ambiguous.every(a=>!a.feature.polygon)).toBe(true);
    for(const x of [90,170]) r.stroke(x,15,x,110);
    traceFeatures(r,tags);
    expect(tags.every(a=>a.feature.polygon)).toBe(true);
    expect(crosses(tags[0].feature.polygon!,tags[1].feature.polygon!)).toBe(false);
  });

  it('still abstains on a broad unbounded opening or two labels in one faint enclosure',()=>{
    const r=drawing(),a=room('A',70,70),b=room('B',150,75);
    r.stroke(40,50,40,130); r.stroke(40,50,180,50); r.stroke(180,50,180,130);
    traceFeatures(r,[a]);
    expect(a.feature.polygon).toBeUndefined();
    r.pixels.fill(0xffffffff);
    r.box(40,50,180,130,180);
    traceFeatures(r,[a,b]);
    expect([a.feature.polygon,b.feature.polygon]).toEqual([undefined,undefined]);
  });

  it('rejects orthogonal self-intersections and intersecting fallback contours',()=>{
    const first=[point(40,40),point(130,40),point(130,100),point(40,100)];
    const other=[point(60,0),point(100,0),point(100,140),point(60,140)];
    const bent=[point(40,40),point(130,40),point(130,100),point(70,100),point(70,10),
      point(10,10),point(10,70),point(40,70)];
    expect(crosses(first,first)).toBe(false);
    expect(crosses(first,other)).toBe(true);
    expect(crosses(bent,bent)).toBe(true);
  });
});
