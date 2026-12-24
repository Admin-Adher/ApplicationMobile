import { describe, expect, it } from 'vitest';
import { axisStartSegments, extraAxes, primeAxis, type AxisBubble } from '../lib/copilot/plan-axis-support';
import { extractPlan } from '../lib/copilot/plan-extract';

const view={width:400,height:300,scale:1,transform:[1,0,0,1,0,0]};
const empty={fnArray:[],argsArray:[]};
function plot(){
  const raster={width:view.width,height:view.height,pixels:new Uint32Array(400*300).fill(0xffffffff)};
  const mark=(x:number,y:number)=>{raster.pixels[y*400+x]=0xffdddddd;};
  function ring(x:number,y:number,axis?:'right'|'down'){
    for(let i=-11;i<11;i++)for(let j=-11;j<11;j++){
      if(Math.abs(Math.hypot(i+.5,j+.5)-10)<.79)mark(x+i,y+j);
    }
    for(let i=10;i<43;i++){
      if(axis==='down')mark(x,y+i);
      if(axis==='right')mark(x+i,y);
    }
  }
  return {raster,ring};
}
function anchor(text:string,x:number,y:number,axis=true):AxisBubble{
  return {x,y,radius:10,tag:{text,x,y,w:7,h:8},
    feature:{id:text+x+'y'+y,kind:'symbol',label:text,x,y,...(axis?{axis:true}:{})}};
}
const points=[anchor('T',40,78),anchor('U',40,149),anchor('W',40,219),
  anchor('8',132,22),anchor('9',232,22)];
const items=points.map(({tag:t})=>({str:t.text,width:t.w,height:t.h,
  transform:[t.h,0,0,t.h,t.x-t.w/2,t.y-.36*t.h]}));

describe('Supplementary axis markers',()=>{
  it('recovers two crossing families when stroked circles were flattened to pixels',()=>{
    const {raster,ring}=plot();
    points.forEach(({x,y},i)=>ring(x,y,i<3?'right':'down'));
    const a=extractPlan(view,items,empty,raster);
    expect(a.features.map(f=>f.label).sort()).toEqual(['8','9','T','U','W']);
    expect(a.features.every(f=>f.kind==='symbol'&&f.axis&&!f.polygon)).toBe(true);
    expect(a.features.find(f=>f.label==='T')).toMatchObject({x:10,y:26});
  });
  it('keeps printed notes, table entries and incomplete circles out of grids',()=>{
    const {raster,ring}=plot();
    const tags=points.map(p=>p.tag);
    expect(extraAxes([],tags,view,raster)).toEqual([]);
    points.forEach(({x,y})=>ring(x,y));
    expect(extraAxes([],tags,view,raster)).toEqual([]);
    points.forEach(({x,y},i)=>ring(x,y,i<3?'right':'down'));
    expect(extraAxes([],tags.slice(0,4),view,raster)).toEqual([]);
    expect(extraAxes([],tags.map((p,i)=>i===1?{...p,text:'Z'}:p),view,raster)).toEqual([]);
    expect(extraAxes([],[],view,raster)).toEqual([]);
  });
  it('does not turn a single row of numbered callouts into an axis family',()=>{
    const {raster,ring}=plot();
    const row=Array.from({length:6},(_,i)=>anchor(String(i+1),65+i*52,31));
    row.forEach(({x,y})=>ring(x,y,'down'));
    expect(extraAxes([],row.map(p=>p.tag),view,raster)).toEqual([]);
  });
  it('recovers a primed axis label only when aligned with matching printed circles',()=>{
    expect(['B’',"B'",'12′'].every(primeAxis)).toBe(true);
    expect(['7.52','D','12','A′4','NOTES′'].some(primeAxis)).toBe(false);
    const prime=anchor('V′',40,185,false);
    prime.feature=undefined;
    expect(extraAxes([...points,prime],[],view)).toEqual([prime]);
    expect(extraAxes([...points,{...prime,x:66}],[],view)).toEqual([]);
    expect(extraAxes([...points,{...prime,radius:4}],[],view)).toEqual([]);
    expect(extraAxes([prime],[],view)).toEqual([]);
  });
  it('checks both stems before accepting a separate corner using repeated codes',()=>{
    const {raster,ring}=plot();
    const extra=[anchor('T',130,217,false),anchor('8',205,115,false)];
    const all=[...points,...extra];
    ring(130,217,'right');
    expect(extraAxes(all,[],view,raster)).toEqual([]);
    ring(205,115,'down');
    expect(extraAxes(all,[],view,raster)).toEqual(extra);
    expect(extra.every(p=>!p.feature?.axis)).toBe(true);
  });
  it('requires both principal axes and a supporting stroke for staggered decimal labels',()=>{
    const {raster,ring}=plot();
    const decimal=anchor('8.5',195,36,false),unrelated=anchor('2.5',183,42,false);
    expect(extraAxes([...points,decimal],[],view,raster)).toEqual([]);
    ring(195,36,'down');
    expect(extraAxes([...points,decimal],[],view,raster)).toEqual([decimal]);
    expect(extraAxes([...points,unrelated],[],view,raster)).toEqual([]);
  });
});

