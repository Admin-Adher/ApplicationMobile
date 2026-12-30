import {describe,expect,it} from 'vitest';
import type {PlanAnalysis,PlanFeature} from '../lib/copilot/plan-intelligence';
import {pairedBays} from '../vercel-app/app/web/plan-reserve-workspace/volume-paired-bays';
import {volumeFootprint} from '../vercel-app/app/web/plan-reserve-workspace/volume-footprint';
import {insideRoom} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

type Variation='normal'|'missing side'|'missing end'|'open threshold'|'blank'|'short'|
  'intermediate wall'|'terrace'|'terrace crossing'|'detached'|'already covered'|'occupied';

function drawing(angle:number,variant:Variation='normal',width=100){
  const w=1000,pixels=new Uint32Array(w*w).fill(0xffffffff),slab=new Uint8Array(w*w);
  const sheet={width:w,height:w,pixels};
  const analysis:PlanAnalysis={width:w,height:w,features:[],lines:[],interiors:[]};
  const rooms:PlanFeature[]=[];
  function wing(dx:number,theta:number,kind:Variation){
    const c=Math.cos(theta),s=Math.sin(theta);
    const point=(x:number,y:number)=>({x:(dx+x*c+y*s)/10,y:(500+x*s-y*c)/10});
    const rect=(x:number,y:number,u:number,v:number)=>[point(x,y),point(u,y),point(u,v),point(x,v)];
    const depth=width*(kind==='short'?1.22:1.55),short=width*.74;
    const floor=rect(0,0,width,-short);
    analysis.interiors!.push({...point(width/2,-short/2),polygon:floor,clue:'closed'});
    rooms.push({id:String(dx),...point(width/2,-short/2),polygon:floor,kind:'room',label:''});
    if(kind==='terrace'||kind==='terrace crossing'||kind==='occupied'){
      const crossing=kind==='terrace crossing';
      analysis.interiors!.push({...point(width/2,crossing?depth+12:depth/2),clue:'closed',
        terrace:kind!=='occupied'?true:undefined,polygon:rect(0,crossing?depth-10:0,width,depth+30)});
    }
    function fill(a:number,b:number,u:number,v:number,paint=false){
      const ps=rect(a,b,u,v),xs=ps.map(p=>p.x*10),ys=ps.map(p=>p.y*10);
      for(let j=Math.floor(Math.min(...ys));j<=Math.ceil(Math.max(...ys));j++){
        for(let i=Math.floor(Math.min(...xs));i<=Math.ceil(Math.max(...xs));i++){
          const x=(i+.5-dx)*c+(j+.5-500)*s,y=(i+.5-dx)*s-(j+.5-500)*c;
          if(x<a||x>u||y<b||y>v)continue;
          if(paint)slab[j*w+i]=1;
          else pixels[j*w+i]=0xff333333;
        }
      }
    }
    fill(0,-short,width,0,true);
    if(kind!=='detached')fill(-width*.4,0,0,depth,true);
    if(kind==='already covered')fill(0,0,width,depth,true);
    if(kind!=='open threshold')fill(-3,0,width+3,5);
    fill(-3,-short-4,width+3,-short);
    fill(-3,-short,1,depth+2);
    fill(width-1,-short,width+3,kind==='missing side'?depth/2:depth+2);
    if(kind!=='missing end')fill(-3,depth-2,width+3,depth+2);
    if(kind==='intermediate wall')fill(-3,depth/3,width+3,depth/3+5);
    if(kind!=='blank')for(const x of [.16,.59])for(const y of [.16,.59]){
      const a=width*x,b=depth*y;
      fill(a,b,a+width*.21,b+4);
      fill(a,b,a+4,b+depth*.21);
      fill(a,b+depth*.21,a+width*.21,b+depth*.21+4);
    }
    return point(width/2,depth*.7);
  }
  const centres=[wing(235,angle,'normal'),wing(715,-angle,variant)];
  return {sheet,analysis,rooms,slab,centres,detect:()=>pairedBays(sheet,analysis,rooms,slab)};
}

describe('Independent evidence for two furnished bays adjoining existing rooms',()=>{
  it.each([[0,100],[.19,86],[-.32,118],[Math.PI/2,100],[Math.PI,100]])('reads local axes at %f radians, span %i', (angle,width)=>{
    const {centres,detect}=drawing(angle,'normal',width);
    const bays=detect();
    expect(bays).toHaveLength(2);
    for(const p of centres)expect(bays.filter(b=>insideRoom(p,b.outline))).toHaveLength(1);
    expect(bays.every(b=>b.returns.length===0)).toBe(true);
    expect(bays.some(b=>insideRoom({x:50,y:50},b.outline))).toBe(false);
  });
  it.each(['missing side','missing end','open threshold','blank','short','intermediate wall',
    'terrace','terrace crossing','detached','already covered','occupied'] as const)('never infers a counterpart from one valid bay and a %s',variant=>{
    expect(drawing(.16,variant).detect()).toEqual([]);
  });
  it('requires the original measured polygon and respects references, edits and local rejections',()=>{
    for(const change of ['missing','clone','confirmed','reference','invalid']){
      const {rooms,detect}=drawing(.12);
      if(change==='missing')rooms.pop();
      if(change==='clone')rooms[0].polygon=rooms[0].polygon!.slice();
      if(change==='confirmed')rooms[0].confirmed=true;
      if(change==='reference')rooms[0].reference='ref';
      if(change==='invalid')rooms[0].polygon![1].x=NaN;
      expect(detect()).toEqual([]);
    }
  });
  it('leaves room separation intact even when both graphic outlines are present',()=>{
    const {sheet,analysis,rooms}=drawing(.19);
    const outlines=volumeFootprint(sheet,analysis,rooms);
    expect(outlines.length).toBeGreaterThan(0);
    expect(outlines.some(r=>insideRoom({x:50,y:50},r))).toBe(false);
  });
});
