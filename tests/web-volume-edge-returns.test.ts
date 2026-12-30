import {describe,expect,it} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(broad:boolean,turn=0,omit=''){
  const width=1500,height=490,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const position=(x:number,y:number)=>{
    const u=[1,0,-1,0][turn],v=[0,1,0,-1][turn];
    return {x:241+u*x-v*y,y:232+v*x+u*y};
  };
  const p=(s:number,t:number)=>{
    const q=position(s,t);
    return {x:q.x*100/width,y:q.y*100/height};
  };
  const rect=(s:number,t:number,w:number,h:number)=>[p(s,t),p(s+w,t),p(s+w,t+h),p(s,t+h)];
  const line=(s:number,t:number,x:number,y:number)=>({a:p(s,t),b:p(x,y)});
  const room=rect(2,1,124,120);
  const walls=[line(0,.5,0,131)];
  if(broad&&omit!=='anchor')walls.push(line(128,.5,128,131));
  const level:VolumeLevel={id:'s',label:'S',width,height,pins:[],structuralWalls:omit==='free'?[]:walls,
    rooms:omit==='room'?[]:[{...p(58,51),kind:'room',label:'A',id:'a',polygon:room}],
    footprints:[rect(0,0,128,164)]};
  for(let i=0;i<height;i++)for(let j=0;j<390;j++){
    const u=[1,0,-1,0][turn],v=[0,1,0,-1][turn];
    const x=Math.floor((j+.5-241)*u+(i+.5-232)*v);
    const y=Math.floor((i+.5-232)*u-(j+.5-241)*v);
    if(x<0||x>=128)continue;
    const face=(y===0||y===1)&&!(omit==='gap'&&x>=61&&x<=66);
    const second=y===(broad?-27:11)&&omit!=='face'&&!(omit==='break'&&x>=55&&x<=65);
    const axis=broad&&y===-14&&(x%18<10||omit==='solid')&&omit!=='axis';
    const cap=!broad&&(x===0||x===127&&omit!=='cap')&&y>0&&y<=11;
    const track=!broad&&omit==='pane'&&y===6;
    if(face||second||axis||cap||track)pixels[i*width+j]=0xff333333;
  }
  return {sheet:{width,height,pixels},level,rect,line};
}

describe('Printed returns on the outer edge',()=>{
  it.each([0,1,2,3])('connects printed corners without changing the source after turn %s',turn=>{
    for(const broad of [true,false]){
      const {sheet,level,line}=drawing(broad,turn);
      const old=JSON.stringify(level);
      const out=auditVolume(sheet,level);
      expect(out.report.issues).toContainEqual({kind:'wall',status:'corrected',count:1});
      expect(out.report.remaining).toBe(0);
      expect(out.level.structuralWalls).toHaveLength(level.structuralWalls!.length+1);
      const wall=out.level.structuralWalls!.at(-1)!;
      const expected=line(0,.5,128,.5);
      for(const end of ['a','b'] as const){
        expect(wall[end].x).toBeCloseTo(expected[end].x,7);
        expect(wall[end].y).toBeCloseTo(expected[end].y,7);
      }
      expect(out.level.footprints).toBe(level.footprints);
      expect(JSON.stringify(level)).toBe(old);
      expect(auditVolume(sheet,out.level).report.repaired).toBe(0);
    }
  });
  it.each(['room','axis','solid','face','gap','anchor'])('keeps an ambiguous broad edge for review without %s',omit=>{
    const {sheet,level}=drawing(true,0,omit);
    const out=auditVolume(sheet,level);
    expect(out.level.structuralWalls).toBe(level.structuralWalls);
    if(omit!=='gap')expect(out.report.issues).toContainEqual({kind:'wall',status:'review',count:1});
  });
  it.each(['free','face','cap','gap','break','pane'])('rejects incomplete or glazed narrow bands (%s)',omit=>{
    const {sheet,level}=drawing(false,0,omit);
    expect(auditVolume(sheet,level).level.structuralWalls).toBe(level.structuralWalls);
  });
  it('protects openings, fixtures, rails, interior voids and review settings',()=>{
    const {sheet,level,line,rect}=drawing(true);
    for(const change of [{doors:[line(8,3,44,3)]},{sliders:[line(72,3,113,3)]},
      {rails:[line(64,-3,64,14)]},{stairs:[rect(11,2,30,30)]},{footprints:[...level.footprints!,rect(19,1,12,17)]}]){
      expect(auditVolume(sheet,{...level,...change}).level.structuralWalls).toBe(level.structuralWalls);
    }
    expect(auditVolume(sheet,level,{conservative:true}).level.structuralWalls).toBe(level.structuralWalls);
    expect(auditVolume(sheet,level,{watch:['wall']}).level.structuralWalls).toBe(level.structuralWalls);
  });
});

it('does not count a linked or edited room as the second face of a broad rim',()=>{
  const {sheet,level}=drawing(true);
  expect(auditVolume(sheet,level,{accessRooms:[]}).level.structuralWalls).toBe(level.structuralWalls);
  for(const flags of [{learned:true},{confirmed:true}] as const){
    const rooms=level.rooms.map(r=>({...r,...flags}));
    expect(auditVolume(sheet,{...level,rooms}).level.structuralWalls).toBe(level.structuralWalls);
  }
});
