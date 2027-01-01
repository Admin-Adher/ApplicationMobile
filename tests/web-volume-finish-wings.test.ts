import {describe,it,expect} from 'vitest';
import {finishWings,registerLanding} from '../vercel-app/app/web/plan-reserve-workspace/volume-finish-wings';
import {fixtureFinishes} from '../vercel-app/app/web/plan-reserve-workspace/volume-fixture-finishes';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {sideGlass} from '../vercel-app/app/web/plan-reserve-workspace/volume-side-glass';

function sample(angle=0){
  const n=2000,pixels=new Uint32Array(n*n).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const p=(x:number,y:number)=>({x:40+(x*c-y*s)/20,y:60+(x*s+y*c)/20});
  const rect=(x:number,y:number,r:number,b:number)=>[p(x,y),p(r,y),p(r,b),p(x,b)];
  const bar=(x:number,y:number,r:number,b:number,g=0)=>({a:p(x,y),b:p(r,b),...(g?{widthPct:g/20}:{})});
  function draw(x:number,y:number,r:number,b:number){
    for(let i=x;i<=r;i+=.3)for(let j=y;j<=b;j+=.3){
      const q=p(i,j);pixels[Math.floor(q.y*20)*n+Math.floor(q.x*20)]=0xff000000;
    }
  }
  const level:VolumeLevel={width:n,height:n,id:'x',label:'',rooms:[],pins:[],
    footprints:[rect(-4,-310,264,0)],rails:[{...bar(0,0,260,0),lip:true}],
    sliders:[bar(100,-117,260,-117),bar(100,-300,260,-300),bar(0,-29,96,-29)],
    doors:[bar(32,-220,52,-220)],beds:[rect(5,-96,62,-55)],wardrobes:[rect(3,-133,41,-111)],
    bathInsets:[rect(0,-199,65,-149)],bedroomInsets:[rect(1,-111,95,-29)],
    livingInsets:[rect(100,-300,260,-117)],terracePools:[rect(113,-72,239,-21)],
    structuralWalls:[bar(0,-210,0,0,4),bar(260,-303,260,0,4),bar(3,-110,43,-110,3),
      bar(0,-151,67,-151,5),bar(80,-260,80,-219,2),bar(83,-220,83,-190,2),
      bar(81,-190,81,-115,6),bar(60,-220,83,-220)]};
  return {sheet:{width:n,height:n,pixels},level,bar,draw,p,rect};
}

