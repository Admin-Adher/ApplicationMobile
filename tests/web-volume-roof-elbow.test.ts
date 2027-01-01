import {describe,it,expect} from 'vitest';
import {exposedElbow} from '../vercel-app/app/web/plan-reserve-workspace/volume-roof-elbow';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(mirror=false,gap=false){
  const n=600,pixels=new Uint32Array(n*n).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(mirror?600-x:x)/6,y:y/6});
  const rect=(l:number,t:number,r:number,b:number)=>[p(l,t),p(l,b),p(r,b),p(r,t)];
  for(let x=160;x<390;x++)for(let y=190;y<375;y++){
    if(x>=180&&y<350||gap&&x>198&&x<223)continue;
    pixels[y*n+(mirror?599-x:x)]=0xffe6e6e6;
  }
  const level={id:'mock',label:'',width:n,height:n,pins:[],rooms:[],
    footprints:[[p(180,100),p(180,161),p(183,161),p(183,184),p(180,184),p(180,202),p(180,350),p(440,350),p(440,100)]],
    roofPatches:[rect(30,40,85,110),rect(163,195,176,344),rect(245,352,385,372)],
    stairRuns:[{steps:8,ascent:1,exterior:{entry:rect(50,150,80,170),bridge:rect(78,150,179,190)}}],
    openings:[{a:p(181,161),b:p(181,184)}],
    structuralWalls:[{a:p(181,110),b:p(181,161)},{a:p(181,184),b:p(181,240)}]} as VolumeLevel;
  return {sheet:{width:n,height:n,pixels},level,rect,p};
}
describe('Recheck drained strips against the finished edge',()=>{
  for(const mirror of [false,true])it('joins two shaded arms at the exterior corner '+mirror,()=>{
    const {sheet,level,p}=sample(mirror),before=structuredClone(level);
    const out=exposedElbow(sheet,level);
    expect(out.roofPatches).toHaveLength(2);
    expect(out.roofPatches![1]).toContainEqual(p(180,350));
    expect(out.footprints![0]).toHaveLength(4);
    expect(out.stairRuns![0].exterior!.bridge![2]).toEqual(p(180,190));
    expect(out.openings).toBe(level.openings);
    expect(out.structuralWalls).toBe(level.structuralWalls);
    expect(level).toEqual(before);
    expect(exposedElbow(sheet,out)).toBe(out);
  });
  it('requires both jambs before aligning a landing',()=>{
    const {sheet,level}=sample();
    const out=exposedElbow(sheet,{...level,structuralWalls:level.structuralWalls!.slice(0,1)});
    expect(out.footprints).toBe(level.footprints);
    expect(out.stairRuns).toBe(level.stairRuns);
  });
  it('keeps real gaps, detached strips and intervening stairs clear',()=>{
    const a=sample(false,true);
    expect(exposedElbow(a.sheet,a.level)).toBe(a.level);
    const {sheet,level,rect}=sample();
    for(const input of [{...level,stairs:[rect(195,355,210,364)]},
      {...level,footprints:[rect(210,130,440,350)]},{...level,purpose:'ceiling' as const}]){
      expect(exposedElbow(sheet,input)).toBe(input);
    }
  });
});

describe('Continuous lip below a guard',()=>{
  for(const gap of [false,true])it('checks ink between the two supports, break '+gap,()=>{
    const {sheet,level,p}=sample();
    const walls=[...level.structuralWalls!,{a:p(180,349),b:p(258,349),widthPct:.15},
      {a:p(362,349),b:p(440,349),widthPct:.15}];
    const rails=[{a:p(258,343),b:p(362,343)}];
    for(let i=180;i<440;i++){
      sheet.pixels[343*600+i]=0xff171717;
      if(!gap||i<300||i>=320)sheet.pixels[349*600+i]=0xff171717;
    }
    const input={...level,structuralWalls:walls,rails,sliders:[{a:p(190,343),b:p(257,343)}]};
    const out=exposedElbow(sheet,input);
    expect(out.rails![0]).toBe(rails[0]);
    expect(out.rails?.length).toBe(gap?1:2);
    expect(out.structuralWalls?.length).toBe(gap?4:2);
    if(!gap)expect(out.rails![1].lip).toBe(true);
  });
});
