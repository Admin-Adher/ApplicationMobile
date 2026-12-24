import {uprightSprinklers} from '../lib/copilot/trial/plan-fire-upright';
import {preaction} from '../lib/copilot/trial/plan-fire-preaction';
import {sprinklerMains} from '../lib/copilot/trial/plan-fire-mains';
import {describe,expect,it} from 'vitest';
import {geometricFire,strokeCodes} from '../lib/copilot/trial/plan-fire-geometry';
import {fireInk} from '../lib/copilot/trial/plan-fire-ink';
import type {Path} from '../lib/copilot/trial/plan-fire-ink-paths';
import type {Operators} from '../lib/copilot/plan-extract-vector';

const view={width:400,height:300,transform:[1,0,0,1,0,0]};
const raster=(blank=false)=>({width:400,height:300,pixels:new Uint32Array(400*300).fill(blank?0xffffffff:0xff000000)});
const text=(text:string,x:number,y:number)=>({text,x,y,w:12,h:8,u:1,v:0});
const title=text('FIRE PROTECTION PLAN',200,15);
const line=(...points:number[]):Path=>({
  width:1,source:'',oval:false,pts:points.filter((_,i)=>!(i%2)).map((x,i)=>({x,y:points[2*i+1]}))
});
const s=line(-1,4,-3,5,-6,5,-9,3,-8,1,-5,0,-2,-1,-1,-3,-3,-5,-6,-5,-9,-3);
const stem=line(0,-5,0,5);
const k=line(8,5,0,0,8,-5);
const bowl=line(0,-5,6,-5,8,-4,8,-2,7,-1,5,0,0,0);
function transform(p:Path,a:number,b:number){
  return {...p,pts:p.pts.map(({x,y})=>({x:25+a*x-b*y,y:35+b*x+a*y}))};
}
function head(x:number,y:number){
  const ring={...line(x+3,y,x,y-3,x-3,y,x,y+3,x+3,y),oval:true};
  return [ring,line(x,y-3,x,y+3)];
}
const network=[line(10,100,310,100),line(30,100,30,137),line(180,100,180,137),line(270,100,270,137),
  ...head(30,140),...head(180,140),...head(270,140)];
const marks=[text('SK',50,100),text('SK',200,100)];
describe('Geometric fire services',()=>{
  it('uses the stem frame for vertical and scaled outline pairs',()=>{
    for(const [a,b] of [[0,1],[0,-.8],[1,0],[-1.4,0],[.7,.7]]){
      const shape=(p:Path)=>transform(p,a,b);
      expect(strokeCodes([s,stem,k].map(shape)).map(t=>t.code)).toEqual(['SK']);
      expect(strokeCodes([s,stem,bowl].map(shape)).map(t=>t.code)).toEqual(['SP']);
    }
  });
  it('rejects a missing bowl, distant glyphs and unrelated layers',()=>{
    expect(strokeCodes([s,stem,line(9,-5,0,-5,0,5)])).toHaveLength(0);
    expect(strokeCodes([transform(s,1,0),stem,k])).toHaveLength(0);
    expect(strokeCodes([s,{...stem,source:'wall'},k])).toHaveLength(0);
  });
  it('attaches repeated inline FL only on a visible thin baseline in a fire context',()=>{
    const pipe=[91,20,[new Float32Array([0,20,80,1,190,80])]];
    const seq=(rows:unknown[][]):Operators=>({fnArray:rows.map(r=>Number(r[0])),argsArray:rows.map(r=>r.slice(1))});
    const rows=[[2,.34],pipe];
    const tags=[title,text('FL',60,79.8),text('FL',110,80),text('FL',190,250)];
    const ink=fireInk(view,seq(rows),raster(),tags,{});
    expect(ink?.runs).toHaveLength(1);
    expect(ink?.runs[0].tags?.map(p=>p.x)).toEqual([60,110]);
    expect(ink?.devices).toHaveLength(0);
    expect(fireInk(view,seq(rows),raster(),tags.slice(1),{})).toBeUndefined();
    expect(fireInk(view,seq(rows),raster(),tags.slice(0,2),{})).toBeUndefined();
    expect(fireInk(view,seq(rows),raster(true),tags,{})).toBeUndefined();
    expect(fireInk(view,seq([[70,'OC',{type:'OCG',id:'closed'}],...rows,[71]]),raster(),tags,{})).toBeUndefined();
  });
  it('requires both baselines and a continuous middle fragment between words',()=>{
    const tags=[text('FL',60,75),text('FL',110,75)];
    const ink=[line(20,75,53,75),line(103,75,67,75),line(117,75,160,75)];
    expect(geometricFire(view,ink,raster(),tags)?.runs[0]).toMatchObject({a:{x:20,y:75},b:{x:160,y:75}});
    expect(geometricFire(view,[ink[0],line(67,75,85,75),line(88,75,103,75),ink[2]],raster(),tags)).toBeUndefined();
    expect(geometricFire(view,ink,raster(),[tags[0],text('RIA',110,75)])).toBeUndefined();
  });
  it('preserves actual head centres and rim ports and ignores crossings',()=>{
    const ink=geometricFire(view,[...network,line(80,40,80,160)],raster(),marks);
    expect(ink?.runs).toHaveLength(4);
    expect(ink?.devices).toHaveLength(3);
    expect(ink?.devices.find(t=>t.at.x===30)).toMatchObject({at:{x:30,y:140},port:{x:30,y:137}});
  });
  it('rejects plain circles without a recurring head signature',()=>{
    const paths=network.filter((_,i)=>i<4||i%2===0);
    expect(geometricFire(view,paths,raster(),marks)).toBeUndefined();
  });
  it('follows an explicit valve but cannot jump a bare gap',()=>{
    const paths=[line(10,100,95,100),line(105,100,310,100),...network.slice(1)];
    const tags=[text('SK',30,100),text('SK',65,100)];
    expect(geometricFire(view,paths,raster(),tags)).toBeUndefined();
    const valve=line(95,105,105,95,105,105,95,95);
    expect(geometricFire(view,[...paths,valve],raster(),tags)?.devices).toHaveLength(3);
  });
  it('does not insert partially retained equipment when space runs out',()=>{
    expect(geometricFire(view,network,raster(),marks,50)).toBeUndefined();
    const ink=geometricFire(view,network,raster(),marks,1700);
    expect(ink?.runs).toHaveLength(2);
    expect(ink?.devices).toHaveLength(1);
    expect(ink?.runs[1].a.x).toBe(ink?.devices[0].at.x);
  });
});

