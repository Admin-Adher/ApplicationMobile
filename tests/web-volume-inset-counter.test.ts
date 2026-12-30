import {describe,expect,it} from 'vitest';
import {alignedBasins,insetCounter} from '../vercel-app/app/web/plan-reserve-workspace/volume-inset-counter';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function bathroom(angle=0,mode='full'){
  const width=260,height=180,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(101+x*c-y*s)*100/width,y:(72+x*s+y*c)*100/height});
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  const sink=(x:number)=>[point(x-6,5.8),point(x+6,6.2),point(x+6,14.2),point(x-6,13.8)];
  for(let j=0;j<height;j++)for(let i=0;i<width;i++){
    const x=(i+.5-101)*c+(j+.5-72)*s,y=(j+.5-72)*c-(i+.5-101)*s;
    const support=Math.abs(y)<1.2||Math.abs(x)<1.2||(mode!=='end'&&Math.abs(x-52)<1.2);
    const rim=Math.abs(y-16)<.85&&mode!=='rim';
    const hatch=mode!=='plain'&&y>5&&y<15&&Math.abs((y+.4*x+42)%3.5-1.75)<.72;
    if(support||rim||hatch)pixels[j*width+i]=0xff151515;
  }
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    footprints:[[point(-8,-8),point(81,-8),point(81,50),point(-8,50)]],
    structuralWalls:[line(0,0,80,0),line(0,0,0,40),line(52,0,52,36)],
    doors:[mode==='door'?line(29,8,29,25):line(52,36,52,46)],
    basins:mode==='one'?[sink(16)]:[sink(16),sink(36)]};
  return {sheet:{width,height,pixels},level,point};
}

describe('Measured countertop in a recess',()=>{
  it.each([0,.27,-.55])('aligns the entire top and its pair in the wall frame, angle=%s',angle=>{
    const {sheet,level,point}=bathroom(angle),tops=insetCounter(sheet,level);
    expect(tops).toHaveLength(1);
    const [a,b,,d]=tops[0];
    expect(a.x).toBeCloseTo(point(0,0).x);
    expect(b.y).toBeCloseTo(point(52,0).y);
    expect(Math.hypot((d.x-a.x)*2.6,(d.y-a.y)*1.8)).toBeCloseTo(16,0);
    const aligned=alignedBasins(level.basins!,tops,sheet);
    for(const [i,[p,q,r]] of aligned.entries()){
      const m=point(16+i*20,10);
      expect((p.x+r.x)/2).toBeCloseTo(m.x);
      expect((p.y+r.y)/2).toBeCloseTo(m.y);
      expect((q.y-p.y)*(b.x-a.x)-(q.x-p.x)*(b.y-a.y)).toBeCloseTo(0);
    }
  });
  it.each(['end','rim','door','plain','one'])('rejects insufficient evidence or obstruction, %s',mode=>{
    const {sheet,level}=bathroom(0,mode);
    expect(insetCounter(sheet,level)).toEqual([]);
  });
});
