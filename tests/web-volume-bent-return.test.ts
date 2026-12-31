import {describe,expect,it} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(turn=0,mirror=false,fault=''){
  const width=1472,height=660,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const u=[1,0,-1,0][turn],v=[0,1,0,-1][turn],sign=mirror?-1:1;
  const xy=(s:number,t:number)=>({x:320+u*s-v*t*sign,y:320+v*s+u*t*sign});
  const p=(s:number,t:number)=>{
    const {x,y}=xy(s,t);
    return {x:x*100/width,y:y*100/height};
  };
  const line=(s:number,t:number,x:number,y:number)=>({a:p(s,t),b:p(x,y)});
  const ring=[p(0,0),p(64,0),p(64,1),p(295,1),p(295,143),p(0,143)];
  if(mirror)ring.reverse();
  const level:VolumeLevel={id:'s',label:'S',width,height,pins:[],rooms:[],footprints:[ring],
    structuralWalls:[line(3,141,3,2.5),line(3,2.5,152,20.38),line(227,30.74,89,14.18),
      line(169,23.5,193,23.5),line(236,23.5,263,23.5)],doors:[line(236,23.5,193,23.5)]};
  for(let i=0;i<170;i++){
    const t=fault==='straight'?Math.round(20*i/169):Math.round(20*Math.max(0,i+.5-56)/113);
    for(let j=0;j<=6;j++){
      const {x,y}=xy(i+.5,t+j+.5);
      const face=j===0||j===6;
      if(fault==='break'&&i===125||fault==='track'&&!face||fault==='face'&&j===6)continue;
      pixels[Math.floor(y)*width+Math.floor(x)]=face?0xff191919:fault==='colour'?0xff00c0c0:0xff808080;
    }
  }
  return {sheet:{width,height,pixels},level,p,line};
}

describe('A bent partition ending at a jamb',()=>{
  it.each([0,1,2,3])('follows the fill and stops at the post, quarter turn %i',turn=>{
    for(const mirror of [true,false]){
      const {sheet,level,p}=drawing(turn,mirror);
      const old=JSON.stringify(level);
      const out=auditVolume(sheet,level);
      expect(out.report.issues).toContainEqual({kind:'wall',status:'corrected',count:1});
      const [bar,first,last,post]=out.level.structuralWalls!;
      expect(first.a).toEqual(bar.b);
      expect(first.b).toEqual(last.a);
      expect(first.a.x).toBeCloseTo(p(3,3.5).x);
      expect(first.a.y).toBeCloseTo(p(3,3.5).y);
      expect(first.b.x).toBeCloseTo(p(56,3.5).x);
      expect(first.b.y).toBeCloseTo(p(56,3.5).y);
      expect(last.b).toEqual(post.a);
      expect(post).toBe(level.structuralWalls![3]);
      expect(out.level.structuralWalls).toHaveLength(5);
      expect(out.level.doors).toBe(level.doors);
      expect(out.level.footprints).toBe(level.footprints);
      expect(JSON.stringify(level)).toBe(old);
      expect(auditVolume(sheet,out.level).report.repaired).toBe(0);
    }
  });

  it.each(['straight','break','track','colour','face'])('keeps the original votes for %s',fault=>{
    const {sheet,level}=drawing(0,false,fault);
    expect(auditVolume(sheet,level).level.structuralWalls).toBe(level.structuralWalls);
  });

  it('requires both anchors and the overlapping vote and respects other objects and frozen categories',()=>{
    const {sheet,level,line,p}=drawing();
    const walls=level.structuralWalls!;
    const crosses=line(110,5,110,18);
    const hole=[p(102,7),p(117,7),p(117,24),p(102,24)];
    for(const change of [{doors:[]},{structuralWalls:walls.slice(1)},{structuralWalls:walls.slice(0,-1)},
        {structuralWalls:walls.filter((_,i)=>i!==2)},{structuralWalls:[...walls,crosses]},
        {passages:[crosses]},{sliders:[crosses]},{chairs:[hole]},{footprints:[...level.footprints!,hole]}]){
      const input={...level,...change};
      expect(auditVolume(sheet,input).level.structuralWalls).toBe(input.structuralWalls);
    }
    for(const kind of ['door','wall','glazing','slab','evidence'] as const)
      expect(auditVolume(sheet,level,{watch:[kind]}).level.structuralWalls).toBe(walls);
    expect(auditVolume(sheet,level,{conservative:true}).level.structuralWalls).toBe(walls);
  });
});
