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

describe('Suite traces',()=>{
  function suite(){
    const a=example(),{n,rect,line}=a;
    n.toilets!.push(rect(191,31,208,48));n.wardrobes!.push(rect(31,82,55,147));
    n.structuralWalls!.push(line(12,150,90,150),line(90,150,104,150),
      line(118,150,150,150),line(118,150,118,162),line(118,186,118,310));
    n.doors!.push(line(118,162,118,186));
    return a;
  }
  it('keeps printed square piers but rejects open hatching and blank returns',()=>{
    const {n,sheet}=suite(),{pixels,width}=sheet;
    const square=(x:number,open:boolean)=>{
      for(let i=-6;i<=6;i++)for(let j=-6;j<=6;j++)
        pixels[(415+i)*width+x+j]=open&&j===6?0xffffffff:Math.max(Math.abs(i),Math.abs(j))===6?0xff000000:0xff808080;
    };
    square(428,false);square(468,true);
    const out=pavilionRooms(sheet,n);
    expect(out.posts).toHaveLength(1);
    expect(out.posts![0].square).toBe(true);
    expect(out.guestWallView).toHaveLength(n.structuralWalls!.length);
  });
  it('matches both shoulders when the short jamb is absent and needs both legs',()=>{
    const {n,sheet,line}=suite();
    n.structuralWalls=n.structuralWalls!.filter(z=>z.a.x!==z.b.x||z.a.y!==45);
    n.structuralWalls.push(line(90,132,150,132));
    const {pixels,width}=sheet;
    for(let i=0;i<12;i++)pixels[(450+i)*width+503]=0xff000000;
    expect(pavilionRooms(sheet,n).guestWallView).toHaveLength(n.structuralWalls.length);
    for(let i=0;i<16;i++)pixels[461*width+503+i]=0xff000000;
    expect(pavilionRooms(sheet,n).guestWallView).toHaveLength(n.structuralWalls.length+3);
  });
  it('uses the printed offset even with an inferred jamb, without closing the adjacent door',()=>{
    const {n,sheet}=suite();
    for(let i=0;i<=10;i++)for(let d=-1;d<=1;d++){
      sheet.pixels[(450+i)*sheet.width+503+d]=0xff000000;
      for(let j=0;j<=15;j++)sheet.pixels[(460+d)*sheet.width+503+j]=0xff000000;
    }
    const a=pavilionRooms(sheet,n);
    expect(a.guestWallView).toHaveLength(n.structuralWalls!.length+2);
    expect(a.doors).toBe(n.doors);
    n.doors!.pop();
    expect(pavilionRooms(sheet,n).guestWallView).toHaveLength(a.guestWallView!.length);
  });
});

describe('Stepped stair return',()=>{
  it('joins only a printed solid cheek and preserves an access crossing it',()=>{
    const {n,sheet,line,rect,P}=example(),{pixels,width}=sheet;
    n.stairs=[rect(15,26,52,198)];
    n.wardrobes=[rect(63,84,86,180)];
    n.basins=[rect(70,200,80,219)];
    n.structuralWalls=n.structuralWalls!.filter(z=>z.a.x!==P(10,80).x);
    n.structuralWalls.push(line(60,0,60,180),line(57,180,90,180),line(57,180,57,200),
      line(63,180,63,255),line(0,200,57,200),line(63,255,140,255),line(90,180,140,180),line(140,180,140,255));
    for(let i=-6;i<=6;i++)for(let j=-6;j<=6;j++)
      pixels[(319+i)*width+405+j]=Math.max(Math.abs(i),Math.abs(j))===6?0xff000000:0xff808080;
    const foot=line(0,200,63,200);
    expect(pavilionRooms(sheet,n).guestWallView).not.toContainEqual(foot);
    for(let i=0;i<=20;i++)for(const x of [457,463])pixels[(480+i)*width+x]=0xff000000;
    for(let x=457;x<=463;x++)pixels[500*width+x]=0xff000000;
    const out=pavilionRooms(sheet,n);
    expect(out.guestWallView).toContainEqual(foot);
    expect(out.guestWallView).toContainEqual(line(63,200,63,255));
    expect(out.stairs).toEqual(n.stairs);
    n.doors!.push(line(57,185,76,185));
    expect(pavilionRooms(sheet,n).guestWallView).not.toContainEqual(foot);
  });
});
