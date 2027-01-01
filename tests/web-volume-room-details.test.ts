import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {roomDetails} from '../vercel-app/app/web/plan-reserve-workspace/volume-room-details';
import {sideGlass} from '../vercel-app/app/web/plan-reserve-workspace/volume-side-glass';

function example(turn=false,solid=false,open=false,hatched=true){
  const n=400,pixels=new Uint32Array(n*n).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:50+(turn?-y:x)*100/n,y:50+(turn?x:y)*100/n});
  const rect=(x:number,y:number,r:number,s:number)=>[point(x,y),point(x,s),point(r,s),point(r,y)];
  const line=(x:number,y:number,r:number,s:number)=>({a:point(x,y),b:point(r,s)});
  const level={id:'fixture',label:'Floor',width:n,height:n,footprints:[rect(-40,-185,126,150)],
    beds:[rect(0,21,43,-21)],nightstands:[rect(0,-35,9,-25),rect(0,26,9,47)],
    consoles:[rect(88,49,78,-40)],deskLights:[rect(79,26,87,34)],
    wardrobes:[rect(75,-122,87,-98),rect(75,-98,87,-72),rect(75,-72,87,-46),rect(85,-126,94,-150)],
    structuralWalls:[line(-14,-78,-14,80),line(-2,-42,-2,64),line(88,-122,88,64),line(95,-122,95,71),
      line(84,-153,84,-123),line(95,-153,95,-123),line(91,-176,91,-148)],
    sliders:[line(-2,64,88,64)]} as VolumeLevel;
  for(let i=0;i<n;i++)for(let j=0;j<n;j++){
    const a=i+.5-n/2,b=j+.5-n/2,x=turn?b:a,y=turn?-a:b;
    const fine=(top:number,end:number)=>((x>=10&&x<=45)&&(Math.abs(y-top)<.6||Math.abs(y-end)<.6))||
       (y>top&&y<end&&(Math.abs(x-10)<.6||!open&&Math.abs(x-45)<.6));
    if(fine(-39,-24)||fine(25,49))pixels[j*n+i]=0xffb4b4b4;
    if(x>85&&x<94&&y> -150&&y< -126){
      if(hatched&&Math.abs((x+y)%5)<1)pixels[j*n+i]=0xffb8b8b8;
    }
    if(x>=-15&&x< -4&&y>=-41&&y<64&&(solid||x< -13||x>=-6||Math.abs(y+9)<1||Math.abs(y+2)<1)||
       x>=88&&x<=96&&y>=-40&&y<64&&(solid||x<89||x>=94||y<=0)||
       y> -151&&y< -124&&(Math.abs(x-84)<1||Math.abs(x-94)<1))pixels[j*n+i]=0xff111111;
  }
  return {sheet:{width:n,height:n,pixels},level,point,line};
}

