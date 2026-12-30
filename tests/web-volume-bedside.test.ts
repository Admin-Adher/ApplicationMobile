import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {bedsideFurniture} from '../vercel-app/app/web/plan-reserve-workspace/volume-bedside';

function fixture(angle=0,sign=1,mode=''){
  const width=2000,height=480,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(780+x*c-sign*y*s)/20,y:(230+x*s+sign*y*c)/4.8});
  const local=(p:{x:number;y:number})=>{
    const i=p.x*20-780,j=p.y*4.8-230;
    return [i*c+j*s,sign*(j*c-i*s)];
  };
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  const quad=(x:number,y:number,X:number,Y:number)=>[point(x,y),point(x,Y),point(X,Y),point(X,y)];
  const beds=[quad(0,-20,43,20)];
  if(mode==='twins')beds.push(quad(0,39,43,79));
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],beds,
    structuralWalls:[line(-3,-90,-3,90),line(90,-85,90,90)]};
  for(let i=-155;i<156;i++)for(let j=-155;j<156;j++){
    const x=(i+.5)*c+(j+.5)*s,y=sign*((j+.5)*c-(i+.5)*s);
    const hatch=Math.abs(x-y-Math.round((x-y)/7)*7)<.84;
    const rect=(l:number,r:number,a:number,b:number)=>{
      if(x<l-.6||x>r+.6||y<a-.6||y>b+.6)return false;
      const edges=Math.min(Math.abs(x-l),Math.abs(y-a),Math.abs(y-b))<.7||
        mode!=='open'&&Math.abs(x-r)<.7;
      return edges||mode!=='outline'&&hatch;
    };
    const tables=mode==='twins'?rect(-1,8,23,36):rect(-1,8,-49,-23)||rect(-1,8,23,39);
    if(tables||rect(77,87,-42,50))pixels[(230+j)*width+780+i]=0xff333333;
  }
  return {sheet:{width,height,pixels},level,local,point,line,quad};
}

describe('furniture at the bed head and on the facing wall',()=>{
  it.each([[0,1],[.22,-1],[-.41,1],[Math.PI/2,-1]])('reads both unequal tables and one cabinet at %s / %s',(angle,sign)=>{
    const {sheet,level,local}=fixture(angle,sign);
    const before=structuredClone(level);
    const {nightstands,consoles}=bedsideFurniture(sheet,level);
    expect(level).toEqual(before);
    expect(nightstands).toHaveLength(2);
    expect(consoles).toHaveLength(1);
    const [left,right]=nightstands.map(q=>q.map(local));
    expect(left[0][0]).toBeCloseTo(0);
    expect(right[1][0]).toBeCloseTo(0);
    expect(Math.abs(left[2][1]+49)).toBeLessThan(2);
    expect(Math.abs(right[2][1]-39)).toBeLessThan(2);
    const [a,b,e,f]=consoles[0].map(local);
    expect(a[0]).toBeCloseTo(b[0]);
    expect(e[0]).toBeCloseTo(f[0]);
    expect(Math.abs(a[0]-87)).toBeLessThan(2);
    expect(Math.abs(e[0]-77)).toBeLessThan(2);
    expect(Math.abs(a[1]+42)).toBeLessThan(2);
    expect(Math.abs(e[1]-50)).toBeLessThan(2);
  });
  it('only adds a shared nightstand once, and does not mirror it into the empty spaces',()=>{
    const {level,sheet}=fixture(0,1,'twins');
    const result=bedsideFurniture(sheet,level);
    expect(result.nightstands).toHaveLength(1);
    expect(result.consoles).toHaveLength(1);
  });
  it('keeps the measured cabinet face while stopping the rear short of a wall end',()=>{
    const {sheet,level,line,local}=fixture();
    level.structuralWalls!.push(line(94,8,86,8));
    const [box]=bedsideFurniture(sheet,level).consoles;
    expect(local(box[0])[0]).toBeLessThan(86);
    expect(Math.abs(local(box[2])[0]-77)).toBeLessThan(2);
  });
  it('does not occupy an opening, a sofa or a crossing wall',()=>{
    const {sheet,level,line,quad}=fixture();
    level.doors=[line(0,25,0,45)];
    level.sofas=[quad(0,-58,30,-32)];
    level.structuralWalls!.push(line(92,8,67,8));
    expect(bedsideFurniture(sheet,level)).toEqual({nightstands:[],consoles:[]});
  });
  it('needs internal marks as well as an outline, and ignores invalid input',()=>{
    const {sheet,level}=fixture(0,1,'outline');
    const none={nightstands:[],consoles:[]};
    expect(bedsideFurniture(sheet,level)).toEqual(none);
    expect(bedsideFurniture({...sheet,width:1200},level)).toEqual(none);
    expect(bedsideFurniture(sheet,{...level,beds:Array(65).fill(level.beds![0])})).toEqual(none);
    expect(bedsideFurniture(sheet,{...level,beds:[[]]})).toEqual(none);
    sheet.pixels.fill(0xffffffff);
    expect(bedsideFurniture(sheet,level)).toEqual(none);
  });
});
