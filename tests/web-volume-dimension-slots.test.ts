import {describe,expect,it} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import type {PlanAnalysis} from '../lib/copilot/plan-intelligence';

function fixture(turn=false,omit=''){
  const width=1400,height=460,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const orient=(x:number,y:number)=>turn?[395-y,x]:[x,y];
  const p=(s:number,t:number)=>{
    const [x,y]=orient(s,t);
    return {x:x*100/width,y:y*100/height};
  };
  const rect=(x:number,y:number,a:number,b:number)=>[p(x,y),p(a,y),p(a,b),p(x,b)];
  const line=(x:number,y:number,a:number,b:number)=>({a:p(x,y),b:p(a,b)});
  const host=rect(76,60,386,312),hole=rect(160,214,238,240);
  const level:VolumeLevel={id:'a',label:'A',width,height,pins:[],rooms:[
    {...p(259,190),id:'r',kind:'room',label:'Room',polygon:rect(160,104,311,omit==='boundary'?198:212)}],
    footprints:[host,hole],structuralWalls:omit==='wall'?[]:[line(155,246,341,246)]};
  const lines:PlanAnalysis['lines']=[];
  for(const x of [221,291]){
    const m=p(x,208);
    if(omit!=='label'||x===221)lines.push([m.x,m.y,'EQ']);
  }
  if(omit==='opening'){const label=p(189,224);lines.push([label.x,label.y,'VOID']);}
  for(let x=149;x<322;x++)for(let y=201;y<247;y++){
    const stroke=(y===212||y===213)&&(omit!=='gap'||x!==269);
    const cross=omit==='diagonal'&&x>=160&&x<=238&&Math.abs(y-214-(x-160)/3)<1;
    const [u,v]=orient(x+.5,y+.5);
    if(stroke||cross||omit!=='rim'&&y===240)pixels[Math.floor(v)*width+Math.floor(u)]=0xff333333;
  }
  return {sheet:{width,height,pixels},lines,level,host,line,rect,p};
}

describe('Equal-spacing dimension mistaken for a slab opening',()=>{
  it.each([false,true])('restores only the dimension cell, rotated %s',turn=>{
    const {sheet,lines,level,host}=fixture(turn);
    const original=JSON.stringify(level);
    const out=auditVolume(sheet,level,{lines});
    expect(out.level.footprints).toEqual([host]);
    expect(out.level.structuralWalls).toBe(level.structuralWalls);
    expect(out.report.issues).toEqual([{kind:'wall',status:'corrected',count:1}]);
    expect(JSON.stringify(level)).toBe(original);
    expect(auditVolume(sheet,out.level,{lines}).report.repaired).toBe(0);
  });
  it.each(['label','gap','rim','diagonal','wall','boundary','opening'])('keeps the original void for %s',reason=>{
    const {sheet,lines,level}=fixture(false,reason);
    expect(auditVolume(sheet,level,{lines}).level.footprints).toBe(level.footprints);
  });
  it('rechecks the corrected contour against the added floor and keeps unrelated alerts',()=>{
    const {sheet,lines,level,host,p,rect}=fixture();
    const local=level.rooms[0];
    const room={...local,...p(205,190),polygon:rect(165,120,278,238)};
    const separate={...local,...p(55,160),id:'unrelated',polygon:rect(30,130,67,180)};
    const v=auditVolume(sheet,{...level,rooms:[room,separate]},
      {lines,accessRooms:level.rooms,automatic:['wall','outline']});
    expect(v.level.footprints).toEqual([host]);
    expect(v.report.remaining).toBe(1);
    expect(v.report.repaired).toBe(2);
    expect(v.report.sites).toContainEqual({...p(205,190),kind:'outline',status:'corrected'});
    expect(v.report.sites).toContainEqual({...p(55,160),kind:'outline',status:'review'});
  });
  it('protects openings, stairs, nested rings and explicit review',()=>{
    const {sheet,lines,level,line,rect}=fixture();
    for(const delta of [{doors:[line(170,220,181,228)]},{rails:[line(180,198,181,240)]},
      {stairs:[rect(165,218,197,233)]},{footprints:[...level.footprints!,rect(188,220,198,231)]}]){
      const source={...level,...delta};
      expect(auditVolume(sheet,source,{lines}).level.footprints).toBe(source.footprints);
    }
    expect(auditVolume(sheet,level,{lines,watch:['wall']}).level.footprints).toBe(level.footprints);
    expect(auditVolume(sheet,level,{lines,conservative:true}).level.footprints).toBe(level.footprints);
  });
});
