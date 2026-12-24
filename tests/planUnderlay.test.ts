import {describe,expect,it} from 'vitest';
import {screenedAreas} from '../lib/copilot/plan-underlay';
import {forQuestion,locateWithPins,suggestZones,withLocalAreas,type PlanAnalysis,type PlanFeature,type PlanMemory} from '../lib/copilot/plan-intelligence';

function floor(mode='furnished'){
  const width=1000,height=740;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function paint(x:number,y:number,w:number,h:number,ink=0xffdddddd){
    for(let i=y;i<y+h;i++)pixels.fill(ink,i*width+x,i*width+x+w);
  }
  for(const y of [145,205,273])paint(230,y,194,3);
  const a=[230,274,318,370,422],b=mode==='schedule'?a:[230,291,358,422];
  for(const [row,edges] of [a,b].entries()){
    const top=row?205:145,base=row?273:205;
    for(const [i,left] of edges.entries()){
      if(mode==='missing'&&left===422||mode==='lost'&&!row&&left===274)continue;
      paint(left,top,3,base-top+3,left===422&&mode!=='pale'?0xff000000:0xffdddddd);
      if(!edges[i+1]||mode==='empty')continue;
      for(let y=top+12;y<base-9;y+=10)paint(left+7,y,17,3);
    }
  }
  if(mode==='divider')paint(318,174,104,3);
  const features:PlanFeature[]=Array.from({length:8},(_,i)=>({
    x:70,y:12+i*8,id:'n'+i,kind:'room',label:'Store T'+i,
  }));
  const sheet={width,height,pixels};
  const analysis:PlanAnalysis={width,height,features,lines:[],zones:[]};
  return {sheet,features,analysis};
}

describe('Screened adjacent areas',()=>{
  it('requires visible dividers and follows a cross-wall only across the bays it spans',()=>{
    for(const mode of ['furnished','divider']){
      const {sheet,features}=floor(mode);
      const before=sheet.pixels.slice();
      const p=screenedAreas(sheet,features);
      expect(p).toHaveLength(mode==='divider'?9:7);
      expect(p.every(z=>z.length===4)).toBe(true);
      expect(sheet.pixels.every((x,i)=>x===before[i])).toBe(true);
    }
  });
  it('rejects schedules, empty grids, missing end walls and pale geometry without a building return',()=>{
    for(const mode of ['schedule','empty','missing','lost','pale']){
      const {sheet,features}=floor(mode);
      expect(screenedAreas(sheet,features),mode).toEqual([]);
    }
  });
  it('avoids active room labels and does not infer a building from repeated codes',()=>{
    const {sheet,features}=floor();
    expect(screenedAreas(sheet,features.map(f=>({...f,label:'Unit A1'})))).toEqual([]);
    expect(screenedAreas(sheet,features.map(f=>({...f,reference:'overlay'})))).toEqual([]);
    expect(screenedAreas({...sheet,pixels:new Uint32Array(2)},features)).toEqual([]);
    expect(screenedAreas(sheet,[...features,{...features[0],x:25,y:23}])).toHaveLength(6);
  });
  it('preserves questions, decisions and pin assignments, without implying a room name',()=>{
    const {sheet,features,analysis}=floor();
    const mem:PlanMemory={version:0,revisions:[]};
    const pins=[{id:'p',number:1,title:'Check',status:'open' as const,x:25,y:23}];
    const plan={...analysis,underlay:screenedAreas(sheet,features)};
    expect(forQuestion(plan)).toEqual(forQuestion(analysis));
    const known=locateWithPins(plan,mem,pins);
    const results=suggestZones(plan,mem,known.features,pins,'fr');
    expect(results).toHaveLength(7);
    expect(results.every(f=>f.candidate&&!f.inferred&&!f.learned&&!f.pins.length)).toBe(true);
    expect(withLocalAreas(known.pinRooms,results)).toEqual(known.pinRooms);
    const feature=results[0];
    for(const id of [feature.id,'prior-zone']){
      const memory:PlanMemory={version:1,revisions:[{action:'reject',feature:{...feature,id}}]};
      expect(suggestZones(plan,memory,known.features,pins,'fr')).toHaveLength(6);
    }
  });
});
