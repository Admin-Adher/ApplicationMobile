import {describe,expect,it} from 'vitest';
import {cabinAccess} from '../vercel-app/app/web/plan-reserve-workspace/volume-cabin-access';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(scale=1.6,angle=.32,omit=''){
  const width=520,height=440,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle)*scale,s=Math.sin(angle)*scale;
  const x=(u:number,v:number)=>220+c*u-s*v,y=(u:number,v:number)=>180+s*u+c*v;
  const p=(u:number,v:number)=>({x:x(u,v)*100/width,y:y(u,v)*100/height});
  const line=(u:number,v:number,r:number,b:number)=>({a:p(u,v),b:p(r,b)});
  const rect=(u:number,v:number,r:number,b:number)=>[p(u,v),p(r,v),p(r,b),p(u,b)];
  const side=line(13,-35,13,65),upper=line(-25,-30,-25,-1),lower=line(-25,20,-25,64);
  const widthPct=2*scale*100/width;
  const level:VolumeLevel={id:'s',label:'Plan',width,height,rooms:[],pins:[],
    structuralWalls:[side,upper,lower,{...line(13,-3,-3,-3),widthPct}],
    fittings:[{kind:'vanitySingle',room:'',ring:[p(12,30),p(12,0),p(0,0),p(0,30)]},
      {kind:'wcBowl',room:'',ring:rect(13,48,0,39)},{kind:'shower',room:'',ring:rect(7,-4,-3,-16)}]};
  const dark=(u:number,v:number)=>{pixels[Math.floor(y(u,v))*width+Math.floor(x(u,v))]=0xff000000;};
  for(let i=0;i<=500;i++){
    const t=i/500,a=t*Math.PI/2;
    dark(-50+t*70,22);
    if(omit==='section')continue;
    for(const sign of [-1,1]){
      const base=sign<0?-1.5:31.3;
      if(!(sign<0&&omit==='upper'||sign>0&&omit==='lower'))dark(-18.45+14.85*Math.cos(a),base+sign*14.85*Math.sin(a));
      if(omit!=='leaf')dark(-18.45,base+sign*14.85*t);
      if(omit!=='return')dark(-25+6.55*t,base+.9*sign);
      dark(-3+16*t,base+.9*sign);
      dark(-18.45+15.45*t,base);
      if(omit==='solid')dark(-18.45+15.45*t,base+2*sign);
    }
  }
  return {sheet:{width,height,pixels},level,rect,line};
}

describe('Opposite cabin doors at a vanity',()=>{
  it.each([[1,.18],[1.6,.32],[2,-.25]])('keeps the aisle open at scale %i',(scale,angle)=>{
    const {sheet,level}=sample(scale,angle);
    const raw=JSON.stringify(level),out=cabinAccess(sheet,level);
    expect(out.doors).toHaveLength(2);
    expect(out.structuralWalls).toHaveLength(7);
    expect(out.structuralWalls!.slice(0,3)).toEqual(level.structuralWalls!.slice(0,3));
    for(const [i,door] of out.doors!.entries()){
      expect(out.structuralWalls![3+2*i].b).toBe(door.a);
      expect(out.structuralWalls![4+2*i].a).toBe(door.b);
    }
    expect(out.fittings).toBe(level.fittings);
    expect(JSON.stringify(level)).toBe(raw);
    expect(cabinAccess(sheet,out)).toBe(out);
  });
  it.each(['upper','lower','section','leaf','return','solid'])('rejects insufficient evidence (%s)',omit=>{
    const {sheet,level}=sample(1.6,.32,omit);
    expect(cabinAccess(sheet,level)).toBe(level);
  });
  it('respects protected spans and conflicting geometry',()=>{
    const {sheet,level,rect,line}=sample();
    const obstacle=line(-18,-2,-4,-2);
    for(const patch of [{slidingAccess:[obstacle]},{doors:[obstacle]},{serviceVoids:[rect(-10,30,-5,36)]},
      {structuralWalls:[...level.structuralWalls!,obstacle]},{fittings:level.fittings!.slice(0,2)}]){
      const input={...level,...patch};
      expect(cabinAccess(sheet,input)).toBe(input);
    }
  });
});
