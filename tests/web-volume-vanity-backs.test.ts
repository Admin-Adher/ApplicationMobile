import {describe,expect,it} from 'vitest';
import {fitServiceSymbols,type FittingKind} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {fittingAtWall} from '../vercel-app/app/web/plan-reserve-workspace/volume-service-mesh';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

const rect=(x:number,y:number,r:number,b:number)=>[{x,y},{x:r,y},{x:r,y:b},{x,y:b}];
const line=(x:number,y:number,r:number,b:number)=>({a:{x,y},b:{x:r,y:b}});
const host=line(28,38.5,46,38.5);
const top=rect(32,40,40,43);
const room={id:'a',kind:'room' as const,label:'Bathroom',x:38,y:46,polygon:rect(26,39.6,49,56)};
const level:VolumeLevel={width:1200,height:800,id:'f',label:'Floor',rooms:[room],pins:[],
  footprints:[rect(2,2,98,98)],structuralWalls:[host]};
function fit(l:VolumeLevel,kind:FittingKind='vanitySingle',q=top){
  return fitServiceSymbols(l,{version:1,width:l.width,height:l.height,items:[[kind,q.map(p=>[p.x,p.y])]]});
}

describe('Vanity cabinet against a measured backing wall',()=>{
  it('keeps the original counter and plumbing footprint in all four orientations',()=>{
    for(const kind of ['vanitySingle','vanityRight','vanityDouble'] as const){
      const label=kind==='vanityRight'?'Tocador':'Bathroom';
      for(let turns=0;turns<4;turns++){
        const rotate=({x,y}:typeof top[number])=>{
          for(let i=0;i<turns;i++)[x,y]=[100-y,x];
          return {x,y};
        };
        const wall={a:rotate(host.b),b:rotate(host.a)},outline=top.map(rotate);
        const l={...level,...(turns%2?{width:800,height:1200}:{}),structuralWalls:[wall],
          rooms:[{...room,label,polygon:room.polygon.map(rotate)}]};
        const result=fit(l,kind,outline),f=result.fittings![0];
        expect(f.backReach).toBeCloseTo(12.04/23.92,6);
        expect(result.structuralWalls).toBe(l.structuralWalls);
        expect(result.footprints).toBe(l.footprints);
        const detached=fit({...l,structuralWalls:[line(1,1,1,3)]},kind,outline);
        expect(f.ring).toEqual(detached.fittings![0].ring);
      }
    }
  });
  it('closes the gap at the wall face after projection without translating the bowls',()=>{
    const l=fit(level),floors=prepareVolumes([l],l.id);
    for(const [yaw,elevation] of [[0,70],[91,32],[172,50],[279,40]]){
      const view=projectVolumes(floors,{...initialCamera,yaw,elevation},1200,850,l.id,false)[0];
      const f=view.fittings[0],sine=Math.sin(view.tilt),wall=view.walls[0];
      const q=fittingAtWall(f,view.walls,sine,2);
      const dx=wall.b.x-wall.a.x,dy=(wall.b.y-wall.a.y)/sine;
      const gap=(p:typeof top[number])=>Math.abs(dx*(p.y-wall.a.y)/sine-dy*(p.x-wall.a.x))/Math.hypot(dx,dy);
      expect(q.cabinet).toHaveLength(4);
      for(const i of [0,1]){
        expect(gap(q.cabinet![i])).toBeCloseTo(1,5);
        expect(gap(f.ring[i])).toBeGreaterThan(1);
      }
      for(let i=0;i<4;i++){
        expect(q.ring[i].x).toBeCloseTo(f.ring[i].x,6);
        expect(q.ring[i].y).toBeCloseTo(f.ring[i].y,6);
      }
      expect(q.cabinet!.slice(2)).toEqual(q.ring.slice(2));
      expect(fittingAtWall({...f,backReach:undefined},view.walls,sine,2).cabinet).toBeUndefined();
      expect(fittingAtWall(f,[],sine,2).cabinet).toBeUndefined();
    }
  });
  it('accepts roundoff, rejects short, skewed, distant, ambiguous and front walls',()=>{
    const test=(...structuralWalls:typeof host[])=>fit({...level,structuralWalls}).fittings![0].backReach;
    expect(test(line(28,38.5,46,38.5+1e-12))).toBeGreaterThan(0);
    for(const wall of [line(32.2,38.5,40,38.5),line(28,38.5,46,38.6),
      line(28,36.8,46,36.8),line(28,44,46,44),line(28,38.5,28,40)]){
      expect(test(wall)).toBeUndefined();
    }
    expect(test(host,line(30,39,42,39))).toBeUndefined();
    expect(test(host,line(33,38.4,33,39.3))).toBeUndefined();
    expect(test(line(28,37.1,46,37.1))).toBeGreaterThan(.95);
    expect(fit(level,'vanitySingle',rect(34,40,37,43)).fittings![0].backReach).toBeUndefined();
    expect(fit(level,'washBasin').fittings![0].backReach).toBeUndefined();
  });
  it('fills only the visible gap up to the measured face, with no pixels beyond it',()=>{
    const ring=rect(32,60,144,108),wall={...line(18,36,160,36),gauge:4};
    const f={kind:'vanitySingle' as const,room:'Bathroom',ring,backReach:.5};
    const q=fittingAtWall(f,[wall],1,8);
    const side=180,pixels=new Uint8ClampedArray(side*side*4);
    const mesh=lightBuffer(side,side,pixels,.001,Math.PI/2,false,true);
    mesh.fitting(q.kind,q.ring,undefined,undefined,q.cabinet);
    const alpha=(x:number,y:number)=>pixels[4*(y*side+x)+3];
    for(const x of [45,88,125]){
      expect(alpha(x,37)).toBe(0);
      for(let y=38;y<=60;y++)expect(alpha(x,y)).toBe(255);
    }
    expect(q.ring).toEqual(ring);
    expect(fittingAtWall(f,[{...wall,gauge:.1}],1,8,.5).cabinet![0].y).toBe(36.75);
  });
  it('leaves the service gap open across another room, a void, an obstruction or a threshold',()=>{
    const obstacle=rect(35,38.9,36,39.3),cross=line(35,38.6,35,39.7);
    const adjacent={...room,id:'b',label:'Hallway',polygon:obstacle};
    const changes:Partial<VolumeLevel>[]=[
      {rooms:[room,adjacent]},{footprints:[...level.footprints!,obstacle]},
      {chairs:[obstacle]},{equipment:[obstacle]},{racks:[obstacle]},
      {thresholds:[cross]},{doors:[cross]},{posts:[cross]},{jambs:[cross]},
      {openings:[cross]},{passages:[cross]},{slidingAccess:[cross]},{rails:[cross]}];
    for(const change of changes){
      const result=fit({...level,...change});
      expect(result.fittings).toHaveLength(1);
      expect(result.fittings![0].backReach).toBeUndefined();
      expect(result.fittings![0].ring).toEqual(fit(level).fittings![0].ring);
    }
  });
});
