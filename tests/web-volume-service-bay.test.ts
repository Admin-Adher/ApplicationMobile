import {describe,expect,it} from 'vitest';
import type {PlanAnalysis} from '../lib/copilot/plan-intelligence';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {serviceBay} from '../vercel-app/app/web/plan-reserve-workspace/volume-service-bay';

function sample(d=32,omit=''){
  const width=800,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const x=6*d,y=4*d,left=x-1.5,right=left+d,bottom=y+d,center=bottom+.04*d;
  const p=(u:number,v:number)=>({x:u*100/width,y:v*100/height});
  const line=(u:number,v:number,r:number,b:number)=>({a:p(u,v),b:p(r,b)});
  const host=[p(20,30),p(610,30),p(610,405),p(20,405)];
  const cell=[[0,0],[0,1],[.72,1],[.72,.78],[1,.78],[1,0]].map(([u,v])=>p(x+1.8*d*u,y+d*v));
  const lintel=line(x-d,bottom+.5,x+2*d,bottom+.5);
  const back=line(x-d,y-.15*d,x+2*d,y-.15*d);
  const folding=line(x-2*d,bottom+2*d,x+2*d,bottom+2*d);
  const level:VolumeLevel={width,height,id:'floor',label:'Plan',rooms:[],pins:[],footprints:[host,cell],
    envelope:{kind:'garden',width:10,length:24,depth:2,pool:9,terrace:4,annex:5},structuralWalls:[lintel,back,folding]};
  const lines:PlanAnalysis['lines']=[[p(x+3*d,y+d*.6).x,p(x,y+d*.6).y,'MEP']];
  const dark=(u:number,v:number)=>{pixels[Math.floor(v)*width+Math.floor(u)]=0xff333333;};
  for(let i=0;i<=200;i++){
    const a=i/200*Math.PI/2;
    if(omit!=='arc'&&(omit!=='broken'||i<65||i>140))dark(left+d*Math.cos(a),center-d*Math.sin(a));
    if(omit!=='leaf')dark(left,center-d*i/200);
    dark(left,center+d*i/800);
    if(omit!=='jamb')dark(right,center+d*i/800);
    if(omit==='closed')dark(left+d*i/200,bottom+.14*d);
  }
  return {sheet:{width,height,pixels},level,lines,host,cell,lintel,folding,line,p,x,y};
}

describe('Notched service floor',()=>{
  it.each([24,32,42])('recovers the single inward swing at scale %i without moving the folding door',d=>{
    const {sheet,level,lines,host,lintel,folding}=sample(d);
    const original=JSON.stringify(level),out=serviceBay(sheet,level,lines);
    expect(out.footprints).toEqual([host]);
    expect(out.doors).toHaveLength(1);
    const door=out.doors![0];
    expect((door.b.x-door.a.x)*sheet.width/100).toBeCloseTo(d);
    expect(out.structuralWalls!.slice(0,2)).toEqual([{...lintel,b:door.a},{...lintel,a:door.b}]);
    expect(out.structuralWalls!.at(-1)).toBe(folding);
    expect(JSON.stringify(level)).toBe(original);
    expect(serviceBay(sheet,out,lines)).toBe(out);
  });
  it.each(['arc','broken','leaf','jamb','closed'])('preserves the original for incomplete or contradictory ink (%s)',why=>{
    const {sheet,level,lines}=sample(32,why);
    expect(serviceBay(sheet,level,lines)).toBe(level);
  });
  it('respects conflicting labels, detached floors, protected voids and existing openings',()=>{
    const {sheet,level,lines,cell,line,p,x,y}=sample();
    const obstacle=line(x+4,y+12,x+20,y+12);
    for(const delta of [{envelope:undefined},{footprints:[cell]},{serviceVoids:[cell]},{doors:[obstacle]},
      {passages:[obstacle]},{sliders:[obstacle]},{structuralWalls:[...level.structuralWalls!,obstacle]}]){
      const source={...level,...delta};
      expect(serviceBay(sheet,source,lines)).toBe(source);
    }
    const label=p(x+12,y+5);
    expect(serviceBay(sheet,level,[...lines,[label.x,label.y,'VOID']])).toBe(level);
    expect(serviceBay(sheet,level,[])).toBe(level);
  });
});
