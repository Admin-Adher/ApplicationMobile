import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {bayCabinets} from '../vercel-app/app/web/plan-reserve-workspace/volume-bay-cabinets';

function fixture(mode='',angle=0,sign=1,scale=1){
  const width=Math.round(2000*scale),height=Math.round(400*scale),pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(400+c*x-sign*s*y)/20,y:(200+s*x+sign*c*y)/4});
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  const front=line(41,30,41,-48),rear=line(28,-48,28,30),end=line(28,30,41,30);
  const right=line(25,0,41,0),left=line(-15,0,0,0);
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    structuralWalls:[line(-18,-5,-18,56),front,rear,end,left,right],
    doors:[line(0,0,25,0)],sliders:[line(136,56,-9,56)]};
  for(let i=-85;i<85;i++)for(let j=-85;j<85;j++){
    const x=((i+.5)*c+(j+.5)*s)/scale,y=sign*((j+.5)*c-(i+.5)*s)/scale;
    const one=x>=-16&&x<=-1&&y>=13&&y<=41,two=x>=27&&x<=42&&y>=-1&&y<=31;
    const side=one&&(Math.abs(x+15)<1||Math.abs(x+2)<1||Math.abs(y-14)<1||Math.abs(y-40)<1);
    const frame=two&&(Math.abs(x-28)<1||Math.abs(x-41)<1||Math.abs(y)<1||Math.abs(y-30)<1);
    const rail=two&&Math.abs(x-36)<1&&mode!=='missing';
    const slope=mode==='opposed'&&one?-.45:mode==='grid'?0:.45;
    const hatch=(one&&mode!=='left'||two&&mode!=='right')&&
      (mode==='solid'||(y+x*slope+80)%4<1.2);
    if(frame||side||rail||hatch||mode==='blocked'&&x>=43&&x<=47)
      pixels[(height/2+j)*width+height+i]=0xff090909;
  }
  return {sheet:{width,height,pixels},level,point,line,front,rear,end,right};
}

describe('Built-in cabinets by a glazed bay',()=>{
  it('uses the door frame in either direction and cuts only the false continuation of the wall',()=>{
    for(const [angle,sign,scale] of [[0,1,1],[-.42,-1,1],[.32,1,1.1]] as const){
      const {sheet,level,point,front,rear,end,right}=fixture('',angle,sign,scale);
      if(sign===-1){
        level.doors![0]={a:level.doors![0].b,b:level.doors![0].a};
        level.structuralWalls![1]={a:front.b,b:front.a};
      }
      const before=structuredClone(level),result=bayCabinets(sheet,level)!;
      expect(result?.cabinets,String(angle)).toHaveLength(2);
      expect(level).toEqual(before);
      const [one,two]=result.cabinets;
      const expected=[point(-15,14),point(-15,40),point(-2,40),point(-2,14),
        point(29.4,1.4),point(29.4,28.4),point(41,28.4),point(41,1.4)];
      [...one,...two].forEach((p,i)=>{
        const q=expected[i];
        expect(Math.hypot((p.x-q.x)*20,(p.y-q.y)*4)).toBeLessThan(1.7);
      });
      expect(result.walls[1]).toEqual(sign===1?{a:right.b,b:front.b}:{a:front.b,b:right.b});
      expect(result.walls[2]).toBe(rear);
      expect(result.walls[3]).toBe(end);
      expect(result.walls.filter((l,i)=>l!==level.structuralWalls![i])).toHaveLength(1);
      expect(bayCabinets(sheet,{...level,structuralWalls:result.walls})).toBeUndefined();
    }
  });
  it('rejects absent hatching, conflicting slopes, filled shafts and missing or obstructed faces',()=>{
    for(const mode of ['left','right','grid','opposed','solid','missing','blocked']){
      const {sheet,level}=fixture(mode);
      expect(bayCabinets(sheet,level),mode).toBeUndefined();
    }
  });
  it('vetoes competing geometry, marked openings, existing fixtures and malformed inputs',()=>{
    const {sheet,level,point,line,front}=fixture();
    const cut=line(33,-5,33,40),q=[point(-14,20),point(-6,20),point(-6,28),point(-14,28)];
    const walls=level.structuralWalls!;
    for(const conflict of [{structuralWalls:[...walls,cut]},{structuralWalls:[...walls,front]},
      {structuralWalls:walls.slice(1)},{structuralWalls:walls.filter((_,i)=>i!==3)},
      {doors:[]},{sliders:[]},{sliders:[...level.sliders!,line(-8,53,140,53)]},
      {posts:[cut]},{slidingAccess:[cut]},{openings:[cut]},{basins:[q]},
      {wardrobes:[q]},{wardrobes:[[point(1,1)]]},{doors:[line(NaN,1,0,2)]}]){
      expect(bayCabinets(sheet,{...level,...conflict})).toBeUndefined();
    }
    expect(bayCabinets({...sheet,pixels:new Uint32Array()},level)).toBeUndefined();
  });
});
