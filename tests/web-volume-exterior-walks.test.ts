import {describe,expect,it} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import {prepareVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import type {PlanAnalysis} from '../lib/copilot/plan-intelligence';

function drawing(omit='',rotate=false){
  const width=1600,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const orient=(x:number,y:number)=>rotate?[450-y,x]:[x,y];
  const p=(x:number,y:number)=>{
    const [u,v]=orient(x,y);
    return {x:u*100/width,y:v*100/height};
  };
  const rect=(x:number,y:number,a:number,b:number)=>[p(x,y),p(a,y),p(a,b),p(x,b)];
  const line=(x:number,y:number,a:number,b:number)=>({a:p(x,y),b:p(a,b)});
  const walls=[line(114,104,312,104),line(114,276,312,276),line(114,104,114,276),line(312,99,312,281)];
  const rim=line(335.5,80,335.5,300);
  const level:VolumeLevel={id:'a',label:'A',width,height,pins:[],rooms:[],
    footprints:[[p(90,80),p(220,80),p(336,80),p(336,300),p(90,300)]],structuralWalls:[...walls,rim]};
  const lines:PlanAnalysis['lines']=[];
  function spot(x:number,y:number,value:string){
    const t=p(x,y);
    lines.push([t.x,t.y,value]);
  }
  for(const x of [154,274])for(const y of [145,245])spot(x,y,'+1.470');
  spot(210,287,'+1.420');
  if(omit!=='marker')spot(omit==='same side'?250:102,omit==='same side'?286:190,
    omit==='conflict'?'+1.450':'+1,420');
  for(let x=90;x<336;x++)for(let y=80;y<300;y++){
    const wall=omit!=='facade'&&((x>=114&&x<=312&&(Math.abs(y-104)<=3||Math.abs(y-276)<=3))||
      (y>=104&&y<=276&&(Math.abs(x-114)<=3||Math.abs(x-312)<=3)));
    const side=x>=334&&!(omit==='gap'&&y>148&&y<160)||omit==='wide'&&x>=330||omit==='double'&&x===328;
    if(wall||side||y<82||y>=298||(x===90&&omit!=='witness')){
      const [u,v]=orient(x+.5,y+.5);
      pixels[Math.floor(v)*width+Math.floor(u)]=0xff222222;
    }
  }
  return {sheet:{width,height,pixels},level,lines,walls,rect,line};
}

describe('An exterior walk with a separate printed level',()=>{
  it.each([false,true])('retains the facade and renders a flat finish, rotated %s',turn=>{
    const {sheet,level,lines,walls}=drawing('',turn);
    const before=JSON.stringify(level);
    const result=auditVolume(sheet,level,{lines});
    expect(result.report.remaining).toBe(0);
    expect(result.level.structuralWalls).toEqual(walls);
    expect(result.level.footprints).toBe(level.footprints);
    expect(result.level.walkways).toHaveLength(4);
    expect(result.level.decks).toBeUndefined();
    expect(result.level.rails).toBeUndefined();
    expect(prepareVolumes([result.level],'a')[0].walkways).toHaveLength(4);
    expect(JSON.stringify(level)).toBe(before);
    const repeated=auditVolume(sheet,result.level,{lines});
    expect(repeated.report.remaining).toBe(0);
    expect(repeated.report.repaired).toBe(0);
    expect(auditVolume(sheet,result.level,{lines:[]}).report.remaining).toBeGreaterThan(0);
  });
  it.each(['marker','conflict','same side','gap','wide','double','facade','witness'])(
    'preserves the original wall and review points for %s',missing=>{
      const {sheet,level,lines}=drawing(missing);
      const result=auditVolume(sheet,level,{lines});
      expect(result.level.structuralWalls).toBe(level.structuralWalls);
      expect(result.level.walkways).toBeUndefined();
      expect(result.report.remaining).toBeGreaterThanOrEqual(3);
    });
  it('does not trust an attached finish, cross a void or touch an opening',()=>{
    const {sheet,level,lines,line,rect}=drawing();
    for(const override of [{footprints:[...level.footprints!,rect(315,120,329,139)]},
      {doors:[line(320,149,325,176)]},{rails:[line(326,155,326,222)]},{stairs:[rect(315,120,329,139)]}]){
      expect(auditVolume(sheet,{...level,...override},{lines}).level.walkways).toBeUndefined();
    }
    const provided={...level,walkways:[rect(90,80,336,104)]};
    expect(auditVolume(sheet,provided).report.remaining).toBe(3);
    expect(auditVolume(sheet,level,{lines,conservative:true}).report.remaining).toBe(3);
    expect(auditVolume(sheet,level,{lines,watch:['wall']}).report.remaining).toBe(3);
  });
});
