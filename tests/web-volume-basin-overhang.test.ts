import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {basinOverhang} from '../vercel-app/app/web/plan-reserve-workspace/volume-basin-overhang';

function drawing(angle=0,mode='',mirror=1){
  const width=2000,height=250,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const p=(x:number,y:number)=>({x:(192.5+x*c-mirror*y*s)*100/width,y:(122.5+x*s+mirror*y*c)*100/height});
  const line=(x:number,y:number,u:number,v:number)=>({a:p(x,y),b:p(u,v)});
  const box=(x:number,y:number,u:number,v:number)=>[p(x,y),p(x,v),p(u,v),p(u,y)];
  const divider=line(0,-62,0,72),returnWall=line(0,12,22,12),candidate=line(-21,0,17,0);
  const access=line(-40,0,-21,0),door=line(22,12,39,12);
  const bowls=[box(9,-12,17,0),box(9,-34,17,-22),box(-9,-12,-17,-24),box(-9,-32,-17,-44)];
  const walls=[divider,candidate,returnWall];
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],structuralWalls:walls,
    footprints:[box(-75,-78,75,78)],basins:bowls,slidingAccess:[access],doors:[door]};
  for(let i=-80;i<=80;i++)for(let j=-80;j<=80;j++){
    const x=i*c+j*s,y=mirror*(j*c-i*s);
    const main=mode!=='no divider'&&Math.abs(x)<2&&Math.abs(y)<70;
    const opening=mode!=='no backing'&&x>=-21&&x<0&&Math.abs(y)<2.7;
    const rim=mode!=='no rim'&&x>=9&&x<=17&&Math.abs(y)<(mode==='solid'?3.8:.85);
    const back=mode!=='no return'&&x>=0&&x<=22&&Math.abs(y-12)<2;
    if(main||opening||rim||back)pixels[(122+j)*width+192+i]=0xff111111;
  }
  return {sheet:{width,height,pixels},level,divider,candidate,returnWall,access,door,bowls,walls,p,line,box};
}

describe('Doorway return beside back-to-back basin pairs',()=>{
  it.each([0,.27,-.53,Math.PI/2,Math.PI])('stops at the divider and leaves both jambs fixed at %s radians',angle=>{
    for(const mirror of [1,-1]){
      const {sheet,level,walls,p,candidate,access,door,bowls}=drawing(angle,'',mirror);
      const clean=basinOverhang(sheet,level);
      expect(clean).toHaveLength(walls.length);
      expect(clean[0]).toBe(walls[0]);
      expect(clean[2]).toBe(walls[2]);
      expect(clean[1].a).toBe(candidate.a);
      expect(clean[1].b.x).toBeCloseTo(p(0,0).x,8);
      expect(clean[1].b.y).toBeCloseTo(p(0,0).y,8);
      expect(candidate.b).toEqual(p(17,0));
      expect(level.slidingAccess).toEqual([access]);
      expect(level.doors).toEqual([door]);
      expect(level.basins).toBe(bowls);
      expect(basinOverhang(sheet,{...level,structuralWalls:clean})).toBe(clean);
    }
  });
  it('accepts reversed wall endpoints and shuffled bowls',()=>{
    const {sheet,level,walls,p,bowls}=drawing();
    const reversed=walls.map(({a,b})=>({a:b,b:a}));
    const clean=basinOverhang(sheet,{...level,structuralWalls:reversed,basins:bowls.slice().reverse()});
    expect(clean[1].b).toBe(reversed[1].b);
    expect(clean[1].a.x).toBeCloseTo(p(0,0).x,8);
    expect(clean[1].a.y).toBeCloseTo(p(0,0).y,8);
  });
  it.each(['solid','no divider','no return','no backing','no rim'])('keeps the original array with %s',mode=>{
    const {sheet,level,walls}=drawing(0,mode);
    expect(basinOverhang(sheet,level)).toBe(walls);
  });
  it('preserves actual connections, incomplete evidence, holes and other fixtures',()=>{
    const {sheet,level,walls,bowls,box,line}=drawing();
    const cross=line(11,-15,11,0),end=line(17,0,17,30);
    for(const change of [{slidingAccess:[]},{posts:[end]},{jambs:[cross]},{doors:[cross]},
      {openings:[end]},{basins:bowls.slice(1)},{basins:[...bowls,bowls[1]]},
      {basins:[...bowls.slice(0,3),bowls[3].slice().reverse()]},{footprints:[]},
      {footprints:[...level.footprints!,box(3,-1,6,2)]},{stairs:[box(8,-20,22,8)]},
      {structuralWalls:[...walls,cross]},{structuralWalls:[...walls,end]},
      {structuralWalls:walls.slice(0,2)},{structuralWalls:[...walls,line(3,-78,3,78)]}]){
      const source={...level,...change};
      expect(basinOverhang(sheet,source)).toBe(source.structuralWalls);
    }
    expect(basinOverhang({...sheet,height:0},level)).toBe(walls);
  });
});
