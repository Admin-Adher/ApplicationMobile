import {describe,expect,it} from 'vitest';
import {openBays} from '../lib/copilot/plan-open-bays';
import {forQuestion,locateWithPins,suggestZones,withLocalAreas,type PlanAnalysis,type PlanFeature,type PlanMemory} from '../lib/copilot/plan-intelligence';

function floor(){
  const width=1000,height=800;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function paint(x:number,y:number,w:number,h:number,ink=0xff000000){
    for(let i=y;i<y+h;i++)pixels.fill(ink,i*width+x,i*width+x+w);
  }
  paint(280,300,120,3);
  paint(280,300,3,80);paint(397,300,3,80);
  paint(249,378,34,3);paint(397,378,34,3);
  const features:PlanFeature[]=[
    {x:30,y:47.5,id:'edge',kind:'room',label:'Loading bay C12'},
    {x:25,y:42,id:'a',kind:'room',label:'Warehouse C11'},
    {x:43,y:42,id:'b',kind:'room',label:'Delivery C13'},
  ];
  const sheet={width,height,pixels};
  const analysis:PlanAnalysis={width,height,features,lines:[],zones:[]};
  return {sheet,features,analysis,paint};
}

describe('Open loading bay',()=>{
  it('uses the open face and the three visible wall returns without moving the label',()=>{
    for(const lead of ['Quai de chargement','Loading dock','Área de carga / descarga']){
      const {features,sheet}=floor();
      features[0].label=lead+' S45';
      const out=openBays(sheet,features);
      expect(out).toHaveLength(1);
      expect(out[0].source).toBe('edge');
      expect(out[0].polygon.every(p=>p.x>28&&p.x<40&&p.y>37.5&&p.y<47.5)).toBe(true);
      expect(features[0].polygon).toBeUndefined();
    }
  });
  it('abstains for a closed room, missing return, internal partition, extra label or an edited source',()=>{
    for(const mode of ['sealed','weak','wall','label','edited','different','invalid']){
      const {sheet,features,paint}=floor();
      if(mode==='sealed')paint(280,378,120,3);
      if(mode==='weak')paint(398,375,33,8,0xffffffff);
      if(mode==='wall')paint(346,300,3,80);
      if(mode==='label')features[2].x=36;
      if(mode==='edited')features[0].confirmed=true;
      if(mode==='different')features[0].label='Warehouse C1';
      if(mode==='invalid')sheet.pixels=new Uint32Array(2);
      expect(openBays(sheet,features),mode).toEqual([]);
    }
  });
  it('protects review, revisions, questions and automatic membership',()=>{
    const {sheet,features,analysis}=floor();
    const mem:PlanMemory={version:0,revisions:[]};
    const pins=[{id:'p',number:1,title:'Check',status:'open' as const,x:34,y:42}];
    const plan={...analysis,openBays:openBays(sheet,features)};
    expect(forQuestion(plan)).toEqual(forQuestion(analysis));
    const known=locateWithPins(plan,mem,pins);
    const results=suggestZones(plan,mem,known.features,pins,'fr');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({label:'Quai · secteur ouvert à vérifier · C12',candidate:true,pins:[]});
    expect(results[0].inferred).not.toBe(true);
    expect(withLocalAreas(known.pinRooms,results)).toEqual(known.pinRooms);
    for(const feature of [results[0],{...results[0],id:'prior'},features[0]]){
      const memory:PlanMemory={version:1,revisions:[{action:'reject',feature}]};
      expect(suggestZones(plan,memory,known.features,pins,'fr')).toEqual([]);
    }
  });
});
