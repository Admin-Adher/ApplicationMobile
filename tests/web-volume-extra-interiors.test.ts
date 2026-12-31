import {describe,expect,it} from 'vitest';
import {extraInteriors} from '../vercel-app/app/web/plan-reserve-workspace/volume-extra-interiors';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const box=(x:number,y:number,w:number,h:number)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
const wall={a:{x:1,y:1},b:{x:1,y:99}};

// Synthetic drawing. Rotate the source pixels, keeping the sheet rectangular.
function fixture(turn=0,omit='',guests=0){
  const width=240,height=200,pixels=new Uint32Array(width*height).fill(0xffffffff);
  function paint(x:number,y:number){
    for(let i=0;i<turn;i++)[x,y]=[-y,x];
    pixels[width/2+Math.round(x)+(height/2+Math.round(y))*width]=0xff000000;
  }
  function outline(l:number,t:number,r:number,b:number){
    for(let i=l;i<=r;i++){paint(i,t);paint(i,b);}
    for(let j=t;j<=b;j++){paint(l,j);paint(r,j);}
  }
  if(omit!=='table')outline(-29,-43,29,-12);
  if(omit!=='keyboard')outline(-3,-27,10,-22);
  for(let i=0;i<(omit==='spoke'?4:5);i++){
    const angle=i*Math.PI*2/5;
    for(let j=0;j<=16;j+=.25)for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++){
      paint(j*Math.sin(angle)+a,-j*Math.cos(angle)+b);
    }
  }
  if(omit==='gaps')for(let x=-15;x<=15;x++)for(let y=-15;y<=15;y++)paint(x,y);
  for(let i=0;i<guests;i++){
    const u=i*30-15;
    outline(u-11,-75,u+11,-53);
    for(const a of [-1,1])for(const b of [-1,1]){
      paint(u+10*a,-64+10*b);paint(u+9*a,-64+10*b);
    }
    if(omit!=='backrest')for(let x=-9;x<=9;x++)paint(u+x,-78);
  }
  const level:VolumeLevel={width,height,id:'floor',label:'Floor',pins:[],footprints:[box(1,1,98,98)],
    structuralWalls:[wall],rooms:[{id:'room',kind:'room',label:'Bureau',x:50,y:50,polygon:box(2,2,96,96)}]};
  return {sheet:{width,height,pixels},level};
}

describe('Office symbols on the visible sheet',()=>{
  it.each([0,1,2,3])('keeps the working edge facing the chair after %d quarter turns',turn=>{
    const {sheet,level}=fixture(turn);
    const items=extraInteriors(sheet,level);
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('desk');
    expect(items[0].room).toBe('Bureau');
    const [a,b,c,d]=items[0].ring;
    expect((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)).toBeGreaterThan(0);
    expect([d.y-a.y,a.x-d.x,a.y-d.y,d.x-a.x][turn]).toBeGreaterThan(0);
    expect(extraInteriors(sheet,{...level,fittings:items})).toEqual([]);
  });
  it.each(['table','keyboard','spoke','gaps'])('requires independent evidence, missing %s',missing=>{
    const {sheet,level}=fixture(0,missing);
    expect(extraInteriors(sheet,level)).toEqual([]);
  });
  it('only adds paired visitor seats with backs, at the same scale as an accepted desk',()=>{
    for(const [omit,n,expected] of [['',2,2],['',1,0],['backrest',2,0],['keyboard',2,0]] as const){
      const {sheet,level}=fixture(0,omit,n);
      const seats=extraInteriors(sheet,level).filter(i=>i.kind==='chair');
      expect(seats).toHaveLength(expected);
      for(const {ring} of seats)expect(ring[0].y).toBeGreaterThan(ring[3].y);
    }
  });
  it('rejects slab holes, walls, circulation, other furniture and unverified rooms',()=>{
    const {sheet,level}=fixture(),room=level.rooms[0];
    const divider={a:{x:50,y:10},b:{x:50,y:65}};
    for(const changes of [
      {purpose:'ceiling' as const},{footprints:[box(1,1,98,98),box(49,43,2,2)]},
      {structuralWalls:[divider]},{doors:[divider]},{tables:[box(41,36,4,4)]},
      {rooms:[{...room,label:'Office corridor'}]},{rooms:[{...room,candidate:true as const}]},
      {rooms:[room,{...room,id:'other',polygon:box(48,38,5,5)}]},{width:level.height}
    ])expect(extraInteriors(sheet,{...level,...changes})).toEqual([]);
  });
});
