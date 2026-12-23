import {expect,it,vi} from 'vitest';
import {detectPlanLines} from '../lib/plan-progress/editor/magnet-source.js';
import {scanInk} from '../lib/plan-progress/editor/magnet-raster.js';

function documentViewer(operations,transform=[1,0,0,1,0,0]){
  const page={
    getViewport:({scale})=>({width:1000*scale,height:1300*scale,transform}),
    getOperatorList:vi.fn(async()=>({fnArray:operations.map(([op])=>op),argsArray:operations.map(([,args])=>args)})),
  };
  return {page,viewer:{pageNumber:2,doc:{getPage:vi.fn(async()=>page)}}};
}
const path=(values,paint=20,bbox=null)=>[91,[paint,[Float32Array.from(values)],bbox]];
const segment=path([0,5,10,1,45,20]);

it('composes the rotated page, graphics state and nested form transforms in SVG width units',async()=>{
  const {viewer,page}=documentViewer([
    [10],[12,[2,0,0,3,200,30]],[74,[[1,0,0,1,5,10],[0,0,100,100]]],segment,[75],[11],
    path([0,1050,50,1,1200,50]),
  ],[0,1,1,0,0,0]);
  const result=await detectPlanLines(viewer);
  expect(viewer.doc.getPage).toHaveBeenCalledWith(2);
  expect(page.getOperatorList).toHaveBeenCalledWith({annotationMode:0});
  expect(result).toEqual({source:'vector',lines:[
    {a:{x:90,y:220},b:{x:120,y:300}},
    {a:{x:50,y:1050},b:{x:50,y:1200}},
  ]});
});

it('clips diagonals to visible bounds, skips curves and removes reversed duplicates',async()=>{
  const {viewer}=documentViewer([
    [29],path([0,10,10,1,80,10,1,80,80,1,10,80,4],28,[10,10,80,80]),
    path([0,-20,-10,1,100,110]),path([0,70,80,1,10,20]),
    path([0,10,10,2,20,20,30,30,40,40,3,50,50,55,55,1,65,55]),
  ]);
  expect((await detectPlanLines(viewer)).lines).toEqual([
    {a:{x:10,y:20},b:{x:70,y:80}},{a:{x:55,y:55},b:{x:65,y:55}},
  ]);
});

it('handles closed fills and skips white, invisible, hidden-layer and text paths',async()=>{
  const {viewer}=documentViewer([
    [31],segment,[32],[10],[58,['#ffffff']],segment,[11],
    [70,['OC',{id:'off'}]],segment,[71],[10],[9,[[['CA',0]]]],segment,[11],
    path([0,10,10,1,50,10,1,50,90,4],22),
  ]);
  viewer.doc.getOptionalContentConfig=async()=>({isVisible:()=>false});
  expect((await detectPlanLines(viewer)).lines).toHaveLength(3);
});

it('caps large plans and preserves long lines even when they are drawn last',async()=>{
  const values=[];
  for(let n=0;n<25000;n++)values.push(0,n%500,Math.floor(n/500),1,n%500+3,Math.floor(n/500));
  values.push(0,0,1200,1,1000,1200);
  const {viewer}=documentViewer([path(values)]);
  const {lines}=await detectPlanLines(viewer);
  expect(lines).toHaveLength(12000);
  expect(lines[0]).toEqual({a:{x:0,y:1200},b:{x:1000,y:1200}});
});

it('drops stale pages and never starts a cancelled analysis',async()=>{
  const {viewer}=documentViewer([segment]);
  const controller=new AbortController();
  controller.abort();
  await expect(detectPlanLines(viewer,{signal:controller.signal})).rejects.toMatchObject({name:'AbortError'});
  expect(viewer.doc.getPage).not.toHaveBeenCalled();
  const pending=detectPlanLines(viewer);
  viewer.pageNumber=3;
  await expect(pending).rejects.toMatchObject({name:'AbortError'});
});

it('tracks horizontal, vertical and diagonal ink through crossings without snapping to isolated spots',async()=>{
  const width=210,height=175,data=new Uint8ClampedArray(width*height*4).fill(255);
  const dot=(x,y)=>data.fill(0,4*(x+y*width),4*(x+y*width)+3);
  for(let x=14;x<190;x++){dot(x,55);dot(x,30+Math.round(x/2));}
  for(let y=10;y<150;y++)dot(125,y);
  dot(85,160);dot(100,160);
  const lines=[];
  await scanInk({data,width,height},(...line)=>lines.push(line),async()=>{});
  expect(lines.some(([a,b,c,d])=>a<20&&c>185&&Math.abs(b-55.5)<.2&&Math.abs(d-b)<.2)).toBe(true);
  expect(lines.some(([a,b,c,d])=>b<15&&d>145&&Math.abs(a-125.5)<.2&&Math.abs(c-a)<.2)).toBe(true);
  expect(lines.some(([a,b,c,d])=>a<20&&c>185&&Math.abs((d-b)/(c-a)-.5)<.01)).toBe(true);
  expect(lines.every(([,y,,v])=>y<156&&v<156)).toBe(true);
});
