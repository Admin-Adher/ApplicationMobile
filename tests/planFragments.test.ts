import {describe,expect,it} from 'vitest';
import {withoutFurniture} from '../lib/copilot/plan-fragments';
import type {Interior,PlanFeature} from '../lib/copilot/plan-intelligence';

function floor(){
  const width=1000,height=1000;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function paint(x:number,y:number,w:number,h:number,ink:number){
    for(let i=y;i<y+h;i++)pixels.fill(ink,i*width+x,i*width+x+w);
  }
  const grey=0xff858585,black=0xff000000;
  paint(300,300,100,2,grey);
  paint(300,397,100,3,black);
  paint(300,300,3,100,black);
  paint(397,300,3,100,black);
  const known:PlanFeature[]=Array.from({length:8},(_,i)=>({
    x:60,y:10+i*8,id:'r'+i,label:'Room A'+i,kind:'room',
  }));
  const polygon=[{x:30,y:30},{x:40,y:30},{x:40,y:40},{x:30,y:40}];
  const area:Interior={x:35,y:35,polygon,clue:'closed'};
  return {sheet:{width,height,pixels},known,area,paint,grey,black};
}

describe('Furniture against technical room walls',()=>{
  it('discards grey appliances that would close a false room, on either pass',()=>{
    const {sheet,known,area}=floor();
    const before=sheet.pixels.slice();
    const input:Interior[]=[area,{...area,clue:'door',supplement:true}];
    expect(withoutFurniture(sheet,known,input)).toEqual([]);
    expect(input).toHaveLength(2);
    expect(sheet.pixels.every((x,i)=>x===before[i])).toBe(true);
    expect(withoutFurniture(sheet,known,[{...area,polygon:area.polygon!.slice().reverse()}])).toEqual([]);
  });
  it('retains dark walls interrupted by an opening and ordinary pale drawings',()=>{
    const {sheet,known,area,paint,black,grey}=floor();
    paint(300,300,60,2,black);
    expect(withoutFurniture(sheet,known,[area])).toEqual([area]);
    paint(300,300,100,100,grey);
    expect(withoutFurniture(sheet,known,[area])).toEqual([area]);
  });
  it('protects printed labels, special clues and prior independent evidence',()=>{
    const {sheet,known,area}=floor();
    const protectedAreas:Interior[]=[{...area,clue:'bed'},{...area,terrace:true},
      {...area,wet:true},{...area,sanitary:true},{...area,outlineFor:'anchor'}];
    expect(withoutFurniture(sheet,known,protectedAreas)).toEqual(protectedAreas);
    expect(withoutFurniture(sheet,[...known,{...known[0],x:35,y:35}],[area])).toEqual([area]);
  });
  it('abstains without eight distinct printed codes and on invalid input',()=>{
    const {sheet,known,area}=floor();
    expect(withoutFurniture(sheet,known.slice(1),[area])).toEqual([area]);
    expect(withoutFurniture(sheet,known.map(f=>({...f,label:'Unit A1'})),[area])).toEqual([area]);
    expect(withoutFurniture(sheet,known.map(f=>({...f,candidate:true})),[area])).toEqual([area]);
    expect(withoutFurniture({...sheet,pixels:new Uint32Array(2)},known,[area])).toEqual([area]);
    const invalid={...area,polygon:area.polygon!.map((p,i)=>i===1?{x:Infinity,y:p.y}:p)};
    expect(withoutFurniture(sheet,known,[invalid])).toEqual([invalid]);
  });
});
