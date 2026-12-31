import {describe,expect,it} from 'vitest';
import type {SheetPixels} from '../lib/copilot/plan-extract-raster';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {fitServiceSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';
import {liveShowerSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-shower-symbols';

function drawing(rotation=0,omit=''){
  const width=2000,height=300;
  const sheet:SheetPixels={width,height,pixels:new Uint32Array(width*height).fill(0xffffffff)};
  function turn(x:number,y:number){
    for(let i=0;i<rotation;i++)[x,y]=[-y,x];
    return {x:x+500,y:y+150};
  }
  function mark(x:number,y:number){
    const p=turn(x,y);
    sheet.pixels[Math.floor(p.y)*width+Math.floor(p.x)]=0xff272727;
  }
  function line(l:number,t:number,r:number,b:number){
    for(let y=t;y<b;y++)for(let x=l;x<r;x++)mark(x+.5,y+.5);
  }
  const rectangle=(w:number,h:number)=>[[-w,-h],[w,-h],[w,h],[-w,h]].map(([x,y])=>{
    const p=turn(x,y);
    return {x:p.x*100/width,y:p.y*100/height};
  });
  const frame=rectangle(65,65);
  const level:VolumeLevel={id:'synthetic',label:'level',pins:[],width,height,
    rooms:[{id:'room',kind:'room',x:25,y:50,label:'DOUCHE',polygon:rectangle(28,20)}],
    footprints:[frame],structuralWalls:[{a:frame[0],b:frame[1]}]};
  // Two arcs around a smaller central stroke. Rotate the entire drawing,
  // including walls and labels, without copying a source bitmap.
  for(const sign of [-1,1]){
    if(sign===1&&omit==='arc')continue;
    for(let i=0;i<=30;i++){
      const angle=Math.PI*i/60;
      mark(sign*4.6*Math.cos(angle),sign*4.6*Math.sin(angle));
    }
  }
  if(omit!=='centre'){
    line(-2,0,2,1);
    line(-2,-1,-1,0);
    line(1,-1,2,0);
  }
  if(omit!=='wall')line(-28,21,28,24);
  if(omit!=='hose')line(-8,18,4,20);
  if(omit!=='valve')line(2,15,4,19);
  if(omit==='two'){
    line(-28,-24,28,-21);
    line(-8,-20,4,-18);
    line(2,-19,4,-15);
  }
  return {sheet,level,turn};
}

describe('Live shower fitting evidence',()=>{
  it('keeps the mark centred and puts edge AB at the controls in all four orientations',()=>{
    for(let q=0;q<4;q++){
      const {sheet,level,turn}=drawing(q);
      const items=liveShowerSymbols(sheet,level);
      expect(items).toHaveLength(1);
      const [kind,ring]=items[0];
      expect(kind).toBe('shower');
      const [a,b,c]=ring,wall=turn(0,19.5);
      expect((a[0]+c[0])/2).toBeCloseTo(25);
      expect((a[1]+c[1])/2).toBeCloseTo(50);
      expect((a[0]+b[0])*sheet.width/200).toBeCloseTo(wall.x);
      expect((a[1]+b[1])*sheet.height/200).toBeCloseTo(wall.y);
      const packet={version:1,width:level.width,height:level.height,items};
      expect(fitServiceSymbols(level,packet).fittings?.[0].kind).toBe('shower');
    }
  });

  it('requires both arcs, centre, hose, projecting valve and one unambiguous wall',()=>{
    for(const missing of ['arc','centre','hose','valve','wall','two']){
      const {sheet,level}=drawing(0,missing);
      expect(liveShowerSymbols(sheet,level)).toEqual([]);
    }
  });

  it('rejects exterior, inferred, unlabelled and ceiling contexts even with matching pixels',()=>{
    const {sheet,level}=drawing();
    for(const label of ['DUCHA EXTERNA','Terrace shower','WC','Office','']){
      expect(liveShowerSymbols(sheet,{...level,rooms:[{...level.rooms[0],label}]})).toEqual([]);
    }
    expect(liveShowerSymbols(sheet,{...level,purpose:'ceiling'})).toEqual([]);
    expect(liveShowerSymbols(sheet,{...level,rooms:[{...level.rooms[0],inferred:true}]})).toEqual([]);
    expect(liveShowerSymbols({...sheet,width:1000},level)).toEqual([]);
  });
});
