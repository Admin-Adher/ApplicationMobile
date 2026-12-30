import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {insetWardrobes} from '../vercel-app/app/web/plan-reserve-workspace/volume-inset-wardrobe';

function fixture(mode='',angle=0,sign=1){
  const width=2000,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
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

function lined(mode='',mirror=false){
  const f=fixture('',mirror?Math.PI-.08:0,mirror?-1:1);
  const {level,sheet,line,point}=f;
  const prior=mode==='through',support=line(0,0,prior?65:55,0);
  const long=line(55,-44,55,195);
  level.structuralWalls=[support,line(6,19,prior?56:49,19),line(65,-44,65,195),...prior?[long]:[]];
  if(prior)level.posts=[{...line(55,175,65,175),square:true}];
  level.sliders=[line(-23,195,61,195)];
  level.sofas=[[point(51,28),point(51,75),point(25,75),point(25,28)]];
  if(mode==='blocked')level.passages=[line(49,109,66,109)];
  if(mode==='cut')level.openings=[line(54,12,54,24)];
  for(let i=-92;i<92;i++)for(let j=-69;j<205;j++){
    const c=mirror?-Math.cos(.08):1,s=mirror?Math.sin(.08):0;
    const x=(i+.5)*c+(j+.5)*s,y=(mirror?-1:1)*((j+.5)*c-(i+.5)*s);
    if(x<33)continue;
    const k=(150+j)*sheet.width+400+i;
    const bottom=y>=169&&y<=181,upper=y>=-36&&y<=-24;
    const post=x>=54&&x<=66&&(bottom||upper);
    if(post&&mode!=='missing'){
      const rim=x<=56||x>=64||Math.abs(y-(bottom?175:-30))>=4;
      sheet.pixels[k]=rim?0xff050505:mode==='empty'?0xffffffff:0xff808080;
      continue;
    }
    if(!prior&&y>1&&y<4&&x<37)sheet.pixels[k]=0xffffffff;
    const wall=Math.abs(x-55)<=1.6&&(y<=0&&y>=-24||prior&&y<=19||
      y>=19&&y<171&&!(mode==='gap'&&y>45&&y<76));
    if(wall||Math.abs(x-65)<1.1||mode==='paired'&&x>=35&&x<=55&&Math.abs(y-16.5)<.8)
      sheet.pixels[k]=0xff090909;
  }
  const local=(p:{x:number;y:number})=>{
    const i=p.x*20-400,j=p.y*4-150;
    return mirror?[-i*Math.cos(.08)+j*Math.sin(.08),j*Math.cos(.08)+i*Math.sin(.08)]:[i,j];
  };
  return {...f,support,long,local};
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
        expect(Math.hypot((p.x-q.x)*20,(p.y-q.y)*4)).toBeLessThan(1.6);
      }
      expect(level).toEqual(before);
      expect(insetWardrobes(sheet,{...level,structuralWalls:result.walls,wardrobes:result.wardrobes})).toBeUndefined();
    }
  });
  it.each([false,true])('follows the sofa wall to the column face without closing the setback, mirror %s',mirror=>{
    const {sheet,level,support,local}=lined('',mirror);
    const result=insetWardrobes(sheet,level)!;
    const [base,shoulder,,outer,side,upper]=result.walls;
    expect(base).toBe(support);
    expect(result.posts).toHaveLength(2);
    expect(result.posts!.every(p=>p.square)).toBe(true);
    expect(shoulder.b).toEqual(side.a);
    expect(local(shoulder.b)[0]).toBeCloseTo(55,0);
    expect(local(outer.a)[1]).toBeGreaterThan(3);
    expect(local(side.b)[1]).toBeGreaterThan(168);
    expect(local(side.b)[1]).toBeLessThan(172);
    expect(upper.a).toEqual(support.b);
    expect(local(upper.b)[1]).toBeLessThan(-23);
    expect(result.walls.some(l=>local(l.a)[1]===0&&Math.abs(local(l.b)[1]-19)<1&&local(l.a)[0]>40)).toBe(false);
  });
  it('stops at a separate printed backing instead of closing the corridor setback',()=>{
    const {sheet,level,local}=lined();
    for(let i=6;i<35;i++){
      sheet.pixels[154*sheet.width+400+i]=0xffffffff;
      sheet.pixels[156*sheet.width+400+i]=0xff090909;
    }
    const result=insetWardrobes(sheet,level)!;
    const outer=result.walls[3],back=result.walls.find(l=>l.b.x===outer.a.x&&l.b.y===outer.a.y)!;
    expect(back.b).toEqual(outer.a);
    expect(local(back.a)[0]).toBeCloseTo(local(result.walls[2].b)[0],5);
    expect(local(back.a)[1]).toBeGreaterThan(4.5);
    expect(local(back.b)[1]).toBeCloseTo(local(back.a)[1]);
  });
  it('joins an existing lining, without a second wall or an extension through the post',()=>{
    const {sheet,level,long,local}=lined('through');
    const result=insetWardrobes(sheet,level)!;
    expect(result.posts).toBeUndefined();
    expect(result.walls).not.toContain(long);
    const wall=result.walls.filter(l=>Math.abs(local(l.a)[0]-55)<1&&Math.abs(local(l.b)[0]-55)<1);
    expect(wall).toHaveLength(3);
    expect(wall[0].b).toEqual(wall[1].a);
    expect(wall[1].b).toEqual(wall[2].a);
    expect(local(wall[2].b)[1]).toBeCloseTo(170);
  });
  it('uses the centre of both shoulder faces without moving the cabinet or the door',()=>{
    const {sheet,level,local}=lined('paired');
    const result=insetWardrobes(sheet,level)!;
    const [,shoulder,,outer,side]=result.walls;
    expect(shoulder.a).toEqual(outer.b);
    expect(shoulder.b).toEqual(side.a);
    expect(local(shoulder.a)[1]).toBeCloseTo(18,0);
    expect(local(shoulder.b)[1]).toBeCloseTo(18,0);
    expect(result.wardrobes).toEqual(insetWardrobes(lined().sheet,level)!.wardrobes);
  });
  it('does not extend a lining through an opening, an ink gap or an unverified column',()=>{
    for(const mode of ['blocked','cut','gap','empty','missing']){
      const {sheet,level}=lined(mode);
      const result=insetWardrobes(sheet,level)!;
      expect(result.posts,mode).toBeUndefined();
      expect(result.walls,mode).toHaveLength(5);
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
