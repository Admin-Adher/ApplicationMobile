import {describe,expect,it} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(slot='band',sign=1,transpose=false,omit=''){
  const width=1800,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const position=(s:number,t:number)=>transpose?[117+s,217+t*sign]:[217+t*sign,117+s];
  const p=(s:number,t:number)=>{
    const [x,y]=position(s,t);
    return {x:x*100/width,y:y*100/height};
  };
  const rect=(a:number,b:number,c:number,d:number)=>[p(a,b),p(c,b),p(c,d),p(a,d)];
  const host=rect(-59,-142,262,118),hole=slot==='track'?rect(0,6,173,16):rect(0,26,173,54);
  const level:VolumeLevel={id:'s',label:'S',width,height,pins:[],structuralWalls:[{a:p(0,-95),b:p(221,-95)}],
    rooms:[{id:'r',label:'R',kind:'room',...p(85,-50),polygon:rect(omit==='jamb'?-26:0,-100,221,0)}],
    footprints:[host,hole]};
  for(let i=0;i<173;i++)for(let j=0;j<68;j++){
    const [u,v]=position(i+.5,j+.5);
    const stripe=j>=26&&j<(omit==='continuation'?54:60)&&omit!=='band';
    const track=[1,6,7,12,16,17].includes(j)&&omit!=='tracks';
    const ink=track||[24,25,54,55].includes(j);
    pixels[Math.floor(v)*width+Math.floor(u)]=ink?0xff222222:stripe?0xffa4c6ee:0xffffffff;
  }
  return {sheet:{width,height,pixels},level,host,hole,rect,p};
}

describe('False rectangular slots alongside a measured opening',()=>{
  it.each([['track',1,false],['track',-1,true],['band',-1,false],['band',1,true]] as const)(
    'restores only the isolated %s, handedness %s, transposed %s',(slot,sign,transpose)=>{
      const {sheet,level,host}=drawing(slot,sign,transpose);
      const old=JSON.stringify(level);
      const result=auditVolume(sheet,level);
      expect(result.level.footprints).toEqual([host]);
      expect(result.level.structuralWalls).toBe(level.structuralWalls);
      expect(result.report.issues).toEqual([{kind:'wall',status:'corrected',count:2}]);
      expect(result.report.remaining).toBe(0);
      expect(result.report.sites).toHaveLength(2);
      expect(auditVolume(sheet,result.level).report.repaired).toBe(0);
      expect(JSON.stringify(level)).toBe(old);
    });
  it.each(['continuation','tracks','band','jamb'])('keeps the original void without %s',missing=>{
    const {sheet,level}=drawing('band',1,false,missing);
    const result=auditVolume(sheet,level);
    expect(result.level.footprints).toBe(level.footprints);
    expect(result.report.issues).toEqual([{kind:'wall',status:'review',count:2}]);
  });
  it('preserves stairs, doors, walls, nested islands, detached outlines and requested reviews',()=>{
    const {sheet,level,hole,rect,p}=drawing();
    const cut={a:p(70,0),b:p(70,67)};
    for(const change of [{stairs:[rect(42,27,118,52)]},{doors:[cut]},{structuralWalls:[cut]},
      {footprints:[...level.footprints!,rect(42,30,118,40)]},{footprints:[hole]}]){
      const source={...level,...change};
      expect(auditVolume(sheet,source).level.footprints).toBe(source.footprints);
    }
    expect(auditVolume(sheet,level,{conservative:true}).level.footprints).toBe(level.footprints);
    expect(auditVolume(sheet,level,{watch:['wall']}).level.footprints).toBe(level.footprints);
  });
});

it('never fills a slot from an overlaid label or a user edit alone',()=>{
  const {sheet,level}=drawing();
  expect(auditVolume(sheet,level,{accessRooms:[]}).level.footprints).toBe(level.footprints);
  for(const flags of [{learned:true},{confirmed:true}] as const){
    const rooms=level.rooms.map(r=>({...r,...flags}));
    expect(auditVolume(sheet,{...level,rooms}).level.footprints).toBe(level.footprints);
  }
});
