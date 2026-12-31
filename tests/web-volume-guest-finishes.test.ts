import {describe,expect,it} from 'vitest';
import type {Point} from '../lib/copilot/plan-intelligence';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {guestFinishes} from '../vercel-app/app/web/plan-reserve-workspace/volume-guest-finishes';

const rect=(x:number,y:number,r:number,b:number)=>[{x,y},{x:r,y},{x:r,y:b},{x,y:b}];
const line=(x:number,y:number,r:number,b:number)=>({a:{x,y},b:{x:r,y:b}});
const outline=[{x:20,y:20},{x:38,y:20},{x:38,y:48},{x:22,y:48},{x:22,y:40},{x:20,y:40}];
const party=line(20,15,20,71),back=line(20,20,38,20),entry=line(38,20,38,29);
const walls=[party,back,entry,line(38,35,38,52),line(20,48,38,48),line(20,52,38,52),
  line(20,40,25,40),line(29,40,31,40),line(35,40,38,40),line(30,40,30,48),line(22,40,22,48)];
const room={id:'a',kind:'room' as const,label:'',x:30,y:60,polygon:rect(14,52,42,71)};
const level:VolumeLevel={width:920,height:800,id:'f',label:'',rooms:[room],pins:[],footprints:[rect(2,2,98,98)],
  structuralWalls:walls,sideAccess:[line(38,29,38,35)],doors:[line(25,40,29,40),line(31,40,35,40)],
  insetCounters:[[{x:20,y:20},{x:20,y:40},{x:25,y:40},{x:25,y:20}]],
  basins:[rect(21,27,24,30),rect(21,33,24,36)],baths:[rect(26,21,36,25)],toilets:[rect(22,43,26,45)]};

describe('Measured guest washroom finishes',()=>{
  it('covers both internal thresholds up to the WC lining, keeping the duct and vestibule clear',()=>{
    const before=JSON.stringify(level);
    expect(guestFinishes(level)).toEqual([outline]);
    expect(JSON.stringify(level)).toBe(before);
    expect(guestFinishes({...level,insetCounters:[...level.insetCounters!,...level.insetCounters!]})).toEqual([outline]);
  });
  it('distinguishes disposable segmentation candidates from confirmed contours without a room name',()=>{
    const hint={...room,id:'b',candidate:true as const,polygon:rect(23,41,29,47)};
    expect(guestFinishes({...level,rooms:[room,hint]})).toEqual([outline]);
    expect(guestFinishes({...level,rooms:[room,{...hint,confirmed:true}]})).toEqual([]);
    expect(guestFinishes({...level,rooms:[{...room,polygon:hint.polygon}]})).toEqual([]);
  });
  it('follows a single measured sliding passage when the bath and toilet are reversed',()=>{
    const accessible={...level,rooms:[],doors:[],slidingAccess:[line(32,40,26,40)],
      structuralWalls:[party,back,entry,line(38,35,38,56),line(20,56,38,56),line(20,40,26,40),line(32,40,38,40)],
      baths:[rect(32,42,37,55)],toilets:[rect(32,21,35,25)]};
    expect(guestFinishes(accessible)).toEqual([rect(20,20,38,56)]);
    expect(guestFinishes({...accessible,slidingAccess:[]})).toEqual([]);
    expect(guestFinishes({...accessible,toilets:level.toilets})).toEqual([]);
  });
  it('uses the drawing axes on a non-square sheet with reflection and rotation',()=>{
    for(const mirror of [1,-1]){
      const move=({x,y}:Point)=>({x:50+mirror*.8*(x-30)-.6*(y-36)*800/920,
        y:50+mirror*.6*(x-30)*920/800+.8*(y-36)});
      const lines=(s:typeof walls)=>s.map(({a,b})=>({a:move(b),b:move(a)}));
      const quads=(q:Point[][])=>q.map(r=>r.map(move));
      const result=guestFinishes({...level,rooms:[],structuralWalls:lines(walls),doors:lines(level.doors!),
        sideAccess:lines(level.sideAccess!),insetCounters:quads(level.insetCounters!),basins:quads(level.basins!),
        baths:quads(level.baths!),toilets:quads(level.toilets!)});
      expect(result).toHaveLength(1);
      const wanted=outline.map(move);
      if(mirror<0)wanted.reverse();
      wanted.forEach(({x,y},i)=>{
        expect(result[0][i].x).toBeCloseTo(x,7);
        expect(result[0][i].y).toBeCloseTo(y,7);
      });
    }
  });
  it('rejects missing walls, open gaps, blocked entries and insufficient or ambiguous fixtures',()=>{
    for(const wall of walls.filter((_,i)=>i!==5))
      expect(guestFinishes({...level,structuralWalls:walls.filter(w=>w!==wall)})).toEqual([]);
    for(const change of [
      {sideAccess:[]},{sideAccess:[line(38,30,38,35)]},{sideAccess:[...level.sideAccess!,line(39,29,39,35)]},
      {structuralWalls:[...walls,line(38,28,38,33)]},{doors:[level.doors![0]]},{basins:level.basins!.slice(0,1)},
      {basins:[...level.basins!,rect(22,22,24,24)]},{baths:[]},{toilets:[]},{toilets:[rect(21,24,23,26)]},
      {insetCounters:[]},{footprints:[]},{purpose:'ceiling' as const},
    ])expect(guestFinishes({...level,...change})).toEqual([]);
  });
  it('does not paint an existing room, crossing wardrobe, stair, exterior notch or internal slab hole',()=>{
    for(const change of [
      {rooms:[{...room,polygon:rect(17,17,50,53)}]},{rooms:[{...room,polygon:rect(30,47,50,53)}]},
      {wardrobes:[rect(14,29,48,30)]},{stairs:[rect(24,22,26,26)]},{footprints:[rect(2,2,36,98)]},
      {footprints:[...level.footprints!,rect(32,32,33,34)]},
    ])expect(guestFinishes({...level,...change})).toEqual([]);
  });
});