describe('Evidence at both sides of a sleeping bay',()=>{
  for(const rotated of [false,true])it('retains the mullion and independently fits both floor pieces '+rotated,()=>{
    const {sheet,level}=example(rotated);
    const out=roomDetails(sheet,level);
    expect(out.openings).toHaveLength(3);
    expect(out.openings?.every(t=>t.glassPct!>0)).toBe(true);
    expect(out.rugs).toHaveLength(2);
    const [a,b]=out.rugs!;
    const size=(q:typeof a)=>Math.hypot(q[0].x-q[1].x,q[0].y-q[1].y);
    expect(size(b)).toBeGreaterThan(size(a));
    expect(out.bayCabinets).toHaveLength(1);
    expect(out.bayCabinets![0][0]).not.toEqual(level.wardrobes![3][0]);
    expect(out.wardrobes!.slice(0,3)).toEqual(level.wardrobes!.slice(0,3));
    expect(out.sliders).toBe(level.sliders);
    expect(roomDetails(sheet,out)).toBe(out);
    expect(level.openings).toBeUndefined();
  });
  it('keeps the living area free of closet finish seeds after opening the niche',()=>{
    const {sheet,level,point}=example();
    const sofas=[[point(111,-149),point(111,-122),point(127,-122),point(127,-149)]];
    const out=roomDetails(sheet,{...level,sofas});
    expect(out.sofas).toBe(sofas);
    expect(out.wardrobes).toEqual(level.wardrobes!.slice(0,3));
    expect(out.bayCabinets![0][0].x).toBeGreaterThan(out.bayCabinets![0][3].x);
    expect(out.structuralWalls!.some(w=>w.a.x===point(95,0).x&&w.a.y<point(0,-149).y&&w.b.y>point(0,-126).y)).toBe(false);
  });
  it('keeps solid walls and rejects incomplete rectangles and a blank recess',()=>{
    const {level,sheet}=example(false,true,true,false);
    expect(roomDetails(sheet,level)).toBe(level);
  });
  it('keeps both sides of an existing door clear and respects a previous floor selection',()=>{
    const {level,sheet,line}=example();
    const before={...level,doors:[line(-12,10,-12,32)],rugs:[level.beds![0]]};
    const out=roomDetails(sheet,before);
    expect(out.doors).toBe(before.doors);
    expect(out.openings).toHaveLength(1);
    expect(out.rugs).toBe(before.rugs);
  });
  it('does not alter a ceiling plan or missing evidence',()=>{
    const {level,sheet}=example();
    const ceiling={...level,purpose:'ceiling' as const};
    expect(roomDetails(sheet,ceiling)).toBe(ceiling);
    sheet.pixels.fill(0xffffffff);
    expect(roomDetails(sheet,level)).toBe(level);
  });
  it('keeps the glass and trim within the traced reveal in cut and full views',()=>{
    for(const cut of [false,true]){
      let count=0;
      sideGlass({x:30,y:0},{x:30,y:50},5,.75,cut,false,(a,b,depth,lo,hi)=>{
        expect(depth).toBeLessThanOrEqual(5);
        expect(a.y).toBeGreaterThanOrEqual(0);
        expect(b.y).toBeLessThanOrEqual(50);
        expect(lo).toBeGreaterThanOrEqual(0);
        expect(hi).toBeLessThanOrEqual(cut?.12:1);
        count++;
      });
      expect(count).toBeGreaterThan(4);
    }
  });
});

describe('Closed return and separate stands',()=>{
  for(const turn of [false,true])it('retains the continuous jamb and closes the hatched inset '+turn,()=>{
    const {level,sheet,point}=example(turn);
    for(let i=84;i<=95;i++)for(const j of [-151,-150,-149,-126,-125]){
      const p=point(i+.5,j+.5);
      sheet.pixels[Math.floor(p.y*4)*400+Math.floor(p.x*4)]=0xff181818;
    }
    const out=roomDetails(sheet,level);
    expect(out.liningInserts).toHaveLength(1);
    expect(out.bayCabinets).toBeUndefined();
    expect(out.wardrobes).toEqual(level.wardrobes!.slice(0,3));
    expect(out.structuralWalls).toContain(level.structuralWalls![5]);
    expect(roomDetails(sheet,out)).toBe(out);
  });
  it('requires a separate printed edge at the short stand and preserves the long stand',()=>{
    const {level,sheet,point}=example();
    const base={...level,bedsideLights:[level.nightstands![0]]};
    expect(roomDetails(sheet,base).nightstands).toBe(base.nightstands);
    for(let i=200;i<210;i++)for(const j of [160,161])sheet.pixels[j*400+i]=0xffadadad;
    const out=roomDetails(sheet,base);
    expect(out.nightstands![0][0].y).toBeLessThan(point(0,-37).y);
    expect(out.nightstands![1]).toBe(base.nightstands![1]);
    expect(out.bedsideLights).toBe(base.bedsideLights);
  });
});
