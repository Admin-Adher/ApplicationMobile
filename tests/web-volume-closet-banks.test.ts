import {describe,expect,it} from 'vitest';
import {fitServiceSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(turn=0){
  const point=(u:number,v:number)=>{
    for(let i=0;i<turn;i++)[u,v]=[-v,u];
    return {x:(200+u)/4,y:(200+v)/4};
  };
  const rect=(l:number,t:number,r:number,b:number)=>[point(l,t),point(r,t),point(r,b),point(l,b)];
  const line=(u:number,v:number,x:number,y:number)=>({a:point(u,v),b:point(x,y)});
  const item=(l:number,r:number,d:number)=>['closetBay',rect(l,0,r,d).map(p=>[p.x,p.y])];
  const host=line(-8,-1,100,-1),divider=line(48,-6,48,32),front=line(0,30,48,30);
  const end=line(48,32,96,32);
  const level:VolumeLevel={id:'a',label:'Floor',width:400,height:400,pins:[],footprints:[rect(-40,-20,130,100)],
    rooms:[{kind:'room',label:'Dressing',id:'d',polygon:rect(.5,.4,95,80),...point(40,50)}],
    structuralWalls:[host,divider,front,end]};
  const packet={version:1,width:400,height:400,items:[item(48,96,32),item(0,48,30)]};
  return {point,rect,line,item,level,packet,host,divider,front,end};
}

describe('Complete closet rows',()=>{
  it.each([0,1,2,3])('retains the wall and the part of a return behind it at rotation %d',turn=>{
    const {level,packet,host,divider,point,line}=sample(turn);
    const result=fitServiceSymbols(level,packet);
    expect(result.fittings?.map(f=>f.kind)).toEqual(['closetBay','closetBay']);
    expect(result.structuralWalls).toEqual([host,line(48,-6,48,-1)]);
    expect(level.structuralWalls?.[1]).toEqual(divider);
    const [a,b]=result.fittings!;
    const gap=Math.hypot(a.ring[1].x-b.ring[0].x,a.ring[1].y-b.ring[0].y)*4;
    expect(gap).toBeCloseTo(.1,5);
    expect(a.ring[0]).toEqual(point(1.05,1.05));
    expect(result.pendingFittings).toEqual([]);
  });

  it('only removes a measured partial front when the crossing frame is verified',()=>{
    const {level,packet,host,divider,front,line}=sample(3);
    const masked={...level,structuralWalls:[host,divider,front,line(48,32,77,32),line(77,30,77,70)]};
    expect(fitServiceSymbols(masked,packet).structuralWalls).toEqual(masked.structuralWalls);
    const framed={...packet,closetFrames:[[230,113,270,123]]};
    const result=fitServiceSymbols(masked,framed);
    expect(result.fittings).toHaveLength(2);
    expect(result.structuralWalls).toEqual([host,line(48,-6,48,-1)]);
    const blocked={...masked,doors:[line(74,54,79,54)]};
    expect(fitServiceSymbols(blocked,framed).structuralWalls).toEqual(blocked.structuralWalls);
  });

  it('does not fit or change even one wall if a single bay is obstructed',()=>{
    const {level,packet,host,divider,front,end,line,rect}=sample();
    const room=level.rooms[0],hole=rect(9,8,16,20);
    const cases:Partial<VolumeLevel>[]=[
      {rooms:[{...room,polygon:rect(4,.4,95,80)}]},
      {rooms:[room,{...room,id:'b',polygon:hole}]},
      {footprints:[level.footprints![0],hole]},
      {stairs:[hole]},{doors:[line(15,9,15,12)]},{openings:[line(15,9,15,12)]},
      {structuralWalls:[host,divider,front,end,line(8,15,25,15)]},
      {structuralWalls:[host,divider,{...front,widthPct:.2},end]},
      {structuralWalls:[host,{...divider,widthPct:.2},front,end]},
      {structuralWalls:[host,line(48,-29,48,32),front,end]},
      {structuralWalls:[host,divider,front,end,line(96,32,110,32)]},
    ];
    for(const changes of cases){
      const base={...level,...changes};
      const fit=fitServiceSymbols(base,packet);
      expect(fit.fittings).toBeUndefined();
      expect(fit.structuralWalls).toEqual(base.structuralWalls);
      expect(fit.pendingFittings).toHaveLength(2);
    }
  });

  it('does not use a room name or disconnected pieces to extrapolate a row',()=>{
    const {level,packet,item}=sample();
    for(const items of [[],[item(0,48,30)],[item(0,48,30),item(53,96,32)],[item(0,48,30),item(48,96,30)]]){
      const result=fitServiceSymbols(level,{...packet,items});
      expect(result.fittings).toBeUndefined();
      expect(result.structuralWalls).toEqual(level.structuralWalls);
    }
    const unsupported={...level,rooms:[{...level.rooms[0],label:'Office'}]};
    expect(fitServiceSymbols(unsupported,packet)).toBe(unsupported);
  });
});
