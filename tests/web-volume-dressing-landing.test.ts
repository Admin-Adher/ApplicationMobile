import {describe,expect,it} from 'vitest';
import {dressingLanding} from '../vercel-app/app/web/plan-reserve-workspace/volume-dressing-landing';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(size=34,angle=.4,omit=''){
  const width=850,height=680,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle)*size,s=Math.sin(angle)*size;
  const x=(u:number,v:number)=>395+c*u-s*v,y=(u:number,v:number)=>360+s*u+c*v;
  const p=(u:number,v:number)=>({x:x(u,v)*100/width,y:y(u,v)*100/height});
  const line=(u:number,v:number,r:number,b:number)=>({a:p(u,v),b:p(r,b)});
  const rect=(u:number,v:number,r:number,b:number)=>[p(u,v),p(r,v),p(r,b),p(u,b)];
  const wardrobes=[rect(0,.7,1,0),rect(1,.7,2,0),rect(0,1.7,1,2.4),rect(1,1.7,2,2.4)];
  const top={...line(-.18,-6,-.18,-2.9),widthPct:.27},bottom=line(-.18,1.6,-.18,5);
  const duplicate=line(-.32,-3.45,-.32,-1.8),crossing=line(1.7,-.16,3.3,-.16);
  const remote=line(5,-2,6,-2),partition=line(1.15,-3.25,1.15,-.88);
  const level:VolumeLevel={id:'a',label:'Floor',width,height,pins:[],rooms:[],wardrobes,
    fittings:[{kind:'bathTub',room:'',ring:rect(1.4,-3.1,2.3,-1.2)}],
    doors:[line(1.15,-.16,1.15,-.88)],stairs:[rect(-3,-4,-1.6,-.5)],serviceVoids:[rect(-.1,-2.25,1,-2)],
    structuralWalls:[top,bottom,line(-.18,-2.6,-.18,.63),duplicate,partition,
      line(-.35,-4.2,4.1,-4.2),line(-.32,-2.3,1.26,-2.3),line(-.15,-1.94,1.15,-1.94),
      line(-.38,-.08,2.15,-.08),crossing,line(1.15,-.16,1.15,-.08),line(3.3,-.16,3.3,1.2),
      line(3.25,-.1,4.6,-.1),line(3.9,-4.2,3.9,-.1),line(4.6,-.1,4.6,0),remote]};
  const dark=(u:number,v:number)=>{pixels[Math.floor(y(u,v))*width+Math.floor(x(u,v))]=0xff000000;};
  if(omit.startsWith('merged')){
    level.structuralWalls!.splice(14,1,line(4.58,-.16,4.58,1.2),line(3.3,1.2,4.58,1.2));
    level.structuralWalls!.splice(12,1);
    if(omit==='merged-existing')level.doors!.push(line(4.58,0,4.58,.86));
  }
  for(let i=0;i<=500;i++){
    const t=i/500,a=t*Math.PI/2;
    if(omit.startsWith('merged')){
      for(const k of [0,.07,-.12])if(omit!=='merged-return')dark(3.3+t*1.28,-.16+k);
      if(omit!=='merged-leaf')dark(4.58+.86*t,0);
      if(omit!=='merged-arc')dark(4.58+.86*Math.cos(a),.86*Math.sin(a));
      dark(4.58,.86*t);
      if(omit==='merged-solid')dark(4.44,.86*t);
    }
    if(omit!=='swing'&&(omit!=='partial'||t<.3||t>.7))dark(-.09-Math.cos(a),.68+Math.sin(a));
    if(omit!=='leaf')dark(-.09-t,.68);
    if(omit!=='side')dark(-.18,-3+.5*t);
    if(omit!=='arrow')dark(2.6+.2*t,-.02);
    if(omit!=='rail')dark(2.2+t,-.16);
    if(omit==='solid')dark(2.2+t,-.28);
    dark(2.2,-.33+t*.34);
    if(omit!=='jamb')dark(3.2,-.33+t*.34);
  }
  return {sheet:{width,height,pixels},level,duplicate,crossing,partition,remote,rect,line,p};
}

describe('Dressing with a landing entrance',()=>{
  it('splits a merged door track only where the return, leaf and arc agree',()=>{
    const {sheet,level,p}=sample(34,.4,'merged');
    const out=dressingLanding(sheet,level);
    expect(out.doors).toHaveLength(3);
    const door=out.doors![1];
    expect(door.a.x).toBeCloseTo(p(4.58,0).x,1);
    expect(door.b.y).toBeCloseTo(p(4.58,.86).y,1);
    expect(out.structuralWalls?.some(e=>e.a===door.b)).toBe(true);
    expect(out.structuralWalls?.some(e=>e.b===door.a)).toBe(true);
    expect(out.slidingAccess).toHaveLength(1);
    expect(dressingLanding(sheet,out)).toBe(out);
  });
  it.each(['merged-return','merged-arc','merged-leaf','merged-solid','merged-existing'])(
    'keeps the original line without an unambiguous second swing (%s)',omit=>{
      const {sheet,level}=sample(34,.4,omit);
      expect(dressingLanding(sheet,level)).toBe(level);
    });
  it.each([[23,.1],[34,.4],[41,-.5]])('fits both openings in a rotated aisle at size %i', (size,angle)=>{
    const {sheet,level,duplicate,crossing,partition,remote,p}=sample(size,angle);
    const original=JSON.stringify(level),out=dressingLanding(sheet,level);
    expect(out.doors).toHaveLength(2);
    const door=out.doors![1],walls=out.structuralWalls!;
    expect(door.a.x).toBeCloseTo(p(-.18,.7).x);
    expect(door.b.y).toBeCloseTo(p(-.18,1.7).y);
    expect(walls[2].a).toBe(walls[0].b);
    expect(walls[2].b).toBe(door.a);
    expect(walls[1].a).toBe(door.b);
    expect(out.slidingAccess).toHaveLength(1);
    const slide=out.slidingAccess![0];
    expect(out.thresholds).toEqual([slide]);
    expect(walls.some(e=>e.b===slide.a)).toBe(true);
    expect(walls.some(e=>e.a===slide.b)).toBe(true);
    expect(walls).not.toContain(duplicate);
    expect(walls).not.toContain(crossing);
    expect(walls).toContain(partition);
    expect(walls).toContain(remote);
    for(const k of ['wardrobes','stairs','serviceVoids','fittings'] as const)expect(out[k]).toBe(level[k]);
    expect(out.doors![0]).toBe(level.doors![0]);
    expect(JSON.stringify(level)).toBe(original);
    expect(dressingLanding(sheet,out)).toBe(out);
  });
  it.each(['swing','partial','leaf','side','arrow','rail','solid','jamb'])('leaves uncertain marks alone (%s)',omit=>{
    const {sheet,level}=sample(34,.4,omit);
    expect(dressingLanding(sheet,level)).toBe(level);
  });
  it('respects existing accesses, stairs, shafts and conflicting walls',()=>{
    const {sheet,level,rect,line}=sample();
    const across=line(2.4,-.17,3.1,-.17),entrance=line(-.18,.7,-.18,1.7);
    for(const changes of [{passages:[entrance]},{doors:[...level.doors!,entrance]},{slidingAccess:[across]},
      {stairs:[rect(2.25,-.2,3,.8)]},{serviceVoids:[rect(-.23,.7,.1,1.5)]},{wardrobes:level.wardrobes!.slice(0,3)},
      {fittings:[]},{structuralWalls:[...level.structuralWalls!,across]}]){
      const input={...level,...changes};
      expect(dressingLanding(sheet,input)).toBe(input);
    }
  });
});
