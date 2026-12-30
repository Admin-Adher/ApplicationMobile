import {describe,expect,it} from 'vitest';
import type {PlanFeature} from '../lib/copilot/plan-intelligence';
import {traceBeds} from '../vercel-app/app/web/plan-reserve-workspace/volume-furniture';

type Variant='fold'|'plain'|'one pillow'|'shelf'|'no foot'|'no side'|'no lamp'|'hatching';

function draw(variant:Variant='fold',angle=0){
  const width=768,height=512;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>[Math.round(240+(x-110)*c-(y-144)*s),Math.round(240+(x-110)*s+(y-144)*c)];
  function stroke(x:number,y:number,u:number,v:number){
    const n=4*Math.max(Math.abs(x-u),Math.abs(y-v));
    for(let i=0;i<=n;i++){
      const [a,b]=point(x+(u-x)*i/n,y+(v-y)*i/n);
      pixels[b*width+a]=0xffbbbbbb;
    }
  }
  function pillow(y:number){
    stroke(105,y,115,y);stroke(115,y,115,y+18);
    stroke(115,y+18,105,y+18);stroke(105,y+18,105,y);
  }
  if(variant!=='plain'){
    pillow(124);
    if(variant!=='one pillow')pillow(146);
    stroke(116,122,variant==='shelf'?116:122,166);
  }
  stroke(103,122,103,166);
  for(const y of variant==='no side'?[122]:[122,166]){
    stroke(103,y,122,y);stroke(132,y,138,y);stroke(146,y,152,y);
  }
  if(variant!=='no foot')for(const y of [122,141,160])stroke(152,y,152,y+6);
  if(variant==='hatching')for(let x=127;x<152;x+=3)stroke(x,122,x,166);
  if(variant!=='no lamp')for(let i=-4;i<=4;i++)for(let j=-4;j<=4;j++)if(i*i+j*j<=16){
    const [a,b]=point(110+i,112+j);
    pixels[b*width+a]=0xff222222;
  }
  const polygon=[{x:10,y:15},{x:80,y:15},{x:80,y:90},{x:10,y:90}];
  const rooms:PlanFeature[]=[{id:'room',kind:'room',label:'',x:30,y:50,polygon}];
  return {raster:{width,height,pixels},rooms,polygon};
}

describe('dashed bed symbols with a pair of pillows and a shallow fold',()=>{
  it.each([0,Math.PI/2,Math.PI,.30])('follows the foot at rotation %f',angle=>{
    const {raster,rooms,polygon}=draw('fold',angle);
    const beds=traceBeds(raster,rooms,[polygon]);
    expect(beds).toHaveLength(1);
    const [head,,,foot]=beds[0];
    const x=(foot.x-head.x)*raster.width/100,y=(foot.y-head.y)*raster.height/100;
    expect(Math.abs(x-49*Math.cos(angle))).toBeLessThan(3);
    expect(Math.abs(y-49*Math.sin(angle))).toBeLessThan(3);
  });
  it.each(['plain','one pillow','shelf','no foot','no side','no lamp','hatching'] as const)('rejects %s',variant=>{
    const {raster,rooms,polygon}=draw(variant);
    expect(traceBeds(raster,rooms,[polygon])).toEqual([]);
  });
  it('rejects missing slabs, cutouts and a footprint extending beyond its room',()=>{
    const {raster,rooms,polygon}=draw();
    const clipped=polygon.map(p=>({...p,x:Math.min(p.x,34)}));
    expect(traceBeds(raster,rooms,[])).toEqual([]);
    expect(traceBeds(raster,rooms,[polygon,clipped])).toEqual([]);
    expect(traceBeds(raster,[{...rooms[0],polygon:clipped}],[polygon])).toEqual([]);
  });
});
