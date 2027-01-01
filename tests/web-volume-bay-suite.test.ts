import {expect,it} from 'vitest';
import {completeBaySuite} from '../vercel-app/app/web/plan-reserve-workspace/volume-bay-suite';
import {prepareVolumes,projectVolumes,initialCamera,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(hand=1,angle=0){
  const u=Math.cos(angle)/15,v=Math.sin(angle)/15;
  const p=(x:number,y:number)=>({x:44+x*u-y*hand*v,y:50+x*v+y*hand*u});
  const local=(q:{x:number;y:number})=>({x:225*((q.x-44)*u+(q.y-50)*v),y:225*hand*((q.y-50)*u-(q.x-44)*v)});
  const line=(x:number,y:number,r:number,b:number)=>({a:p(x,y),b:p(r,b)});
  const ring=(x:number,y:number,d=7)=>[p(x-d,y-d),p(x+d,y-d),p(x+d,y+d),p(x-d,y+d)];
  const level:VolumeLevel={id:'a',label:'',pins:[],width:1500,height:1500,rooms:[],
    footprints:[ring(67,240,330)],terracePools:[ring(89,501)],
    beds:[ring(255,406),ring(-72,371)],doors:[line(3,12,16,12)],
    sliders:[{...line(182,374,-1,374),panels:4},{...line(-9,462,-97,462),panels:2}],
    openings:[{...line(281,485,185,486),glassPct:.28}],consoles:[ring(193,417)],
    structuralWalls:[line(291,128,291,211),line(284,359,284,239),line(288,485,287,348),
      line(-98,545,-1,544),line(182,543,280,542),line(-98,561,-1,561),line(182,561,280,560)],
    rails:[line(-1,545,182,545),line(290,210,375,210),line(444,243,284,244)],
    tables:[ring(52,422),ring(82,160)],sofas:[ring(55,250),ring(33,295)],
    armchairs:[ring(59,346),ring(97,345)],lowTables:[ring(82,294)],
    fittings:[187,297].map(y=>({kind:'vanitySingle',ring:ring(277,y),room:''})),
    stairs:[ring(426,169)],stairRuns:[{steps:18,arrival:true,ascent:-1,fold:{steps:9,lower:ring(393,169)},landing:ring(410,110)}]};
  return {level,frame:{local,p,ink:(_x:number,_y:number)=>0,hand,unit:1/15},line};
}
it.each([1,-1])('keeps the threshold and separates the two panels under rotation, hand %d',hand=>{
  const {level,frame}=sample(hand,.32);
  frame.ink=(x,y)=>x>180&&x<282&&y>=480&&y<=489?190:0;
  const result=completeBaySuite(level,frame,[]);
  expect(result.sliders?.at(-1)?.stagger).toBe(hand);
  expect(result.openings).toHaveLength(0);
  expect(result.doors).toBe(level.doors);
  expect(level.openings).toHaveLength(1);
  expect(completeBaySuite(result,frame,[]).sliders).toEqual(result.sliders);
  frame.ink=(_,y)=>Math.abs(y-485)<.5?220:0;
  expect(completeBaySuite(level,frame,[]).openings).toEqual(level.openings);
});
it('does not fill an existing passage or infer a suite from a single bed',()=>{
  const {level,frame,line}=sample();
  const part={...level,beds:level.beds!.slice(0,1)};
  frame.ink=()=>200;
  expect(completeBaySuite(part,frame,[])).toBe(part);
  const next=completeBaySuite({...level,doors:[line(182,486,282,486)]},frame,[]);
  expect(next.openings).toEqual(level.openings);
  expect(next.structuralWalls).toEqual(level.structuralWalls);
  expect(next.roofPatches).toEqual([]);
  expect(next.ventGrilles).toBeUndefined();
});
it('requires two separate clear framed marks, preserving the intermediate wall',()=>{
  const {level,frame}=sample();
  frame.ink=(x,y)=>x>=285&&x<=290&&[186.5,296.7].some(c=>Math.abs(y-c)<=5&&
    (Math.abs(y-c)>=4||x<=285.4||x>=289.6))?240:0;
  const cut=completeBaySuite(level,frame,[]);
  expect(cut.openings?.filter(q=>q.casement)).toHaveLength(2);
  expect(cut.structuralWalls).toHaveLength(level.structuralWalls!.length+2);
  expect(completeBaySuite(cut,frame,[]).openings).toEqual(cut.openings);
});
it('preserves the pool outline, discards false walls only for two continuous strokes',()=>{
  const {level,frame}=sample();
  frame.ink=(_,y)=>Math.abs(y-544)<1?200:0;
  expect(completeBaySuite(level,frame,[]).structuralWalls).toEqual(level.structuralWalls);
  frame.ink=(_,y)=>Math.abs(y-544)<1||Math.abs(y-561)<1?200:0;
  const deck=completeBaySuite(level,frame,[]);
  expect(deck.rails?.filter(r=>r.lip)).toHaveLength(2);
  expect(deck.structuralWalls).toHaveLength(3);
  expect(deck.terracePools).toBe(level.terracePools);
});
it('keeps a faint rug distinct from its bench and preserves existing furniture',()=>{
  const {level,frame}=sample();
  frame.ink=(x,y)=>[15.5,152,127,141.5].some(t=>Math.abs(x-t)<.5)||
    [235,360,275,322].some(t=>Math.abs(y-t)<.5)?32:0;
  const lounge=completeBaySuite(level,frame,[]);
  expect(lounge.rugs).toHaveLength(1);
  expect(lounge.sittingPieces?.map(x=>x.kind)).toEqual(['bench']);
  expect(lounge.armchairs).toBe(level.armchairs);
  expect(completeBaySuite(lounge,frame,[]).sittingPieces).toEqual(lounge.sittingPieces);
});
it('associates square supports with the descending flight through projection',()=>{
  const {level,frame}=sample();
  frame.ink=(x,y)=>x>365&&y<260?200:0;
  const fixed=completeBaySuite(level,frame,[]);
  expect(fixed.posts).toHaveLength(12);
  const view=projectVolumes(prepareVolumes([fixed],level.id),initialCamera,700,460,level.id,false);
  expect(view[0].posts.filter(q=>q.flight===0)).toHaveLength(12);
  expect(completeBaySuite(fixed,frame,[]).posts).toEqual(fixed.posts);
});
