import {it,expect,describe} from 'vitest';
import type { PlanAnalysis,PlanFeature } from '../lib/copilot/plan-intelligence';
import { completeReturns, measuredBays, type Bay } from '../vercel-app/app/web/plan-reserve-workspace/volume-bays';
import { volumeFootprint } from '../vercel-app/app/web/plan-reserve-workspace/volume-footprint';
import { insideRoom } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function suite(angle:number){
  const w=800,pixels=new Uint32Array(w*w).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(400+x*c+y*s)/8,y:(400+x*s-y*c)/8});
  const rect=(x:number,y:number,width:number,depth:number)=>[
    point(x,y),point(x+width,y),point(x+width,y-depth),point(x,y-depth),
  ];
  const fill=(a:number,b:number,right:number,end:number,color=0xff000000)=>{
    for(let i=220;i<580;i++)for(let j=220;j<580;j++){
      const x=(i-400)*c+(j-400)*s,y=(i-400)*s-(j-400)*c;
      if(x>=a&&x<right&&y>=b&&y<end)pixels[j*w+i]=color;
    }
  };
  fill(-3,-25,0,120);fill(79,-25,83,120);fill(-2,117,82,120);
  fill(-3,-25,83,-22);fill(-3,0,83,6);
  const sheet={width:w,height:w,pixels};
  const analysis:PlanAnalysis={width:w,height:w,features:[],lines:[],interiors:[
    {...point(40,-11),polygon:rect(0,0,80,22),clue:'closed'},
    {...point(17,89),polygon:rect(2,115,31,53),clue:'door'},
    {...point(58,23),polygon:rect(45,40,30,30),clue:'bath'},
    {...point(17,29),polygon:rect(2,55,31,47),clue:'closed'},
  ]};
  const room:PlanFeature={id:'a',kind:'room',label:'',...point(17,58),polygon:rect(2,115,31,106)};
  return {sheet,analysis,room,fill,point,detect:()=>measuredBays(sheet,analysis,[room])};
}

describe('Printed bay with a partial floor mask',()=>{
  it.each([0,.045,-.21])('restores a lateral strip at angle %s without walling the glazed frontage',angle=>{
    const {sheet,analysis,room,point}=suite(angle);
    const bays:Bay[]=[];
    const slab=volumeFootprint(sheet,analysis,[room],bays);
    expect(bays).toHaveLength(1);
    expect(slab.filter(r=>insideRoom(point(63,55),r))).toHaveLength(1);
    expect(slab.some(r=>insideRoom(point(94,55),r))).toBe(false);
    const existing=[{a:point(34,12),b:point(34,94)}];
    const walls=completeReturns(sheet,existing,bays);
    expect(walls).toHaveLength(4);
    expect(existing).toHaveLength(1);
    expect(bays[0].returns).toHaveLength(3);
  });
  it('refuses an actual opening on the side or a broken transverse track',()=>{
    const a=suite(.06),b=suite(-.07);
    a.fill(73,24,90,35,0xffffffff);
    b.fill(15,-3,42,12,0xffffffff);
    expect(a.detect()).toEqual([]);
    expect(b.detect()).toEqual([]);
  });
  it('leaves a confirmed boundary and an empty bay untouched',()=>{
    const a=suite(.11),b=suite(-.11);
    a.room.confirmed=true;
    b.analysis.interiors!.splice(2,1);
    expect(a.detect()).toEqual([]);
    expect(b.detect()).toEqual([]);
  });
});