describe('Loose vector annotations',()=>{
  it('keeps three isolated numbered notes as symbols when all circles are visibly detached',()=>{
    const upper=[0,10,0,2,10,5.52285,5.52285,10,0,10,2,-5.52285,10,-10,5.52285,-10,0];
    const lower=[0,-10,0,2,-10,-5.52285,-5.52285,-10,0,-10,2,5.52285,-10,10,-5.52285,10,0];
    const full=[...upper,...lower.slice(3),4];
    const {raster,ring}=plot();
    const fnArray:number[]=[],argsArray:unknown[][]=[];
    const tags=[1,2,3].map(i=>{
      const x=i*90,y=150;
      ring(x,y);
      fnArray.push(10,12,91,11);
      argsArray.push([],[1,0,0,1,x,y],[20,[full]],[]);
      return {str:String(i),width:7,height:8,transform:[8,0,0,8,x-3.5,y-2.88]};
    });
    const read=()=>extractPlan(view,tags,{fnArray,argsArray},raster).features;
    expect(read().map(f=>[f.kind,f.axis])).toEqual(Array(3).fill(['symbol',undefined]));
    for(const i of [1,2,3])ring(i*90,150,'down');
    expect(read().every(f=>f.axis)).toBe(true);
  });
});

describe('Verified starts of single-ended axes',()=>{
  function strokeChart(){
    const raster={width:1600,height:1000,pixels:new Uint32Array(1600*1000).fill(0xffffffff)};
    const markers=[anchor('M',20,10),anchor('N',35,10)].map(a=>a.feature!);
    const set=(x:number,y:number)=>{raster.pixels[y*1600+x]=0xff333333;};
    function drawRing(){
      for(let x=-10;x<=10;x++)for(let y=-10;y<=10;y++)
        if(Math.abs(Math.hypot(x+.5,y+.5)-9)<.7)set(320+x,100+y);
    }
    function drawLine(sign=1){
      for(let i=9;i<=87;i++)if(i<37||i>42)set(320,100+sign*i);
    }
    return {raster,markers,drawRing,drawLine};
  }
  it('follows a dashed run and stops at the last supported sample, without modifying the marker',()=>{
    const {raster,markers,drawRing,drawLine}=strokeChart();
    drawRing();drawLine();
    const before=JSON.stringify(markers), found=axisStartSegments(markers,raster);
    expect(found.size).toBe(1);
    expect(found.get(markers[0])?.x).toBe(20);
    expect(found.get(markers[0])?.y).toBeCloseTo(18.7,0);
    expect(JSON.stringify(markers)).toBe(before);
  });
  it('abstains for a missing circle, blocked start, competing directions, or duplicate text',()=>{
    const {raster,markers,drawRing,drawLine}=strokeChart();
    drawLine();expect(axisStartSegments(markers,raster).size).toBe(0);
    drawRing();
    expect(axisStartSegments([...markers,anchor('M',20,87).feature!],raster).size).toBe(0);
    drawLine(-1);expect(axisStartSegments(markers,raster).size).toBe(0);
    raster.pixels.fill(0xffffffff);drawRing();
    expect(axisStartSegments(markers,raster).size).toBe(0);
  });
});
