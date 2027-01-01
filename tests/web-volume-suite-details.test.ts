import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {suiteDetails} from '../vercel-app/app/web/plan-reserve-workspace/volume-suite-details';

const P=(x:number,y:number)=>({x,y});
const rect=(l:number,t:number,r:number,b:number)=>[P(l,t),P(l,b),P(r,b),P(r,t)];
const wall=(l:number,t:number,r:number,b:number)=>({a:P(l,t),b:P(r,b),widthPct:2});
const frame={P,local:(p:ReturnType<typeof P>)=>p,inside:()=>true,ink:()=>true,scale:1};
function level(){
  return {
    beds:[rect(14,180,69,235)],headboardBackings:[rect(14,180,8,235)],
    nightstands:[rect(14,140,25,176),rect(14,239,24,265)],
    wardrobes:[rect(46,45,63,125),rect(97,45,116,125)],
    baths:[rect(123,6,166,28)],toilets:[rect(25,6,31,16),rect(228,56,238,66)],
    doors:[wall(217,38,235,38)],
    slidingAccess:[wall(63,45,97,45),wall(63,125,97,125)],
    guestWallView:[wall(8,50,8,280),wall(46,45,46,125),wall(8,45,63,45),
      wall(97,45,172,45),wall(8,125,63,125),wall(97,125,121,125),
      wall(205,0,205,42),wall(172,38,217,38)]
  } as unknown as VolumeLevel;
}
describe('suite furniture and runners',()=>{
  it('fits both unequal backs to the inside face and preserves fronts and bed',()=>{
    const n=level(),r=suiteDetails(n,frame);
    expect(r.nightstands).toEqual([rect(9,140,25,176),rect(9,239,24,265)]);
    expect(n.nightstands![0][0].x).toBe(14);
    expect(r.beds).toEqual(n.beds);
    expect(r.bedsideLights).toHaveLength(2);
    expect(suiteDetails(r,frame)).toEqual(r);
  });
  it('does not bridge a doorway, invent lamps on blank paper or move detached furniture',()=>{
    const n=level();
    n.doors!.push(wall(8,145,8,166));
    n.nightstands!.push(rect(26,239,36,265));
    const r=suiteDetails(n,{...frame,ink:()=>false});
    expect(r.nightstands![0]).toEqual(n.nightstands![0]);
    expect(r.nightstands![2]).toEqual(n.nightstands![2]);
    expect(r.bedsideLights).toBeUndefined();
    expect(r.panelTracks).toEqual([]);
    expect(r.guestWallView).toEqual(n.guestWallView);
  });
  it('inserts one leaf per framed gap and splits solid lines at paired runners',()=>{
    const n=level(),r=suiteDetails(n,frame);
    expect(r.panelTracks?.map(q=>q.panels)).toEqual([1,1,2,2,2]);
    expect(r.slidingAccess).toHaveLength(5);
    expect(r.doors).toEqual(n.doors);
    expect(r.guestWallView).toContainEqual(wall(97,45,116,45));
    expect(r.guestWallView).not.toContainEqual(wall(97,45,172,45));
    expect(r.guestWallView?.some(q=>q.a.x===205&&q.b.x===205)).toBe(false);
  });
  it('requires an opposed pair and keeps occupied wall segments intact',()=>{
    const n=level();
    n.doors!.push(wall(46,60,46,84));
    expect(suiteDetails(n,frame).guestWallView).toContainEqual(wall(46,45,46,125));
    n.wardrobes!.pop();
    expect(suiteDetails(n,frame).guestWallView).toEqual(n.guestWallView);
  });
});
