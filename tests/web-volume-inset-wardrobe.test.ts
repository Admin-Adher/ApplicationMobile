import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {insetWardrobes} from '../vercel-app/app/web/plan-reserve-workspace/volume-inset-wardrobe';

function fixture(mode='',angle=0,sign=1){
  const width=2000,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(400+c*x-sign*s*y)*100/width,y:(150+s*x+sign*c*y)*100/height});
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  const support=line(0,0,66,0),lip=line(mode==='open'?35:6,19,58,19);
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    structuralWalls:[support,lip],doors:[line(-21,0,0,0)]};
  for(let i=-72;i<72;i++)for(let j=-72;j<72;j++){
    const x=(i+.5)*c+(j+.5)*s,y=sign*((j+.5)*c-(i+.5)*s);
    const frame=mode!=='rear'&&x>=0&&x<=66&&Math.abs(y)<1||x>=35&&x<=58&&Math.abs(y-19)<1;
    const side=y>=0&&y<20&&(Math.abs(x-6)<1||mode!=='missing'&&Math.abs(x-35)<1);
    const rail=x>=6&&x<=35&&(Math.abs(y-5)<1||Math.abs(y-19)<1||mode!=='rail'&&Math.abs(y-12)<1);
    const slope=mode==='vertical'?0:mode==='opposed'&&y<12?-1:1;
    const hatch=x>=6&&x<=35&&y>=5&&y<=19&&(mode==='solid'||mode!=='blank'&&(x+slope*y+50)%5<1.6);
    if(frame||side||rail||hatch||mode==='blocked'&&y>20&&y<25)pixels[(150+j)*width+400+i]=0xff090909;
  }
  return {sheet:{width,height,pixels},level,point,line,support,lip};
}

describe('Recessed wardrobes beside a doorway',()=>{
  it('faces the room, closes both returns and retains the actual opening and adjacent wall',()=>{
    for(const [mode,angle,sign] of [['',0,1],['open',.19,-1],['',-.42,1]] as const){
      const {sheet,level,point,support,lip}=fixture(mode,angle,sign);
      const before=structuredClone(level);
      const result=insetWardrobes(sheet,level)!;
      expect(result?.wardrobes,String(angle)).toHaveLength(1);
      const [a,b,c,d]=result.wardrobes[0];
      const [base,rest,near,far]=result.walls;
      expect(result.walls).toHaveLength(4);
      expect(base).toBe(support);
      expect(rest.b).toBe(lip.b);
      expect(rest.a).toEqual(far.b);
      for(const [p,q] of [[a,point(7,19)],[b,point(34,19)],[c,point(34,5)],[d,point(7,5)],
        [near.a,point(6,0)],[near.b,point(6,19)],[far.a,point(35,0)],[far.b,point(35,19)]]){
        expect(Math.hypot((p.x-q.x)*20,(p.y-q.y)*3)).toBeLessThan(1.6);
      }
      expect(level).toEqual(before);
      expect(insetWardrobes(sheet,{...level,structuralWalls:result.walls,wardrobes:result.wardrobes})).toBeUndefined();
    }
  });
  it('requires both returns, a rail, a consistent diagonal hatch and clear floor in front',()=>{
    for(const mode of ['blank','solid','vertical','opposed','missing','rail','blocked','rear']){
      const {sheet,level}=fixture(mode);
      expect(insetWardrobes(sheet,level),mode).toBeUndefined();
    }
  });
  it('rejects ambiguous supports, crossings, existing cabinets and invalid data',()=>{
    const {sheet,level,point,line,support,lip}=fixture();
    const cut=line(12,-5,12,23),q=[point(12,10),point(25,10),point(25,21),point(12,21)];
    for(const conflict of [{structuralWalls:[support,lip,cut]},{structuralWalls:[lip]},
      {structuralWalls:[support,lip,line(3,18,60,18)]},{structuralWalls:[support,line(-4,19,80,19)]},
      {doors:[]},{doors:[...level.doors!,cut]},{doors:[...level.doors!,line(0,0,-21,0)]},
      {slidingAccess:[cut]},{openings:[cut]},{posts:[cut]},
      {basins:[q]},{wardrobes:[q]},{doors:[line(0,NaN,5,0)]}]){
      expect(insetWardrobes(sheet,{...level,...conflict})).toBeUndefined();
    }
    expect(insetWardrobes({...sheet,pixels:new Uint32Array()},level)).toBeUndefined();
  });
});
