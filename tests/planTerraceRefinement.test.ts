import {describe,expect,it} from 'vitest';
import {refineTerraces} from '../lib/copilot/plan-terrace';
import type {PlanFeature} from '../lib/copilot/plan-intelligence';

function fixture(rotated=false){
  const width=640,height=640;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const position=(x:number,y:number)=>rotated?x*width+y:y*width+x;
  function paint(x:number,y:number,w:number,h:number,value=0xff000000){
    for(let i=x;i<x+w;i++)for(let j=y;j<y+h;j++)pixels[position(i,j)]=value;
  }
  for(const x of [142,150,240,248])paint(x,110,1,191);
  for(const y of [110,220,300])paint(150,y,91,1);
  function point(x:number,y:number){
    const u=Math.round(x*100000/width)/1000,v=Math.round(y*100000/height)/1000;
    return rotated?{x:v,y:u}:{x:u,y:v};
  }
  const poly=(y:number)=>[point(151,111),point(239,111),point(239,y),point(151,y)];
  const room:PlanFeature={id:'a',kind:'room',label:'TERRASSE',...point(195,155),polygon:poly(219)};
  return {sheet:{width,height,pixels},room,paint,point,poly};
}

describe('Printed terrace refinement',()=>{
  it('traces supported ends past a single thin dimension rule in either orientation',()=>{
    for(const rotated of [false,true]){
      const {room,sheet,poly,paint}=fixture(rotated);
      const old={...room};
      // A small gap with a supported continuation on the opposite face.
      paint(240,190,1,3,0xffffffff);
      const before=sheet.pixels.slice();
      refineTerraces(sheet,[room]);
      expect(room).toEqual({...old,polygon:poly(299)});
      expect(before.every((p,i)=>p===sheet.pixels[i])).toBe(true);
    }
  });
  it('does not extend across partitions, missing ends, single faces or another room',()=>{
    for(const kind of ['partition','double','open','single','other','overlap']){
      const {room,sheet,paint,point,poly}=fixture();
      const rooms=[room];
      if(kind==='partition')paint(150,221,91,2);
      if(kind==='double')paint(150,225,91,1);
      if(kind==='open')paint(152,300,87,1,0xffffffff);
      if(kind==='single')paint(142,110,1,191,0xffffffff);
      if(kind==='other')rooms.push({id:'b',kind:'room',label:'Kitchen',...point(200,265)});
      if(kind==='overlap')rooms.push({id:'c',kind:'room',label:'Room',...point(300,280),
        polygon:[point(210,260),point(340,260),point(340,290),point(210,290)]});
      refineTerraces(sheet,rooms);
      expect(room.polygon,kind).toEqual(poly(219));
    }
  });
  it('respects manual decisions, projected areas, other rooms and invalid raster sizes',()=>{
    const {sheet,room}=fixture();
    for(const patch of [{confirmed:true},{candidate:true},{reference:'sheet'},{inferred:true},{label:'Kitchen'}] as const){
      const other={...room,...patch};
      refineTerraces(sheet,[other]);
      expect(other.polygon).toBe(room.polygon);
    }
    const before=room.polygon;
    refineTerraces({...sheet,width:512},[room]);
    expect(room.polygon).toBe(before);
  });
});
