import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {deluxeDetails} from '../vercel-app/app/web/plan-reserve-workspace/volume-deluxe-details';

function example(angle=0){
  const c=Math.cos(angle),s=Math.sin(angle);
  const P=(u:number,v:number)=>({x:u*c-v*s,y:u*s+v*c});
  const local=({x,y}:ReturnType<typeof P>)=>({x:x*c+y*s,y:y*c-x*s});
  const rect=(l:number,t:number,r:number,b:number)=>[P(l,t),P(l,b),P(r,b),P(r,t)];
  const wall=(x:number,t:number,b:number)=>({a:P(x,t),b:P(x,b)});
  const frame={P,local,inside:()=>true,ink:()=>true,faint:()=>true};
  const source={beds:[rect(12,190,69,240)],nightstands:[rect(8,145,22,184),rect(8,245,22,266)],
    rugs:[rect(26,144,82,184),rect(26,245,82,266)],sofas:[rect(18,88,54,141)],
    baths:[rect(144,240,166,286)],toilets:[rect(135,67,156,79)],wardrobes:[rect(151,96,171,176)],
    consoles:[rect(97,155,111,276)],guestWallView:[wall(115,38,105),wall(115,134,265)],
    slidingAccess:[{a:P(114,105),b:P(116,134)}]} as unknown as VolumeLevel;
  return {source,frame,wall,rect};
}

describe('Detached bedrooms',()=>{
  it.each([0,.27,-.32])('matches both jambs on the room axis at %s',angle=>{
    const {source,frame}=example(angle);
    const before=structuredClone(source),out=deluxeDetails(source,frame);
    expect(source).toEqual(before);
    expect(out.panelTracks).toHaveLength(1);
    expect(out.panelTracks![0].panels).toBe(1);
    expect(frame.local(out.panelTracks![0].a).x).toBeCloseTo(115);
    expect(frame.local(out.panelTracks![0].b).x).toBeCloseTo(115);
    expect(out.bedsideLights).toHaveLength(2);
    expect(out.deskLights).toHaveLength(1);
    expect(frame.local(out.rugs![0][0]).y).toBeCloseTo(80);
    expect(out.rugs![1]).toEqual(source.rugs![1]);
    expect(deluxeDetails(out,frame)).toEqual(out);
  });
  it('does not fill an existing swing or invent a missing jamb',()=>{
    const {source,frame,wall}=example();
    expect(deluxeDetails({...source,doors:[wall(115,105,134)]},frame).panelTracks).toEqual([]);
    source.guestWallView!.pop();
    expect(deluxeDetails(source,frame).panelTracks).toEqual([]);
  });
  it('retains the original furniture on blank paper',()=>{
    const {source,frame}=example();
    const out=deluxeDetails(source,{...frame,ink:()=>false,faint:()=>false});
    expect(out.bedsideLights).toBeUndefined();
    expect(out.deskLights).toBeUndefined();
    expect(out.panelTracks).toEqual([]);
    expect(out.rugs).toEqual(source.rugs);
  });
  it('only removes a solid fragment inside a confirmed paired track',()=>{
    const {source,frame,wall}=example();
    const fragment=wall(165,38,72),outside=wall(165,72,109);
    source.guestWallView!.push(fragment,outside);
    source.panelTracks=[wall(165,12,72)];
    expect(deluxeDetails(source,frame).guestWallView).toContain(fragment);
    source.slidingAccess!.push(wall(165,13,38));
    const out=deluxeDetails(source,frame);
    expect(out.guestWallView).not.toContain(fragment);
    expect(out.guestWallView).toContain(outside);
  });
});
