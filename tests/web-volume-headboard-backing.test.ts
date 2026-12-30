import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {headboardBacking} from '../vercel-app/app/web/plan-reserve-workspace/volume-headboard-backing';

function drawing(angle=0,mode='',mirror=1){
  const width=2000,height=310,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(225.5+x*c-mirror*y*s)*100/width,y:(135.5+x*s+mirror*y*c)*100/height});
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const box=(x:number,y:number,u:number,v:number)=>[point(x,y),point(u,y),point(u,v),point(x,v)];
  const deep=mode==='boundary'||mode==='remote'||mode==='no outer';
  const panel=mode==='twins';
  const distance=deep?13:6;
  const edge=mode==='remote'?32:deep?distance:26;
  const main=line(-75,distance,75,distance);
  const beds=panel?[box(-46,0,-13,-42),box(13,0,46,-42)]:[box(-20,0,20,-42)];
  const nightstands=panel?[box(-10,0,10,-8)]:[box(-41,0,-23,-9),box(24,0,37,-9)];
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],beds,nightstands,
    structuralWalls:[main],footprints:[box(-98,-88,98,edge)]};
  for(let i=-99;i<=99;i++)for(let j=-99;j<=99;j++){
    const x=i*c+j*s,y=(j*c-i*s)*mirror;
    const stock=y>=.2&&y<=(deep?4.7:7);
    const wall=mode!=='no outer'&&Math.abs(y-distance)<1.5;
    const gap=mode==='break'&&x>=-4&&x<=4;
    if(mode==='solid'||(!gap&&(stock||wall)))pixels[(135+j)*width+225+i]=0xff2b2b2b;
  }
  return {sheet:{width,height,pixels},level,main,point,line,box,beds,nightstands};
}

describe('Measured support for a bed and its bedside tables',()=>{
  it.each([0,.27,-.55,Math.PI/2,Math.PI])('preserves both rear corners, including on a rotated wing at %s radians',angle=>{
    for(const mirror of [1,-1]){
      const {sheet,level,point}=drawing(angle,'',mirror);
      const original=JSON.stringify(level);
      const panels=headboardBacking(sheet,level);
      expect(panels).toHaveLength(1);
      const expected=[point(-41,0),point(37,0),point(37,6),point(-41,6)];
      panels[0].forEach((p,i)=>{
        expect(p.x).toBeCloseTo(expected[i].x,8);
        expect(p.y).toBeCloseTo(expected[i].y,8);
      });
      expect(JSON.stringify(level)).toBe(original);
      expect(headboardBacking(sheet,level)).toEqual(panels);
    }
  });
  it('joins twin beds with a shared table once in either input order',()=>{
    const {sheet,level,beds,point}=drawing(.28,'twins');
    for(const order of [beds,beds.slice().reverse()]){
      const panels=headboardBacking(sheet,{...level,beds:order});
      expect(panels).toHaveLength(1);
      expect(panels[0][0].x).toBeCloseTo(point(-46,0).x,8);
      expect(panels[0][1].y).toBeCloseTo(point(46,0).y,8);
    }
  });
  it('uses the nearer wall and follows the slope of its endpoints',()=>{
    const {sheet,level,line,point}=drawing(.19);
    const panels=headboardBacking(sheet,{...level,structuralWalls:[line(-75,12,75,12),line(50,7,-50,5)]});
    expect(panels).toHaveLength(1);
    expect(panels[0][2].y).toBeCloseTo(point(37,6.74).y,7);
    expect(panels[0][3].y).toBeCloseTo(point(-41,5.18).y,7);
  });
  it('permits a deep backing only with two printed strokes on an exterior wall',()=>{
    const {sheet,level}=drawing(.27,'boundary');
    expect(headboardBacking(sheet,level)).toHaveLength(1);
    for(const mode of ['remote','no outer','break','solid']){
      const test=drawing(0,mode);
      expect(headboardBacking(test.sheet,test.level)).toEqual([]);
    }
    sheet.pixels.fill(0xffffffff);
    expect(headboardBacking(sheet,level)).toEqual([]);
  });
  it('requires a corroborating post when the wall stops behind the end table',()=>{
    const {sheet,level,line}=drawing();
    const short={...level,structuralWalls:[line(-31,6,76,6)]};
    expect(headboardBacking(sheet,short)).toEqual([]);
    expect(headboardBacking(sheet,{...short,posts:[line(-36,6,-36,16)]})).toHaveLength(1);
    expect(headboardBacking(sheet,{...short,posts:[line(-36,2,-36,16)]})).toEqual([]);
  });
  it.each([0,.31,-.42])('continues behind an adjoining sofa without moving the upholstery at %s radians',angle=>{
    const {sheet,level,line,box,point}=drawing(angle);
    const sofa=box(41,-1,84,-28);
    const withSeat={...level,structuralWalls:[line(-75,6,92,6)],sofas:[sofa]};
    const original=JSON.stringify(withSeat);
    const [panel]=headboardBacking(sheet,withSeat);
    expect(panel[1].x).toBeCloseTo(point(84,0).x,8);
    expect(panel[1].y).toBeCloseTo(point(84,0).y,8);
    expect(JSON.stringify(withSeat)).toBe(original);
    const before=headboardBacking(sheet,level);
    for(const patch of [{slidingAccess:[line(52,6,73,6)]},{doors:[line(72,0,72,8)]},
      {structuralWalls:level.structuralWalls},{sofas:[box(41,-6,84,-33)]},
      {sofas:[box(48,0,89,-27)]},{sofas:[sofa,sofa]}]){
      const preserved=headboardBacking(sheet,{...withSeat,...patch});
      expect(preserved).toHaveLength(1);
      for(const [i,p] of preserved[0].entries()){
        expect(p.x).toBeCloseTo(before[0][i].x,8);
        expect(p.y).toBeCloseTo(before[0][i].y,8);
      }
    }
    if(!angle){
      for(let j=0;j<15;j++)sheet.pixels.fill(0xffffffff,(135+j)*sheet.width+282,(135+j)*sheet.width+296);
      expect(headboardBacking(sheet,withSeat)).toEqual(before);
    }
  });
  it('keeps apertures, crossing walls, holes, furniture and the stair clear',()=>{
    const {sheet,level,main,line,box}=drawing(.25);
    const crossing=line(0,-15,0,20),opening=line(21,6,35,6);
    for(const patch of [{sliders:[opening]},{openings:[opening]},{doors:[opening]},
      {sideAccess:[opening]},{passages:[crossing]},{slidingAccess:[crossing]},{thresholds:[opening]},
      {stairs:[box(22,-12,28,13)]},{wardrobes:[box(-30,2,-20,19)]},
      {structuralWalls:[main,crossing]},{footprints:[...level.footprints!,box(-4,1,7,5)]},
      {beds:[]},{nightstands:[]},{nightstands:[box(-48,0,-37,-10)]},
      {nightstands:[box(-34,3,-23,-6)]},{structuralWalls:[]},{footprints:[]}]){
      expect(headboardBacking(sheet,{...level,...patch})).toEqual([]);
    }
    expect(headboardBacking({...sheet,width:0},level)).toEqual([]);
  });
});
