import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {pairedWardrobes} from '../vercel-app/app/web/plan-reserve-workspace/volume-paired-wardrobes';

function sample(mode='',rotated=false){
  const width=2000,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const pt=(s:number,t:number)=>({x:(300.5+(rotated?-t:s))*100/width,y:(110.5+(rotated?s:t))*100/height});
  const line=(s:number,t:number,u:number,v:number)=>({a:pt(s,t),b:pt(u,v)});
  const box=(s:number,t:number)=>[pt(s-3,t-3),pt(s+3,t-3),pt(s+3,t+3),pt(s-3,t+3)];
  for(let s=0;s<67;s++)for(let t=1;t<=71;t++){
    const slot=s>=17&&s<=38;
    const hatch=(s>=4&&s<13||s>44&&s<58&&mode!=='plain')&&(s+t)%6===0;
    const backing=s>=58&&s<=59||s===63&&['lined','branch'].includes(mode);
    let shade=s<=3||backing||s===13||s===44||hatch?0:255;
    if(t<=4)shade=slot&&mode!=='solid'?70:0;
    if(t>=65)shade=slot&&mode!=='closed'&&t%3!==2?255:0;
    const p=pt(s,t);
    pixels[Math.floor(p.y*height/100)*width+Math.floor(p.x*width/100)]=0xff000000|shade*0x010101;
  }
  const back=line(0,0,0,69),other=line(59,2,59,69),front=line(44,11,44,69);
  const walls=[back,other,line(-8,2,105,2),line(75,69,-14,69),front];
  if(mode==='cross')walls.push(line(0,30,59,30));
  if(mode==='branch')walls.push(line(59,34,88,34));
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],structuralWalls:walls,
    basins:mode==='one'?[box(17,-32)]:[box(17,-32),box(39,-32)],beds:[box(0,132)],
    posts:mode==='post'?[line(25,2,28,2)]:[],chairs:mode==='chair'?[box(24,22)]:[]};
  return {sheet:{width,height,pixels},level,back,other,front};
}

describe('Walk-through dressing',()=>{
  it('respects unequal depths, backing walls and both openings, even with a reversed cross wall',()=>{
    for(const rotated of [false,true]){
      const {sheet,level,back,other,front}=sample('',rotated);
      const r=pairedWardrobes(sheet,level,()=>true)!;
      expect(r.wardrobes).toHaveLength(2);
      expect(r.walls).toEqual(expect.arrayContaining([back,other]));
      expect(r.walls).not.toContain(front);
      expect(r.walls).toHaveLength(6);
      expect(r.gaps).toHaveLength(2);
      const span=(a:typeof back.a,b:typeof back.a)=>Math.hypot((a.x-b.x)*20,(a.y-b.y)*4);
      const [left,right]=r.wardrobes.map(q=>span(q[0],q[3]));
      expect(right-left).toBeGreaterThan(2);
      for(const gap of r.gaps)expect(span(gap.a,gap.b)).toBeCloseTo(23,0);
      expect(pairedWardrobes(sheet,{...level,wardrobes:r.wardrobes},()=>true)).toBeUndefined();
    }
  });
  it.each(['one','plain','solid','closed','cross','post','chair'])('keeps walls intact on missing or conflicting evidence (%s)',mode=>{
    const {sheet,level}=sample(mode);
    expect(pairedWardrobes(sheet,level,()=>true)).toBeUndefined();
  });
  it('centres a double-stroke partition between its edges while protecting branch walls',()=>{
    for(const mode of ['lined','branch']){
      const {sheet,level,other}=sample(mode);
      const r=pairedWardrobes(sheet,level,()=>true)!;
      const wall=r.walls[1];
      if(mode==='branch')expect(wall).toBe(other);
      else{
        expect((wall.a.x-other.a.x)*20).toBeCloseTo(2,1);
        expect((wall.b.x-other.b.x)*20).toBeCloseTo(2,1);
        expect(wall.a.y).toBeCloseTo(other.a.y);
        expect(wall.b.y).toBeCloseTo(other.b.y);
      }
    }
  });
  it('does not make a one-sided opening if the other gate is denied',()=>{
    const {sheet,level}=sample();
    let calls=0;
    expect(pairedWardrobes(sheet,level,()=>++calls===1)).toBeUndefined();
    expect(calls).toBe(2);
    expect(level.structuralWalls).toHaveLength(5);
  });
});