describe('Independent registered wings',()=>{
  it.each([0,.27,-.14])('closes the backed end, preserving the free end and grain at %s',angle=>{
    const {sheet,level,p,draw}=sample(angle);
    draw(0,-111,43,-109);
    const out=finishWings(sheet,level);
    expect(out.structuralWalls![2].a.x).toBeCloseTo(p(0,-110).x);
    expect(out.structuralWalls![2].b.y).toBeCloseTo(p(43,-110).y);
    expect(out.doors).toBe(level.doors);
    expect(out.beds).toBe(level.beds);
    expect(out.wingFloors?.[0].patches.filter(q=>q.finish==='terrace')).toHaveLength(2);
    expect(out.wingFloors?.[0].patches.find(q=>q.finish==='bath')!.points[2].y).toBeCloseTo(p(65,-151).y);
    expect(finishWings(sheet,out)).toBe(out);
  });
  it('distinguishes an open doorway and an unprinted gap from an interrupted return',()=>{
    const {sheet,level,bar,draw}=sample();
    expect(finishWings(sheet,level).structuralWalls![2]).toBe(level.structuralWalls![2]);
    draw(0,-111,43,-109);level.openings=[bar(2,-121,2,-99)];
    expect(finishWings(sheet,level).structuralWalls![2]).toBe(level.structuralWalls![2]);
    expect(finishWings(sheet,{...level,terracePools:[]}).wingFloors).toBeUndefined();
    expect(finishWings(sheet,{...level,sliders:level.sliders!.slice(0,2)}).wingFloors).toBeUndefined();
  });
  it('only carries the face through a change in gauge with continuous supporting strokes',()=>{
    const {sheet,level,draw,bar}=sample();
    draw(79,-260,80,-219);
    expect(finishWings(sheet,level).structuralWalls![4]).toBe(level.structuralWalls![4]);
    draw(83,-260,85,-190);
    const out=finishWings(sheet,level);
    expect(out.structuralWalls![4].widthPct).toBeCloseTo(5/20);
    expect(out.structuralWalls![7].b.x).toBeCloseTo(40+84/20);
    level.openings=[bar(83,-254,83,-243)];
    expect(finishWings(sheet,level).structuralWalls![4]).toBe(level.structuralWalls![4]);
  });
  it('does not apply the adjoining registered grid to an earlier room',()=>{
    const {level,sheet,rect}=sample(.13);
    level.measuredFloors={outline:rect(305,-270,415,-150),patches:[{points:rect(306,-269,414,-151),finish:'living',localGrid:true,printed:true}]};
    const out=fixtureFinishes(finishWings(sheet,level)).filter(q=>q.localGrid);
    expect(new Set(out.map(t=>t.gridId)).size).toBe(2);
  });
  it('draws two independent faces instead of assuming glass for an ambiguous paired profile',()=>{
    for(const paired of [true,false]){
      const strips:number[]=[];
      sideGlass({x:20,y:0},{x:20,y:90},10,1,false,false,(a,b,g)=>strips.push(a.x,g),paired);
      if(paired)expect(strips.map(v=>Number(v.toFixed(5)))).toEqual([20,10,23.9,2.2,16.1,2.2]);
      else expect(strips.length).toBeGreaterThan(6);
    }
  });
});

describe('Bridge at a recessed threshold',()=>{
  it.each([0,.31])('trims the near edge to the footprint at rotation %s and keeps the landing',angle=>{
    const {sheet,level,p,bar,rect}=sample(angle);
    const bridge=[p(275,-155),p(436,-150),p(411,-231),p(265,-235)];
    level.structuralWalls!.push(bar(243,-232,263.5,-232,3),bar(243,-185,263.5,-185,3));
    level.doors!.push(bar(244,-224,244,-193));
    level.roofPatches=[[p(264,-154),p(296,-153),p(290,-70),p(264,-70)],
      [bridge[1],p(470,-150),p(460,-75)],[bridge[2],p(400,-235),p(402,-260)]];
    level.stairRuns=[{steps:20,ascent:-1,arrival:true,exterior:{
      entry:rect(345,-154,370,-140),tail:rect(345,-110,370,-65),lowerSteps:8,bridge}}];
    const out=finishWings(sheet,level);
    const q=out.stairRuns![0].exterior!.bridge!;
    expect(q[0].x).toBeCloseTo(p(264,-154).x);
    expect(q[0].y).toBeCloseTo(p(264,-154).y);
    expect(q[3].x).toBeCloseTo(p(264,-235-4/146).x);
    expect(q.slice(1,3)).toEqual(bridge.slice(1,3));
    expect(out.doors).toBe(level.doors);
    expect(out.wingFloors![0].patches[0].points[2].x).toBeCloseTo(p(264,-185).x);
    level.roofPatches.shift();
    expect(finishWings(sheet,level).stairRuns![0].exterior!.bridge).toBe(bridge);
    level.structuralWalls!.pop();
    expect(finishWings(sheet,level).stairRuns![0].exterior!.bridge).toBe(bridge);
  });
});

