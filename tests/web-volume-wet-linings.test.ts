import {describe,expect,it} from 'vitest';
import {wetLinings} from '../vercel-app/app/web/plan-reserve-workspace/volume-wet-linings';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(turn=0){
  function p(x:number,y:number){
    for(let i=0;i<turn;i++)[x,y]=[100-y,x];
    return {x,y};
  }
  const line=(x:number,y:number,u:number,v:number)=>({a:p(x,y),b:p(u,v)});
  const box=(x:number,y:number,u:number,v:number)=>[p(x,y),p(u,y),p(u,v),p(x,v)];
  const host=line(49,40,49,58),core=line(39.6,49,39.6,58),extra=line(40.9,51.5,40.9,58);
  const far=line(39.6,58,49,58),left=line(40.9,51.5,41.5,51.5),right=line(45,51.5,49,51.5);
  const walls=[host,core,extra,far,left,right];
  const level:VolumeLevel={id:'f',label:'L',width:1000,height:1000,pins:[],footprints:[box(10,10,80,80)],
    structuralWalls:walls,slidingAccess:[line(40,45,40,49)],doors:[line(41.5,51.5,45,51.5)],
    rooms:[{kind:'room',label:'Bathroom',id:'a',...p(44,47),polygon:box(41,43,48,51)},
      {kind:'room',label:'WC',id:'b',...p(44,54),polygon:box(41,52,48,57)}],
    fittings:[{kind:'vanitySingle',room:'Bathroom',backReach:.5,
      ring:[p(48,43.5),p(48,50.5),p(46,50.5),p(46,43.5)]},
      {kind:'wcBowl',room:'WC',ring:box(45,53,47,55)}]};
  // Raster and vector inputs are independent: tests can remove ink while
  // keeping a plausible wall graph, or introduce a conflicting access.
  function raster(lines=walls){
    const pixels=new Uint32Array(1000*1000).fill(0xffffffff);
    for(const {a,b} of lines){
      const x=Math.round(10*a.x),y=Math.round(10*a.y),u=Math.round(10*b.x),v=Math.round(10*b.y);
      for(let j=Math.min(y,v);j<=Math.max(y,v);j++)
        for(let i=Math.min(x,u);i<=Math.max(x,u);i++)pixels[i+1000*j]=0xff000000;
    }
    return {width:1000,height:1000,pixels};
  }
  return {level,walls,host,core,far,left,right,extra,line,box,raster};
}

describe('Wet-room wall linings',()=>{
  it.each([0,1,2,3])('joins the returns without blocking either opening, rotation %d',turn=>{
    const {level,host,line,raster}=drawing(turn),sheet=raster();
    const before=JSON.stringify(level),next=wetLinings(sheet,level);
    expect(next.structuralWalls).toEqual([host,{...line(40,49,40,58),widthPct:1},
      line(40,51.5,41.5,51.5),line(45,51.5,49,51.5),line(40,58,49,58)]);
    expect({...next,structuralWalls:level.structuralWalls}).toEqual(level);
    expect(JSON.stringify(level)).toBe(before);
    expect(wetLinings(sheet,next)).toBe(next);
  });

  it('handles a passage into a shower and preserves an attached continuation',()=>{
    const {level,host,line,raster,core,walls}=drawing();
    const structure=walls.map(l=>l===core?line(39.6,49,39.6,66):l);
    const input:VolumeLevel={...level,doors:[],passages:level.doors,structuralWalls:structure,
      fittings:[level.fittings![0],{...level.fittings![1],kind:'shower'}]};
    const result=wetLinings(raster(structure),input);
    expect(result.structuralWalls).toEqual([host,line(39.6,58,39.6,66),{...line(40,49,40,58),widthPct:1},
      line(40,51.5,41.5,51.5),line(45,51.5,49,51.5),line(39.6,58,49,58)]);
    expect(result.passages).toBe(input.passages);
  });

  it('requires independently visible lining and cap, and retains the backing wall',()=>{
    const {level,host,line,raster,walls}=drawing();
    const rim=line(48,51.5,48,58),cap=line(40.9,57,47.4,57);
    const structure=[...walls,rim,cap],input={...level,structuralWalls:structure};
    const result=wetLinings(raster(structure),input);
    expect(result.structuralWalls).toEqual([host,{...line(40,49,40,58),widthPct:1},
      line(40,51.5,41.5,51.5),line(45,51.5,49,51.5),
      {...line(40,57.5,49,57.5),widthPct:1.1},{...line(48.5,51.5,48.5,57),widthPct:1}]);
    for(const absent of [cap,rim])expect(wetLinings(raster(structure.filter(l=>l!==absent)),input)).toBe(input);
  });

  it('refuses absent strokes, mismatched images and unsupported parallel walls',()=>{
    const {level,core,far,left,right,extra,walls,line,raster}=drawing();
    for(const absent of [core,far,left,right,extra])
      expect(wetLinings(raster(walls.filter(l=>l!==absent)),level)).toBe(level);
    const sheet=raster();
    expect(wetLinings({...sheet,height:sheet.height-1},level)).toBe(level);
    const simple=walls.filter(l=>l!==extra).map(l=>l===left?line(39.6,51.5,41.5,51.5):l);
    const input={...level,structuralWalls:simple};
    expect(wetLinings(raster(simple),input)).toBe(input);
  });

  it('leaves protected fixtures, slab voids, ambiguous evidence and entrances unchanged',()=>{
    const {level,walls,core,host,far,box,line,raster}=drawing(),sheet=raster();
    const [sink,wc]=level.fittings!,blocked=box(39,53,41.5,54);
    const patches:Partial<VolumeLevel>[]=[
      {purpose:'ceiling'},{slidingAccess:[]},{doors:[]},{passages:level.doors},
      {fittings:[sink]},{fittings:[wc]},{fittings:[sink,wc,sink]},
      {fittings:[{...sink,backReach:undefined},wc]},
      {rooms:[level.rooms[0],{...level.rooms[1],candidate:true}]},
      {rooms:[...level.rooms,{...level.rooms[1],label:'Office',id:'c',polygon:blocked}]},
      {footprints:[...level.footprints!,blocked]},{stairs:[blocked]},
      {openings:[line(39,54,42,54)]},{thresholds:[line(39,54,42,54)]},
      {structuralWalls:walls.filter(w=>w!==host)},{structuralWalls:[...walls,far]},
      {structuralWalls:walls.map(w=>w===core?{...core,widthPct:.4}:w)},
    ];
    for(const patch of patches){
      const input={...level,...patch};
      expect(wetLinings(sheet,input)).toBe(input);
    }
  });

  it('distinguishes a short isolated tail from a continuation or a connected opening',()=>{
    const {level,walls,line,far,raster}=drawing(),tail=line(38,58,49,58);
    const structure=walls.map(w=>w===far?tail:w),input={...level,structuralWalls:structure};
    expect(wetLinings(raster(structure),input).structuralWalls?.at(-1)).toEqual(line(40,58,49,58));
    expect(wetLinings(raster([...structure,line(36,58,38,58)]),input)).toBe(input);
    const connected={...input,openings:[line(38,58,38,61)]};
    expect(wetLinings(raster(structure),connected)).toBe(connected);
  });
});


it('meets a continuous host without shortening it in the next room',()=>{
  const {level,walls,far,raster}=drawing();
  far.a.x=26;
  const result=wetLinings(raster(walls),level);
  expect(result.structuralWalls!.includes(far)).toBe(true);
  expect(result.structuralWalls!.some(q=>q.a.x===40&&q.b.x===40&&q.b.y===58)).toBe(true);
  expect(far.a.x).toBe(26);
});
