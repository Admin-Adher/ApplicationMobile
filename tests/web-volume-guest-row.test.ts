import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {prepareVolumes,projectVolumes,initialCamera} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {guestRow,rowSpace} from '../vercel-app/app/web/plan-reserve-workspace/volume-guest-row';

function fixture(){
  const sheet={width:2000,height:1000,pixels:new Uint32Array(2_000_000).fill(0xffffffff)};
  const {P,rect}=rowSpace(sheet);
  const line=(x:number,y:number,u:number,v:number)=>({a:P(x,y),b:P(u,v)});
  const room=(x:number)=>({id:String(x),label:'Bedroom',kind:'room' as const,...P(x+54,411),
    polygon:[P(x+3,391),P(x+107,391),P(x+107,535),P(x+45,535),P(x+45,530),P(x+3,530)]});
  const n:VolumeLevel={width:2000,height:1000,label:'',id:'s',pins:[],rooms:[room(210),room(320)],
    purpose:'furniture',bedroomWallsFitted:true,footprints:[rect(100,190,500,630)],
    structuralWalls:[line(210,260,210,595),line(320,249,320,595),line(430,260,430,595),line(210,260,430,260)],
    sliders:[line(213,536,317,536),line(323,536,427,536)],
    doors:[line(226,265,248,265),line(393,265,414,265)],halls:[line(222,390,252,390),line(388,390,418,390)],
    sideAccess:[line(252,311,252,335),line(388,311,388,335)],
    wardrobes:[rect(212,271,222,413),rect(418,271,429,413)],
    beds:[rect(312,412,265,455),rect(327,411,377,445),rect(327,469,377,503)].map(([a,b,c,d])=>[a,d,c,b]),
    nightstands:[rect(327,448,335,466)],headboardBackings:[rect(312,396,320,515),rect(327,401,320,508)],
    insetCounters:[[P(320,275),P(320,353),P(302,353),P(302,275)],[P(320,275),P(320,353),P(338,353),P(338,275)]],
    basins:[rect(305,290,313,302),rect(305,318,313,330),rect(327,290,335,302),rect(327,318,335,330)]};
  return {sheet,n,line,rect,P};
}
describe('Paired guest bays',()=>{
  it('clips each side separately without moving the control geometry or the access lines',()=>{
    const {sheet,n,P}=fixture(),copy=structuredClone(n),out=guestRow(sheet,n,true);
    expect(n).toEqual(copy);
    expect(out.structuralWalls?.[1].a).toEqual(P(320,260));
    expect(out.rooms).toBe(n.rooms);
    expect(out.doors).toBe(n.doors);
    expect(out.beds).toBe(n.beds);
    expect(out.headboardBackings).toHaveLength(3);
    const {box}=rowSpace(sheet);
    const [a,b,c]=out.headboardBackings!.map(box);
    expect(a.r).toBeLessThan(b.l);
    expect(b.b).toBeLessThan(c.t);
    const [u,v]=out.insetCounters!.map(box);
    expect(u.r).toBeLessThan(v.l);
    expect(out.guestCounterAxes).toBe(n.insetCounters);
    expect(guestRow(sheet,out,true)).toBe(out);
    expect(guestRow(sheet,n,false).insetCounters).toEqual(n.insetCounters);
  });
  it('uses the thresholds for paint only, leaving any confirmed room alone',()=>{
    const {sheet,n,rect}=fixture();n.rooms[1].confirmed=true;
    const out=guestRow(sheet,n,true);
    expect(out.guestFloors).toEqual([{id:n.rooms[0].id,ring:rect(210,390,320,536)}]);
    const f=projectVolumes(prepareVolumes([out],out.id),initialCamera,820,580,out.id,false,false)[0];
    expect(f.rooms.filter(r=>r.finishPoints?.length===4)).toHaveLength(1);
    expect(f.rooms.every(r=>r.points.length===6)).toBe(true);
  });
  it('protects solid projections, internal walls, angled glass and unmatched vestibules',()=>{
    const {sheet,n,line}=fixture();
    for(let y=247;y<263;y++)sheet.pixels.fill(0,y*2000+317,y*2000+324);
    n.structuralWalls!.push(line(270,390,270,427));
    const out=guestRow(sheet,n,true);
    expect(out.structuralWalls).toEqual(n.structuralWalls);
    expect(out.guestFloors).toHaveLength(1);
    for(const input of [{...n,halls:n.halls!.slice(0,1)},{...n,sliders:[n.sliders![1],line(212,532,317,544)]},
      {...n,bedroomWallsFitted:false},{...n,purpose:undefined}]){
      expect(guestRow(sheet,input,true)).toBe(input);
    }
    expect(guestRow({...sheet,height:200},n,true)).toBe(n);
  });
  it('requires a closing stroke between twin beds and projects the neutral outline',()=>{
    const {sheet,n}=fixture();
    for(const y of [450,464])sheet.pixels.fill(0,y*2000+335,y*2000+369);
    expect(guestRow(sheet,n,true).guestMarks).toBeUndefined();
    for(let y=450;y<=464;y++)sheet.pixels[y*2000+368]=0;
    const out=guestRow(sheet,n,true);
    expect(out.guestMarks?.map(m=>m.kind)).toEqual(['outline']);
    const f=projectVolumes(prepareVolumes([out],out.id),initialCamera,810,570,out.id,false,false)[0];
    expect(f.guestMarks?.[0].ring).toHaveLength(4);
  });
  it('requires a short fitting beside the paired compartments, independent of the back wall depth',()=>{
    const {sheet,n,line,rect}=fixture();
    n.doors!.push(line(260,350,274,350),line(280,350,294,350));
    n.structuralWalls!.push(line(277,350,277,388),line(252,378,320,378));
    n.toilets=[rect(285,362,297,372)];n.baths=[rect(259,272,298,288)];
    expect(guestRow(sheet,n,true).fittings).toBeUndefined();
    for(let y=363;y<=365;y++)sheet.pixels.fill(0,y*2000+252,y*2000+259);
    expect(guestRow(sheet,n,true).fittings?.map(t=>t.kind)).toEqual(['shower']);
    expect(guestRow(sheet,n,false).fittings).toBeUndefined();
  });
  it('joins a long lined return only with continuous masonry and repeated solid piers',()=>{
    const {sheet,n,line,rect}=fixture();
    n.wardrobes=[rect(411,270,427,413)];
    n.caseworkLinings=[rect(427,270,433,413)];
    n.structuralWalls![2]=line(430,413,430,595);
    n.structuralWalls!.push(line(439,260,439,606));
    for(let y=270;y<595;y++)sheet.pixels.fill(0,y*2000+427,y*2000+433);
    expect(guestRow(sheet,n,true).caseworkLinings).toEqual(n.caseworkLinings);
    for(const t of [301,427,548])for(let y=t;y<t+10;y++)sheet.pixels.fill(0,y*2000+434,y*2000+444);
    const out=guestRow(sheet,n,true);
    expect(out.posts).toHaveLength(3);
    expect(out.caseworkLinings).toEqual([]);
    expect(out.structuralWalls![2]).toMatchObject(line(430,270,430,595));
    n.openings=[line(430,330,430,365)];
    expect(guestRow(sheet,n,true).posts).toBeUndefined();
  });
  it('stops a stair cheek at the glass only where there is no continuation',()=>{
    const {sheet,n,line,rect}=fixture();
    n.stairs=[rect(434,370,465,497)];
    n.structuralWalls![2]=line(430,260,430,543);
    expect(guestRow(sheet,n,true).structuralWalls![2]).toEqual(line(430,260,430,536));
    for(let y=543;y<554;y++)sheet.pixels.fill(0,y*2000+427,y*2000+434);
    expect(guestRow(sheet,n,true).structuralWalls![2]).toEqual(n.structuralWalls![2]);
  });
  it('trims opposed lobby spurs without joining two separate doors',()=>{
    const {sheet,n,line}=fixture();
    n.halls=[line(275,390,300,390),line(340,390,365,390)];
    n.sideAccess=[line(275,311,275,335),line(365,311,365,335)];
    n.doors=[line(277,265,299,265),line(342,265,363,265),line(300,326,300,346),line(340,326,340,346)];
    n.structuralWalls!.push(line(300,323,340,323),line(300,349,340,349),line(321,260,321,327),line(321,344,321,390));
    const out=guestRow(sheet,n,true);
    expect(out.structuralWalls!.slice(-2)).toEqual([line(321,260,321,323),line(321,349,321,390)]);
    expect(out.doors).toEqual(n.doors);
    n.doors.pop();
    expect(guestRow(sheet,n,true).structuralWalls!.slice(-2)).toEqual(n.structuralWalls!.slice(-2));
  });
  it('paints from the dry face even when both vestibules register at the wet edge',()=>{
    const {sheet,n,line}=fixture();
    n.structuralWalls!.push(line(252,335,252,402),line(388,335,388,402),
      line(252,390,320,390),line(320,390,388,390),line(252,402,388,402));
    const {box}=rowSpace(sheet);
    const out=guestRow(sheet,n,true);
    expect(out.guestFloors!.map(t=>box(t.ring).t)).toEqual([402,402]);
    expect(out.halls).toBe(n.halls);
    expect(out.rooms).toBe(n.rooms);
    n.halls=[line(222,402,252,402),line(388,402,418,402)];
    expect(guestRow(sheet,n,true).guestFloors).toEqual(out.guestFloors);
    n.structuralWalls!.pop();
    n.halls=[line(222,390,252,390),line(388,390,418,390)];
    expect(guestRow(sheet,n,true).guestFloors!.map(t=>box(t.ring).t)).toEqual([390,390]);
  });
  it('keeps closed service strips out of the floor even with surveyed or missing room labels',()=>{
    const {sheet,n,line,rect}=fixture();
    n.structuralWalls!.push(line(252,335,252,402),line(388,335,388,402),
      line(252,390,320,390),line(320,390,388,390),line(252,402,388,402));
    n.rooms=[{...n.rooms[0],confirmed:true}];
    const out=guestRow(sheet,n,true);
    expect(out.guestFloors).toEqual([]);
    expect(out.rooms).toBe(n.rooms);
    expect(out.serviceVoids).toEqual([rect(252,390,320,402),rect(320,390,388,402)]);
    const scene=prepareVolumes([out],n.id);
    expect(projectVolumes(scene,initialCamera,1200,700,n.id,false,false)[0].serviceVoids).toHaveLength(2);
    n.doors!.push(line(261,390,288,390));
    expect(guestRow(sheet,n,true).serviceVoids).toEqual([rect(320,390,388,402)]);
    n.structuralWalls!.pop();
    expect(guestRow(sheet,n,true).serviceVoids).toBeUndefined();
  });
  it('requires ink through a short return and separates a filled pier from a centre line',()=>{
    const {sheet,n,line}=fixture();
    n.halls![0]=line(222,402,252,402);
    n.structuralWalls!.push(line(252,335,252,390),line(252,390,320,390),line(252,402,320,402));
    expect(guestRow(sheet,n,true).serviceVoids).toBeUndefined();
    for(let y=390;y<403;y++){
      sheet.pixels[y*2000+253]=0;
      sheet.pixels.fill(0,y*2000+273,y*2000+285);
    }
    sheet.pixels.fill(0,396*2000+253,396*2000+320);
    const out=guestRow(sheet,n,true);
    expect(out.structuralWalls!.at(-3)).toEqual(line(252,335,252,402));
    expect(out.posts).toEqual([{...line(273,396,285,396),square:true}]);
    n.doors!.push(line(252,390,252,402));
    expect(guestRow(sheet,n,true).serviceVoids).toBeUndefined();
  });
  it('aligns opposed service linings inside the cross walls, keeping the bedroom spine and bowls',()=>{
    const {sheet,n,line,rect}=fixture();
    n.structuralWalls!.push(line(298,351,342,351),line(252,379,320,379),line(320,379,388,379),
      line(315,351,315,379),line(327,351,327,379));
    const [a,b,c,d]=rect(301,363,313,371),[e,f,g,h]=rect(329,363,341,371);
    n.toilets=[[c,b,a,d],[e,h,g,f]];
    for(let y=351;y<=379;y++)for(const x of [313,321,329])sheet.pixels[y*2000+x]=0;
    const out=guestRow(sheet,n,true);
    expect(out.toilets).toBe(n.toilets);
    expect(out.serviceVoids).toEqual([rect(313,351,321,379),rect(321,351,329,379)]);
    expect(out.structuralWalls).toContainEqual(line(320,260,320,595));
    expect(out.guestWallView).toContainEqual(line(320,379,320,595));
    const narrow=out.guestWallView!.filter(w=>w.widthPct&&w.widthPct<.1&&Math.abs(w.a.y-w.b.y)>2);
    expect(narrow).toHaveLength(2);
    expect(narrow[0].a.x-narrow[0].widthPct!/2).toBeCloseTo(313/20);
    expect(narrow[1].a.x+narrow[1].widthPct!/2).toBeCloseTo(329/20);
    n.doors!.push(line(321,360,321,373));
    expect(guestRow(sheet,n,true).serviceVoids).toBeUndefined();
    expect(guestRow(sheet,n,false).serviceVoids).toBeUndefined();
  });
});

it('retains the entry finishes with a split slab and no bedroom labels',()=>{
  const {n,sheet,rect}=fixture();
  n.footprints!.push(rect(139,320,173,350));
  n.rooms=[];
  n.stairs=[rect(135,372,165,480)];
  const out=guestRow(sheet,n,true);
  expect(out.footprints).toBe(n.footprints);
  expect(out.guestFloors).toEqual([]);
  expect(out.measuredFloors?.patches.map(z=>z.finish)).toEqual(['living','living']);
  expect(out.measuredFloors?.patches.map(z=>z.points)).toEqual([rect(222,265,252,390),rect(388,265,418,390)]);
  n.doors=[];
  expect(guestRow(sheet,n,true).measuredFloors).toBeUndefined();
});
