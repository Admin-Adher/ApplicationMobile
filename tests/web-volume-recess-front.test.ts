import {describe,expect,it} from 'vitest';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {recessFront} from '../vercel-app/app/web/plan-reserve-workspace/volume-recess-front';

function fixture(angle=0,missing=''){
  const width=1200,height=650;
  const u=Math.cos(angle)*1.6,v=Math.sin(angle)*1.6;
  const p=(x:number,y:number)=>({x:(154+x*u-y*v)*100/width,y:(113+x*v+y*u)*100/height});
  const axis=(q:{x:number;y:number})=>{
    const a=q.x*width/100-154,b=q.y*height/100-113;
    return {x:(u*a+v*b)/2.56,y:(u*b-v*a)/2.56};
  };
  const wall=(x:number,y:number,r:number,b:number,g=2.5)=>({a:p(x,y),b:p(r,b),widthPct:g*160/width});
  const side=wall(170,52,170,78);
  const level:VolumeLevel={width,height,id:'floor',label:'',pins:[],rooms:[],
    footprints:[[p(-5,-1),p(335,-1),p(335,193),p(-5,193)]],
    rails:[wall(0,0,327,0,0),wall(87,12,168,12,0)].map(({a,b})=>({a,b})),
    sliders:[{...wall(8,18,87,18),panels:2},{...wall(173,20,323,20),panels:4}],
    slidingAccess:[side],thresholds:[side],
    structuralWalls:[wall(3,0,3,21,10),wall(87,10,87,117,4),wall(170,17,170,52,5),
      wall(170,78,170,185,5),wall(87,92,168,92),wall(329,20,329,101,3),wall(323,20,329,20,3),
      wall(323,14,332,11),wall(323,20,326,23),wall(0,179,28,179),wall(0,187,28,187),
      wall(131,91,131,119),wall(132,139,132,185),wall(87,102,131,102),wall(0,139,90,139)],
    wardrobes:[90,108].map(x=>[p(x,103),p(x+17,103),p(x+17,115),p(x,115)]),
    serviceVoids:[[p(2,180),p(2,186),p(27,186),p(27,180)]],
  };
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  for(let j=40;j<615;j++)for(let i=40;i<790;i++){
    const {x,y}=axis({x:(i+.5)*100/width,y:(j+.5)*100/height});
    const edge=x>=0&&x<=330&&(Math.abs(y)<1||missing!=='face'&&Math.abs(y-11)<.96);
    const glazing=x>8&&x<87&&Math.abs(y-19)<1.9||x>173&&x<322&&Math.abs(y-22)<1.5;
    const screen=x>89&&x<169&&y>13&&y<17.5&&
      (missing==='infill'||(x-89)%4.33<2.8);
    const west=(Math.abs(x-5.6)<.8||Math.abs(x-8)<.8)&&y>0&&y<21||x>3&&x<9&&Math.abs(y-21)<1;
    const east=(Math.abs(x-321)<.9||Math.abs(x-323.5)<.9||Math.abs(x-332)<.95)&&y>0&&y<25;
    const voids=x>90&&x<130&&(Math.abs(y-93)<.8||Math.abs(y-99)<.8||missing==='void'&&y>91&&y<102)
      ||x>2&&x<27&&(Math.abs(y-180.5)<.7||Math.abs(y-185)<.7);
    const tracks=Math.abs(x-170)<.7&&y>52&&y<78||Math.abs(x-129.5)<.7&&y>119&&y<139;
    if(edge||glazing||screen||west||east||voids||tracks)
      pixels[i+width*j]=screen&&missing==='revision'?0xff0000ff:0xff000000;
  }
  return {sheet:{width,height,pixels},level,axis,wall};
}
describe('Continuous screened recess',()=>{
  it.each([0,.27,-.11])('keeps runners inside a straight outer face (%f)',angle=>{
    const {sheet,level,axis}=fixture(angle);
    const result=recessFront(sheet,level);
    const frame=result.rails!.filter(q=>!q.lip).sort((a,b)=>a.a.x-b.a.x);
    expect(frame).toHaveLength(3);
    expect(frame[1].slats).toBe(19);
    for(const [i,t] of frame.entries()){
      expect(axis(t.a).y).toBeCloseTo(axis(frame[0].a).y);
      expect(axis(t.b).y).toBeCloseTo(axis(frame[0].a).y);
      expect(t.widthPct).toBe(frame[0].widthPct);
      if(i)expect(t.a).toEqual(frame[i-1].b);
    }
    const inner=axis(frame[0].a).y+frame[0].widthPct!*sheet.width/320;
    for(const q of result.sliders!)expect(axis(q.a).y-q.widthPct!*sheet.width/320).toBeCloseTo(inner);
    expect(result.sliders!.map(t=>t.panels)).toEqual([2,4]);
    expect(result.halls).toHaveLength(1);
    expect(result.panelTracks).toHaveLength(2);
    expect(result.serviceVoids).toHaveLength(4);
    expect(level.serviceVoids).toHaveLength(1);
    const projected=projectVolumes(prepareVolumes([result],result.id),initialCamera,920,650,result.id,false);
    expect(projected[0].rails.some(t=>t.slats===19&&t.gauge!>0)).toBe(true);
    expect(projected[0].rails.filter(t=>t.lip)).toHaveLength(1);
    expect(recessFront(sheet,result)).toBe(result);
  });
  it.each(['face','infill','revision','door','sill','extra'])('requires independent screen and clear access (%s)',reason=>{
    const {sheet,level,wall}=fixture(0,reason);
    if(reason==='door')level.doors=[wall(116,6,116,22)];
    if(reason==='sill')level.thresholds=[];
    if(reason==='extra')level.structuralWalls!.push(wall(17,2,17,28));
    expect(recessFront(sheet,level)).toBe(level);
  });
  it('does not hollow a solid closet wall',()=>{
    const {sheet,level}=fixture(0,'void');
    const result=recessFront(sheet,level);
    expect(result.serviceVoids).toHaveLength(3);
    expect(result.halls).toHaveLength(0);
  });
});