function bridgeSample(){
  const pixels=new Uint32Array(1000000).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:x/10,y:y/10});
  const rect=(l:number,t:number,r:number,b:number)=>[p(l,t),p(r,t),p(r,b),p(l,b)];
  const level:VolumeLevel={id:'x',width:1000,height:1000,label:'',rooms:[],pins:[],
    footprints:[rect(100,100,300,450),[p(470,400),p(470,258),p(472,249),p(472,245),p(470,222),
      p(470,202),p(470,120),p(600,120),p(600,400)]],walkways:[rect(204,209,300,251)],
    wingFloors:[{outline:rect(100,100,300,450),patches:[{points:rect(202,208,296,252),finish:'living',localGrid:true,printed:true}]}],
    measuredFloors:{outline:rect(470,120,600,400),patches:[{points:rect(481,209,555,251),finish:'living',printed:true,localGrid:true}]},
    doors:[{a:p(493,215),b:p(493,245)}],stairs:[rect(320,270,346,354),rect(420,285,446,321)],
    stairRuns:[{arrival:true,inferred:true,ascent:-1,steps:24,exterior:{entry:rect(320,260,346,270),
      bridge:[p(300,260),p(470,260),p(470,200),p(300,200)],lowerSteps:10,tail:rect(319,380,345,440)}},
      {inferred:true,ascent:1,steps:6,exterior:{entry:rect(420,260,446,285),visibleFraction:.25}}]};
  return {sheet:{width:1000,height:1000,pixels},level,rect,p};
}

describe('paired stair landing',()=>{
  it('shares slab vertices and extends both floor grids without changing unsupported flights',()=>{
    const {sheet,level,p,rect}=bridgeSample(),before=structuredClone(level);
    const out=registerLanding(sheet,level);
    expect(out.footprints![1].slice(1,3)).toEqual([p(470,260),p(470,200)]);
    expect(out.wingFloors![0].patches[0].points).toEqual(rect(202,208,300,252));
    expect(out.measuredFloors!.patches[0].points).toEqual(rect(470,209,555,251));
    expect(out.stairs).toEqual(level.stairs);
    expect(out.stairRuns).toEqual(level.stairRuns);
    expect(out.doors).toEqual(level.doors);
    expect(level).toEqual(before);
    expect(registerLanding(sheet,out)).toBe(out);
  });
  it('retains uncertain recesses, disconnected stairs and missing or ambiguous entrances',()=>{
    const {sheet,level,p}=bridgeSample();
    for(const apply of [
      (n:VolumeLevel)=>{n.doors=[]},
      (n:VolumeLevel)=>{n.doors!.push(n.doors![0])},
      (n:VolumeLevel)=>{n.footprints![1][2]=p(474,249)},
      (n:VolumeLevel)=>{n.stairRuns![1].exterior!.entry[0]=p(420,263)},
      (n:VolumeLevel)=>{n.wingFloors=[]}
    ]){
      const other=structuredClone(level);apply(other);
      expect(registerLanding(sheet,other)).toBe(other);
    }
  });
  it('requires both axis and tread evidence and reconnects the revised first riser',()=>{
    const {sheet,level}=bridgeSample();
    function draw(withTreads:boolean){
      for(let y=268;y<=355;y++)for(let x=315;x<350;x++){
        const s=x+.5-333+.03*(y+.5-270),t=y+.5-270-.03*(x+.5-333);
        if(t<-.5||t>84.5||Math.abs(s)>13)continue;
        const axis=Math.abs(s),row=Math.abs(t-6*Math.round(t/6));
        const gray=Math.min(255,Math.round(255*Math.min(axis,withTreads?row:1)));
        sheet.pixels[y*1000+x]=0xff000000+gray*0x010101;
      }
    }
    draw(false);
    expect(registerLanding(sheet,level).stairs).toEqual(level.stairs);
    draw(true);
    const out=registerLanding(sheet,level),q=out.stairs![0],entry=out.stairRuns![0].exterior!.entry;
    expect(q[0].x-q[3].x).toBeGreaterThan(.13);
    expect(entry.slice(2)).toEqual([q[1],q[0]]);
    expect(entry[0].y).toBeCloseTo(26,8);
    expect(entry[1].y).toBeCloseTo(26,8);
    expect(out.stairRuns![1]).toEqual(level.stairRuns![1]);
  });
});
