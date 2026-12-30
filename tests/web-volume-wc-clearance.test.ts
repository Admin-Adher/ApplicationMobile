import {describe,it,expect} from 'vitest';
import {clearVestibule} from '../vercel-app/app/web/plan-reserve-workspace/volume-wc-clearance';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function room(){
  const line=(x:number,y:number,u:number,v:number)=>({a:{x,y},b:{x:u,y:v}});
  const wall=line(10,20,20,20),door=line(20,20,21,20),access=line(20,20,20,22);
  const level:VolumeLevel={id:'a',label:'',width:2000,height:1000,rooms:[],pins:[],
    structuralWalls:[wall],doors:[door],slidingAccess:[access]};
  const change={walls:[line(10,20,20,20)],doors:[door],slidingAccess:[access]};
  return {line,level,change};
}
describe('Door clearance after fitting a WC partition',()=>{
  it('allows the corner to meet both jambs, including reversed edges',()=>{
    const {level,change,line}=room();
    expect(clearVestibule(level,change)).toBe(true);
    expect(clearVestibule(level,{...change,doors:[line(21,20,20,20)]})).toBe(true);
  });
  it('rejects disappearing, blocked, shifted and shortened openings',()=>{
    const {level,change,line}=room();
    for(const extra of [{doors:[]},{slidingAccess:[]},{doors:[line(20,21,21,21)]},
      {doors:[line(20.2,20,20.8,20)]},{walls:[line(10,20,20.4,20)]},
      {walls:[line(19,21,21,21)]},{walls:[line(20,20,20,22)]},
      {walls:[line(10,20,NaN,20)]},{doors:[...change.doors,line(12,19,12,22)]}]){
      expect(clearVestibule(level,{...change,...extra})).toBe(false);
    }
  });
});
