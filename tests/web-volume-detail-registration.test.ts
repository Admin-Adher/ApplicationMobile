import {describe,expect,it} from 'vitest';
import type {PlanAnalysis} from '../lib/copilot/plan-intelligence';
import {detailFrame} from '../vercel-app/app/web/plan-reserve-workspace/volume-detail-registration';
import {combineLevels,type SheetGeometry} from '../vercel-app/app/web/plan-reserve-workspace/volume-source';
import {prepareVolumes,projectVolumes,initialCamera} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function plan(upper=false){
  const axes:SheetGeometry['axes']=[],lines:PlanAnalysis['lines']=[];
  const registrationWalls:NonNullable<SheetGeometry['registrationWalls']>=[];
  const level:SheetGeometry['level']={id:upper?'top':'base',label:upper?'R+1':'RDC',
    width:1200,height:800,rooms:[],pins:[],footprints:[]};
  function block(x:number,y:number,k:number){
    const pt=(i:number,j:number)=>({x:x+i*k,y:y+j*k});
    const rect=(l:number,t:number,w:number,h:number)=>[pt(l,t),pt(l+w,t),pt(l+w,t+h),pt(l,t+h)];
    level.footprints!.push(rect(0,0,15,15));
    for(let i=0;i<4;i++){
      axes.push({label:String(i+1),x:x+5*k*i,y:y-6});
      if(i<3)lines.push([x+(5*i+2.5)*k,y-4,'5.00']);
      registrationWalls.push({a:pt(5*i,0),b:pt(5*i,15)});
    }
    for(let i=0;i<3;i++){
      axes.push({label:'ABC'[i],x:x-5,y:y+7.5*k*i});
      if(i<2)lines.push([x-3,y+(7.5*i+3.75)*k,'5.00']);
      registrationWalls.push({a:pt(0,7.5*i),b:pt(15,7.5*i)});
    }
    lines.push([x,y+15*k+4,k===1?'ESC: 1 : 75':'ESC: 1 : 50']);
    if(k>1)lines.push([x+3,y+15*k+3,'VISTA AMPLIADA']);
    level.rooms.push({id:'r'+x,label:'room',kind:'room',...pt(3,3),polygon:rect(1,1,3,3),
      ...(upper&&k===1?{candidate:true as const}:{})});
  }
  if(upper){block(10,25,1);block(50,45,1.5);}
  else block(25,40,1);
  level.structuralWalls=registrationWalls;
  const analysis:PlanAnalysis={width:level.width,height:level.height,features:[],lines};
  const sheet:SheetGeometry={assetId:level.id,axes,level,registrationWalls,detail:detailFrame(analysis),uncertain:true};
  return {sheet,analysis};
}

describe('One floor printed in two different scales on the same sheet',()=>{
  it('keeps only the enlarged view for a confirmed pair, without changing either source or local coordinates',()=>{
    const a=plan().sheet,b=plan(true).sheet;
    b.level.openings=[{a:{x:50,y:50},b:{x:50,y:52}}];
    const original=JSON.stringify([a,b]);
    for(const [first,last] of [[a,b],[b,a]]){
      const levels=combineLevels(first,last);
      expect(levels).toHaveLength(2);
      expect(levels[1].rooms).toEqual([b.level.rooms[1]]);
      expect(levels[1].viewScale).toBeCloseTo(2/3,6);
      expect(levels[1].openings).toEqual(b.level.openings);
      const model=prepareVolumes(levels,first.level.id);
      for(const yaw of [0,47,193]){
        const [low,high]=projectVolumes(model,{...initialCamera,yaw},920,610,first.level.id,false,true);
        expect(high.footprints).toHaveLength(1);
        expect(high.walls).toHaveLength(7);
        for(let i=0;i<4;i++){
          expect(low.footprints[0][i].x).toBeCloseTo(high.footprints[0][i].x,5);
          expect(low.footprints[0][i].y-high.footprints[0][i].y).toBeCloseTo(low.rise,5);
        }
      }
    }
    expect(combineLevels(b)[0].footprints).toHaveLength(2);
    expect(JSON.stringify([a,b])).toBe(original);
  });
  it('rejects a missing caption, conflicting dimensions or scales, incomplete input and absent structural evidence',()=>{
    const a=plan().sheet,{sheet:b,analysis}=plan(true);
    for(const replace of [
      (s:string)=>s==='VISTA AMPLIADA'?'':s,
      (s:string)=>s==='5.00'?'4.50':s,
      (s:string)=>s.replace('1 : 50','1 : 40')
    ]){
      const detail=detailFrame({...analysis,lines:analysis.lines.map(([x,y,s])=>[x,y,replace(s)])});
      expect(combineLevels(a,{...b,detail})).toHaveLength(1);
    }
    expect(detailFrame({...analysis,partial:true})).toBeUndefined();
    expect(combineLevels(a,{...b,registrationWalls:[]})).toHaveLength(1);
    expect(combineLevels(a,{...b,axes:b.axes.slice(1)})).toHaveLength(1);
    expect(combineLevels(a,{...b,assetId:a.assetId})).toHaveLength(1);
    expect(combineLevels(a,{...b,level:{...b.level,metersPerWidth:30}})).toHaveLength(1);
    const pin={id:'pin',number:1,x:8,y:25,title:'',status:'open'};
    const annotated={...b,level:{...b.level,pins:[pin]}};
    expect(combineLevels(a,annotated)).toHaveLength(1);
    expect(combineLevels(annotated,a)).toEqual([annotated.level]);
    delete b.level.rooms[0].candidate;
    expect(combineLevels(a,b)).toHaveLength(1);
  });
});
