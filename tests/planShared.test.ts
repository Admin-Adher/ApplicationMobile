import {describe,expect,it} from 'vitest';
import {sharedWorkspaces} from '../lib/copilot/plan-shared';
import {forQuestion,locateWithPins,suggestZones,withLocalAreas,type PlanAnalysis,type PlanFeature,type PlanMemory} from '../lib/copilot/plan-intelligence';

function offices(){
  const width=1000,height=1000;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function paint(x:number,y:number,w:number,h:number,ink=0xff000000){
    for(let i=y;i<y+h;i++)pixels.fill(ink,i*width+x,i*width+x+w);
  }
  paint(305,300,42,3);paint(305,376,42,3);
  paint(305,300,3,79);paint(345,300,3,79);
  paint(345,335,3,9,0xffffffff);
  for(const y of [318,322,355,359])paint(315,y,18,2,0xffaaaaaa);
  const known:PlanFeature[]=Array.from({length:8},(_,i)=>({
    x:60,y:10+i*8,id:'r'+i,label:'Room K'+i,kind:'room',
  }));
  Object.assign(known[0],{x:32.7,y:32.5,label:'Office Finance K1'});
  Object.assign(known[1],{x:32.2,y:35.7,label:'Assistant Finance K0'});
  const sheet={width,height,pixels};
  const interiors=sharedWorkspaces(sheet,known);
  const plan:PlanAnalysis={width,height,features:known,lines:[],zones:[],interiors};
  return {sheet,known,plan,paint};
}

describe('Shared office contours',()=>{
  it('keeps printed points unchanged and offers one shared footprint for review only',()=>{
    const {plan,known}=offices();
    expect(plan.interiors).toHaveLength(1);
    expect(plan.interiors?.[0].sharedFor).toEqual(['r0','r1']);
    const mem:PlanMemory={version:0,revisions:[]};
    const pins=[{id:'p',number:1,title:'Check',status:'open' as const,x:32.4,y:33.9}];
    const {features,pinRooms}=locateWithPins(plan,mem,pins);
    const results=suggestZones(plan,mem,features,pins,'fr');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({label:'Espace partagé à vérifier · K1 + K0',pins:[],candidate:true});
    expect(results[0].id).toMatch(/^zone-/);
    expect(results[0].inferred).not.toBe(true);
    expect(withLocalAreas(pinRooms,results)).toEqual(pinRooms);
    expect(forQuestion(plan)).toEqual({width:1000,height:1000,features:known,lines:[],partial:undefined});
    expect(known.some(f=>f.polygon)).toBe(false);
  });

  it('abstains for a wall between the two desks, a sealed frame or another label',()=>{
    for(const mode of ['wall','sealed','third','different','confirmed','invalid']){
      const {known,paint,sheet}=offices();
      if(mode==='wall')paint(306,338,40,2);
      if(mode==='sealed')paint(345,335,3,9);
      if(mode==='third')Object.assign(known[2],{x:33,y:34});
      if(mode==='different')known[1].label='Office Logistics K0';
      if(mode==='confirmed')known[0].confirmed=true;
      if(mode==='invalid')sheet.pixels=new Uint32Array(2);
      expect(sharedWorkspaces(sheet,known),mode).toEqual([]);
    }
  });

  it('respects decisions on the frame, both anchors, and overlapping rejections under another ID',()=>{
    const {plan,known}=offices();
    const retrieve=(mem:PlanMemory)=>suggestZones(plan,mem,locateWithPins(plan,mem,[]).features,[],'fr');
    const first=retrieve({version:0,revisions:[]})[0];
    for(const action of ['reject','confirm','correct'] as const)for(const feature of [first,known[0],known[1]]){
      const mem:PlanMemory={version:1,revisions:[{action,feature}]};
      expect(retrieve(mem)).toEqual([]);
    }
    const feature={...first,id:'old-area'};
    expect(retrieve({version:1,revisions:[{action:'reject',feature}]})).toEqual([]);
    expect(retrieve({version:1,revisions:[],references:[{...feature,reference:'overlay'}]}).some(f=>f.id===first.id)).toBe(false);
  });
});
