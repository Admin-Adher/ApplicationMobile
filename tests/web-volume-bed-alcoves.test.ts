import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {bedAlcoves} from '../vercel-app/app/web/plan-reserve-workspace/volume-bed-alcoves';

function suite(mirror=1){
  const width=800,height=600,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(400.5-mirror*x)/8,y:(180.5+y)/6});
  const rect=(l:number,t:number,r:number,b:number)=>[p(l,t),p(l,b),p(r,b),p(r,t)];
  const line=(x:number,y:number,r:number,b:number)=>({a:p(x,y),b:p(r,b)});
  const fill=(x:number,y:number,r:number,b:number,color=0xff000000)=>{
    for(let i=x;i<=r;i++)for(let j=y;j<=b;j++)pixels[(180+j)*width+400-mirror*i]=color;
  };
  fill(74,16,75,52);fill(80,24,81,45);fill(76,15,85,15);fill(76,47,85,48);
  fill(75,150,75,187);fill(76,149,86,149);fill(76,187,85,187);fill(85,188,85,195);
  fill(3,53,52,53);fill(53,35,53,52);fill(3,50,48,50);
  fill(7,62,11,66);fill(7,123,11,127);fill(13,131,13,182,0xffbbbbbb);
  fill(79,157,83,161,0xff898989);
  const base:VolumeLevel={id:'suite',width,height,label:'',rooms:[],pins:[],
    footprints:[rect(-50,-95,120,255)],
    openings:[{...line(0,-6.5,0,6.5),casement:true,deepReveal:true}],
    sliders:[{...line(84,200,5,200),panels:3}],
    structuralWalls:[line(88,-55,88,195),line(76,149,76,188),line(88,200,84,200),
      line(5,200,-6,200),{...line(-1.9,15,-1.9,225),widthPct:7.4/8},line(109,96,88,96)],
    nightstands:[rect(5,60,13,70),rect(5,120,13,130)],beds:[rect(6,75,48,114)],
    consoles:[rect(74,54,83,140)]};
  return {sheet:{pixels,width,height},p,base,fill};
}
describe('Stepped sleeping alcove',()=>{
  for(const sign of [-1,1])it('fits and joins the casework, handedness '+sign,()=>{
    const {base,sheet,p}=suite(sign),out=bedAlcoves(sheet,base);
    expect(out.wardrobes).toHaveLength(3);
    expect(out.wardrobes![0][1]).toEqual(out.wardrobes![1][0]);
    expect(out.consoles).toHaveLength(2);
    const checkPoint=(actual:ReturnType<typeof p>,expected:ReturnType<typeof p>)=>{
      expect(actual.x).toBeCloseTo(expected.x,10);
      expect(actual.y).toBeCloseTo(expected.y,10);
    };
    expect(out.consoles![0]).toHaveLength(4);
    [p(85.1,52.8),p(85.1,149),p(74.2,149),p(74.2,52.8)].forEach((v,i)=>checkPoint(out.consoles![0][i],v));
    expect(out.bedsideLights).toHaveLength(2);
    checkPoint(out.bedsideShelves![0][1],p(13,185.55));
    const lining=out.headboardBackings![0];
    checkPoint(lining[0],p(1.8,55.2));
    checkPoint(lining[2],p(3.55,185.55));
    for(const [ring,inset] of [[out.beds![0],.001],[out.nightstands![0],.002],
      [out.nightstands![1],.002],[out.bedsideShelves![0].slice().reverse(),.002]] as const){
      for(const i of [0,1]){
        const edge=ring[i].x*(1-inset)+ring[3-i].x*inset;
        expect(edge).toBeCloseTo(lining[2].x,10);
        expect(ring[i].y).toBeGreaterThanOrEqual(lining[0].y);
        expect(ring[i].y).toBeLessThanOrEqual(lining[2].y);
      }
    }
    expect(out.serviceVoids).toHaveLength(5);
    expect(out.serviceVoids![3][2]).toEqual(out.serviceVoids![4][3]);
    expect(out.posts![0].square).toBe(true);
    expect(out.structuralWalls).toContainEqual(base.structuralWalls![5]);
    expect(out.structuralWalls!.some(q=>q.a.x===out.sliders![0].a.x&&q.a.y===out.sliders![0].a.y)).toBe(true);
    expect(bedAlcoves(sheet,out)).toBe(out);
    expect(base.wardrobes).toBeUndefined();
  });
  it('requires both lamp marks, the toe of the void and a clear wall run',()=>{
    for(const [x,y,r,b] of [[6,121,12,128],[85,188,85,195],[80,24,81,45]]){
      const {sheet,base,fill}=suite();
      fill(x,y,r,b,0xffffffff);
      expect(bedAlcoves(sheet,base)).toBe(base);
    }
    const {base,sheet,p}=suite();
    base.doors=[{a:p(76,169),b:p(76,184)}];
    expect(bedAlcoves(sheet,base)).toBe(base);
  });
});
