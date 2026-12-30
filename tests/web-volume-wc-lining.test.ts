import {describe,expect,it} from 'vitest';
import {wcLinings} from '../vercel-app/app/web/plan-reserve-workspace/volume-wc-lining';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function enclosure(kind:'corner'|'separate',mirror=1,missing=false){
  const width=2000,height=250,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(s:number,t:number)=>({x:(400+mirror*s)/20,y:(100+t)/2.5});
  const line=(i:number,j:number,k:number,l:number)=>({a:point(i,j),b:point(k,l)});
  const box=(s:number,t:number)=>[point(s-4,t),point(s+4,t),point(s+4,t+12),point(s-4,t+12)];
  const corner=kind==='corner';
  for(let t=-8;t<50;t++)for(let s=-75;s<50;s++){
    const rear=(t===-1||t===-3)&&!(missing&&s>-10&&s<0);
    const cap=corner&&(t===39||t===41||t>=33&&t<=40&&s===27);
    if(rear||cap)pixels[(100+t)*width+400+mirror*s]=0;
  }
  const structuralWalls=corner?
    [line(-15,-8,89,-8),line(-15,-8,-15,94),line(27,-8,27,19),line(27,40,70,40)]:
    [line(-68,-11,15,-11),line(-68,-11,-68,97),line(15,-11,15,37),line(-25,0,-25,4)];
  const level:VolumeLevel={id:'a',label:'L',width,height,pins:[],rooms:[],structuralWalls,
    toilets:[box(0,0)],bidets:corner?[box(16,0)]:[],basins:corner?[]:[box(0,52)],
    passages:corner?[line(27,19,27,33)]:[],doors:corner?[]:[line(-25,4,-25,18)]};
  return {sheet:{width,height,pixels},level,line};
}
describe.each(['corner','separate'] as const)('Printed %s WC enclosure',kind=>{
  it.each([-1,1])('tracks the local wall and leaves the doorway clear (%i)',mirror=>{
    const {sheet,level}=enclosure(kind,mirror);
    const additions=wcLinings(sheet,level,()=>true);
    expect(additions).toHaveLength(kind==='corner'?3:1);
    expect(additions[0].a.y).toBeCloseTo(additions[0].b.y);
    expect(additions[0].a.y).toBeLessThan(level.toilets![0][0].y);
    if(kind==='corner')expect(additions[2].a).toEqual(level.passages![0].b);
    const updated={...level,structuralWalls:[...level.structuralWalls!,...additions]};
    expect(wcLinings(sheet,updated,()=>true)).toEqual([]);
  });
  it('rejects a broken trace, unpaired fixtures, an intervening opening or a failed clearance check',()=>{
    const {level,sheet,line}=enclosure(kind);
    expect(wcLinings(sheet,level,()=>false)).toEqual([]);
    expect(wcLinings(enclosure(kind,1,true).sheet,level,()=>true)).toEqual([]);
    expect(wcLinings(sheet,{...level,bidets:[],basins:[]},()=>true)).toEqual([]);
    expect(wcLinings(sheet,{...level,slidingAccess:[line(-9,-7,-9,4)]},()=>true)).toEqual([]);
  });
});
