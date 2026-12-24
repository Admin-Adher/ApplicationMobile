import {describe,expect,it} from 'vitest';
import {fireInk} from '../lib/copilot/trial/plan-fire-ink';
import type {Operators} from '../lib/copilot/plan-extract-vector';

const view={width:400,height:300,transform:[1,0,0,1,0,0]};
const raster=(blank=false)=>({width:400,height:300,pixels:new Uint32Array(400*300).fill(blank?0xffffffff:0xff000000)});
const tag=(text:string,x:number,y:number)=>({text,x,y,w:20,h:6,u:1,v:0});
const labels=[tag('FIRE PROTECTION PLAN',200,15),tag('1"SP',110,80),tag('2"SP',270,80)];
type Command=[number,...unknown[]];
const path=(...p:number[]):Command=>[91,20,[new Float32Array(p)]];
const line=(x:number,y:number,u:number,v:number)=>path(0,x,y,1,u,v);
function oval(x:number,y:number,a:number,b:number){
  const k=.552285;
  return path(0,x+a,y,2,x+a,y+b*k,x+a*k,y+b,x,y+b,2,x-a*k,y+b,x-a,y+b*k,x-a,y,
    2,x-a,y-b*k,x-a*k,y-b,x,y-b,2,x+a*k,y-b,x+a,y-b*k,x+a,y);
}
function head(x:number){
  return [oval(x,120,3,3),line(x,117,x,123),
    ...[.2,.4,.6,.8,1,1.2,1.4].map(t=>line(x,117.5+t,x+t,117.5))];
}
const pipes=[
  line(90,60,90,120),line(90,60,250,60),line(250,60,250,120),
  oval(90,80,3,2),line(93,80,100,80),oval(250,80,3,2),line(253,80,260,80),
];
const heads=[...head(90),...head(250),...head(340)];
function stream(rows:Command[]):Operators{
  return {fnArray:rows.map(r=>r[0]),argsArray:rows.map(r=>r.slice(1))};
}
describe('Sprinkler plan geometry',()=>{
  it('associates leaders with pipe ink on a flattened drawing, keeping only incident head centres',()=>{
    const result=fireInk(view,stream([...pipes,...heads]),raster(),labels,{});
    expect(result?.runs).toHaveLength(3);
    expect(result?.runs[0].tags).toEqual([{x:110,y:80,code:'SP',target:{x:90,y:80}}]);
    expect(result?.devices.map(t=>t.at)).toEqual([{x:90,y:120},{x:250,y:120}]);
  });
  it('does not promote bare codes, detached hatching, a blank raster or hidden layers',()=>{
    expect(fireInk(view,stream(pipes),raster(),labels,{})).toBeUndefined();
    expect(fireInk(view,stream([...pipes,...heads]),raster(),labels.slice(1),{})).toBeUndefined();
    expect(fireInk(view,stream([...pipes,...heads]),raster(true),labels,{})).toBeUndefined();
    expect(fireInk(view,stream([[70,'OC',{type:'OCG',id:'hidden'}],...pipes,[71],...heads]),raster(),labels,{})).toBeUndefined();
  });
  it('keeps an inline dry branch separate and excludes a detached legend sample',()=>{
    const rows=[...pipes,...heads,line(40,190,92,190),line(108,190,160,190),line(160,190,160,210),
      line(40,230,92,230),line(108,230,160,230)];
    const tags=[...labels,tag('DSP',100,190),tag('DSP',100,230)];
    const result=fireInk(view,stream(rows),raster(),tags,{});
    const dry=result?.runs.filter(t=>t.group==='sprinkler-dry');
    expect(dry).toHaveLength(2);
    expect(dry?.flatMap(t=>t.tags??[])).toEqual([{x:100,y:190,code:'DSP'}]);
  });
});

describe('Filled-head sprinkler plan without optional layers',()=>{
  const hints=[tag('SPRINKLER PART PLAN',110,14),tag('3" SP.',124,110),tag('1" SPR. DN.',224,76)];
  const elbow=oval(200,94,3,3);
  const rows:Command[]=[
    [2,2],line(23,100,300,100),line(300,100,300,150),line(23,150,300,150),line(200,94,200,100),
    // A thinner dimension crossing the two branches is not a pipe.
    [2,.45],line(120,50,120,180),oval(90,100,3,3),
    path(0,91,103,1,100,110,1,110,110),path(0,200,84,1,200,76,1,210,76),
    [2,1.2],oval(20,100,3,3),oval(20,150,3,3),oval(240,150,3,3),
    [91,20,[(elbow[2] as Float32Array[])[0].slice(0,24)]],
  ];
  it('distinguishes a filled head at the pipe edge from its actual connection port',()=>{
    const result=fireInk(view,stream(rows),raster(),hints,{});
    expect(result?.runs).toHaveLength(4);
    expect(result?.devices).toHaveLength(3);
    expect(result?.devices[0]).toMatchObject({at:{x:20,y:100},port:{x:23,y:100},radius:3});
    expect(result?.runs.flatMap(s=>s.tags??[])).toEqual(expect.arrayContaining([
      expect.objectContaining({code:'SP',target:{x:90,y:100}}),
      expect.objectContaining({code:'SPR',target:{x:200,y:94}}),
    ]));
  });
  it('requires visible repeated discs and a sprinkler drawing context',()=>{
    expect(fireInk(view,stream(rows),raster(true),hints,{})).toBeUndefined();
    expect(fireInk(view,stream(rows),raster(),hints.slice(1),{})).toBeUndefined();
    expect(fireInk(view,stream(rows.filter(t=>t!==rows[12])),raster(),hints,{})).toBeUndefined();
  });
});
