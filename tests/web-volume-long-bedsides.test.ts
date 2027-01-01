import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {bedsideUnits} from '../vercel-app/app/web/plan-reserve-workspace/volume-bedside-mesh';
import {longBedsides} from '../vercel-app/app/web/plan-reserve-workspace/volume-long-bedsides';
import {applyShapeAdditions,evaluateShapes} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-evaluation';
import {shapeExamples,shapeMatcher} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-signatures';

function drawing(angle=0,reflection=1,shade=63,skip='',end=78){
  const width=430,height=361,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const p=(x:number,y:number)=>({x:(182+c*x-s*y*reflection)*100/width,y:(181+s*x+c*y*reflection)*100/height});
  const rect=(x:number,y:number,a:number,b:number)=>[p(x,y),p(x,b),p(a,b),p(a,y)];
  const line=(x:number,y:number,a:number,b:number,ink=84)=>{
    for(let i=0;i<=600;i++){
      const pt=p(x+i*(a-x)/600,y+i*(b-y)/600);
      pixels[Math.floor(pt.x*width/100)+width*Math.floor(pt.y*height/100)]=0xffffffff-ink*0x10101;
    }
  };
  if(skip!=='front')line(14,0,14,end);
  if(skip!=='cap')line(0,end,skip==='cross'?37:14,end);
  line(0,0,14,0);line(0,0,0,end);
  for(let y=22;y<end-6;y+=10)line(2,y+7,11,y-11,shade);
  line(3,8,11,8,202);line(7,4,7,12,202);
  const level={id:'mock',label:'',width,height,pins:[],rooms:[],stairs:[],stairRuns:[],
    footprints:[rect(-34,-134,135,130)],beds:[rect(1,-64,70,-3)],
    nightstands:[rect(0,0,14,18),rect(0,-83,14,-67)],bedsideLights:[rect(2,3,12,13),rect(2,-80,12,-70)],
    rugs:[rect(16,0,69,end)],structuralWalls:[]} as VolumeLevel;
  return {sheet:{width,height,pixels},level,rect,p};
}

describe('long bedside recognition',()=>{
  it.each([[0,1,78],[.31,-1,66],[-.76,1,81],[1.57,-1,60]])('measures a closed top at angle %s',(angle,sign,end)=>{
    const {sheet,level}=drawing(angle,sign,66,'',end),snapshot=JSON.stringify(level);
    const out=longBedsides(sheet,level);
    expect(out.bedsideShelves).toHaveLength(1);
    const [a,b]=out.bedsideShelves![0];
    expect(Math.abs(Math.hypot((a.x-b.x)*sheet.width,(a.y-b.y)*sheet.height)/100-end)).toBeLessThan(1.2);
    expect(out.nightstands![1]).toBe(level.nightstands![1]);
    expect(out.bedsideLights).toBe(level.bedsideLights);
    expect(out.beds).toBe(level.beds);
    const units=bedsideUnits(out.nightstands!,out.bedsideShelves);
    expect(units[0].drawer).toBeLessThan(.2);
    expect(units[1].span).toBe(1);
    expect(longBedsides(sheet,out)).toBe(out);
    expect(JSON.stringify(level)).toBe(snapshot);
    const samples=shapeExamples(sheet,out).filter(t=>t.sample.kind==='nightstands');
    expect(samples[0].quad).toBe(out.bedsideShelves![0]);
    expect(samples[0].sample.values).toHaveLength(24);
  });
  it.each(['cross','cap','front','no hatch','door','occupied','second light','lamp','other bed','existing'])('rejects %s',reason=>{
    const {sheet,level,p,rect}=drawing(0,1,reason==='no hatch'?0:63,reason);
    if(reason==='door')level.doors=[{a:p(-5,48),b:p(21,48)}];
    if(reason==='occupied')level.consoles=[rect(0,48,13,70)];
    if(reason==='second light')level.bedsideLights!.push(rect(3,2,9,10));
    if(reason==='lamp')level.bedsideLights=[];
    if(reason==='other bed')level.beds!.push(rect(1,-64,70,-3));
    if(reason==='existing')level.bedsideShelves=[rect(14,0,0,45)];
    expect(longBedsides(sheet,level,()=>true)).toBe(level);
  });
  it('recognises variable run lengths but rejects short and competing shapes',()=>{
    const signature=(w:number,h:number)=>[w,h,...Array<number>(22).fill(80)];
    const sample={kind:'nightstands' as const,values:signature(100,148)};
    const target=signature(96,184);
    const local=shapeMatcher([sample]);
    expect(local.matches('nightstands',target)).toBe(true);
    expect(local.matches('nightstands',signature(96,112))).toBe(false);
    expect(local.matches('nightstands',signature(128,184))).toBe(false);
    expect(local.matches('nightstands',signature(96,200))).toBe(false);
    expect(shapeMatcher([sample,{kind:'consoles',values:target}]).matches('nightstands',target)).toBe(false);
  });
  it('uses the full reviewed shape on a second faint drawing, without duplicating a cabinet',()=>{
    const first=drawing(),second=drawing(0,-1,26);
    const measured=longBedsides(first.sheet,first.level);
    const sample=shapeExamples(first.sheet,measured).find(t=>t.sample.kind==='nightstands')!.sample;
    const {sheet,level}=second;
    expect(longBedsides(sheet,level)).toBe(level);
    const input={sheet,level,rooms:[],training:[sample],locked:false};
    expect(evaluateShapes({...input,locked:true}).added).toHaveLength(0);
    expect(evaluateShapes({...input,training:[]}).added).toHaveLength(0);
    const {added}=evaluateShapes(input);
    expect(added).toHaveLength(1);
    const copy={...level};applyShapeAdditions(copy,added);
    expect(copy.nightstands).toHaveLength(2);
    expect(copy.bedsideShelves).toHaveLength(1);
    expect(level.bedsideShelves).toBeUndefined();
    expect(evaluateShapes({...input,level:copy}).added).toHaveLength(0);
  });
});
