import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {rowSpace,type Bay} from '../vercel-app/app/web/plan-reserve-workspace/volume-guest-row';
import {guestDetails} from '../vercel-app/app/web/plan-reserve-workspace/volume-guest-details';

function example(){
  const pixels=new Uint32Array(2_000_000).fill(0xffffffff);
  const space=rowSpace({width:2000,height:1000,pixels});
  const {P,span,box,rect}=space;
  const line=(x:number,y:number,u:number,v:number)=>({a:P(x,y),b:P(u,v)});
  const bays:Bay[]=[],n:VolumeLevel={width:2000,height:1000,printScale:100,id:'s',label:'',pins:[],rooms:[],
    guestWallView:[],nightstands:[],basins:[],baths:[],toilets:[],measuredFloors:{outline:rect(50,90,600,660),patches:[]}};
  for(const x of [180,380]){
    const wall=line(x,135,x,600),side=line(x+62,215,x+62,235);
    n.guestWallView!.push(wall,line(x+62,160,x+62,215),line(x+62,235,x+62,300),
      line(x,252,x+66,252),line(x,281,x+66,281));
    n.nightstands!.push([P(x+6,324),P(x+6,308),P(x+13,308),P(x+13,324)],
      [P(x+6,370),P(x+6,382),P(x+13,382),P(x+13,370)]);
    n.basins!.push(rect(x+5,186,x+13,194),rect(x+5,200,x+13,208));
    n.toilets!.push(rect(x+5,255,x+18,270));
    n.baths!.push(rect(x+20,165,x+51,177));
    bays.push({glass:span(line(x,440,x+106,440)),side:span(side),hall:span(line(x+62,300,x+96,300)),
      walls:[span(wall)],beds:[box([P(x+6,325),P(x+6,368),P(x+48,368),P(x+48,325)])]});
  }
  const rails=()=>{for(let y=215;y<235;y++)pixels.fill(0xff000000,y*2000+242,y*2000+244);};
  return {space,n,bays,line,rails};
}
describe('Guest details',()=>{
  it('fits the rear to the face, preserving the front and both mattress corners',()=>{
    const {space,n,bays}=example(),copy=structuredClone(n),out=guestDetails(space,n,bays);
    expect(n).toEqual(copy);
    expect(out.nightstands?.[1].slice(2)).toEqual(copy.nightstands![1].slice(2));
    expect(out.nightstands?.[0].slice(2)).toEqual(copy.nightstands![0].slice(2));
    expect(space.X(out.nightstands![0][0])).toBeCloseTo(182.487,2);
    expect(out.panelTracks).toBeUndefined();
    expect(out.bedsideLights).toBeUndefined();
  });
  it("fits narrow backings beyond the glazing end using the matched bed",()=>{
    const {space,n,bays,line}=example(),{P}=space;
    bays[0].glass=space.span(line(186,440,286,440));
    n.headboardBackings=[[P(186,325),P(186,368),P(183,368),P(183,325)]];
    const out=guestDetails(space,n,bays);
    expect(space.X(out.headboardBackings![0][2])).toBeCloseTo(182.487,2);
  });
  it('requires paired printed runners and keeps the neighbouring opening clear',()=>{
    const {space,n,bays,rails}=example();
    rails();
    const out=guestDetails(space,n,bays);
    expect(out.panelTracks).toEqual([{...bays[0].side.s,panels:1}]);
    expect(guestDetails(space,out,bays).panelTracks).toEqual(out.panelTracks);
  });
  it('rejects a conflicting swing or a missing jamb',()=>{
    const {space,n,bays,rails}=example();
    rails();
    expect(guestDetails(space,{...n,doors:[bays[0].side.s]},bays).panelTracks).toBeUndefined();
    n.guestWallView!.splice(1,1);
    expect(guestDetails(space,n,bays).panelTracks).toBeUndefined();
  });
  it('only trims paired overruns and never removes a return',()=>{
    const {space,n,bays,line}=example();
    n.guestWallView!.push(line(246,252,246,281));
    const out=guestDetails(space,n,bays);
    expect(out.guestWallView![3]).toEqual(line(180,252,246,252));
    expect(out.guestWallView![8]).toEqual(line(380,252,442,252));
  });
});
