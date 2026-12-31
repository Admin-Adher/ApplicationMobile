import {describe,expect,it} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(angle=0,reverse=false,ink='pair'){
  const width=2000,height=320,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle),sign=reverse?-1:1;
  const point=(t:number,d:number)=>({x:(800+c*t-s*d*sign)*100/width,y:(160+s*t+c*d*sign)*100/height});
  const line=(t:number,d:number,x:number,y:number)=>({a:point(t,d),b:point(x,y)});
  const box=(t:number,d:number,x:number,y:number)=>[point(t,d),point(x,d),point(x,y),point(t,y)];
  for(let i=680;i<920;i++)for(let j=40;j<280;j++){
    const x=i+.5-800,y=j+.5-160,t=c*x+s*y,d=(c*y-s*x)*sign;
    const rail=Math.abs(d)<1.2&&Math.abs(t)<80;
    const cap=Math.abs(d-13)<1&&Math.abs(t)<7;
    const sides=Math.abs(Math.abs(t)-6)<1&&d>13&&d<80;
    const neck=ink==='single'?Math.abs(t)<1:ink==='solid'?Math.abs(t)<3:
      ink!=='none'&&Math.abs(Math.abs(t)-2)<.88;
    if(rail||cap||sides||neck&&d>0&&d<=13&&(ink!=='gap'||Math.abs(d-7)>1.5))
      pixels[j*width+i]=0xff000000;
  }
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    footprints:[box(-100,-40,100,100)],
    structuralWalls:[line(-6,13,6,13),line(-6,13,-6,80),line(6,80,6,13)],
    sliders:[{...line(-80,0,80,0),panels:4}]};
  return {sheet:{width,height,pixels},level,box,line};
}

describe('Short partition return at a glazed facade',()=>{
  for(const [angle,reverse] of [[0,false],[.4,true],[-.3,false]] as const){
    it('reaches the inner rail without crossing or changing it at angle '+angle,()=>{
      const {sheet,level,line}=drawing(angle,reverse);
      const before=structuredClone(level),result=auditVolume(sheet,level);
      expect(level).toEqual(before);
      const walls=result.level.structuralWalls!;
      expect(walls).toHaveLength(4);
      expect(walls.slice(0,3)).toEqual(level.structuralWalls);
      const expected=line(0,13,0,1.5);
      for(const end of ['a','b'] as const){
        const p=walls[3][end],q=expected[end];
        expect(Math.hypot((p.x-q.x)*sheet.width/100,(p.y-q.y)*sheet.height/100)).toBeLessThan(1);
      }
      expect(result.level.sliders).toEqual(level.sliders);
      expect(result.report.remaining).toBe(0);
      expect(auditVolume(sheet,result.level).level.structuralWalls).toEqual(walls);
    });
  }
  it('requires uninterrupted paired strokes and two existing sides',()=>{
    for(const ink of ['none','single','solid','gap']){
      const {level,sheet}=drawing(.2,false,ink);
      expect(auditVolume(sheet,level).level.structuralWalls).toEqual(level.structuralWalls);
    }
    const {level,sheet}=drawing();
    level.structuralWalls!.pop();
    expect(auditVolume(sheet,level).level.structuralWalls).toEqual(level.structuralWalls);
  });
  it('respects access, slab holes, fixtures and review settings',()=>{
    const {level,sheet,line,box}=drawing();
    const crossing=line(-8,7,8,7),obstacle=box(-3,6,3,8);
    for(const extra of [{doors:[crossing]},{passages:[crossing]},{halls:[crossing]},
      {consoles:[obstacle]},{footprints:[...level.footprints!,obstacle]}]){
      expect(auditVolume(sheet,{...level,...extra}).level.structuralWalls).toEqual(level.structuralWalls);
    }
    expect(auditVolume(sheet,level,{watch:['wall']}).level.structuralWalls).toEqual(level.structuralWalls);
    expect(auditVolume(sheet,level,{conservative:true}).level.structuralWalls).toEqual(level.structuralWalls);
  });
});
