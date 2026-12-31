import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {fitServiceSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';
import {liveClosetFrames,liveClosetSymbols,wetLabelFrames} from '../vercel-app/app/web/plan-reserve-workspace/volume-closet-symbols';

const width=2000,height=1400;
function sample(turn=0,omit=''){
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const [dx,dy]=[[1,0],[0,1],[-1,0],[0,-1]][turn];
  const xy=(u:number,v:number)=>[550+u*dx-v*dy,460+u*dy+v*dx];
  const point=(u:number,v:number)=>{
    const [x,y]=xy(u,v);
    return {x:x*100/width,y:y*100/height};
  };
  function stroke(a:number,b:number,c:number,d:number,gray=0){
    for(let i=a;i<=c;i++)for(let j=b;j<=d;j++){
      const [x,y]=xy(i+.5,j+.5);
      pixels[Math.floor(y)*width+Math.floor(x)]=0xff000000+gray*0x010101;
    }
  }
  const ends=[0,37,77,116];
  if(omit!=='wall')stroke(0,-2,116,-1);
  if(omit!=='guide')stroke(0,22,116,22,175);
  for(const end of ends){
    if(omit==='divider'&&end===37||omit==='return'&&end===116)continue;
    stroke(end,0,end,23);
    stroke(end-1,0,end-1,23,130);
    stroke(end+1,0,end+1,23,130);
    if(omit==='bounded')stroke(end,24,end,50);
  }
  for(const [i,d] of [23,25,23].entries()){
    const depth=omit==='stagger'?23:d;
    if(omit==='panel'&&i===1)continue;
    stroke(ends[i]+1,depth,ends[i+1]-1,depth+1);
  }
  const polygon=[point(0,0),point(117,0),point(117,70),point(0,70)];
  const level:VolumeLevel={id:'mock',label:'test',width:width*1.5,height:height*1.5,pins:[],
    rooms:[{kind:'room',label:'Dressing',id:'room',polygon,...point(19,39)}],
    structuralWalls:[{a:point(0,-1),b:point(117,-1)}],
    footprints:[[point(-8,-8),point(125,-8),point(125,78),point(-8,78)]]};
  function mask(omit=''){
    stroke(5,21,14,57,255);
    stroke(5,21,5,57);
    stroke(6,21,6,57,124);
    if(omit!=='edge')stroke(14,21,14,57);
    stroke(15,21,15,57,124);
    stroke(5,22,14,22);
    stroke(15,23,15,24);
    stroke(5,57,14,57);
    if(omit!=='text')for(const v of [32,34,36,38,40,42,44])stroke(8,v,11,v);
    if(omit==='clear')stroke(8,25,11,45);
  }
  return {sheet:{pixels,width,height},level,point,stroke,mask};
}

describe('Live closet rows',()=>{
  it('orders the back and the staggered leaf of every measured bay in all orientations',()=>{
    for(const turn of [0,1,2,3]){
      const {sheet,level,point}=sample(turn);
      const items=liveClosetSymbols(sheet,level);
      expect(items).toHaveLength(3);
      for(const [index,[a,b,v]] of [[.5,37.5,24],[37.5,77.5,26],[77.5,116.5,24]].entries()){
        const pts=[point(a,0),point(b,0),point(b,v),point(a,v)];
        expect(items[index]).toEqual(['closetBay',pts.map(p=>[p.x,p.y])]);
      }
      expect(liveClosetFrames(sheet,level)).toEqual([]);
    }
  });
  it('requires a complete run with two tracks, a rear wall, guide, and closed returns',()=>{
    for(const omit of ['wall','stagger','guide','panel','divider','return','bounded']){
      const {sheet,level}=sample(1,omit);
      expect(liveClosetSymbols(sheet,level)).toEqual([]);
    }
    const {sheet,level,stroke,point}=sample();
    const gap=[{a:point(0,-1),b:point(38,-1)},{a:point(42,-1),b:point(117,-1)}];
    expect(liveClosetSymbols(sheet,{...level,structuralWalls:gap})).toEqual([]);
    stroke(43,25,47,26,255);
    expect(liveClosetSymbols(sheet,level)).toEqual([]);
  });
  it('measures a crossing number box only at the registered anchor, in PDF points',()=>{
    const {sheet,level,mask}=sample(3);
    mask();
    expect(liveClosetSymbols(sheet,level)).toHaveLength(3);
    expect(liveClosetFrames(sheet,level)).toEqual([[
      (550+22.5)*1.5,(460-15)*1.5,(550+57.5)*1.5,(460-6)*1.5]]);
    level.rooms[0].x+=.5;
    expect(liveClosetSymbols(sheet,level)).toEqual([]);
    expect(liveClosetFrames(sheet,level)).toEqual([]);
  });
  it('passes the complete row to placement and preserves a real passage or edited wall',()=>{
    const {sheet,level,point}=sample(1);
    const items=liveClosetSymbols(sheet,level);
    const packet={version:1,width:level.width,height:level.height,items};
    const divider={a:point(37.5,-1),b:point(37.5,26)};
    const walls=[...level.structuralWalls!,divider];
    const fitted=fitServiceSymbols({...level,structuralWalls:walls},packet);
    expect(fitted.fittings).toHaveLength(3);
    expect(fitted.structuralWalls).toEqual(level.structuralWalls);
    const door={a:point(87,12),b:point(87,38)};
    const fixed=[walls[0],{...divider,widthPct:.1}];
    expect(fitServiceSymbols({...level,structuralWalls:fixed},packet).structuralWalls).toEqual(fixed);
    for(const change of [{structuralWalls:walls,doors:[door]},
      {structuralWalls:[...walls,{...door,widthPct:.1}]}]){
      const blocked=fitServiceSymbols({...level,...change},packet);
      expect(blocked.structuralWalls).toEqual(change.structuralWalls);
      expect(blocked.pendingFittings).toHaveLength(3);
    }
  });
  it('refuses partial, blank or filled masks and unverified labels',()=>{
    for(const omit of ['edge','text','clear']){
      const {sheet,level,mask}=sample(3);
      mask(omit);
      expect(liveClosetSymbols(sheet,level)).toEqual([]);
      expect(liveClosetFrames(sheet,level)).toEqual([]);
    }
    const {sheet,level}=sample();
    for(const change of [{label:'WC'},{label:'Water closet'},{label:'Closet pasillo'},
      {axis:true},{candidate:true},{reference:'external'},{learned:true},{inferred:true}] as const){
      expect(liveClosetSymbols(sheet,{...level,rooms:[{...level.rooms[0],...change}]})).toEqual([]);
    }
    expect(liveClosetSymbols(sheet,{...level,footprints:[]})).toEqual([]);
    expect(liveClosetSymbols(sheet,{...level,structuralWalls:[]})).toEqual([]);
    expect(liveClosetSymbols(sheet,{...level,purpose:'ceiling'})).toEqual([]);
    expect(liveClosetSymbols(sheet,{...level,height:880})).toEqual([]);
    expect(liveClosetSymbols({...sheet,width:1200},level)).toEqual([]);
  });
});

it('recognises a softened shower number frame but never masks a plain rectangle',()=>{
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const mark=(x:number,y:number,gray=0)=>{pixels[y*width+x]=0xff000000+gray*0x010101;};
  for(let i=482;i<=517;i++)for(const y of [424,433]){
    mark(i,y,72);mark(i,y+1,125);
  }
  for(const x of [482,517])for(let y=424;y<=433;y++)mark(x,y);
  const room:VolumeLevel['rooms'][number]={kind:'room',label:'Shower',id:'s',x:25,y:30,
    polygon:[{x:23,y:29},{x:27,y:29},{x:27,y:33},{x:23,y:33}]};
  const page={width,height,pixels};
  expect(wetLabelFrames(page,[room])).toHaveLength(0);
  for(const x of [494,495,499,500,504,505])for(let y=427;y<=430;y++)mark(x,y);
  expect(wetLabelFrames(page,[room])).toHaveLength(1);
  expect(wetLabelFrames(page,[{...room,confirmed:true}])).toHaveLength(0);
  expect(wetLabelFrames(page,[{...room,label:'Office'}])).toHaveLength(0);
  mark(482,428,255);
  expect(wetLabelFrames(page,[room])).toHaveLength(0);
});
