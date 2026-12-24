import {describe,it,expect} from 'vitest';
import { roomEnclosures } from '../lib/copilot/plan-enclosures';
import type { Fixture, Wall } from '../lib/copilot/plan-fixtures';
import { inside } from '../lib/copilot/plan-extract-raster';

const view={width:400,height:300,transform:[1,0,0,1,0,0]};
function draw(){
  const {width:w,height:h}=view;
  const pixels=new Uint32Array(w*h).fill(0xffffffff);
  const walls:Wall[]=[];
  function line(x:number,y:number,u:number,v:number){
    for(let i=Math.min(x,u);i<=Math.max(x,u);i++)
      for(let j=Math.min(y,v);j<=Math.max(y,v);j++)pixels[j*w+i]=0xff000000;
    walls.push({a:{x:x/4,y:y/4},b:{x:u/4,y:v/4},weight:.04});
  }
  function box(x:number,y:number,u:number,v:number,double=true){
    for(const d of double?[0,3]:[0]){
      line(x+d,y+d,u-d,y+d);line(x+d,v-d,u-d,v-d);
      line(x+d,y+d,x+d,v-d);line(u-d,y+d,u-d,v-d);
    }
  }
  const sheet={width:w,height:h,pixels};
  const scan=(lines:[number,number,string][]=[])=>
    roomEnclosures(sheet,view,[],lines);
  const cad=(fixtures:Fixture[]=[])=>roomEnclosures(sheet,view,walls,[],fixtures);
  return {sheet,walls,line,box,scan,cad};
}

describe('Unnamed enclosures',()=>{
  it('finds double partitions without any text, vectors or pins',()=>{
    const r=draw();
    r.box(40,40,130,120); r.box(130,40,220,120);
    const original=r.sheet.pixels.slice();
    for(const q of [r.scan(),r.cad()]){
      expect(q).toHaveLength(2);
      expect(q.filter(p=>inside({x:20,y:25},p))).toHaveLength(1);
      expect(q.filter(p=>inside({x:45,y:25},p))).toHaveLength(1);
    }
    expect(r.sheet.pixels.every((v,i)=>v===original[i])).toBe(true);
  });
  it('excludes a legend, a row of table cells and furniture frames',()=>{
    const r=draw();
    r.box(30,40,130,135);
    r.box(190,40,280,130,false);
    for(let x=30;x<300;x+=70)r.box(x,185,x+70,240);
    expect(r.scan([[20,25,'LEGEND']])).toEqual([]);
  });
  it('does not fill an opening until a real threshold bounds it',()=>{
    const r=draw();
    for(const d of [0,3]){
      r.line(40+d,40+d,160-d,40+d);
      r.line(40+d,40+d,40+d,130-d);r.line(160-d,40+d,160-d,130-d);
      r.line(40+d,130-d,85,130-d);r.line(115,130-d,160-d,130-d);
    }
    expect(r.cad()).toEqual([]);
    const shapes=r.cad([{kind:'door',size:7.5,x:25,y:43,
      hinge:{x:85/4,y:43},edge:{x:115/4,y:43}}]);
    expect(shapes).toHaveLength(1);
    expect(inside({x:25,y:25},shapes[0])).toBe(true);
  });
  it('lowers the size threshold only with a sanitary fixture inside the cabin',()=>{
    const r=draw();
    r.box(100,80,114,94);
    const center={x:107/4,y:87/3,size:1};
    expect(r.cad()).toEqual([]);
    expect(r.cad([{...center,kind:'door'}])).toEqual([]);
    expect(r.cad([{...center,kind:'bed'}])).toEqual([]);
    expect(r.cad([{...center,kind:'wc',x:52}])).toEqual([]);
    expect(r.cad([{...center,kind:'wc'}])).toHaveLength(1);
  });
  it('ignores hidden vectors and malformed rasters',()=>{
    const r=draw();
    r.box(50,50,175,145);
    r.sheet.pixels.fill(0xffffffff);
    expect(r.cad()).toEqual([]);
    expect(roomEnclosures({...r.sheet,width:399},view,r.walls,[])).toEqual([]);
  });
});

it('separates repeated stepped bays in mixed pen weights from a double-line grid',()=>{
  const grid=draw(),bays=draw();
  for(let x=30;x<300;x+=70){
    grid.box(x,80,x+70,140);
    for(const d of [0,3]){
      bays.line(x+d,80+d,x+70-d,80+d);
      bays.line(x+d,80+d,x+d,140-d);
      bays.line(x+70-d,80+d,x+70-d,140-d);
      bays.line(x+d,140-d,x+22-d,140-d);
      bays.line(x+22-d,140-d,x+22-d,130-d);
      bays.line(x+22-d,130-d,x+40+d,130-d);
      bays.line(x+40+d,140-d,x+40+d,130-d);
      bays.line(x+40+d,140-d,x+70-d,140-d);
    }
  }
  for(const r of [grid,bays])for(const w of r.walls)if(w.a.x===w.b.x)w.weight=.01;
  expect(grid.cad()).toEqual([]);
  expect(bays.cad()).toHaveLength(4);
  bays.sheet.pixels.fill(0xffffffff);
  expect(bays.cad()).toEqual([]);
});