describe('Sprinkler mains with offset labels and solid discs',()=>{
  const marked=[text('NEW 4" SP MAIN',60,106),text('NEW 4" SP MAIN',200,100)];
  const descents=[...network.slice(0,4),...network.filter(t=>t.oval)];
  it('projects text onto its parallel pipe and stops at terminal rims',()=>{
    const result=sprinklerMains(view,descents,raster(),marked,35000);
    expect(result?.runs).toHaveLength(4);
    expect(result?.runs[0].tags?.[0]).toMatchObject({code:'SP',x:60,y:106,target:{x:60,y:100}});
    expect(result?.devices).toHaveLength(3);
    expect(result?.devices[0]).toMatchObject({port:{x:30,y:137},at:{x:30,y:140}});
  });
  it('declines a parallel tie, blank raster and unrelated notes',()=>{
    expect(sprinklerMains(view,[...descents,line(10,105,310,105)],raster(),marked,35000)).toBeUndefined();
    expect(sprinklerMains(view,descents,raster(true),marked,35000)).toBeUndefined();
    expect(sprinklerMains(view,descents,raster(),[text('SP NOTE',60,100),marked[0]],35000)).toBeUndefined();
    expect(sprinklerMains(view,descents,raster(),marked,500)).toBeUndefined();
  });
  it('excludes a crossing dimension and its collinear extension past a head',()=>{
    const dimension={...line(30,143,30,190),width:1.6};
    const result=sprinklerMains(view,[...descents,line(95,50,95,160),dimension],raster(),marked,35000);
    expect(result?.runs).toHaveLength(4);
  });
});

