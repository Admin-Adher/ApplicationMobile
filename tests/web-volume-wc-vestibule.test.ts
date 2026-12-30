import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {wcVestibule} from '../vercel-app/app/web/plan-reserve-workspace/volume-wc-vestibule';

function fixture(mode='',angle=0,sign=1){
  const width=2000,height=450,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(780+x*c-sign*y*s)/20,y:(190+x*s+sign*y*c)/4.5});
  const local=(p:{x:number;y:number})=>{
    const i=p.x*20-780,j=p.y*4.5-190;
    return [i*c+j*s,sign*(j*c-i*s)];
  };
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  const quad=(x:number,y:number,X:number,Y:number)=>[point(x,y),point(x,Y),point(X,Y),point(X,y)];
  const pair=mode==='double'||mode==='separate',axis=pair?27:33,stop=pair?46:32;
  const back=pair?-10:-6,low=pair?21:27,right=pair?70:75;
  const entry=line(0,0,20,0),front=line(axis+10,low,axis+28,low),slide=line(axis,stop,axis,stop+22);
  const cap=line(20,0,axis+(pair?-1:5),0),side=line(axis-1,pair?-13:-21,axis-1,pair?46:27);
  const top=line(axis-2,back,right+(pair?4:0),back-1);
  const lip=line(axis+2,low,axis+10,low),nub=line(axis-1,30,axis-1,32);
  const walls=[cap,side,top,lip];
  if(pair)walls.push(line(70,-12,70,141),line(75,-44,75,101),line(55,21,78,21),line(50,87,70,87),
    line(50,86,56,85),line(77,101,120,101),line(47,138,101,138));
  else walls.push(nub,line(20,-43,20,0),line(right,-43,right,93));
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],structuralWalls:walls,
    doors:[entry,front,...pair?[line(24,-35,24,-13),line(31,86,50,86)]:[]],slidingAccess:[slide],
    toilets:[quad(right,low-21,right-13,low-13)],basins:[quad(axis+3,low-22,axis+11,low-12)]};
  for(let i=-96;i<150;i++)for(let j=-116;j<164;j++){
    const x=(i+.5)*c+(j+.5)*s,y=sign*((j+.5)*c-(i+.5)*s);
    const horizontal=x>=axis-1&&x<=right&&Math.abs(y-back)<2;
    const vertical=Math.abs(x-axis)<3&&y>=back&&y<=stop;
    const leaf=mode!=='leaf'&&Math.abs(y+27)<1&&x> -2&&x<20;
    const theta=Math.atan2(y+27,20-x);
    const arc=mode!=='arc'&&theta>0&&theta<Math.PI/2&&
      [0,.785,1.57].some(a=>Math.abs(a-theta)<.31)&&Math.abs(Math.hypot(x-20,y+27)-22)<1;
    const post=mode!=='empty'&&x>=20&&x<=32&&y>=-38&&y<=-26;
    const solid=x>=21.9&&x<=30.1&&y>=-36.1&&y<=-27.9;
    const double=pair&&(Math.abs(y-87)<1.2&&x>=50&&x<75||
      x>=69&&x<=76&&(mode==='double'||x<71||x>74));
    if(horizontal||vertical||!pair&&(leaf||arc||post||Math.abs(x-20)<1&&y<0)||double)
      pixels[(190+j)*width+780+i]=post&&solid?0xff818181:0xff040404;
  }
  return {sheet:{width,height,pixels},level,local,point,line,entry,front,slide,nub,cap,side};
}

describe('WC off the vestibule',()=>{
  it.each([[0,1],[.14,1],[-.08,-1]])('repairs both ends and preserves the opening at %s / %s',(angle,sign)=>{
    const {sheet,level,local,entry,front,slide,nub,cap,side}=fixture('',angle,sign);
    const before=structuredClone(level);
    const result=wcVestibule(sheet,level)!;
    expect(result?.doors).toHaveLength(3);
    expect(result.doors.slice(0,2)).toEqual([entry,front]);
    expect(result.slidingAccess).toEqual([slide]);
    const upper=result.doors[2];
    expect(Math.abs(local(upper.a)[1]+27)).toBeLessThan(1.5);
    expect(Math.abs(local(upper.b)[1]+5)).toBeLessThan(1.5);
    for(const old of [nub,side,cap])expect(result.walls).not.toContain(old);
    const west=result.walls.filter(l=>l.b===slide.a);
    expect(west).toHaveLength(1);
    expect(local(west[0].a)[0]).toBeCloseTo(33);
    expect(local(west[0].a)[1]).toBeGreaterThan(-9);
    expect(local(result.walls.find(l=>l.a===entry.b)!.b)[0]).toBeCloseTo(33);
    expect(local(result.walls.find(l=>l.b===front.a)!.a)[0]).toBeCloseTo(33);
    expect(level).toEqual(before);
    expect(wcVestibule(sheet,{...level,...result,structuralWalls:result.walls})).toBeUndefined();
  });
  it('only caps the jamb at an inked square pillar',()=>{
    const {sheet,level}=fixture(),result=wcVestibule(sheet,level)!;
    expect(result.posts).toHaveLength(1);
    expect(result.posts![0].square).toBe(true);
    expect(wcVestibule(fixture('empty').sheet,level)?.posts).toHaveLength(0);
  });
  it('collapses only the common part of a double face, preserving both landings',()=>{
    const {sheet,level,local}=fixture('double');
    const result=wcVestibule(sheet,level)!;
    expect(result?.doors).toEqual(level.doors);
    const geometry=result.walls.map(l=>[...local(l.a),...local(l.b)].map(x=>Math.round(x)));
    expect(geometry).toContainEqual([73,-44,73,87]);
    expect(geometry).toContainEqual([70,87,70,138]);
    expect(geometry).toContainEqual([75,87,75,101]);
    expect(geometry).toContainEqual([75,101,120,101]);
    expect(wcVestibule(fixture('separate').sheet,level)).toBeUndefined();
  });
  it('rejects missing evidence, duplicate doorways, crossings and invalid input',()=>{
    const {sheet,level,line}=fixture();
    for(const mode of ['leaf','arc'])expect(wcVestibule(fixture(mode).sheet,level),mode).toBeUndefined();
    for(const bad of [{toilets:[]},{basins:[]},{slidingAccess:[]},{doors:[...level.doors!,level.doors![0]]},
      {openings:[line(13,-18,30,-18)]},{passages:[line(27,8,36,8)]},{rails:[line(0,NaN,1,1)]}]){
      expect(wcVestibule(sheet,{...level,...bad})).toBeUndefined();
    }
    expect(wcVestibule({...sheet,pixels:new Uint32Array()},level)).toBeUndefined();
  });
});