describe('Separate, oblique washroom compartments',()=>{
  const outer=[line(20,20,20,60),line(20,20,30,20),line(35,20,38,20),line(38,20,38,49),line(38,49,38,60),
    line(20,40,29,40),line(34,40,38,40),line(20,60,38,60)];
  const plan:VolumeLevel={...level,width:800,rooms:[],sideAccess:[],structuralWalls:outer,
    doors:[line(30,20,35,20),line(29,40,34,40)],baths:[rect(22,42,26,47)],toilets:[rect(65,65,68,69)]};
  it('uses only closed faces and shares the measured threshold through an oblique rotation',()=>{
    const turn=({x,y}:Point)=>({x:50+.8*(x-30)-.6*(y-40),y:50+.6*(x-30)+.8*(y-40)});
    const lines=(s:typeof walls)=>s.map(({a,b})=>({a:turn(a),b:turn(b)}));
    const quads=(q:Point[][])=>q.map(r=>r.map(turn));
    const result=guestFinishes({...plan,structuralWalls:lines(outer),doors:lines(plan.doors!),
      insetCounters:quads(plan.insetCounters!),basins:quads(plan.basins!),baths:quads(plan.baths!)});
    expect(result).toHaveLength(2);
    for(const ring of result)for(const p of [turn({x:29,y:40}),turn({x:34,y:40})])
      expect(ring.some(q=>Math.hypot(p.x-q.x,p.y-q.y)<1e-6)).toBe(true);
  });
  it('keeps an open bay, slab void, blocked bay or isolated fixture neutral',()=>{
    expect(guestFinishes({...plan,structuralWalls:outer.slice(0,-1)})).toHaveLength(1);
    expect(guestFinishes({...plan,wardrobes:[rect(23,45,24,49)]})).toHaveLength(1);
    expect(guestFinishes({...plan,footprints:[...plan.footprints!,rect(26,42,30,44)]})).toHaveLength(1);
    expect(guestFinishes({...plan,doors:[plan.doors![0]]})).toHaveLength(0);
    expect(guestFinishes({...plan,basins:plan.basins!.slice(0,1)})).toHaveLength(0);
    expect(guestFinishes({...plan,rooms:[{...room,polygon:rect(23,21,24,34)}]})).toHaveLength(0);
  });
  it('stops at a half-track aligned with a measured wall break, retaining no finish in the recess',()=>{
    const result=guestFinishes({...plan,slidingAccess:[line(21,49,29,49)]});
    expect(result).toHaveLength(2);
    expect(Math.max(...result.flat().map(p=>p.y))).toBeCloseTo(49,6);
    expect(guestFinishes({...plan,slidingAccess:[line(21,51,29,51)]})).toHaveLength(1);
  });
});
