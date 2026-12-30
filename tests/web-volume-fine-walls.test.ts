import { describe, expect, it } from 'vitest';
import type { PlanFeature,Point } from '../lib/copilot/plan-intelligence';
import type { FineDetail } from '../vercel-app/app/web/plan-reserve-workspace/volume-fine-walls';
import { volumeFootprint } from '../vercel-app/app/web/plan-reserve-workspace/volume-footprint';
import { traceVolumeWalls } from '../vercel-app/app/web/plan-reserve-workspace/volume-walls';
import { insideRoom } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const covers=(paths:Point[][],x:number,y:number)=>paths.filter(path=>insideRoom({x,y},path)).length%2===1;

function drawing(){
  const width=800,height=800,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const sheet={width,height,pixels},analysis={width,height,features:[],lines:[]};
  const line=(x:number,y:number,w:number,h:number,tone=0xff858585)=>{
    for(let i=y;i<y+h;i++)pixels.fill(tone,i*width+x,i*width+x+w);
  };
  function room(x:number,y:number,size=184):PlanFeature{
    const polygon=[[x,y],[x+size,y],[x+size,y+size],[x,y+size]].map(([u,v])=>({x:u/8,y:v/8}));
    return {id:String(x)+'-'+y,kind:'room',label:'',x:(x+size/2)/8,y:(y+size/2)/8,polygon};
  }
  function frame(x:number,y:number,open=false){
    for(const d of [0,5]){
      line(x-d,y,1,185);line(x+184+d,y,1,185);
      line(x,y-d,185,1);
      if(!open)line(x,y+184+d,185,1);
    }
    return room(x,y);
  }
  function model(rooms:PlanFeature[],detail:FineDetail={}){
    const paths=volumeFootprint(sheet,analysis,rooms,[],detail);
    const walls=traceVolumeWalls(sheet,paths,detail.ink);
    return {paths,walls};
  }
  return {frame,line,model,room};
}

describe('Fine parallel strokes on lightly printed sheets',()=>{
  it('keeps detached rooms separate, ignoring leaders and the sheet border',()=>{
    const {frame,line,model}=drawing();
    const rooms=[frame(80,120),frame(450,120)];
    line(20,40,740,1);line(20,740,740,1);
    line(20,40,1,700);line(760,40,1,700);
    line(30,212,700,1);line(108,235,122,2,0xff797979);
    const source=structuredClone(rooms);
    const {paths,walls}=model(rooms);
    expect(rooms).toEqual(source);
    expect(paths).toHaveLength(2);
    expect(covers(paths,20,24)).toBe(true);
    expect(covers(paths,68,24)).toBe(true);
    expect(covers(paths,43,24)).toBe(false);
    expect(walls.length).toBeGreaterThanOrEqual(8);
    expect(walls.some(l=>Math.abs(l.a.y-l.b.y)<.2&&l.a.y>21&&l.a.y<36)).toBe(false);
  });
  it('does not close a missing side, extrude an axis, or borrow strokes from a prior sheet',()=>{
    const {frame,model}=drawing();
    const good=frame(60,70),open=frame(360,70,true),other=frame(40,400);
    const detail:FineDetail={anchors:[{x:55,y:20}]};
    const {paths}=model([good,open,{...other,axis:true}],detail);
    expect(covers(paths,20,18)).toBe(true);
    expect(covers(paths,57,20)).toBe(false);
    expect(covers(paths,18,60)).toBe(false);
    expect(detail.ink).toBeDefined();
    expect(model([],detail).walls).toEqual([]);
    expect(detail.ink).toBeUndefined();
  });
  it('requires both an enclosed pocket and a local label before restoring a missing interior',()=>{
    const {frame,model}=drawing();
    const rooms=[frame(100,300),frame(478,300)];
    frame(289,300);
    expect(covers(model(rooms).paths,48,48)).toBe(false);
    const {paths}=model(rooms,{anchors:[{x:48,y:48},{x:48,y:15}]});
    expect(covers(paths,48,48)).toBe(true);
    expect(covers(paths,48,15)).toBe(false);
    expect(rooms).toHaveLength(2);
  });
  it('supports labelled rooms through open doors without filling doorways or detached patios',()=>{
    const {frame,line,model}=drawing();
    const rooms=[frame(100,300),frame(478,300)];
    frame(289,300);
    frame(290,35);
    const anchors=[{x:48,y:48},{x:48,y:15},{x:20,y:80},{x:82,y:85}];
    line(365,292,14,12,0xffffffff);
    const {paths,walls}=model(rooms,{anchors});
    expect(covers(paths,48,48)).toBe(true);
    expect(covers(paths,48,15)).toBe(false);
    expect(walls.some(l=>Math.abs(l.a.y-37)<1 && Math.abs(l.b.y-37)<1 &&
      Math.min(l.a.x,l.b.x)<46 && Math.max(l.a.x,l.b.x)>47)).toBe(false);
    line(329,292,108,12,0xffffffff);
    expect(covers(model(rooms,{anchors}).paths,48,48)).toBe(false);
  });
  it('does not treat a grid of single hairlines as structural support',()=>{
    const {room,line,model}=drawing();
    for(let d=40;d<=776;d+=184){
      line(40,d,737,1);line(d,40,1,737);
    }
    expect(model([room(40,40),room(224,40)]).paths).toEqual([]);
  });
  it('preserves a doorway between collinear pairs',()=>{
    const {frame,model,line}=drawing();
    const rooms=[frame(80,120),frame(450,120)];
    line(140,113,60,10,0xffffffff);
    const {paths,walls}=model(rooms);
    expect(covers(paths,22,25)).toBe(true);
    expect(walls.some(l=>Math.abs(l.a.y-15)<1 && Math.abs(l.b.y-15)<1 &&
      Math.min(l.a.x,l.b.x)<21 && Math.max(l.a.x,l.b.x)>21)).toBe(false);
  });
});

