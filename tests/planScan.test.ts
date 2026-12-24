import {describe,it,expect} from 'vitest';
import { scanImage,scanOutlines } from '../lib/copilot/plan-scan';
import { scanScore } from '../lib/copilot/plan-scan-weights';
import { visualSanitary } from '../lib/copilot/plan-bowl';
import { type PlanFeature,type PlanAnalysis,type PlanMemory,locateWithPins,suggestZones,withLocalAreas,forQuestion } from '../lib/copilot/plan-intelligence';

function scan(){
  const pixels=new Uint32Array(400*400).fill(0xffdedede);
  for(let i=40;i<360;i++)for(let j=40;j<360;j++){
    if(i%40<3||j%40<3)pixels[i*400+j]=0xff777777;
  }
  return {pixels,width:400,height:400};
}
describe('Review on image-only pages',()=>{
  it('enhances strokes on a separate image, ignoring blank or malformed pages',()=>{
    const input=scan(),before=input.pixels.slice();
    const out=scanImage(input)!;
    expect(out.pixels[0]).toBe(0xffffffff);
    expect(out.pixels[40*400+40]&255).toBeLessThan(119);
    expect(before.every((p,i)=>input.pixels[i]===p)).toBe(true);
    expect(scanOutlines(input,out,[])).toEqual([]);
    expect(scanImage({...input,width:800})).toBeUndefined();
    expect(scanImage({...input,pixels:input.pixels.fill(0xffffffff)})).toBeUndefined();
    expect(scanImage({...input,pixels:input.pixels.fill(0)})).toBeUndefined();
    expect(visualSanitary(out,[],.97)).toBe(false);
  });
  it('rejects invalid measurements',()=>{
    for(const v of [[],[1,2],Array(75).fill(0),Array(74).fill(NaN),Array(74).fill(-Infinity)])
      expect(scanScore(v)).toBe(0);
  });
});

describe('Supplementary wall evidence',()=>{
  const text:PlanFeature={id:'anchor',kind:'room',x:10,y:15,label:'Workstation'};
  const polygon=[{x:6,y:12},{x:13,y:12},{x:13,y:19},{x:6,y:19}];
  const a:PlanAnalysis={width:400,height:300,features:[text],lines:[],zones:[],
    interiors:[{x:10,y:15,polygon,supplement:true,clue:'closed',outlineFor:'anchor'}]};
  const mem:PlanMemory={version:0,revisions:[]};
  const pins=[{id:'p',number:1,x:10,y:15,title:'Review',status:'open' as const}];
  it('offers the outline separately without assigning the point to a reservation',()=>{
    const {features,pinRooms}=locateWithPins(a,mem,pins);
    const proposed=suggestZones(a,mem,features,pins,'fr');
    expect(proposed).toHaveLength(1);
    expect(proposed[0]).toMatchObject({label:'Contour à vérifier · Workstation',candidate:true,polygon});
    expect(withLocalAreas(pinRooms,proposed)).toEqual(pinRooms);
    expect(features[0].polygon).toBeUndefined();
    expect(forQuestion(a)?.interiors).toBeUndefined();
    const reject:PlanMemory={...mem,revisions:[{action:'reject',feature:proposed[0]}]};
    expect(suggestZones(a,reject,features,pins,'fr')).toEqual([]);
  });
  it('never bypasses a confirmed, ambiguous, coded, revised or projected label',()=>{
    for(const item of [{confirmed:true},{reference:'source'},{label:'Office 987'},{polygon},{x:11},{candidate:true as const}]){
      const features=[{...text,...item,pins:[]}];
      expect(suggestZones(a,mem,features,[],'fr')).toEqual([]);
    }
    const other={...text,id:'other',pins:[]};
    expect(suggestZones(a,mem,[{...text,pins:[]},other],[],'fr')).toEqual([]);
    expect(suggestZones(a,{...mem,revisions:[{action:'correct',feature:text}]},[{...text,pins:[]}],[],'fr')).toEqual([]);
  });
});
