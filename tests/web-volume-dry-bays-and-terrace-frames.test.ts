import {describe,it,expect} from 'vitest';
import {rowSpace} from '../vercel-app/app/web/plan-reserve-workspace/volume-guest-row';
import {dryBays,terraceEdge} from '../vercel-app/app/web/plan-reserve-workspace/volume-terrace-edge';
import {terraceFrame} from '../vercel-app/app/web/plan-reserve-workspace/volume-terrace-frame';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const grid=rowSpace({width:200,height:200,pixels:new Uint32Array(40000)});
const {P,rect,span,box,X,Y}=grid;
const line=(x:number,y:number,u:number,v:number)=>({a:P(x,y),b:P(u,v)});
const base:VolumeLevel={id:'a',label:'',pins:[],rooms:[],width:200,height:200,
  measuredFloors:{outline:rect(10,10,360,360),patches:[]}};

describe('terraces and dry room finishes',()=>{
  for(const s of [-1,1])it('fits three outer strokes on a separate deck in direction '+s,()=>{
    const x=(d:number)=>100+s*d;
    const seat=[P(x(20),280),P(100,280),P(100,330),P(x(20),330)];
    const level={...base,loungers:[seat],decks:[rect(60,260,140,350)],
      coffeeTables:[rect(x(-8),285,x(-18),324)]};
    const frame={P,inside:()=>true,local:(p:typeof seat[number])=>({x:X(p),y:Y(p)}),scale:1,
      ink:()=>false,faint:(u:number,v:number)=>[x(20),x(24)].includes(u)||[276,280,330,334].includes(v)};
    const result=terraceFrame(level,frame);
    expect(result.loungers).toEqual([[P(x(24),276),P(100,276),P(100,334),P(x(24),334)]]);
    expect(terraceFrame(result,frame)).toBe(result);
    expect(terraceFrame(level,{...frame,faint:(u,v)=>v!==334&&frame.faint(u,v)})).toBe(level);
    const blocked={...level,doors:[line(x(22),270,x(22),340)]};
    expect(terraceFrame(blocked,frame)).toBe(blocked);
  });
  it('fills a cropped desk recess without a label and respects the wet side',()=>{
    const level={...base,consoles:[rect(34,180,42,270)]};
    const bay={glass:span(line(34,280,135,280)),hall:span(line(55,140,75,140)),side:span(line(75,70,75,100)),
      walls:[span(line(30,140,30,280)),span(line(140,140,140,280))],beds:[box(rect(80,175,134,240))]};
    const result=dryBays(level,grid,[bay]);
    expect(result.measuredFloors?.patches).toEqual([{points:rect(30,140,140,280),finish:'bedroom',printed:true}]);
    expect(dryBays(result,grid,[bay])).toBe(result);
    const blocked={...level,baths:[rect(66,120,105,154)]};
    expect(dryBays(blocked,grid,[bay])).toBe(blocked);
    expect(dryBays({...level,consoles:[]},grid,[bay]).measuredFloors?.patches).toHaveLength(0);
  });
  const scene={...base,thresholds:[line(155,360,205,360)],
    rails:[line(30,350,155,350),line(205,350,340,350),line(30,360,80,360),line(220,360,260,360)],
    posts:[40,120,200,280,355].map(y=>({...line(10,y,20,y),square:true as const})),
    guestWallView:[line(22,40,22,120),line(22,200,22,355)]};
  const ink=(x:number,y:number)=>y===350||y===360||[50,80,110,225,250,300].some(u=>Math.abs(u-x)<5)||
    x===10||x===15;
  it('keeps the threshold and unscreened side access open',()=>{
    const result=terraceEdge(scene,{...grid,ink});
    expect(result.rails).toEqual([{...line(30,355,155,355),widthPct:.5},{...line(205,355,340,355),widthPct:.5}]);
    expect(result.posts).toHaveLength(11);
    expect(result.guestWallView?.slice(2)).toEqual([40,200,280].map((y,i)=>({
      ...line(12.5,y+5,12.5,[115,275,350][i]),widthPct:.25})));
    expect(terraceEdge(result,{...grid,ink})).toBe(result);
  });
  it('rejects gaps, missing supports and conflicting doorways',()=>{
    expect(terraceEdge(scene,{...grid,ink:(x,y)=>x<123&&ink(x,y)})).toBe(scene);
    expect(terraceEdge(scene,{...grid,ink:(_,y)=>y===350||y===360})).toBe(scene);
    const door={...scene,doors:[line(112,350,142,350)]};
    expect(terraceEdge(door,{...grid,ink})).toBe(door);
  });
});