it('keeps an oblique envelope within the renderer budget without losing its slope',()=>{
  const width=1400,height=1100,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const a=530,b=360,c=Math.cos(16*Math.PI/180),s=Math.sin(16*Math.PI/180);
  for(let j=0;j<height;j++)for(let i=0;i<width;i++){
    const x=i-width/2,y=j-height/2;
    const d=Math.max(Math.abs(x*c+y*s)-a,Math.abs(y*c-x*s)-b);
    if(d>=0&&d<=6)pixels[j*width+i]=0xff000000;
  }
  const polygon=[[-a,-b],[a,-b],[a,b],[-a,b]].map(([x,y])=>({
    x:50+100*(x*c-y*s)/width,y:50+100*(y*c+x*s)/height,
  }));
  const paths=volumeFootprint({width,height,pixels},{width,height,features:[],lines:[]},
    [{id:'room',kind:'room',label:'',polygon,x:50,y:50}]);
  expect(paths).toHaveLength(1);
  expect(paths[0].length).toBeLessThanOrEqual(512);
  expect(covers(paths,50,50)).toBe(true);
  expect(covers(paths,20,18)).toBe(true);
  expect(covers(paths,80,18)).toBe(false);
});

it('never promotes a double window track between heavy jambs to a solid wall',()=>{
  const width=640,height=400;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const extra=new Uint8Array(width*height);
  const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
  const footprint=[point(40,70),point(590,70),point(590,335),point(40,335)];
  for(let y=70;y<74;y++){
    pixels.fill(0xff000000,y*width+40,y*width+240);
    pixels.fill(0xff000000,y*width+280,y*width+590);
    if(y===70||y===73)pixels.fill(0xff000000,y*width+240,y*width+280);
    if(y===71||y===72)extra.fill(1,y*width+240,y*width+280);
  }
  const lines=traceVolumeWalls({width,height,pixels},[footprint],extra);
  expect(lines).toHaveLength(2);
  expect(lines.every(l=>Math.max(l.a.x,l.b.x)<40 || Math.min(l.a.x,l.b.x)>41)).toBe(true);
  expect(extra[width*71+260]).toBe(1);
});
