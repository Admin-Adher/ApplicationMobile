import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {pavilionRooms} from '../vercel-app/app/web/plan-reserve-workspace/volume-pavilion';
import {guestLandings} from '../vercel-app/app/web/plan-reserve-workspace/volume-guest-landings';
import {rowSpace} from '../vercel-app/app/web/plan-reserve-workspace/volume-guest-row';
import {fixtureFinishes} from '../vercel-app/app/web/plan-reserve-workspace/volume-fixture-finishes';

function example(angle=0){
  const sheet={width:2000,height:1000,pixels:new Uint32Array(2000000).fill(0xffffffff)};
  const c=Math.cos(angle),s=Math.sin(angle);
  const P=(u:number,v:number)=>({x:(400+u*c-v*s)/20,y:(300+u*s+v*c)/10});
  const rect=(l:number,t:number,r:number,b:number)=>[P(l,t),P(r,t),P(r,b),P(l,b)];
  const line=(l:number,t:number,r:number,b:number)=>({a:P(l,t),b:P(r,b)});
  const n:VolumeLevel={width:2000,height:1000,label:'',id:'s',pins:[],rooms:[],purpose:'furniture',bedroomWallsFitted:true,
    cover:{outer:rect(-40,-20,800,400),inner:[]},footprints:[rect(0,0,240,400),rect(500,0,730,400)],
    decks:[rect(0,320,240,400),rect(500,320,730,400)],sliders:[line(8,320,225,320)],
    structuralWalls:[line(0,0,240,0),line(0,0,0,320),line(240,0,240,320),line(0,80,40,80),
      line(66,80,240,80),line(150,0,150,80),line(150,80,150,180),line(150,180,180,180),
      line(205,180,240,180),line(10,80,10,290),line(220,-6,220,75),line(112,6,112,76)],
    stairs:[rect(36,-24,76,156)],stairRuns:[{arrival:true,inferred:true,steps:18}],
    doors:[line(40,80,66,80),line(180,180,205,180)],toilets:[rect(155,20,179,35)],
    baths:[rect(168,42,197,72)],wardrobes:[rect(202,93,222,158)],
    beds:[[P(18,212),P(18,257),P(90,257),P(90,212)]],headboardBackings:[rect(10,115,18,289)]};
  return {sheet,n,P,rect,line};
}
describe('Detached suites',()=>{
  it.each([0,.28,-.35])('rotates local finish boundaries and clips back panels at %s',angle=>{
    const {sheet,n,P}=example(angle),initial=structuredClone(n),out=pavilionRooms(sheet,n);
    expect(n).toEqual(initial);
    expect(out.wingFloors).toHaveLength(1);
    expect(new Set(fixtureFinishes(out).map(t=>t.finish))).toEqual(new Set(['bedroom','closet','bath','living','terrace']));
    expect(out.headboardBackings![0].slice(0,2)).toEqual([P(18,212),P(18,257)]);
    expect(out.doors).toBe(n.doors);
    expect(out.structuralWalls).toBe(n.structuralWalls);
    expect(out.guestWallView![10].a.y).toBeCloseTo(P(220,0).y);
    expect(out.stairRuns![0].steps).toBe(15);
    expect(out.stairs![0][2]).toEqual(n.stairs![0][2]);
    expect(pavilionRooms(sheet,out)).toBe(out);
  });
  it('leaves a confirmed flight and uncorroborated bay alone',()=>{
    const {sheet,n}=example();
    n.stairRuns=[{steps:18,arrival:true}];
    expect(pavilionRooms(sheet,n).stairs).toEqual(n.stairs);
    expect(pavilionRooms(sheet,{...n,cover:undefined}).wingFloors).toBeUndefined();
    expect(pavilionRooms(sheet,{...n,wardrobes:[]}).wingFloors).toBeUndefined();
    expect(pavilionRooms(sheet,{...n,decks:n.decks!.slice(1)}).wingFloors).toBeUndefined();
    expect(pavilionRooms(sheet,{...n,footprints:[n.footprints![0],n.footprints![0]]}).wingFloors).toBeUndefined();
  });
  it('does not tile across an unbounded wet area',()=>{
    const {sheet,n,line}=example();
    n.structuralWalls!.splice(4,2);
    n.structuralWalls!.push(line(90,12,90,25),line(90,48,90,63));
    expect(pavilionRooms(sheet,n)).toBe(n);
  });
  it('keeps stair treads between separately finished landings and requires an entrance',()=>{
    const {sheet,n,line,rect}=example(),space=rowSpace(sheet);
    n.cover=undefined;n.footprints=[rect(0,0,400,400)];
    n.guestFloors=[{id:'one',ring:rect(10,175,120,320)}];
    n.halls=[line(20,175,50,175)];n.stairs=[rect(134,150,166,269)];
    n.structuralWalls=[line(130,50,130,320),line(170,50,170,320),line(130,320,170,320),line(98,56,136,56)];
    n.doors=[line(136,56,163,56)];
    const out=guestLandings(space,n);
    expect(out.measuredFloors?.patches).toHaveLength(4);
    expect(out.measuredFloors?.patches.every(q=>{
      const a=space.box(q.points);return a.b<=450||a.t>=569||a.r<=534||a.l>=566;
    })).toBe(true);
    n.doors=[];
    expect(guestLandings(space,n)).toBe(n);
  });
});