describe('Concentric upright heads and hydraulic references',()=>{
  const ring=(x:number,y:number,r:number,width=1):Path=>({...line(x+r,y,x,y-r,x-r,y,x,y+r,x+r,y),width,oval:true});
  const outlet=(x:number,y:number)=>[ring(x,y,4),ring(x,y,1.3)];
  const labels=[text('SP',75,100),text('SP',90,150),text('SP',180,190)];
  const pipes=[line(50,100,230,100),line(50,150,230,150),line(50,190,230,190),line(120,65,120,240)];
  const heads=[...outlet(50,100),...outlet(160,150),...outlet(234,190)];
  it('distinguishes an inline head, a pipe ending at its rim and a nearby numeric bubble',()=>{
    const result=uprightSprinklers(view,[...pipes,...heads,ring(190,197,6)],raster(),[...labels,text('4',190,197)],15000);
    expect(result?.runs).toHaveLength(3);
    expect(result?.devices).toHaveLength(3);
    expect(result?.devices[2]).toMatchObject({at:{x:234,y:190},port:{x:230,y:190}});
  });
  it('does not split pipe crossings without a hydraulic node',()=>{
    const result=uprightSprinklers(view,[...pipes,...heads],raster(),[...labels,{...text('SP',120,170),u:0,v:-1}],15000);
    expect(result?.runs.filter(e=>e.a.x===120)).toHaveLength(1);
  });
  it('does not count detached concentric circles or use blank pixels',()=>{
    const other=[...outlet(50,80),...outlet(85,180),...outlet(180,120)];
    expect(uprightSprinklers(view,[...pipes,...other],raster(),labels,15000)).toBeUndefined();
    expect(uprightSprinklers(view,[...pipes,...heads],raster(true),labels,15000)).toBeUndefined();
  });
});

describe('Wet and dry pipe callouts',()=>{
  const dry=[text('DRY',30,45),text('PIPE',48,45)];
  const heads=[text('PA',143,109),text('PA',262,119)];
  const leader={...line(75,92,51,45,42,45),width:.3};
  const sheet=[line(50,100,140,100),line(160,110,260,110),head(140,100)[0],head(260,110)[0],leader];
  it('projects an angled leader to the pipe without treating the leader itself as pipe',()=>{
    const result=preaction(view,sheet,raster(),[...heads,...dry],15000);
    expect(result?.devices).toHaveLength(2);
    expect(result?.runs).toHaveLength(2);
    const anchor=result?.runs.flatMap(l=>l.tags??[]).find(t=>t.code==='DRY');
    expect(anchor?.target?.y).toBe(100);
    expect(anchor?.target?.x).toBeCloseTo(79.085,2);
  });
  it('rejects conflicting services, a missing service phrase or a detached leader',()=>{
    expect(preaction(view,sheet,raster(),[...heads,...dry,text('WET',30,45)],15000)).toBeUndefined();
    expect(preaction(view,sheet,raster(),[...heads,dry[0]],15000)).toBeUndefined();
    expect(preaction(view,sheet.slice(0,-1),raster(),[...heads,...dry],15000)).toBeUndefined();
  });
});

import {attachInk} from '../lib/copilot/trial/plan-ink-links';
import {inlineMains} from '../lib/copilot/trial/plan-fire-inline';
import type {Connection} from '../lib/copilot/plan-connectivity';
import type {PlanAnalysis,Point} from '../lib/copilot/plan-intelligence';

describe('Inline sprinkler mains and explicit four-port fittings',()=>{
  function cross(fittings?:Point[],offset=0){
    const sheet:PlanAnalysis={width:400,height:300,features:[],lines:[]};
    const links:Connection[]=[];
    const base={service:'Réseau incendie',group:'pipe'};
    attachInk(sheet,{devices:[],runs:[
      {...base,a:{x:150,y:50},b:{x:150,y:250},tags:[{x:150,y:72,code:'SP'}],fittings},
      {...base,a:{x:50,y:100},b:{x:150,y:100}},
      {...base,a:{x:150,y:100+offset},b:{x:250,y:100+offset}},
    ]},links,64000);
    return links;
  }
  it('does not bridge a plain crossing or use a fitting at a different point',()=>{
    expect(cross()).toHaveLength(0);
    expect(cross([{x:150,y:103}])).toHaveLength(0);
    expect(cross([{x:150,y:100}],.3)).toHaveLength(0);
    expect(cross([{x:150,y:100}])).toHaveLength(2);
  });
  it('needs matching pen, visible pipe, and a repeated terminal symbol',()=>{
    const pipes=[50,100,150].flatMap(y=>[
      line(30,y,80,y),line(100,y,170,y),line(167,y-5,171,y-5,171,y+5,167,y+5)
    ]);
    const tags=[title,...[50,100,150].map(y=>text('SP',90,y))];
    expect(inlineMains(view,pipes,raster(),tags)?.devices).toHaveLength(3);
    expect(inlineMains(view,pipes,raster(true),tags)).toBeUndefined();
    expect(inlineMains(view,pipes.filter(p=>p.pts.length===2),raster(),tags)).toBeUndefined();
    expect(inlineMains(view,pipes.map(p=>p.pts[0].x===100?{...p,width:.1}:p),raster(),tags)).toBeUndefined();
  });
});
