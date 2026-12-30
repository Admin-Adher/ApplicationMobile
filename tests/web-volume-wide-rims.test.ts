import {describe,expect,it} from 'vitest';
import {volumeFootprint,type FloorDetail} from '../vercel-app/app/web/plan-reserve-workspace/volume-footprint';
import {insideRoom} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import type {PlanFeature,PlanAnalysis} from '../lib/copilot/plan-intelligence';

function exercise(omit=''){
  const width=1600,height=800,pixels=new Uint32Array(width*height).fill(0xffffffff);
  function stroke(x:number,y:number,a:number,b:number){
    for(let i=y;i<b;i++)pixels.fill(0xff191919,i*width+x,i*width+a);
  }
  const p=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
  const room=(id:string,x:number,y:number,a:number,b:number):PlanFeature=>({
    kind:'room',label:id,id,...p((x+a)/2,(y+b)/2),polygon:[p(x,y),p(a,y),p(a,b),p(x,b)],
  });
  const panels=[room('Left',184,104,496,656),room('Upper',498,104,760,298),room('Lower',498,502,760,656)];
  stroke(180,100,184,660);
  stroke(180,100,764,104);
  stroke(180,656,764,660);
  stroke(496,100,498,660);
  stroke(498,298,760,300);
  stroke(498,500,760,502);
  stroke(760,100,764,300);
  stroke(760,500,764,660);
  if(omit!=='side')stroke(760,300,omit==='hairline'?761:764,500);
  if(omit!=='blank')stroke(626,398,634,402);
  const local=room('Interior',500,300,760,500);
  const detail:FloorDetail={corrections:omit==='missing'?[]:[local]};
  const analysis:PlanAnalysis={width,height,features:panels,lines:omit==='void'?[[local.x,local.y,'VOID']]:[]};
  const base=volumeFootprint({width,height,pixels},analysis,panels,[],detail);
  const occupied=(rings:ReturnType<typeof volumeFootprint>,point:ReturnType<typeof p>)=>
    rings.reduce((ok,ring)=>ok!==insideRoom(point,ring),false);
  return {before:occupied(base,local),after:occupied(detail.restored??base,local),
    outside:occupied(detail.restored??base,p(800,400))};
}

describe('Room contours set back from the printed wall face',()=>{
  it('uses four thick side traces without extending outside the room',()=>{
    expect(exercise()).toEqual({before:false,after:true,outside:false});
  });
  it.each(['missing','side','hairline','void','blank'])('vetoes %s evidence',omit=>{
    expect(exercise(omit)).toEqual({before:false,after:false,outside:false});
  });
});
