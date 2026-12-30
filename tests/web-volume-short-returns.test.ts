import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {alignShortReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-short-returns';

function fixture(cap:boolean,angle:number,tilt=false){
  const w=256,h=224,pixels=new Uint32Array(w*h).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle),width=cap?15:24,dy=cap?1.8:2.6;
  const at=(x:number,y:number)=>({x:(128+x*c-y*s)*100/w,y:(112+x*s+y*c)*100/h});
  const l=(x:number,y:number,u:number,v:number)=>({a:at(x,y),b:at(u,v)});
  const end=l(width,dy,0,0),right=l(width,-67,width,cap?dy:54);
  const walls=cap?[l(0,0,0,-67),right,end]:[right,end];
  const level:VolumeLevel={id:'a',label:'',width:w,height:h,pins:[],rooms:[],structuralWalls:walls,
    doors:cap?[]:[l(-17,0,0,0)]};
  for(let i=0;i<h;i++)for(let j=0;j<w;j++){
    const x=(j+.5-128)*c+(i+.5-112)*s;
    const y=(i+.5-112)*c-(j+.5-128)*s-(tilt?x*dy/width:0);
    if(x>=-1&&x<width+1&&((cap&&y>=-2.9&&y<.66)||
      (!cap&&(Math.abs(y)<.8||Math.abs(y-3)<.8))))pixels[i*w+j]=0xff111111;
  }
  return {sheet:{width:w,height:h,pixels},level,at,l,walls};
}

describe('Short returns constrained by the drawing',()=>{
  it.each([.13,-.41,2.1])('keeps the door pivot and projects onto the printed receiver at %s',angle=>{
    const {sheet,level,walls,at}=fixture(false,angle);
    const fixed=alignShortReturns(sheet,level);
    expect(fixed[0]).toBe(walls[0]);
    expect(fixed[1].a.x).toBeCloseTo(at(24,0).x,8);
    expect(fixed[1].a.y).toBeCloseTo(at(24,0).y,8);
    expect(fixed[1].b).toBe(walls[1].b);
    expect(alignShortReturns(sheet,{...level,structuralWalls:fixed})).toBe(fixed);
    expect(alignShortReturns(sheet,{...level,doors:[]})).toBe(walls);
  });
  it.each([.27,-.53,1.81])('trims an overrun with a shared end and a clear outside edge at %s',angle=>{
    const {sheet,level,walls,at,l}=fixture(true,angle);
    const fixed=alignShortReturns(sheet,level);
    expect(fixed[0]).toBe(walls[0]);
    expect(fixed[1].b).toBe(fixed[2].a);
    expect(fixed[2].a.x).toBeCloseTo(at(15,0).x,8);
    expect(fixed[2].a.y).toBeCloseTo(at(15,0).y,8);
    expect(fixed[2].b).toBe(walls[2].b);
    expect(alignShortReturns(sheet,{...level,structuralWalls:fixed})).toBe(fixed);
    expect(alignShortReturns(sheet,{...level,passages:[l(15,1.8,15,20)]})).toBe(walls);
  });
  it.each([true,false])('leaves printed oblique strokes and missing evidence unchanged, cap %s',cap=>{
    const {sheet,level,walls}=fixture(cap,-.37,true);
    expect(alignShortReturns(sheet,level)).toBe(walls);
    sheet.pixels.fill(0xffffffff);
    expect(alignShortReturns(sheet,level)).toBe(walls);
  });
});
