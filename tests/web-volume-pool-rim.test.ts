import {describe,it,expect} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {poolRim} from '../vercel-app/app/web/plan-reserve-workspace/volume-pool-rim';

function fixture(angle:number){
  const c=Math.cos(angle)*1.1,s=Math.sin(angle)*1.1,width=990,height=920;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(u:number,v:number)=>({x:(391+c*u-s*v)*100/width,y:(130+s*u+c*v)*100/height});
  const rect=(l:number,t:number,r:number,b:number)=>[p(l,t),p(r,t),p(r,b),p(l,b)];
  function stroke(u:number,v:number,r:number,b:number){
    for(let i=0;i<2001;i++){
      const q=p(u+(r-u)*i/2000,v+(b-v)*i/2000);
      pixels[Math.floor(q.y*height/100)*width+Math.floor(q.x*width/100)]=0xff000000;
    }
  }
  for(const [x,y,r,b] of [[331.7,140,331.7,486],[331.7,3,331.7,100],[329.6,380,329.6,485],
    [323.1,379,323.1,486],[321,378,321,472],[321,339,321,366],[321,371,331,371],
    [8,489.7,321,489.7],[8,477.2,320,477.2],[8,474,320,474],[5.7,418,5.7,485],
    [8,418,8,485],[-3,266,-3,484],[-3,5,-3,240],[10,-.6,314,-.6],
    [-69,147,-69,279],[-67,279,-7,279]])stroke(x,y,r,b);
  const line=(u:number,v:number,r:number,b:number)=>({a:p(u,v),b:p(r,b)});
  const ring=[[-4,0],[332,0],[333,75],[332,95],[335,150],[333,211],[332,378],[336,385],
    [333,429],[339,475],[332,489],[148,490],[144,492],[134,490],[-3,490],[-3,280],
    [-70,279],[-70,146],[-42,146],[-35,162],[-6,157],[-4,140]].map(([x,y])=>p(x,y));
  const level={id:'mock',label:'',width,height,rooms:[],pins:[],stairs:[],stairRuns:[],
    doors:[line(311,108,311,130)],footprints:[ring,rect(451,1,478,130)],
    structuralWalls:[line(329,213,329,378),line(322,325,322,338),line(0,416,0,491),line(7,416,7,473)],
    rails:[{...line(8,0,321,0),lip:true},line(173,474,321,474),line(-69,146,-69,215),
      line(5,489,90,489),line(90,489,173,489)],sliders:[{...line(173,335,321,334),panels:4}],
    terracePools:[[p(314,412),p(180,412),p(180,465),p(314,465)]]
  } as VolumeLevel;
  return {sheet:{width,height,pixels},level,line,p};
}

describe('terrace end rim',()=>{
  it.each([0,.27,-.16])('closes the cheek and retains detached slabs at %s',a=>{
    const {sheet,level,p}=fixture(a);
    const fixed=poolRim(sheet,level);
    expect(fixed.footprints![0]).toHaveLength(11);
    expect(fixed.footprints![0][2].x).toBeCloseTo(p(332,489.8).x);
    expect(fixed.footprints![1]).toBe(level.footprints![1]);
    expect(fixed.serviceVoids).toHaveLength(3);
    expect(fixed.rails?.filter(r=>r.lip)).toHaveLength(2);
    expect(fixed.sliders).toBe(level.sliders);
    expect(fixed.terracePools).toBe(level.terracePools);
    expect(fixed.doors).toBe(level.doors);
    expect(poolRim(sheet,fixed)).toBe(fixed);
  });
  it('can recover a diagonal closing stroke instead of a resolved jamb',()=>{
    const {sheet,level,line}=fixture(.22);
    level.structuralWalls=[line(329,185,329,378),line(321,334,323,331),line(-3,443,-3,491),line(5,415,7,415)];
    sheet.pixels.fill(0xff000000);
    const fixed=poolRim(sheet,level);
    expect(fixed.footprints![0]).toHaveLength(11);
    expect(fixed.structuralWalls).not.toContain(level.structuralWalls[1]);
    expect(fixed.sliders).toBe(level.sliders);
  });
  it.each(['ink','step','track','passage','return','pool'])('honours conflicting %s',k=>{
    const {sheet,level,p,line}=fixture(.22);
    if(k==='step')level.footprints![0][4]=p(302,150);
    if(k==='ink')sheet.pixels.fill(0xffffffff);
    if(k==='passage')level.doors!.push(line(322,380,322,403));
    if(k==='track')level.sliders=[];
    if(k==='return')level.structuralWalls!.shift();
    if(k==='pool')level.terracePools=[];
    expect(poolRim(sheet,level)).toBe(level);
  });
});
