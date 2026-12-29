import {describe,expect,it} from 'vitest';
import {traceSeating} from '../vercel-app/app/web/plan-reserve-workspace/volume-seating';

const size=220;
const point=(x:number,y:number)=>({x:x*100/size,y:y*100/size});
const slab=[point(12,12),point(208,12),point(208,208),point(12,208)];
const slider={a:point(24,170),b:point(196,170)};
const empty={sofas:[],armchairs:[],lowTables:[],sideTables:[],rugs:[]};

function print({cushions=true,frame=true,rug=true,table=true,chair=true,round=true,axis=false}={}){
  const pixels=new Uint32Array(size*size).fill(0xffffffff);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const outline=(a:number,b:number,c:number,d:number)=>
      x>=a&&x<=c&&y>=b&&y<=d&&(x===a||x===c||y===b||y===d);
    const mat=rug&&outline(75,64,141,147)&&!(y===64&&x>=119&&x<=132);
    const front=table&&outline(117,90,132,124);
    const side=round?Math.abs(Math.hypot(x-91,y-74)-5)<.65:outline(86,69,96,79);
    const u=(x-127)*.92+(y-65)*.39,v=(y-65)*.92-(x-127)*.39;
    const seat=chair&&((v<=0&&Math.abs(Math.hypot(u,v)-8)<.94)||
      (v>=0&&v<=8&&(Math.abs(Math.abs(u)-8)<.95||v>6.5&&Math.abs(u)<8)));
    const sofa=x>=76&&x<=105&&y>=84&&y<=129;
    const cushionsClear=cushions&&x>=78&&x<=84&&[92,107,122].some(t=>Math.abs(t-y)<=4);
    const panel=x>=86&&x<=104&&y>=85&&y<=128&&
      (x>91||y<88||y>103&&y<111||y>121);
    if(mat||front||side||seat||sofa&&!cushionsClear&&!panel&&(frame||x!==105)||axis&&y===95&&x>112)
      pixels[size*y+x]=0xff969696;
  }
  return {pixels,width:size,height:size};
}

describe('Measured living room furniture',()=>{
  it('requires individual cushions, a continuous frame and a supported interior',()=>{
    for(const flags of [{cushions:false},{frame:false}])
      expect(traceSeating(print(flags),[slab],[slider])).toEqual(empty);
    expect(traceSeating(print(),[slab,slab],[slider])).toEqual(empty);
    expect(traceSeating(print(),[slab],[])).toEqual(empty);
    expect(traceSeating({...print(),height:20},[slab],[slider])).toEqual(empty);
  });
  it.each([false,true])('keeps the measured direction and only one set across overlapping tracks, axis=%s',axis=>{
    const pieces=traceSeating(print({axis}),[slab],[slider,{a:slider.b,b:slider.a}]);
    for(const [kind,items] of Object.entries(pieces))expect(items,kind).toHaveLength(1);
    expect(pieces.sofas[0][0].x).toBeLessThan(pieces.sofas[0][3].x);
    expect(pieces.armchairs[0][0].y).toBeLessThan(pieces.armchairs[0][3].y);
  });
  it('does not fill in missing furniture, rectangular outlines or a missing rug',()=>{
    const bare=traceSeating(print({table:false,chair:false,round:false,rug:false}),[slab],[slider]);
    expect(bare.sofas).toHaveLength(1);
    expect({...bare,sofas:[]}).toEqual(empty);
    const partial=traceSeating(print({rug:false,chair:false}),[slab],[slider]);
    expect(partial.lowTables).toHaveLength(1);
    expect(partial.armchairs).toEqual([]);
    expect(partial.rugs).toEqual([]);
  });
});
