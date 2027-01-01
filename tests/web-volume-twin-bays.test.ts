import {describe,it,expect} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {twinBays} from '../vercel-app/app/web/plan-reserve-workspace/volume-twin-bays';

function fixture(angle:number,flip=1,lights=true,cloud=true){
  const n=250,pixels=new Uint32Array(n*n).fill(0xffffffff),c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:50+100*((x-40)*flip*c-(y-30)*s)/n,y:50+100*((x-40)*flip*s+(y-30)*c)/n});
  const rect=(x:number,y:number,a:number,b:number)=>[point(x,y),point(x,b),point(a,b),point(a,y)];
  const line=(x:number,y:number,a:number,b:number)=>({a:point(x,y),b:point(a,b)});
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    const x=40+flip*((i+.5-125)*c+(j+.5-125)*s),y=30-(i+.5-125)*s+(j+.5-125)*c;
    if(x>=-3&&x<86&&y>=-39&&y<-31)pixels[j*n+i]=0xff333333;
    if(cloud&&x>2&&x<31&&y>-37&&y<-24)pixels[j*n+i]=0xff3535d4;
    if(lights&&[[4,22],[4,65],[79,-9]].some(([a,b])=>Math.hypot(x-a,y-b)<3.3))pixels[j*n+i]=0xff131313;
  }
  const level={beds:[rect(0,-15,44,15),rect(0,29,44,59)],
    nightstands:[rect(0,17,10,27),rect(0,60,10,70)],consoles:[rect(84,-1,73,74)],
    structuralWalls:[line(-3,-48,-3,86),line(86,-39,86,80),line(-3,-25,88,-37),line(45,-38,164,-38)],
    footprints:[rect(-26,-55,142,110)]} as VolumeLevel;
  return {sheet:{width:n,height:n,pixels},level,point,line,rect};
}

describe('twin rooms with a marked sliding facade',()=>{
  it('requires the tub rails, double basin and an open door before completing a wet bay',()=>{
    const {sheet,level,line,rect}=fixture(0);
    const n=sheet.width;
    level.structuralWalls!.push(line(-5,84,86,84),line(-5,124,24,124),line(-5,168,45,168));
    level.insetCounters=[rect(71,92,84,164)];
    level.basins=[rect(73,98,80,109),rect(73,138,80,149)];
    const stroke=(l:number,t:number,r:number,b:number)=>{
      for(let y=t;y<b;y++)sheet.pixels.fill(0xff171717,(y+95)*n+l+85,(y+95)*n+r+85);
    };
    level.structuralWalls![1]=line(86,-39,86,84);
    // Extend the test raster downwards to leave room for the tub.
    const tall=new Uint32Array(2*n*n).fill(0xffffffff);
    tall.set(sheet.pixels);sheet.height*=2;sheet.pixels=tall;
    for(const q of [...level.beds!,...level.nightstands!,...level.consoles!,...level.footprints!,...level.insetCounters,...level.basins])
      for(const a of q)a.y/=2;
    for(const t of level.structuralWalls!){t.a.y/=2;t.b.y/=2;}
    stroke(21,109,24,146);stroke(-3,131,23,134);
    expect(twinBays(sheet,level).fittings).toBeUndefined();
    stroke(27,113,29,143);stroke(44,113,46,143);
    const out=twinBays(sheet,level);
    expect(out.fittings?.map(t=>t.kind)).toEqual(['wcBowl','shower','bathTub']);
    expect(out.serviceVoids).toHaveLength(1);
    expect(out.doors).toHaveLength(2);
    expect(twinBays(sheet,level,false).fittings).toBeUndefined();
    stroke(20,150,24,167);
    expect(twinBays(sheet,level).fittings).toBeUndefined();
  });
  it.each([[0,1],[.29,1],[-.18,-1]])('keeps the neighbouring return at angle %s with handedness %s',(angle,flip)=>{
    const {sheet,level,point}=fixture(angle,flip);
    const out=twinBays(sheet,level);
    expect(out.sliders).toHaveLength(1);
    expect(out.structuralWalls).toHaveLength(3);
    const tail=out.structuralWalls!.at(-1)!;
    expect(tail.a.x).toBeCloseTo(point(86,-38).x);
    expect(tail.a.y).toBeCloseTo(point(86,-38).y);
    expect(out.bedsideLights).toHaveLength(2);
    expect(out.deskLights).toHaveLength(1);
    expect(out.nightstands).toHaveLength(2);
    expect(out.fittings).toBeUndefined();
    expect(twinBays(sheet,out)).toBe(out);
    expect(level.structuralWalls).toHaveLength(4);
  });
  it('respects a door in the same span and a recorded glazing decision',()=>{
    const {sheet,level,line}=fixture(0);
    const door={...level,doors:[line(20,-35,46,-35)]};
    expect(twinBays(sheet,door)).toBe(door);
    const glazing={...level,sliders:[line(0,-35,86,-35)]};
    expect(twinBays(sheet,glazing)).toBe(glazing);
  });
  it('preserves a real diagonal in the absence of revision ink',()=>{
    const {sheet,level}=fixture(0,1,true,false);
    expect(twinBays(sheet,level)).toBe(level);
  });
  it('rejects a desk without supporting symbols and a partial image',()=>{
    const {sheet,level}=fixture(.22,-1,false);
    expect(twinBays(sheet,level)).toBe(level);
    expect(twinBays({...sheet,width:400},level)).toBe(level);
  });
});

