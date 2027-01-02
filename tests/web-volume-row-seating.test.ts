import {describe,it,expect} from 'vitest';
import {rowSpace} from '../vercel-app/app/web/plan-reserve-workspace/volume-guest-row';
import {rowSeating} from '../vercel-app/app/web/plan-reserve-workspace/volume-row-seating';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const grid=rowSpace({width:200,height:200,pixels:new Uint32Array(40000)});
const {P,rect}=grid;
const line=(x:number,y:number,u:number,v:number)=>({a:P(x,y),b:P(u,v)});
const base:VolumeLevel={id:'a',label:'',pins:[],rooms:[],width:200,height:200,
  footprints:[rect(5,5,320,320)],sliders:[line(50,150,180,150)],guestWallView:[]};

describe('wall-backed seats and separate bench frames',()=>{
  for(const s of [-1,1])it('tracks both seams and a closed front in direction '+s,()=>{
    const x=(d:number)=>110+s*d;
    const sofa=[P(x(0),100),P(x(0),140),P(x(24),140),P(x(24),100)];
    const level={...base,sofas:[sofa],guestWallView:[line(x(-2),70,x(-2),149)]};
    const ink=(u:number,y:number)=>Math.abs(u-x(-2))<.2||Math.abs(u-x(28.5))<.2||
      (s*(u-110)>=0&&s*(u-110)<29&&([100,140].includes(y)||s*(u-110)<11&&[114,126].includes(y)));
    const space={...grid,ink};
    const m=rowSeating(level,space,2);
    expect(m.sofas).toEqual([[P(x(0),140),P(x(0),100),P(x(28.5),100),P(x(28.5),140)]]);
    expect(m.threePanelBacks).toEqual([P(x(0),140)]);
    expect(rowSeating(m,space,2)).toBe(m);
    for(const trial of [{...level,doors:[line(x(27),98,x(27),150)]},
      {...level,sideTables:[rect(x(25),110,x(31),118)]},{...level,guestWallView:[]}]){
      expect(rowSeating(trial,space,2).sofas).toEqual([sofa]);
    }
    const broken=(u:number,y:number)=>y!==126&&ink(u,y);
    expect(rowSeating(level,{...space,ink:broken},2).threePanelBacks).toBeUndefined();
  });
  it('uses the outside of the frame and leaves the rear setback',()=>{
    const seat=[P(78,198),P(93,198),P(93,165),P(78,165)];
    const level={...base,loungers:[seat],guestWallView:[line(69,151,69,250)]};
    const ink=(x:number,y:number)=>x===74.5||y===161.5||y===201.5;
    const space={...grid,ink};
    expect(rowSeating(level,space,2).loungers).toEqual([[P(74.5,201.5),P(93,201.5),P(93,161.5),P(74.5,161.5)]]);
    expect(rowSeating({...level,guestWallView:[line(73,151,73,230)]},space,2).loungers).toEqual([seat]);
    expect(rowSeating(level,{...space,ink:(x,y)=>y!==161.5&&ink(x,y)},2).loungers).toEqual([seat]);
  });
  it('requires a rail, a backing wall and two solid traces for a divider finish',()=>{
    const seat=[P(78,198),P(93,198),P(93,165),P(78,165)];
    const wall=line(65,125,65,215);
    const level={...base,loungers:[seat],guestWallView:[wall],rails:[line(50,207,180,207)]};
    const ink=(x:number,y:number)=>x===74.5||y===161.5||y===201.5||x===65||x===72.5||x===71.5;
    const space={...grid,ink};
    const fitted=rowSeating({...level,sliders:[line(50,155,180,155)]},space,2);
    expect(fitted.guestWallView).toEqual([wall,{...line(69.75,157,69.75,207),widthPct:5.5/20}]);
    expect(rowSeating({...level,sliders:[line(50,155,180,155)],rails:[]},space,2).guestWallView).toEqual([wall]);
    expect(rowSeating({...level,sliders:[line(50,155,180,155)]},{...space,
      ink:(x,y)=>x!==71.5&&ink(x,y)},2).guestWallView).toEqual([wall]);
  });
});