describe('Wide bed and adjacent fitted bank',()=>{
  function scene(turn=false,arc=false){
    const n=480,pixels=new Uint32Array(n*n).fill(0xffffffff);
    const pt=(x:number,y:number)=>({x:50+100*(turn?-y:x)/n,y:50+100*(turn?x:y)/n});
    const line=(x:number,y:number,r:number,s:number)=>({a:pt(x,y),b:pt(r,s)});
    const box=(x:number,y:number,r:number,s:number)=>[pt(x,y),pt(x,s),pt(r,s),pt(r,y)];
    for(let i=0;i<n;i++)for(let j=0;j<n;j++){
      const a=i+.5-n/2,b=j+.5-n/2,x=turn?b:a,y=turn?-a:b;
      const symbol=[[4,-30],[4,32],[83,32]].some(([u,v])=>{
        const d=Math.hypot(x-u,y-v);return d<1.6||d>2&&d<3.6;
      });
      const leaf=x>31&&x<52&&Math.abs(y+176)<1;
      const jamb=Math.abs(x-51)<1.6&&(y< -196||y> -176);
      const swing=arc&&x<51&&y< -176&&Math.abs(Math.hypot(x-51,y+176)-20)<1;
      if(swing||leaf||jamb||symbol||x>=0&&x<=90&&Math.abs(y-64)<2||Math.abs(x-75)<2&&y>=-124&&y<=-47||
        Math.abs(x-89)<2&&y>20&&y<60||x>=-5&&x<=51&&Math.abs(y+43)<2)pixels[j*n+i]=0xff111111;
    }
    const level={id:'synthetic',width:n,height:n,label:'Composite',footprints:[box(-60,-225,160,119)],
      beds:[box(0,21,43,-21)],nightstands:[box(0,-37,10,-23),box(0,25,10,39)],consoles:[box(89,25,78,-35)],
      wardrobes:[0,1,2].map(i=>box(75,-124+i*26,87,-98+i*26)),doors:[line(54,-152,75,-152)],
      passages:[line(53,-119,73,-119)],structuralWalls:[line(-5,64,96,64),line(-8,-43,51,-43),line(89,-33,89,25),line(51,-208,51,-118)]} as VolumeLevel;
    return {level,sheet:{width:n,height:n,pixels}};
  }
  for(const rotated of [false,true])it('uses the printed rail and lamps, preserving existing door geometry '+rotated,()=>{
    const {sheet,level}=scene(rotated),out=twinBays(sheet,level);
    expect(out.bedsideLights).toHaveLength(2);
    expect(out.deskLights).toHaveLength(1);
    expect(out.sliders).toHaveLength(1);
    expect(out.doors).toEqual(level.doors);
    expect(out.wardrobes).toHaveLength(3);
    expect(twinBays(sheet,out)).toBe(out);
  });
  it('requires a quarter arc to split a landing wall and does not duplicate that leaf',()=>{
    const {sheet,level}=scene(false,true);
    const out=twinBays(sheet,level);
    expect(out.doors).toHaveLength(2);
    expect(out.structuralWalls).not.toContain(level.structuralWalls![3]);
    const conflict={...level,doors:out.doors};
    expect(twinBays(sheet,conflict).doors).toHaveLength(2);
  });
  it('keeps an existing opening or an unconfirmed room unchanged',()=>{
    const {level,sheet}=scene();
    const conflict={...level,openings:level.structuralWalls!.slice(0,1)};
    expect(twinBays(sheet,conflict)).toBe(conflict);
    sheet.pixels.fill(0xffffffff);
    expect(twinBays(sheet,level)).toBe(level);
  });
});

it('includes the outside of both printed caps beside a revision cloud',()=>{
  const {level,sheet}=fixture(0);
  const first=twinBays(sheet,level).consoles![0];
  const mark=(a:number,b:number)=>{
    const y=Math.floor(b*sheet.height/100),x=Math.floor(a*sheet.width/100);
    sheet.pixels.fill(0xff333333,y*sheet.width+x-2,y*sheet.width+x+13);
  };
  mark(first[3].x,first[0].y);
  expect(twinBays(sheet,level).consoles![0]).toEqual(first);
  mark(first[2].x,first[1].y);
  const next=twinBays(sheet,level).consoles![0];
  expect(next[0].y).toBeGreaterThan(first[0].y);
  expect(next[1].y).toBeLessThan(first[1].y);
});
